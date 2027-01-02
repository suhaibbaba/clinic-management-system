import { z } from "zod";
import { SUPPORT_MODES } from "@shared/enums";

export const SUPPORT_TICKET_MAX_LENGTH = 4096;

export const enterSupportSchema = z.object({
  ticket: z.string().min(1).max(SUPPORT_TICKET_MAX_LENGTH),
});
export type EnterSupportInput = z.infer<typeof enterSupportSchema>;

export const activeSupportSchema = z.object({
  by: z.string(),
  mode: z.enum(SUPPORT_MODES),
  expiresAt: z.iso.datetime(),
});
export type ActiveSupport = z.infer<typeof activeSupportSchema>;

export const supportSessionSchema = z.object({
  id: z.uuid(),
  by: z.string(),
  userId: z.uuid(),
  mode: z.enum(SUPPORT_MODES),
  reason: z.string(),
  startedAt: z.iso.datetime(),
  endsAt: z.iso.datetime(),
  isLive: z.boolean(),
});
export type SupportSession = z.infer<typeof supportSessionSchema>;

export const supportAccessSchema = z.object({
  sessions: z.array(supportSessionSchema),
});
export type SupportAccess = z.infer<typeof supportAccessSchema>;
