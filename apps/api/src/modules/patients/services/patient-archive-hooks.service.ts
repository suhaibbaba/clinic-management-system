import { Injectable } from "@nestjs/common";
import { type AuthenticatedUser } from "@api/common/types/authenticated-user";
import { type DatabaseExecutor } from "@api/database/database.module";
import { type PatientArchiveHook } from "@api/common/types/patient-archive-hook";

@Injectable()
export class PatientArchiveHooks {
  private readonly hooks: PatientArchiveHook[] = [];

  register(hook: PatientArchiveHook): void {
    this.hooks.push(hook);
  }

  async run(actor: AuthenticatedUser, patientId: string, tx: DatabaseExecutor): Promise<void> {
    for (const hook of this.hooks) {
      await hook(actor, patientId, tx);
    }
  }
}
