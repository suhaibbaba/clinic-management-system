import { BadRequestException, Inject, Injectable, type OnModuleInit } from "@nestjs/common";
import {
  timeOffCancellationReason,
  type CreateDoctorTimeOffInput,
  type DoctorTimeOff,
  type DoctorTimeOffResult,
  type ListDoctorTimeOffQuery,
  type Paginated,
  type ScheduleConflictOptions,
  type UpdateDoctorTimeOffInput,
} from "@clinic/shared";
import { and, asc, count, eq, gt, lt, type SQL, desc } from "drizzle-orm";
import { AppointmentAccessService } from "@api/modules/appointments/services/appointment-access.service";
import { toDoctorTimeOff } from "@api/common/lib/schedule-rows";
import { AuditSnapshotRegistry } from "@api/modules/audit/services/audit-snapshot.registry";
import { ClinicScopeService } from "@api/common/database/clinic-scope.service";
import { toLimitOffset, toPaginated } from "@api/common/database/pagination";
import { type AuthenticatedUser } from "@api/common/types/authenticated-user";
import { DATABASE, type Database } from "@api/database/database.module";
import { doctors, doctorTimeOff } from "@api/database/schema";
import { ScheduleConflictsService } from "@api/modules/schedule/services/schedule-conflicts.service";
import { DOCTOR_TIME_OFF_ENTITY } from "@api/common/constants/audit-entities";
import { TimeOffRow } from "@api/modules/schedule/lib/doctor-time-off";

