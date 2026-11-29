import { type refreshTokens, type users } from "@api/database/schema";

export type UserRow = typeof users.$inferSelect;

export interface IssuedRefreshToken {
  readonly id: string;
  readonly token: string;
}

export type StoredRefreshToken = typeof refreshTokens.$inferSelect;

export interface RotatedRefreshToken {
  readonly user: { readonly id: string; readonly clinicId: string; readonly role: UserRow["role"] };
  readonly token: string;
}
