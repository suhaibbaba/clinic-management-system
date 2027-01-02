import { Inject, Injectable } from "@nestjs/common";
import { desc, eq } from "drizzle-orm";
import { type SupportAccess } from "@clinic/shared";
import { type AuthenticatedUser } from "@api/common/types/authenticated-user";
import { DATABASE, type Database } from "@api/database/database.module";
import { supportSessions } from "@api/database/schema";
import { SUPPORT_SESSIONS_SHOWN } from "@api/modules/support/constants";

@Injectable()
export class SupportAccessService {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async get({ clinicId }: AuthenticatedUser): Promise<SupportAccess> {
    const sessions = await this.db
      .select()
      .from(supportSessions)
      .where(eq(supportSessions.clinicId, clinicId))
      .orderBy(desc(supportSessions.createdAt))
      .limit(SUPPORT_SESSIONS_SHOWN);
    const now = new Date();

    return {
      sessions: sessions.map((session) => ({
        id: session.id,
        by: session.enteredBy,
        userId: session.userId,
        mode: session.mode,
        reason: session.reason,
        startedAt: session.createdAt.toISOString(),
        endsAt: (session.endedAt ?? session.expiresAt).toISOString(),
        isLive: session.endedAt === null && session.expiresAt > now,
      })),
    };
  }
}
