import { clinicClosures, doctorTimeOff } from "@api/database/schema";
import { addDays, type ClinicClosure, type DoctorTimeOff } from "@clinic/shared";

export function toClinicClosure(row: typeof clinicClosures.$inferSelect): ClinicClosure {
  return {
    id: row.id,
    clinicId: row.clinicId,
    startsOn: row.startsOn,
    endsOn: row.endsOn,
    reason: row.reason,
    isAnnual: row.isAnnual,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toDoctorTimeOff(row: typeof doctorTimeOff.$inferSelect): DoctorTimeOff {
  return {
    id: row.id,
    clinicId: row.clinicId,
    doctorId: row.doctorId,
    startsAt: row.startsAt.toISOString(),
    endsAt: row.endsAt.toISOString(),
    reason: row.reason,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function annualOccurrences(
  closure: ClinicClosure,
  from: string,
  to: string,
): ClinicClosure[] {
  if (!closure.isAnnual) {
    return closure.startsOn <= to && closure.endsOn >= from ? [closure] : [];
  }

  const length = Math.round(
    (Date.parse(closure.endsOn) - Date.parse(closure.startsOn)) / 86_400_000,
  );
  const firstYear = Number(from.slice(0, 4)) - 1;
  const lastYear = Number(to.slice(0, 4));
  const occurrences: ClinicClosure[] = [];

  for (
    let year = Math.max(firstYear, Number(closure.startsOn.slice(0, 4)));
    year <= lastYear;
    year += 1
  ) {
    const startsOn = `${String(year).padStart(4, "0")}${closure.startsOn.slice(4)}`;
    const endsOn = addDays(startsOn, length);

    if (startsOn <= to && endsOn >= from) {
      occurrences.push({ ...closure, startsOn, endsOn });
    }
  }

  return occurrences;
}
