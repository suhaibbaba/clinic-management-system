import { Inject, Injectable, Logger } from "@nestjs/common";
import { Cron, CronExpression } from "@nestjs/schedule";
import {
  APPOINTMENT_CANCELLATION,
  APPOINTMENT_STATUS,
  AUDIT_ACTION,
  bookingSettings,
  CLINIC_MODULE,
  clinicLocale,
  localDate,
  shortDate,
} from "@clinic/shared";
import { and, eq, exists, gt, isNotNull, isNull, lt, notExists } from "drizzle-orm";
import { DATABASE, type Database } from "@api/database/database.module";
import { clinicHasModule } from "@api/common/lib/clinic-modules";
import { appointments, bookingOtps, clinics, doctors, patients, users } from "@api/database/schema";
import { NotificationsService } from "@api/modules/notifications/services/notifications.service";
import { REMINDERS, WINDOW, MINUTE } from "@api/modules/notifications/constants";
import { APPOINTMENTS_ENTITY } from "@api/common/constants/audit-entities";
import { AuditService } from "@api/modules/audit/services/audit.service";
import { toAppointment } from "@api/common/lib/appointment-rows";
import { timeIn } from "@api/common/lib/time";

@Injectable()
export class RemindersScheduler {
  private readonly logger = new Logger(RemindersScheduler.name);

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly notifications: NotificationsService,
    private readonly audit: AuditService,
  ) {}

  @Cron(CronExpression.EVERY_5_MINUTES)
  async run(): Promise<void> {
    await this.sendReminders();
    await this.releaseExpiredHolds();
  }

  async sendReminders(): Promise<number> {
    const now = Date.now();
    let sent = 0;

    for (const reminder of REMINDERS) {
      const from = new Date(now + reminder.leadMs);
      const to = new Date(now + reminder.leadMs + WINDOW);

      const due = await this.db
        .select({
          id: appointments.id,
          clinicId: appointments.clinicId,
          startsAt: appointments.startsAt,
          phone: patients.phone,
          doctorName: users.name,
          clinicName: clinics.name,
          country: clinics.country,
          settings: clinics.settings,
        })
        .from(appointments)
        .innerJoin(patients, eq(patients.id, appointments.patientId))
        .innerJoin(doctors, eq(doctors.id, appointments.doctorId))
        .innerJoin(users, eq(users.id, doctors.userId))
        .innerJoin(clinics, eq(clinics.id, appointments.clinicId))
        .where(
          and(
            isNull(appointments.deletedAt),
            eq(appointments.status, APPOINTMENT_STATUS.CONFIRMED),
            gt(appointments.startsAt, from),
            lt(appointments.startsAt, to),
            clinicHasModule(CLINIC_MODULE.APPOINTMENTS),
            isNull(clinics.deletedAt),
          ),
        );

      for (const row of due) {
        const locale = clinicLocale(row);
        const notify = await this.notifications.settingsFor(row.clinicId);

        if (!notify[reminder.setting]) {
          continue;
        }

        if (await this.notifications.alreadySent(row.id, reminder.template, row.startsAt)) {
          continue;
        }

        const zone = locale.timeZone;

        await this.notifications.send({
          clinicId: row.clinicId,
          to: row.phone,
          template: reminder.template,
          appointmentId: row.id,
          scheduledFor: row.startsAt,
          vars: {
            clinic: row.clinicName,
            doctor: row.doctorName,
            date: shortDate(localDate(row.startsAt, zone)),
            time: timeIn(zone, row.startsAt, locale.clock),
          },
        });

        sent += 1;
      }
    }

    return sent;
  }

  async releaseExpiredHolds(): Promise<number> {
    const rows = await this.db
      .select({
        appointment: appointments,
        settings: clinics.settings,
      })
      .from(appointments)
      .innerJoin(clinics, eq(clinics.id, appointments.clinicId))
      .where(
        and(
          isNull(appointments.deletedAt),
          eq(appointments.status, APPOINTMENT_STATUS.REQUESTED),
          clinicHasModule(CLINIC_MODULE.BOOKING),
          isNull(clinics.deletedAt),
          exists(
            this.db
              .select({ id: bookingOtps.id })
              .from(bookingOtps)
              .where(eq(bookingOtps.appointmentId, appointments.id)),
          ),
          notExists(
            this.db
              .select({ id: bookingOtps.id })
              .from(bookingOtps)
              .where(
                and(
                  eq(bookingOtps.appointmentId, appointments.id),
                  isNotNull(bookingOtps.skippedAt),
                ),
              ),
          ),
        ),
      );

    let released = 0;

    for (const { appointment, settings } of rows) {
      const booking = bookingSettings(settings);

      if (booking.confirmationMode !== "otp") {
        continue;
      }

      if (Date.now() - appointment.createdAt.getTime() < booking.holdMinutes * MINUTE) {
        continue;
      }

      await this.db.transaction(async (tx) => {
        const [after] = await tx
          .update(appointments)
          .set({
            status: APPOINTMENT_STATUS.CANCELLED,
            cancelledReason: APPOINTMENT_CANCELLATION.HOLD_EXPIRED,
            updatedAt: new Date(),
            updatedBy: null,
          })
          .where(
            and(
              eq(appointments.id, appointment.id),
              eq(appointments.status, APPOINTMENT_STATUS.REQUESTED),
            ),
          )
          .returning();

        if (after) {
          await this.audit.record(
            {
              clinicId: appointment.clinicId,
              userId: null,
              action: AUDIT_ACTION.UPDATE,
              entity: APPOINTMENTS_ENTITY,
              entityId: appointment.id,
              oldValue: toAppointment(appointment),
              newValue: toAppointment(after),
            },
            tx,
          );
          released += 1;
        }
      });
    }

    if (released > 0) {
      this.logger.log(`Released ${released} unconfirmed booking hold(s)`);
    }

    return released;
  }
}
