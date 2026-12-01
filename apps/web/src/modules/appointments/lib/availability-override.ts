import { APPOINTMENT_ERROR } from "@clinic/shared";
import { ApiError } from "@web/shared/lib/api-error";

const OVERRIDABLE: ReadonlySet<string> = new Set([
  APPOINTMENT_ERROR.UNAVAILABLE,
  APPOINTMENT_ERROR.PATIENT_BUSY,
]);

export function overridableConflict(error: unknown): string | undefined {
  if (!(error instanceof ApiError) || error.statusCode !== 409) {
    return undefined;
  }

  const code = (error.payload as { message?: unknown } | undefined)?.message;

  return typeof code === "string" && OVERRIDABLE.has(code) ? code : undefined;
}
