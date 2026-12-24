import { timingSafeEqual } from "crypto";
import type { CookieOptions, Request, Response } from "express";
import type { GoogleOAuthConfig } from "./google-config";
import { RANDOM_VALUE_PATTERN, sha256Hex } from "./google-oauth-client";

export const BINDING_COOKIE = "rm_google_binding";
/** As long as the state it guards; a stale cookie matches nothing anyway. */
const BINDING_MAX_AGE_MS = 10 * 60 * 1000;

/**
 * HttpOnly (scripts never see it), SameSite=Lax (sent on the top-level GET back from Google
 * and on same-site requests, never on a cross-site POST) and scoped to the Google routes.
 * Secure whenever the public origin is https, which production enforces (env.schema.ts): the
 * repo sets no other cookie to copy a convention from, and a plain-http local setup would
 * otherwise drop the cookie and could never finish a sign-in.
 */
const cookieOptions = (config: GoogleOAuthConfig): CookieOptions => ({
  httpOnly: true,
  secure: config.publicOrigin.startsWith("https://"),
  sameSite: "lax",
  path: config.routesPath,
});

export function setBindingCookie(
  response: Response,
  config: GoogleOAuthConfig,
  value: string,
): void {
  response.cookie(BINDING_COOKIE, value, {
    ...cookieOptions(config),
    maxAge: BINDING_MAX_AGE_MS,
  });
}

export function clearBindingCookie(
  response: Response,
  config: GoogleOAuthConfig,
): void {
  response.clearCookie(BINDING_COOKIE, cookieOptions(config));
}

/**
 * The binding value the browser sent, or null. Parsed by hand from the Cookie header (the
 * app has no cookie parser); only a value of the exact generated shape is accepted.
 */
export function bindingCookieOf(
  request: Pick<Request, "headers">,
): string | null {
  const header = request.headers.cookie;
  if (typeof header !== "string") return null;
  for (const pair of header.split(";")) {
    const separator = pair.indexOf("=");
    if (separator < 0) continue;
    if (pair.slice(0, separator).trim() !== BINDING_COOKIE) continue;
    const value = pair.slice(separator + 1).trim();
    return RANDOM_VALUE_PATTERN.test(value) ? value : null;
  }
  return null;
}

/** Constant-time: the stored hash against the hash of the presented cookie, if any. */
export function bindingMatches(
  storedHash: string,
  presented: string | null,
): boolean {
  if (presented === null) return false;
  const expected = Buffer.from(storedHash, "utf8");
  const actual = Buffer.from(sha256Hex(presented), "utf8");
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
