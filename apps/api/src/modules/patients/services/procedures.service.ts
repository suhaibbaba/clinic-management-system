import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  type OnModuleInit,
} from "@nestjs/common";
import {
  CHART_TYPE,
  PERFORMED_PROCEDURE_STATUS,
  canMoveProcedure,
  type ChartMark,
  type CreateChartMarkInput,
  type CreatePerformedProcedureInput,
  type ListPerformedProceduresQuery,
  type Paginated,
  type PerformedProcedure,
  type UpdatePerformedProcedureInput,
} from "@clinic/shared";
import { and, desc, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import { AuditSnapshotRegistry } from "@api/modules/audit/services/audit-snapshot.registry";
import { ChargesService } from "@api/modules/billing/services/charges.service";
import { ClinicScopeService } from "@api/common/database/clinic-scope.service";
import { toLimitOffset, toPaginated } from "@api/common/database/pagination";
import { type AuthenticatedUser } from "@api/common/types/authenticated-user";
import { DATABASE, type Database, type DatabaseExecutor } from "@api/database/database.module";
import {
  chartMarks,
  doctors,
  performedProcedures,
  specialties,
  visits,
} from "@api/database/schema";
import { LookupsService } from "@api/modules/lookups/services/lookups.service";
import { PatientAccessService } from "@api/modules/patients/services/patient-access.service";
import { ProcedureCatalogService } from "@api/modules/patients/services/procedure-catalog.service";
import { PERFORMED_PROCEDURES_ENTITY } from "@api/common/constants/audit-entities";
import {
  toProcedure,
  ProcedureRow,
  toChartMark,
  assertDiscountWithin,
} from "@api/modules/patients/lib/procedures";

@Injectable()
export class ProceduresService implements OnModuleInit {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly scope: ClinicScopeService,
    private readonly patientAccess: PatientAccessService,
    private readonly catalog: ProcedureCatalogService,
    private readonly charges: ChargesService,
    private readonly auditSnapshots: AuditSnapshotRegistry,
    private readonly lookups: LookupsService,
  ) {}

  onModuleInit(): void {
    this.auditSnapshots.register(PERFORMED_PROCEDURES_ENTITY, async (id, clinicId) => {
      const [row] = await this.db
        .select()
        .from(performedProcedures)
        .where(this.scope.where(performedProcedures, clinicId, eq(performedProcedures.id, id)))
        .limit(1);

      return row ? { ...toProcedure(row) } : null;
    });
  }

  async list(
    actor: AuthenticatedUser,
    query: ListPerformedProceduresQuery,
  ): Promise<Paginated<PerformedProcedure>> {
    if (!(await this.patientAccess.seesClinicalData(actor))) {
      return toPaginated<PerformedProcedure>([], 0, query);
    }

    const filters: (SQL | undefined)[] = [
      await this.patientAccess.assignedFilter(actor, performedProcedures.patientId),
    ];

    if (query.patientId) {
      await this.patientAccess.requirePatientId(actor, query.patientId);
      filters.push(eq(performedProcedures.patientId, query.patientId));
    }
    if (query.visitId) {
      filters.push(eq(performedProcedures.visitId, query.visitId));
    }
    if (query.status) {
      filters.push(eq(performedProcedures.status, query.status));
    }

    const where = this.scope.where(performedProcedures, actor.clinicId, ...filters);
    const { limit, offset } = toLimitOffset(query);

    const [rows, [totals]] = await Promise.all([
      this.db
        .select()
        .from(performedProcedures)
        .where(where)
        .orderBy(desc(performedProcedures.performedAt))
        .limit(limit)
        .offset(offset),
      this.db
        .select({ value: sql<number>`count(*)::int` })
        .from(performedProcedures)
        .where(where),
    ]);

    const marks = await this.marksFor(
      actor.clinicId,
      rows.map((row) => row.id),
    );

    return toPaginated(
      rows.map((row) => toProcedure(row, marks.get(row.id) ?? [])),
      totals?.value ?? 0,
      query,
    );
  }

  async planFor(actor: AuthenticatedUser, patientId: string): Promise<PerformedProcedure[]> {
    await this.patientAccess.requirePatientId(actor, patientId);

    if (!(await this.patientAccess.seesClinicalData(actor))) {
      return [];
    }

    const rows = await this.db
      .select()
      .from(performedProcedures)
      .where(
        this.scope.where(
          performedProcedures,
          actor.clinicId,
          eq(performedProcedures.patientId, patientId),
          inArray(performedProcedures.status, [
            PERFORMED_PROCEDURE_STATUS.PLANNED,
            PERFORMED_PROCEDURE_STATUS.IN_PROGRESS,
          ]),
        ),
      )
      .orderBy(desc(performedProcedures.performedAt), desc(performedProcedures.createdAt));

    const marks = await this.marksFor(
      actor.clinicId,
      rows.map((row) => row.id),
    );

    return rows.map((row) => toProcedure(row, marks.get(row.id) ?? []));
  }

  async findOne(actor: AuthenticatedUser, id: string): Promise<PerformedProcedure> {
    const row = await this.patientAccess.requireRow<ProcedureRow>(actor, performedProcedures, id);
    const marks = await this.marksFor(actor.clinicId, [row.id]);

    return toProcedure(row, marks.get(row.id) ?? []);
  }

  async create(
    actor: AuthenticatedUser,
    input: CreatePerformedProcedureInput,
    executor: DatabaseExecutor = this.db,
  ): Promise<PerformedProcedure> {
    await this.patientAccess.requirePatientId(actor, input.patientId, executor);
    await this.requireDoctor(actor, input.doctorId);

    if (input.visitId) {
      await this.requireVisitOf(actor.clinicId, input.patientId, input.visitId, executor);
    }

    const catalogItem = await this.catalog.requireBillable(actor.clinicId, input.procedureId);
    const price = input.price ?? catalogItem.defaultPrice;

    assertDiscountWithin(price, input.discount);

    await this.assertMarksMatchSpecialty(actor.clinicId, catalogItem.specialtyId, input.chartMarks);

    return executor.transaction(async (tx) => {
      const [row] = await tx
        .insert(performedProcedures)
        .values({
          clinicId: actor.clinicId,
          patientId: input.patientId,
          visitId: input.visitId ?? null,
          doctorId: input.doctorId,
          procedureId: input.procedureId,
          price,
          discount: input.discount,
          discountReason: input.discountReason ?? null,
          status: input.status,
          performedAt: input.performedAt ? new Date(input.performedAt) : new Date(),
          notes: input.notes ?? null,
          createdBy: actor.id,
          updatedBy: actor.id,
        })
        .returning();

      if (!row) {
        throw new Error("Failed to create performed procedure");
      }

      const marks = await this.replaceMarks(tx, actor, row.id, input.chartMarks);

      await this.charges.onProcedureRecorded(tx, {
        clinicId: actor.clinicId,
        patientId: row.patientId,
        performedProcedureId: row.id,
        price: row.price,
        discount: row.discount,
        discountReason: row.discountReason,
        status: row.status,
        actorId: actor.id,
      });

      return toProcedure(row, marks);
    });
  }

  async update(
    actor: AuthenticatedUser,
    id: string,
    input: UpdatePerformedProcedureInput,
  ): Promise<PerformedProcedure> {
    const existing = await this.patientAccess.requireRow<ProcedureRow>(
      actor,
      performedProcedures,
      id,
    );

    if (input.visitId) {
      await this.requireVisitOf(actor.clinicId, existing.patientId, input.visitId);
    }
    if (input.status !== undefined && !canMoveProcedure(existing.status, input.status)) {
      throw new ConflictException(`A ${existing.status} treatment cannot become ${input.status}`);
    }

    const starts =
      existing.status === PERFORMED_PROCEDURE_STATUS.PLANNED &&
      (input.status === PERFORMED_PROCEDURE_STATUS.IN_PROGRESS ||
        input.status === PERFORMED_PROCEDURE_STATUS.DONE);

    if (input.doctorId) {
      await this.requireDoctor(actor, input.doctorId);
    }

    const procedureId = input.procedureId ?? existing.procedureId;
    const catalogItem =
      procedureId === existing.procedureId
        ? await this.catalog.requirePriced(actor.clinicId, procedureId)
        : await this.catalog.requireBillable(actor.clinicId, procedureId);

    assertDiscountWithin(input.price ?? existing.price, input.discount ?? existing.discount);

    if (input.chartMarks) {
      await this.assertMarksMatchSpecialty(
        actor.clinicId,
        catalogItem.specialtyId,
        input.chartMarks,
      );
    }

    return this.db.transaction(async (tx) => {
      const price = input.price ?? existing.price;
      const discount = input.discount ?? existing.discount;
      const status = input.status ?? existing.status;

      if (
        price !== existing.price ||
        discount !== existing.discount ||
        status !== existing.status
      ) {
        await this.charges.assertAmendable(tx, {
          clinicId: actor.clinicId,
          patientId: existing.patientId,
          performedProcedureId: existing.id,
          price,
          discount,
          discountReason: input.discountReason ?? existing.discountReason,
          status,
          actorId: actor.id,
        });
      }

      const [row] = await tx
        .update(performedProcedures)
        .set({
          ...(input.visitId !== undefined && { visitId: input.visitId ?? null }),
          ...(input.doctorId !== undefined && { doctorId: input.doctorId }),
          ...(input.procedureId !== undefined && { procedureId: input.procedureId }),
          ...(input.price !== undefined && { price: input.price }),
          ...(input.discount !== undefined && { discount: input.discount }),
          ...(input.discountReason !== undefined && {
            discountReason: input.discountReason ?? null,
          }),
          ...(input.status !== undefined && { status: input.status }),
          ...(input.performedAt !== undefined
            ? { performedAt: new Date(input.performedAt) }
            : starts && { performedAt: new Date() }),
          ...(input.notes !== undefined && { notes: input.notes ?? null }),
          updatedAt: new Date(),
          updatedBy: actor.id,
        })
        .where(
          this.scope.where(performedProcedures, actor.clinicId, eq(performedProcedures.id, id)),
        )
        .returning();

      if (!row) {
        throw new Error("Failed to update performed procedure");
      }

      const marks = input.chartMarks
        ? await this.replaceMarks(tx, actor, row.id, input.chartMarks)
        : ((await this.marksFor(actor.clinicId, [row.id])).get(row.id) ?? []);

      const rebills =
        row.price !== existing.price ||
        row.discount !== existing.discount ||
        row.status !== existing.status;

      if (rebills) {
        await this.charges.onProcedureAmended(tx, {
          clinicId: actor.clinicId,
          patientId: row.patientId,
          performedProcedureId: row.id,
          price: row.price,
          discount: row.discount,
          discountReason: row.discountReason,
          status: row.status,
          actorId: actor.id,
        });
      }

      return toProcedure(row, marks);
    });
  }

  async softDelete(actor: AuthenticatedUser, id: string): Promise<void> {
    const row = await this.patientAccess.requireRow<ProcedureRow>(actor, performedProcedures, id);

    await this.db.transaction(async (tx) => {
      await this.charges.assertRemovable(tx, actor.clinicId, row.patientId, [id]);
      await this.removeInTransaction(tx, actor, id);
    });
  }

  async removeInTransaction(
    tx: DatabaseExecutor,
    actor: AuthenticatedUser,
    id: string,
  ): Promise<void> {
    const now = new Date();

    await tx
      .update(performedProcedures)
      .set({ deletedAt: now, updatedAt: now, updatedBy: actor.id })
      .where(this.scope.where(performedProcedures, actor.clinicId, eq(performedProcedures.id, id)));

    await tx
      .update(chartMarks)
      .set({ deletedAt: now, updatedAt: now, updatedBy: actor.id })
      .where(this.scope.where(chartMarks, actor.clinicId, eq(chartMarks.performedProcedureId, id)));

    await this.charges.onProcedureReversed(tx, {
      clinicId: actor.clinicId,
      performedProcedureId: id,
      actorId: actor.id,
    });
  }

  private async replaceMarks(
    tx: DatabaseExecutor,
    actor: AuthenticatedUser,
    procedureId: string,
    marks: readonly CreateChartMarkInput[],
  ): Promise<ChartMark[]> {
    const now = new Date();

    await tx
      .update(chartMarks)
      .set({ deletedAt: now, updatedAt: now, updatedBy: actor.id })
      .where(
        this.scope.where(
          chartMarks,
          actor.clinicId,
          eq(chartMarks.performedProcedureId, procedureId),
        ),
      );

    if (marks.length === 0) {
      return [];
    }

    const rows = await tx
      .insert(chartMarks)
      .values(
        marks.map((mark) => ({
          clinicId: actor.clinicId,
          performedProcedureId: procedureId,
          chartType: mark.chartType,
          location: mark.location,
          tooth: mark.chartType === CHART_TYPE.TOOTH_FDI ? mark.location.tooth : null,
          createdBy: actor.id,
          updatedBy: actor.id,
        })),
      )
      .returning();

    return rows.map(toChartMark);
  }

  private async marksFor(
    clinicId: string,
    procedureIds: readonly string[],
  ): Promise<Map<string, ChartMark[]>> {
    if (procedureIds.length === 0) {
      return new Map();
    }

    const rows = await this.db
      .select()
      .from(chartMarks)
      .where(
        this.scope.where(
          chartMarks,
          clinicId,
          inArray(chartMarks.performedProcedureId, [...procedureIds]),
        ),
      );

    const grouped = new Map<string, ChartMark[]>();
    for (const row of rows) {
      const list = grouped.get(row.performedProcedureId) ?? [];
      list.push(toChartMark(row));
      grouped.set(row.performedProcedureId, list);
    }

    return grouped;
  }

  private async assertMarksMatchSpecialty(
    clinicId: string,
    specialtyId: string,
    marks: readonly CreateChartMarkInput[],
  ): Promise<void> {
    if (marks.length === 0) {
      return;
    }

    const [specialty] = await this.db
      .select({ chartType: specialties.chartType })
      .from(specialties)
      .where(this.scope.where(specialties, clinicId, eq(specialties.id, specialtyId)))
      .limit(1);

    if (!specialty) {
      throw new BadRequestException("Specialty not found in this clinic");
    }

    if (specialty.chartType === CHART_TYPE.NONE) {
      throw new BadRequestException("This specialty does not use a chart");
    }

    const mismatched = marks.find((mark) => mark.chartType !== specialty.chartType);
    if (mismatched) {
      throw new BadRequestException(
        `Chart marks must be of type ${specialty.chartType} for this specialty`,
      );
    }

    await this.lookups.assertBodyRegions(
      clinicId,
      marks.flatMap((mark) => (mark.chartType === CHART_TYPE.BODY_REGION ? [mark.location] : [])),
    );
  }

  private async requireVisitOf(
    clinicId: string,
    patientId: string,
    visitId: string,
    executor: DatabaseExecutor = this.db,
  ): Promise<void> {
    const [visit] = await executor
      .select({ id: visits.id })
      .from(visits)
      .where(
        and(
          eq(visits.id, visitId),
          eq(visits.clinicId, clinicId),
          eq(visits.patientId, patientId),
          isNull(visits.deletedAt),
        ),
      )
      .limit(1);

    if (!visit) {
      throw new BadRequestException("That visit belongs to another patient");
    }
  }

  private async requireDoctor(actor: AuthenticatedUser, doctorId: string): Promise<void> {
    const [row] = await this.db
      .select({ id: doctors.id })
      .from(doctors)
      .where(this.scope.where(doctors, actor.clinicId, eq(doctors.id, doctorId)))
      .limit(1);

    if (!row) {
      throw new BadRequestException("Doctor not found in this clinic");
    }
  }
}
