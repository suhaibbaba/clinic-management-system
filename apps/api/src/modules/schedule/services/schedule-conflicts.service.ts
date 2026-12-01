import { BadRequestException, ConflictException, Inject, Injectable } from "@nestjs/common";
import {
  APPOINTMENT_ATTENDED_STATUSES,
  APPOINTMENT_STATUS,
  APPOINTMENT_RELEASED_STATUSES,
  AUDIT_ACTION,
  canTransitionAppointment,
  clinicLocale,
  instantFromLocal,
  localDate,
  shortDate,
  NOTIFICATION_TEMPLATE,
  SCHEDULE_CONFLICT_ERROR,
  SCHEDULE_ERROR,
  type ConflictingAppointment,
  type ScheduleConflictOptions,
} from "@clinic/shared";
import { and, asc, eq, lt, notInArray, sql } from "drizzle-orm";
import { ClinicScopeService } from "@api/common/database/clinic-scope.service";
import { type AuthenticatedUser } from "@api/common/types/authenticated-user";
import { DATABASE, type Database } from "@api/database/database.module";
import { appointments, clinics, patients } from "@api/database/schema";
import { NotificationsService } from "@api/modules/notifications/services/notifications.service";
import { timeIn } from "@api/common/lib/time";
import { toAppointment } from "@api/common/lib/appointment-rows";
import { APPOINTMENTS_ENTITY } from "@api/common/constants/audit-entities";
import { AuditService } from "@api/modules/audit/services/audit.service";

@Injectable()
export class ScheduleConflictsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly scope: ClinicScopeService,
    private readonly notifications: NotificationsService,
    private readonly audit: AuditService,
  ) {}

  async requireNotPast(clinicId: string, from: Date): Promise<void> {
    const [clinic] = await this.db
      .select({ country: clinics.country, settings: clinics.settings })
      .from(clinics)
      .where(eq(clinics.id, clinicId))
      .limit(1);
    const zone = clinicLocale(clinic).timeZone;

    if (from < instantFromLocal(localDate(new Date(), zone), 0, zone)) {
      throw new BadRequestException(SCHEDULE_ERROR.IN_PAST);
    }
  }

  async findConflicts(
    clinicId: string,
    window: { from: Date; to: Date },
    doctorId?: string,
  ): Promise<ConflictingAppointment[]> {
    const rows = await this.db
      .select({
        id: appointments.id,
        startsAt: appointments.startsAt,
        durationMinutes: appointments.durationMinutes,
        doctorId: appointments.doctorId,
        patientName: patients.fullName,
        patientPhone: patients.phone,
      })
      .from(appointments)
      .innerJoin(patients, eq(patients.id, appointments.patientId))
      .where(
        this.scope.where(
          appointments,
          clinicId,
          and(
            doctorId ? eq(appointments.doctorId, doctorId) : undefined,
            notInArray(appointments.status, [
              ...APPOINTMENT_RELEASED_STATUSES,
              ...APPOINTMENT_ATTENDED_STATUSES,
            ]),
            lt(appointments.startsAt, window.to),
            sql`${appointments.startsAt} + make_interval(mins => ${appointments.durationMinutes}) > ${window.from.toISOString()}::timestamptz`,
          ),
        ),
      )
      .orderBy(asc(appointments.startsAt));

    return rows.map((row) => ({
      id: row.id,
      startsAt: row.startsAt.toISOString(),
      durationMinutes: row.durationMinutes,
      doctorId: row.doctorId,
      patientName: row.patientName,
      patientPhone: row.patientPhone,
    }));
  }

  async assertClear(
    clinicId: string,
    window: { from: Date; to: Date },
    options: ScheduleConflictOptions,
    doctorId?: string,
  ): Promise<ConflictingAppointment[]> {
    const conflicts = await this.findConflicts(clinicId, window, doctorId);

    if (conflicts.length > 0 && !options.force) {
      throw new ConflictException({
        statusCode: 409,
        error: SCHEDULE_CONFLICT_ERROR,
        message: "Appointments fall inside this period",
        appointments: conflicts,
      });
    }

    return conflicts;
  }

  async cancelAll(
    actor: AuthenticatedUser,
    conflicts: readonly ConflictingAppointment[],
    reason: string,
  ): Promise<number> {
    if (conflicts.length === 0) {
      return 0;
    }

    const [clinic] = await this.db
      .select({ name: clinics.name, country: clinics.country, settings: clinics.settings })
      .from(clinics)
      .where(eq(clinics.id, actor.clinicId))
      .limit(1);

    const locale = clinicLocale(clinic);
    const zone = locale.timeZone;

    let cancelled = 0;

    for (const conflict of conflicts) {
      const [before] = await this.db
        .select()
        .from(appointments)
        .where(this.scope.where(appointments, actor.clinicId, eq(appointments.id, conflict.id)))
        .limit(1);

      if (!before || !canTransitionAppointment(before.status, APPOINTMENT_STATUS.CANCELLED)) {
        continue;
      }

      const changed = await this.db.transaction(async (tx) => {
        const [after] = await tx
          .update(appointments)
          .set({
            status: APPOINTMENT_STATUS.CANCELLED,
            cancelledReason: reason,
            updatedAt: new Date(),
            updatedBy: actor.id,
          })
          .where(
            this.scope.where(
              appointments,
              actor.clinicId,
              eq(appointments.id, conflict.id),
              eq(appointments.status, before.status),
            ),
          )
          .returning();

        if (after) {
          await this.audit.record(
            {
              clinicId: actor.clinicId,
              userId: actor.id,
              action: AUDIT_ACTION.UPDATE,
              entity: APPOINTMENTS_ENTITY,
              entityId: after.id,
              oldValue: toAppointment(before),
              newValue: toAppointment(after),
            },
            tx,
          );
        }

        return after !== undefined;
      });

      if (!changed) {
        continue;
      }

      cancelled += 1;

      const startsAt = new Date(conflict.startsAt);

      await this.notifications.send({
        clinicId: actor.clinicId,
        to: conflict.patientPhone,
        template: NOTIFICATION_TEMPLATE.BOOKING_CANCELLED,
        appointmentId: conflict.id,
        vars: {
          clinic: clinic?.name ?? "",
          date: shortDate(localDate(startsAt, zone)),
          time: timeIn(zone, startsAt, locale.clock),
        },
      });
    }

    return cancelled;
  }
}
