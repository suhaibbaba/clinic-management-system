import { BadRequestException, Inject, Injectable, type OnModuleInit } from "@nestjs/common";
import {
  clinicLocale,
  type LocalizedText,
  APPOINTMENT_TYPE,
  AUDIT_ACTION,
  canTransitionWaitingListEntry,
  localDate,
  shortDate,
  NOTIFICATION_TEMPLATE,
  WAITING_LIST_PRIORITY,
  WAITING_LIST_PRIORITY_RANK,
  WAITING_LIST_SOURCE,
  WAITING_LIST_STATUS,
  type CreateUrgentRequestInput,
  type CreateWaitingListEntryInput,
  type DeclineWaitingListEntryInput,
  type ListWaitingListQuery,
  type Paginated,
  type PromoteWaitingListEntryInput,
  type UpdateWaitingListEntryInput,
  type WaitingListEntry,
  type WaitingListStatus,
} from "@clinic/shared";
import { asc, eq, isNull, sql, type SQL } from "drizzle-orm";
import { AppointmentsService } from "@api/modules/appointments/services/appointments.service";
import { AuditSnapshotRegistry } from "@api/modules/audit/services/audit-snapshot.registry";
import { ClinicScopeService } from "@api/common/database/clinic-scope.service";
import { toLimitOffset, toPaginated } from "@api/common/database/pagination";
import { type AuthenticatedUser } from "@api/common/types/authenticated-user";
import { DATABASE, type Database, type DatabaseExecutor } from "@api/database/database.module";
import { AuditService } from "@api/modules/audit/services/audit.service";
import { PatientArchiveHooks } from "@api/modules/patients/services/patient-archive-hooks.service";
import { clinics, doctors, patients, users, waitingList } from "@api/database/schema";
import { NotificationsService } from "@api/modules/notifications/services/notifications.service";
import { PatientAccessService } from "@api/modules/patients/services/patient-access.service";
import { PatientRegistrationService } from "@api/modules/patients/services/patient-registration.service";
import { APPOINTMENTS_ENTITY, WAITING_LIST_ENTITY } from "@api/common/constants/audit-entities";
import { toWaitingListEntry, WaitingListRow } from "@api/modules/appointments/lib/waiting-list";
import { timeIn } from "@api/common/lib/time";
import { phoneMatches } from "@api/common/lib/phone";

