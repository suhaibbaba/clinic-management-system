import {
  APPOINTMENT_CANCELLATION,
  APPOINTMENT_ERROR,
  APPOINTMENT_STATUS,
  AUDIT_ACTION,
  RULE,
  SCHEDULE_ERROR,
  USER_ROLE,
  addDays,
  instantFromLocal,
  localDate,
  localWeekday,
  type UserRole,
} from "@clinic/shared";
import { and, eq } from "drizzle-orm";
import { APPOINTMENTS_ENTITY, WAITING_LIST_ENTITY } from "@api/common/constants/audit-entities";
import { appointments, auditLog, clinics, waitingList } from "@api/database/schema";
import { NoShowScheduler } from "@api/modules/appointments/services/no-show.scheduler";
import {
  createPatient,
  nameParts,
  seedClinicFixtures,
  uniquePhone,
  type PatientFixtures,
} from "@test/helpers/patient-fixtures";
import { auth, createTestContext, type TestClinic, type TestContext } from "@test/helpers/test-app";

const TIME_ZONE = "Asia/Hebron";

const at = (date: string, time: string): string => {
  const [hours = "0", minutes = "0"] = time.split(":");

  return instantFromLocal(date, Number(hours) * 60 + Number(minutes), TIME_ZONE).toISOString();
};

function nextWeekday(weekday: number, after = localDate(new Date(), TIME_ZONE)): string {
  let date = after;

  do {
    date = addDays(date, 1);
  } while (localWeekday(date, TIME_ZONE) !== weekday);

  return date;
}

