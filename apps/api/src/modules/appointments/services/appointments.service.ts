import {
  BadRequestException,
  NotFoundException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  type OnModuleInit,
} from "@nestjs/common";
import { clinicTimeZone } from "@api/common/database/clinic-time-zone";
import {
  addDays,
  APPOINTMENT_CANCELLATION,
  APPOINTMENT_OPEN_STATUSES,
  APPOINTMENT_RELEASED_STATUSES,
  APPOINTMENT_STATUS,
  APPOINTMENT_ERROR,
  APPOINTMENT_TIMING_ERROR,
  APPOINTMENT_TYPE,
  appointmentTimingError,
  AUDIT_ACTION,
  canTransitionAppointment,
  clinicLocale,
  instantFromLocal,
  localDate,
  LOOKUP_LIST,
  occupiesSlot,
  type AppointmentStatus,
  type AppointmentTimingError,
  type CalendarAppointment,
  type CalendarFeed,
  type CalendarQuery,
  type CreateAppointmentInput,
  type ListAppointmentsQuery,
  type Paginated,
  type UpdateAppointmentInput,
  type Visit,
} from "@clinic/shared";
import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNull,
  lt,
  lte,
  ne,
  notInArray,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { toAppointment } from "@api/common/lib/appointment-rows";
import { AuditSnapshotRegistry } from "@api/modules/audit/services/audit-snapshot.registry";
import { AppointmentAccessService } from "@api/modules/appointments/services/appointment-access.service";
import { AvailabilityService } from "@api/modules/appointments/services/availability.service";
import { annualOccurrences, toClinicClosure, toDoctorTimeOff } from "@api/common/lib/schedule-rows";
import { ClinicScopeService } from "@api/common/database/clinic-scope.service";
import { toLimitOffset, toPaginated } from "@api/common/database/pagination";
import { type AuthenticatedUser } from "@api/common/types/authenticated-user";
import { DATABASE, type Database, type DatabaseExecutor } from "@api/database/database.module";
import { AuditService } from "@api/modules/audit/services/audit.service";
import { PatientArchiveHooks } from "@api/modules/patients/services/patient-archive-hooks.service";
import {
  appointments,
  clinicClosures,
  clinics,
  doctors,
  doctorTimeOff,
  patients,
  users,
  visits,
} from "@api/database/schema";
import { PatientAccessService } from "@api/modules/patients/services/patient-access.service";
import { PatientRegistrationService } from "@api/modules/patients/services/patient-registration.service";
import { toVisit } from "@api/common/lib/visits";
import { LookupsService } from "@api/modules/lookups/services/lookups.service";
import { EXCLUSION_VIOLATION, DEADLOCK } from "@api/common/constants/postgres-errors";
import { APPOINTMENTS_ENTITY } from "@api/common/constants/audit-entities";
import {
  toCalendarAppointment,
  AppointmentRow,
  calendarRangeStart,
  calendarRangeEnd,
  hasSqlState,
  type AvailabilityOverride,
  type RequestedSlot,
} from "@api/modules/appointments/lib/appointments";

