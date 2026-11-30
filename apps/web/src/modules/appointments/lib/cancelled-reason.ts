import {
  APPOINTMENT_CANCELLATION,
  CLOSURE_CANCELLATION_PREFIX,
  TIME_OFF_CANCELLATION_PREFIX,
} from "@clinic/shared";

const CODED: Readonly<Record<string, string>> = {
  [APPOINTMENT_CANCELLATION.PATIENT_ARCHIVED]: "appointments.cancel.reasons.patientArchived",
  [APPOINTMENT_CANCELLATION.BOOKING_EXPIRED]: "appointments.cancel.reasons.bookingExpired",
  [APPOINTMENT_CANCELLATION.HOLD_EXPIRED]: "appointments.cancel.reasons.holdExpired",
  [APPOINTMENT_CANCELLATION.CANCELLED_BY_LINK]: "appointments.cancel.reasons.cancelledByLink",
};

export function cancelledReasonKey(reason: string): string | undefined {
  if (reason.startsWith(CLOSURE_CANCELLATION_PREFIX)) {
    return "appointments.cancel.reasons.closure";
  }

  if (reason.startsWith(TIME_OFF_CANCELLATION_PREFIX)) {
    return "appointments.cancel.reasons.timeOff";
  }

  return Object.hasOwn(CODED, reason) ? CODED[reason] : undefined;
}

export const cancelledReasonLabel = (reason: string, t: (key: string) => string): string => {
  const key = cancelledReasonKey(reason);

  return key ? t(key) : reason;
};
