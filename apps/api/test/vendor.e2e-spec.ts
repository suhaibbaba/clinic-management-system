import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import {
  CLINIC_ERROR,
  CLINIC_MODULE,
  NOTIFICATION_CHANNEL,
  SUBSCRIPTION_EVENT,
  SUBSCRIPTION_STATUS,
  USER_ROLE,
  DEFAULT_PLAN_CODE,
  VENDOR_DOMAIN_TAKEN,
  VENDOR_LAST_SPECIALTY,
  VENDOR_SLUG_TAKEN,
  VENDOR_MISSING_MODULES,
  VENDOR_RESET_INVALID,
  addDays,
  type Paginated,
  type Plan,
  type SaveSubscriptionInput,
  type VendorClinicDetail,
  type VendorClinicSummary,
} from "@clinic/shared";
import {
  clinics,
  procedureCatalog,
  subscriptionEvents,
  users,
  vendorUsers,
} from "@api/database/schema";
import { PasswordService } from "@api/modules/auth/services/password.service";
import { SecretsService } from "@api/modules/secrets/services/secrets.service";
import { AccountEmailService } from "@api/modules/email/services/account-email.service";
import { SubscriptionsService } from "@api/modules/vendor/services/subscriptions.service";
import {
  auth,
  createTestContext,
  TEST_PASSWORD,
  type TestClinic,
  type TestContext,
} from "@test/helpers/test-app";

const PASSWORD = "VendorPassword123!";