@Injectable()
export class DoctorTimeOffService implements OnModuleInit {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly scope: ClinicScopeService,
    private readonly access: AppointmentAccessService,
    private readonly conflicts: ScheduleConflictsService,
    private readonly auditSnapshots: AuditSnapshotRegistry,
  ) {}

  onModuleInit(): void {
    this.auditSnapshots.register(DOCTOR_TIME_OFF_ENTITY, async (id, clinicId) => {
      const [row] = await this.db
        .select()
        .from(doctorTimeOff)
        .where(this.scope.where(doctorTimeOff, clinicId, eq(doctorTimeOff.id, id)))
        .limit(1);

      return row ? { ...toDoctorTimeOff(row) } : null;
    });
  }

  async list(
    actor: AuthenticatedUser,
    doctorId: string,
    query: ListDoctorTimeOffQuery,
  ): Promise<Paginated<DoctorTimeOff>> {
    await this.requireDoctor(actor.clinicId, doctorId);

    const filters: (SQL | undefined)[] = [eq(doctorTimeOff.doctorId, doctorId)];

    if (query.from) {
      filters.push(gt(doctorTimeOff.endsAt, new Date(query.from)));
    }
    if (query.to) {
      filters.push(lt(doctorTimeOff.startsAt, new Date(query.to)));
    }

    const where = this.scope.where(doctorTimeOff, actor.clinicId, ...filters);
    const { limit, offset } = toLimitOffset(query);

    const [rows, [totals]] = await Promise.all([
      this.db
        .select()
        .from(doctorTimeOff)
        .where(where)
        .orderBy(desc(doctorTimeOff.startsAt))
        .limit(limit)
        .offset(offset),
      this.db.select({ value: count() }).from(doctorTimeOff).where(where),
    ]);

    return toPaginated(rows.map(toDoctorTimeOff), totals?.value ?? 0, query);
  }

  async findOne(actor: AuthenticatedUser, id: string): Promise<DoctorTimeOff> {
    return toDoctorTimeOff(
      await this.scope.findOneOrFail<TimeOffRow>(doctorTimeOff, actor.clinicId, id),
    );
  }

  async inRange(
    clinicId: string,
    from: Date,
    to: Date,
    doctorId?: string,
  ): Promise<DoctorTimeOff[]> {
    const rows = await this.db
      .select()
      .from(doctorTimeOff)
      .where(
        this.scope.where(
          doctorTimeOff,
          clinicId,
          and(
            doctorId ? eq(doctorTimeOff.doctorId, doctorId) : undefined,
            lt(doctorTimeOff.startsAt, to),
            gt(doctorTimeOff.endsAt, from),
          ),
        ),
      )
      .orderBy(asc(doctorTimeOff.startsAt));

    return rows.map(toDoctorTimeOff);
  }

  async create(
    actor: AuthenticatedUser,
    doctorId: string,
    input: CreateDoctorTimeOffInput,
    options: ScheduleConflictOptions,
  ): Promise<DoctorTimeOffResult> {
    await this.requireDoctor(actor.clinicId, doctorId);
    await this.access.requireOwnCalendar(actor, doctorId);

    const window = { from: new Date(input.startsAt), to: new Date(input.endsAt) };
    await this.conflicts.requireNotPast(actor.clinicId, window.from);
    const conflicting = await this.conflicts.assertClear(actor.clinicId, window, options, doctorId);

    const [created] = await this.db
      .insert(doctorTimeOff)
      .values({
        clinicId: actor.clinicId,
        doctorId,
        startsAt: window.from,
        endsAt: window.to,
        reason: input.reason,
        createdBy: actor.id,
        updatedBy: actor.id,
      })
      .returning();

    if (!created) {
      throw new Error("Failed to create the time off");
    }

    const cancelled = options.cancelAppointments
      ? await this.conflicts.cancelAll(actor, conflicting, timeOffCancellationReason(created.id))
      : 0;

    return { item: toDoctorTimeOff(created), cancelledAppointments: cancelled };
  }

  async update(
    actor: AuthenticatedUser,
    id: string,
    input: UpdateDoctorTimeOffInput,
    options: ScheduleConflictOptions,
  ): Promise<DoctorTimeOffResult> {
    const existing = await this.scope.findOneOrFail<TimeOffRow>(doctorTimeOff, actor.clinicId, id);

    await this.access.requireOwnCalendar(actor, existing.doctorId);

    const from = input.startsAt ? new Date(input.startsAt) : existing.startsAt;
    const to = input.endsAt ? new Date(input.endsAt) : existing.endsAt;

    if (from >= to) {
      throw new BadRequestException("endsAt must be after startsAt");
    }

    if (from.getTime() !== existing.startsAt.getTime()) {
      await this.conflicts.requireNotPast(actor.clinicId, from);
    }

    if (to.getTime() !== existing.endsAt.getTime()) {
      await this.conflicts.requireNotPast(actor.clinicId, new Date(to.getTime() - 1));
    }

    const grew = from < existing.startsAt || to > existing.endsAt;
    const conflicting = grew
      ? await this.conflicts.assertClear(actor.clinicId, { from, to }, options, existing.doctorId)
      : [];

    await this.db
      .update(doctorTimeOff)
      .set({
        startsAt: from,
        endsAt: to,
        ...(input.reason !== undefined && { reason: input.reason }),
        updatedAt: new Date(),
        updatedBy: actor.id,
      })
      .where(this.scope.where(doctorTimeOff, actor.clinicId, eq(doctorTimeOff.id, id)));

    const cancelled = options.cancelAppointments
      ? await this.conflicts.cancelAll(actor, conflicting, timeOffCancellationReason(id))
      : 0;

    const updated = await this.scope.findOneOrFail<TimeOffRow>(doctorTimeOff, actor.clinicId, id);

    return { item: toDoctorTimeOff(updated), cancelledAppointments: cancelled };
  }

  async softDelete(actor: AuthenticatedUser, id: string): Promise<void> {
    const existing = await this.scope.findOneOrFail<TimeOffRow>(doctorTimeOff, actor.clinicId, id);

    await this.access.requireOwnCalendar(actor, existing.doctorId);

    await this.db
      .update(doctorTimeOff)
      .set({ deletedAt: new Date(), updatedAt: new Date(), updatedBy: actor.id })
      .where(this.scope.where(doctorTimeOff, actor.clinicId, eq(doctorTimeOff.id, id)));
  }

  private async requireDoctor(clinicId: string, doctorId: string): Promise<void> {
    await this.scope.findOneOrFail(doctors, clinicId, doctorId);
  }
}
