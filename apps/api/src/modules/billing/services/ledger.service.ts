import { Inject, Injectable } from "@nestjs/common";
import {
  addMoney,
  DEFAULT_OVERDUE_AFTER_DAYS,
  formatMinorUnits,
  OVERDUE_AFTER_DAYS_SETTING,
  LEDGER_ENTRY_KIND,
  subtractMoney,
  toMinorUnits,
  type Money,
  type PatientBalance,
  type Statement,
  type StatementEntry,
  type StatementQuery,
} from "@clinic/shared";
import { and, eq, isNull, sql, type SQL } from "drizzle-orm";
import { type PgColumn } from "drizzle-orm/pg-core";
import { DATABASE, type Database } from "@api/database/database.module";
import {
  charges,
  payments,
  performedProcedures,
  procedureCatalog,
  users,
} from "@api/database/schema";
import { PeriodTotals, StatementOptions, LedgerLine } from "@api/modules/billing/lib/ledger";
import { normalise } from "@api/common/lib/money";
import { clinicDocumentLanguage, inLanguage } from "@api/common/database/clinic-language";

@Injectable()
export class LedgerService {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  static balanceOf(clinicId: string, patientId: PgColumn | SQL | string): SQL {
    return sql`(
      coalesce((
        select sum(amount - discount) from charges
        where clinic_id = ${clinicId} and patient_id = ${patientId} and deleted_at is null
      ), 0)
      - coalesce((
        select sum(amount) from payments
        where clinic_id = ${clinicId} and patient_id = ${patientId} and deleted_at is null
      ), 0)
    )`;
  }

  static owesFilter(clinicId: string, patientId: PgColumn): SQL {
    return sql`${LedgerService.balanceOf(clinicId, patientId)} > 0`;
  }

  static owingSince(clinicId: string, patientId: PgColumn | SQL | string): SQL {
    return sql`coalesce(
      (
        select max(created_at) from payments
        where clinic_id = ${clinicId} and patient_id = ${patientId} and deleted_at is null
          and amount > 0 and reverses_id is null and reversed_at is null
      ),
      (
        select min(created_at) from charges
        where clinic_id = ${clinicId} and patient_id = ${patientId} and deleted_at is null
          and reverses_id is null
      )
    )`;
  }

  static overdueFilter(
    clinicId: string,
    patientId: PgColumn | SQL | string,
    afterDays: number | undefined,
  ): SQL {
    const days =
      afterDays === undefined
        ? sql`(
            select case
              when jsonb_typeof(settings -> ${OVERDUE_AFTER_DAYS_SETTING}::text) = 'number' then (
                select case when days > 0 and days = floor(days) then days::int
                  else ${DEFAULT_OVERDUE_AFTER_DAYS}::int end
                from (select (settings ->> ${OVERDUE_AFTER_DAYS_SETTING}::text)::numeric as days) setting
              )
              else ${DEFAULT_OVERDUE_AFTER_DAYS}::int
            end
            from clinics where id = ${clinicId}
          )`
        : sql`${afterDays}::int`;

    return sql`(
      ${LedgerService.balanceOf(clinicId, patientId)} > 0
      and ${LedgerService.owingSince(clinicId, patientId)} < now() - make_interval(days => ${days})
    )`;
  }

  async balanceFor(clinicId: string, patientId: string): Promise<PatientBalance> {
    const rows = await this.db.execute<{
      charged: string;
      paid: string;
      last_payment_at: Date | string | null;
    }>(sql`
      select
        coalesce((
          select sum(amount - discount) from charges
          where clinic_id = ${clinicId} and patient_id = ${patientId} and deleted_at is null
        ), 0)::text as charged,
        coalesce((
          select sum(amount) from payments
          where clinic_id = ${clinicId} and patient_id = ${patientId} and deleted_at is null
        ), 0)::text as paid,
        (
          select max(created_at) from payments
          where clinic_id = ${clinicId} and patient_id = ${patientId}
            and deleted_at is null and amount > 0
        ) as last_payment_at
    `);

    const row = rows[0];
    const charged = normalise(row?.charged ?? "0");
    const paid = normalise(row?.paid ?? "0");

    return {
      patientId,
      charged,
      paid,
      balance: subtractMoney(charged, paid),
      lastPaymentAt: row?.last_payment_at ? new Date(row.last_payment_at).toISOString() : null,
    };
  }

  async totalsBetween(clinicId: string, from: Date, to: Date): Promise<PeriodTotals> {
    const start = sql`${from.toISOString()}::timestamptz`;
    const end = sql`${to.toISOString()}::timestamptz`;
    const rows = await this.db.execute<{
      charged: string;
      collected: string;
      payments: number;
    }>(sql`
      select
        coalesce((
          select sum(amount - discount) from charges
          where clinic_id = ${clinicId} and deleted_at is null
            and created_at >= ${start} and created_at < ${end}
        ), 0)::text as charged,
        coalesce((
          select sum(amount) from payments
          where clinic_id = ${clinicId} and deleted_at is null
            and created_at >= ${start} and created_at < ${end}
        ), 0)::text as collected,
        (
          select count(*)::int from payments
          where clinic_id = ${clinicId} and deleted_at is null
            and created_at >= ${start} and created_at < ${end}
        ) as payments
    `);

    const row = rows[0];

    return {
      charged: normalise(row?.charged ?? "0"),
      collected: normalise(row?.collected ?? "0"),
      payments: row?.payments ?? 0,
    };
  }