@Injectable()
export class WaitingListService implements OnModuleInit {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly scope: ClinicScopeService,
    private readonly patientAccess: PatientAccessService,
    private readonly registration: PatientRegistrationService,
    private readonly appointments: AppointmentsService,
    private readonly notifications: NotificationsService,
    private readonly auditSnapshots: AuditSnapshotRegistry,
    private readonly audit: AuditService,
    private readonly archiveHooks: PatientArchiveHooks,
  ) {}

  onModuleInit(): void {
    this.auditSnapshots.register(WAITING_LIST_ENTITY, async (id, clinicId) => {
      const [row] = await this.db
        .select()
        .from(waitingList)
        .where(this.scope.where(waitingList, clinicId, eq(waitingList.id, id)))
        .limit(1);

      return row
        ? {
            patientId: row.patientId,
            doctorId: row.doctorId,
            reason: row.reason,
            priority: row.priority,
            source: row.source,
            status: row.status,
            resolvedAt: row.resolvedAt?.toISOString() ?? null,
            appointmentId: row.appointmentId,
          }
        : null;
    });
    this.archiveHooks.register((actor, patientId, tx) => this.dropOpen(actor, patientId, tx));
  }

  private async dropOpen(
    actor: AuthenticatedUser,
    patientId: string,
    tx: DatabaseExecutor,
  ): Promise<void> {
    const removed = await tx
      .update(waitingList)
      .set({ deletedAt: new Date(), updatedAt: new Date(), updatedBy: actor.id })
      .where(
        this.scope.where(
          waitingList,
          actor.clinicId,
          eq(waitingList.patientId, patientId),
          isNull(waitingList.resolvedAt),
        ),
      )
      .returning();

    for (const row of removed) {
      await this.audit.record(
        {
          clinicId: actor.clinicId,
          userId: actor.id,
          action: AUDIT_ACTION.DELETE,
          entity: WAITING_LIST_ENTITY,
          entityId: row.id,
          oldValue: { patientId: row.patientId, status: row.status, reason: row.reason },
          newValue: null,
        },
        tx,
      );
    }
  }

  async list(
    actor: AuthenticatedUser,
    query: ListWaitingListQuery,
  ): Promise<Paginated<WaitingListEntry>> {
    const filters: (SQL | undefined)[] = [];

    if (!query.includeResolved) {
      filters.push(isNull(waitingList.resolvedAt));
    }
    if (query.doctorId) {
      filters.push(eq(waitingList.doctorId, query.doctorId));
    }
    if (query.source) {
      filters.push(eq(waitingList.source, query.source));
    }
    if (query.status) {
      filters.push(eq(waitingList.status, query.status));
    }

    const where = this.scope.where(waitingList, actor.clinicId, ...filters);
    const { limit, offset } = toLimitOffset(query);

    const [rows, [totals]] = await Promise.all([
      this.entrySelect()
        .where(where)
        .orderBy(
          sql`case ${waitingList.priority}
                when 'urgent' then ${WAITING_LIST_PRIORITY_RANK.urgent}
                when 'high' then ${WAITING_LIST_PRIORITY_RANK.high}
                else ${WAITING_LIST_PRIORITY_RANK.normal}
              end`,
          asc(waitingList.createdAt),
        )
        .limit(limit)
        .offset(offset),
      this.db
        .select({ value: sql<number>`count(*)::int` })
        .from(waitingList)
        .where(where),
    ]);

    return toPaginated(rows.map(toWaitingListEntry), totals?.value ?? 0, query);
  }

  async create(
    actor: AuthenticatedUser,
    input: CreateWaitingListEntryInput,
  ): Promise<WaitingListEntry> {
    if (input.patientId) {
      await this.patientAccess.requirePatientId(actor, input.patientId);
    }

    if (input.doctorId) {
      await this.requireDoctor(actor, input.doctorId);
    }

    const [row] = await this.registration.withPatient(actor, input, (executor, patientId) =>
      executor
        .insert(waitingList)
        .values({
          clinicId: actor.clinicId,
          patientId,
          doctorId: input.doctorId ?? null,
          reason: input.reason ?? null,
          priority: input.priority,
          createdBy: actor.id,
          updatedBy: actor.id,
        })
        .returning({ id: waitingList.id }),
    );

    if (!row) {
      throw new Error("Failed to create the waiting list entry");
    }

    return this.findOne(actor, row.id);
  }

  async update(
    actor: AuthenticatedUser,
    id: string,
    input: UpdateWaitingListEntryInput,
  ): Promise<WaitingListEntry> {
    const existing = await this.scope.findOneOrFail<WaitingListRow>(
      waitingList,
      actor.clinicId,
      id,
    );

    if (existing.resolvedAt) {
      throw new BadRequestException("This entry has already been resolved");
    }

    if (input.doctorId) {
      await this.requireDoctor(actor, input.doctorId);
    }

    await this.db
      .update(waitingList)
      .set({
        ...(input.doctorId !== undefined && { doctorId: input.doctorId ?? null }),
        ...(input.reason !== undefined && { reason: input.reason ?? null }),
        ...(input.priority !== undefined && { priority: input.priority }),
        updatedAt: new Date(),
        updatedBy: actor.id,
      })
      .where(this.scope.where(waitingList, actor.clinicId, eq(waitingList.id, id)));

    return this.findOne(actor, id);
  }

  async markContacted(actor: AuthenticatedUser, id: string): Promise<WaitingListEntry> {
    await this.requireTransition(actor, id, WAITING_LIST_STATUS.CONTACTED);

    await this.db
      .update(waitingList)
      .set({
        status: WAITING_LIST_STATUS.CONTACTED,
        updatedAt: new Date(),
        updatedBy: actor.id,
      })
      .where(this.scope.where(waitingList, actor.clinicId, eq(waitingList.id, id)));

    return this.findOne(actor, id);
  }

  async promote(
    actor: AuthenticatedUser,
    id: string,
    input: PromoteWaitingListEntryInput,
  ): Promise<WaitingListEntry> {
    const existing = await this.requireTransition(actor, id, WAITING_LIST_STATUS.SCHEDULED);

    const appointment = await this.appointments.create(actor, {
      patientId: existing.patientId,
      doctorId: input.doctorId,
      startsAt: input.startsAt,
      type: input.type ?? APPOINTMENT_TYPE.CHECKUP,
      reason: existing.reason,
      ...(input.durationMinutes !== undefined && { durationMinutes: input.durationMinutes }),
      ...(input.force !== undefined && { force: input.force }),
      ...(input.overrideReason !== undefined && { overrideReason: input.overrideReason }),
    });

    await this.audit.record({
      clinicId: actor.clinicId,
      userId: actor.id,
      action: AUDIT_ACTION.CREATE,
      entity: APPOINTMENTS_ENTITY,
      entityId: appointment.id,
      oldValue: null,
      newValue: appointment,
    });

    await this.db
      .update(waitingList)
      .set({
        status: WAITING_LIST_STATUS.SCHEDULED,
        appointmentId: appointment.id,
        resolvedAt: new Date(),
        updatedAt: new Date(),
        updatedBy: actor.id,
      })
      .where(this.scope.where(waitingList, actor.clinicId, eq(waitingList.id, id)));

    const entry = await this.findOne(actor, id);

    if (input.notify) {
      const { locale } = await this.clinicProfile(actor.clinicId);
      const startsAt = new Date(appointment.startsAt);

      await this.notify(actor.clinicId, entry, NOTIFICATION_TEMPLATE.URGENT_SCHEDULED, {
        doctor: appointment.doctorName,
        date: shortDate(localDate(startsAt, locale.timeZone)),
        time: timeIn(locale.timeZone, startsAt, locale.clock),
      });
    }

    return entry;
  }

  async decline(
    actor: AuthenticatedUser,
    id: string,
    input: DeclineWaitingListEntryInput,
  ): Promise<WaitingListEntry> {
    await this.requireTransition(actor, id, WAITING_LIST_STATUS.DECLINED);

    await this.db
      .update(waitingList)
      .set({
        status: WAITING_LIST_STATUS.DECLINED,
        declinedReason: input.reason,
        resolvedAt: new Date(),
        updatedAt: new Date(),
        updatedBy: actor.id,
      })
      .where(this.scope.where(waitingList, actor.clinicId, eq(waitingList.id, id)));

    const entry = await this.findOne(actor, id);

    if (input.notify) {
      await this.notify(actor.clinicId, entry, NOTIFICATION_TEMPLATE.URGENT_DECLINED, {
        reason: input.reason,
      });
    }

    return entry;
  }

  async createUrgentRequest(
    clinicId: string,
    patientId: string,
    input: CreateUrgentRequestInput,
  ): Promise<void> {
    if (input.doctorId) {
      await this.requireClinicDoctor(clinicId, input.doctorId);
    }

    await this.db.insert(waitingList).values({
      clinicId,
      patientId,
      doctorId: input.doctorId ?? null,
      reason: input.complaint,
      priority: WAITING_LIST_PRIORITY.URGENT,
      source: WAITING_LIST_SOURCE.ONLINE,
      status: WAITING_LIST_STATUS.PENDING,
    });
  }

  async openUrgentCount(clinicId: string, phone?: string): Promise<number> {
    const [row] = await this.db
      .select({ value: sql<number>`count(*)::int` })
      .from(waitingList)
      .innerJoin(patients, eq(patients.id, waitingList.patientId))
      .where(
        this.scope.where(
          waitingList,
          clinicId,
          eq(waitingList.source, WAITING_LIST_SOURCE.ONLINE),
          isNull(waitingList.resolvedAt),
          phone === undefined ? undefined : phoneMatches(patients.phone, phone),
        ),
      );

    return row?.value ?? 0;
  }

  async softDelete(actor: AuthenticatedUser, id: string): Promise<void> {
    await this.scope.findOneOrFail<WaitingListRow>(waitingList, actor.clinicId, id);

    await this.db
      .update(waitingList)
      .set({ deletedAt: new Date(), updatedAt: new Date(), updatedBy: actor.id })
      .where(this.scope.where(waitingList, actor.clinicId, eq(waitingList.id, id)));
  }

  async findOne(actor: AuthenticatedUser, id: string): Promise<WaitingListEntry> {
    await this.scope.findOneOrFail<WaitingListRow>(waitingList, actor.clinicId, id);

    const [row] = await this.entrySelect()
      .where(this.scope.where(waitingList, actor.clinicId, eq(waitingList.id, id)))
      .limit(1);

    if (!row) {
      throw new BadRequestException("Waiting list entry not found");
    }

    return toWaitingListEntry(row);
  }

  private entrySelect() {
    return this.db
      .select({
        entry: waitingList,
        patientName: patients.fullName,
        patientPhone: patients.phone,
        doctorName: users.name,
      })
      .from(waitingList)
      .innerJoin(patients, eq(patients.id, waitingList.patientId))
      .leftJoin(doctors, eq(doctors.id, waitingList.doctorId))
      .leftJoin(users, eq(users.id, doctors.userId));
  }

  private async requireDoctor(actor: AuthenticatedUser, doctorId: string): Promise<void> {
    await this.requireClinicDoctor(actor.clinicId, doctorId);
  }

  private async requireClinicDoctor(clinicId: string, doctorId: string): Promise<void> {
    const [row] = await this.db
      .select({ id: doctors.id })
      .from(doctors)
      .where(this.scope.where(doctors, clinicId, eq(doctors.id, doctorId)))
      .limit(1);

    if (!row) {
      throw new BadRequestException("Doctor not found in this clinic");
    }
  }

  private async requireTransition(
    actor: AuthenticatedUser,
    id: string,
    next: WaitingListStatus,
  ): Promise<WaitingListRow> {
    const existing = await this.scope.findOneOrFail<WaitingListRow>(
      waitingList,
      actor.clinicId,
      id,
    );

    if (!canTransitionWaitingListEntry(existing.status, next)) {
      throw new BadRequestException(`A queue entry cannot go from ${existing.status} to ${next}`);
    }

    return existing;
  }

  private async notify(
    clinicId: string,
    entry: WaitingListEntry,
    template: (typeof NOTIFICATION_TEMPLATE)[keyof typeof NOTIFICATION_TEMPLATE],
    vars: Record<string, string | LocalizedText>,
  ): Promise<void> {
    const { name } = await this.clinicProfile(clinicId);

    await this.notifications.send({
      clinicId,
      to: entry.patientPhone,
      template,
      vars: { clinic: name, ...vars },
    });
  }

  private async clinicProfile(clinicId: string) {
    const [row] = await this.db
      .select({ name: clinics.name, country: clinics.country, settings: clinics.settings })
      .from(clinics)
      .where(eq(clinics.id, clinicId))
      .limit(1);

    return { name: row?.name ?? "", locale: clinicLocale(row) };
  }
}
