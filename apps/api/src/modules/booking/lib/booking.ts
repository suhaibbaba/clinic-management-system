import { z } from "zod";
import { EXCLUSION_VIOLATION } from "@api/common/constants/postgres-errors";
import type { appointments } from "@api/database/schema";
import {
  normalizeArabic,
  type BookingSettings,
  type NotificationChannel,
  type PersonName,
} from "@clinic/shared";

export const slugParamSchema = z.object({
  clinicSlug: z
    .string()
    .trim()
    .min(2)
    .max(80)
    .regex(/^[a-z0-9-]+$/, "Not a clinic handle"),
});

export const tokenParamSchema = z.object({ token: z.string().min(10).max(400) });

export const isOverlapConflict = (error: unknown): boolean => {
  for (let current = error, depth = 0; current && depth < 5; depth += 1) {
    if (
      typeof current === "object" &&
      "code" in current &&
      (current as { code?: unknown }).code === EXCLUSION_VIOLATION
    ) {
      return true;
    }

    current = (current as { cause?: unknown }).cause;
  }

  return false;
};

export const phoneDigits = (phone: string): string => phone.replaceAll(/[^\d]/g, "");

export interface ClinicContext {
  readonly id: string;
  readonly name: PersonName;
  readonly logoKey: string | null;
  readonly phone: string | null;
  readonly country: string;
  readonly timeZone: string;
  readonly booking: BookingSettings;
  readonly messageChannel: NotificationChannel;
}

interface NameParts {
  readonly firstName: string;
  readonly lastName: string;
}

const nameKey = (name: NameParts): string =>
  `${normalizeArabic(name.firstName).trim()} ${normalizeArabic(name.lastName).trim()}`.toLowerCase();

export const sameName = (left: NameParts, right: NameParts): boolean =>
  nameKey(left) === nameKey(right);

export type AppointmentChange = Partial<
  Pick<typeof appointments.$inferInsert, "status" | "cancelledReason" | "startsAt">
>;
