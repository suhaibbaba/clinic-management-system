import {
  APPOINTMENT_STATUS,
  BOOKING_CONFIRMATION_MODE,
  CLINIC_MODULE,
  CLINIC_MODULES,
  NOTIFICATION_TEMPLATE,
  PAYMENT_METHOD,
  SITE_SECTIONS,
  SITE_SECTION,
  USER_ROLE,
  addDays,
  defaultSiteContent,
  defaultSiteDocument,
  instantFromLocal,
  localDate,
  localWeekday,
  type PortalAccount,
  type PortalBookingReceipt,
  type PortalRecord,
} from "@clinic/shared";
import { eq } from "drizzle-orm";
import {
  appointments,
  attachments,
  clinics,
  portalCodes,
  procedureCatalog,
  siteContent,
} from "@api/database/schema";
import type { SendNotification } from "@api/modules/notifications/lib/notifications";
import { NotificationsService } from "@api/modules/notifications/services/notifications.service";
import { PORTAL_COOKIE_NAME } from "@api/modules/portal/constants";
import { phoneKey } from "@api/modules/portal/lib/portal-code";
import {
  createPatient,
  procedurePayload,
  seedClinicFixtures,
  uniquePhone,
} from "@test/helpers/patient-fixtures";
import { auth, createTestContext, type TestClinic, type TestContext } from "@test/helpers/test-app";

const notificationSettings = {
  notifications: {
    enabled: true,
    remind24h: true,
    remind2h: true,
    templates: {},
  },
};

