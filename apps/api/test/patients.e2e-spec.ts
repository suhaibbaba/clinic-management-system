import { LATEST_YEAR, PATIENT_ERROR, USER_ROLE, type UserRole } from "@clinic/shared";
import { eq } from "drizzle-orm";
import { patients } from "@api/database/schema";
import {
  createPatient,
  seedClinicFixtures,
  uniquePhone,
  nameParts,
} from "@test/helpers/patient-fixtures";
import { auth, createTestContext, type TestClinic, type TestContext } from "@test/helpers/test-app";

describe("Patients (e2e)", () => {
  let context: TestContext;
  let clinic: TestClinic;
  const tokens = {} as Record<UserRole, string>;

  const names = {
    ahmad: "أحمد خالد الحسن",
    layla: "ليلى محمود العلي",
    omar: "عمر سامي الخطيب",
  };

  let ahmadId: string;
  let ahmadFileNumber: string;
  let laylaPhone: string;
  let fixtures: ReturnType<typeof seedClinicFixtures> | undefined;
  const clinicFixtures = (): ReturnType<typeof seedClinicFixtures> =>
    (fixtures ??= seedClinicFixtures(context, clinic, tokens[USER_ROLE.ADMIN]));

  beforeAll(async () => {
    context = await createTestContext();
    clinic = await context.createClinic();

    for (const role of [
      USER_ROLE.ADMIN,
      USER_ROLE.DOCTOR,
      USER_ROLE.RECEPTIONIST,
      USER_ROLE.TECHNICIAN,
      USER_ROLE.VISITING_DOCTOR,
    ]) {
      tokens[role] = await context.login(clinic.phones[role]);
    }

    ahmadId = await createPatient(context, tokens[USER_ROLE.RECEPTIONIST], {
      ...nameParts(names.ahmad),
      phone: uniquePhone(),
      dateOfBirth: "1988-03-14",
      gender: "male",
      address: "المزة، دمشق",
    });

    laylaPhone = uniquePhone();
    await createPatient(context, tokens[USER_ROLE.RECEPTIONIST], {
      ...nameParts(names.layla),
      phone: laylaPhone,
    });
    await createPatient(context, tokens[USER_ROLE.DOCTOR], {
      ...nameParts(names.omar),
      phone: uniquePhone(),
    });

    const created = await context.app.inject({
      method: "GET",
      url: `/patients/${ahmadId}`,
      headers: auth(tokens[USER_ROLE.ADMIN]),
    });
    ahmadFileNumber = (created.json() as { fileNumber: string }).fileNumber;
  });

  afterAll(async () => {
    await context.close();
  });

  const search = async (term: string, role: UserRole = USER_ROLE.ADMIN) => {
    const response = await context.app.inject({
      method: "GET",
      url: `/patients?search=${encodeURIComponent(term)}`,
      headers: auth(tokens[role]),
    });

    expect(response.statusCode).toBe(200);
    return response.json() as { items: { id: string; fullName: string }[]; total: number };
  };

  describe("file numbers", () => {
    it("generates a sequential, zero-padded file number per clinic", async () => {
      expect(ahmadFileNumber).toMatch(/^\d{5}$/);

      const otherClinic = await context.createClinic();
      const otherToken = await context.login(otherClinic.phones[USER_ROLE.ADMIN]);
      const otherId = await createPatient(context, otherToken, {
        ...nameParts("مريض عيادة أخرى"),
        phone: uniquePhone(),
      });

      const other = await context.app.inject({
        method: "GET",
        url: `/patients/${otherId}`,
        headers: auth(otherToken),
      });

      expect((other.json() as { fileNumber: string }).fileNumber).toBe("00001");
    });

    it("never accepts a file number from the client", async () => {
      const id = await createPatient(context, tokens[USER_ROLE.ADMIN], {
        ...nameParts("مريض بدون رقم ملف"),
        phone: uniquePhone(),
        fileNumber: "99999",
      });

      const response = await context.app.inject({
        method: "GET",
        url: `/patients/${id}`,
        headers: auth(tokens[USER_ROLE.ADMIN]),
      });

      expect((response.json() as { fileNumber: string }).fileNumber).not.toBe("99999");
    });
  });

  describe("name", () => {
    it("refuses a patient without the father's name", async () => {
      const register = (middleName?: string) =>
        context.app.inject({
          method: "POST",
          url: "/patients",
          headers: auth(tokens[USER_ROLE.RECEPTIONIST]),
          payload: {
            firstName: "سامر",
            lastName: "التلاوي",
            ...(middleName !== undefined && { middleName }),
          },
        });

      expect((await register()).statusCode).toBe(400);
      expect((await register("  ")).statusCode).toBe(400);
      expect((await register("خالد")).statusCode).toBe(201);
    });

    it("asks for the father's name on an old file only when the name is edited", async () => {
      const id = await createPatient(context, tokens[USER_ROLE.ADMIN], {
        ...nameParts("ملف قديم بلا أب"),
        phone: uniquePhone(),
      });
      await context.db.update(patients).set({ middleName: null }).where(eq(patients.id, id));
      const edit = (payload: object) =>
        context.app.inject({
          method: "PATCH",
          url: `/patients/${id}`,
          headers: auth(tokens[USER_ROLE.RECEPTIONIST]),
          payload,
        });

      expect((await edit({ address: "نابلس" })).statusCode).toBe(200);

      const renamed = await edit({ firstName: "ملفات" });
      expect(renamed.statusCode).toBe(400);
      expect(renamed.json()).toMatchObject({ message: PATIENT_ERROR.MIDDLE_NAME_REQUIRED });

      expect((await edit({ firstName: "ملفات", middleName: "يوسف" })).statusCode).toBe(200);
    });
  });

  describe("phone", () => {
    it("warns that a phone is someone else's, and registers on confirm as a family phone", async () => {
      const register = (confirmSharedPhone?: boolean) =>
        context.app.inject({
          method: "POST",
          url: "/patients",
          headers: auth(tokens[USER_ROLE.RECEPTIONIST]),
          payload: {
            ...nameParts("سارة محمود العلي"),
            phone: laylaPhone,
            ...(confirmSharedPhone !== undefined && { confirmSharedPhone }),
          },
        });

      const warned = await register();
      expect(warned.statusCode).toBe(409);
      expect(warned.json()).toMatchObject({
        message: PATIENT_ERROR.PHONE_REGISTERED,
        existingPatient: { fullName: names.layla },
      });
      expect(warned.json().existingPatient).not.toHaveProperty("notes");

      const confirmed = await register(true);
      expect(confirmed.statusCode).toBe(201);
      expect(confirmed.json()).toMatchObject({ sharedPhone: true });
    });

    it("registers patients without a phone, and two of them never clash", async () => {
      const first = await createPatient(context, tokens[USER_ROLE.RECEPTIONIST], {
        ...nameParts("مريض بلا هاتف أول"),
      });
      const second = await createPatient(context, tokens[USER_ROLE.RECEPTIONIST], {
        ...nameParts("مريض بلا هاتف ثان"),
        phone: null,
      });

      const response = await context.app.inject({
        method: "GET",
        url: `/patients/${second}`,
        headers: auth(tokens[USER_ROLE.ADMIN]),
      });

      expect(first).not.toBe(second);
      expect((response.json() as { phone: string | null }).phone).toBeNull();
    });
  });

  describe("search", () => {
    it("finds a patient by a fragment of the Arabic name", async () => {
      const result = await search("خالد");

      expect(result.items.map((item) => item.id)).toContain(ahmadId);
      expect(result.items.map((item) => item.fullName)).not.toContain(names.layla);
    });

    it("finds a patient by phone", async () => {
      const result = await search(laylaPhone.slice(-6));

      expect(result.items.map((item) => item.fullName)).toContain(names.layla);
    });

    it("finds a patient by file number", async () => {
      const result = await search(ahmadFileNumber);

      expect(result.items.map((item) => item.id)).toContain(ahmadId);
    });

    it("returns an empty page rather than everything for an unmatched term", async () => {
      const result = await search("لا-يوجد-هذا-الاسم");

      expect(result.items).toHaveLength(0);
      expect(result.total).toBe(0);
    });

    it("never reaches another clinic, even by exact id", async () => {
      const otherClinic = await context.createClinic();
      const otherToken = await context.login(otherClinic.phones[USER_ROLE.ADMIN]);

      const response = await context.app.inject({
        method: "GET",
        url: `/patients/${ahmadId}`,
        headers: auth(otherToken),
      });

      expect(response.statusCode).toBe(404);
    });
  });

  describe("role views (ROLES.md field-level security)", () => {
    it("gives admin, doctor and technician the full clinical view", async () => {
      for (const role of [USER_ROLE.ADMIN, USER_ROLE.DOCTOR, USER_ROLE.TECHNICIAN]) {
        const response = await context.app.inject({
          method: "GET",
          url: `/patients/${ahmadId}`,
          headers: auth(tokens[role]),
        });

        expect(response.statusCode).toBe(200);
        expect(response.json()).toMatchObject({ address: "المزة، دمشق", gender: "male" });
      }
    });

    it("strips the clinical fields for a receptionist", async () => {
      const publicFields = [
        "assignedDoctorId",
        "dateOfBirth",
        "fileNumber",
        "firstName",
        "fullName",
        "id",
        "lastName",
        "middleName",
        "phone",
        "profileIncomplete",
        "sharedPhone",
        "whatsapp",
        "gender",
        "address",
        "emergencyContactName",
        "emergencyContactPhone",
      ];

      for (const role of [USER_ROLE.RECEPTIONIST]) {
        const response = await context.app.inject({
          method: "GET",
          url: `/patients/${ahmadId}`,
          headers: auth(tokens[role]),
        });

        expect(response.statusCode).toBe(200);

        const body = response.json() as Record<string, unknown>;

        expect(Object.keys(body).sort()).toEqual([...publicFields, "balance"].sort());
        expect(body).not.toHaveProperty("notes");
        expect(body).not.toHaveProperty("medicalHistory");
      }
    });

    it("strips them in the list response too", async () => {
      const result = await search("خالد", USER_ROLE.RECEPTIONIST);

      for (const item of result.items) {
        expect(item).not.toHaveProperty("notes");
      }
    });
  });

  describe("write permissions (ROLES.md patients matrix)", () => {
    it("lets a receptionist create and update basic info", async () => {
      const response = await context.app.inject({
        method: "PATCH",
        url: `/patients/${ahmadId}`,
        headers: auth(tokens[USER_ROLE.RECEPTIONIST]),
        payload: { phone: uniquePhone() },
      });

      expect(response.statusCode).toBe(200);
    });

    it("keeps a WhatsApp number only in international form, 00 stored as +", async () => {
      const set = (whatsapp: string) =>
        context.app.inject({
          method: "PATCH",
          url: `/patients/${ahmadId}`,
          headers: auth(tokens[USER_ROLE.RECEPTIONIST]),
          payload: { whatsapp },
        });

      expect((await set("0599123456")).statusCode).toBe(400);

      const saved = await set("00972599123456");
      expect(saved.statusCode).toBe(200);
      expect((saved.json() as { whatsapp: string }).whatsapp).toBe("+972599123456");
    });

    it("lets a technician register a patient, as a doctor does", async () => {
      const response = await context.app.inject({
        method: "POST",
        url: "/patients",
        headers: auth(tokens[USER_ROLE.TECHNICIAN]),
        payload: { ...nameParts("مريض سجّله الفني"), phone: uniquePhone() },
      });

      expect(response.statusCode).toBe(201);
    });

    it("refuses a visiting doctor write", async () => {
      const response = await context.app.inject({
        method: "POST",
        url: "/patients",
        headers: auth(tokens[USER_ROLE.VISITING_DOCTOR]),
        payload: { ...nameParts("محاولة من الطبيب الزائر"), phone: uniquePhone() },
      });

      expect(response.statusCode).toBe(403);
    });

    it("refuses a non-admin delete and soft-deletes for admin", async () => {
      const id = await createPatient(context, tokens[USER_ROLE.ADMIN], {
        ...nameParts("مريض للحذف"),
        phone: uniquePhone(),
      });

      const asDoctor = await context.app.inject({
        method: "DELETE",
        url: `/patients/${id}`,
        headers: auth(tokens[USER_ROLE.DOCTOR]),
      });
      expect(asDoctor.statusCode).toBe(403);

      const asAdmin = await context.app.inject({
        method: "DELETE",
        url: `/patients/${id}`,
        headers: auth(tokens[USER_ROLE.ADMIN]),
      });
      expect(asAdmin.statusCode).toBe(204);

      const afterDelete = await context.app.inject({
        method: "GET",
        url: `/patients/${id}`,
        headers: auth(tokens[USER_ROLE.ADMIN]),
      });
      expect(afterDelete.statusCode).toBe(404);

      const rows = await context.db.execute(`select deleted_at from patients where id = '${id}'`);
      expect([...rows]).toHaveLength(1);
      expect([...rows][0]?.["deleted_at"]).not.toBeNull();
    });
  });

  describe("medical history and allergy flags", () => {
    it("refuses a receptionist the medical history entirely", async () => {
      const response = await context.app.inject({
        method: "GET",
        url: `/patients/${ahmadId}/medical-history`,
        headers: auth(tokens[USER_ROLE.RECEPTIONIST]),
      });

      expect(response.statusCode).toBe(403);
    });

    it("gives a technician the allergy flags and the history, as a doctor", async () => {
      await context.app.inject({
        method: "PATCH",
        url: `/patients/${ahmadId}/medical-history`,
        headers: auth(tokens[USER_ROLE.DOCTOR]),
        payload: {
          allergies: ["البنسلين"],
          chronicConditions: ["ارتفاع ضغط الدم"],
          currentMedications: ["أملوديبين"],
          notes: "ملاحظة سريرية",
        },
      });

      const flags = await context.app.inject({
        method: "GET",
        url: `/patients/${ahmadId}/allergy-flags`,
        headers: auth(tokens[USER_ROLE.TECHNICIAN]),
      });

      expect(flags.statusCode).toBe(200);
      expect(flags.json()).toEqual({
        patientId: ahmadId,
        hasAllergies: true,
        allergies: ["البنسلين"],
      });

      const history = await context.app.inject({
        method: "GET",
        url: `/patients/${ahmadId}/medical-history`,
        headers: auth(tokens[USER_ROLE.TECHNICIAN]),
      });

      expect(history.statusCode).toBe(200);
    });

    it("returns an empty history rather than 404 before anything is recorded", async () => {
      const id = await createPatient(context, tokens[USER_ROLE.DOCTOR], {
        ...nameParts("مريض جديد"),
        phone: uniquePhone(),
      });

      const response = await context.app.inject({
        method: "GET",
        url: `/patients/${id}/medical-history`,
        headers: auth(tokens[USER_ROLE.DOCTOR]),
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ allergies: [], chronicConditions: [] });
    });
  });
  describe("?visitedSince", () => {
    it("returns only patients seen on or after the date, once each", async () => {
      const fixtures = await clinicFixtures();

      const seen = await createPatient(context, tokens[USER_ROLE.DOCTOR], {
        ...nameParts("مريض زار العيادة"),
        phone: uniquePhone(),
      });
      const unseen = await createPatient(context, tokens[USER_ROLE.DOCTOR], {
        ...nameParts("مريض لم يزر العيادة"),
        phone: uniquePhone(),
      });

      for (const complaint of ["ألم", "متابعة"]) {
        const visit = await context.app.inject({
          method: "POST",
          url: "/visits",
          headers: auth(tokens[USER_ROLE.DOCTOR]),
          payload: { patientId: seen, doctorId: fixtures.doctorId, complaint },
        });

        expect(visit.statusCode).toBe(201);
      }

      const response = await context.app.inject({
        method: "GET",
        url: "/patients?visitedSince=2000-01-01&limit=100",
        headers: auth(tokens[USER_ROLE.DOCTOR]),
      });

      expect(response.statusCode).toBe(200);

      const ids = (response.json() as { items: { id: string }[] }).items.map((row) => row.id);

      expect(ids.filter((id) => id === seen)).toHaveLength(1);
      expect(ids).not.toContain(unseen);
    });

    it("excludes a visit older than the date", async () => {
      const response = await context.app.inject({
        method: "GET",
        url: `/patients?visitedSince=${LATEST_YEAR}-01-01&limit=100`,
        headers: auth(tokens[USER_ROLE.DOCTOR]),
      });

      expect(response.statusCode).toBe(200);
      expect((response.json() as { total: number }).total).toBe(0);
    });
  });
  describe("?doctorId", () => {
    it("returns the patients assigned to, booked with or treated by that doctor", async () => {
      const fixtures = await clinicFixtures();

      const theirs = await createPatient(context, tokens[USER_ROLE.ADMIN], {
        ...nameParts("مريض الطبيب"),
        phone: uniquePhone(),
        assignedDoctorId: fixtures.doctorId,
      });
      const someoneElse = await createPatient(context, tokens[USER_ROLE.ADMIN], {
        ...nameParts("مريض طبيب آخر"),
        phone: uniquePhone(),
      });

      const response = await context.app.inject({
        method: "GET",
        url: `/patients?doctorId=${fixtures.doctorId}&limit=100`,
        headers: auth(tokens[USER_ROLE.ADMIN]),
      });

      expect(response.statusCode).toBe(200);

      const ids = (response.json() as { items: { id: string }[] }).items.map((row) => row.id);

      expect(ids).toContain(theirs);
      expect(ids).not.toContain(someoneElse);
    });

    it("finds nobody for a doctor outside the clinic", async () => {
      const response = await context.app.inject({
        method: "GET",
        url: "/patients?doctorId=00000000-0000-4000-8000-000000000000",
        headers: auth(tokens[USER_ROLE.ADMIN]),
      });

      expect(response.statusCode).toBe(200);
      expect((response.json() as { total: number }).total).toBe(0);
    });
  });
});
