import { Inject, Injectable, Logger } from "@nestjs/common";
import { Cron, CronExpression } from "@nestjs/schedule";
import {
  addDays,
  APPOINTMENT_CANCELLATION,
  APPOINTMENT_STATUS,
  CLINIC_MODULE,
  appointmentSettings,
  AUDIT_ACTION,
  AUTO_NO_SHOW_DAYS,
  clinicLocale,
  instantFromLocal,
  localDate,
  type AppointmentStatus,
} from "@clinic/shared";
import { and, eq, inArray, isNull, lt } from "drizzle-orm";
import { APPOINTMENTS_ENTITY } from "@api/common/constants/audit-entities";
import { clinicHasModule } from "@api/common/lib/clinic-modules";
import { DATABASE, type Database } from "@api/database/database.module";
import { appointments, clinics } from "@api/database/schema";
import { type AppointmentRow } from "@api/modules/appointments/lib/appointments";
import { toAppointment } from "@api/common/lib/appointment-rows";
import { DAY_MS } from "@api/modules/appointments/constants";
import { AuditService } from "@api/modules/audit/services/audit.service";

@Injectable()
export class NoShowScheduler {
  private readonly logger = new Logger(NoShowScheduler.name);

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly audit: AuditService,
  ) {}

  @Cron(CronExpression.EVERY_HOUR)
  async run(): Promise<void> {
    await this.markNoShows();
    await this.expireRequests();
  }

  async expireRequests(now: Date = new Date()): Promise<number> {
    const rows = await this.db
      .select({ appointment: appointments })
      .from(appointments)
      .innerJoin(clinics, eq(clinics.id, appointments.clinicId))
      .where(
        and(
          isNull(appointments.deletedAt),
          eq(appointments.status, APPOINTMENT_STATUS.REQUESTED),
          lt(appointments.startsAt, now),
          clinicHasModule(CLINIC_MODULE.APPOINTMENTS),
          isNull(clinics.deletedAt),
        ),
      );

    const due = new Map<string, AppointmentRow[]>();

    for (const { appointment } of rows) {
      due.set(appointment.clinicId, [...(due.get(appointment.clinicId) ?? []), appointment]);
    }

    let expired = 0;

    for (const [clinicId, clinicRows] of due) {
      expired += await this.settle(clinicId, clinicRows, now, APPOINTMENT_STATUS.REQUESTED, {
        status: APPOINTMENT_STATUS.CANCELLED,
        cancelledReason: APPOINTMENT_CANCELLATION.BOOKING_EXPIRED,
      });
    }

    if (expired > 0) {
      this.logger.log(`Expired ${expired} unanswered booking request(s)`);
    }

    return expired;
  }

  async markNoShows(now: Date = new Date()): Promise<number> {
    const earliestCutoff = new Date(now.getTime() - AUTO_NO_SHOW_DAYS.MIN * DAY_MS);
    const candidates = await this.db
      .select({ appointment: appointments, country: clinics.country, settings: clinics.settings })
      .from(appointments)
      .innerJoin(clinics, eq(clinics.id, appointments.clinicId))
      .where(
        and(
          isNull(appointments.deletedAt),
          eq(appointments.status, APPOINTMENT_STATUS.CONFIRMED),
          lt(appointments.startsAt, earliestCutoff),
          clinicHasModule(CLINIC_MODULE.APPOINTMENTS),
          isNull(clinics.deletedAt),
        ),
      );

    const due = new Map<string, AppointmentRow[]>();

    for (const { appointment, country, settings } of candidates) {
      if (appointment.startsAt >= noShowCutoff({ country, settings }, now)) {
        continue;
      }

      due.set(appointment.clinicId, [...(due.get(appointment.clinicId) ?? []), appointment]);
    }

    let marked = 0;

    for (const [clinicId, rows] of due) {
      marked += await this.markClinic(clinicId, rows, now);
    }

    if (marked > 0) {
      this.logger.log(`Marked ${marked} unattended appointment(s) as no-show`);
    }

    return marked;
  }

  private markClinic(
    clinicId: string,
    rows: readonly AppointmentRow[],
    now: Date,
  ): Promise<number> {
    return this.settle(clinicId, rows, now, APPOINTMENT_STATUS.CONFIRMED, {
      status: APPOINTMENT_STATUS.NO_SHOW,
    });
  }

  private async settle(
    clinicId: string,
    rows: readonly AppointmentRow[],
    now: Date,
    from: AppointmentStatus,
    change: { readonly status: AppointmentStatus; readonly cancelledReason?: string },
  ): Promise<number> {
    const before = new Map(rows.map((row) => [row.id, row]));

    return this.db.transaction(async (tx) => {
      const changed = await tx
        .update(appointments)
        .set({ ...change, updatedAt: now, updatedBy: null })
        .where(
          and(
            eq(appointments.clinicId, clinicId),
            eq(appointments.status, from),
            inArray(appointments.id, [...before.keys()]),
          ),
        )
        .returning();

      for (const after of changed) {
        const old = before.get(after.id);

        await this.audit.record(
          {
            clinicId,
            userId: null,
            action: AUDIT_ACTION.UPDATE,
            entity: APPOINTMENTS_ENTITY,
            entityId: after.id,
            oldValue: old ? toAppointment(old) : null,
            newValue: toAppointment(after),
          },
          tx,
        );
      }

      return changed.length;
    });
  }
}

function noShowCutoff(clinic: { country: string | null; settings: unknown }, now: Date): Date {
  const zone = clinicLocale(clinic).timeZone;
  const days = appointmentSettings(clinic.settings).autoNoShowDays;

  return instantFromLocal(addDays(localDate(now, zone), -days), 0, zone);
}
