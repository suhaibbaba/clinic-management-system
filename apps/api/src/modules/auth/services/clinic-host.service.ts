import { Inject, Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { type Env } from "@api/config/env.schema";
import { and, eq, isNull } from "drizzle-orm";
import { DATABASE, type Database } from "@api/database/database.module";
import { clinics } from "@api/database/schema";
import { type RequestSite } from "@api/common/types/request-site";
import { STAFF_CLOSED_ENTRIES } from "@api/modules/auth/constants";
import { type ClinicAtHost, type SignInScope } from "@api/modules/auth/lib/clinic-host";

@Injectable()
export class ClinicHostService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly config: ConfigService<Env, true>,
  ) {}

  get singleClinicFallback(): boolean {
    return this.config.get("SINGLE_CLINIC_HOST_FALLBACK", { infer: true });
  }

  async clinicAt(host: string): Promise<ClinicAtHost | null> {
    const [clinic] = await this.db
      .select({ id: clinics.id, googleClientId: clinics.googleClientId })
      .from(clinics)
      .where(and(eq(clinics.appDomain, host), isNull(clinics.deletedAt)))
      .limit(1);

    return clinic ?? null;
  }

  async signInScope(site: RequestSite): Promise<SignInScope> {
    if (site.entry !== null && STAFF_CLOSED_ENTRIES.includes(site.entry)) {
      return { open: false, clinicId: null };
    }

    const clinic = await this.clinicAt(site.host);

    if (clinic) {
      return { open: true, clinicId: clinic.id };
    }

    return { open: this.singleClinicFallback, clinicId: null };
  }
}
