import { Module } from "@nestjs/common";
import { AppConfigModule } from "@api/config/config.module";
import { DatabaseModule } from "@api/database/database.module";
import { MessageSecretsController } from "@api/modules/secrets/controllers/message-secrets.controller";
import { SecretsController } from "@api/modules/secrets/controllers/secrets.controller";
import { SecretsService } from "@api/modules/secrets/services/secrets.service";

@Module({
  imports: [DatabaseModule, AppConfigModule],
  controllers: [SecretsController, MessageSecretsController],
  providers: [SecretsService],
  exports: [SecretsService],
})
export class SecretsModule {}
