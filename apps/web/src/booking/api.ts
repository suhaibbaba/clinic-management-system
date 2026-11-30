import { BOOKING_ERROR } from "@clinic/shared";
import type {
  BookingReceipt,
  ManagedBooking,
  PortalBookingInput,
  PortalBookingReceipt,
  PublicClinic,
  PublicDoctor,
  PublicSlots,
  UrgentRequestReceipt,
} from "@clinic/shared";

const BASE = "/api/public/booking";

const PORTAL_BASE = "/api/public/portal";

export type BookingFailure =
  | "network"
  | "slotTaken"
  | "throttled"
  | "messageLimit"
  | "tooLate"
  | "closed"
  | "notFound"
  | "invalidLink"
  | "invalidCode"
  | "server"
  | "generic";

export class BookingError extends Error {
  constructor(
    readonly failure: BookingFailure,
    readonly status?: number,
  ) {
    super(`Booking request failed: ${failure}`);
    this.name = "BookingError";
  }
}

type Intent = "read" | "book" | "verify" | "manage";

const CODED_FAILURES: Readonly<Record<string, BookingFailure>> = {
  [BOOKING_ERROR.TOO_MANY_MESSAGES]: "messageLimit",
  [BOOKING_ERROR.TOO_LATE]: "tooLate",
};

function failureFor(status: number, intent: Intent, code: string | undefined): BookingFailure {
  const coded = code === undefined ? undefined : CODED_FAILURES[code];

  if (coded) {
    return coded;
  }

  if (status === 429) {
    return "throttled";
  }

  if (status >= 500) {
    return "server";
  }

  switch (intent) {
    case "book":
      if (status === 400) return "slotTaken";
      if (status === 403 || status === 404) return "closed";
      break;

    case "verify":
      if (status === 401) return "invalidCode";
      break;

    case "manage":
      if (status === 401 || status === 404) return "invalidLink";
      if (status === 400) return "slotTaken";
      break;

    case "read":
      if (status === 404) return "notFound";
      break;
  }

  return "generic";
}

async function request<TResult>(
  path: string,
  intent: Intent,
  init?: { method: "POST"; body: unknown },
  base = BASE,
): Promise<TResult> {
  let response: Response;

  try {
    response = await fetch(`${base}${path}`, {
      method: init?.method ?? "GET",
      headers: init
        ? { "content-type": "application/json", accept: "application/json" }
        : { accept: "application/json" },
      ...(init && { body: JSON.stringify(init.body) }),
    });
  } catch {
    throw new BookingError("network");
  }

  if (!response.ok) {
    throw new BookingError(
      failureFor(response.status, intent, await errorCode(response)),
      response.status,
    );
  }

  return (await response.json()) as TResult;
}

async function errorCode(response: Response): Promise<string | undefined> {
  try {
    const body = (await response.json()) as { message?: unknown };
    return typeof body.message === "string" ? body.message : undefined;
  } catch {
    return undefined;
  }
}

const encode = encodeURIComponent;

export const bookingApi = {
  clinic: (slug: string): Promise<PublicClinic> => request(`/${encode(slug)}`, "read"),

  doctors: (slug: string): Promise<PublicDoctor[]> => request(`/${encode(slug)}/doctors`, "read"),

  slots: (slug: string, doctorId: string, date: string): Promise<PublicSlots> =>
    request(`/${encode(slug)}/slots?doctorId=${encode(doctorId)}&date=${encode(date)}`, "read"),

  book: (
    slug: string,
    body: {
      firstName: string;
      lastName: string;
      phone: string;
      doctorId: string;
      startsAt: string;
      reason?: string;
    },
  ): Promise<BookingReceipt> => request(`/${encode(slug)}`, "book", { method: "POST", body }),

  bookForAccount: (slug: string, body: PortalBookingInput): Promise<PortalBookingReceipt> =>
    request(`/${encode(slug)}/bookings`, "book", { method: "POST", body }, PORTAL_BASE),

  requestUrgent: (
    slug: string,
    body: {
      firstName: string;
      lastName: string;
      phone: string;
      complaint: string;
      doctorId?: string;
    },
  ): Promise<UrgentRequestReceipt> =>
    request(`/${encode(slug)}/urgent-request`, "book", { method: "POST", body }),

  verifyOtp: (slug: string, token: string, code: string): Promise<ManagedBooking> =>
    request(`/${encode(slug)}/verify-otp`, "verify", { method: "POST", body: { token, code } }),

  skipOtp: (slug: string, token: string): Promise<BookingReceipt> =>
    request(`/${encode(slug)}/skip-otp`, "verify", { method: "POST", body: { token } }),

  managed: (token: string): Promise<ManagedBooking> =>
    request(`/manage/${encode(token)}`, "manage"),

  cancel: (token: string, reason?: string): Promise<ManagedBooking> =>
    request(`/manage/${encode(token)}/cancel`, "manage", {
      method: "POST",
      body: reason ? { reason } : {},
    }),

  reschedule: (token: string, startsAt: string): Promise<ManagedBooking> =>
    request(`/manage/${encode(token)}/reschedule`, "manage", {
      method: "POST",
      body: { startsAt },
    }),
};

export function failureKey(error: unknown): string {
  return `errors.${error instanceof BookingError ? error.failure : "generic"}`;
}
