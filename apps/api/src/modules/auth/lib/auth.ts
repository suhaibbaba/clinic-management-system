import { users } from "@api/database/schema";

export type UserRow = typeof users.$inferSelect;

export interface PasskeyAttempt {
  readonly user: UserRow;
  readonly clinicId: string | null;
  readonly verified: boolean;
}

export function signInIdentifiers(user: Pick<UserRow, "phone" | "email">): string[] {
  return user.email ? [user.phone, user.email] : [user.phone];
}
