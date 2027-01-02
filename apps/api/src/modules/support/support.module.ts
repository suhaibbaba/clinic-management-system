import { Module } from "@nestjs/common";
import { HubController } from "@api/modules/support/controllers/hub.controller";
import { SupportAccessController } from "@api/modules/support/controllers/support-access.controller";
import { HubDirectoryService } from "@api/modules/support/services/hub-directory.service";
import { HubTokenGuard } from "@api/modules/support/services/hub-token.guard";
import { HubTrustService } from "@api/modules/support/services/hub-trust.service";
import { SupportAccessService } from "@api/modules/support/services/support-access.service";
import { SupportSessionsService } from "@api/modules/support/services/support-sessions.service";

@Module({
  controllers: [HubController, SupportAccessController],
  providers: [
    HubTrustService,
    HubTokenGuard,
    HubDirectoryService,
    SupportAccessService,
    SupportSessionsService,
  ],
  exports: [SupportSessionsService],
})
export class SupportModule {}
