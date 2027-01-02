import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { type Env } from "@api/config/env.schema";
import { HUB_API_TOKEN, HUB_ENTRY_TICKET } from "@api/modules/support/constants";
import {
  hubEntrySchema,
  readHubToken,
  type HubEntry,
  type HubTrust,
} from "@api/modules/support/lib/hub-token";

@Injectable()
export class HubTrustService {
  constructor(private readonly config: ConfigService<Env, true>) {}

  get connected(): boolean {
    return this.trust !== null;
  }

  acceptsApiToken(token: string): boolean {
    return this.trust !== null && readHubToken(token, HUB_API_TOKEN, this.trust) !== null;
  }

  entry(ticket: string): HubEntry | null {
    const entry = this.trust === null ? null : readHubToken(ticket, HUB_ENTRY_TICKET, this.trust);

    return hubEntrySchema.safeParse(entry).data ?? null;
  }

  private get trust(): HubTrust | null {
    const publicKey = this.config.get("HUB_PUBLIC_KEY", { infer: true });

    return publicKey === undefined
      ? null
      : {
          publicKey,
          issuer: this.config.get("HUB_ISSUER", { infer: true }),
          audience: this.config.get("HUB_PROJECT_ID", { infer: true }),
        };
  }
}
