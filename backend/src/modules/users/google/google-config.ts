import { ConfigService } from "@nestjs/config";
import { frontendOrigin } from "../frontend-origin";

/** Where every Google route lives under the public origin; the binding cookie is scoped to it. */
const DEFAULT_API_PREFIX = "api/v1";
const GOOGLE_ROUTES = "auth/google";

export interface GoogleOAuthConfig {
  readonly clientId: string;
  readonly clientSecret: string;
  /** The public origin of the app (FRONTEND_URL): the callback and the done page live there. */
  readonly publicOrigin: string;
  /** `/api/v1/auth/google`: the path the binding cookie is sent to and nowhere else. */
  readonly routesPath: string;
  readonly redirectUri: string;
}

const nonEmpty = (value: unknown): string | null =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : null;

const routesPathOf = (config: ConfigService): string => {
  const prefix = (
    nonEmpty(config.get<string>("API_PREFIX")) ?? DEFAULT_API_PREFIX
  ).replace(/^\/+|\/+$/g, "");
  return `/${prefix}/${GOOGLE_ROUTES}`;
};

/**
 * Google sign-in settings, or null while the feature is dormant: both the client id and the
 * secret must be set. Read on every request, so switching the keys on or off needs only a
 * restart with the new environment, never a code change. The redirect URI is built from
 * configuration only (FRONTEND_URL, behind which nginx serves the API), never from request
 * headers, so a forged Host cannot move the callback.
 */
export function googleOAuthConfig(
  config: ConfigService,
): GoogleOAuthConfig | null {
  const clientId = nonEmpty(config.get<string>("GOOGLE_OAUTH_CLIENT_ID"));
  const clientSecret = nonEmpty(
    config.get<string>("GOOGLE_OAUTH_CLIENT_SECRET"),
  );
  if (!clientId || !clientSecret) return null;
  const publicOrigin = frontendOrigin(config);
  const routesPath = routesPathOf(config);
  return {
    clientId,
    clientSecret,
    publicOrigin,
    routesPath,
    redirectUri: `${publicOrigin}${routesPath}/callback`,
  };
}