describe("Vendor console (e2e)", () => {
  let context: TestContext;
  let email: string;
  let cookie: string;

  const today = () => new Date().toISOString().slice(0, 10);
  const noon = (day: string) => new Date(`${day}T12:00:00.000Z`);

  const call = (method: "GET" | "POST" | "PUT" | "PATCH", url: string, payload?: unknown) =>
    context.app.inject({
      method,
      url,
      headers: { cookie },
      ...(payload !== undefined && { payload: payload as Record<string, unknown> }),
    });

  const createPlan = async (modules: readonly string[]): Promise<Plan> => {
    const code = `plan-${randomUUID().slice(0, 8)}`;
    const created = await call("POST", "/vendor/plans", {
      code,
      name: `Plan ${code}`,
      modules,
      maxUsers: null,
      maxDoctors: null,
      isActive: true,
    });

    expect(created.statusCode).toBe(204);

    for (let page = 1; ; page += 1) {
      const list = (await call("GET", `/vendor/plans?limit=100&page=${page}`)).json<
        Paginated<Plan>
      >();
      const plan = list.items.find((item) => item.code === code);

      if (plan) {
        return plan;
      }

      if (page * list.limit >= list.total) {
        throw new Error("The plan was not listed");
      }
    }
  };

  const subscription = (
    planId: string,
    overrides: Partial<SaveSubscriptionInput> = {},
  ): SaveSubscriptionInput => ({
    planId,
    addOnModules: [],
    status: SUBSCRIPTION_STATUS.ACTIVE,
    startsOn: addDays(today(), -30),
    endsOn: addDays(today(), 335),
    graceDays: 14,
    notes: null,
    ...overrides,
  });

  const modulesOf = async (clinic: TestClinic) => {
    const [row] = await context.db
      .select({ modules: clinics.modules })
      .from(clinics)
      .where(eq(clinics.id, clinic.id));

    return row?.modules ?? [];
  };

  beforeAll(async () => {
    context = await createTestContext();
    email = `vendor-${randomUUID().slice(0, 8)}@example.test`;

    await context.db.insert(vendorUsers).values({
      email,
      name: "Vendor",
      passwordHash: await context.app.get(PasswordService).hash(PASSWORD),
    });

    const login = await context.app.inject({
      method: "POST",
      url: "/vendor/session",
      payload: { email, password: PASSWORD },
    });

    expect(login.statusCode).toBe(200);
    cookie = String(login.headers["set-cookie"]).split(";")[0] ?? "";
  });

  afterAll(async () => {
    await context.close();
  });

  describe("the session", () => {
    it("refuses a wrong password", async () => {
      context.resetThrottle();
      const response = await context.app.inject({
        method: "POST",
        url: "/vendor/session",
        payload: { email, password: "wrong-password" },
      });

      expect(response.statusCode).toBe(401);
    });

    it("keeps every vendor route closed without the vendor cookie", async () => {
      for (const url of [
        "/vendor/session",
        "/vendor/clinics",
        "/vendor/plans",
        "/vendor/overview",
      ]) {
        const response = await context.app.inject({ method: "GET", url });

        expect([url, response.statusCode]).toEqual([url, 401]);
      }
    });

    it("never takes a clinic admin's token for a vendor session", async () => {
      const clinic = await context.createClinic();
      const response = await context.app.inject({
        method: "GET",
        url: "/vendor/clinics",
        headers: auth(await context.login(clinic.phones[USER_ROLE.ADMIN])),
      });

      expect(response.statusCode).toBe(401);
    });

    it("never takes the vendor cookie on a clinic route", async () => {
      const response = await call("GET", "/patients");

      expect(response.statusCode).toBe(401);
    });

    it("answers who is signed in", async () => {
      const response = await call("GET", "/vendor/session");

      expect(response.json()).toMatchObject({ email, name: "Vendor" });
    });
  });

  describe("subscriptions", () => {
    it("computes a clinic's modules from its plan and add-ons, and records the change", async () => {
      const clinic = await context.createClinic({ modules: [] });
      const plan = await createPlan([CLINIC_MODULE.APPOINTMENTS, CLINIC_MODULE.LABS]);

      const saved = await call(
        "PUT",
        `/vendor/clinics/${clinic.id}/subscription`,
        subscription(plan.id, { addOnModules: [CLINIC_MODULE.WEBSITE] }),
      );

      expect(saved.statusCode).toBe(204);
      expect(await modulesOf(clinic)).toEqual([
        CLINIC_MODULE.APPOINTMENTS,
        CLINIC_MODULE.LABS,
        CLINIC_MODULE.WEBSITE,
      ]);

      const detail = (await call("GET", `/vendor/clinics/${clinic.id}`)).json<VendorClinicDetail>();

      expect(detail.subscription).toMatchObject({
        planId: plan.id,
        status: SUBSCRIPTION_STATUS.ACTIVE,
        addOnModules: [CLINIC_MODULE.WEBSITE],
      });
      expect(detail.events[0]).toMatchObject({
        action: SUBSCRIPTION_EVENT.SUBSCRIPTION_SAVED,
        actor: "Vendor",
        oldValue: null,
      });
    });

    it("refuses booking without appointments", async () => {
      const clinic = await context.createClinic({ modules: [] });
      const plan = await createPlan([CLINIC_MODULE.LABS]);

      const saved = await call(
        "PUT",
        `/vendor/clinics/${clinic.id}/subscription`,
        subscription(plan.id, { addOnModules: [CLINIC_MODULE.BOOKING] }),
      );

      expect(saved.statusCode).toBe(400);
      expect(saved.json()).toMatchObject({ message: VENDOR_MISSING_MODULES });
      expect(await modulesOf(clinic)).toEqual([]);
    });

    it("carries a plan's new modules to every clinic on it", async () => {
      const clinic = await context.createClinic({ modules: [] });
      const plan = await createPlan([CLINIC_MODULE.LABS]);

      await call("PUT", `/vendor/clinics/${clinic.id}/subscription`, subscription(plan.id));

      const updated = await call("PATCH", `/vendor/plans/${plan.id}`, {
        code: plan.code,
        name: plan.name,
        modules: [CLINIC_MODULE.LABS, CLINIC_MODULE.INVENTORY],
        maxUsers: null,
        maxDoctors: null,
        isActive: true,
      });

      expect(updated.statusCode).toBe(204);
      expect(await modulesOf(clinic)).toEqual([CLINIC_MODULE.LABS, CLINIC_MODULE.INVENTORY]);
    });

    it("lists a clinic with its subscription and filters by status", async () => {
      const clinic = await context.createClinic({ modules: [] });
      const plan = await createPlan([CLINIC_MODULE.LABS]);

      await call(
        "PUT",
        `/vendor/clinics/${clinic.id}/subscription`,
        subscription(plan.id, { status: SUBSCRIPTION_STATUS.TRIAL }),
      );

      const trials = (await call("GET", `/vendor/clinics?status=trial&search=${clinic.slug}`)).json<
        Paginated<VendorClinicSummary>
      >();
      const unmanaged = (
        await call("GET", `/vendor/clinics?status=none&search=${clinic.slug}`)
      ).json<Paginated<VendorClinicSummary>>();

      expect(trials.items.map((item) => item.id)).toEqual([clinic.id]);
      expect(trials.items[0]?.subscription?.planName).toBe(plan.name);
      expect(trials.items[0]?.users).toBeGreaterThan(0);
      expect(unmanaged.items).toEqual([]);
    });
  });

  describe("expiry", () => {
    it("moves an ended subscription to grace, then suspends it, recording each step", async () => {
      const clinic = await context.createClinic({ modules: [] });
      const plan = await createPlan([CLINIC_MODULE.LABS]);
      const service = context.app.get(SubscriptionsService);

      await call(
        "PUT",
        `/vendor/clinics/${clinic.id}/subscription`,
        subscription(plan.id, { endsOn: addDays(today(), -1), graceDays: 3 }),
      );

      await service.advance(noon(today()));
      expect(
        (await call("GET", `/vendor/clinics/${clinic.id}`)).json<VendorClinicDetail>().subscription
          ?.status,
      ).toBe(SUBSCRIPTION_STATUS.GRACE);

      await service.advance(noon(addDays(today(), 5)));
      expect(
        (await call("GET", `/vendor/clinics/${clinic.id}`)).json<VendorClinicDetail>().subscription
          ?.status,
      ).toBe(SUBSCRIPTION_STATUS.SUSPENDED);

      const events = await context.db
        .select({ action: subscriptionEvents.action, actor: subscriptionEvents.vendorUserId })
        .from(subscriptionEvents)
        .where(eq(subscriptionEvents.clinicId, clinic.id));

      expect(events.filter((event) => event.action === SUBSCRIPTION_EVENT.STATUS_ADVANCED)).toEqual(
        [
          { action: SUBSCRIPTION_EVENT.STATUS_ADVANCED, actor: null },
          { action: SUBSCRIPTION_EVENT.STATUS_ADVANCED, actor: null },
        ],
      );
    });

    it("ends a subscription by the clinic's own date, not the server's", async () => {
      const clinic = await context.createClinic({ modules: [] });
      const plan = await createPlan([]);
      const endsOn = addDays(today(), 10);

      await call(
        "PUT",
        `/vendor/clinics/${clinic.id}/subscription`,
        subscription(plan.id, { endsOn, graceDays: 3 }),
      );
      await context.app.get(SubscriptionsService).advance(new Date(`${endsOn}T23:30:00.000Z`));

      expect(
        (await call("GET", `/vendor/clinics/${clinic.id}`)).json<VendorClinicDetail>().subscription
          ?.status,
      ).toBe(SUBSCRIPTION_STATUS.GRACE);
    });

    it("keeps the previous modules until a future start, then switches", async () => {
      const clinic = await context.createClinic({ modules: [CLINIC_MODULE.EXPENSES] });
      const plan = await createPlan([CLINIC_MODULE.LABS]);
      const startsOn = addDays(today(), 5);

      await call(
        "PUT",
        `/vendor/clinics/${clinic.id}/subscription`,
        subscription(plan.id, { startsOn }),
      );
      expect(await modulesOf(clinic)).toEqual([CLINIC_MODULE.EXPENSES]);

      await context.app.get(SubscriptionsService).advance(noon(addDays(startsOn, -1)));
      expect(await modulesOf(clinic)).toEqual([CLINIC_MODULE.EXPENSES]);

      await context.app.get(SubscriptionsService).advance(noon(startsOn));
      expect(await modulesOf(clinic)).toEqual([CLINIC_MODULE.LABS]);
    });

    it("leaves a subscription without an end date alone", async () => {
      const clinic = await context.createClinic({ modules: [] });
      const plan = await createPlan([CLINIC_MODULE.LABS]);

      await call(
        "PUT",
        `/vendor/clinics/${clinic.id}/subscription`,
        subscription(plan.id, { endsOn: null }),
      );
      await context.app.get(SubscriptionsService).advance(noon(addDays(today(), 3650)));

      expect(
        (await call("GET", `/vendor/clinics/${clinic.id}`)).json<VendorClinicDetail>().subscription
          ?.status,
      ).toBe(SUBSCRIPTION_STATUS.ACTIVE);
    });
  });

  describe("a suspended clinic", () => {
    it("reads but refuses every change, to the admin too", async () => {
      const clinic = await context.createClinic({ modules: [] });
      const plan = await createPlan([]);
      const headers = auth(await context.login(clinic.phones[USER_ROLE.ADMIN]));

      await call(
        "PUT",
        `/vendor/clinics/${clinic.id}/subscription`,
        subscription(plan.id, { status: SUBSCRIPTION_STATUS.SUSPENDED }),
      );

      const read = await context.app.inject({ method: "GET", url: "/patients", headers });
      const write = await context.app.inject({
        method: "POST",
        url: "/notes",
        headers,
        payload: { body: "note" },
      });

      expect(read.statusCode).toBe(200);
      expect(write.statusCode).toBe(403);
      expect(write.json()).toMatchObject({ message: CLINIC_ERROR.SUSPENDED });
    });
  });

  describe("the domain", () => {
    it("stores the bare domain, records the change and finds the clinic by it", async () => {
      const clinic = await context.createClinic({ modules: [] });
      const domain = `clinic-${randomUUID().slice(0, 8)}.example.ps`;

      const saved = await call("PUT", `/vendor/clinics/${clinic.id}/domain`, {
        domain: `https://www.${domain.toUpperCase()}/`,
      });

      expect(saved.statusCode).toBe(204);

      const detail = (await call("GET", `/vendor/clinics/${clinic.id}`)).json<VendorClinicDetail>();
      const found = (await call("GET", `/vendor/clinics?search=${domain}`)).json<
        Paginated<VendorClinicSummary>
      >();

      expect(detail.domain).toBe(domain);
      expect(detail.events[0]).toMatchObject({
        action: SUBSCRIPTION_EVENT.DOMAIN_CHANGED,
        oldValue: { domain: null },
        newValue: { domain },
      });
      expect(found.items.map((item) => item.id)).toEqual([clinic.id]);
    });

    it("refuses a domain another clinic already has", async () => {
      const first = await context.createClinic({ modules: [] });
      const second = await context.createClinic({ modules: [] });
      const domain = `taken-${randomUUID().slice(0, 8)}.example.ps`;

      await call("PUT", `/vendor/clinics/${first.id}/domain`, { domain });
      const taken = await call("PUT", `/vendor/clinics/${second.id}/domain`, { domain });

      expect(taken.statusCode).toBe(409);
      expect(taken.json()).toMatchObject({ message: VENDOR_DOMAIN_TAKEN });
    });

    it("refuses something that is not a domain, and clears one with null", async () => {
      const clinic = await context.createClinic({ modules: [] });

      await call("PUT", `/vendor/clinics/${clinic.id}/domain`, {
        domain: `clear-${randomUUID().slice(0, 8)}.example.ps`,
      });

      expect(
        (await call("PUT", `/vendor/clinics/${clinic.id}/domain`, { domain: "not a domain" }))
          .statusCode,
      ).toBe(400);
      expect(
        (await call("PUT", `/vendor/clinics/${clinic.id}/domain`, { domain: null })).statusCode,
      ).toBe(204);
      expect(
        (await call("GET", `/vendor/clinics/${clinic.id}`)).json<VendorClinicDetail>().domain,
      ).toBeNull();
    });
  });

  describe("the dashboard domain", () => {
    it("keeps the whole host, admin. included, and records the change", async () => {
      const clinic = await context.createClinic({ modules: [] });
      const host = `admin.dash-${randomUUID().slice(0, 8)}.example.ps`;

      const saved = await call("PUT", `/vendor/clinics/${clinic.id}/app-domain`, {
        appDomain: `https://${host.toUpperCase()}/`,
      });

      expect(saved.statusCode).toBe(204);

      const detail = (await call("GET", `/vendor/clinics/${clinic.id}`)).json<VendorClinicDetail>();

      expect(detail.appDomain).toBe(host);
      expect(detail.events[0]).toMatchObject({
        action: SUBSCRIPTION_EVENT.APP_DOMAIN_CHANGED,
        oldValue: { appDomain: null },
        newValue: { appDomain: host },
      });
    });

    it("refuses a dashboard domain another clinic already has, and clears one with null", async () => {
      const first = await context.createClinic({ modules: [] });
      const second = await context.createClinic({ modules: [] });
      const host = `admin.taken-${randomUUID().slice(0, 8)}.example.ps`;

      await call("PUT", `/vendor/clinics/${first.id}/app-domain`, { appDomain: host });
      const taken = await call("PUT", `/vendor/clinics/${second.id}/app-domain`, {
        appDomain: host,
      });

      expect(taken.statusCode).toBe(409);
      expect(taken.json()).toMatchObject({ message: VENDOR_DOMAIN_TAKEN });
      expect(
        (await call("PUT", `/vendor/clinics/${first.id}/app-domain`, { appDomain: null }))
          .statusCode,
      ).toBe(204);
      expect(
        (await call("GET", `/vendor/clinics/${first.id}`)).json<VendorClinicDetail>().appDomain,
      ).toBeNull();
    });
  });

  describe("the message channel", () => {
    it("starts on SMS, switches to WhatsApp and records the change", async () => {
      const clinic = await context.createClinic({ modules: [] });

      expect(
        (await call("GET", `/vendor/clinics/${clinic.id}`)).json<VendorClinicDetail>()
          .messageChannel,
      ).toBe(NOTIFICATION_CHANNEL.SMS);

      const saved = await call("PUT", `/vendor/clinics/${clinic.id}/message-channel`, {
        channel: NOTIFICATION_CHANNEL.WHATSAPP,
      });

      expect(saved.statusCode).toBe(204);

      const detail = (await call("GET", `/vendor/clinics/${clinic.id}`)).json<VendorClinicDetail>();

      expect(detail.messageChannel).toBe(NOTIFICATION_CHANNEL.WHATSAPP);
      expect(detail.events[0]).toMatchObject({
        action: SUBSCRIPTION_EVENT.MESSAGE_CHANNEL_CHANGED,
        oldValue: { channel: NOTIFICATION_CHANNEL.SMS },
        newValue: { channel: NOTIFICATION_CHANNEL.WHATSAPP },
      });
    });

    it("refuses a channel it does not know and records nothing for the same one", async () => {
      const clinic = await context.createClinic({ modules: [] });

      expect(
        (await call("PUT", `/vendor/clinics/${clinic.id}/message-channel`, { channel: "fax" }))
          .statusCode,
      ).toBe(400);
      expect(
        (
          await call("PUT", `/vendor/clinics/${clinic.id}/message-channel`, {
            channel: NOTIFICATION_CHANNEL.SMS,
          })
        ).statusCode,
      ).toBe(204);
      expect(
        (await call("GET", `/vendor/clinics/${clinic.id}`)).json<VendorClinicDetail>().events,
      ).not.toContainEqual(
        expect.objectContaining({ action: SUBSCRIPTION_EVENT.MESSAGE_CHANNEL_CHANGED }),
      );
    });

    it("cannot be changed by the clinic's own admin through its settings", async () => {
      const clinic = await context.createClinic({ modules: [] });
      const admin = await context.login(clinic.phones[USER_ROLE.ADMIN]);

      await context.app.inject({
        method: "PATCH",
        url: "/clinic",
        headers: auth(admin),
        payload: { settings: { notifications: { channel: NOTIFICATION_CHANNEL.WHATSAPP } } },
      });

      const [row] = await context.db
        .select({ channel: clinics.messageChannel })
        .from(clinics)
        .where(eq(clinics.id, clinic.id));

      expect(row?.channel).toBe(NOTIFICATION_CHANNEL.SMS);
    });
  });

  describe("the clinic's email and Google keys", () => {
    const RESEND_KEY = "re_clinic_own_resend_key_1234";
    const GOOGLE_SECRET = "GOCSPX-clinic-own-secret-9876";

    it("stores the secrets sealed, and shows and records only their last four characters", async () => {
      const clinic = await context.createClinic({ modules: [] });

      const saved = await call("PUT", `/vendor/clinics/${clinic.id}/keys`, {
        emailFrom: "Clinic <no-reply@clinic.example.ps>",
        resendApiKey: RESEND_KEY,
        googleClientId: "clinic-own.apps.googleusercontent.com",
        googleClientSecret: GOOGLE_SECRET,
      });

      expect(saved.statusCode).toBe(204);

      const response = await call("GET", `/vendor/clinics/${clinic.id}`);
      const detail = response.json<VendorClinicDetail>();

      expect(detail.keys).toEqual({
        encryptionAvailable: true,
        emailFrom: "Clinic <no-reply@clinic.example.ps>",
        resendApiKeyHint: "1234",
        googleClientId: "clinic-own.apps.googleusercontent.com",
        googleClientSecretHint: "9876",
      });
      expect(response.body).not.toContain(RESEND_KEY);
      expect(response.body).not.toContain(GOOGLE_SECRET);
      expect(detail.events[0]).toMatchObject({
        action: SUBSCRIPTION_EVENT.KEYS_CHANGED,
        newValue: { resendApiKey: "1234", googleClientSecret: "9876" },
      });

      const secrets = context.app.get(SecretsService);
      expect(await secrets.resendApiKey(clinic.id)).toBe(RESEND_KEY);
      expect(await secrets.googleClientSecret(clinic.id)).toBe(GOOGLE_SECRET);
    });

    it("leaves what is not sent alone, and removes what is sent as null", async () => {
      const clinic = await context.createClinic({ modules: [] });

      await call("PUT", `/vendor/clinics/${clinic.id}/keys`, {
        emailFrom: "Clinic <no-reply@clinic.example.ps>",
        resendApiKey: RESEND_KEY,
      });
      await call("PUT", `/vendor/clinics/${clinic.id}/keys`, {
        googleClientId: "clinic-own.apps.googleusercontent.com",
      });

      expect(
        (await call("GET", `/vendor/clinics/${clinic.id}`)).json<VendorClinicDetail>().keys,
      ).toMatchObject({
        emailFrom: "Clinic <no-reply@clinic.example.ps>",
        resendApiKeyHint: "1234",
      });

      await call("PUT", `/vendor/clinics/${clinic.id}/keys`, {
        emailFrom: null,
        resendApiKey: null,
      });

      expect(
        (await call("GET", `/vendor/clinics/${clinic.id}`)).json<VendorClinicDetail>().keys,
      ).toMatchObject({
        emailFrom: null,
        resendApiKeyHint: null,
        googleClientId: "clinic-own.apps.googleusercontent.com",
      });
      expect(await context.app.get(SecretsService).resendApiKey(clinic.id)).toBeNull();
    });

    it("refuses a secret too short to be real", async () => {
      const clinic = await context.createClinic({ modules: [] });

      expect(
        (await call("PUT", `/vendor/clinics/${clinic.id}/keys`, { resendApiKey: "re_1" }))
          .statusCode,
      ).toBe(400);
    });

    it("keeps the keys out of every clinic screen, the assistant's key page included", async () => {
      const clinic = await context.createClinic({ modules: [CLINIC_MODULE.ASSISTANT] });

      await call("PUT", `/vendor/clinics/${clinic.id}/keys`, { resendApiKey: RESEND_KEY });

      const page = await context.app.inject({
        method: "GET",
        url: "/ai/secrets",
        headers: auth(await context.login(clinic.phones[USER_ROLE.ADMIN])),
      });

      expect(page.statusCode).toBe(200);
      expect(Object.keys(page.json<{ secrets: object }>().secrets)).not.toContain("resend_api_key");
      expect(page.body).not.toContain("1234");
    });
  });

  describe("creating and removing a clinic", () => {
    const newClinic = (planId: string) => {
      const suffix = randomUUID().slice(0, 8);

      return {
        name: { ar: `عيادة ${suffix}`, en: `Clinic ${suffix}` },
        slug: `new-${suffix}`,
        country: "PS",
        domain: `new-${suffix}.example.ps`,
        specialties: ["orthopedic"],
        planId,
        trialDays: 30,
        admin: {
          firstName: "سامر",
          lastName: "نصار",
          phone: `+97059${String(Date.now()).slice(-7)}`,
          email: `admin-${suffix}@example.test`,
        },
      };
    };

    it("refuses an admin without an email, where the sign-in code goes", async () => {
      const plan = await createPlan([]);
      const input = newClinic(plan.id);

      const created = await call("POST", "/vendor/clinics", {
        ...input,
        admin: { ...input.admin, email: null },
      });

      expect(created.statusCode).toBe(400);
    });

    it("gives the admin the password set at creation, and none when it is left out", async () => {
      const plan = await createPlan([]);
      const withPassword = newClinic(plan.id);
      const host = `admin.${withPassword.slug}.example.ps`;
      const password = "AdminPassword123";

      const created = await call("POST", "/vendor/clinics", {
        ...withPassword,
        admin: { ...withPassword.admin, password },
      });
      const { id } = created.json<{ id: string }>();
      await call("PUT", `/vendor/clinics/${id}/app-domain`, { appDomain: host });
      context.resetThrottle();

      const signIn = await context.app.inject({
        method: "POST",
        url: "/auth/login",
        headers: { host },
        payload: { identifier: withPassword.admin.phone, password },
      });

      expect(created.statusCode).toBe(201);
      expect(signIn.statusCode).toBe(200);

      const without = await call("POST", "/vendor/clinics", newClinic(plan.id));
      const [admin] = await context.db
        .select({ passwordHash: users.passwordHash })
        .from(users)
        .where(eq(users.clinicId, without.json<{ id: string }>().id));

      expect(admin?.passwordHash).toBeNull();
    });

    it("refuses an admin password too short to be one", async () => {
      const plan = await createPlan([]);
      const input = newClinic(plan.id);

      const created = await call("POST", "/vendor/clinics", {
        ...input,
        admin: { ...input.admin, password: "short" },
      });

      expect(created.statusCode).toBe(400);
    });

    it("creates the clinic, its admin, its specialty and a trial on the plan", async () => {
      const plan = await createPlan([CLINIC_MODULE.APPOINTMENTS, CLINIC_MODULE.LABS]);
      const input = newClinic(plan.id);

      const created = await call("POST", "/vendor/clinics", input);

      expect(created.statusCode).toBe(201);

      const id = created.json<{ id: string }>().id;
      const detail = (await call("GET", `/vendor/clinics/${id}`)).json<VendorClinicDetail>();
      const [admin] = await context.db
        .select({ role: users.role, phone: users.phone })
        .from(users)
        .where(eq(users.clinicId, id));

      expect(detail).toMatchObject({
        slug: input.slug,
        domain: input.domain,
        modules: [CLINIC_MODULE.APPOINTMENTS, CLINIC_MODULE.LABS],
        specialties: ["orthopedic"],
        users: 1,
        subscription: {
          planId: plan.id,
          status: SUBSCRIPTION_STATUS.TRIAL,
          startsOn: today(),
          endsOn: addDays(today(), 30),
        },
      });
      expect(admin).toMatchObject({ role: USER_ROLE.ADMIN, phone: input.admin.phone });
      expect(detail.events[0]?.action).toBe(SUBSCRIPTION_EVENT.CLINIC_CREATED);
    });

    it("puts a clinic created without a plan on Basic with the modules chosen", async () => {
      const { planId: _plan, ...input } = newClinic(randomUUID());
      const created = await call("POST", "/vendor/clinics", {
        ...input,
        modules: [CLINIC_MODULE.BOOKING, CLINIC_MODULE.APPOINTMENTS],
      });
      const detail = (
        await call("GET", `/vendor/clinics/${created.json<{ id: string }>().id}`)
      ).json<VendorClinicDetail>();

      expect(created.statusCode).toBe(201);
      expect(detail.modules).toEqual([CLINIC_MODULE.APPOINTMENTS, CLINIC_MODULE.BOOKING]);
      expect(detail.subscription).toMatchObject({
        planName: "Basic",
        addOnModules: [CLINIC_MODULE.APPOINTMENTS, CLINIC_MODULE.BOOKING],
      });

      const lonely = await call("POST", "/vendor/clinics", {
        ...newClinic(randomUUID()),
        planId: undefined,
        modules: [CLINIC_MODULE.BOOKING],
      });

      expect(lonely.statusCode).toBe(400);
    });

    it("refuses a slug another clinic has", async () => {
      const plan = await createPlan([]);
      const first = newClinic(plan.id);

      await call("POST", "/vendor/clinics", first);
      const again = await call("POST", "/vendor/clinics", {
        ...newClinic(plan.id),
        slug: first.slug,
      });

      expect(again.statusCode).toBe(409);
      expect(again.json()).toMatchObject({ message: VENDOR_SLUG_TAKEN });
    });

    it("signs a removed clinic's staff out and keeps them out, until it is restored", async () => {
      const clinic = await context.createClinic({ modules: [] });
      const token = await context.login(clinic.phones[USER_ROLE.ADMIN]);
      const signIn = () =>
        context.app.inject({
          method: "POST",
          url: "/auth/login",
          payload: { identifier: clinic.phones[USER_ROLE.ADMIN], password: TEST_PASSWORD },
        });

      const removed = await context.app.inject({
        method: "DELETE",
        url: `/vendor/clinics/${clinic.id}`,
        headers: { cookie },
      });

      expect(removed.statusCode).toBe(204);
      expect(
        (await context.app.inject({ method: "GET", url: "/patients", headers: auth(token) }))
          .statusCode,
      ).toBe(401);
      context.resetThrottle();
      expect((await signIn()).statusCode).toBe(401);

      const listed = (
        await call("GET", `/vendor/clinics?status=removed&search=${clinic.slug}`)
      ).json<Paginated<VendorClinicSummary>>();
      const live = (await call("GET", `/vendor/clinics?search=${clinic.slug}`)).json<
        Paginated<VendorClinicSummary>
      >();

      expect(listed.items[0]?.removedAt).toEqual(expect.any(String));
      expect(live.items).toEqual([]);

      expect((await call("POST", `/vendor/clinics/${clinic.id}/restore`)).statusCode).toBe(204);
      context.resetThrottle();
      expect((await signIn()).statusCode).toBe(200);

      const history = (
        await call("GET", `/vendor/clinics/${clinic.id}`)
      ).json<VendorClinicDetail>();

      expect(history.events.slice(0, 2).map((event) => event.action)).toEqual([
        SUBSCRIPTION_EVENT.CLINIC_RESTORED,
        SUBSCRIPTION_EVENT.CLINIC_REMOVED,
      ]);
    });
  });

  describe("switching modules and specialties by hand", () => {
    it("ships a core-only Basic plan", async () => {
      const plans = (await call("GET", "/vendor/plans?limit=100")).json<Paginated<Plan>>();

      expect(plans.items.find((plan) => plan.code === DEFAULT_PLAN_CODE)).toMatchObject({
        name: "Basic",
        modules: [],
        isActive: true,
      });
    });

    it("sets an unmanaged clinic's modules directly and records the change", async () => {
      const clinic = await context.createClinic({ modules: [] });

      const saved = await call("PUT", `/vendor/clinics/${clinic.id}/modules`, {
        modules: [CLINIC_MODULE.LABS, CLINIC_MODULE.APPOINTMENTS],
      });

      expect(saved.statusCode).toBe(204);
      expect(await modulesOf(clinic)).toEqual([CLINIC_MODULE.APPOINTMENTS, CLINIC_MODULE.LABS]);
      expect(
        (await call("GET", `/vendor/clinics/${clinic.id}`)).json<VendorClinicDetail>().events[0]
          ?.action,
      ).toBe(SUBSCRIPTION_EVENT.MODULES_CHANGED);
    });

    it("turns a subscribed clinic's extra modules into add-ons and keeps the plan's", async () => {
      const clinic = await context.createClinic({ modules: [] });
      const plan = await createPlan([CLINIC_MODULE.APPOINTMENTS]);

      await call("PUT", `/vendor/clinics/${clinic.id}/subscription`, subscription(plan.id));
      const saved = await call("PUT", `/vendor/clinics/${clinic.id}/modules`, {
        modules: [CLINIC_MODULE.BOOKING],
      });

      expect(saved.statusCode).toBe(204);
      expect(await modulesOf(clinic)).toEqual([CLINIC_MODULE.APPOINTMENTS, CLINIC_MODULE.BOOKING]);
      expect(
        (await call("GET", `/vendor/clinics/${clinic.id}`)).json<VendorClinicDetail>().subscription
          ?.addOnModules,
      ).toEqual([CLINIC_MODULE.BOOKING]);
    });

    it("refuses booking without appointments", async () => {
      const clinic = await context.createClinic({ modules: [] });
      const saved = await call("PUT", `/vendor/clinics/${clinic.id}/modules`, {
        modules: [CLINIC_MODULE.BOOKING],
      });

      expect(saved.statusCode).toBe(400);
      expect(saved.json()).toMatchObject({ message: VENDOR_MISSING_MODULES });
    });

    it("switches a specialty off and on, but never the last one", async () => {
      const clinic = await context.createClinic({ modules: [] });

      await call("POST", `/vendor/clinics/${clinic.id}/specialties`, { code: "orthopedic" });

      const off = await context.app.inject({
        method: "DELETE",
        url: `/vendor/clinics/${clinic.id}/specialties/orthopedic`,
        headers: { cookie },
      });
      const last = await context.app.inject({
        method: "DELETE",
        url: `/vendor/clinics/${clinic.id}/specialties/dental`,
        headers: { cookie },
      });

      expect(off.statusCode).toBe(204);
      expect(last.statusCode).toBe(400);
      expect(last.json()).toMatchObject({ message: VENDOR_LAST_SPECIALTY });
      expect(
        (await call("GET", `/vendor/clinics/${clinic.id}`)).json<VendorClinicDetail>().specialties,
      ).toEqual(["dental"]);

      await call("POST", `/vendor/clinics/${clinic.id}/specialties`, { code: "orthopedic" });

      expect(
        (await call("GET", `/vendor/clinics/${clinic.id}`)).json<VendorClinicDetail>().specialties,
      ).toEqual(["dental", "orthopedic"]);
    });

    it("never brings back a pack procedure the clinic deleted when the specialty returns", async () => {
      const clinic = await context.createClinic({ modules: [] });
      await call("POST", `/vendor/clinics/${clinic.id}/specialties`, { code: "orthopedic" });

      const [removed] = await context.db
        .update(procedureCatalog)
        .set({ deletedAt: new Date() })
        .where(and(eq(procedureCatalog.clinicId, clinic.id), eq(procedureCatalog.code, "TKR")))
        .returning({ id: procedureCatalog.id });
      expect(removed).toBeDefined();

      await context.app.inject({
        method: "DELETE",
        url: `/vendor/clinics/${clinic.id}/specialties/orthopedic`,
        headers: { cookie },
      });
      await call("POST", `/vendor/clinics/${clinic.id}/specialties`, { code: "orthopedic" });

      const rows = await context.db
        .select({ deletedAt: procedureCatalog.deletedAt })
        .from(procedureCatalog)
        .where(and(eq(procedureCatalog.clinicId, clinic.id), eq(procedureCatalog.code, "TKR")));
      expect(rows).toHaveLength(1);
      expect(rows[0]?.deletedAt).not.toBeNull();
    });
  });

  describe("forgotten password", () => {
    it("answers the same for an unknown email and sends nothing", async () => {
      const send = jest.spyOn(context.app.get(AccountEmailService), "sendVendorReset");
      const response = await context.app.inject({
        method: "POST",
        url: "/vendor/password/forgot",
        payload: { email: "nobody@example.test" },
      });

      expect(response.statusCode).toBe(204);
      expect(send).not.toHaveBeenCalled();
      send.mockRestore();
    });

    it("emails a one-hour link that sets a new password once and signs other sessions out", async () => {
      context.resetThrottle();
      const resetEmail = `reset-${randomUUID().slice(0, 8)}@example.test`;

      await context.db.insert(vendorUsers).values({
        email: resetEmail,
        name: "Reset",
        passwordHash: await context.app.get(PasswordService).hash(PASSWORD),
      });
      const before = await context.app.inject({
        method: "POST",
        url: "/vendor/session",
        payload: { email: resetEmail, password: PASSWORD },
      });
      const oldCookie = String(before.headers["set-cookie"]).split(";")[0] ?? "";
      const send = jest.spyOn(context.app.get(AccountEmailService), "sendVendorReset");

      await context.app.inject({
        method: "POST",
        url: "/vendor/password/forgot",
        payload: { email: resetEmail.toUpperCase(), language: "en" },
      });

      expect(send).toHaveBeenCalledWith(resetEmail, "Reset", "en", expect.any(String), 1);

      const url = new URL(String(send.mock.calls[0]?.[3]));
      const token = url.searchParams.get("token") ?? "";
      send.mockRestore();

      expect(url.pathname).toBe("/vendor/reset");

      const reset = () =>
        context.app.inject({
          method: "POST",
          url: "/vendor/password/reset",
          payload: { token, password: "A-brand-new-password" },
        });

      expect((await reset()).statusCode).toBe(204);
      expect((await reset()).json()).toMatchObject({ message: VENDOR_RESET_INVALID });

      const stale = await context.app.inject({
        method: "GET",
        url: "/vendor/session",
        headers: { cookie: oldCookie },
      });
      const after = await context.app.inject({
        method: "POST",
        url: "/vendor/session",
        payload: { email: resetEmail, password: "A-brand-new-password" },
      });

      expect(stale.statusCode).toBe(401);
      expect(after.statusCode).toBe(200);
    });
  });

  it("keeps the change history append-only", async () => {
    await expect(
      context.db.update(subscriptionEvents).set({ action: "rewritten" }),
    ).rejects.toThrow();
  });
});
