import { NOTIFICATION_TEMPLATE, type NotificationTemplate } from "@clinic/shared";

export const PREFIX = "v1";

export const OTP_TTL_SECONDS = 5 * 60;

export const OTP_MAX_ATTEMPTS = 3;

export const MESSAGES_PER_PHONE_PER_HOUR = 5;

export const CODE_TEMPLATES: readonly NotificationTemplate[] = [
  NOTIFICATION_TEMPLATE.BOOKING_OTP,
  NOTIFICATION_TEMPLATE.URGENT_RECEIVED,
];
