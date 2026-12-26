import {
  CONTACT_MESSAGE_STATUS,
  type ContactMessage,
  type LocalizedText,
  type SiteDocument,
} from "@clinic/shared";
import { type contactMessages, type siteContent } from "@api/database/schema";

export type SiteContentRow = typeof siteContent.$inferSelect;

export type ContactMessageRow = typeof contactMessages.$inferSelect;

export type HandlerRow = { name: LocalizedText } | null;

export function toContactMessage(row: ContactMessageRow, handler: HandlerRow): ContactMessage {
  return {
    id: row.id,
    name: row.name,
    phone: row.phone,
    email: row.email,
    topic: row.topic,
    message: row.message,
    status: row.handledAt ? CONTACT_MESSAGE_STATUS.HANDLED : CONTACT_MESSAGE_STATUS.OPEN,
    createdAt: row.createdAt.toISOString(),
    handledAt: row.handledAt?.toISOString() ?? null,
    handledBy: handler ? handler.name : null,
  };
}

export const sameDocument = (a: SiteDocument | null, b: SiteDocument | null): boolean =>
  JSON.stringify(a) === JSON.stringify(b);

export function siteHost(raw: string | undefined): string {
  return (raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/:\d+$/, "")
    .replace(/^www\./, "");
}
