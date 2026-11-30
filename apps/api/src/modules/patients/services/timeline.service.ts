import { Inject, Injectable } from "@nestjs/common";
import {
  RULE,
  TIMELINE_ENTRY_TYPE,
  TIMELINE_TYPE_CAPABILITY,
  type ListTimelineQuery,
  type Paginated,
  type TimelineEntry,
  type TimelineEntryType,
} from "@clinic/shared";
import { sql, type SQL } from "drizzle-orm";
import {
  clinicDocumentLanguage,
  localizedSql,
  type ClinicLanguage,
} from "@api/common/database/clinic-language";
import { toLimitOffset, toPaginated } from "@api/common/database/pagination";
import { type AuthenticatedUser } from "@api/common/types/authenticated-user";
import { DATABASE, type Database } from "@api/database/database.module";
import { PatientAccessService } from "@api/modules/patients/services/patient-access.service";
import { PermissionsService } from "@api/modules/permissions/services/permissions.service";
import { TimelineRow, toTimelineEntry } from "@api/modules/patients/lib/timeline";

@Injectable()
export class TimelineService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly patientAccess: PatientAccessService,
    private readonly permissions: PermissionsService,
  ) {}

  async list(
    actor: AuthenticatedUser,
    patientId: string,
    query: ListTimelineQuery,
  ): Promise<Paginated<TimelineEntry>> {
    await this.patientAccess.requirePatientId(actor, patientId);

    const permitted = await Promise.all(
      Object.entries(TIMELINE_TYPE_CAPABILITY).map(async ([type, capability]) =>
        (await this.permissions.can(actor, capability)) ? (type as TimelineEntryType) : null,
      ),
    );
    const allowed = permitted.filter(
      (type): type is TimelineEntryType =>
        type !== null && (query.type === undefined || query.type === type),
    );

    if (allowed.length === 0) {
      return toPaginated<TimelineEntry>([], 0, query);
    }

    const language = await clinicDocumentLanguage(this.db, actor.clinicId);
    const ownCalendarOnly =
      allowed.includes(TIMELINE_ENTRY_TYPE.APPOINTMENT) &&
      !(await this.permissions.can(actor, RULE.ALL_CALENDARS));
    const sources = allowed
      .map((type) =>
        this.source(type, actor, patientId, language, ownCalendarOnly ? actor.id : null),
      )
      .filter((source): source is SQL => source !== null);

    if (sources.length === 0) {
      return toPaginated<TimelineEntry>([], 0, query);
    }

    const entries = sql.join(sources, sql` union all `);
    const { limit, offset } = toLimitOffset(query);

    const [rows, totals] = await Promise.all([
      this.db.execute<TimelineRow>(
        sql`with entries as (${entries})
            select id, type, occurred_at, title, detail
            from entries
            order by occurred_at desc, id desc
            limit ${limit} offset ${offset}`,
      ),
      this.db.execute<{ value: number }>(
        sql`with entries as (${entries}) select count(*)::int as value from entries`,
      ),
    ]);

    return toPaginated([...rows].map(toTimelineEntry), totals[0]?.value ?? 0, query);
  }

  private source(
    type: TimelineEntryType,
    actor: AuthenticatedUser,
    patientId: string,
    language: ClinicLanguage,
    calendarOwnerId: string | null,
  ): SQL | null {
    const { clinicId } = actor;

    switch (type) {
      case TIMELINE_ENTRY_TYPE.VISIT:
        return sql`
          select v.id,
                 ${TIMELINE_ENTRY_TYPE.VISIT}::text as type,
                 v.visit_date as occurred_at,
                 coalesce(nullif(btrim(v.diagnosis), ''), nullif(btrim(v.complaint), ''), '') as title,
                 jsonb_build_object(
                   'visitId', v.id,
                   'doctorId', v.doctor_id,
                   'complaint', v.complaint,
                   'diagnosis', v.diagnosis
                 ) as detail
          from visits v
          where v.clinic_id = ${clinicId} and v.patient_id = ${patientId} and v.deleted_at is null`;

      case TIMELINE_ENTRY_TYPE.PROCEDURE:
        return sql`
          select pp.id,
                 ${TIMELINE_ENTRY_TYPE.PROCEDURE}::text as type,
                 pp.performed_at as occurred_at,
                 ${localizedSql(sql.raw("pc.name"), language)} as title,
                 jsonb_build_object(
                   'performedProcedureId', pp.id,
                   'procedureId', pp.procedure_id,
                   'doctorId', pp.doctor_id,
                   'visitId', pp.visit_id,
                   'status', pp.status,
                   'price', pp.price::text,
                   'discount', pp.discount::text
                 ) as detail
          from performed_procedures pp
          join procedure_catalog pc on pc.id = pp.procedure_id
          where pp.clinic_id = ${clinicId} and pp.patient_id = ${patientId} and pp.deleted_at is null`;

      case TIMELINE_ENTRY_TYPE.ATTACHMENT:
        return sql`
          select a.id,
                 ${TIMELINE_ENTRY_TYPE.ATTACHMENT}::text as type,
                 a.created_at as occurred_at,
                 a.filename as title,
                 jsonb_build_object(
                   'attachmentId', a.id,
                   'attachmentType', a.type,
                   'tooth', a.tooth,
                   'visitId', a.visit_id
                 ) as detail
          from attachments a
          where a.clinic_id = ${clinicId} and a.patient_id = ${patientId} and a.deleted_at is null`;

      case TIMELINE_ENTRY_TYPE.PRESCRIPTION:
        return sql`
          select pr.id,
                 ${TIMELINE_ENTRY_TYPE.PRESCRIPTION}::text as type,
                 coalesce(v.visit_date, pr.created_at) as occurred_at,
                 coalesce(pr.items -> 0 ->> 'drug', '') as title,
                 jsonb_build_object(
                   'prescriptionId', pr.id,
                   'doctorId', pr.doctor_id,
                   'visitId', pr.visit_id,
                   'itemCount', jsonb_array_length(pr.items)
                 ) as detail
          from prescriptions pr
          left join visits v on v.id = pr.visit_id and v.deleted_at is null
          where pr.clinic_id = ${clinicId} and pr.patient_id = ${patientId} and pr.deleted_at is null`;

      case TIMELINE_ENTRY_TYPE.LAB_ORDER:
        return sql`
          select lo.id,
                 ${TIMELINE_ENTRY_TYPE.LAB_ORDER}::text as type,
                 coalesce(lo.sent_at, lo.created_at) as occurred_at,
                 lwt.name as title,
                 jsonb_build_object(
                   'labOrderId', lo.id,
                   'labId', lo.lab_id,
                   'labName', l.name,
                   'doctorId', lo.doctor_id,
                   'status', lo.status,
                   'teeth', lo.teeth,
                   'shade', lo.shade,
                   'price', lo.price::text
                 ) as detail
          from lab_orders lo
          join labs l on l.id = lo.lab_id
          left join lab_work_types lwt on lwt.id = lo.work_type_id
          where lo.clinic_id = ${clinicId} and lo.patient_id = ${patientId}
            and lo.deleted_at is null`;

      case TIMELINE_ENTRY_TYPE.SUPPLY:
        return sql`
          select sm.id,
                 ${TIMELINE_ENTRY_TYPE.SUPPLY}::text as type,
                 sm.created_at as occurred_at,
                 ii.name as title,
                 jsonb_build_object(
                   'movementId', sm.id,
                   'itemId', ii.id,
                   'category', ii.category,
                   'unit', ii.unit,
                   'quantity', trim_scale(abs(sm.quantity))::text,
                   'performedProcedureId', sm.performed_procedure_id
                 ) as detail
          from stock_movements sm
          join inventory_items ii on ii.id = sm.item_id
          where sm.clinic_id = ${clinicId} and sm.patient_id = ${patientId}
            and sm.type = 'consume'`;

      case TIMELINE_ENTRY_TYPE.APPOINTMENT:
        return sql`
          select ap.id,
                 ${TIMELINE_ENTRY_TYPE.APPOINTMENT}::text as type,
                 ap.starts_at as occurred_at,
                 ap.type as title,
                 jsonb_build_object(
                   'appointmentId', ap.id,
                   'doctorId', ap.doctor_id,
                   'appointmentType', ap.type,
                   'status', ap.status,
                   'durationMinutes', ap.duration_minutes
                 ) as detail
          from appointments ap
          where ap.clinic_id = ${clinicId} and ap.patient_id = ${patientId}
            and ap.deleted_at is null
            ${
              calendarOwnerId === null
                ? sql``
                : sql`and ap.doctor_id in (
                    select d.id from doctors d
                    where d.clinic_id = ${clinicId} and d.user_id = ${calendarOwnerId})`
            }`;

      case TIMELINE_ENTRY_TYPE.PAYMENT:
        return sql`
          select p.id,
                 ${TIMELINE_ENTRY_TYPE.PAYMENT}::text as type,
                 p.created_at as occurred_at,
                 p.method as title,
                 jsonb_build_object(
                   'paymentId', p.id,
                   'method', p.method,
                   'amount', p.amount::text,
                   'receiptNumber', p.receipt_number,
                   'reversed', p.reversed_at is not null
                 ) as detail
          from payments p
          where p.clinic_id = ${clinicId} and p.patient_id = ${patientId}
            and p.reverses_id is null and p.deleted_at is null`;

      case TIMELINE_ENTRY_TYPE.CHARGE:
        return sql`
          select c.id,
                 ${TIMELINE_ENTRY_TYPE.CHARGE}::text as type,
                 c.created_at as occurred_at,
                 coalesce(nullif(${localizedSql(sql.raw("pc.name"), language)}, ''), c.note, '') as title,
                 jsonb_build_object(
                   'chargeId', c.id,
                   'performedProcedureId', c.performed_procedure_id,
                   'amount', (c.amount - c.discount)::text,
                   'reversed', c.reversed_at is not null
                 ) as detail
          from charges c
          left join performed_procedures pp on pp.id = c.performed_procedure_id
          left join procedure_catalog pc on pc.id = pp.procedure_id
          where c.clinic_id = ${clinicId} and c.patient_id = ${patientId}
            and c.reverses_id is null and c.deleted_at is null`;

      default:
        return null;
    }
  }
}
