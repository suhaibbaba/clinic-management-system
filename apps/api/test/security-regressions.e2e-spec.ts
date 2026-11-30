import {
  AI_TOOL,
  AI_TOOL_ERROR,
  ATTACHMENT_TYPE,
  AUTH_ERROR,
  BOOKING_CONFIRMATION_MODE,
  BOOKING_ERROR,
  CLINIC_MODULE,
  CLINIC_MODULES,
  NOTIFICATION_TEMPLATE,
  USER_ERROR,
  USER_ROLE,
  addDays,
  instantFromLocal,
  localDate,
  localWeekday,
  type UserRole,
} from "@clinic/shared";
import { and, eq } from "drizzle-orm";
import {
  aiProposals,
  appointments,
  auditLog,
  clinics,
  notificationsLog,
  passkeys,
  prescriptions,
  roleCapabilities,
} from "@api/database/schema";
import { AiConversationsService } from "@api/modules/ai/services/ai-conversations.service";
import { AccountInvitationsService } from "@api/modules/email/services/account-invitations.service";
import { ToolRunnerService } from "@api/modules/ai/tools/tool-runner.service";
import { NotificationsService } from "@api/modules/notifications/services/notifications.service";
import type { SendNotification } from "@api/modules/notifications/lib/notifications";
import { PermissionsService } from "@api/modules/permissions/services/permissions.service";
import { StorageService } from "@api/modules/storage/services/storage.service";
import {
  createPatient,
  nameParts,
  seedClinicFixtures,
  uniquePhone,
} from "@test/helpers/patient-fixtures";
import { SoftAuthenticator } from "@test/helpers/soft-authenticator";
import { staffName } from "@test/helpers/staff-name";
import {
  auth,
  createTestContext,
  TEST_PASSWORD,
  type TestClinic,
  type TestContext,
} from "@test/helpers/test-app";

const TIME_ZONE = "Asia/Damascus";

const PNG = Buffer.from(
  "89504e470d0a1a0a0000000d4948445200000001000000010806000000" +
    "1f15c4890000000d49444154789c6300010000000500010d0a2db40000000049454e44ae426082",
  "hex",
);

