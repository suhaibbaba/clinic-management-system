import { randomUUID } from "node:crypto";
import {
  APPOINTMENT_CANCELLATION,
  APPOINTMENT_STATUS,
  AUDIT_ACTION,
  BOOKING_CONFIRMATION_MODE,
  NOTIFICATION_TEMPLATE,
  USER_ROLE,
  addDays,
  instantFromLocal,
  localDate,
  localWeekday,
} from "@clinic/shared";
import { NotificationsService } from "@api/modules/notifications/services/notifications.service";
import { RemindersScheduler } from "@api/modules/notifications/services/reminders.scheduler";
import type { SendNotification } from "@api/modules/notifications/lib/notifications";
import { and, eq, sql } from "drizzle-orm";
import { hashCode } from "@api/common/lib/codes";
import {
  appointments,
  auditLog,
  bookingOtps,
  clinics,
  notificationsLog,
  patients,
  translationOverrides,
} from "@api/database/schema";
import {
  createPatient,
  seedClinicFixtures,
  uniquePhone,
  type PatientFixtures,
  nameParts,
  patientFullName,
} from "@test/helpers/patient-fixtures";
import { auth, createTestContext, type TestClinic, type TestContext } from "@test/helpers/test-app";

const TIME_ZONE = "Asia/Damascus";

const FIRST_SLOT_MINUTE = 9 * 60;
const SLOTS_PER_DAY = 16;

function nextMonday(): string {
  let date = localDate(new Date(), TIME_ZONE);

  do {
    date = addDays(date, 1);
  } while (localWeekday(date, TIME_ZONE) !== 1);

  return date;
}

const localDateOf = (startsAt: string): string => localDate(new Date(startsAt), TIME_ZONE);

const appointmentIdOf = (token: string): string =>
  Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8");

