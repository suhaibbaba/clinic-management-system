import { type AuthenticatedUser } from "@api/common/types/authenticated-user";
import { type DatabaseExecutor } from "@api/database/database.module";

export type PatientArchiveHook = (
  actor: AuthenticatedUser,
  patientId: string,
  tx: DatabaseExecutor,
) => Promise<void>;