describe("Security regressions (e2e)", () => {
  let context: TestContext;

  async function tool(
    clinic: TestClinic,
    role: UserRole,
    name: string,
    args: unknown,
  ): Promise<{ error?: string; result?: Record<string, unknown> }> {
    const actor = { id: clinic.userIds[role], clinicId: clinic.id, role };
    const conversation = await context.app.get(AiConversationsService).start(actor, "check");
    const run = await context.app
      .get(ToolRunnerService)
      .run(actor, conversation.id, { id: "call_1", name, arguments: JSON.stringify(args) });

    return JSON.parse(run.content) as { error?: string; result?: Record<string, unknown> };
  }

  beforeAll(async () => {
    context = await createTestContext();
  });

  afterAll(async () => {
    await context.close();
  });

  beforeEach(() => {
    context.resetThrottle();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe("doctor routes that change an account", () => {
    it.each([
      "doctors.create",
      "doctors.createVisiting",
      "doctors.removeProfile",
      "doctors.remove",
    ])("keeps %s the administrator's alone", async (capability) => {
      const clinic = await context.createClinic();
      const admin = await context.login(clinic.phones[USER_ROLE.ADMIN]);

      const grant = await context.app.inject({
        method: "PATCH",
        url: "/permissions",
        headers: auth(admin),
        payload: { role: USER_ROLE.RECEPTIONIST, capability, allowed: true },
      });

      expect(grant.statusCode).toBe(400);
    });

    it("ignores a stored grant, so a receptionist cannot create or delete a doctor's account", async () => {
      const clinic = await context.createClinic();
      const admin = await context.login(clinic.phones[USER_ROLE.ADMIN]);
      const fixtures = await seedClinicFixtures(context, clinic, admin);
      const permissions = context.app.get(PermissionsService);

      await context.db.insert(roleCapabilities).values(
        ["doctors.create", "doctors.remove"].map((capability) => ({
          clinicId: clinic.id,
          role: USER_ROLE.RECEPTIONIST,
          capability,
          allowed: true,
        })),
      );
      permissions.forgetClinic(clinic.id);

      const reception = await context.login(clinic.phones[USER_ROLE.RECEPTIONIST]);
      const created = await context.app.inject({
        method: "POST",
        url: "/doctors",
        headers: auth(reception),
        payload: {
          specialtyId: clinic.specialtyId,
          newUser: {
            ...staffName("طبيب", "Doctor"),
            phone: uniquePhone(),
            password: "ChosenPass123!",
          },
        },
      });
      const removed = await context.app.inject({
        method: "DELETE",
        url: `/doctors/${fixtures.doctorId}`,
        headers: auth(reception),
      });

      expect(created.statusCode).toBe(403);
      expect(removed.statusCode).toBe(403);
    });
  });

  describe("changing one's own sign-in identifiers", () => {
    it("needs the current password, and refuses a wrong one", async () => {
      const clinic = await context.createClinic();
      const userId = clinic.userIds[USER_ROLE.RECEPTIONIST];
      const token = await context.login(clinic.phones[USER_ROLE.RECEPTIONIST]);
      const patch = (payload: Record<string, unknown>) =>
        context.app.inject({
          method: "PATCH",
          url: `/users/${userId}`,
          headers: auth(token),
          payload,
        });

      const bare = await patch({ email: "elsewhere@test.local" });
      const wrong = await patch({ email: "elsewhere@test.local", currentPassword: "NotMine123!" });
      const phoneOnly = await patch({ phone: uniquePhone() });
      const nameOnly = await patch({ firstName: { ar: "اسم", en: "Name" } });
      const right = await patch({ email: "elsewhere@test.local", currentPassword: TEST_PASSWORD });

      expect(bare.statusCode).toBe(403);
      expect((bare.json() as { message: string }).message).toBe(USER_ERROR.CURRENT_PASSWORD);
      expect(wrong.statusCode).toBe(403);
      expect(phoneOnly.statusCode).toBe(403);
      expect(nameOnly.statusCode).toBe(200);
      expect(right.statusCode).toBe(200);
      expect((right.json() as { email: string }).email).toBe("elsewhere@test.local");
    });

    it("lets an administrator change another user's email without their password", async () => {
      const clinic = await context.createClinic();
      const admin = await context.login(clinic.phones[USER_ROLE.ADMIN]);

      const response = await context.app.inject({
        method: "PATCH",
        url: `/users/${clinic.userIds[USER_ROLE.TECHNICIAN]}`,
        headers: auth(admin),
        payload: { email: "technician.new@test.local" },
      });

      expect(response.statusCode).toBe(200);
    });
  });

  it("removes a user's passkeys when the administrator resets their password", async () => {
    const clinic = await context.createClinic();
    const admin = await context.login(clinic.phones[USER_ROLE.ADMIN]);
    const doctor = await context.login(clinic.phones[USER_ROLE.DOCTOR]);
    const authenticator = new SoftAuthenticator();

    const options = (
      await context.app.inject({
        method: "POST",
        url: "/me/passkeys/options",
        headers: auth(doctor),
      })
    ).json() as { challengeId: string; options: { challenge: string } };
    const registered = await context.app.inject({
      method: "POST",
      url: "/me/passkeys",
      headers: auth(doctor),
      payload: {
        challengeId: options.challengeId,
        name: "Laptop",
        response: authenticator.register(options.options.challenge),
      },
    });

    expect(registered.statusCode).toBe(201);

    const reset = await context.app.inject({
      method: "POST",
      url: `/users/${clinic.userIds[USER_ROLE.DOCTOR]}/reset-password`,
      headers: auth(admin),
      payload: { newPassword: "AdminResetPass123!" },
    });
    const login = (
      await context.app.inject({ method: "POST", url: "/auth/passkey/options" })
    ).json() as { challengeId: string; options: { challenge: string } };
    const signIn = await context.app.inject({
      method: "POST",
      url: "/auth/passkey/verify",
      payload: {
        challengeId: login.challengeId,
        response: authenticator.assert(login.options.challenge),
      },
    });
    const left = await context.db
      .select({ id: passkeys.id })
      .from(passkeys)
      .where(eq(passkeys.userId, clinic.userIds[USER_ROLE.DOCTOR]));

    expect(reset.statusCode).toBe(204);
    expect(left).toHaveLength(0);
    expect(signIn.statusCode).toBe(401);
  });

  it("lets an upload link create its file once and never overwrite it", async () => {
    const clinic = await context.createClinic();
    const doctor = await context.login(clinic.phones[USER_ROLE.DOCTOR]);
    const patientId = await createPatient(context, doctor, {
      ...nameParts("مريض الرفع"),
      phone: uniquePhone(),
    });

    const presigned = (
      await context.app.inject({
        method: "POST",
        url: `/patients/${patientId}/attachments/presign-upload`,
        headers: auth(doctor),
        payload: {
          filename: "scan.png",
          mime: "image/png",
          sizeBytes: PNG.length,
          type: ATTACHMENT_TYPE.XRAY_PERIAPICAL,
        },
      })
    ).json() as { uploadUrl: string; key: string };

    try {
      const otherType = await fetch(presigned.uploadUrl, {
        method: "PUT",
        headers: { "content-type": "text/html", "if-none-match": "*" },
        body: PNG,
      });
      const unconditional = await fetch(presigned.uploadUrl, {
        method: "PUT",
        headers: { "content-type": "image/png" },
        body: PNG,
      });
      const first = await fetch(presigned.uploadUrl, {
        method: "PUT",
        headers: { "content-type": "image/png", "if-none-match": "*" },
        body: PNG,
      });
      const confirmed = await context.app.inject({
        method: "POST",
        url: `/patients/${patientId}/attachments/confirm`,
        headers: auth(doctor),
        payload: {
          key: presigned.key,
          filename: "scan.png",
          type: ATTACHMENT_TYPE.XRAY_PERIAPICAL,
        },
      });
      const again = await fetch(presigned.uploadUrl, {
        method: "PUT",
        headers: { "content-type": "image/png", "if-none-match": "*" },
        body: Buffer.concat([PNG, Buffer.from("<html><script></script>")]),
      });
      const detail = (
        await context.app.inject({
          method: "GET",
          url: `/attachments/${(confirmed.json() as { id: string }).id}`,
          headers: auth(doctor),
        })
      ).json() as { downloadUrl: string };
      const served = Buffer.from(await (await fetch(detail.downloadUrl)).arrayBuffer());

      expect(otherType.ok).toBe(false);
      expect(unconditional.ok).toBe(false);
      expect(first.status).toBe(200);
      expect(confirmed.statusCode).toBe(201);
      expect(again.status).toBe(412);
      expect(served.equals(PNG)).toBe(true);
    } finally {
      await context.app
        .get(StorageService)
        .deleteObject(presigned.key)
        .catch(() => undefined);
    }
  });

  describe("messages a booking link sends", () => {
    let clinic: TestClinic;
    let doctorId: string;
    const sent: SendNotification[] = [];
    let monday: string;

    beforeAll(async () => {
      clinic = await context.createClinic();
      ({ doctorId } = await seedClinicFixtures(
        context,
        clinic,
        await context.login(clinic.phones[USER_ROLE.ADMIN]),
      ));
      await context.db
        .update(clinics)
        .set({
          workingHours: [{ weekday: 1, ranges: [{ start: "09:00", end: "17:00" }] }],
          settings: {
            timezone: TIME_ZONE,
            booking: {
              enabled: true,
              maxDaysAhead: 45,
              minHoursBefore: 2,
              confirmationMode: BOOKING_CONFIRMATION_MODE.OTP,
              holdMinutes: 15,
              maxActivePerPhone: 3,
            },
            notifications: { enabled: true, remind24h: true, remind2h: true, templates: {} },
          },
        })
        .where(eq(clinics.id, clinic.id));

      monday = localDate(new Date(), TIME_ZONE);
      do monday = addDays(monday, 1);
      while (localWeekday(monday, TIME_ZONE) !== 1);
    });

    beforeEach(() => {
      const notifications = context.app.get(NotificationsService);
      const send = notifications.send.bind(notifications);
      jest.spyOn(notifications, "send").mockImplementation((message) => {
        sent.push(message);
        return send(message);
      });
    });

    const at = (minute: number): string =>
      instantFromLocal(monday, minute, TIME_ZONE).toISOString();

    async function confirmedBooking(startsAt: string): Promise<{ token: string; id: string }> {
      const booked = await context.app.inject({
        method: "POST",
        url: `/public/booking/${clinic.slug}`,
        payload: { ...nameParts("زائر الحجز"), phone: uniquePhone(), doctorId, startsAt },
      });
      const { token } = booked.json() as { token: string };
      const id = Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8");
      const code = sent.find(
        (message) =>
          message.appointmentId === id && message.template === NOTIFICATION_TEMPLATE.BOOKING_OTP,
      )?.vars["code"];
      const verified = await context.app.inject({
        method: "POST",
        url: `/public/booking/${clinic.slug}/verify-otp`,
        payload: { token, code },
      });

      expect(verified.statusCode).toBe(200);

      return { token, id };
    }

    const confirmationsOf = async (appointmentId: string): Promise<number> =>
      (
        await context.db
          .select({ id: notificationsLog.id })
          .from(notificationsLog)
          .where(
            and(
              eq(notificationsLog.appointmentId, appointmentId),
              eq(notificationsLog.template, NOTIFICATION_TEMPLATE.BOOKING_CONFIRMED),
            ),
          )
      ).length;

    it("sends nothing when a reschedule keeps the same time", async () => {
      const startsAt = at(9 * 60);
      const { token, id } = await confirmedBooking(startsAt);

      for (let i = 0; i < 6; i += 1) {
        const response = await context.app.inject({
          method: "POST",
          url: `/public/booking/manage/${token}/reschedule`,
          payload: { startsAt },
        });

        expect(response.statusCode).toBe(200);
      }

      await expect(confirmationsOf(id)).resolves.toBe(1);
    });

    it("caps the confirmations one phone receives from link reschedules", async () => {
      const { token, id } = await confirmedBooking(at(10 * 60));
      const statuses: number[] = [];

      for (let i = 1; i <= 6; i += 1) {
        context.resetThrottle();
        const response = await context.app.inject({
          method: "POST",
          url: `/public/booking/manage/${token}/reschedule`,
          payload: { startsAt: at(10 * 60 + i * 30) },
        });
        statuses.push(response.statusCode);
      }

      expect(statuses.slice(0, 5)).toEqual([200, 200, 200, 200, 200]);
      expect(statuses[5]).toBe(429);
      await expect(confirmationsOf(id)).resolves.toBe(6);
    });

    it("lets only one of several link changes sent at once go through", async () => {
      const { token, id } = await confirmedBooking(at(14 * 60));
      const cancels = await Promise.all(
        [0, 1, 2, 3, 4].map(() =>
          context.app.inject({
            method: "POST",
            url: `/public/booking/manage/${token}/cancel`,
            payload: {},
          }),
        ),
      );
      const cancellations = await context.db
        .select({ id: notificationsLog.id })
        .from(notificationsLog)
        .where(
          and(
            eq(notificationsLog.appointmentId, id),
            eq(notificationsLog.template, NOTIFICATION_TEMPLATE.BOOKING_CANCELLED),
          ),
        );

      expect(cancels.filter((response) => response.statusCode === 200)).toHaveLength(1);
      expect(cancellations).toHaveLength(1);
    });

    it("refuses a link change once the booking is inside the notice period", async () => {
      const { token, id } = await confirmedBooking(at(15 * 60));

      await context.db
        .update(appointments)
        .set({ startsAt: new Date(Date.now() + 30 * 60_000) })
        .where(eq(appointments.id, id));

      const moved = await context.app.inject({
        method: "POST",
        url: `/public/booking/manage/${token}/reschedule`,
        payload: { startsAt: at(15 * 60 + 30) },
      });
      const cancelled = await context.app.inject({
        method: "POST",
        url: `/public/booking/manage/${token}/cancel`,
        payload: {},
      });

      expect(moved.statusCode).toBe(403);
      expect((moved.json() as { message: string }).message).toBe(BOOKING_ERROR.TOO_LATE);
      expect(cancelled.statusCode).toBe(403);
    });

    it("cancels by link a booking the staff made beyond the booking window", async () => {
      const { token, id } = await confirmedBooking(at(16 * 60));

      await context.db
        .update(appointments)
        .set({ startsAt: new Date(Date.now() + 90 * 86_400_000) })
        .where(eq(appointments.id, id));

      const cancelled = await context.app.inject({
        method: "POST",
        url: `/public/booking/manage/${token}/cancel`,
        payload: {},
      });

      expect(cancelled.statusCode).toBe(200);
    });

    it("counts both spellings of one phone against the same code cap", async () => {
      const national = String(Math.floor(Math.random() * 10_000_000)).padStart(7, "0");

      await context.db.insert(notificationsLog).values(
        [0, 1, 2, 3, 4].map(() => ({
          clinicId: clinic.id,
          to: `+97059${national}`,
          channel: "sms" as const,
          template: NOTIFICATION_TEMPLATE.BOOKING_OTP,
        })),
      );

      const booked = await context.app.inject({
        method: "POST",
        url: `/public/booking/${clinic.slug}`,
        payload: {
          ...nameParts("زائر الحد"),
          phone: `+97259${national}`,
          doctorId,
          startsAt: at(16 * 60 + 30),
        },
      });

      expect(booked.statusCode).toBe(429);
      expect((booked.json() as { message: string }).message).toBe(BOOKING_ERROR.TOO_MANY_MESSAGES);
    });
  });

  describe("an account's own password and sessions", () => {
    it("refuses an administrator setting their own password", async () => {
      const clinic = await context.createClinic();
      const admin = await context.login(clinic.phones[USER_ROLE.ADMIN]);

      const response = await context.app.inject({
        method: "POST",
        url: `/users/${clinic.userIds[USER_ROLE.ADMIN]}/reset-password`,
        headers: auth(admin),
        payload: { newPassword: "SelfChosen123!" },
      });

      expect(response.statusCode).toBe(403);
      expect((response.json() as { message: string }).message).toBe(USER_ERROR.OWN_PASSWORD_RESET);
    });

    it("locks the current-password check after five wrong tries", async () => {
      const clinic = await context.createClinic();
      const userId = clinic.userIds[USER_ROLE.RECEPTIONIST];
      const token = await context.login(clinic.phones[USER_ROLE.RECEPTIONIST]);
      const attempt = (currentPassword: string) =>
        context.app.inject({
          method: "PATCH",
          url: `/users/${userId}`,
          headers: auth(token),
          payload: { email: "guess@test.local", currentPassword },
        });

      for (let i = 0; i < 5; i += 1) {
        expect((await attempt("WrongGuess123!")).statusCode).toBe(403);
      }

      const right = await attempt(TEST_PASSWORD);

      expect(right.statusCode).toBe(429);
      expect((right.json() as { message: string }).message).toBe(AUTH_ERROR.LOCKED);
    });

    it("ends a user's open access token when their password is reset", async () => {
      const clinic = await context.createClinic();
      const admin = await context.login(clinic.phones[USER_ROLE.ADMIN]);
      const doctor = await context.login(clinic.phones[USER_ROLE.DOCTOR]);

      const before = await context.app.inject({ method: "GET", url: "/me", headers: auth(doctor) });
      await new Promise((resolve) => setTimeout(resolve, 1100));
      const reset = await context.app.inject({
        method: "POST",
        url: `/users/${clinic.userIds[USER_ROLE.DOCTOR]}/reset-password`,
        headers: auth(admin),
        payload: { newPassword: "AdminResetPass123!" },
      });
      const after = await context.app.inject({ method: "GET", url: "/me", headers: auth(doctor) });
      const signIn = await context.app.inject({
        method: "POST",
        url: "/auth/login",
        payload: { identifier: clinic.phones[USER_ROLE.DOCTOR], password: "AdminResetPass123!" },
      });
      const renewed = await context.app.inject({
        method: "GET",
        url: "/me",
        headers: auth((signIn.json() as { accessToken: string }).accessToken),
      });

      expect(before.statusCode).toBe(200);
      expect(reset.statusCode).toBe(204);
      expect(after.statusCode).toBe(401);
      expect(renewed.statusCode).toBe(200);
    });

    it("answers a used or unknown password link with its own code", async () => {
      await expect(
        context.app.get(AccountInvitationsService).setPassword("not-a-real-token", "Whatever123!"),
      ).rejects.toMatchObject({ response: { message: AUTH_ERROR.LINK_EXPIRED } });
    });
  });

  it("keeps another user's photo the administrator's to change, whatever is granted", async () => {
    const clinic = await context.createClinic();
    const admin = await context.login(clinic.phones[USER_ROLE.ADMIN]);

    for (const capability of ["users.presignPhoto", "users.confirmPhoto", "users.removePhoto"]) {
      await context.app.inject({
        method: "PATCH",
        url: "/permissions",
        headers: auth(admin),
        payload: { role: USER_ROLE.RECEPTIONIST, capability, allowed: true },
      });
    }

    const reception = await context.login(clinic.phones[USER_ROLE.RECEPTIONIST]);
    const others = await context.app.inject({
      method: "DELETE",
      url: `/users/${clinic.userIds[USER_ROLE.ADMIN]}/photo`,
      headers: auth(reception),
    });
    const own = await context.app.inject({
      method: "DELETE",
      url: `/users/${clinic.userIds[USER_ROLE.RECEPTIONIST]}/photo`,
      headers: auth(reception),
    });

    expect(others.statusCode).toBe(403);
    expect(own.statusCode).toBe(200);
  });

  it("audits an account the doctor routes create, re-role or delete", async () => {
    const clinic = await context.createClinic();
    const admin = await context.login(clinic.phones[USER_ROLE.ADMIN]);

    const created = await context.app.inject({
      method: "POST",
      url: "/doctors",
      headers: auth(admin),
      payload: {
        specialtyId: clinic.specialtyId,
        newUser: {
          ...staffName("طبيب", "Doctor"),
          phone: uniquePhone(),
          password: "ChosenPass123!",
          joinedOn: "2025-01-01",
        },
      },
    });
    const { id, userId } = created.json() as { id: string; userId: string };
    const removed = await context.app.inject({
      method: "DELETE",
      url: `/doctors/${id}/profile`,
      headers: auth(admin),
    });
    const rows = await context.db
      .select({ action: auditLog.action, newValue: auditLog.newValue })
      .from(auditLog)
      .where(and(eq(auditLog.entity, "users"), eq(auditLog.entityId, userId)));

    expect(created.statusCode).toBe(201);
    expect(removed.statusCode).toBe(204);
    expect(rows.map((row) => row.action)).toEqual(["create", "update"]);
    expect(rows.map((row) => (row.newValue as { role: string }).role)).toEqual([
      USER_ROLE.DOCTOR,
      USER_ROLE.RECEPTIONIST,
    ]);
  });

  it("never gives a receptionist an attachment link, whatever is granted or stored", async () => {
    const clinic = await context.createClinic();
    const admin = await context.login(clinic.phones[USER_ROLE.ADMIN]);
    const permissions = context.app.get(PermissionsService);

    const grant = await context.app.inject({
      method: "PATCH",
      url: "/permissions",
      headers: auth(admin),
      payload: { role: USER_ROLE.RECEPTIONIST, capability: "attachments.findOne", allowed: true },
    });

    await context.db.insert(roleCapabilities).values({
      clinicId: clinic.id,
      role: USER_ROLE.RECEPTIONIST,
      capability: "attachments.findOne",
      allowed: true,
    });
    permissions.forgetClinic(clinic.id);

    await expect(
      permissions.allows(clinic.id, USER_ROLE.RECEPTIONIST, "attachments.findOne"),
    ).resolves.toBe(false);
    expect(grant.statusCode).toBe(400);
  });

  it("hides an archived patient's clinical records from every role", async () => {
    const clinic = await context.createClinic();
    const admin = await context.login(clinic.phones[USER_ROLE.ADMIN]);
    const doctor = await context.login(clinic.phones[USER_ROLE.DOCTOR]);
    const technician = await context.login(clinic.phones[USER_ROLE.TECHNICIAN]);
    const fixtures = await seedClinicFixtures(context, clinic, admin);
    const patientId = await createPatient(context, doctor, {
      ...nameParts("مريض مؤرشف"),
      phone: uniquePhone(),
    });
    const storage = context.app.get(StorageService);
    jest.spyOn(storage, "statObject").mockResolvedValue({ sizeBytes: 1024, mime: "image/png" });
    jest.spyOn(storage, "hasSignatureOf").mockResolvedValue(true);

    const visit = (
      await context.app.inject({
        method: "POST",
        url: "/visits",
        headers: auth(doctor),
        payload: { patientId, doctorId: fixtures.doctorId, visitDate: new Date().toISOString() },
      })
    ).json() as { id: string };
    const { key } = (
      await context.app.inject({
        method: "POST",
        url: `/patients/${patientId}/attachments/presign-upload`,
        headers: auth(doctor),
        payload: {
          filename: "a.png",
          mime: "image/png",
          sizeBytes: 1024,
          type: ATTACHMENT_TYPE.XRAY_PERIAPICAL,
        },
      })
    ).json() as { key: string };
    const attachment = (
      await context.app.inject({
        method: "POST",
        url: `/patients/${patientId}/attachments/confirm`,
        headers: auth(doctor),
        payload: { key, filename: "a.png", type: ATTACHMENT_TYPE.XRAY_PERIAPICAL },
      })
    ).json() as { id: string };

    const before = await context.app.inject({
      method: "GET",
      url: `/visits/${visit.id}`,
      headers: auth(doctor),
    });

    expect(before.statusCode).toBe(200);

    await context.app.inject({
      method: "DELETE",
      url: `/patients/${patientId}`,
      headers: auth(admin),
    });

    const get = (url: string, token: string) =>
      context.app.inject({ method: "GET", url, headers: auth(token) });

    expect((await get(`/visits/${visit.id}`, doctor)).statusCode).toBe(404);
    expect((await get(`/visits/${visit.id}`, admin)).statusCode).toBe(404);
    expect((await get(`/attachments/${attachment.id}`, technician)).statusCode).toBe(404);
    expect(JSON.stringify((await get("/visits?limit=100", doctor)).json())).not.toContain(visit.id);

    const patch = await context.app.inject({
      method: "PATCH",
      url: `/visits/${visit.id}`,
      headers: auth(doctor),
      payload: { diagnosis: "x" },
    });

    expect(patch.statusCode).toBe(404);
  });

  it("refuses an assistant read whose module is off", async () => {
    const clinic = await context.createClinic();
    const admin = await context.login(clinic.phones[USER_ROLE.ADMIN]);
    const { doctorId } = await seedClinicFixtures(context, clinic, admin);
    const startsAt = new Date(Date.now() + 7 * 86_400_000);

    await context.app.inject({
      method: "POST",
      url: `/doctors/${doctorId}/time-off`,
      headers: auth(admin),
      payload: {
        startsAt: startsAt.toISOString(),
        endsAt: new Date(startsAt.getTime() + 3_600_000).toISOString(),
        reason: "سفر",
      },
    });

    const on = await tool(clinic, USER_ROLE.RECEPTIONIST, "doctor_time_off_list", { doctorId });

    await context.db
      .update(clinics)
      .set({
        modules: CLINIC_MODULES.filter(
          (module) => module !== CLINIC_MODULE.APPOINTMENTS && module !== CLINIC_MODULE.BOOKING,
        ),
      })
      .where(eq(clinics.id, clinic.id));
    context.app.get(PermissionsService).forgetClinic(clinic.id);

    const off = await tool(clinic, USER_ROLE.RECEPTIONIST, "doctor_time_off_list", { doctorId });

    expect(JSON.stringify(on)).toContain("سفر");
    expect(off.error).toBe(AI_TOOL_ERROR.NOT_PERMITTED);
  });

  it("shows every prescription item on the approval card", async () => {
    const clinic = await context.createClinic();
    const admin = await context.login(clinic.phones[USER_ROLE.ADMIN]);
    const doctor = await context.login(clinic.phones[USER_ROLE.DOCTOR]);
    const { doctorId } = await seedClinicFixtures(context, clinic, admin);
    const patientId = await createPatient(context, doctor, {
      ...nameParts("مريض الوصفة"),
      phone: uniquePhone(),
    });
    const item = (drug: string) => ({
      drug,
      dose: "500 mg",
      frequency: "three times a day after meals",
      duration: "seven days",
      note: "with a full glass of water",
    });
    const items = ["Amoxicillin", "Ibuprofen", "Omeprazole", "Paracetamol"].map(item);

    const proposed = await tool(clinic, USER_ROLE.DOCTOR, "prescriptions_create", {
      patientId,
      doctorId,
      items,
    });
    const proposalId = String(proposed.result?.["proposal_id"]);
    const [row] = await context.db
      .select({ summary: aiProposals.resolvedSummary })
      .from(aiProposals)
      .where(eq(aiProposals.id, proposalId));
    const shown = row?.summary?.route?.fields.find((field) => field.name === "items")?.value ?? "";

    for (const { drug } of items) {
      expect(shown).toContain(drug);
    }
    expect(shown.split("\n")).toHaveLength(items.length);

    const confirmed = await context.app.inject({
      method: "POST",
      url: `/ai/proposals/${proposalId}/confirm`,
      headers: auth(doctor),
      payload: {},
    });
    const [written] = await context.db
      .select({ items: prescriptions.items })
      .from(prescriptions)
      .where(eq(prescriptions.patientId, patientId));

    expect(confirmed.statusCode).toBe(200);
    expect(written?.items).toHaveLength(items.length);
  });

  it("does not let model SQL test another clinic's rows through the read views", async () => {
    const own = await context.createClinic();
    const other = await context.createClinic();

    await createPatient(context, await context.login(other.phones[USER_ROLE.RECEPTIONIST]), {
      ...nameParts("Zed Other Clinic"),
      phone: uniquePhone(),
    });

    for (const sql of [
      "SELECT count(*) AS n FROM ai_read.patients WHERE full_name::int = 1",
      "SELECT count(*) AS n FROM ai_read.patients WHERE (CASE WHEN full_name LIKE 'Zed%' THEN full_name::int ELSE 1 END) = 1",
      "SELECT count(*) AS n FROM ai_read.patients WHERE (CASE WHEN full_name LIKE 'Zed%' THEN 1/(length(full_name) - length(full_name)) ELSE 1 END) = 1",
    ]) {
      const response = await tool(own, USER_ROLE.ADMIN, AI_TOOL.QUERY_DATA, {
        sql,
        purpose: "check",
      });

      expect(response.error).toBeUndefined();
      expect(response.result?.["rows"]).toEqual([{ n: "0" }]);
    }
  });
});
