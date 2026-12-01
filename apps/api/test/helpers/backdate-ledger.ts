import { sql } from "drizzle-orm";
import { type TestContext } from "@test/helpers/test-app";

export async function backdateLedger(
  context: TestContext,
  patientId: string,
  days: number,
): Promise<void> {
  await context.db.transaction(async (tx) => {
    await tx.execute(sql`set local session_replication_role = replica`);
    await tx.execute(
      sql`update charges set created_at = created_at - make_interval(days => ${days})
          where patient_id = ${patientId}`,
    );
    await tx.execute(
      sql`update payments set created_at = created_at - make_interval(days => ${days})
          where patient_id = ${patientId}`,
    );
  });
}
