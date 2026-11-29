import { ConflictException, Inject, Injectable } from "@nestjs/common";
import { CLINICAL_DELETE_ERROR, TREATMENT_ERROR, toMinorUnits } from "@clinic/shared";
import { eq, sql } from "drizzle-orm";
import { DATABASE, type Database, type DatabaseExecutor } from "@api/database/database.module";
import { charges } from "@api/database/schema";
import {
  ProcedureBillingEvent,
  isBillable,
  currentChargePredicate,
  paidCoverage,
} from "@api/modules/billing/lib/charges";
import { negate } from "@api/common/lib/money";

@Injectable()
export class ChargesService {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async assertRemovable(
    tx: DatabaseExecutor,
    clinicId: string,
    patientId: string,
    performedProcedureIds: readonly string[],
  ): Promise<void> {
    const covered = await this.coveredOf(tx, clinicId, patientId, performedProcedureIds);

    if ([...covered.values()].some((amount) => amount > 0)) {
      throw new ConflictException(CLINICAL_DELETE_ERROR.HAS_PAYMENTS);
    }
  }

  async assertAmendable(tx: DatabaseExecutor, event: ProcedureBillingEvent): Promise<void> {
    const billed = isBillable(event.status)
      ? toMinorUnits(event.price) - toMinorUnits(event.discount)
      : 0;
    const covered = await this.coveredOf(tx, event.clinicId, event.patientId, [
      event.performedProcedureId,
    ]);

    if ((covered.get(event.performedProcedureId) ?? 0) > billed) {
      throw new ConflictException(TREATMENT_ERROR.PAID_ABOVE_PRICE);
    }
  }

  private async coveredOf(
    tx: DatabaseExecutor,
    clinicId: string,
    patientId: string,
    performedProcedureIds: readonly string[],
  ): Promise<Map<string, number>> {
    if (performedProcedureIds.length === 0) {
      return new Map();
    }

    const rows = await tx.execute<{ unit: string; covered: string }>(
      sql`${paidCoverage(clinicId, patientId)}
        select unit::text as unit, covered::text as covered from coverage
        where unit in (${sql.join(
          performedProcedureIds.map((id) => sql`${id}::uuid`),
          sql`, `,
        )})`,
    );

    return new Map([...rows].map((row) => [row.unit, toMinorUnits(row.covered)]));
  }

  async onProcedureRecorded(tx: DatabaseExecutor, event: ProcedureBillingEvent): Promise<void> {
    if (!isBillable(event.status)) {
      return;
    }

    await this.insertCharge(tx, event);
  }

  async onProcedureAmended(tx: DatabaseExecutor, event: ProcedureBillingEvent): Promise<void> {
    await this.reverseCurrentCharge(tx, event.clinicId, event.performedProcedureId, event.actorId);

    if (isBillable(event.status)) {
      await this.insertCharge(tx, event);
    }
  }

  async onProcedureReversed(
    tx: DatabaseExecutor,
    event: Pick<ProcedureBillingEvent, "clinicId" | "performedProcedureId" | "actorId">,
  ): Promise<void> {
    await this.reverseCurrentCharge(tx, event.clinicId, event.performedProcedureId, event.actorId);
  }

  async currentChargeFor(
    clinicId: string,
    performedProcedureId: string,
  ): Promise<typeof charges.$inferSelect | undefined> {
    const [row] = await this.db
      .select()
      .from(charges)
      .where(currentChargePredicate(clinicId, performedProcedureId))
      .limit(1);

    return row;
  }

  private async insertCharge(tx: DatabaseExecutor, event: ProcedureBillingEvent): Promise<void> {
    await tx.insert(charges).values({
      clinicId: event.clinicId,
      patientId: event.patientId,
      performedProcedureId: event.performedProcedureId,
      amount: event.price,
      discount: event.discount,
      discountReason: event.discountReason,
      createdBy: event.actorId,
      updatedBy: event.actorId,
    });
  }

  private async reverseCurrentCharge(
    tx: DatabaseExecutor,
    clinicId: string,
    performedProcedureId: string,
    actorId: string,
  ): Promise<void> {
    const [existing] = await tx
      .select()
      .from(charges)
      .where(currentChargePredicate(clinicId, performedProcedureId))
      .limit(1)
      .for("update");

    if (!existing) {
      return;
    }

    await tx
      .update(charges)
      .set({ reversedAt: new Date(), updatedAt: new Date(), updatedBy: actorId })
      .where(eq(charges.id, existing.id));

    await tx.insert(charges).values({
      clinicId,
      patientId: existing.patientId,
      performedProcedureId,
      amount: negate(existing.amount),
      discount: negate(existing.discount),
      discountReason: existing.discountReason,
      reversesId: existing.id,
      createdBy: actorId,
      updatedBy: actorId,
    });
  }
}
