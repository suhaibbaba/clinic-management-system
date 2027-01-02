import { Controller, Get } from "@nestjs/common";
import { USER_ROLE, type SupportAccess } from "@clinic/shared";
import { CurrentUser } from "@api/common/decorators/current-user.decorator";
import { Roles } from "@api/common/decorators/roles.decorator";
import { type AuthenticatedUser } from "@api/common/types/authenticated-user";
import { SupportAccessService } from "@api/modules/support/services/support-access.service";

@Controller("support-access")
@Roles(USER_ROLE.ADMIN)
export class SupportAccessController {
  constructor(private readonly access: SupportAccessService) {}

  @Get()
  get(@CurrentUser() actor: AuthenticatedUser): Promise<SupportAccess> {
    return this.access.get(actor);
  }
}
