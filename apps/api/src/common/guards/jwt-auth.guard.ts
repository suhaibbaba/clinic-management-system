import {
  Inject,
  Injectable,
  UnauthorizedException,
  type CanActivate,
  type ExecutionContext,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Reflector } from "@nestjs/core";
import { JwtService } from "@nestjs/jwt";
import { IS_PUBLIC_KEY } from "@api/common/decorators/public.decorator";
import type { AccessTokenPayload, RequestWithUser } from "@api/common/types/authenticated-user";
import type { Env } from "@api/config/env.schema";
import { DATABASE, type Database } from "@api/database/database.module";
import { sessionState } from "@api/common/database/session-state";
import { liveSupportSession } from "@api/common/database/support-state";
import { markSupport } from "@api/common/lib/support-context";

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwtService: JwtService,
    private readonly config: ConfigService<Env, true>,
    @Inject(DATABASE) private readonly db: Database,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (isPublic) {
      return true;
    }

    const request = context.switchToHttp().getRequest<RequestWithUser>();
    const token = extractBearerToken(request);

    if (!token) {
      throw new UnauthorizedException("Missing access token");
    }

    let payload: AccessTokenPayload;
    try {
      payload = await this.jwtService.verifyAsync<AccessTokenPayload>(token, {
        secret: this.config.get("JWT_SECRET", { infer: true }),
        algorithms: ["HS256"],
      });
    } catch {
      throw new UnauthorizedException("Invalid or expired access token");
    }

    const current = await sessionState(this.db, payload.sub);

    if (
      !current?.isActive ||
      current.role !== payload.role ||
      current.clinicId !== payload.clinicId ||
      issuedBefore(payload, current.sessionsValidFrom)
    ) {
      throw new UnauthorizedException("Account is no longer available");
    }

    const support =
      payload.support === undefined
        ? undefined
        : await liveSupportSession(this.db, payload.support, payload.sub);

    if (support === null) {
      throw new UnauthorizedException("The support session has ended");
    }

    if (support) {
      markSupport(support.sessionId);
    }

    request.user = {
      id: payload.sub,
      clinicId: payload.clinicId,
      role: payload.role,
      ...(support && { support }),
    };

    return true;
  }
}

function issuedBefore(payload: AccessTokenPayload, validFrom: Date | null): boolean {
  return validFrom !== null && (payload.iat ?? 0) < Math.floor(validFrom.getTime() / 1000);
}

function extractBearerToken(request: RequestWithUser): string | null {
  const header = request.headers["authorization"];
  const value = Array.isArray(header) ? header[0] : header;

  if (!value) {
    return null;
  }

  const [scheme, token] = value.split(" ");
  return scheme?.toLowerCase() === "bearer" && token ? token : null;
}
