import {
  Injectable,
  NotFoundException,
  UnauthorizedException,
  type CanActivate,
  type ExecutionContext,
} from "@nestjs/common";
import { type FastifyRequest } from "fastify";
import { HubTrustService } from "@api/modules/support/services/hub-trust.service";

@Injectable()
export class HubTokenGuard implements CanActivate {
  constructor(private readonly hub: HubTrustService) {}

  canActivate(context: ExecutionContext): boolean {
    if (!this.hub.connected) {
      throw new NotFoundException();
    }

    const header = context.switchToHttp().getRequest<FastifyRequest>().headers.authorization;
    const token = /^Bearer (\S+)$/i.exec(header ?? "")?.[1];

    if (!token || !this.hub.acceptsApiToken(token)) {
      throw new UnauthorizedException();
    }

    return true;
  }
}
