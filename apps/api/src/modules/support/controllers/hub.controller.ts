import { Controller, Get, Param, UseGuards } from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import { Public } from "@api/common/decorators/public.decorator";
import { HubClientParamDto } from "@api/modules/support/dto/support.dto";
import { type HubClient, type HubUser } from "@api/modules/support/lib/hub-directory";
import { HubDirectoryService } from "@api/modules/support/services/hub-directory.service";
import { HubTokenGuard } from "@api/modules/support/services/hub-token.guard";

@Controller("hub")
@Public()
@UseGuards(HubTokenGuard)
@Throttle({ default: { limit: 60, ttl: 60_000 } })
export class HubController {
  constructor(private readonly directory: HubDirectoryService) {}

  @Get("clients")
  async clients(): Promise<{ clients: HubClient[] }> {
    return { clients: await this.directory.clients() };
  }

  @Get("clients/:id/users")
  async users(@Param() params: HubClientParamDto): Promise<{ users: HubUser[] }> {
    return { users: await this.directory.users(params.id) };
  }
}
