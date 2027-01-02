import { Inject, Injectable, NotFoundException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { and, asc, eq, isNull } from "drizzle-orm";
import { localized } from "@clinic/shared";
import { type Env } from "@api/config/env.schema";
import { DATABASE, type Database } from "@api/database/database.module";
import { clinics, users } from "@api/database/schema";
import { SUPPORT_ENTRY_PATH } from "@api/modules/support/constants";
import { type HubClient, type HubUser } from "@api/modules/support/lib/hub-directory";

@Injectable()
export class HubDirectoryService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly config: ConfigService<Env, true>,
  ) {}

  async clients(): Promise<HubClient[]> {
    const rows = await this.db
      .select({
        id: clinics.id,
        name: clinics.name,
        slug: clinics.slug,
        appDomain: clinics.appDomain,
      })
      .from(clinics)
      .where(isNull(clinics.deletedAt))
      .orderBy(asc(clinics.slug));

    return rows.map(({ id, name, slug, appDomain }) => ({
      id,
      name: localized(name, "en") || slug,
      entryUrl: this.entryUrl(appDomain),
    }));
  }

  async users(clinicId: string): Promise<HubUser[]> {
    const rows = await this.db
      .select({ id: users.id, name: users.name, role: users.role })
      .from(users)
      .innerJoin(clinics, and(eq(clinics.id, users.clinicId), isNull(clinics.deletedAt)))
      .where(and(eq(users.clinicId, clinicId), isNull(users.deletedAt), eq(users.isActive, true)))
      .orderBy(asc(users.role), asc(users.createdAt));

    if (rows.length === 0) {
      throw new NotFoundException();
    }

    return rows.map(({ id, name, role }) => ({
      id,
      name: localized(name, "en"),
      role,
    }));
  }

  private entryUrl(appDomain: string | null): string {
    if (appDomain !== null) {
      return `https://${appDomain}${SUPPORT_ENTRY_PATH}`;
    }

    return this.config.get("SINGLE_CLINIC_HOST_FALLBACK", { infer: true })
      ? new URL(SUPPORT_ENTRY_PATH, this.config.get("PUBLIC_BASE_URL", { infer: true })).href
      : "";
  }
}
