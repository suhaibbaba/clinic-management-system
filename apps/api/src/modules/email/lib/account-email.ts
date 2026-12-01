import {
  fillPlaceholders,
  type AccountEmailMessage,
  type LanguageCode,
  type PersonName,
} from "@clinic/shared";
import { createHash } from "node:crypto";

export type AccountEmailPurpose = "activate" | "reset";

export interface AccountEmailRecipient {
  readonly email: string;
  readonly name: PersonName;
}

export interface ClinicLetterhead {
  readonly clinicId: string;
  readonly appDomain: string | null;
  readonly emailFrom: string | null;
  readonly name: PersonName;
  readonly logoKey: string | null;
  readonly email: string | null;
  readonly language: LanguageCode;
}

export interface IssuedToken {
  readonly token: string;
  readonly tokenHash: string;
  readonly expiresAt: Date;
}

export const hashToken = (token: string): string =>
  createHash("sha256").update(token).digest("hex");

export function filled(
  message: AccountEmailMessage,
  vars: Readonly<Record<string, string | number>>,
): AccountEmailMessage {
  return Object.fromEntries(
    Object.entries(message).map(([field, text]) => [field, fillPlaceholders(String(text), vars)]),
  ) as unknown as AccountEmailMessage;
}
