import {
  APPOINTMENT_STATUS,
  APPOINTMENT_TIMING_ERROR,
  USER_ROLE,
  addDays,
  clinicLocale,
  instantFromLocal,
  localDate,
  localWeekday,
  type UserRole,
} from "@clinic/shared";
import { eq } from "drizzle-orm";
import { appointments, clinicClosures, clinics, doctors } from "@api/database/schema";
import {
  createPatient,
  seedClinicFixtures,
  uniquePhone,
  type PatientFixtures,
  nameParts,
  patientFullName,
} from "@test/helpers/patient-fixtures";
import { auth, createTestContext, type TestClinic, type TestContext } from "@test/helpers/test-app";
import { moveIntoPast } from "@test/helpers/appointment-time";
import { staffName } from "@test/helpers/staff-name";

const TIME_ZONE = "Asia/Damascus";

function nextMonday(): string {
  let date = localDate(new Date(), TIME_ZONE);

  do {
    date = addDays(date, 1);
  } while (localWeekday(date, TIME_ZONE) !== 1);

  return date;
}

const at = (date: string, time: string): string => {
  const [hours = "0", minutes = "0"] = time.split(":");

  return instantFromLocal(date, Number(hours) * 60 + Number(minutes), TIME_ZONE).toISOString();
};

