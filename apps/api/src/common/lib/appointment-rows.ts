import { type Appointment } from "@clinic/shared";
import { appointments } from "@api/database/schema";

export function toAppointment(row: typeof appointments.$inferSelect): Appointment {
  return {
    id: row.id,
    clinicId: row.clinicId,
    patientId: row.patientId,
    doctorId: row.doctorId,
    startsAt: row.startsAt.toISOString(),
    durationMinutes: row.durationMinutes,
    endsAt: new Date(row.startsAt.getTime() + row.durationMinutes * 60_000).toISOString(),
    type: row.type,
    status: row.status,
    reason: row.reason,
    notes: row.notes,
    visitId: row.visitId,
    cancelledReason: row.cancelledReason,
    overrideReason: row.overrideReason,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
