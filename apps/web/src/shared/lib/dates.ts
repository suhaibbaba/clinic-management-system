import { minutesFromLocalMidnight, localDate, instantFromLocal, weekStartOf } from "@clinic/shared";
import { activeClinicLocale, clinicTimeZone } from "@web/shared/lib/clinic-locale";

export const minutesOf = (iso: string): number => {
  const at = new Date(iso);

  return minutesFromLocalMidnight(at, toIsoDate(at), clinicTimeZone());
};

export const toIsoDate = (at: Date): string => localDate(at, clinicTimeZone());

export const todayIso = (): string => toIsoDate(new Date());

export const isIsoDate = (value: string): boolean =>
  /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));

export function addDays(isoDate: string, days: number): string {
  const [year = 0, month = 1, day = 1] = isoDate.split("-").map(Number);

  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

export const weekdayOf = (isoDate: string): number => {
  const [year = 0, month = 1, day = 1] = isoDate.split("-").map(Number);

  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
};

export const weekStart = (day: string): string => weekStartOf(day, activeClinicLocale().weekStart);

export const weekDates = (day: string): string[] => {
  const start = weekStart(day);

  return Array.from({ length: 7 }, (_, offset) => addDays(start, offset));
};

export const nextWeek = (day: string): string => addDays(weekStart(day), 7);

export const previousWeek = (day: string): string => addDays(weekStart(day), -7);

export const instantAt = (isoDate: string, minute: number): string =>
  instantFromLocal(isoDate, minute, clinicTimeZone()).toISOString();

export function dayBounds(from: string, to: string): { from?: string; to?: string } {
  return {
    ...(from !== "" && { from: instantAt(from, 0) }),
    ...(to !== "" && { to: instantAt(addDays(to, 1), 0) }),
  };
}
