import { Inject, Injectable, Logger, UnauthorizedException } from "@nestjs/common";
import { LoginThrottleService } from "@api/modules/auth/services/login-throttle.service";
import { LoginCodeService } from "@api/modules/auth/services/login-code.service";
import { PasskeyService } from "@api/modules/auth/services/passkey.service";
import { and, eq, isNull, sql } from "drizzle-orm";
import {
  AUTH_ERROR,
  SUPPORT_ERROR,
  DEFAULT_PHONE_COUNTRY,
  clinicLocale,
  isLanguageCode,
  nationalPhoneDigits,
  type AuthenticatedUserProfile,
  type IssuedSession,
  type LoginInput,
  type LoginResponse,
  type SessionClinic,
  type UserRole,
  type VerifyLoginCodeInput,
  type VerifyPasskeyLoginInput,
} from "@clinic/shared";
import { PasswordService } from "@api/modules/auth/services/password.service";
import { TokenService } from "@api/modules/auth/services/token.service";
import { type AuthenticatedUser } from "@api/common/types/authenticated-user";
import { DATABASE, type Database } from "@api/database/database.module";
import { PermissionsService } from "@api/modules/permissions/services/permissions.service";
import { StorageService } from "@api/modules/storage/services/storage.service";
import { clinics, specialties, users } from "@api/database/schema";
import {
  INVALID_CREDENTIALS,
  PHONE_MIN_DIGITS,
  REFRESH_REUSE_GRACE_MS,
} from "@api/modules/auth/constants";
import { signInIdentifiers, UserRow } from "@api/modules/auth/lib/auth";
import { type RotatedRefreshToken, type StoredRefreshToken } from "@api/modules/auth/lib/token";
import { typedPhoneMatches } from "@api/common/lib/phone";
import { inLiveClinic } from "@api/common/lib/live-clinic";
import { type RequestSite } from "@api/common/types/request-site";
import { inSignInClinic, onlyMatch } from "@api/common/lib/sign-in-scope";
import { liveSupportSession } from "@api/common/database/support-state";
import { type SupportActor } from "@api/common/types/authenticated-user";
import { SupportSessionsService } from "@api/modules/support/services/support-sessions.service";
import { ClinicHostService } from "@api/modules/auth/services/clinic-host.service";

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  private decoyHash: string | null = null;
  private readonly rotations = new Map<
    string,
    { readonly rotated: Promise<RotatedRefreshToken>; readonly at: number }
  >();

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly passwordService: PasswordService,
    private readonly tokenService: TokenService,
    private readonly storage: StorageService,
    private readonly permissions: PermissionsService,
    private readonly loginThrottle: LoginThrottleService,
    private readonly loginCodes: LoginCodeService,
    private readonly passkeys: PasskeyService,
    private readonly hosts: ClinicHostService,
    private readonly support: SupportSessionsService,
  ) {}

  async login(input: LoginInput, site: RequestSite): Promise<LoginResponse & IssuedSession> {
    const scope = await this.hosts.signInScope(site);

    if (!scope.open) {
      throw new UnauthorizedException(INVALID_CREDENTIALS);
    }

    await this.loginThrottle.assertOpen(input.identifier, scope.clinicId);

    const user = await this.findByIdentifier(input.identifier, scope.clinicId);
    const refuse = async (): Promise<never> => {
      await this.loginThrottle.recordFailure(input.identifier, scope.clinicId);
      throw new UnauthorizedException(INVALID_CREDENTIALS);
    };

    if (!user || user.passwordHash === null) {
      await this.burnTiming(input.password);
      return refuse();
    }

    const passwordMatches = await this.passwordService.verify(user.passwordHash, input.password);

    if (!passwordMatches || !user.isActive) {
      return refuse();
    }

    await this.loginThrottle.clear(input.identifier, scope.clinicId);

    return this.startSession(user, input.rememberMe ?? true);
  }

  async loginWithCode(
    input: VerifyLoginCodeInput,
    site: RequestSite,
  ): Promise<LoginResponse & IssuedSession> {
    const scope = await this.hosts.signInScope(site);

    if (!scope.open) {
      throw new UnauthorizedException(AUTH_ERROR.CODE_INVALID);
    }

    await this.loginThrottle.assertOpen(input.email, scope.clinicId);

    const user = await this.loginCodes.consume(input.email, input.code, scope.clinicId);

    if (!user?.isActive) {
      await this.loginThrottle.recordFailure(input.email, scope.clinicId);
      throw new UnauthorizedException(AUTH_ERROR.CODE_INVALID);
    }

    await this.loginThrottle.clear(input.email, scope.clinicId);

    return this.startSession(user, input.rememberMe ?? true);
  }

  async loginWithPasskey(
    input: VerifyPasskeyLoginInput,
    site: RequestSite,
  ): Promise<LoginResponse & IssuedSession> {
    const attempt = await this.passkeys.authenticate(input, site);

    if (!attempt) {
      throw new UnauthorizedException(AUTH_ERROR.PASSKEY_INVALID);
    }

    const { user, clinicId } = attempt;
    const identifiers = signInIdentifiers(user);

    for (const identifier of identifiers) {
      await this.loginThrottle.assertOpen(identifier, clinicId);
    }

    if (!attempt.verified || !user.isActive) {
      for (const identifier of identifiers) {
        await this.loginThrottle.recordFailure(identifier, clinicId);
      }
      throw new UnauthorizedException(AUTH_ERROR.PASSKEY_INVALID);
    }

    return this.startSession(user, input.rememberMe ?? true);
  }

  async loginWithGoogle(
    email: string,
    persistent: boolean,
    clinicId: string | null,
  ): Promise<LoginResponse & IssuedSession> {
    const user = onlyMatch(
      await this.db
        .select()
        .from(users)
        .where(
          and(
            isNull(users.deletedAt),
            inLiveClinic,
            eq(sql`lower(${users.email})`, email.toLowerCase()),
            inSignInClinic(clinicId),
          ),
        )
        .limit(2),
    );

    if (!user?.isActive) {
      throw new UnauthorizedException(AUTH_ERROR.GOOGLE_NO_ACCOUNT);
    }

    return this.startSession(user, persistent);
  }

  async loginWithSupport(
    ticket: string,
    site: RequestSite,
  ): Promise<LoginResponse & IssuedSession> {
    const scope = await this.hosts.signInScope(site);

    if (!scope.open) {
      throw new UnauthorizedException(SUPPORT_ERROR.TICKET_INVALID);
    }

    const { user, support } = await this.support.enter(ticket, scope.clinicId);
    const issued = await this.tokenService.issueRefreshToken(user, false, support.sessionId);

    return {
      accessToken: await this.tokenService.createAccessToken(user, support.sessionId),
      refreshToken: issued.token,
      persistent: false,
      expiresIn: this.tokenService.accessTokenTtlSeconds,
      user: await this.toProfile(user, support),
    };
  }

  async refresh(presentedToken: string): Promise<IssuedSession> {
    const stored = await this.tokenService.findByToken(presentedToken);

    if (!stored) {
      throw new UnauthorizedException("Invalid refresh token");
    }

    this.forgetSettledRotations();

    const earlier = this.rotations.get(stored.id);

    if (earlier) {
      return this.reuseRotation(stored.persistent, await earlier.rotated);
    }

    if (stored.revokedAt) {
      if (Date.now() - stored.revokedAt.getTime() < REFRESH_REUSE_GRACE_MS) {
        throw new UnauthorizedException("Invalid refresh token");
      }

      if (stored.supportSessionId !== null) {
        await this.support.end(stored.supportSessionId);
        throw new UnauthorizedException("Invalid refresh token");
      }

      this.logger.warn(`Refresh token reuse detected for user ${stored.userId}; revoking session`);
      await this.tokenService.revokeAllForUser(stored.userId);
      throw new UnauthorizedException("Invalid refresh token");
    }

    if (stored.expiresAt.getTime() <= Date.now()) {
      throw new UnauthorizedException("Invalid refresh token");
    }

    if (
      stored.supportSessionId !== null &&
      !(await liveSupportSession(this.db, stored.supportSessionId, stored.userId))
    ) {
      throw new UnauthorizedException("Invalid refresh token");
    }

    const rotated = this.rotate(stored);

    this.rotations.set(stored.id, { rotated, at: Date.now() });

    const { user, token } = await rotated;

    return {
      accessToken: await this.tokenService.createAccessToken(user, stored.supportSessionId),
      refreshToken: token,
      persistent: stored.persistent,
      expiresIn: this.tokenService.accessTokenTtlSeconds,
    };
  }

  private async rotate(stored: StoredRefreshToken): Promise<RotatedRefreshToken> {
    const user = await this.findActiveById(stored.userId);

    if (!user) {
      await this.tokenService.revokeAllForUser(stored.userId);
      throw new UnauthorizedException("Invalid refresh token");
    }

    if (!(await this.tokenService.revoke(stored.id))) {
      throw new UnauthorizedException("Invalid refresh token");
    }

    const issued = await this.tokenService.issueRefreshToken(
      user,
      stored.persistent,
      stored.supportSessionId,
    );
    await this.tokenService.linkReplacement(stored.id, issued.id);

    return { user, token: issued.token };
  }

  private async reuseRotation(
    persistent: boolean,
    rotated: RotatedRefreshToken,
  ): Promise<IssuedSession> {
    const successor = await this.tokenService.findByToken(rotated.token);
    const user = await this.findActiveById(rotated.user.id);

    if (!successor || successor.revokedAt || !user) {
      throw new UnauthorizedException("Invalid refresh token");
    }

    return {
      accessToken: await this.tokenService.createAccessToken(user, successor.supportSessionId),
      refreshToken: rotated.token,
      persistent,
      expiresIn: this.tokenService.accessTokenTtlSeconds,
    };
  }

  private forgetSettledRotations(): void {
    const cutoff = Date.now() - REFRESH_REUSE_GRACE_MS;

    for (const [id, entry] of this.rotations) {
      if (entry.at < cutoff) {
        this.rotations.delete(id);
      }
    }
  }

  async logout(presentedToken: string): Promise<void> {
    const stored = await this.tokenService.findByToken(presentedToken);

    if (stored && !stored.revokedAt) {
      await this.tokenService.revoke(stored.id);
    }

    if (stored?.supportSessionId) {
      await this.support.end(stored.supportSessionId);
    }
  }

  async getProfile(actor: AuthenticatedUser): Promise<AuthenticatedUserProfile> {
    const user = await this.findActiveById(actor.id);

    if (!user) {
      throw new UnauthorizedException("Account is no longer available");
    }

    return this.toProfile(user, actor.support);
  }

  private async startSession(
    user: UserRow,
    persistent: boolean,
  ): Promise<LoginResponse & IssuedSession> {
    await this.db.update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, user.id));

    const tokens = await this.issueTokens(user, persistent);

    return { ...tokens, user: await this.toProfile(user) };
  }

  private async issueTokens(user: UserRow, persistent: boolean): Promise<IssuedSession> {
    const issued = await this.tokenService.issueRefreshToken(user, persistent);

    return {
      accessToken: await this.tokenService.createAccessToken(user),
      refreshToken: issued.token,
      persistent,
      expiresIn: this.tokenService.accessTokenTtlSeconds,
    };
  }

  private async findByIdentifier(
    identifier: string,
    clinicId: string | null,
  ): Promise<UserRow | undefined> {
    const trimmed = identifier.trim();

    if (trimmed.includes("@")) {
      return onlyMatch(
        await this.db
          .select()
          .from(users)
          .where(
            and(
              isNull(users.deletedAt),
              inLiveClinic,
              eq(sql`lower(${users.email})`, trimmed.toLowerCase()),
              inSignInClinic(clinicId),
            ),
          )
          .limit(2),
      );
    }

    const national = nationalPhoneDigits(trimmed);

    if (national.length < PHONE_MIN_DIGITS) {
      return undefined;
    }

    const matches = await this.db
      .select()
      .from(users)
      .where(
        and(
          isNull(users.deletedAt),
          inLiveClinic,
          typedPhoneMatches(users.phone, trimmed),
          inSignInClinic(clinicId),
        ),
      )
      .limit(2);

    return onlyMatch(matches);
  }

  private async findActiveById(id: string): Promise<UserRow | undefined> {
    const [user] = await this.db
      .select()
      .from(users)
      .where(and(eq(users.id, id), isNull(users.deletedAt), inLiveClinic, eq(users.isActive, true)))
      .limit(1);

    return user;
  }

  private async burnTiming(password: string): Promise<void> {
    this.decoyHash ??= await this.passwordService.hash("decoy-password-for-timing");
    await this.passwordService.verify(this.decoyHash, password);
  }

  private async toProfile(
    user: UserRow,
    support?: SupportActor,
  ): Promise<AuthenticatedUserProfile> {
    return {
      id: user.id,
      clinicId: user.clinicId,
      clinic: await this.sessionClinic(user.clinicId),
      name: user.name,
      firstName: user.firstName,
      lastName: user.lastName,
      phone: user.phone,
      email: user.email,
      role: user.role,
      isActive: user.isActive,
      photoUrl: user.photoKey ? (await this.storage.createDownloadUrl(user.photoKey)).url : null,
      language: isLanguageCode(user.language) ? user.language : null,
      capabilities: await this.allowedCapabilities(user.clinicId, user.role),
      support: support
        ? { by: support.by, mode: support.mode, expiresAt: support.expiresAt.toISOString() }
        : null,
    };
  }

  private async allowedCapabilities(clinicId: string, role: UserRole): Promise<string[]> {
    const matrix = await this.permissions.matrix(clinicId, role);

    return Object.entries(matrix)
      .filter(([, allowed]) => allowed)
      .map(([capability]) => capability);
  }

  private async sessionClinic(clinicId: string): Promise<SessionClinic> {
    const [[row], chartTypes] = await Promise.all([
      this.db
        .select({
          name: clinics.name,
          logoKey: clinics.logoKey,
          country: clinics.country,
          currency: clinics.currency,
          settings: clinics.settings,
        })
        .from(clinics)
        .where(and(eq(clinics.id, clinicId), isNull(clinics.deletedAt)))
        .limit(1),
      this.db
        .selectDistinct({ chartType: specialties.chartType })
        .from(specialties)
        .where(
          and(
            eq(specialties.clinicId, clinicId),
            eq(specialties.isActive, true),
            isNull(specialties.deletedAt),
          ),
        ),
    ]);

    if (!row) {
      return {
        name: {},
        logoUrl: null,
        chartTypes: [],
        country: DEFAULT_PHONE_COUNTRY,
        locale: clinicLocale({ country: DEFAULT_PHONE_COUNTRY }),
      };
    }

    return {
      name: row.name,
      logoUrl: row.logoKey ? (await this.storage.createBrandingUrl(row.logoKey)).url : null,
      chartTypes: chartTypes.map((specialty) => specialty.chartType),
      country: row.country,
      locale: clinicLocale(row),
    };
  }
}
