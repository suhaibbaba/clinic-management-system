import { Body, Controller, Get, Put } from "@nestjs/common";
import { MESSAGE_SECRET_KINDS, USER_ROLE, type ClinicSecrets } from "@clinic/shared";
import { Capability } from "@api/common/decorators/capability.decorator";
import { CurrentUser } from "@api/common/decorators/current-user.decorator";
import { NotForSupport } from "@api/common/decorators/not-for-support.decorator";
import { Roles } from "@api/common/decorators/roles.decorator";
import { type AuthenticatedUser } from "@api/common/types/authenticated-user";
import { SecretsService } from "@api/modules/secrets/services/secrets.service";
import { UpdateSecretsDto } from "@api/modules/secrets/dto/secrets.dto";

@Controller("notifications/secrets")
@NotForSupport()
export class MessageSecretsController {
  constructor(private readonly secrets: SecretsService) {}

  @Get()
  @Roles(USER_ROLE.ADMIN)
  @Capability("message-secrets.status")
  status(@CurrentUser() actor: AuthenticatedUser): Promise<ClinicSecrets> {
    return this.secrets.status(actor.clinicId, MESSAGE_SECRET_KINDS);
  }

  @Put()
  @Roles(USER_ROLE.ADMIN)
  @Capability("message-secrets.update")
  update(
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: UpdateSecretsDto,
  ): Promise<ClinicSecrets> {
    return this.secrets.update(actor, body, MESSAGE_SECRET_KINDS);
  }
}