describe("Appointments (e2e)", () => {
  let context: TestContext;
  let clinic: TestClinic;
  let fixtures: PatientFixtures;
  const tokens = {} as Record<UserRole, string>;

  let patientId: string;
  let monday: string;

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

    await context.db
      .update(clinics)
      .set({
        workingHours: [{ weekday: 1, ranges: [{ start: "09:00", end: "17:00" }] }],
        settings: { timezone: TIME_ZONE },
      })
      .where(eq(clinics.id, clinic.id));

    patientId = await createPatient(context, tokens[USER_ROLE.RECEPTIONIST], {
      ...nameParts("مريض المواعيد"),
      phone: uniquePhone(),
    });

    monday = nextMonday();
  });

  afterAll(async () => {
    await context.close();
  });

  async function book(time: string, overrides: Record<string, unknown> = {}) {
    return context.app.inject({
      method: "POST",
      url: "/appointments",
      headers: auth(tokens[USER_ROLE.RECEPTIONIST]),
      payload: {
        patientId,
        doctorId: fixtures.doctorId,
        startsAt: at(monday, time),
        durationMinutes: 30,
        type: "checkup",
        ...overrides,
      },
    });
  }

  describe("another clinic's doctor", () => {
    let foreignDoctorId: string;

    beforeAll(async () => {
      const other = await context.createClinic();
      const otherAdmin = await context.login(other.phones[USER_ROLE.ADMIN]);

      foreignDoctorId = (await seedClinicFixtures(context, other, otherAdmin)).doctorId;
    });

    it("cannot be booked, even by somebody who sees every calendar", async () => {
      for (const role of [USER_ROLE.ADMIN, USER_ROLE.RECEPTIONIST]) {
        const response = await context.app.inject({
          method: "POST",
          url: "/appointments",
          headers: auth(tokens[role]),
          payload: {
            patientId,
            doctorId: foreignDoctorId,
            startsAt: at(monday, "16:00"),
            durationMinutes: 30,
          },
        });

        expect(response.statusCode).toBe(404);
      }
    });

    it("cannot be moved onto", async () => {
      const booked = await book("13:30");
      const { id } = booked.json<{ id: string }>();

      const response = await context.app.inject({
        method: "PATCH",
        url: `/appointments/${id}`,
        headers: auth(tokens[USER_ROLE.ADMIN]),
        payload: { doctorId: foreignDoctorId },
      });

      expect(response.statusCode).toBe(404);
    });
  });

  describe("availability", () => {
    it("offers the working day, and nothing outside it", async () => {
      const response = await context.app.inject({
        method: "GET",
        url: `/appointments/availability?doctorId=${fixtures.doctorId}&date=${monday}`,
        headers: auth(tokens[USER_ROLE.RECEPTIONIST]),
      });

      expect(response.statusCode).toBe(200);
      const body = response.json() as {
        closedReason: string | null;
        slots: { start: string; available: boolean }[];
      };

      expect(body.closedReason).toBeNull();
      expect(body.slots[0]?.start).toBe("09:00");
      expect(body.slots.at(-1)?.start).toBe("16:30");
    });

    it("books a visiting doctor with no working days any time the clinic is open", async () => {
      const created = await context.app.inject({
        method: "POST",
        url: "/doctors/visiting",
        headers: auth(tokens[USER_ROLE.ADMIN]),
        payload: {
          ...staffName("جراح", "Surgeon"),
          phone: uniquePhone(),
          specialtyId: clinic.specialtyId,
          defaultAppointmentDurationMinutes: 30,
          weeklySchedule: [],
          clinicSharePercent: 40,
        },
      });
      expect(created.statusCode).toBe(201);

      const response = await context.app.inject({
        method: "GET",
        url: `/appointments/availability?doctorId=${(created.json() as { id: string }).id}&date=${monday}`,
        headers: auth(tokens[USER_ROLE.RECEPTIONIST]),
      });

      const body = response.json() as { slots: { start: string }[] };
      expect(body.slots[0]?.start).toBe("09:00");
      expect(body.slots.at(-1)?.start).toBe("16:30");
    });

    it("says the clinic is closed on a day it does not open", async () => {
      const tuesday = localDate(
        new Date(new Date(`${monday}T12:00:00Z`).getTime() + 86_400_000),
        TIME_ZONE,
      );

      const response = await context.app.inject({
        method: "GET",
        url: `/appointments/availability?doctorId=${fixtures.doctorId}&date=${tuesday}`,
        headers: auth(tokens[USER_ROLE.RECEPTIONIST]),
      });

      expect((response.json() as { closedReason: string }).closedReason).toBe("clinic_closed");
      expect((response.json() as { slots: unknown[] }).slots).toEqual([]);
    });

    it("closes a dated closure even though the weekday is a working one", async () => {
      const [closure] = await context.db
        .insert(clinicClosures)
        .values({
          clinicId: clinic.id,
          startsOn: monday,
          endsOn: monday,
          reason: "عيد الفطر",
          isAnnual: false,
        })
        .returning({ id: clinicClosures.id });

      try {
        const response = await context.app.inject({
          method: "GET",
          url: `/appointments/availability?doctorId=${fixtures.doctorId}&date=${monday}`,
          headers: auth(tokens[USER_ROLE.RECEPTIONIST]),
        });

        const body = response.json() as { closedReason: string; closedNote: string | null };

        expect(body.closedReason).toBe("clinic_closure");
        expect(body.closedNote).toBe("عيد الفطر");
      } finally {
        await context.db.delete(clinicClosures).where(eq(clinicClosures.id, closure?.id ?? ""));
      }
    });

    it("is off when the doctor does not work that weekday", async () => {
      await context.db
        .update(doctors)
        .set({ weeklySchedule: [{ weekday: 3, ranges: [{ start: "09:00", end: "17:00" }] }] })
        .where(eq(doctors.id, fixtures.doctorId));

      const response = await context.app.inject({
        method: "GET",
        url: `/appointments/availability?doctorId=${fixtures.doctorId}&date=${monday}`,
        headers: auth(tokens[USER_ROLE.RECEPTIONIST]),
      });

      expect((response.json() as { closedReason: string }).closedReason).toBe("doctor_off");

      await context.db
        .update(doctors)
        .set({ weeklySchedule: [{ weekday: 1, ranges: [{ start: "09:00", end: "17:00" }] }] })
        .where(eq(doctors.id, fixtures.doctorId));
    });

    it("drops a slot once it is booked, and frees it again when cancelled", async () => {
      const created = await book("11:00");
      expect(created.statusCode).toBe(201);
      const id = (created.json() as { id: string }).id;

      const slotAt = async (time: string) => {
        const response = await context.app.inject({
          method: "GET",
          url: `/appointments/availability?doctorId=${fixtures.doctorId}&date=${monday}`,
          headers: auth(tokens[USER_ROLE.RECEPTIONIST]),
        });

        return (response.json() as { slots: { start: string; available: boolean }[] }).slots.find(
          (slot) => slot.start === time,
        );
      };

      expect((await slotAt("11:00"))?.available).toBe(false);
      expect((await slotAt("11:30"))?.available).toBe(true);

      await context.app.inject({
        method: "PATCH",
        url: `/appointments/${id}/cancel`,
        headers: auth(tokens[USER_ROLE.RECEPTIONIST]),
        payload: { reason: "اعتذر المريض" },
      });

      expect((await slotAt("11:00"))?.available).toBe(true);
    });

    it("keeps an appointment’s own slot free while it is being rescheduled", async () => {
      const created = await book("15:00");
      const id = (created.json() as { id: string }).id;

      const response = await context.app.inject({
        method: "GET",
        url: `/appointments/availability?doctorId=${fixtures.doctorId}&date=${monday}&excludeAppointmentId=${id}`,
        headers: auth(tokens[USER_ROLE.RECEPTIONIST]),
      });

      const slots = (response.json() as { slots: { start: string; available: boolean }[] }).slots;
      expect(slots.find((slot) => slot.start === "15:00")?.available).toBe(true);

      await context.app.inject({
        method: "PATCH",
        url: `/appointments/${id}/cancel`,
        headers: auth(tokens[USER_ROLE.RECEPTIONIST]),
        payload: { reason: "تنظيف" },
      });
    });
  });

  describe("double booking", () => {
    it("refuses an overlapping appointment with 409", async () => {
      const first = await book("09:00");
      expect(first.statusCode).toBe(201);

      const overlapping = await book("09:15");
      expect(overlapping.statusCode).toBe(409);

      const adjacent = await book("09:30");
      expect(adjacent.statusCode).toBe(201);
    });

    it("holds under two genuinely concurrent inserts", async () => {
      const bothAtOnce = await Promise.all([book("13:00"), book("13:00")]);

      const codes = bothAtOnce.map((response) => response.statusCode).sort();

      expect(codes).toEqual([201, 409]);
    });

    it("lets a cancelled appointment’s slot be rebooked", async () => {
      const first = await book("10:00");
      const id = (first.json() as { id: string }).id;

      expect((await book("10:00")).statusCode).toBe(409);

      await context.app.inject({
        method: "PATCH",
        url: `/appointments/${id}/cancel`,
        headers: auth(tokens[USER_ROLE.RECEPTIONIST]),
        payload: { reason: "تغيير موعد" },
      });

      expect((await book("10:00")).statusCode).toBe(201);
    });
  });

  describe("status transitions", () => {
    it("walks confirmed → arrived → in progress → completed", async () => {
      const created = await book("14:00");
      const id = (created.json() as { id: string }).id;
      await moveIntoPast(context.db, id);

      const move = (step: string) =>
        context.app.inject({
          method: "PATCH",
          url: `/appointments/${id}/${step}`,
          headers: auth(tokens[USER_ROLE.RECEPTIONIST]),
        });

      expect((await move("arrived")).statusCode).toBe(200);
      expect((await move("start")).statusCode).toBe(200);

      const completed = await move("complete");
      expect(completed.statusCode).toBe(200);
      expect((completed.json() as { status: string }).status).toBe(APPOINTMENT_STATUS.COMPLETED);
    });

    it("refuses completing an appointment nobody turned up to", async () => {
      const created = await book("14:30");
      const id = (created.json() as { id: string }).id;

      const response = await context.app.inject({
        method: "PATCH",
        url: `/appointments/${id}/complete`,
        headers: auth(tokens[USER_ROLE.RECEPTIONIST]),
      });

      expect(response.statusCode).toBe(400);
    });

    it("will not move an appointment out of a terminal state", async () => {
      const created = await book("16:00");
      const id = (created.json() as { id: string }).id;
      await moveIntoPast(context.db, id);

      await context.app.inject({
        method: "PATCH",
        url: `/appointments/${id}/no-show`,
        headers: auth(tokens[USER_ROLE.RECEPTIONIST]),
      });

      const response = await context.app.inject({
        method: "PATCH",
        url: `/appointments/${id}/arrived`,
        headers: auth(tokens[USER_ROLE.RECEPTIONIST]),
      });

      expect(response.statusCode).toBe(400);
    });

    it("refuses attendance before the appointment's day", async () => {
      const created = await book("10:00", { startsAt: at(addDays(monday, 7), "10:00") });
      const id = (created.json() as { id: string }).id;

      for (const step of ["arrived", "no-show"]) {
        const response = await context.app.inject({
          method: "PATCH",
          url: `/appointments/${id}/${step}`,
          headers: auth(tokens[USER_ROLE.RECEPTIONIST]),
        });

        expect(response.statusCode).toBe(400);
      }

      const arrived = await context.app.inject({
        method: "PATCH",
        url: `/appointments/${id}/arrived`,
        headers: auth(tokens[USER_ROLE.RECEPTIONIST]),
      });
      expect((arrived.json() as { message: string }).message).toBe(
        APPOINTMENT_TIMING_ERROR.DAY_NOT_REACHED,
      );
    });

    it("refuses a no-show before the appointment time", async () => {
      const created = await book("10:30", { startsAt: at(addDays(monday, 7), "10:30") });
      const id = (created.json() as { id: string }).id;

      const response = await context.app.inject({
        method: "PATCH",
        url: `/appointments/${id}/no-show`,
        headers: auth(tokens[USER_ROLE.RECEPTIONIST]),
      });

      expect(response.statusCode).toBe(400);
      expect((response.json() as { message: string }).message).toBe(
        APPOINTMENT_TIMING_ERROR.NOT_STARTED,
      );
    });

    it("settles a past appointment as a no-show", async () => {
      const created = await book("11:00", { startsAt: at(addDays(monday, 7), "11:00") });
      const id = (created.json() as { id: string }).id;
      await moveIntoPast(context.db, id, 21);

      const response = await context.app.inject({
        method: "PATCH",
        url: `/appointments/${id}/no-show`,
        headers: auth(tokens[USER_ROLE.RECEPTIONIST]),
      });

      expect(response.statusCode).toBe(200);
    });

    it("answers 400, not 500, for an id that is not a uuid", async () => {
      const response = await context.app.inject({
        method: "PATCH",
        url: "/appointments/not-a-uuid",
        headers: auth(tokens[USER_ROLE.RECEPTIONIST]),
        payload: { notes: "x" },
      });

      expect(response.statusCode).toBe(400);
    });

    it("refuses booking or moving an appointment onto a day that has passed", async () => {
      const past = addDays(monday, -14);
      const created = await book("11:30");
      const id = (created.json() as { id: string }).id;

      const booked = await context.app.inject({
        method: "POST",
        url: "/appointments",
        headers: auth(tokens[USER_ROLE.RECEPTIONIST]),
        payload: {
          patientId,
          doctorId: fixtures.doctorId,
          startsAt: at(past, "09:30"),
          durationMinutes: 30,
        },
      });
      expect(booked.statusCode).toBe(400);
      expect((booked.json() as { message: string }).message).toBe(
        APPOINTMENT_TIMING_ERROR.DAY_PASSED,
      );

      const moved = await context.app.inject({
        method: "PATCH",
        url: `/appointments/${id}`,
        headers: auth(tokens[USER_ROLE.RECEPTIONIST]),
        payload: { startsAt: at(past, "09:00") },
      });
      expect(moved.statusCode).toBe(400);
      expect((moved.json() as { message: string }).message).toBe(
        APPOINTMENT_TIMING_ERROR.DAY_PASSED,
      );
    });

    it("still edits the notes of a past appointment without moving it", async () => {
      const created = await book("10:30");
      const id = (created.json() as { id: string }).id;
      await moveIntoPast(context.db, id);

      const [row] = await context.db
        .select({ startsAt: appointments.startsAt })
        .from(appointments)
        .where(eq(appointments.id, id));

      const response = await context.app.inject({
        method: "PATCH",
        url: `/appointments/${id}`,
        headers: auth(tokens[USER_ROLE.RECEPTIONIST]),
        payload: { startsAt: row?.startsAt.toISOString(), notes: "جاء متأخرًا" },
      });

      expect(response.statusCode).toBe(200);
    });

    it("requires a reason to cancel", async () => {
      const created = await book("16:30");
      const id = (created.json() as { id: string }).id;

      const empty = await context.app.inject({
        method: "PATCH",
        url: `/appointments/${id}/cancel`,
        headers: auth(tokens[USER_ROLE.RECEPTIONIST]),
        payload: { reason: "" },
      });

      expect(empty.statusCode).toBe(400);

      const withReason = await context.app.inject({
        method: "PATCH",
        url: `/appointments/${id}/cancel`,
        headers: auth(tokens[USER_ROLE.RECEPTIONIST]),
        payload: { reason: "المريض في السفر" },
      });

      expect(withReason.statusCode).toBe(200);
      expect((withReason.json() as { cancelledReason: string }).cancelledReason).toBe(
        "المريض في السفر",
      );
    });
  });

  describe("convert to visit", () => {
    it("creates the visit and links both records", async () => {
      const created = await book("12:00", { reason: "ألم في الضرس" });
      const id = (created.json() as { id: string }).id;
      await moveIntoPast(context.db, id);

      await context.app.inject({
        method: "PATCH",
        url: `/appointments/${id}/arrived`,
        headers: auth(tokens[USER_ROLE.RECEPTIONIST]),
      });

      const response = await context.app.inject({
        method: "POST",
        url: `/appointments/${id}/visit`,
        headers: auth(tokens[USER_ROLE.DOCTOR]),
      });

      expect(response.statusCode).toBe(201);
      const visit = response.json() as { id: string; patientId: string; complaint: string };

      expect(visit.patientId).toBe(patientId);
      expect(visit.complaint).toBe("ألم في الضرس");

      const [row] = await context.db
        .select({ visitId: appointments.visitId, status: appointments.status })
        .from(appointments)
        .where(eq(appointments.id, id));

      expect(row?.visitId).toBe(visit.id);
      expect(row?.status).toBe(APPOINTMENT_STATUS.IN_PROGRESS);
    });

    it("refuses a second visit for one attendance", async () => {
      const created = await book("12:30");
      const id = (created.json() as { id: string }).id;
      await moveIntoPast(context.db, id);

      await context.app.inject({
        method: "PATCH",
        url: `/appointments/${id}/arrived`,
        headers: auth(tokens[USER_ROLE.RECEPTIONIST]),
      });

      const first = await context.app.inject({
        method: "POST",
        url: `/appointments/${id}/visit`,
        headers: auth(tokens[USER_ROLE.DOCTOR]),
      });
      expect(first.statusCode).toBe(201);

      const second = await context.app.inject({
        method: "POST",
        url: `/appointments/${id}/visit`,
        headers: auth(tokens[USER_ROLE.DOCTOR]),
      });
      expect(second.statusCode).toBe(400);
    });

    it("refuses opening a visit before the patient has arrived", async () => {
      const created = await book("15:30");
      const id = (created.json() as { id: string }).id;

      const response = await context.app.inject({
        method: "POST",
        url: `/appointments/${id}/visit`,
        headers: auth(tokens[USER_ROLE.DOCTOR]),
      });

      expect(response.statusCode).toBe(400);
    });
  });

  describe("calendar feed", () => {
    it("returns the day, with the names a block has to draw", async () => {
      const response = await context.app.inject({
        method: "GET",
        url: `/appointments/calendar?date=${monday}&range=day`,
        headers: auth(tokens[USER_ROLE.RECEPTIONIST]),
      });

      expect(response.statusCode).toBe(200);
      const body = response.json() as {
        from: string;
        appointments: { patientName: string; doctorName: string; endsAt: string }[];
      };

      expect(body.from).toBe(monday);
      expect(body.appointments.length).toBeGreaterThan(0);
      expect(body.appointments[0]?.patientName).toBe(patientFullName("مريض المواعيد"));
      expect(body.appointments[0]?.doctorName).toBeTruthy();
      expect(body.appointments[0]?.endsAt).toBeTruthy();
    });

    it("snaps a week to the clinic's first day and covers seven days", async () => {
      const response = await context.app.inject({
        method: "GET",
        url: `/appointments/calendar?date=${monday}&range=week`,
        headers: auth(tokens[USER_ROLE.RECEPTIONIST]),
      });

      const { from, to } = response.json() as { from: string; to: string };

      const [row] = await context.db
        .select({ country: clinics.country, settings: clinics.settings })
        .from(clinics)
        .where(eq(clinics.id, clinic.id));

      expect(new Date(`${from}T00:00:00Z`).getUTCDay()).toBe(
        clinicLocale({ country: row?.country ?? null, settings: row?.settings ?? null }).weekStart,
      );
      expect(
        (new Date(`${to}T00:00:00Z`).getTime() - new Date(`${from}T00:00:00Z`).getTime()) /
          86_400_000,
      ).toBe(7);
    });
  });
});