@Injectable()
export class AppointmentsService implements OnModuleInit {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly lookups: LookupsService,
    private readonly scope: ClinicScopeService,
    private readonly patientAccess: PatientAccessService,
    private readonly registration: PatientRegistrationService,
    private readonly access: AppointmentAccessService,
    private readonly availability: AvailabilityService,
    private readonly auditSnapshots: AuditSnapshotRegistry,
    private readonly audit: AuditService,
    private readonly archiveHooks: PatientArchiveHooks,
  ) {}

  onModuleInit(): void {
    this.auditSnapshots.register(APPOINTMENTS_ENTITY, async (id, clinicId) => {
      const [row] = await this.db
        .select()
        .from(appointments)
        .where(this.scope.where(appointments, clinicId, eq(appointments.id, id)))
        .limit(1);

      return row ? { ...toAppointment(row) } : null;
    });
    this.archiveHooks.register((actor, patientId, tx) => this.cancelUpcoming(actor, patientId, tx));
  }

  private async cancelUpcoming(
    actor: AuthenticatedUser,
    patientId: string,
    tx: DatabaseExecutor,
  ): Promise<void> {
    const rows = await tx
      .select()
      .from(appointments)
      .where(
        this.scope.where(
          appointments,
          actor.clinicId,
          eq(appointments.patientId, patientId),
          inArray(appointments.status, [
            APPOINTMENT_STATUS.REQUESTED,
            APPOINTMENT_STATUS.CONFIRMED,
          ]),
          gte(appointments.startsAt, new Date()),
        ),
      );

    for (const row of rows) {
      const [after] = await tx
        .update(appointments)
        .set({
          status: APPOINTMENT_STATUS.CANCELLED,
          cancelledReason: APPOINTMENT_CANCELLATION.PATIENT_ARCHIVED,
          updatedAt: new Date(),
          updatedBy: actor.id,
        })
        .where(this.scope.where(appointments, actor.clinicId, eq(appointments.id, row.id)))
        .returning();

      await this.audit.record(
        {
          clinicId: actor.clinicId,
          userId: actor.id,
          action: AUDIT_ACTION.UPDATE,
          entity: APPOINTMENTS_ENTITY,
          entityId: row.id,
          oldValue: toAppointment(row),
          newValue: after ? toAppointment(after) : null,
        },
        tx,
      );
    }
  }

  async list(
    actor: AuthenticatedUser,
    query: ListAppointmentsQuery,
  ): Promise<Paginated<CalendarAppointment>> {
    const filters: (SQL | undefined)[] = [
      await this.access.readableFilter(actor, appointments.doctorId),
    ];

    if (query.patientId) {
      await this.patientAccess.requirePatientId(actor, query.patientId);
      filters.push(eq(appointments.patientId, query.patientId));
    }
    if (query.doctorId) {
      filters.push(eq(appointments.doctorId, query.doctorId));
    }
    if (query.status) {
      filters.push(eq(appointments.status, query.status));
    }

    const timeZone = await clinicTimeZone(this.db, actor.clinicId);

    if (query.from) {
      filters.push(gte(appointments.startsAt, instantFromLocal(query.from, 0, timeZone)));
    }
    if (query.to) {
      filters.push(lt(appointments.startsAt, instantFromLocal(addDays(query.to, 1), 0, timeZone)));
    }
    if (query.overdue) {
      filters.push(
        inArray(appointments.status, [...APPOINTMENT_OPEN_STATUSES]),
        lt(appointments.startsAt, instantFromLocal(localDate(new Date(), timeZone), 0, timeZone)),
      );
    }

    const where = this.scope.where(appointments, actor.clinicId, ...filters);
    const { limit, offset } = toLimitOffset(query);

    const [rows, [totals]] = await Promise.all([
      this.calendarSelect()
        .where(where)
        .orderBy(query.overdue ? desc(appointments.startsAt) : asc(appointments.startsAt))
        .limit(limit)
        .offset(offset),
      this.db
        .select({ value: sql<number>`count(*)::int` })
        .from(appointments)
        .where(where),
    ]);

    return toPaginated(rows.map(toCalendarAppointment), totals?.value ?? 0, query);
  }

  async findOne(actor: AuthenticatedUser, id: string): Promise<CalendarAppointment> {
    await this.scope.findOneOrFail<AppointmentRow>(appointments, actor.clinicId, id);

    const [row] = await this.calendarSelect()
      .where(
        this.scope.where(
          appointments,
          actor.clinicId,
          eq(appointments.id, id),
          await this.access.readableFilter(actor, appointments.doctorId),
        ),
      )
      .limit(1);

    if (!row) {
      throw new NotFoundException("Resource not found");
    }

    return toCalendarAppointment(row);
  }

  async calendar(actor: AuthenticatedUser, query: CalendarQuery): Promise<CalendarFeed> {
    const { timeZone, weekStart } = await this.localeOf(actor.clinicId);
    const from = query.to ? query.date : calendarRangeStart(query.date, query.range, weekStart);
    const to = query.to ? addDays(query.to, 1) : calendarRangeEnd(from, query.range);
    const fromInstant = instantFromLocal(from, 0, timeZone);
    const toInstant = instantFromLocal(to, 0, timeZone);

    const [rows, closures, absences] = await Promise.all([
      this.calendarSelect()
        .where(
          this.scope.where(
            appointments,
            actor.clinicId,
            and(
              gte(appointments.startsAt, fromInstant),
              lt(appointments.startsAt, toInstant),
              query.doctorId ? eq(appointments.doctorId, query.doctorId) : undefined,
              await this.access.readableFilter(actor, appointments.doctorId),
            ),
          ),
        )
        .orderBy(asc(appointments.startsAt)),

      this.db
        .select()
        .from(clinicClosures)
        .where(
          this.scope.where(
            clinicClosures,
            actor.clinicId,
            or(
              eq(clinicClosures.isAnnual, true),
              and(lte(clinicClosures.startsOn, addDays(to, -1)), gte(clinicClosures.endsOn, from)),
            ),
          ),
        )
        .orderBy(asc(clinicClosures.startsOn)),

      this.db
        .select()
        .from(doctorTimeOff)
        .where(
          this.scope.where(
            doctorTimeOff,
            actor.clinicId,
            and(
              query.doctorId ? eq(doctorTimeOff.doctorId, query.doctorId) : undefined,
              lt(doctorTimeOff.startsAt, toInstant),
              gt(doctorTimeOff.endsAt, fromInstant),
            ),
          ),
        )
        .orderBy(asc(doctorTimeOff.startsAt)),
    ]);

    return {
      from,
      to,
      appointments: rows.map(toCalendarAppointment),
      closures: closures
        .flatMap((row) => annualOccurrences(toClinicClosure(row), from, addDays(to, -1)))
        .sort((a, b) => a.startsOn.localeCompare(b.startsOn)),
      timeOff: absences.map(toDoctorTimeOff),
    };
  }

  async create(
    actor: AuthenticatedUser,
    input: CreateAppointmentInput,
  ): Promise<CalendarAppointment> {
    await this.lookups.assertOptionalCode(actor.clinicId, LOOKUP_LIST.APPOINTMENT_TYPE, input.type);

    if (input.patientId) {
      await this.patientAccess.requirePatientId(actor, input.patientId);
    }

    await this.access.requireOwnCalendar(actor, input.doctorId);
    await this.requireNotBeforeToday(actor.clinicId, new Date(input.startsAt));

    const duration = input.durationMinutes ?? (await this.defaultDuration(actor, input.doctorId));
    const overrideReason = await this.requireBookable(
      actor,
      {
        doctorId: input.doctorId,
        startsAt: new Date(input.startsAt),
        durationMinutes: duration,
        patientId: input.patientId,
      },
      input,
    );

    const row = await this.insert(() =>
      this.registration.withPatient(actor, input, (executor, patientId) =>
        executor
          .insert(appointments)
          .values({
            clinicId: actor.clinicId,
            patientId,
            doctorId: input.doctorId,
            startsAt: new Date(input.startsAt),
            durationMinutes: duration,
            type: input.type ?? APPOINTMENT_TYPE.CHECKUP,
            status: APPOINTMENT_STATUS.CONFIRMED,
            reason: input.reason ?? null,
            notes: input.notes ?? null,
            overrideReason,
            createdBy: actor.id,
            updatedBy: actor.id,
          })
          .returning(),
      ),
    );

    return this.findOne(actor, row.id);
  }

  async update(
    actor: AuthenticatedUser,
    id: string,
    input: UpdateAppointmentInput,
  ): Promise<CalendarAppointment> {
    await this.lookups.assertOptionalCode(actor.clinicId, LOOKUP_LIST.APPOINTMENT_TYPE, input.type);

    const existing = await this.scope.findOneOrFail<AppointmentRow>(
      appointments,
      actor.clinicId,
      id,
    );

    await this.access.requireOwnCalendar(actor, existing.doctorId);

    if (input.doctorId) {
      await this.access.requireOwnCalendar(actor, input.doctorId);
    }

    if (!occupiesSlot(existing.status) || existing.status === APPOINTMENT_STATUS.COMPLETED) {
      throw new BadRequestException(APPOINTMENT_ERROR.CLOSED);
    }

    if (
      input.startsAt !== undefined &&
      new Date(input.startsAt).getTime() !== existing.startsAt.getTime()
    ) {
      await this.requireNotBeforeToday(actor.clinicId, new Date(input.startsAt));
    }

    const moved =
      (input.doctorId !== undefined && input.doctorId !== existing.doctorId) ||
      (input.startsAt !== undefined &&
        new Date(input.startsAt).getTime() !== existing.startsAt.getTime()) ||
      (input.durationMinutes !== undefined && input.durationMinutes !== existing.durationMinutes);
    const overrideReason = moved
      ? await this.requireBookable(
          actor,
          {
            doctorId: input.doctorId ?? existing.doctorId,
            startsAt: input.startsAt ? new Date(input.startsAt) : existing.startsAt,
            durationMinutes: input.durationMinutes ?? existing.durationMinutes,
            patientId: existing.patientId,
            excludeAppointmentId: existing.id,
          },
          input,
        )
      : existing.overrideReason;

    await this.insert(() =>
      this.db
        .update(appointments)
        .set({
          ...(input.doctorId !== undefined && { doctorId: input.doctorId }),
          ...(input.startsAt !== undefined && { startsAt: new Date(input.startsAt) }),
          ...(input.durationMinutes !== undefined && { durationMinutes: input.durationMinutes }),
          ...(input.type !== undefined && { type: input.type }),
          ...(input.reason !== undefined && { reason: input.reason ?? null }),
          ...(input.notes !== undefined && { notes: input.notes ?? null }),
          overrideReason,
          updatedAt: new Date(),
          updatedBy: actor.id,
        })
        .where(this.scope.where(appointments, actor.clinicId, eq(appointments.id, id)))
        .returning(),
    );

    return this.findOne(actor, id);
  }

  async changeStatus(
    actor: AuthenticatedUser,
    id: string,
    next: AppointmentStatus,
    cancelledReason?: string,
  ): Promise<CalendarAppointment> {
    const existing = await this.scope.findOneOrFail<AppointmentRow>(
      appointments,
      actor.clinicId,
      id,
    );

    await this.access.requireOwnCalendar(actor, existing.doctorId);

    if (!canTransitionAppointment(existing.status, next)) {
      throw new BadRequestException(APPOINTMENT_ERROR.BAD_TRANSITION);
    }

    if (next === APPOINTMENT_STATUS.CANCELLED && !cancelledReason?.trim()) {
      throw new BadRequestException(APPOINTMENT_ERROR.CANCEL_NEEDS_REASON);
    }

    const timingError = await this.timingError(actor.clinicId, existing.startsAt, next);

    if (timingError) {
      throw new BadRequestException(timingError);
    }

    await this.db
      .update(appointments)
      .set({
        status: next,
        ...(next === APPOINTMENT_STATUS.CANCELLED && { cancelledReason: cancelledReason ?? null }),
        updatedAt: new Date(),
        updatedBy: actor.id,
      })
      .where(this.scope.where(appointments, actor.clinicId, eq(appointments.id, id)));

    return this.findOne(actor, id);
  }

  private async requireBookable(
    actor: AuthenticatedUser,
    slot: RequestedSlot,
    override: AvailabilityOverride,
  ): Promise<string | null> {
    const problem = !(await this.availability.isBookable(actor.clinicId, slot, {
      ignoreBooked: true,
    }))
      ? APPOINTMENT_ERROR.UNAVAILABLE
      : (await this.patientBusy(actor.clinicId, slot))
        ? APPOINTMENT_ERROR.PATIENT_BUSY
        : null;

    if (problem === null) {
      return null;
    }

    if (override.force !== true) {
      throw new ConflictException(problem);
    }

    if (!(await this.access.mayOverrideAvailability(actor))) {
      throw new ForbiddenException("You may not book outside the available times");
    }

    return override.overrideReason ?? null;
  }

  private async patientBusy(clinicId: string, slot: RequestedSlot): Promise<boolean> {
    if (!slot.patientId) {
      return false;
    }

    const endsAt = new Date(slot.startsAt.getTime() + slot.durationMinutes * 60_000);
    const [row] = await this.db
      .select({ id: appointments.id })
      .from(appointments)
      .where(
        this.scope.where(
          appointments,
          clinicId,
          eq(appointments.patientId, slot.patientId),
          ne(appointments.doctorId, slot.doctorId),
          notInArray(appointments.status, [...APPOINTMENT_RELEASED_STATUSES]),
          lt(appointments.startsAt, endsAt),
          sql`${appointments.startsAt} + make_interval(mins => ${appointments.durationMinutes}) > ${slot.startsAt.toISOString()}::timestamptz`,
          slot.excludeAppointmentId ? ne(appointments.id, slot.excludeAppointmentId) : undefined,
        ),
      )
      .limit(1);

    return row !== undefined;
  }

  private async localeOf(clinicId: string): Promise<{ timeZone: string; weekStart: number }> {
    const [row] = await this.db
      .select({ country: clinics.country, settings: clinics.settings })
      .from(clinics)
      .where(eq(clinics.id, clinicId))
      .limit(1);

    return clinicLocale(row);
  }

  async countOn(
    actor: AuthenticatedUser,
    date: string,
    statuses: readonly AppointmentStatus[],
    doctorId?: string,
  ): Promise<number> {
    const timeZone = await clinicTimeZone(this.db, actor.clinicId);
    const [row] = await this.db
      .select({ value: sql<number>`count(*)::int` })
      .from(appointments)
      .innerJoin(patients, and(eq(patients.id, appointments.patientId), isNull(patients.deletedAt)))
      .where(
        this.scope.where(
          appointments,
          actor.clinicId,
          await this.access.readableFilter(actor, appointments.doctorId),
          doctorId ? eq(appointments.doctorId, doctorId) : undefined,
          inArray(appointments.status, [...statuses]),
          gte(appointments.startsAt, instantFromLocal(date, 0, timeZone)),
          lt(appointments.startsAt, instantFromLocal(addDays(date, 1), 0, timeZone)),
        ),
      );

    return row?.value ?? 0;
  }

  private async requireNotBeforeToday(clinicId: string, startsAt: Date): Promise<void> {
    const timeZone = await clinicTimeZone(this.db, clinicId);

    if (localDate(startsAt, timeZone) < localDate(new Date(), timeZone)) {
      throw new BadRequestException(APPOINTMENT_TIMING_ERROR.DAY_PASSED);
    }
  }

  async timingError(
    clinicId: string,
    startsAt: Date,
    next: AppointmentStatus,
  ): Promise<AppointmentTimingError | null> {
    const timeZone = await clinicTimeZone(this.db, clinicId);
    const now = new Date();

    return appointmentTimingError(next, {
      day: localDate(startsAt, timeZone),
      today: localDate(now, timeZone),
      startsAt,
      now,
    });
  }

  async convertToVisit(actor: AuthenticatedUser, id: string): Promise<Visit> {
    const existing = await this.scope.findOneOrFail<AppointmentRow>(
      appointments,
      actor.clinicId,
      id,
    );

    await this.access.requireOwnCalendar(actor, existing.doctorId);

    if (existing.visitId) {
      throw new BadRequestException(APPOINTMENT_ERROR.HAS_VISIT);
    }

    if (
      existing.status !== APPOINTMENT_STATUS.ARRIVED &&
      existing.status !== APPOINTMENT_STATUS.IN_PROGRESS
    ) {
      throw new BadRequestException(APPOINTMENT_ERROR.NOT_ARRIVED);
    }

    return this.db.transaction(async (tx) => {
      const [visit] = await tx
        .insert(visits)
        .values({
          clinicId: actor.clinicId,
          patientId: existing.patientId,
          doctorId: existing.doctorId,
          visitDate: new Date(),
          complaint: existing.reason,
          createdBy: actor.id,
          updatedBy: actor.id,
        })
        .returning();

      if (!visit) {
        throw new Error("Failed to create the visit");
      }

      await tx
        .update(appointments)
        .set({
          visitId: visit.id,
          status: canTransitionAppointment(existing.status, APPOINTMENT_STATUS.IN_PROGRESS)
            ? APPOINTMENT_STATUS.IN_PROGRESS
            : existing.status,
          updatedAt: new Date(),
          updatedBy: actor.id,
        })
        .where(this.scope.where(appointments, actor.clinicId, eq(appointments.id, id)));

      return toVisit(visit);
    });
  }

  async softDelete(actor: AuthenticatedUser, id: string): Promise<void> {
    await this.scope.findOneOrFail<AppointmentRow>(appointments, actor.clinicId, id);

    await this.db
      .update(appointments)
      .set({ deletedAt: new Date(), updatedAt: new Date(), updatedBy: actor.id })
      .where(this.scope.where(appointments, actor.clinicId, eq(appointments.id, id)));
  }

  private async insert(write: () => Promise<AppointmentRow[]>): Promise<AppointmentRow> {
    let rows: AppointmentRow[];

    try {
      rows = await this.writeOnce(write);
    } catch (error) {
      if (hasSqlState(error, EXCLUSION_VIOLATION)) {
        throw new ConflictException(APPOINTMENT_ERROR.SLOT_TAKEN);
      }

      throw error;
    }

    const row = rows[0];

    if (!row) {
      throw new Error("Failed to write the appointment");
    }

    return row;
  }

  private async writeOnce(write: () => Promise<AppointmentRow[]>): Promise<AppointmentRow[]> {
    try {
      return await write();
    } catch (error) {
      if (!hasSqlState(error, DEADLOCK)) {
        throw error;
      }

      return write();
    }
  }

  private calendarSelect() {
    return this.db
      .select({
        appointment: appointments,
        patientName: patients.fullName,
        patientFirstName: patients.firstName,
        patientLastName: patients.lastName,
        patientPhone: patients.phone,
        patientFileNumber: patients.fileNumber,
        patientUnverified: sql<boolean>`${patients.createdBy} is null`,
        doctorName: users.name,
      })
      .from(appointments)
      .innerJoin(patients, eq(patients.id, appointments.patientId))
      .innerJoin(
        doctors,
        and(eq(doctors.id, appointments.doctorId), eq(doctors.clinicId, appointments.clinicId)),
      )
      .innerJoin(users, eq(users.id, doctors.userId));
  }

  private async defaultDuration(actor: AuthenticatedUser, doctorId: string): Promise<number> {
    const [row] = await this.db
      .select({ duration: doctors.defaultAppointmentDurationMinutes })
      .from(doctors)
      .where(this.scope.where(doctors, actor.clinicId, eq(doctors.id, doctorId)))
      .limit(1);

    if (!row) {
      throw new BadRequestException("Doctor not found in this clinic");
    }

    return row.duration;
  }

  async localToday(clinicId: string): Promise<string> {
    return localDate(new Date(), await clinicTimeZone(this.db, clinicId));
  }
}
