import { type Money, type PerformedProcedureStatus } from "@clinic/shared";
import { BILLABLE_STATUSES } from "@api/modules/billing/constants";
import { type SQL, and, eq, isNull, sql } from "drizzle-orm";
import { charges } from "@api/database/schema";

export interface ProcedureBillingEvent {
  readonly clinicId: string;
  readonly patientId: string;
  readonly performedProcedureId: string;
  readonly price: Money;
  readonly discount: Money;
  readonly discountReason: string | null;
  readonly status: PerformedProcedureStatus;
  readonly actorId: string;
}

export function isBillable(status: PerformedProcedureStatus): boolean {
  return BILLABLE_STATUSES.includes(status);
}

export function currentChargePredicate(clinicId: string, performedProcedureId: string): SQL {
  const predicate = and(
    eq(charges.clinicId, clinicId),
    eq(charges.performedProcedureId, performedProcedureId),
    isNull(charges.deletedAt),
    isNull(charges.reversesId),
    isNull(charges.reversedAt),
  );

  /* istanbul ignore next -- `and` only returns undefined with no arguments. */
  if (!predicate) {
    throw new Error("Failed to build a charge predicate");
  }

  return predicate;
}

export function paidCoverage(clinicId: string, patientId: string): SQL {
  return sql`
    with units as (
      select coalesce(performed_procedure_id, id) as unit,
             min(created_at) as first_at,
             sum(amount - discount) as charged
      from charges
      where clinic_id = ${clinicId} and patient_id = ${patientId} and deleted_at is null
      group by coalesce(performed_procedure_id, id)
    ),
    ordered as (
      select units.*,
             coalesce(sum(charged) over (
               order by first_at, unit rows between unbounded preceding and 1 preceding
             ), 0) as before
      from units
      where charged > 0
    ),
    received as (
      select coalesce(sum(amount), 0) as total from payments
      where clinic_id = ${clinicId} and patient_id = ${patientId} and deleted_at is null
    ),
    coverage as (
      select ordered.unit, greatest(least(received.total - ordered.before, ordered.charged), 0) as covered
      from ordered cross join received
    )`;
}
