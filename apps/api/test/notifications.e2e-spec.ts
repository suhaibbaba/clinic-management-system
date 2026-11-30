import {
  APPOINTMENT_CANCELLATION,
  APPOINTMENT_STATUS,
  BOOKING_CONFIRMATION_MODE,
  CLINIC_MODULES,
  DEFAULT_NOTIFICATION_TEMPLATES,
  NOTIFICATION_CHANNEL,
  NOTIFICATION_STATUS,
  NOTIFICATION_TEMPLATE,
  USER_ROLE,
  addDays,
  instantFromLocal,
  localDate,
  localWeekday,
} from "@clinic/shared";
import { eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import {
  appointments,
  auditLog,
  bookingOtps,
  clinics,
  doctors,
  notificationsLog,
  users,
} from "@api/database/schema";
import { NOTIFICATION_PROVIDER } from "@api/modules/notifications/constants";
import { type NotificationProvider } from "@api/modules/notifications/lib/notification-provider";
import { NotificationsService } from "@api/modules/notifications/services/notifications.service";
import { RemindersScheduler } from "@api/modules/notifications/services/reminders.scheduler";
import {
  createPatient,
  seedClinicFixtures,
  uniquePhone,
  type PatientFixtures,
  nameParts,
} from "@test/helpers/patient-fixtures";
import { createTestContext, type TestClinic, type TestContext } from "@test/helpers/test-app";

const TIME_ZONE = "Asia/Damascus";
const HOUR = 3_600_000;
const MINUTE = 60_000;

function nextMonday(): string {
  let date = localDate(new Date(), TIME_ZONE);

  do {
    date = addDays(date, 1);
  } while (localWeekday(date, TIME_ZONE) !== 1);

  return date;
}

describe("Notifications and schedulers (e2e)", () => {
  let context: TestContext;
  let clinic: TestClinic;
  let fixtures: PatientFixtures;
  let scheduler: RemindersScheduler;
  let notifications: NotificationsService;
  let provider: NotificationProvider;
  let patientId: string;
  let monday: string;

  let slotCursor = 0;
  const nextSlot = (): string => {
    slotCursor += 1;

    return instantFromLocal(monday, 9 * 60 + slotCursor * 30, TIME_ZONE).toISOString();
  };

  const settings = (overrides: Record<string, unknown> = {}) => ({
    timezone: TIME_ZONE,
    booking: {
      enabled: true,
      maxDaysAhead: 45,
      minHoursBefore: 2,
      confirmationMode: BOOKING_CONFIRMATION_MODE.OTP,
      holdMinutes: 15,
      maxActivePerPhone: 3,
    },
    notifications: {
      enabled: true,
      remind24h: true,
      remind2h: true,
      templates: {},
      ...overrides,
    },
  });

  async function createDoctor(): Promise<string> {
    const suffix = randomUUID().replaceAll("-", "").slice(0, 10);

    const [user] = await context.db
      .insert(users)
      .values({
        clinicId: clinic.id,
        firstName: { ar: "طبيب", en: "Doctor" },
        lastName: { ar: suffix, en: suffix },
        name: { ar: `طبيب اختبار ${suffix}`, en: `Test doctor ${suffix}` },
        phone: `+98${suffix}`,
        email: `doctor.${suffix}@test.local`,
        passwordHash: "not-a-login",
        role: USER_ROLE.DOCTOR,
      })
      .returning({ id: users.id });

    const [doctor] = await context.db
      .insert(doctors)
      .values({
        clinicId: clinic.id,
        userId: user?.id ?? "",
        specialtyId: clinic.specialtyId,
        weeklySchedule: [{ weekday: 1, ranges: [{ start: "09:00", end: "17:00" }] }],
      })
      .returning({ id: doctors.id });

    if (!doctor) {
      throw new Error("Failed to insert the test doctor");
    }

    return doctor.id;
  }

  async function insertAppointment(values: {
    startsAt: Date;
    doctorId?: string;
    status?: (typeof APPOINTMENT_STATUS)[keyof typeof APPOINTMENT_STATUS];
    createdAt?: Date;
  }): Promise<string> {
    const [row] = await context.db
      .insert(appointments)
      .values({
        clinicId: clinic.id,
        patientId,
        doctorId: values.doctorId ?? fixtures.doctorId,
        startsAt: values.startsAt,
        durationMinutes: 30,
        status: values.status ?? APPOINTMENT_STATUS.CONFIRMED,
        ...(values.createdAt ? { createdAt: values.createdAt } : {}),
      })
      .returning({ id: appointments.id });

    if (!row) {
      throw new Error("Failed to insert the test appointment");
    }

    return row.id;
  }

  async function logged(appointmentId: string) {
    return context.db
      .select({
        template: notificationsLog.template,
        status: notificationsLog.status,
        to: notificationsLog.to,
        channel: notificationsLog.channel,
        vars: notificationsLog.vars,
        error: notificationsLog.error,
      })
      .from(notificationsLog)
      .where(eq(notificationsLog.appointmentId, appointmentId));
  }

  beforeAll(async () => {
    context = await createTestContext();
    clinic = await context.createClinic();

    const adminToken = await context.login(clinic.phones[USER_ROLE.ADMIN]);
    const receptionToken = await context.login(clinic.phones[USER_ROLE.RECEPTIONIST]);

    fixtures = await seedClinicFixtures(context, clinic, adminToken);
    scheduler = context.app.get(RemindersScheduler);
    notifications = context.app.get(NotificationsService);
    provider = context.app.get<NotificationProvider>(NOTIFICATION_PROVIDER);

    await context.db
      .update(clinics)
      .set({
        workingHours: [{ weekday: 1, ranges: [{ start: "09:00", end: "17:00" }] }],
        settings: settings(),
      })
      .where(eq(clinics.id, clinic.id));

    patientId = await createPatient(context, receptionToken, {
      ...nameParts("مريض التذكيرات"),
      phone: uniquePhone(),
    });

    monday = nextMonday();
  });

  afterEach(async () => {
    jest.restoreAllMocks();

    await context.db.update(clinics).set({ settings: settings() }).where(eq(clinics.id, clinic.id));
  });

  afterAll(async () => {
    await context.close();
  });

  describe("sending", () => {
    it("renders the clinic default and logs what went out", async () => {
      const to = uniquePhone();

      const result = await notifications.send({
        clinicId: clinic.id,
        to,
        template: NOTIFICATION_TEMPLATE.BOOKING_OTP,
        vars: { clinic: "عيادة الاختبار", code: "123456", minutes: "5" },
      });

      expect(result?.status).toBe(NOTIFICATION_STATUS.SENT);
      expect(result?.body).toBe("رمز تأكيد حجزك في عيادة الاختبار هو 123456. صالح لمدة 5 دقائق.");

      const [row] = await context.db
        .select({ status: notificationsLog.status, channel: notificationsLog.channel })
        .from(notificationsLog)
        .where(eq(notificationsLog.id, result?.id ?? ""));

      expect(row?.status).toBe(NOTIFICATION_STATUS.SENT);
      expect(row?.channel).toBe(NOTIFICATION_CHANNEL.SMS);
    });

    it("sends over the channel the vendor set on the clinic", async () => {
      await context.db
        .update(clinics)
        .set({ messageChannel: NOTIFICATION_CHANNEL.WHATSAPP })
        .where(eq(clinics.id, clinic.id));

      try {
        const result = await notifications.send({
          clinicId: clinic.id,
          to: uniquePhone(),
          template: NOTIFICATION_TEMPLATE.BOOKING_OTP,
          vars: { clinic: "عيادة الاختبار", code: "123456", minutes: "5" },
        });

        const [row] = await context.db
          .select({ channel: notificationsLog.channel })
          .from(notificationsLog)
          .where(eq(notificationsLog.id, result?.id ?? ""));

        expect(row?.channel).toBe(NOTIFICATION_CHANNEL.WHATSAPP);
      } finally {
        await context.db
          .update(clinics)
          .set({ messageChannel: NOTIFICATION_CHANNEL.SMS })
          .where(eq(clinics.id, clinic.id));
      }
    });

    it("prefers the clinic wording, and leaves a placeholder it cannot fill", async () => {
      await context.db
        .update(clinics)
        .set({
          settings: settings({
            templates: {
              [NOTIFICATION_TEMPLATE.REMINDER_2H]: { ar: "موعدك مع {doctor} في {branch}" },
            },
          }),
        })
        .where(eq(clinics.id, clinic.id));

      const result = await notifications.send({
        clinicId: clinic.id,
        to: uniquePhone(),
        template: NOTIFICATION_TEMPLATE.REMINDER_2H,
        vars: { doctor: "د. سامي" },
      });

      expect(result?.body).toBe("موعدك مع د. سامي في {branch}");
    });

    it("records a gateway failure instead of raising it", async () => {
      jest.spyOn(provider, "send").mockRejectedValue(new Error("gateway unreachable"));

      const result = await notifications.send({
        clinicId: clinic.id,
        to: uniquePhone(),
        template: NOTIFICATION_TEMPLATE.BOOKING_CONFIRMED,
        vars: { clinic: "عيادة الاختبار" },
      });

      expect(result?.status).toBe(NOTIFICATION_STATUS.FAILED);

      const [row] = await context.db
        .select({ status: notificationsLog.status, error: notificationsLog.error })
        .from(notificationsLog)
        .where(eq(notificationsLog.id, result?.id ?? ""));

      expect(row?.status).toBe(NOTIFICATION_STATUS.FAILED);
      expect(row?.error).toBe("gateway unreachable");
    });

    it("sends nothing at all when the clinic has notifications off", async () => {
      await context.db
        .update(clinics)
        .set({ settings: settings({ enabled: false }) })
        .where(eq(clinics.id, clinic.id));

      const before = await context.db.select({ id: notificationsLog.id }).from(notificationsLog);

      const result = await notifications.send({
        clinicId: clinic.id,
        to: uniquePhone(),
        template: NOTIFICATION_TEMPLATE.BOOKING_OTP,
        vars: {},
      });

      const after = await context.db.select({ id: notificationsLog.id }).from(notificationsLog);

      expect(result).toBeNull();
      expect(after).toHaveLength(before.length);
    });
  });

  describe("reminders", () => {
    it("reminds a day and two hours ahead, and never twice", async () => {
      const tomorrow = await insertAppointment({
        startsAt: new Date(Date.now() + 24 * HOUR + 5 * MINUTE),
        doctorId: await createDoctor(),
      });
      const soon = await insertAppointment({
        startsAt: new Date(Date.now() + 2 * HOUR + 5 * MINUTE),
        doctorId: await createDoctor(),
      });

      await scheduler.sendReminders();
      await scheduler.sendReminders();
      await scheduler.sendReminders();

      const forTomorrow = await logged(tomorrow);
      const forSoon = await logged(soon);

      expect(forTomorrow.map((row) => row.template)).toEqual([NOTIFICATION_TEMPLATE.REMINDER_24H]);
      expect(forSoon.map((row) => row.template)).toEqual([NOTIFICATION_TEMPLATE.REMINDER_2H]);
      expect(forTomorrow[0]?.vars["doctor"]).toMatch(/^طبيب اختبار/);
      expect(forTomorrow[0]?.vars["time"]).toMatch(/^\d{1,2}:\d{2} (AM|PM)$/);
      expect(forTomorrow[0]?.vars["date"]).toMatch(/^\d{2}\/\d{2}\/\d{4}$/);
    });

    it("reminds a moved appointment again for its new time", async () => {
      const doctorId = await createDoctor();
      const appointmentId = await insertAppointment({
        startsAt: new Date(Date.now() + 2 * HOUR + 2 * MINUTE),
        doctorId,
      });

      await scheduler.sendReminders();

      await context.db
        .update(appointments)
        .set({ startsAt: new Date(Date.now() + 2 * HOUR + 7 * MINUTE) })
        .where(eq(appointments.id, appointmentId));

      await scheduler.sendReminders();
      await scheduler.sendReminders();

      expect((await logged(appointmentId)).map((row) => row.template)).toEqual([
        NOTIFICATION_TEMPLATE.REMINDER_2H,
        NOTIFICATION_TEMPLATE.REMINDER_2H,
      ]);
    });

    it("counts a failed reminder as sent, so a dead gateway is not retried forever", async () => {
      const appointmentId = await insertAppointment({
        startsAt: new Date(Date.now() + 24 * HOUR + 5 * MINUTE),
        doctorId: await createDoctor(),
      });

      const send = jest.spyOn(provider, "send").mockRejectedValue(new Error("gateway unreachable"));

      await scheduler.sendReminders();

      send.mockRestore();

      await scheduler.sendReminders();

      const rows = await logged(appointmentId);

      expect(rows).toHaveLength(1);
      expect(rows[0]?.status).toBe(NOTIFICATION_STATUS.FAILED);
    });

    it("respects the per-reminder switch", async () => {
      await context.db
        .update(clinics)
        .set({ settings: settings({ remind24h: false }) })
        .where(eq(clinics.id, clinic.id));

      const appointmentId = await insertAppointment({
        startsAt: new Date(Date.now() + 24 * HOUR + 5 * MINUTE),
        doctorId: await createDoctor(),
      });

      await scheduler.sendReminders();

      expect(await logged(appointmentId)).toHaveLength(0);
    });

    it("sends nothing for a clinic whose appointments module is off", async () => {
      const appointmentId = await insertAppointment({
        startsAt: new Date(Date.now() + 24 * HOUR + 5 * MINUTE),
        doctorId: await createDoctor(),
      });

      await context.db.update(clinics).set({ modules: [] }).where(eq(clinics.id, clinic.id));

      try {
        await scheduler.sendReminders();
      } finally {
        await context.db
          .update(clinics)
          .set({ modules: [...CLINIC_MODULES] })
          .where(eq(clinics.id, clinic.id));
      }

      expect(await logged(appointmentId)).toHaveLength(0);
    });

    it("leaves alone anything that is not a confirmed appointment", async () => {
      const requested = await insertAppointment({
        startsAt: new Date(Date.now() + 24 * HOUR + 5 * MINUTE),
        status: APPOINTMENT_STATUS.REQUESTED,
        doctorId: await createDoctor(),
      });
      const cancelled = await insertAppointment({
        startsAt: new Date(Date.now() + 24 * HOUR + 6 * MINUTE),
        status: APPOINTMENT_STATUS.CANCELLED,
        doctorId: await createDoctor(),
      });

      await scheduler.sendReminders();

      expect(await logged(requested)).toHaveLength(0);
      expect(await logged(cancelled)).toHaveLength(0);
    });

    it("says nothing about an appointment that is neither a day nor two hours away", async () => {
      const appointmentId = await insertAppointment({
        startsAt: new Date(Date.now() + 8 * HOUR),
        doctorId: await createDoctor(),
      });

      await scheduler.sendReminders();

      expect(await logged(appointmentId)).toHaveLength(0);
    });
  });

  describe("hold expiry", () => {
    const holdCode = async (appointmentId: string): Promise<void> => {
      await context.db.insert(bookingOtps).values({
        clinicId: clinic.id,
        appointmentId,
        patientId,
        codeHash: "unused",
        expiresAt: new Date(Date.now() - MINUTE),
      });
    };

    it("leaves a requested appointment that was never an online hold", async () => {
      const appointmentId = await insertAppointment({
        startsAt: new Date(nextSlot()),
        status: APPOINTMENT_STATUS.REQUESTED,
        createdAt: new Date(Date.now() - 30 * MINUTE),
      });

      await scheduler.releaseExpiredHolds();

      const [row] = await context.db
        .select({ status: appointments.status })
        .from(appointments)
        .where(eq(appointments.id, appointmentId));

      expect(row?.status).toBe(APPOINTMENT_STATUS.REQUESTED);
    });

    it("gives back the slot of a booking nobody confirmed", async () => {
      const startsAt = nextSlot();
      const appointmentId = await insertAppointment({
        startsAt: new Date(startsAt),
        status: APPOINTMENT_STATUS.REQUESTED,
        createdAt: new Date(Date.now() - 30 * MINUTE),
      });

      await holdCode(appointmentId);

      const taken = await context.app.inject({
        method: "GET",
        url: `/public/booking/${clinic.slug}/slots?doctorId=${fixtures.doctorId}&date=${monday}`,
      });

      expect(
        (taken.json() as { slots: { startsAt: string }[] }).slots.map((slot) => slot.startsAt),
      ).not.toContain(startsAt);

      expect(await scheduler.releaseExpiredHolds()).toBeGreaterThanOrEqual(1);

      const [row] = await context.db
        .select({
          status: appointments.status,
          reason: appointments.cancelledReason,
          deletedAt: appointments.deletedAt,
        })
        .from(appointments)
        .where(eq(appointments.id, appointmentId));

      expect(row?.status).toBe(APPOINTMENT_STATUS.CANCELLED);
      expect(row?.deletedAt).toBeNull();
      expect(row?.reason).toBe(APPOINTMENT_CANCELLATION.HOLD_EXPIRED);

      const [entry] = await context.db
        .select({ userId: auditLog.userId })
        .from(auditLog)
        .where(eq(auditLog.entityId, appointmentId));

      expect(entry).toEqual({ userId: null });

      const free = await context.app.inject({
        method: "GET",
        url: `/public/booking/${clinic.slug}/slots?doctorId=${fixtures.doctorId}&date=${monday}`,
      });

      expect(
        (free.json() as { slots: { startsAt: string }[] }).slots.map((slot) => slot.startsAt),
      ).toContain(startsAt);
    });

    it("keeps a hold that is still inside its window", async () => {
      const appointmentId = await insertAppointment({
        startsAt: new Date(nextSlot()),
        status: APPOINTMENT_STATUS.REQUESTED,
        createdAt: new Date(Date.now() - 2 * MINUTE),
      });

      await holdCode(appointmentId);
      await scheduler.releaseExpiredHolds();

      const [row] = await context.db
        .select({ status: appointments.status })
        .from(appointments)
        .where(eq(appointments.id, appointmentId));

      expect(row?.status).toBe(APPOINTMENT_STATUS.REQUESTED);
    });

    it("never touches a clinic that confirms by hand", async () => {
      await context.db
        .update(clinics)
        .set({
          settings: {
            ...settings(),
            booking: {
              ...settings().booking,
              confirmationMode: BOOKING_CONFIRMATION_MODE.MANUAL,
            },
          },
        })
        .where(eq(clinics.id, clinic.id));

      const appointmentId = await insertAppointment({
        startsAt: new Date(nextSlot()),
        status: APPOINTMENT_STATUS.REQUESTED,
        createdAt: new Date(Date.now() - 3 * HOUR),
      });

      await scheduler.releaseExpiredHolds();

      const [row] = await context.db
        .select({ status: appointments.status })
        .from(appointments)
        .where(eq(appointments.id, appointmentId));

      expect(row?.status).toBe(APPOINTMENT_STATUS.REQUESTED);
    });
  });

  describe("templates", () => {
    it("ships an Arabic default for every message the system sends", () => {
      for (const template of Object.values(NOTIFICATION_TEMPLATE)) {
        if (template === NOTIFICATION_TEMPLATE.ASSISTANT_MESSAGE) {
          continue;
        }

        const body = DEFAULT_NOTIFICATION_TEMPLATES.ar[template];

        expect(body).toBeDefined();
        expect(body).toMatch(/[؀-ۿ]/);
      }
    });

    it("passes an assistant message through untouched", () => {
      expect(DEFAULT_NOTIFICATION_TEMPLATES.ar[NOTIFICATION_TEMPLATE.ASSISTANT_MESSAGE]).toBe(
        "{body}",
      );
    });
  });

  describe("booking messages", () => {
    it("logs the OTP against its appointment, with the code itself masked", async () => {
      const startsAt = nextSlot();

      const response = await context.app.inject({
        method: "POST",
        url: `/public/booking/${clinic.slug}`,
        payload: {
          ...nameParts("زائر التذكيرات"),
          phone: uniquePhone(),
          doctorId: fixtures.doctorId,
          startsAt,
        },
      });

      expect(response.statusCode).toBe(201);
      const token = (response.json() as { token: string }).token;
      const appointmentId = Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8");

      const [row] = await logged(appointmentId);

      expect(row?.template).toBe(NOTIFICATION_TEMPLATE.BOOKING_OTP);
      expect(row?.status).toBe(NOTIFICATION_STATUS.SENT);
      expect(row?.vars["code"]).toBe("••••••");
    });
  });
});
