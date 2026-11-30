import { Inject, Injectable, NotFoundException } from "@nestjs/common";
import {
  CLINIC_MODULE,
  type LanguageCode,
  type PortalAttachment,
  type PortalFileLink,
  type PortalRecord,
} from "@clinic/shared";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { DATABASE, type Database } from "@api/database/database.module";
import {
  appointments,
  attachments,
  chartMarks,
  clinics,
  doctors,
  medicalHistories,
  patients,
  performedProcedures,
  prescriptions,
  procedureCatalog,
  users,
  visits,
} from "@api/database/schema";
import { LedgerService } from "@api/modules/billing/services/ledger.service";
import { StorageService } from "@api/modules/storage/services/storage.service";
import { PORTAL_PREVIEW_MIME_TYPES, PORTAL_RECORD_LIMIT } from "@api/modules/portal/constants";
import {
  doctorUser,
  statementLine,
  teethByProcedure,
  toIso,
} from "@api/modules/portal/lib/portal-record";
import { type PortalSessionContext } from "@api/modules/portal/lib/portal-session";
import { phoneMatches } from "@api/common/lib/phone";
import { clinicDocumentLanguage, inLanguage } from "@api/common/database/clinic-language";

@Injectable()
export class PortalRecordsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly ledger: LedgerService,
    private readonly storage: StorageService,
  ) {}

  async record(
    session: PortalSessionContext,
    patientId: string,
    visitorLanguage?: LanguageCode,
  ): Promise<PortalRecord> {
    const patient = await this.requirePatient(session, patientId);
    const { clinicId } = session;
    const documentLanguage = await clinicDocumentLanguage(this.db, clinicId);
    const language =
      visitorLanguage && documentLanguage.languages.includes(visitorLanguage)
        ? { ...documentLanguage, language: visitorLanguage }
        : documentLanguage;
    const [clinic] = await this.db
      .select({ modules: clinics.modules })
      .from(clinics)
      .where(eq(clinics.id, clinicId))
      .limit(1);
    const showsAppointments = clinic?.modules.includes(CLINIC_MODULE.APPOINTMENTS) ?? false;

    const [history, balance, statement, appointmentRows, procedureRows, visitRows, rxRows, files] =
      await Promise.all([
        this.db
          .select({
            allergies: medicalHistories.allergies,
            chronicConditions: medicalHistories.chronicConditions,
          })
          .from(medicalHistories)
          .where(
            and(
              eq(medicalHistories.clinicId, clinicId),
              eq(medicalHistories.patientId, patientId),
              isNull(medicalHistories.deletedAt),
            ),
          )
          .limit(1),
        this.ledger.balanceFor(clinicId, patientId),
        this.ledger.statementFor(clinicId, patientId, {}),
        this.db
          .select({
            id: appointments.id,
            startsAt: appointments.startsAt,
            durationMinutes: appointments.durationMinutes,
            status: appointments.status,
            doctorName: users.name,
          })
          .from(appointments)
          .innerJoin(doctors, eq(doctors.id, appointments.doctorId))
          .innerJoin(users, doctorUser)
          .where(
            and(
              eq(appointments.clinicId, clinicId),
              eq(appointments.patientId, patientId),
              isNull(appointments.deletedAt),
            ),
          )
          .orderBy(desc(appointments.startsAt))
          .limit(PORTAL_RECORD_LIMIT),
        this.db
          .select({
            id: performedProcedures.id,
            name: procedureCatalog.name,
            status: performedProcedures.status,
            performedAt: performedProcedures.performedAt,
            price: performedProcedures.price,
            discount: performedProcedures.discount,
            doctorName: users.name,
          })
          .from(performedProcedures)
          .innerJoin(procedureCatalog, eq(procedureCatalog.id, performedProcedures.procedureId))
          .innerJoin(doctors, eq(doctors.id, performedProcedures.doctorId))
          .innerJoin(users, doctorUser)
          .where(
            and(
              eq(performedProcedures.clinicId, clinicId),
              eq(performedProcedures.patientId, patientId),
              isNull(performedProcedures.deletedAt),
            ),
          )
          .orderBy(desc(performedProcedures.performedAt))
          .limit(PORTAL_RECORD_LIMIT),
        this.db
          .select({
            id: visits.id,
            visitDate: visits.visitDate,
            complaint: visits.complaint,
            diagnosis: visits.diagnosis,
            doctorName: users.name,
          })
          .from(visits)
          .innerJoin(doctors, eq(doctors.id, visits.doctorId))
          .innerJoin(users, doctorUser)
          .where(
            and(
              eq(visits.clinicId, clinicId),
              eq(visits.patientId, patientId),
              isNull(visits.deletedAt),
            ),
          )
          .orderBy(desc(visits.visitDate))
          .limit(PORTAL_RECORD_LIMIT),
        this.db
          .select({
            id: prescriptions.id,
            createdAt: prescriptions.createdAt,
            items: prescriptions.items,
            notes: prescriptions.notes,
            notesForPatient: prescriptions.notesForPatient,
            doctorName: users.name,
          })
          .from(prescriptions)
          .innerJoin(doctors, eq(doctors.id, prescriptions.doctorId))
          .innerJoin(users, doctorUser)
          .where(
            and(
              eq(prescriptions.clinicId, clinicId),
              eq(prescriptions.patientId, patientId),
              isNull(prescriptions.deletedAt),
            ),
          )
          .orderBy(desc(prescriptions.createdAt))
          .limit(PORTAL_RECORD_LIMIT),
        this.db
          .select({
            id: attachments.id,
            filename: attachments.filename,
            mime: attachments.mime,
            sizeBytes: attachments.sizeBytes,
            tooth: attachments.tooth,
            createdAt: attachments.createdAt,
            key: attachments.r2Key,
          })
          .from(attachments)
          .where(
            and(
              eq(attachments.clinicId, clinicId),
              eq(attachments.patientId, patientId),
              isNull(attachments.deletedAt),
            ),
          )
          .orderBy(desc(attachments.createdAt))
          .limit(PORTAL_RECORD_LIMIT),
      ]);

    const teeth = teethByProcedure(
      procedureRows.length === 0
        ? []
        : await this.db
            .select({ procedureId: chartMarks.performedProcedureId, tooth: chartMarks.tooth })
            .from(chartMarks)
            .where(
              and(
                eq(chartMarks.clinicId, clinicId),
                inArray(
                  chartMarks.performedProcedureId,
                  procedureRows.map((row) => row.id),
                ),
                isNull(chartMarks.deletedAt),
              ),
            ),
    );

    return {
      patient: {
        id: patient.id,
        fullName: patient.fullName,
        fileNumber: patient.fileNumber,
        phone: patient.phone,
        dateOfBirth: patient.dateOfBirth,
        allergies: history[0]?.allergies ?? [],
        chronicConditions: history[0]?.chronicConditions ?? [],
      },
      balance: { charged: balance.charged, paid: balance.paid, balance: balance.balance },
      appointments: (showsAppointments ? appointmentRows : []).map((row) => ({
        id: row.id,
        startsAt: toIso(row.startsAt),
        durationMinutes: row.durationMinutes,
        status: row.status,
        doctor: row.doctorName,
      })),
      treatments: procedureRows.map((row) => ({
        id: row.id,
        name: inLanguage(row.name, language),
        status: row.status,
        performedAt: toIso(row.performedAt),
        doctor: row.doctorName,
        teeth: (teeth.get(row.id) ?? []).sort((a, b) => a - b),
        price: row.price,
        discount: row.discount,
      })),
      visits: visitRows.map((row) => ({
        id: row.id,
        visitDate: toIso(row.visitDate),
        doctor: row.doctorName,
        complaint: row.complaint,
        diagnosis: row.diagnosis,
      })),
      prescriptions: rxRows.map((row) => ({
        id: row.id,
        createdAt: toIso(row.createdAt),
        doctor: row.doctorName,
        items: row.items,
        notes: row.notesForPatient ? row.notes : null,
      })),
      statement: statement.entries.map(statementLine).reverse(),
      attachments: await Promise.all(files.map((row) => this.withPreview(row))),
    };
  }

  private async withPreview({
    key,
    ...row
  }: {
    readonly id: string;
    readonly filename: string;
    readonly mime: string;
    readonly sizeBytes: number;
    readonly tooth: number | null;
    readonly createdAt: Date;
    readonly key: string;
  }): Promise<PortalAttachment> {
    return {
      ...row,
      createdAt: toIso(row.createdAt),
      previewUrl: PORTAL_PREVIEW_MIME_TYPES.includes(row.mime)
        ? (await this.storage.createDownloadUrl(key)).url
        : null,
    };
  }

  async fileLink(
    session: PortalSessionContext,
    patientId: string,
    attachmentId: string,
  ): Promise<PortalFileLink> {
    await this.requirePatient(session, patientId);

    const [file] = await this.db
      .select({ key: attachments.r2Key, filename: attachments.filename })
      .from(attachments)
      .where(
        and(
          eq(attachments.id, attachmentId),
          eq(attachments.clinicId, session.clinicId),
          eq(attachments.patientId, patientId),
          isNull(attachments.deletedAt),
        ),
      )
      .limit(1);

    if (!file) {
      throw new NotFoundException("File not found");
    }

    const link = await this.storage.createDownloadUrl(file.key, file.filename);

    return { url: link.url, expiresAt: link.expiresAt.toISOString() };
  }

  private async requirePatient(
    session: PortalSessionContext,
    patientId: string,
  ): Promise<typeof patients.$inferSelect> {
    const [patient] = await this.db
      .select()
      .from(patients)
      .where(
        and(
          eq(patients.id, patientId),
          eq(patients.clinicId, session.clinicId),
          isNull(patients.deletedAt),
          phoneMatches(patients.phone, session.phone),
        ),
      )
      .limit(1);

    if (!patient) {
      throw new NotFoundException("Patient not found");
    }

    return patient;
  }
}
