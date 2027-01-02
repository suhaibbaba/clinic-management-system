import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { JwtService } from "@nestjs/jwt";
import { and, eq, isNull } from "drizzle-orm";
import { type AccessTokenPayload } from "@api/common/types/authenticated-user";
import { type Env } from "@api/config/env.schema";
import { DATABASE, type Database } from "@api/database/database.module";
import { passkeys, refreshTokens, users } from "@api/database/schema";
import { forgetSessionState } from "@api/common/database/session-state";
import { UserRow, IssuedRefreshToken } from "@api/modules/auth/lib/token";
import { REFRESH_TOKEN_BYTES, SESSION_REFRESH_TTL_HOURS } from "@api/modules/auth/constants";

@Injectable()
export class TokenService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly jwtService: JwtService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  get accessTokenTtlSeconds(): number {
    return this.config.get("JWT_ACCESS_TTL_SECONDS", { infer: true });
  }

  async createAccessToken(
    user: Pick<UserRow, "id" | "clinicId" | "role">,
    supportSessionId: string | null = null,
  ): Promise<string> {
    const payload: AccessTokenPayload = {
      sub: user.id,
      clinicId: user.clinicId,
      role: user.role,
      ...(supportSessionId !== null && { support: supportSessionId }),
    };

    return this.jwtService.signAsync(payload, {
      secret: this.config.get("JWT_SECRET", { infer: true }),
      expiresIn: this.accessTokenTtlSeconds,
    });
  }

  digest(token: string): string {
    return createHash("sha256").update(token).digest("hex");
  }

  digestsMatch(left: string, right: string): boolean {
    const a = Buffer.from(left, "utf8");
    const b = Buffer.from(right, "utf8");
    return a.length === b.length && timingSafeEqual(a, b);
  }

  async issueRefreshToken(
    user: Pick<UserRow, "id" | "clinicId">,
    persistent: boolean,
    supportSessionId: string | null = null,
  ): Promise<IssuedRefreshToken> {
    const token = randomBytes(REFRESH_TOKEN_BYTES).toString("base64url");
    const lifetimeMs = persistent
      ? this.config.get("JWT_REFRESH_TTL_DAYS", { infer: true }) * 24 * 60 * 60 * 1000
      : SESSION_REFRESH_TTL_HOURS * 60 * 60 * 1000;
    const expiresAt = new Date(Date.now() + lifetimeMs);

    const [row] = await this.db
      .insert(refreshTokens)
      .values({
        clinicId: user.clinicId,
        userId: user.id,
        tokenHash: this.digest(token),
        expiresAt,
        persistent,
        supportSessionId,
        createdBy: user.id,
        updatedBy: user.id,
      })
      .returning({ id: refreshTokens.id });

    if (!row) {
      throw new Error("Failed to persist refresh token");
    }

    return { id: row.id, token };
  }

  async findByToken(token: string): Promise<typeof refreshTokens.$inferSelect | undefined> {
    const [row] = await this.db
      .select()
      .from(refreshTokens)
      .where(eq(refreshTokens.tokenHash, this.digest(token)))
      .limit(1);

    return row;
  }

  async revoke(id: string): Promise<boolean> {
    const claimed = await this.db
      .update(refreshTokens)
      .set({ revokedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(refreshTokens.id, id), isNull(refreshTokens.revokedAt)))
      .returning({ id: refreshTokens.id });

    return claimed.length === 1;
  }

  async linkReplacement(id: string, replacedByTokenId: string): Promise<void> {
    await this.db
      .update(refreshTokens)
      .set({ replacedByTokenId, updatedAt: new Date() })
      .where(eq(refreshTokens.id, id));
  }

  async revokeAllForUser(userId: string): Promise<void> {
    await this.db
      .update(refreshTokens)
      .set({ revokedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(refreshTokens.userId, userId), isNull(refreshTokens.revokedAt)));
  }

  async revokeCredentialsOfUser(userId: string): Promise<void> {
    await this.revokeAllForUser(userId);
    await this.db.delete(passkeys).where(eq(passkeys.userId, userId));
    await this.db.update(users).set({ sessionsValidFrom: new Date() }).where(eq(users.id, userId));
    forgetSessionState(userId);
  }
}