describe("Public booking (e2e)", () => {
  let context: TestContext;
  let clinic: TestClinic;
  let fixtures: PatientFixtures;
  let adminToken: string;
  let receptionToken: string;
  let doctorToken: string;
  let mondays: string[];

  let cursor = 0;
  const freeSlot = (): string => {
    const index = cursor;
    cursor += 1;

    const day = mondays[Math.floor(index / SLOTS_PER_DAY)];

    if (!day) {
      throw new Error("The suite has run out of free slots — add another Monday");
    }

    return instantFromLocal(
      day,
      FIRST_SLOT_MINUTE + (index % SLOTS_PER_DAY) * 30,
      TIME_ZONE,
    ).toISOString();
  };

  const bookingSettings = {
    enabled: true,
    maxDaysAhead: 45,
    minHoursBefore: 2,
    confirmationMode: BOOKING_CONFIRMATION_MODE.OTP,
    holdMinutes: 15,
    maxActivePerPhone: 3,
  };

  const settings = (overrides: Record<string, unknown> = {}) => ({
    timezone: TIME_ZONE,
    booking: { ...bookingSettings, ...overrides },
    notifications: {
      enabled: true,
      remind24h: true,
      remind2h: true,
      templates: {},
    },
  });

  beforeAll(async () => {
    context = await createTestContext();

    const notifications = context.app.get(NotificationsService);
    const send = notifications.send.bind(notifications);
    jest.spyOn(notifications, "send").mockImplementation((message) => {
      sent.push(message);
      return send(message);
    });
    clinic = await context.createClinic();

    adminToken = await context.login(clinic.phones[USER_ROLE.ADMIN]);
    receptionToken = await context.login(clinic.phones[USER_ROLE.RECEPTIONIST]);
    doctorToken = await context.login(clinic.phones[USER_ROLE.DOCTOR]);

    fixtures = await seedClinicFixtures(context, clinic, adminToken);

    await context.db
      .update(clinics)
      .set({
        workingHours: [{ weekday: 1, ranges: [{ start: "09:00", end: "17:00" }] }],
        settings: settings(),
      })
      .where(eq(clinics.id, clinic.id));

    const first = nextMonday();
    mondays = [0, 7, 14, 21, 28, 35].map((days) => addDays(first, days));
  });

  afterAll(async () => {
    await context.close();
  });

  beforeEach(() => {
    context.resetThrottle();
  });

  function book(payload: Record<string, unknown> = {}) {
    return context.app.inject({
      method: "POST",
      url: `/public/booking/${clinic.slug}`,
      payload: {
        ...nameParts("زائر الحجز"),
        phone: uniquePhone(),
        doctorId: fixtures.doctorId,
        startsAt: freeSlot(),
        ...payload,
      },
    });
  }

  const sent: SendNotification[] = [];

  function issuedCode(appointmentId: string): string {
    const code = sent
      .filter(
        (message) =>
          message.appointmentId === appointmentId &&
          message.template === NOTIFICATION_TEMPLATE.BOOKING_OTP,
      )
      .at(-1)?.vars["code"];

    if (typeof code !== "string" || !code) {
      throw new Error(`No OTP was sent for appointment ${appointmentId}`);
    }

    return code;
  }

  const verify = (token: string, code: string) =>
    context.app.inject({
      method: "POST",
      url: `/public/booking/${clinic.slug}/verify-otp`,
      payload: { token, code },
    });

  async function held(payload: Record<string, unknown> = {}): Promise<string> {
    const response = await book(payload);

    expect(response.statusCode).toBe(201);

    return (response.json() as { token: string }).token;
  }

  async function confirmed(payload: Record<string, unknown> = {}): Promise<string> {
    const token = await held(payload);
    const response = await verify(token, issuedCode(appointmentIdOf(token)));

    expect(response.statusCode).toBe(200);

    return token;
  }

  describe("reads", () => {
    it("describes the clinic without needing a token", async () => {
      const response = await context.app.inject({
        method: "GET",
        url: `/public/booking/${clinic.slug}`,
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        slug: clinic.slug,
        bookingEnabled: true,
        confirmationMode: BOOKING_CONFIRMATION_MODE.OTP,
      });
    });

    it("does not exist for an unknown clinic", async () => {
      const response = await context.app.inject({
        method: "GET",
        url: "/public/booking/no-such-clinic",
      });

      expect(response.statusCode).toBe(404);
    });

    it("lists doctors by name, specialty and photo only", async () => {
      const response = await context.app.inject({
        method: "GET",
        url: `/public/booking/${clinic.slug}/doctors`,
      });

      expect(response.statusCode).toBe(200);
      const [doctor] = response.json() as Record<string, unknown>[];

      expect(Object.keys(doctor ?? {}).sort()).toEqual(["id", "name", "photoUrl", "specialty"]);
      expect(doctor).not.toHaveProperty("weeklySchedule");
      expect(doctor).not.toHaveProperty("userId");
    });

    it("offers free slots only, and drops one once it is taken", async () => {
      const startsAt = freeSlot();
      const url = `/public/booking/${clinic.slug}/slots?doctorId=${fixtures.doctorId}&date=${localDateOf(startsAt)}`;

      const before = await context.app.inject({ method: "GET", url });

      expect(before.statusCode).toBe(200);
      const offered = (before.json() as { slots: Record<string, unknown>[] }).slots;

      expect(offered.map((slot) => slot["startsAt"])).toContain(startsAt);
      expect(offered.every((slot) => !("available" in slot))).toBe(true);

      await book({ startsAt });

      const after = await context.app.inject({ method: "GET", url });

      expect(
        (after.json() as { slots: { startsAt: string }[] }).slots.map((slot) => slot.startsAt),
      ).not.toContain(startsAt);
    });
  });

  describe("booking", () => {
    it("holds the slot and answers with nothing about the patient", async () => {
      const response = await book();

      expect(response.statusCode).toBe(201);
      const receipt = response.json() as Record<string, unknown>;

      expect(Object.keys(receipt).sort()).toEqual([
        "holdExpiresAt",
        "otpExpiresInSeconds",
        "status",
        "token",
      ]);
      expect(receipt["status"]).toBe("pending_otp");
      expect(receipt["otpExpiresInSeconds"]).toBe(300);

      const [appointment] = await context.db
        .select({ status: appointments.status })
        .from(appointments)
        .where(eq(appointments.id, appointmentIdOf(receipt["token"] as string)));

      expect(appointment?.status).toBe(APPOINTMENT_STATUS.REQUESTED);
    });

    it("stores the code as a digest, never as the code", async () => {
      const token = await held();
      const appointmentId = appointmentIdOf(token);
      const code = issuedCode(appointmentId);

      const [otp] = await context.db
        .select()
        .from(bookingOtps)
        .where(eq(bookingOtps.appointmentId, appointmentId));

      expect(code).toMatch(/^\d{6}$/);
      expect(otp?.codeHash).not.toBe(code);
      expect(otp?.codeHash).not.toContain(code);
      expect(otp?.codeHash).toBe(hashCode(code));
    });

    it("confirms the appointment when the code is right", async () => {
      const token = await held();
      const appointmentId = appointmentIdOf(token);

      const response = await verify(token, issuedCode(appointmentId));

      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        status: APPOINTMENT_STATUS.CONFIRMED,
        canModify: true,
      });

      const [otp] = await context.db
        .select({ consumedAt: bookingOtps.consumedAt })
        .from(bookingOtps)
        .where(eq(bookingOtps.appointmentId, appointmentId));

      expect(otp?.consumedAt).not.toBeNull();

      const [sent] = await context.db
        .select({ id: notificationsLog.id })
        .from(notificationsLog)
        .where(
          and(
            eq(notificationsLog.appointmentId, appointmentId),
            eq(notificationsLog.template, NOTIFICATION_TEMPLATE.BOOKING_CONFIRMED),
          ),
        );

      expect(sent).toBeDefined();
    });

    it("links the confirmation to the clinic's own website domain", async () => {
      const domain = `site-${randomUUID().slice(0, 8)}.example.ps`;
      await context.db.update(clinics).set({ siteDomain: domain }).where(eq(clinics.id, clinic.id));

      try {
        const token = await held();
        const appointmentId = appointmentIdOf(token);

        await verify(token, issuedCode(appointmentId));

        const confirmation = sent.findLast(
          (message) =>
            message.appointmentId === appointmentId &&
            message.template === NOTIFICATION_TEMPLATE.BOOKING_CONFIRMED,
        );

        expect(confirmation?.vars?.["link"]).toMatch(
          new RegExp(`^https://${domain.replace(/\./g, "\\.")}/booking/manage/`),
        );
      } finally {
        await context.db.update(clinics).set({ siteDomain: null }).where(eq(clinics.id, clinic.id));
      }
    });

    it("spends the code, so a replay does not confirm twice", async () => {
      const token = await held();
      const code = issuedCode(appointmentIdOf(token));

      expect((await verify(token, code)).statusCode).toBe(200);
      expect((await verify(token, code)).statusCode).toBe(401);
    });

    it("burns the code after three wrong guesses", async () => {
      const token = await held();
      const appointmentId = appointmentIdOf(token);
      const code = issuedCode(appointmentId);
      const wrong = code === "000000" ? "111111" : "000000";

      for (let attempt = 0; attempt < 3; attempt += 1) {
        expect((await verify(token, wrong)).statusCode).toBe(401);
      }

      expect((await verify(token, code)).statusCode).toBe(401);

      const [appointment] = await context.db
        .select({ status: appointments.status })
        .from(appointments)
        .where(eq(appointments.id, appointmentId));

      expect(appointment?.status).toBe(APPOINTMENT_STATUS.REQUESTED);
    });

    it("lets the patient skip the code and leaves the booking for the staff", async () => {
      const token = await held();
      const appointmentId = appointmentIdOf(token);

      const skipped = await context.app.inject({
        method: "POST",
        url: `/public/booking/${clinic.slug}/skip-otp`,
        payload: { token },
      });

      expect(skipped.statusCode).toBe(200);
      expect(skipped.json()).toMatchObject({ status: "pending_confirmation" });

      await context.db
        .update(appointments)
        .set({ createdAt: new Date(Date.now() - 24 * 60 * 60_000) })
        .where(eq(appointments.id, appointmentId));
      await context.app.get(RemindersScheduler).releaseExpiredHolds();

      const [row] = await context.db
        .select({ status: appointments.status })
        .from(appointments)
        .where(eq(appointments.id, appointmentId));
      expect(row?.status).toBe(APPOINTMENT_STATUS.REQUESTED);

      const pending = await context.app.inject({
        method: "GET",
        url: "/appointments/pending-confirmation",
        headers: auth(receptionToken),
      });
      const { items } = pending.json() as { items: { id: string }[] };
      expect(items.map((item) => item.id)).toContain(appointmentId);
    });

    it("will not skip the code of a booking that is already confirmed", async () => {
      const token = await confirmed();

      expect(
        (
          await context.app.inject({
            method: "POST",
            url: `/public/booking/${clinic.slug}/skip-otp`,
            payload: { token },
          })
        ).statusCode,
      ).toBe(404);
    });

    it("rejects a code that has expired, in the same words as a wrong one", async () => {
      const token = await held();
      const appointmentId = appointmentIdOf(token);
      const code = issuedCode(appointmentId);

      await context.db
        .update(bookingOtps)
        .set({ expiresAt: new Date(Date.now() - 1_000) })
        .where(eq(bookingOtps.appointmentId, appointmentId));

      const response = await verify(token, code);

      expect(response.statusCode).toBe(401);
      expect((response.json() as { message: string }).message).toBe("That code is not valid");
    });

    it("refuses a slot that was taken a moment ago", async () => {
      const startsAt = freeSlot();

      expect((await book({ startsAt })).statusCode).toBe(201);

      const second = await book({ startsAt });

      expect(second.statusCode).toBe(400);
      expect((second.json() as { message: string }).message).toBe(
        "That time is no longer available",
      );
    });

    it("refuses a time the clinic does not open at all", async () => {
      const midnight = instantFromLocal(mondays[0] ?? "", 3 * 60, TIME_ZONE).toISOString();

      const response = await book({ startsAt: midnight });

      expect(response.statusCode).toBe(400);
      expect((response.json() as { message: string }).message).toBe("That time is not offered");
    });

    it("holds the booking window at both ends", async () => {
      const tooSoon = await book({ startsAt: new Date(Date.now() + 30 * 60_000).toISOString() });
      const tooFar = await book({
        startsAt: new Date(Date.now() + 120 * 86_400_000).toISOString(),
      });

      expect(tooSoon.statusCode).toBe(400);
      expect(tooFar.statusCode).toBe(400);
    });

    it("is not there at all when the clinic has booking switched off", async () => {
      await context.db
        .update(clinics)
        .set({ settings: settings({ enabled: false }) })
        .where(eq(clinics.id, clinic.id));

      const read = await context.app.inject({
        method: "GET",
        url: `/public/booking/${clinic.slug}/doctors`,
      });
      const write = await book();

      expect(read.statusCode).toBe(404);
      expect(write.statusCode).toBe(404);

      await context.db
        .update(clinics)
        .set({ settings: settings() })
        .where(eq(clinics.id, clinic.id));
    });
  });

  describe("phone enumeration", () => {
    it("answers a known number exactly as it answers a stranger", async () => {
      const known = uniquePhone();

      await createPatient(context, receptionToken, {
        ...nameParts("مريض مسجل"),
        phone: known,
      });

      const first = await book({ phone: known, ...nameParts("مريض مسجل") });
      const second = await book({ phone: uniquePhone(), ...nameParts("زائر جديد") });

      const one = first.json() as Record<string, unknown>;
      const two = second.json() as Record<string, unknown>;

      expect(first.statusCode).toBe(second.statusCode);
      expect(Object.keys(one).sort()).toEqual(Object.keys(two).sort());
      expect(one["status"]).toBe(two["status"]);
      expect(one["otpExpiresInSeconds"]).toBe(two["otpExpiresInSeconds"]);
    });

    it("links a known number booked under the same name instead of creating a second record", async () => {
      const known = uniquePhone();
      const digits = known.replaceAll(/[^\d]/g, "");

      const patientId = await createPatient(context, receptionToken, {
        ...nameParts("مريض قديم"),
        phone: known,
      });

      const token = await held({ phone: known, ...nameParts("مريض قديم") });

      const [appointment] = await context.db
        .select({ patientId: appointments.patientId })
        .from(appointments)
        .where(eq(appointments.id, appointmentIdOf(token)));

      expect(appointment?.patientId).toBe(patientId);

      const rows = await context.db
        .select({ id: patients.id, fullName: patients.fullName })
        .from(patients)
        .where(
          and(
            eq(patients.clinicId, clinic.id),
            sql`regexp_replace(${patients.phone}, '[^0-9]', '', 'g') = ${digits}`,
          ),
        );

      expect(rows).toHaveLength(1);
      expect(rows[0]?.fullName).toBe(patientFullName("مريض قديم"));
    });

    it("links a number booked under +972 to the patient saved under +970", async () => {
      const national = `59${String(Math.floor(Math.random() * 10_000_000)).padStart(7, "0")}`;
      const patientId = await createPatient(context, receptionToken, {
        ...nameParts("مريض قديم"),
        phone: `+970${national}`,
      });

      const token = await held({ phone: `+972${national}`, ...nameParts("مريض قديم") });

      const [appointment] = await context.db
        .select({ patientId: appointments.patientId })
        .from(appointments)
        .where(eq(appointments.id, appointmentIdOf(token)));

      expect(appointment?.patientId).toBe(patientId);
    });

    it("creates a patient flagged as sharing the phone when the name is someone else's", async () => {
      const known = uniquePhone();
      const patientId = await createPatient(context, receptionToken, {
        ...nameParts("صاحب الرقم"),
        phone: known,
      });

      const token = await held({ phone: known, ...nameParts("ابنة صاحب الرقم") });

      const [row] = await context.db
        .select({ id: patients.id, sharedPhone: patients.sharedPhone })
        .from(appointments)
        .innerJoin(patients, eq(patients.id, appointments.patientId))
        .where(eq(appointments.id, appointmentIdOf(token)));

      expect(row?.id).not.toBe(patientId);
      expect(row?.sharedPhone).toBe(true);
    });

    it("flags a record it created itself, and attributes it to nobody", async () => {
      const token = await held({ ...nameParts("زائر مجهول") });

      const [row] = await context.db
        .select({ notes: patients.notes, createdBy: patients.createdBy })
        .from(appointments)
        .innerJoin(patients, eq(patients.id, appointments.patientId))
        .where(eq(appointments.id, appointmentIdOf(token)));

      expect(row?.createdBy).toBeNull();
      expect(row?.notes).toContain("الحجز الإلكتروني");
    });

    it("caps live bookings per number, in the same words as a closed page", async () => {
      const phone = uniquePhone();

      for (let index = 0; index < 3; index += 1) {
        expect((await book({ phone })).statusCode).toBe(201);
      }

      const fourth = await book({ phone });

      expect(fourth.statusCode).toBe(403);
      expect((fourth.json() as { message: string }).message).toBe(
        "Booking is not available right now",
      );
    });
  });

  describe("manage link", () => {
    it("shows the booking, and nothing clinical or financial, to whoever holds it", async () => {
      const token = await confirmed();

      const response = await context.app.inject({
        method: "GET",
        url: `/public/booking/manage/${token}`,
      });

      expect(response.statusCode).toBe(200);

      expect(Object.keys(response.json() as object).sort()).toEqual([
        "canModify",
        "clinicName",
        "clinicPhone",
        "doctorName",
        "durationMinutes",
        "startsAt",
        "status",
      ]);
    });

    it("cannot be guessed, tampered with, or borrowed from another booking", async () => {
      const mine = await held();
      const theirs = await held();
      const [, payload = "", signature = ""] = mine.split(".");

      const rejected = [
        `v1.${Buffer.from(appointmentIdOf(theirs)).toString("base64url")}.${signature}`,
        `v1.${payload}.${signature.slice(0, -1)}${signature.at(-1) === "a" ? "b" : "a"}`,
        `v1.${payload}.${theirs.split(".")[2]}`,
        "v1.aaaaaaaaaaaa.bbbbbbbbbbbb",
      ];

      for (const token of rejected) {
        const response = await context.app.inject({
          method: "GET",
          url: `/public/booking/manage/${token}`,
        });

        expect(response.statusCode).toBe(401);
        expect((response.json() as { message: string }).message).toBe("Invalid booking link");
      }
    });

    it("reschedules into a free slot and refuses one that is taken", async () => {
      const token = await confirmed();
      const taken = freeSlot();

      await book({ startsAt: taken });

      const clash = await context.app.inject({
        method: "POST",
        url: `/public/booking/manage/${token}/reschedule`,
        payload: { startsAt: taken },
      });

      expect(clash.statusCode).toBe(400);

      const moved = freeSlot();
      const response = await context.app.inject({
        method: "POST",
        url: `/public/booking/manage/${token}/reschedule`,
        payload: { startsAt: moved },
      });

      expect(response.statusCode).toBe(200);
      expect((response.json() as { startsAt: string }).startsAt).toBe(moved);
    });

    it("spends the link on cancellation", async () => {
      const token = await confirmed();

      const cancelled = await context.app.inject({
        method: "POST",
        url: `/public/booking/manage/${token}/cancel`,
        payload: { reason: "ظرف طارئ" },
      });

      expect(cancelled.statusCode).toBe(200);
      expect(cancelled.json()).toMatchObject({
        status: APPOINTMENT_STATUS.CANCELLED,
        canModify: false,
      });

      const again = await context.app.inject({
        method: "POST",
        url: `/public/booking/manage/${token}/cancel`,
        payload: {},
      });
      const reschedule = await context.app.inject({
        method: "POST",
        url: `/public/booking/manage/${token}/reschedule`,
        payload: { startsAt: freeSlot() },
      });

      expect(again.statusCode).toBe(400);
      expect(reschedule.statusCode).toBe(400);

      const view = await context.app.inject({
        method: "GET",
        url: `/public/booking/manage/${token}`,
      });

      expect(view.statusCode).toBe(200);
      expect(view.json()).toMatchObject({ status: APPOINTMENT_STATUS.CANCELLED });
    });

    it("tells the patient the booking was cancelled", async () => {
      const token = await confirmed();

      await context.app.inject({
        method: "POST",
        url: `/public/booking/manage/${token}/cancel`,
        payload: {},
      });

      const [sent] = await context.db
        .select({ id: notificationsLog.id })
        .from(notificationsLog)
        .where(
          and(
            eq(notificationsLog.appointmentId, appointmentIdOf(token)),
            eq(notificationsLog.template, NOTIFICATION_TEMPLATE.BOOKING_CANCELLED),
          ),
        );

      expect(sent).toBeDefined();
    });
  });

  describe("pending confirmations", () => {
    it("lists what strangers booked, for the staff who answer them", async () => {
      const appointmentId = appointmentIdOf(await held());

      const forReception = await context.app.inject({
        method: "GET",
        url: "/appointments/pending-confirmation",
        headers: auth(receptionToken),
      });

      expect(forReception.statusCode).toBe(200);
      const { items } = forReception.json() as { items: { id: string; status: string }[] };

      expect(items.map((item) => item.id)).toContain(appointmentId);
      expect(items.every((item) => item.status === APPOINTMENT_STATUS.REQUESTED)).toBe(true);

      expect(
        (
          await context.app.inject({
            method: "GET",
            url: "/appointments/pending-confirmation",
            headers: auth(adminToken),
          })
        ).statusCode,
      ).toBe(200);

      expect(
        (
          await context.app.inject({
            method: "GET",
            url: "/appointments/pending-confirmation",
            headers: auth(doctorToken),
          })
        ).statusCode,
      ).toBe(200);

      expect(
        (
          await context.app.inject({
            method: "GET",
            url: "/appointments/pending-confirmation",
            headers: auth(await context.login(clinic.phones[USER_ROLE.VISITING_DOCTOR])),
          })
        ).statusCode,
      ).toBe(403);
    });

    it("confirms a booking and tells the patient", async () => {
      const token = await held();
      const appointmentId = appointmentIdOf(token);

      const response = await context.app.inject({
        method: "PATCH",
        url: `/appointments/pending-confirmation/${appointmentId}/confirm`,
        headers: auth(receptionToken),
      });

      expect(response.statusCode).toBe(200);
      expect((response.json() as { status: string }).status).toBe(APPOINTMENT_STATUS.CONFIRMED);

      const [sent] = await context.db
        .select({ vars: notificationsLog.vars })
        .from(notificationsLog)
        .where(
          and(
            eq(notificationsLog.appointmentId, appointmentId),
            eq(notificationsLog.template, NOTIFICATION_TEMPLATE.BOOKING_CONFIRMED),
          ),
        );

      expect(sent).toBeDefined();
      expect(sent?.vars["link"]).toContain("/booking/manage/v1.");
    });

    it("rejects a booking with a reason, and sends it", async () => {
      const token = await held();
      const appointmentId = appointmentIdOf(token);

      const response = await context.app.inject({
        method: "PATCH",
        url: `/appointments/pending-confirmation/${appointmentId}/reject`,
        headers: auth(receptionToken),
        payload: { reason: "الطبيب في إجازة ذلك اليوم" },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        status: APPOINTMENT_STATUS.CANCELLED,
        cancelledReason: "الطبيب في إجازة ذلك اليوم",
      });

      const [sent] = await context.db
        .select({ id: notificationsLog.id })
        .from(notificationsLog)
        .where(
          and(
            eq(notificationsLog.appointmentId, appointmentId),
            eq(notificationsLog.template, NOTIFICATION_TEMPLATE.BOOKING_CANCELLED),
          ),
        );

      expect(sent).toBeDefined();
    });

    it("will not reject without saying why", async () => {
      const appointmentId = appointmentIdOf(await held());

      const response = await context.app.inject({
        method: "PATCH",
        url: `/appointments/pending-confirmation/${appointmentId}/reject`,
        headers: auth(receptionToken),
        payload: { reason: "" },
      });

      expect(response.statusCode).toBe(400);
    });

    it("is closed to a visiting doctor, like the list itself", async () => {
      const appointmentId = appointmentIdOf(await held());

      const response = await context.app.inject({
        method: "PATCH",
        url: `/appointments/pending-confirmation/${appointmentId}/confirm`,
        headers: auth(await context.login(clinic.phones[USER_ROLE.VISITING_DOCTOR])),
      });

      expect(response.statusCode).toBe(403);
    });

    it("needs a token like any internal endpoint", async () => {
      const response = await context.app.inject({
        method: "GET",
        url: "/appointments/pending-confirmation",
      });

      expect(response.statusCode).toBe(401);
    });
  });

  describe("records and fallbacks", () => {
    const auditsOf = (appointmentId: string) =>
      context.db
        .select({ action: auditLog.action, userId: auditLog.userId, newValue: auditLog.newValue })
        .from(auditLog)
        .where(and(eq(auditLog.entityId, appointmentId), eq(auditLog.clinicId, clinic.id)));

    it("counts confirmed bookings toward the cap on live bookings", async () => {
      const phone = uniquePhone();

      for (let index = 0; index < 3; index += 1) {
        await confirmed({ phone, ...nameParts("صاحب الحجوزات") });
      }

      const fourth = await book({ phone, ...nameParts("صاحب الحجوزات") });

      expect(fourth.statusCode).toBe(403);
    });

    it("audits a cancellation through the link, by nobody, with its reason", async () => {
      const token = await confirmed();

      await context.app.inject({
        method: "POST",
        url: `/public/booking/manage/${token}/cancel`,
        payload: {},
      });

      const entries = await auditsOf(appointmentIdOf(token));

      expect(entries).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            action: AUDIT_ACTION.UPDATE,
            userId: null,
            newValue: expect.objectContaining({
              status: APPOINTMENT_STATUS.CANCELLED,
              cancelledReason: APPOINTMENT_CANCELLATION.CANCELLED_BY_LINK,
            }),
          }),
        ]),
      );
    });

    it("audits a reschedule through the link and tells the patient the new time", async () => {
      const token = await confirmed();
      const appointmentId = appointmentIdOf(token);
      const moved = freeSlot();

      const response = await context.app.inject({
        method: "POST",
        url: `/public/booking/manage/${token}/reschedule`,
        payload: { startsAt: moved },
      });

      expect(response.statusCode).toBe(200);

      const entries = await auditsOf(appointmentId);

      expect(entries.map((entry) => entry.newValue)).toEqual(
        expect.arrayContaining([expect.objectContaining({ startsAt: moved })]),
      );

      const confirmations = await context.db
        .select({ id: notificationsLog.id })
        .from(notificationsLog)
        .where(
          and(
            eq(notificationsLog.appointmentId, appointmentId),
            eq(notificationsLog.template, NOTIFICATION_TEMPLATE.BOOKING_CONFIRMED),
          ),
        );

      expect(confirmations.length).toBeGreaterThanOrEqual(2);
    });

    it("audits the staff answering a pending booking", async () => {
      const token = await held();
      const appointmentId = appointmentIdOf(token);

      const response = await context.app.inject({
        method: "PATCH",
        url: `/appointments/pending-confirmation/${appointmentId}/confirm`,
        headers: auth(receptionToken),
      });

      expect(response.statusCode).toBe(200);
      expect(await auditsOf(appointmentId)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            action: AUDIT_ACTION.UPDATE,
            userId: clinic.userIds[USER_ROLE.RECEPTIONIST],
          }),
        ]),
      );
    });

    it("leaves the booking for the staff when no code can be sent", async () => {
      await context.db
        .update(clinics)
        .set({
          settings: {
            ...settings(),
            notifications: { enabled: false, remind24h: true, remind2h: true, templates: {} },
          },
        })
        .where(eq(clinics.id, clinic.id));

      try {
        const response = await book();

        expect(response.statusCode).toBe(201);
        expect(response.json()).toMatchObject({ status: "pending_confirmation" });

        const [otp] = await context.db
          .select({ skippedAt: bookingOtps.skippedAt })
          .from(bookingOtps)
          .where(
            eq(
              bookingOtps.appointmentId,
              appointmentIdOf(response.json<{ token: string }>().token),
            ),
          );

        expect(otp?.skippedAt).not.toBeNull();
      } finally {
        await context.db
          .update(clinics)
          .set({ settings: settings() })
          .where(eq(clinics.id, clinic.id));
      }
    });

    it("hands the page the clinic's own wording for it", async () => {
      await context.db.insert(translationOverrides).values([
        { clinicId: clinic.id, language: "ar", key: "publicBooking.title", value: "احجز عندنا" },
        { clinicId: clinic.id, language: "ar", key: "patients.title", value: "داخلي" },
      ]);

      const response = await context.app.inject({
        method: "GET",
        url: `/public/booking/${clinic.slug}`,
      });

      expect(
        response.json<{ translations: Record<string, Record<string, string>> }>().translations,
      ).toEqual({
        ar: { title: "احجز عندنا" },
      });
    });
  });

  describe("throttling", () => {
    it("cuts off a burst of bookings from one address", async () => {
      const statuses: number[] = [];

      for (let index = 0; index < 7; index += 1) {
        statuses.push((await book({ phone: uniquePhone() })).statusCode);
      }

      expect(statuses.filter((status) => status === 201)).toHaveLength(5);
      expect(statuses.at(-1)).toBe(429);
    });
  });
});
