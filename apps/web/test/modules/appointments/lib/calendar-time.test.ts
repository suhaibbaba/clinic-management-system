import { clinicLocale } from "@clinic/shared";
import { afterEach, describe, expect, it } from "vitest";
import { buildQueue } from "@web/modules/appointments/lib/calendar-time";
import {
  addDays,
  instantAt,
  minutesOf,
  nextWeek,
  previousWeek,
  weekDates,
} from "@web/shared/lib/dates";
import { activeClinicLocale, setClinicLocale } from "@web/shared/lib/clinic-locale";

describe("calendar time", () => {
  describe("weeks", () => {
    const original = activeClinicLocale();

    afterEach(() => setClinicLocale(original));

    it("starts every week on the clinic's own first day", () => {
      setClinicLocale({ ...original, weekStart: clinicLocale({ country: "PS" }).weekStart });

      expect(weekDates("2026-09-30")).toEqual([
        "2026-09-26",
        "2026-09-27",
        "2026-09-28",
        "2026-09-29",
        "2026-09-30",
        "2026-10-01",
        "2026-10-02",
      ]);

      setClinicLocale({ ...original, weekStart: clinicLocale({ country: "TR" }).weekStart });

      expect(weekDates("2026-09-30")[0]).toBe("2026-09-28");
      expect(weekDates("2026-09-27")[0]).toBe("2026-09-21");
    });

    it("steps a whole week back and forth from any day in it", () => {
      setClinicLocale({ ...original, weekStart: clinicLocale({ country: "PS" }).weekStart });

      expect(nextWeek("2026-09-30")).toBe("2026-10-03");
      expect(previousWeek("2026-09-30")).toBe("2026-09-19");
      expect(previousWeek(nextWeek("2026-09-26"))).toBe("2026-09-26");
    });

    it("walks days across a month boundary", () => {
      expect(addDays("2026-09-30", 1)).toBe("2026-10-01");
      expect(addDays("2026-01-01", -1)).toBe("2025-12-31");
    });
  });

  it("takes a queue's gaps from the availability answer, so a closure is a strip nobody books", () => {
    const queue = buildQueue({
      date: "2026-09-09",
      appointments: [],
      timeOff: [],
      availability: {
        doctorId: "doctor",
        date: "2026-09-09",
        durationMinutes: 15,
        closedReason: "clinic_closure",
        closedNote: "Eid",
        slots: [],
      },
    });

    expect(queue.rows).toEqual([expect.objectContaining({ kind: "blocked", reason: "Eid" })]);
  });

  it("round-trips a minute through an instant and back", () => {
    const iso = instantAt("2026-09-09", 14 * 60 + 30);

    expect(minutesOf(iso)).toBe(14 * 60 + 30);
  });
});