  async balancesFor(clinicId: string, patientIds: readonly string[]): Promise<Map<string, Money>> {
    if (patientIds.length === 0) {
      return new Map();
    }

    const ids = sql.join(
      patientIds.map((id) => sql`${id}::uuid`),
      sql`, `,
    );

    const rows = await this.db.execute<{ patient_id: string; balance: string }>(sql`
      with scoped as (select unnest(array[${ids}]) as patient_id)
      select s.patient_id::text as patient_id,
             (
               coalesce((
                 select sum(amount - discount) from charges
                 where clinic_id = ${clinicId} and patient_id = s.patient_id and deleted_at is null
               ), 0)
               - coalesce((
                 select sum(amount) from payments
                 where clinic_id = ${clinicId} and patient_id = s.patient_id and deleted_at is null
               ), 0)
             )::text as balance
      from scoped s
    `);

    return new Map([...rows].map((row) => [row.patient_id, normalise(row.balance)]));
  }

  async statementFor(
    clinicId: string,
    patientId: string,
    query: StatementQuery,
    options: StatementOptions = {},
  ): Promise<Statement> {
    const from = query.from ? new Date(query.from) : null;
    const to = query.to ? new Date(query.to) : null;

    const [chargeRows, paymentRows, language] = await Promise.all([
      this.db
        .select({
          id: charges.id,
          createdAt: charges.createdAt,
          amount: charges.amount,
          discount: charges.discount,
          note: charges.note,
          reversesId: charges.reversesId,
          reversedAt: charges.reversedAt,
          procedureName: procedureCatalog.name,
        })
        .from(charges)
        .leftJoin(performedProcedures, eq(performedProcedures.id, charges.performedProcedureId))
        .leftJoin(procedureCatalog, eq(procedureCatalog.id, performedProcedures.procedureId))
        .where(
          and(
            eq(charges.clinicId, clinicId),
            eq(charges.patientId, patientId),
            isNull(charges.deletedAt),
          ),
        ),
      this.db
        .select({
          payment: payments,
          deletedByName: users.name,
        })
        .from(payments)
        .leftJoin(users, eq(users.id, payments.updatedBy))
        .where(
          and(
            eq(payments.clinicId, clinicId),
            eq(payments.patientId, patientId),
            options.includeDeleted ? undefined : isNull(payments.deletedAt),
          ),
        ),
      clinicDocumentLanguage(this.db, clinicId),
    ]);

    const lines: LedgerLine[] = [
      ...chargeRows.map((row) => ({
        id: row.id,
        kind: LEDGER_ENTRY_KIND.CHARGE,
        occurredAt: row.createdAt,
        amount: subtractMoney(row.amount, row.discount),
        description: row.procedureName ? inLanguage(row.procedureName, language) : (row.note ?? ""),
        receiptNumber: null,
        isReversal: row.reversesId !== null,
        isReversed: row.reversedAt !== null,
        note: row.note,
        deletedAt: null,
        deletedBy: null,
      })),
      ...paymentRows.map(({ payment: row, deletedByName }) => ({
        id: row.id,
        kind: LEDGER_ENTRY_KIND.PAYMENT,
        occurredAt: row.createdAt,
        amount: formatMinorUnits(-toMinorUnits(row.amount)),
        description: row.note ?? "",
        receiptNumber: row.receiptNumber,
        isReversal: row.reversesId !== null,
        isReversed: row.reversedAt !== null,
        note: row.note,
        deletedAt: row.deletedAt,
        deletedBy: row.deletedAt && deletedByName !== null ? deletedByName : null,
      })),
    ].sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime() || a.id.localeCompare(b.id));

    let running: Money = "0.00";
    let opening: Money = "0.00";
    const entries: StatementEntry[] = [];

    for (const line of lines) {
      if (to && line.occurredAt > to) {
        break;
      }

      if (!line.deletedAt) {
        running = addMoney(running, line.amount);
      }

      if (from && line.occurredAt < from) {
        opening = running;
        continue;
      }

      entries.push({
        id: line.id,
        kind: line.kind,
        occurredAt: line.occurredAt.toISOString(),
        description: line.description,
        amount: line.amount,
        runningBalance: running,
        receiptNumber: line.receiptNumber,
        isReversal: line.isReversal,
        isReversed: line.isReversed,
        note: line.note,
        ...(line.deletedAt && {
          deletedAt: line.deletedAt.toISOString(),
          ...(line.deletedBy && { deletedBy: line.deletedBy }),
        }),
      });
    }

    return {
      patientId,
      from: from ? from.toISOString() : null,
      to: to ? to.toISOString() : null,
      openingBalance: opening,
      closingBalance: entries.at(-1)?.runningBalance ?? opening,
      entries,
    };
  }
}
