import {
  CLINIC_MODULE,
  PAYMENT_METHOD,
  TIMELINE_ENTRY_TYPE,
  USER_ROLE,
  type UserRole,
} from "@clinic/shared";
import { appointments, doctors } from "@api/database/schema";
import {
  createPatient,
  procedurePayload,
  seedClinicFixtures,
  uniquePhone,
  type PatientFixtures,
  nameParts,
} from "@test/helpers/patient-fixtures";
import { auth, createTestContext, type TestClinic, type TestContext } from "@test/helpers/test-app";

interface Entry {
  id: string;
  type: string;
  occurredAt: string;
  title: string;
  detail: Record<string, unknown>;
}

describe("Patient timeline (e2e)", () => {
  let context: TestContext;
  let clinic: TestClinic;
  let fixtures: PatientFixtures;
  const tokens = {} as Record<UserRole, string>;

  let patientId: string;
  let visitDate: string;
  let otherDoctorId: string;

  beforeAll(async () => {
    context = await createTestContext();
    clinic = await context.createClinic();

    for (const role of [
      USER_ROLE.ADMIN,
      USER_ROLE.DOCTOR,
      USER_ROLE.RECEPTIONIST,
      USER_ROLE.TECHNICIAN,
    ]) {
      tokens[role] = await context.login(clinic.phones[role]);
    }

    fixtures = await seedClinicFixtures(context, clinic, tokens[USER_ROLE.ADMIN]);

    patientId = await createPatient(context, tokens[USER_ROLE.DOCTOR], {
      ...nameParts("مريض الخط الزمني"),
      phone: uniquePhone(),
    });

    const asDoctor = auth(tokens[USER_ROLE.DOCTOR]);

    const visit = await context.app.inject({
      method: "POST",
      url: "/visits",
      headers: asDoctor,
      payload: {
        patientId,
        doctorId: fixtures.doctorId,
        visitDate: new Date(Date.now() - 3 * 86_400_000).toISOString(),
        complaint: "ألم عند المضغ",
        diagnosis: "التهاب لب سني عكوس",
      },
    });
    visitDate = (visit.json() as { visitDate: string }).visitDate;

    await context.app.inject({
      method: "POST",
      url: "/performed-procedures",
      headers: asDoctor,
      payload: {
        ...procedurePayload({
          patientId,
          doctorId: fixtures.doctorId,
          procedureId: fixtures.catalogId,
          tooth: 46,
        }),
        performedAt: new Date(Date.now() - 2 * 86_400_000).toISOString(),
      },
    });

    await context.app.inject({
      method: "POST",
      url: "/prescriptions",
      headers: asDoctor,
      payload: {
        patientId,
        visitId: (visit.json() as { id: string }).id,
        doctorId: fixtures.doctorId,
        items: [
          { drug: "أموكسيسيلين", dose: "٥٠٠ ملغ", frequency: "كل ٨ ساعات", duration: "٥ أيام" },
        ],
      },
    });

    await context.app.inject({
      method: "POST",
      url: "/performed-procedures",
      headers: asDoctor,
      payload: {
        patientId,
        doctorId: fixtures.doctorId,
        procedureId: fixtures.catalogId,
        status: "planned",
      },
    });

    const payment = await context.app.inject({
      method: "POST",
      url: "/payments",
      headers: auth(tokens[USER_ROLE.RECEPTIONIST]),
      payload: { patientId, amount: "20.00", method: PAYMENT_METHOD.CASH },
    });
    expect(payment.statusCode).toBe(201);

    const [other] = await context.db
      .insert(doctors)
      .values({
        clinicId: clinic.id,
        userId: clinic.userIds[USER_ROLE.ADMIN],
        specialtyId: clinic.specialtyId,
      })
      .returning({ id: doctors.id });
    otherDoctorId = other!.id;

    await context.db.insert(appointments).values([
      {
        clinicId: clinic.id,
        patientId,
        doctorId: fixtures.doctorId,
        startsAt: new Date(Date.now() - 86_400_000),
      },
      {
        clinicId: clinic.id,
        patientId,
        doctorId: otherDoctorId,
        startsAt: new Date(Date.now() - 4 * 86_400_000),
      },
    ]);
  });

  afterAll(async () => {
    await context.close();
  });

  const timeline = async (role: UserRole, query = "") =>
    context.app.inject({
      method: "GET",
      url: `/patients/${patientId}/timeline${query}`,
      headers: auth(tokens[role]),
    });

  it("merges every record type into one reverse-chronological stream", async () => {
    const response = await timeline(USER_ROLE.DOCTOR);

    expect(response.statusCode).toBe(200);

    const { items, total } = response.json() as { items: Entry[]; total: number };

    expect(total).toBe(7);
    expect(items.map((item) => item.type).sort()).toEqual(
      [
        TIMELINE_ENTRY_TYPE.APPOINTMENT,
        TIMELINE_ENTRY_TYPE.CHARGE,
        TIMELINE_ENTRY_TYPE.PAYMENT,
        TIMELINE_ENTRY_TYPE.PRESCRIPTION,
        TIMELINE_ENTRY_TYPE.PROCEDURE,
        TIMELINE_ENTRY_TYPE.PROCEDURE,
        TIMELINE_ENTRY_TYPE.VISIT,
      ].sort(),
    );

    const timestamps = items.map((item) => Date.parse(item.occurredAt));
    expect([...timestamps].sort((a, b) => b - a)).toEqual(timestamps);
  });

  it("dates a prescription by the visit it was written at", async () => {
    const response = await timeline(USER_ROLE.DOCTOR, `?type=${TIMELINE_ENTRY_TYPE.PRESCRIPTION}`);

    const entry = (response.json() as { items: Entry[] }).items[0];
    expect(Date.parse(entry?.occurredAt ?? "")).toBe(Date.parse(visitDate));
  });

  it("paginates across the merged stream, not per source", async () => {
    const first = await timeline(USER_ROLE.ADMIN, "?limit=2&page=1");
    const second = await timeline(USER_ROLE.ADMIN, "?limit=2&page=2");

    const firstPage = first.json() as { items: Entry[]; total: number; totalPages: number };
    const secondPage = second.json() as { items: Entry[] };

    expect(firstPage.items).toHaveLength(2);
    expect(secondPage.items).toHaveLength(2);
    expect(firstPage.total).toBe(8);
    expect(firstPage.totalPages).toBe(4);

    const ids = [...firstPage.items, ...secondPage.items].map((item) => item.id);
    expect(new Set(ids).size).toBe(4);
  });

  it("narrows to one type on request", async () => {
    const response = await timeline(USER_ROLE.DOCTOR, `?type=${TIMELINE_ENTRY_TYPE.VISIT}`);

    const { items } = response.json() as { items: Entry[] };
    expect(items).toHaveLength(1);
    expect(items[0]?.title).toBe("التهاب لب سني عكوس");
  });

  it("carries money as a string, never a JSON number", async () => {
    const response = await timeline(USER_ROLE.DOCTOR, `?type=${TIMELINE_ENTRY_TYPE.PROCEDURE}`);

    const entry = (response.json() as { items: Entry[] }).items[0];
    expect(entry?.detail["price"]).toBe("60.00");
    expect(typeof entry?.detail["price"]).toBe("string");
  });

  it("gives a receptionist only the financial and appointment entries", async () => {
    const response = await timeline(USER_ROLE.RECEPTIONIST);

    expect(response.statusCode).toBe(200);

    const { items } = response.json() as { items: Entry[] };
    expect(items.map((item) => item.type).sort()).toEqual(
      [
        TIMELINE_ENTRY_TYPE.APPOINTMENT,
        TIMELINE_ENTRY_TYPE.APPOINTMENT,
        TIMELINE_ENTRY_TYPE.CHARGE,
        TIMELINE_ENTRY_TYPE.PAYMENT,
      ].sort(),
    );

    const payment = items.find((item) => item.type === TIMELINE_ENTRY_TYPE.PAYMENT);
    expect(payment?.detail).toMatchObject({ amount: "20.00", reversed: false });
    expect(payment?.title).toBe(PAYMENT_METHOD.CASH);

    const charge = items.find((item) => item.type === TIMELINE_ENTRY_TYPE.CHARGE);
    expect(charge?.detail["amount"]).toBe("60.00");
  });

  it("keeps a doctor without every calendar to their own appointments", async () => {
    const response = await timeline(USER_ROLE.DOCTOR, `?type=${TIMELINE_ENTRY_TYPE.APPOINTMENT}`);

    const { items } = response.json() as { items: Entry[] };
    expect(items.map((item) => item.detail["doctorId"])).toEqual([fixtures.doctorId]);
  });

  it("drops appointment entries while the appointments module is off", async () => {
    const coreOnly = await context.createClinic({ modules: [] });
    const adminToken = await context.login(coreOnly.phones[USER_ROLE.ADMIN]);
    const own = await seedClinicFixtures(context, coreOnly, adminToken);
    const patient = await createPatient(context, adminToken, {
      ...nameParts("مريض بلا مواعيد"),
      phone: uniquePhone(),
    });
    await context.db.insert(appointments).values({
      clinicId: coreOnly.id,
      patientId: patient,
      doctorId: own.doctorId,
      startsAt: new Date(),
    });

    const response = await context.app.inject({
      method: "GET",
      url: `/patients/${patient}/timeline?type=${TIMELINE_ENTRY_TYPE.APPOINTMENT}`,
      headers: auth(adminToken),
    });

    expect(response.statusCode).toBe(200);
    expect((response.json() as { items: Entry[] }).items).toEqual([]);
    expect(CLINIC_MODULE.APPOINTMENTS).toBe("appointments");
  });

  it("cannot be widened by the type query parameter", async () => {
    const response = await timeline(USER_ROLE.RECEPTIONIST, `?type=${TIMELINE_ENTRY_TYPE.VISIT}`);

    expect(response.statusCode).toBe(200);
    expect((response.json() as { items: Entry[] }).items).toEqual([]);
  });

  it("gives a technician the whole timeline, as a doctor", async () => {
    const response = await timeline(USER_ROLE.TECHNICIAN);

    expect(response.statusCode).toBe(200);
  });

  it("never reaches another clinic", async () => {
    const otherClinic = await context.createClinic();
    const otherToken = await context.login(otherClinic.phones[USER_ROLE.ADMIN]);

    const response = await context.app.inject({
      method: "GET",
      url: `/patients/${patientId}/timeline`,
      headers: auth(otherToken),
    });

    expect(response.statusCode).toBe(404);
  });
});
