import {
  CanActivate,
  ExecutionContext,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Request } from "express";
import { GoogleOAuthConfig, googleOAuthConfig } from "./google-config";

/** Exactly what Nest answers for a route that does not exist (RoutesResolver). */
export const unknownRouteError = (
  request: Pick<Request, "method" | "originalUrl">,
): NotFoundException =>
  new NotFoundException(`Cannot ${request.method} ${request.originalUrl}`);

/** The settings, or the unknown-route 404 while Google sign-in is dormant. */
export function requireGoogleOAuth(
  config: ConfigService,
  request: Pick<Request, "method" | "originalUrl">,
): GoogleOAuthConfig {
  const oauth = googleOAuthConfig(config);
  if (!oauth) throw unknownRouteError(request);
  return oauth;
}

/**
 * Runs before every other guard of the Google routes: while the client id or secret is
 * missing, they answer like routes that do not exist, before the throttler counts the
 * request or anything touches Redis.
 */
@Injectable()
export class GoogleSignInEnabledGuard implements CanActivate {
  constructor(private readonly config: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    requireGoogleOAuth(
      this.config,
      context.switchToHttp().getRequest<Request>(),
    );
    return true;
  }
}
