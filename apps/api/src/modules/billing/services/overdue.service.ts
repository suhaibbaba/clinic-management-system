import { Inject, Injectable } from "@nestjs/common";
import {
  formatMinorUnits,
  toMinorUnits,
  type ListOverdueQuery,
  type OverduePatient,
  type Paginated,
} from "@clinic/shared";
import { sql } from "drizzle-orm";
import { toLimitOffset, toPaginated } from "@api/common/database/pagination";
import { DATABASE, type Database } from "@api/database/database.module";
import { LedgerService } from "@api/modules/billing/services/ledger.service";
import { OverdueRow, toOverduePatient, OverdueTotal } from "@api/modules/billing/lib/overdue";

@Injectable()
export class OverdueService {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async list(clinicId: string, query: ListOverdueQuery): Promise<Paginated<OverduePatient>> {
    const { limit, offset } = toLimitOffset(query);

    const rows = await this.db.execute<OverdueRow>(sql`
      with overdue as (
        select
          p.id as patient_id,
          p.file_number,
          p.full_name,
          p.phone,
          ${LedgerService.balanceOf(clinicId, sql`p.id`)} as balance,
          (
            select max(created_at) from payments
            where clinic_id = ${clinicId} and patient_id = p.id and deleted_at is null
              and amount > 0 and reverses_id is null and reversed_at is null
          ) as last_payment_at
        from patients p
        where p.clinic_id = ${clinicId} and p.deleted_at is null
          and ${LedgerService.overdueFilter(clinicId, sql`p.id`, query.afterDays)}
      )
      select patient_id::text as patient_id, file_number, full_name, phone,
             balance::text as balance, last_payment_at,
             count(*) over ()::int as total
      from overdue
      order by balance desc, full_name asc
      limit ${limit} offset ${offset}
    `);

    const items = [...rows].map((row) => toOverduePatient(row));

    return toPaginated(items, rows[0]?.total ?? 0, query);
  }

  async total(clinicId: string, afterDays?: number): Promise<OverdueTotal> {
    const rows = await this.db.execute<{ total: string; patients: number }>(sql`
      select coalesce(sum(${LedgerService.balanceOf(clinicId, sql`p.id`)}), 0)::text as total,
             count(*)::int as patients
      from patients p
      where p.clinic_id = ${clinicId} and p.deleted_at is null
        and ${LedgerService.overdueFilter(clinicId, sql`p.id`, afterDays)}
    `);

    const row = rows[0];

    return {
      total: formatMinorUnits(toMinorUnits(row?.total ?? "0")),
      patients: row?.patients ?? 0,
    };
  }
}
