import { Inject, Injectable, UnauthorizedException } from "@nestjs/common";
import { and, eq, isNull } from "drizzle-orm";
import { SUPPORT_ERROR } from "@clinic/shared";
import { inLiveClinic } from "@api/common/lib/live-clinic";
import { type SupportActor } from "@api/common/types/authenticated-user";
import { DATABASE, type Database } from "@api/database/database.module";
import { supportSessions, users } from "@api/database/schema";
import { HubTrustService } from "@api/modules/support/services/hub-trust.service";

@Injectable()
export class SupportSessionsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly hub: HubTrustService,
  ) {}

  async enter(
    ticket: string,
    clinicAtHost: string | null,
  ): Promise<{ readonly user: typeof users.$inferSelect; readonly support: SupportActor }> {
    const entry = this.hub.entry(ticket);

    if (!entry || (clinicAtHost !== null && clinicAtHost !== entry.client)) {
      throw new UnauthorizedException(SUPPORT_ERROR.TICKET_INVALID);
    }

    return this.db.transaction(async (tx) => {
      const [user] = await tx
        .select()
        .from(users)
        .where(
          and(
            eq(users.id, entry.user),
            eq(users.clinicId, entry.client),
            eq(users.isActive, true),
            isNull(users.deletedAt),
            inLiveClinic,
          ),
        )
        .limit(1);

      if (!user) {
        throw new UnauthorizedException(SUPPORT_ERROR.TICKET_INVALID);
      }

      const expiresAt = new Date(Date.now() + entry.minutes * 60_000);
      const [session] = await tx
        .insert(supportSessions)
        .values({
          id: entry.jti,
          clinicId: entry.client,
          userId: user.id,
          enteredBy: entry.sub,
          mode: entry.mode,
          reason: entry.reason,
          expiresAt,
        })
        .onConflictDoNothing()
        .returning({ id: supportSessions.id });

      if (!session) {
        throw new UnauthorizedException(SUPPORT_ERROR.TICKET_INVALID);
      }

      return {
        user,
        support: { sessionId: session.id, by: entry.sub, mode: entry.mode, expiresAt },
      };
    });
  }

  async end(sessionId: string): Promise<void> {
    await this.db
      .update(supportSessions)
      .set({ endedAt: new Date() })
      .where(and(eq(supportSessions.id, sessionId), isNull(supportSessions.endedAt)));
  }
}
