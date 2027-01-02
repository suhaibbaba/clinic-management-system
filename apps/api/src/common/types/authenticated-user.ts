import type { SupportMode, UserRole } from "@clinic/shared";

export interface SupportActor {
  readonly sessionId: string;
  readonly by: string;
  readonly mode: SupportMode;
  readonly expiresAt: Date;
}

export interface AuthenticatedUser {
  readonly id: string;
  readonly clinicId: string;
  readonly role: UserRole;
  readonly support?: SupportActor;
}

export interface AccessTokenPayload {
  readonly sub: string;
  readonly clinicId: string;
  readonly role: UserRole;
  readonly support?: string;
  readonly iat?: number;
}

export interface RequestWithUser {
  user?: AuthenticatedUser;
  params?: Record<string, string>;
  headers: Record<string, string | string[] | undefined>;
}
