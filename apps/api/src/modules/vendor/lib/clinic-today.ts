import { clinicLocale, localDate, type ClinicLocaleSource } from "@clinic/shared";

export const clinicToday = (clinic: ClinicLocaleSource, at: Date): string =>
  localDate(at, clinicLocale(clinic).timeZone);
