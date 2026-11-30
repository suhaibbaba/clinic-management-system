import { type DocumentStrings } from "@api/modules/billing/pdf/document-strings";
import {
  type NotificationTemplate,
  type NotificationChannel,
  type NotificationVars,
  NOTIFICATION_STATUS,
} from "@clinic/shared";

export interface SendNotification {
  readonly clinicId: string;
  readonly to: string | null;
  readonly template: NotificationTemplate;
  readonly vars: NotificationVars;
  readonly channel?: NotificationChannel | undefined;
  readonly appointmentId?: string | undefined;
  readonly scheduledFor?: Date | undefined;
}

export interface AddressedNotification extends SendNotification {
  readonly to: string;
}

export interface SendResult {
  readonly id: string;
  readonly status: (typeof NOTIFICATION_STATUS)[keyof typeof NOTIFICATION_STATUS];
  readonly body: string;
}

export type DocumentKind = Exclude<keyof DocumentStrings, "common">;

export interface SendDocument {
  readonly clinicId: string;
  readonly to: string;
  readonly kind: DocumentKind;
  readonly pdf: Buffer;
  readonly message?: string | undefined;
}