describe("Staff scheduling rules (e2e)", () => {
  let context: TestContext;
  let clinic: TestClinic;
  let fixtures: PatientFixtures;
  let secondDoctorId: string;
  const tokens = {} as Record<UserRole, string>;
  let monday: string;

  const call = (
    role: UserRole,
    method: "GET" | "POST" | "PATCH" | "DELETE",
    url: string,
    payload?: Record<string, unknown>,
  ) =>
    context.app.inject({
      method,
      url,
      headers: auth(tokens[role]),
      ...(payload && { payload }),
    });

  const newPatient = (label: string) =>
    createPatient(context, tokens[USER_ROLE.RECEPTIONIST], {
      ...nameParts(label),
      phone: uniquePhone(),
    });

  const book = (patientId: string, startsAt: string, extra: Record<string, unknown> = {}) =>
    call(USER_ROLE.RECEPTIONIST, "POST", "/appointments", {
      patientId,
      doctorId: fixtures.doctorId,
      startsAt,
      durationMinutes: 30,
      ...extra,
    });

  beforeAll(async () => {
    context = await createTestContext();
    clinic = await context.createClinic();

    for (const role of Object.values(USER_ROLE)) {
      tokens[role] = await context.login(clinic.phones[role]);
    }

    fixtures = await seedClinicFixtures(context, clinic, tokens[USER_ROLE.ADMIN]);

    await context.db
      .update(clinics)
      .set({
        workingHours: [{ weekday: 1, ranges: [{ start: "09:00", end: "17:00" }] }],
        settings: { timezone: TIME_ZONE, locale: { weekStart: 6 } },
      })
      .where(eq(clinics.id, clinic.id));

    const second = await call(USER_ROLE.ADMIN, "POST", "/doctors", {
      userId: clinic.userIds[USER_ROLE.ADMIN],
      specialtyId: clinic.specialtyId,
      weeklySchedule: [{ weekday: 1, ranges: [{ start: "09:00", end: "17:00" }] }],
      defaultAppointmentDurationMinutes: 30,
    });

    secondDoctorId = second.json<{ id: string }>().id;
    monday = nextWeekday(1);
  });

  afterAll(async () => {
    await context.close();
  });

  describe("booking through AvailabilityService", () => {
    it("refuses a time outside the clinic's hours and a day the clinic is shut", async () => {
      const patientId = await newPatient("مريض الساعات");

      const late = await book(patientId, at(monday, "17:30"));
      const tuesday = await book(patientId, at(addDays(monday, 1), "10:00"));

      expect(late.statusCode).toBe(409);
      expect(late.json<{ message: string }>().message).toBe(APPOINTMENT_ERROR.UNAVAILABLE);
      expect(tuesday.statusCode).toBe(409);
    });

    it("refuses a time inside a clinic closure", async () => {
      const patientId = await newPatient("مريض الإغلاق");
      const closedMonday = addDays(monday, 7);

      const closure = await call(USER_ROLE.ADMIN, "POST", "/clinic-closures", {
        startsOn: closedMonday,
        endsOn: closedMonday,
        reason: "عطلة",
      });

      expect(closure.statusCode).toBe(201);

      const response = await book(patientId, at(closedMonday, "10:00"));

      expect(response.statusCode).toBe(409);
    });

    it("lets only a granted role force a time, and only with a reason it keeps and audits", async () => {
      const patientId = await newPatient("مريض الاستثناء");
      const startsAt = at(monday, "18:00");

      const noReason = await book(patientId, startsAt, { force: true });
      const notGranted = await book(patientId, startsAt, {
        force: true,
        overrideReason: "حالة طارئة",
      });
      const forced = await call(USER_ROLE.ADMIN, "POST", "/appointments", {
        patientId,
        doctorId: fixtures.doctorId,
        startsAt,
        durationMinutes: 30,
        force: true,
        overrideReason: "حالة طارئة",
      });

      expect(noReason.statusCode).toBe(400);
      expect(notGranted.statusCode).toBe(403);
      expect(forced.statusCode).toBe(201);

      const created = forced.json<{ id: string; overrideReason: string; status: string }>();

      expect(created.overrideReason).toBe("حالة طارئة");

      const [entry] = await context.db
        .select({ newValue: auditLog.newValue })
        .from(auditLog)
        .where(
          and(
            eq(auditLog.entity, APPOINTMENTS_ENTITY),
            eq(auditLog.entityId, created.id),
            eq(auditLog.action, AUDIT_ACTION.CREATE),
          ),
        );

      expect(entry?.newValue).toMatchObject({ overrideReason: "حالة طارئة" });
    });

    it("lets the receptionist force once the clinic grants the override", async () => {
      const patientId = await newPatient("مريض المنح");
      const grant = (allowed: boolean) =>
        call(USER_ROLE.ADMIN, "PATCH", "/permissions", {
          role: USER_ROLE.RECEPTIONIST,
          capability: RULE.OVERRIDE_AVAILABILITY,
          allowed,
        });

      expect((await grant(true)).statusCode).toBe(204);
      tokens[USER_ROLE.RECEPTIONIST] = await context.login(clinic.phones[USER_ROLE.RECEPTIONIST]);

      try {
        const response = await book(patientId, at(monday, "07:00"), {
          force: true,
          overrideReason: "قبل الدوام",
        });

        expect(response.statusCode).toBe(201);
      } finally {
        await grant(false);
        tokens[USER_ROLE.RECEPTIONIST] = await context.login(clinic.phones[USER_ROLE.RECEPTIONIST]);
      }
    });

    it("refuses moving an appointment off the available times", async () => {
      const patientId = await newPatient("مريض النقل");
      const booked = await book(patientId, at(monday, "09:00"));

      expect(booked.statusCode).toBe(201);

      const moved = await call(
        USER_ROLE.RECEPTIONIST,
        "PATCH",
        `/appointments/${booked.json<{ id: string }>().id}`,
        { startsAt: at(monday, "20:00") },
      );
      const notes = await call(
        USER_ROLE.RECEPTIONIST,
        "PATCH",
        `/appointments/${booked.json<{ id: string }>().id}`,
        { notes: "يفضّل الصباح" },
      );

      expect(moved.statusCode).toBe(409);
      expect(notes.statusCode).toBe(200);
    });

    it("refuses a patient booked with another doctor at the same time, unless forced", async () => {
      const patientId = await newPatient("مريض مزدوج");
      const startsAt = at(monday, "11:00");

      expect((await book(patientId, startsAt)).statusCode).toBe(201);

      const second = await book(patientId, startsAt, { doctorId: secondDoctorId });
      const forced = await call(USER_ROLE.ADMIN, "POST", "/appointments", {
        patientId,
        doctorId: secondDoctorId,
        startsAt,
        durationMinutes: 30,
        force: true,
        overrideReason: "استشارة مشتركة",
      });

      expect(second.statusCode).toBe(409);
      expect(second.json<{ message: string }>().message).toBe(APPOINTMENT_ERROR.PATIENT_BUSY);
      expect(forced.statusCode).toBe(201);
    });

    it("creates every staff appointment as confirmed, whatever status is sent", async () => {
      const patientId = await newPatient("مريض الحالة");
      const response = await book(patientId, at(monday, "12:00"), {
        status: APPOINTMENT_STATUS.COMPLETED,
      });

      expect(response.statusCode).toBe(201);
      expect(response.json<{ status: string }>().status).toBe(APPOINTMENT_STATUS.CONFIRMED);
    });
  });

  describe("the week", () => {
    it("starts on the clinic's own first day of the week", async () => {
      const wednesday = nextWeekday(3);
      const response = await call(
        USER_ROLE.RECEPTIONIST,
        "GET",
        `/appointments/calendar?date=${wednesday}&range=week`,
      );

      expect(response.statusCode).toBe(200);

      const { from, to } = response.json<{ from: string; to: string }>();

      expect(localWeekday(from, TIME_ZONE)).toBe(6);
      expect(to).toBe(addDays(from, 7));
    });
  });

  describe("archiving a patient", () => {
    it("cancels their upcoming appointments and drops their open queue entries, audited", async () => {
      const patientId = await newPatient("مريض الأرشيف");
      const booked = await book(patientId, at(monday, "14:00"));
      const queued = await call(USER_ROLE.RECEPTIONIST, "POST", "/waiting-list", { patientId });

      expect(booked.statusCode).toBe(201);
      expect(queued.statusCode).toBe(201);

      const appointmentId = booked.json<{ id: string }>().id;
      const entryId = queued.json<{ id: string }>().id;

      expect((await call(USER_ROLE.ADMIN, "DELETE", `/patients/${patientId}`)).statusCode).toBe(
        204,
      );

      const [appointment] = await context.db
        .select()
        .from(appointments)
        .where(eq(appointments.id, appointmentId));
      const [entry] = await context.db
        .select()
        .from(waitingList)
        .where(eq(waitingList.id, entryId));

      expect(appointment?.status).toBe(APPOINTMENT_STATUS.CANCELLED);
      expect(appointment?.cancelledReason).toBe(APPOINTMENT_CANCELLATION.PATIENT_ARCHIVED);
      expect(entry?.deletedAt).not.toBeNull();

      const audits = await context.db
        .select({ entity: auditLog.entity, entityId: auditLog.entityId })
        .from(auditLog)
        .where(eq(auditLog.clinicId, clinic.id));

      expect(audits).toEqual(
        expect.arrayContaining([
          { entity: APPOINTMENTS_ENTITY, entityId: appointmentId },
          { entity: WAITING_LIST_ENTITY, entityId: entryId },
        ]),
      );
    });
  });

  describe("unanswered booking requests", () => {
    it("are cancelled once their time has passed, audited, and only while the module is on", async () => {
      const patientId = await newPatient("مريض الطلب");
      const [past] = await context.db
        .insert(appointments)
        .values({
          clinicId: clinic.id,
          patientId,
          doctorId: fixtures.doctorId,
          startsAt: new Date(Date.now() - 3 * 3_600_000),
          durationMinutes: 30,
          type: "checkup",
          status: APPOINTMENT_STATUS.REQUESTED,
        })
        .returning({ id: appointments.id });
      const scheduler = context.app.get(NoShowScheduler);

      await context.db.update(clinics).set({ modules: [] }).where(eq(clinics.id, clinic.id));
      await scheduler.expireRequests();

      const [untouched] = await context.db
        .select({ status: appointments.status })
        .from(appointments)
        .where(eq(appointments.id, past?.id ?? ""));

      expect(untouched?.status).toBe(APPOINTMENT_STATUS.REQUESTED);

      await context.db
        .update(clinics)
        .set({ modules: ["appointments", "booking"] })
        .where(eq(clinics.id, clinic.id));
      await scheduler.expireRequests();

      const [expired] = await context.db
        .select()
        .from(appointments)
        .where(eq(appointments.id, past?.id ?? ""));
      const [entry] = await context.db
        .select({ userId: auditLog.userId })
        .from(auditLog)
        .where(
          and(eq(auditLog.entity, APPOINTMENTS_ENTITY), eq(auditLog.entityId, past?.id ?? "")),
        );

      expect(expired?.status).toBe(APPOINTMENT_STATUS.CANCELLED);
      expect(expired?.cancelledReason).toBe(APPOINTMENT_CANCELLATION.BOOKING_EXPIRED);
      expect(entry).toEqual({ userId: null });
    });
  });

  describe("closures and time off", () => {
    it("may not start in the past", async () => {
      const yesterday = addDays(localDate(new Date(), TIME_ZONE), -1);

      const closure = await call(USER_ROLE.ADMIN, "POST", "/clinic-closures", {
        startsOn: yesterday,
        endsOn: yesterday,
        reason: "أمس",
      });
      const timeOff = await call(
        USER_ROLE.ADMIN,
        "POST",
        `/doctors/${fixtures.doctorId}/time-off`,
        {
          startsAt: at(yesterday, "09:00"),
          endsAt: at(yesterday, "12:00"),
          reason: "أمس",
        },
      );

      expect(closure.statusCode).toBe(400);
      expect(closure.json<{ message: string }>().message).toBe(SCHEDULE_ERROR.IN_PAST);
      expect(timeOff.statusCode).toBe(400);
    });

    it("never counts an arrived or completed appointment as in the way", async () => {
      const day = addDays(monday, 14);
      const patientId = await newPatient("مريض الحضور");
      const booked = await book(patientId, at(day, "10:00"));
      const id = booked.json<{ id: string }>().id;

      await context.db
        .update(appointments)
        .set({ status: APPOINTMENT_STATUS.ARRIVED })
        .where(eq(appointments.id, id));

      const closure = await call(
        USER_ROLE.ADMIN,
        "POST",
        "/clinic-closures?force=true&cancelAppointments=true",
        { startsOn: day, endsOn: day, reason: "صيانة" },
      );

      expect(closure.statusCode).toBe(201);
      expect(closure.json<{ cancelledAppointments: number }>().cancelledAppointments).toBe(0);

      const [row] = await context.db
        .select({ status: appointments.status })
        .from(appointments)
        .where(eq(appointments.id, id));

      expect(row?.status).toBe(APPOINTMENT_STATUS.ARRIVED);
    });

    it("cancels the booked ones through the state machine, each audited", async () => {
      const day = addDays(monday, 21);
      const patientId = await newPatient("مريض الإلغاء الجماعي");
      const booked = await book(patientId, at(day, "10:00"));
      const id = booked.json<{ id: string }>().id;

      const closure = await call(
        USER_ROLE.ADMIN,
        "POST",
        "/clinic-closures?force=true&cancelAppointments=true",
        { startsOn: day, endsOn: day, reason: "سفر" },
      );

      expect(closure.json<{ cancelledAppointments: number }>().cancelledAppointments).toBe(1);

      const entries = await context.db
        .select({ newValue: auditLog.newValue })
        .from(auditLog)
        .where(
          and(
            eq(auditLog.entity, APPOINTMENTS_ENTITY),
            eq(auditLog.entityId, id),
            eq(auditLog.action, AUDIT_ACTION.UPDATE),
          ),
        );

      expect(entries.map((entry) => entry.newValue)).toEqual(
        expect.arrayContaining([expect.objectContaining({ status: APPOINTMENT_STATUS.CANCELLED })]),
      );
    });

    it("lets an annual closure run across the year end", async () => {
      const year = Number(localDate(new Date(), TIME_ZONE).slice(0, 4)) + 1;
      const startsOn = `${year}-12-30`;
      const endsOn = `${year + 1}-01-02`;

      const response = await call(USER_ROLE.ADMIN, "POST", "/clinic-closures", {
        startsOn,
        endsOn,
        reason: "رأس السنة",
        isAnnual: true,
      });

      expect(response.statusCode).toBe(201);

      const later = await call(
        USER_ROLE.ADMIN,
        "GET",
        `/appointments/availability?doctorId=${fixtures.doctorId}&date=${year + 2}-01-01`,
      );

      expect(later.json<{ closedReason: string }>().closedReason).toBe("clinic_closure");

      const calendar = await call(
        USER_ROLE.ADMIN,
        "GET",
        `/appointments/calendar?date=${year + 2}-01-01&range=day`,
      );

      expect(calendar.json<{ closures: { startsOn: string }[] }>().closures).toEqual(
        expect.arrayContaining([expect.objectContaining({ startsOn: `${year + 1}-12-30` })]),
      );
    });
  });
});
