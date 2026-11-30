import {
  PATIENT_ERROR,
  type EditPatientInput,
  type PatientPublicView,
  type UpdatePatientInput,
} from "@clinic/shared";
import { ApiError } from "@web/shared/lib/api-error";

const NAME_PARTS = ["firstName", "middleName", "lastName"] as const;

type NameSource = Partial<Record<(typeof NAME_PARTS)[number], string | null | undefined>>;

const clean = (value: string | null | undefined): string => (value ?? "").trim();

export function isRenamed(values: NameSource, original: NameSource): boolean {
  return NAME_PARTS.some((part) => clean(values[part]) !== clean(original[part]));
}

export function changedFields(
  values: EditPatientInput,
  dirty: Partial<Record<keyof EditPatientInput, unknown>>,
  original: NameSource,
): UpdatePatientInput {
  const renamed = isRenamed(values, original);
  const fields = (Object.keys(values) as (keyof EditPatientInput)[]).filter((field) =>
    (NAME_PARTS as readonly string[]).includes(field) ? renamed : Boolean(dirty[field]),
  );

  return Object.fromEntries(
    fields.map((field) => [
      field,
      field === "middleName" ? clean(values.middleName) : values[field],
    ]),
  ) as UpdatePatientInput;
}

export function sharedPhoneOwner(error: unknown): PatientPublicView | null {
  if (!(error instanceof ApiError) || error.statusCode !== 409) {
    return null;
  }

  const payload = error.payload as
    { readonly message?: unknown; readonly existingPatient?: PatientPublicView } | undefined;

  return payload?.message === PATIENT_ERROR.PHONE_REGISTERED
    ? (payload.existingPatient ?? null)
    : null;
}
