import { appointments } from "@api/database/schema";
import {
  type CalendarQuery,
  addDays,
  weekStartOf,
  type CalendarAppointment,
  type LocalizedText,
} from "@clinic/shared";
import { toAppointment } from "@api/common/lib/appointment-rows";

export type AppointmentRow = typeof appointments.$inferSelect;

export function hasSqlState(error: unknown, state: string): boolean {
  for (let current = error, depth = 0; current && depth < 5; depth += 1) {
    if (
      typeof current === "object" &&
      "code" in current &&
      (current as { code?: unknown }).code === state
    ) {
      return true;
    }

    current = (current as { cause?: unknown }).cause;
  }

  return false;
}

export interface RequestedSlot {
  readonly doctorId: string;
  readonly startsAt: Date;
  readonly durationMinutes: number;
  readonly patientId?: string | undefined;
  readonly excludeAppointmentId?: string | undefined;
}

export interface AvailabilityOverride {
  readonly force?: boolean | undefined;
  readonly overrideReason?: string | undefined;
}

export function calendarRangeStart(
  isoDate: string,
  range: CalendarQuery["range"],
  weekStart: number,
): string {
  if (range === "week") {
    return weekStartOf(isoDate, weekStart);
  }

  return range === "month" ? `${isoDate.slice(0, 7)}-01` : isoDate;
}

export function calendarRangeEnd(from: string, range: CalendarQuery["range"]): string {
  if (range !== "month") {
    return addDays(from, range === "week" ? 7 : 1);
  }

  const [year = 0, month = 1] = from.split("-").map(Number);

  return new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 10);
}

export interface CalendarRow {
  readonly appointment: AppointmentRow;
  readonly patientName: string;
  readonly patientFirstName: string;
  readonly patientLastName: string;
  readonly patientPhone: string | null;
  readonly patientFileNumber: string;
  readonly patientUnverified: boolean;
  readonly doctorName: LocalizedText;
}

export function toCalendarAppointment(row: CalendarRow): CalendarAppointment {
  return {
    ...toAppointment(row.appointment),
    patientName: row.patientName,
    patientFirstName: row.patientFirstName,
    patientLastName: row.patientLastName,
    patientPhone: row.patientPhone,
    patientFileNumber: row.patientFileNumber,
    patientUnverified: row.patientUnverified,
    doctorName: row.doctorName,
  };
}
