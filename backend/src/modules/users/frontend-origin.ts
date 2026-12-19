import { ConfigService } from "@nestjs/config";

const DEFAULT_FRONTEND_URL = "http://localhost:5173";

/**
 * Where links in account emails point. Read from configuration only, never from request
 * headers, so a forged Host or Origin cannot send a reset link to someone else's site.
 * Production refuses to boot without a bare https origin (env.schema.ts).
 */
export const frontendOrigin = (config: ConfigService): string =>
  (config.get<string>("FRONTEND_URL") ?? DEFAULT_FRONTEND_URL).replace(
    /\/+$/,
    "",
  );
