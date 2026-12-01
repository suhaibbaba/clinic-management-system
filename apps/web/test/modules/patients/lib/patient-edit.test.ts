import { describe, expect, it } from "vitest";
import { PATIENT_ERROR, type EditPatientInput } from "@clinic/shared";
import { ApiError } from "@web/shared/lib/api-error";
import { changedFields, isRenamed, sharedPhoneOwner } from "@web/modules/patients/lib/patient-edit";

const original = { firstName: "سلمى", middleName: null, lastName: "ناصر" };

const values = (overrides: Partial<EditPatientInput> = {}): EditPatientInput => ({
  firstName: "سلمى",
  middleName: "",
  lastName: "ناصر",
  address: "نابلس",
  notes: "حساسية",
  ...overrides,
});

describe("patient edit", () => {
  it("sees a rename only when a name part really changes", () => {
    expect(isRenamed(values(), original)).toBe(false);
    expect(isRenamed(values({ firstName: " سلمى " }), original)).toBe(false);
    expect(isRenamed(values({ lastName: "يوسف" }), original)).toBe(true);
  });

  it("sends only the fields the form changed, never one it did not show", () => {
    expect(changedFields(values(), { address: true }, original)).toEqual({ address: "نابلس" });
    expect(changedFields(values(), {}, original)).toEqual({});
  });

  it("sends the whole name once one part of it changes", () => {
    expect(
      changedFields(
        values({ firstName: "سلوى", middleName: " خالد " }),
        { firstName: true },
        original,
      ),
    ).toEqual({ firstName: "سلوى", middleName: "خالد", lastName: "ناصر" });
  });

  it("reads the patient a shared phone belongs to from the API's warning only", () => {
    const owner = { id: "p1", fullName: "ليلى العلي" };

    expect(
      sharedPhoneOwner(
        new ApiError(409, { message: PATIENT_ERROR.PHONE_REGISTERED, existingPatient: owner }),
      ),
    ).toEqual(owner);
    expect(sharedPhoneOwner(new ApiError(409, { message: "other" }))).toBeNull();
    expect(sharedPhoneOwner(new Error("boom"))).toBeNull();
  });
});
