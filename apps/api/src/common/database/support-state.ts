import { and, eq, gt, isNull } from "drizzle-orm";
import { type SupportActor } from "@api/common/types/authenticated-user";
import { type Database } from "@api/database/database.module";
import { supportSessions } from "@api/database/schema";

export async function liveSupportSession(
  db: Database,
  sessionId: string,
  userId: string,
): Promise<SupportActor | null> {
  const [row] = await db
    .select({
      sessionId: supportSessions.id,
      by: supportSessions.enteredBy,
      mode: supportSessions.mode,
      expiresAt: supportSessions.expiresAt,
    })
    .from(supportSessions)
    .where(
      and(
        eq(supportSessions.id, sessionId),
        eq(supportSessions.userId, userId),
        isNull(supportSessions.endedAt),
        gt(supportSessions.expiresAt, new Date()),
      ),
    )
    .limit(1);

  return row ?? null;
}