describe("Patient portal (e2e)", () => {
  let context: TestContext;
  let clinic: TestClinic;
  let neighbour: TestClinic;
  let admin: Record<string, string>;
  let familyPhone: string;
  let motherId: string;
  let childId: string;
  let strangerId: string;
  let neighbourPatientId: string;
  let doctorId: string;
  let catalogItemId: string;
  const sent: SendNotification[] = [];

  const inject = (
    method: "GET" | "POST" | "PUT" | "DELETE",
    url: string,
    headers: Record<string, string> = {},
    payload?: object,
  ) => context.app.inject({ method, url, headers, ...(payload !== undefined && { payload }) });

  const publish = async (
    headers: Record<string, string>,
    portal: boolean,
    pagesEnabled = true,
  ): Promise<void> => {
    const base = defaultSiteDocument();
    const draft = {
      ...base,
      portal,
      pages: base.pages.map((page) => ({ ...page, enabled: pagesEnabled })),
    };

    expect((await inject("PUT", "/website/draft", headers, draft)).statusCode).toBe(200);
    expect((await inject("POST", "/website/publish", headers)).statusCode).toBe(200);
  };

  const lastCodeFor = (phone: string): string => {
    const code = sent.findLast((entry) => entry.to === phone)?.vars["code"];

    if (typeof code !== "string" || !code) {
      throw new Error(`No portal code was sent to ${phone}`);
    }

    return code;
  };

  const forgetCodes = (phone: string) =>
    context.db.delete(portalCodes).where(eq(portalCodes.phoneDigits, phoneKey(phone)));

  const signIn = async (phone: string, slug = clinic.slug): Promise<string> => {
    await forgetCodes(phone);
    expect((await inject("POST", `/public/portal/${slug}/code`, {}, { phone })).statusCode).toBe(
      202,
    );

    const response = await inject(
      "POST",
      `/public/portal/${slug}/session`,
      {},
      { phone, code: lastCodeFor(phone) },
    );

    expect(response.statusCode).toBe(200);

    const cookie = (response.cookies as { name: string; value: string }[]).find(
      (entry) => entry.name === PORTAL_COOKIE_NAME,
    );

    if (!cookie) {
      throw new Error("The portal session cookie was not set");
    }

    return `${PORTAL_COOKIE_NAME}=${cookie.value}`;
  };

  beforeAll(async () => {
    context = await createTestContext();

    const notifications = context.app.get(NotificationsService);
    const send = notifications.send.bind(notifications);
    jest.spyOn(notifications, "send").mockImplementation((message) => {
      sent.push(message);
      return send(message);
    });

    clinic = await context.createClinic();
    neighbour = await context.createClinic();

    for (const target of [clinic, neighbour]) {
      await context.db
        .update(clinics)
        .set({ settings: notificationSettings })
        .where(eq(clinics.id, target.id));
    }

    const adminToken = await context.login(clinic.phones[USER_ROLE.ADMIN]);
    admin = auth(adminToken);
    const fixtures = await seedClinicFixtures(context, clinic, adminToken);
    doctorId = fixtures.doctorId;
    const { catalogId } = fixtures;
    catalogItemId = catalogId;

    familyPhone = uniquePhone();
    motherId = await createPatient(context, adminToken, {
      firstName: "Huda",
      lastName: "Saleh",
      phone: familyPhone,
    });
    childId = await createPatient(context, adminToken, {
      firstName: "Omar",
      lastName: "Saleh",
      phone: familyPhone,
    });
    strangerId = await createPatient(context, adminToken, {
      firstName: "Rami",
      lastName: "Haddad",
      phone: uniquePhone(),
    });

    const procedure = await inject(
      "POST",
      "/performed-procedures",
      admin,
      procedurePayload({ patientId: motherId, doctorId, procedureId: catalogId, tooth: 36 }),
    );
    expect(procedure.statusCode).toBe(201);

    const payment = await inject("POST", "/payments", admin, {
      patientId: motherId,
      amount: "20",
      method: PAYMENT_METHOD.CASH,
      note: "Paid by the husband at the desk",
    });
    expect(payment.statusCode).toBe(201);

    const neighbourAdminToken = await context.login(neighbour.phones[USER_ROLE.ADMIN]);
    neighbourPatientId = await createPatient(context, neighbourAdminToken, {
      firstName: "Lina",
      lastName: "Saleh",
      phone: familyPhone,
    });

    await publish(admin, true);
    await publish(auth(neighbourAdminToken), true);
  });

  beforeEach(() => context.resetThrottle());

  afterAll(async () => {
    await context.close();
  });

  it("is closed until the clinic switches the patient account on", async () => {
    const closed = await context.createClinic();
    const headers = auth(await context.login(closed.phones[USER_ROLE.ADMIN]));

    await publish(headers, false);

    const response = await inject(
      "POST",
      `/public/portal/${closed.slug}/code`,
      {},
      { phone: familyPhone },
    );

    expect(response.statusCode).toBe(404);
  });

  it("takes the switch from the document's portal flag, not from its pages", async () => {
    const other = await context.createClinic();
    const headers = auth(await context.login(other.phones[USER_ROLE.ADMIN]));
    const askCode = async () =>
      (await inject("POST", `/public/portal/${other.slug}/code`, {}, { phone: uniquePhone() }))
        .statusCode;

    await publish(headers, true, false);
    expect(await askCode()).toBe(202);

    await publish(headers, false, true);
    expect(await askCode()).toBe(404);
  });

  it("opens the account for a clinic whose stored website is still the old content", async () => {
    const other = await context.createClinic();
    const askCode = async () =>
      (await inject("POST", `/public/portal/${other.slug}/code`, {}, { phone: uniquePhone() }))
        .statusCode;
    const store = (sections: readonly string[]) =>
      context.db
        .insert(siteContent)
        .values({
          clinicId: other.id,
          draft: { ...defaultSiteContent(), sections },
          published: { ...defaultSiteContent(), sections },
          publishedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: siteContent.clinicId,
          set: {
            draft: { ...defaultSiteContent(), sections },
            published: { ...defaultSiteContent(), sections },
          },
        });

    await store(SITE_SECTIONS);
    expect(await askCode()).toBe(202);

    await store(SITE_SECTIONS.filter((section) => section !== SITE_SECTION.PORTAL));
    expect(await askCode()).toBe(404);
  });

  it("answers the same for a phone with no patient, and sends nothing", async () => {
    const before = sent.length;
    const response = await inject(
      "POST",
      `/public/portal/${clinic.slug}/code`,
      {},
      { phone: uniquePhone() },
    );

    expect(response.statusCode).toBe(202);
    expect(response.json()).toMatchObject({ sent: true });
    expect(sent.length).toBe(before);
  });

  it("says it cannot send a code while the clinic's messages are off, for any phone", async () => {
    await context.db
      .update(clinics)
      .set({
        settings: { notifications: { ...notificationSettings.notifications, enabled: false } },
      })
      .where(eq(clinics.id, clinic.id));

    try {
      for (const phone of [familyPhone, uniquePhone()]) {
        await forgetCodes(phone);
        const response = await inject("POST", `/public/portal/${clinic.slug}/code`, {}, { phone });

        expect(response.statusCode).toBe(202);
        expect(response.json()).toMatchObject({ sent: false });
      }
    } finally {
      await context.db
        .update(clinics)
        .set({ settings: notificationSettings })
        .where(eq(clinics.id, clinic.id));
    }
  });

  it("holds back a second code asked for within a minute", async () => {
    await forgetCodes(familyPhone);
    const ask = () =>
      inject("POST", `/public/portal/${clinic.slug}/code`, {}, { phone: familyPhone });

    expect((await ask()).statusCode).toBe(202);
    const before = sent.length;
    expect((await ask()).statusCode).toBe(202);
    expect(sent.length).toBe(before);
  });

  it("refuses a wrong code and then lets the right one in once", async () => {
    await forgetCodes(familyPhone);
    expect(
      (await inject("POST", `/public/portal/${clinic.slug}/code`, {}, { phone: familyPhone }))
        .statusCode,
    ).toBe(202);

    const code = lastCodeFor(familyPhone);
    const wrong = code === "000000" ? "111111" : "000000";
    const session = (value: string) =>
      inject(
        "POST",
        `/public/portal/${clinic.slug}/session`,
        {},
        { phone: familyPhone, code: value },
      );

    expect((await session(wrong)).statusCode).toBe(401);
    expect((await session(code)).statusCode).toBe(200);
    expect((await session(code)).statusCode).toBe(401);
  });

  it("lists every patient on the phone, in this clinic only", async () => {
    const cookie = await signIn(familyPhone);
    const response = await inject("GET", "/public/portal/account", { cookie });
    const account = response.json() as PortalAccount;

    expect(response.statusCode).toBe(200);
    expect(account).toMatchObject({ clinicSlug: clinic.slug, currency: expect.any(String) });
    expect(account.patients.map((patient) => patient.id).sort()).toEqual(
      [motherId, childId].sort(),
    );
  });

  it("shows what the doctor did and what is owed, without the clinic's internal notes", async () => {
    const cookie = await signIn(familyPhone);
    const response = await inject("GET", `/public/portal/patients/${motherId}`, { cookie });
    const record = response.json() as PortalRecord;

    expect(response.statusCode).toBe(200);
    expect(record.treatments).toHaveLength(1);
    expect(record.treatments[0]).toMatchObject({ name: "Composite filling", teeth: [36] });
    expect(record.balance).toEqual({ charged: "60.00", paid: "20.00", balance: "40.00" });
    expect(record.statement.map((entry) => entry.kind)).toEqual(["payment", "charge"]);
    expect(response.body).not.toContain("Paid by the husband");
    expect(record.treatments[0]).not.toHaveProperty("materialCost");
    expect(record.treatments[0]).not.toHaveProperty("notes");
  });

  it("shows a prescription's notes only once the doctor marks them for the patient", async () => {
    const write = (notes: string, notesForPatient?: boolean) =>
      inject("POST", "/prescriptions", admin, {
        patientId: motherId,
        doctorId,
        items: [{ drug: "Ibuprofen 400 mg", perDose: 1, timesPerDay: 2, days: 3 }],
        notes,
        ...(notesForPatient !== undefined && { notesForPatient }),
      });

    expect((await write("Watch the kidneys")).statusCode).toBe(201);
    expect((await write("Take after food", true)).statusCode).toBe(201);

    const cookie = await signIn(familyPhone);
    const response = await inject("GET", `/public/portal/patients/${motherId}`, { cookie });
    const record = response.json() as PortalRecord;

    expect(record.prescriptions.map((entry) => entry.notes).sort()).toEqual([
      "Take after food",
      null,
    ]);
    expect(response.body).not.toContain("Watch the kidneys");
  });

  it("names a treatment in the language the visitor reads the site in", async () => {
    await context.db
      .update(procedureCatalog)
      .set({ name: { ar: "حشوة تجميلية", en: "Composite filling" } })
      .where(eq(procedureCatalog.id, catalogItemId));
    const cookie = await signIn(familyPhone);
    const name = async (language: string) =>
      (
        (
          await inject("GET", `/public/portal/patients/${motherId}?language=${language}`, {
            cookie,
          })
        ).json() as PortalRecord
      ).treatments[0]?.name;

    expect(await name("en")).toBe("Composite filling");
    expect(await name("ar")).toBe("حشوة تجميلية");

    await context.db
      .update(procedureCatalog)
      .set({ name: { en: "Composite filling" } })
      .where(eq(procedureCatalog.id, catalogItemId));
  });

  it("holds back appointments while the clinic has no appointments module", async () => {
    await context.db.insert(appointments).values({
      clinicId: clinic.id,
      patientId: motherId,
      doctorId,
      startsAt: new Date(Date.now() - 7 * 86_400_000),
    });
    const cookie = await signIn(familyPhone);
    const appointmentsOf = async () =>
      (
        (
          await inject("GET", `/public/portal/patients/${motherId}`, { cookie })
        ).json() as PortalRecord
      ).appointments;

    expect((await appointmentsOf()).length).toBeGreaterThan(0);

    await context.db
      .update(clinics)
      .set({
        modules: CLINIC_MODULES.filter(
          (module) => module !== CLINIC_MODULE.APPOINTMENTS && module !== CLINIC_MODULE.BOOKING,
        ),
      })
      .where(eq(clinics.id, clinic.id));

    try {
      expect(await appointmentsOf()).toEqual([]);
    } finally {
      await context.db
        .update(clinics)
        .set({ modules: [...CLINIC_MODULES] })
        .where(eq(clinics.id, clinic.id));
    }
  });

  it("finds a patient saved under +970 when the phone is given under +972", async () => {
    const national = `56${String(Math.floor(Math.random() * 10_000_000)).padStart(7, "0")}`;
    const patientId = await createPatient(
      context,
      await context.login(clinic.phones[USER_ROLE.ADMIN]),
      { firstName: "سلمى", lastName: "عودة", phone: `+970${national}` },
    );
    const cookie = await signIn(`+972${national}`);
    const account = (
      await inject("GET", "/public/portal/account", { cookie })
    ).json() as PortalAccount;

    expect(account.patients.map((patient) => patient.id)).toEqual([patientId]);
  });

  it("answers 404 for a patient on another phone or in another clinic", async () => {
    const cookie = await signIn(familyPhone);

    for (const id of [strangerId, neighbourPatientId]) {
      expect((await inject("GET", `/public/portal/patients/${id}`, { cookie })).statusCode).toBe(
        404,
      );
    }
  });

  it("signs a short-lived link to the patient's own file only", async () => {
    const file = (patientId: string) =>
      context.db
        .insert(attachments)
        .values({
          clinicId: clinic.id,
          patientId,
          r2Key: `clinic/${clinic.id}/patients/${patientId}/${patientId}-xray.png`,
          filename: "xray.png",
          mime: "image/png",
          sizeBytes: 1024,
        })
        .returning({ id: attachments.id });
    const [own] = await file(motherId);
    const [stranger] = await file(strangerId);
    const cookie = await signIn(familyPhone);
    const link = (patientId: string, attachmentId: string) =>
      inject("GET", `/public/portal/patients/${patientId}/attachments/${attachmentId}/link`, {
        cookie,
      });

    const record = (
      await inject("GET", `/public/portal/patients/${motherId}`, { cookie })
    ).json() as PortalRecord;

    expect(record.attachments.map((entry) => entry.id)).toEqual([own!.id]);
    expect(record.attachments[0]).not.toHaveProperty("r2Key");
    expect(record.attachments[0]).not.toHaveProperty("key");
    expect(record.attachments[0]?.previewUrl).toEqual(expect.any(String));
    expect((await link(motherId, own!.id)).json()).toMatchObject({ url: expect.any(String) });
    expect((await link(motherId, stranger!.id)).statusCode).toBe(404);
    expect((await link(strangerId, stranger!.id)).statusCode).toBe(404);
  });

  it("needs a session", async () => {
    expect((await inject("GET", "/public/portal/account")).statusCode).toBe(401);
    expect(
      (await inject("GET", "/public/portal/account", { cookie: `${PORTAL_COOKIE_NAME}=forged` }))
        .statusCode,
    ).toBe(401);
    expect((await inject("GET", `/public/portal/patients/${motherId}`, admin)).statusCode).toBe(
      401,
    );
  });

  it("locks a code after too many wrong tries", async () => {
    const phone = uniquePhone();
    await createPatient(context, await context.login(clinic.phones[USER_ROLE.ADMIN]), {
      firstName: "Sami",
      lastName: "Nasser",
      phone,
    });

    await inject("POST", `/public/portal/${clinic.slug}/code`, {}, { phone });
    const code = lastCodeFor(phone);
    const wrong = code === "000000" ? "111111" : "000000";

    for (let attempt = 0; attempt < 5; attempt += 1) {
      await inject("POST", `/public/portal/${clinic.slug}/session`, {}, { phone, code: wrong });
    }

    const response = await inject(
      "POST",
      `/public/portal/${clinic.slug}/session`,
      {},
      {
        phone,
        code,
      },
    );

    expect(response.statusCode).toBe(401);
  });

  it("ends the session on sign-out", async () => {
    const cookie = await signIn(familyPhone);

    expect((await inject("DELETE", "/public/portal/session", { cookie })).statusCode).toBe(204);
    expect((await inject("GET", "/public/portal/account", { cookie })).statusCode).toBe(401);
  });

  describe("booking", () => {
    const TIME_ZONE = "Asia/Damascus";
    let slotIndex = 0;

    const nextSlot = (): string => {
      let day = localDate(new Date(), TIME_ZONE);

      do {
        day = addDays(day, 1);
      } while (localWeekday(day, TIME_ZONE) !== 1);

      const index = slotIndex;
      slotIndex += 1;

      return instantFromLocal(day, 9 * 60 + index * 30, TIME_ZONE).toISOString();
    };

    const book = (cookie: string | undefined, payload: object) =>
      inject("POST", `/public/portal/${clinic.slug}/bookings`, cookie ? { cookie } : {}, payload);

    beforeAll(async () => {
      await context.db
        .update(clinics)
        .set({
          workingHours: [{ weekday: 1, ranges: [{ start: "09:00", end: "17:00" }] }],
          settings: {
            ...notificationSettings,
            timezone: TIME_ZONE,
            booking: {
              enabled: true,
              maxDaysAhead: 45,
              minHoursBefore: 2,
              confirmationMode: BOOKING_CONFIRMATION_MODE.OTP,
              holdMinutes: 15,
              maxActivePerPhone: 5,
            },
          },
        })
        .where(eq(clinics.id, clinic.id));
    });

    it("books for a member of the family without a code, and confirms it", async () => {
      const cookie = await signIn(familyPhone);
      const response = await book(cookie, { doctorId, startsAt: nextSlot(), patientId: childId });

      expect(response.statusCode).toBe(201);

      const receipt = response.json() as PortalBookingReceipt;
      expect(receipt.booking?.status).toBe(APPOINTMENT_STATUS.CONFIRMED);

      const [row] = await context.db
        .select({ patientId: appointments.patientId })
        .from(appointments)
        .where(
          eq(
            appointments.id,
            Buffer.from(receipt.token.split(".")[1] ?? "", "base64url").toString("utf8"),
          ),
        );
      expect(row?.patientId).toBe(childId);
      expect(
        sent.some((message) => message.template === NOTIFICATION_TEMPLATE.BOOKING_CONFIRMED),
      ).toBe(true);
    });

    it("adds a new person on the same phone and books for them", async () => {
      const cookie = await signIn(familyPhone);
      const response = await book(cookie, {
        doctorId,
        startsAt: nextSlot(),
        newPatient: { firstName: "Sara", lastName: "Saleh" },
      });

      expect(response.statusCode).toBe(201);

      const account = (
        await inject("GET", "/public/portal/account", { cookie })
      ).json() as PortalAccount;
      const sara = account.patients.find((patient) => patient.firstName === "Sara");
      expect(sara).toBeDefined();
      expect(account.patients).toHaveLength(3);
    });

    it("books for a patient saved under +970 when signed in under +972", async () => {
      const national = `59${String(Math.floor(Math.random() * 10_000_000)).padStart(7, "0")}`;
      const patientId = await createPatient(
        context,
        await context.login(clinic.phones[USER_ROLE.ADMIN]),
        { firstName: "ريم", lastName: "عودة", phone: `+970${national}` },
      );
      const cookie = await signIn(`+972${national}`);

      expect((await book(cookie, { doctorId, startsAt: nextSlot(), patientId })).statusCode).toBe(
        201,
      );
    });

    it("never books for a patient off the account", async () => {
      const cookie = await signIn(familyPhone);

      expect(
        (await book(cookie, { doctorId, startsAt: nextSlot(), patientId: strangerId })).statusCode,
      ).toBe(404);
      expect(
        (
          await book(cookie, {
            doctorId,
            startsAt: nextSlot(),
            patientId: childId,
            newPatient: { firstName: "Sara", lastName: "Saleh" },
          })
        ).statusCode,
      ).toBe(400);
      expect(
        (await book(undefined, { doctorId, startsAt: nextSlot(), patientId: childId })).statusCode,
      ).toBe(401);
    });
  });

  it("closes open sessions when the clinic switches the account off", async () => {
    const neighbourAdmin = auth(await context.login(neighbour.phones[USER_ROLE.ADMIN]));
    const cookie = await signIn(familyPhone, neighbour.slug);

    expect((await inject("GET", "/public/portal/account", { cookie })).statusCode).toBe(200);

    await publish(neighbourAdmin, false);

    expect((await inject("GET", "/public/portal/account", { cookie })).statusCode).toBe(401);
  });
});
