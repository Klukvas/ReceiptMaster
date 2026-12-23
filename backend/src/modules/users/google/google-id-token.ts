import { timingSafeEqual } from "crypto";

/** Both spellings Google documents for the `iss` claim. */
export const GOOGLE_ISSUERS: ReadonlySet<string> = new Set([
  "https://accounts.google.com",
  "accounts.google.com",
]);

const MAX_ID_TOKEN_LENGTH = 8192;
const MAX_SUB_LENGTH = 255;
const MAX_EMAIL_LENGTH = 254;

/** What the app keeps of a Google identity; the account is keyed on `sub` alone. */
export interface GoogleIdentity {
  readonly sub: string;
  readonly email: string;
  readonly emailVerified: boolean;
}

export interface IdTokenExpectations {
  readonly clientId: string;
  readonly nonce: string;
  readonly nowSeconds: number;
}

/** A rejected ID token. The message names the failed check only, never a claim value. */
export class GoogleIdTokenError extends Error {
  constructor(check: string) {
    super(`id_token ${check}`);
    this.name = new.target.name;
  }
}

function decodePayload(idToken: unknown): Record<string, unknown> {
  if (typeof idToken !== "string" || idToken.length > MAX_ID_TOKEN_LENGTH)
    throw new GoogleIdTokenError("malformed");
  const parts = idToken.split(".");
  if (parts.length !== 3) throw new GoogleIdTokenError("malformed");
  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
  } catch {
    throw new GoogleIdTokenError("malformed");
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload))
    throw new GoogleIdTokenError("malformed");
  return payload as Record<string, unknown>;
}

const sameText = (left: string, right: string): boolean => {
  const a = Buffer.from(left, "utf8");
  const b = Buffer.from(right, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
};

/** `aud` is a string for Google, but OIDC allows an array: then it must hold only our client. */
const isAudience = (aud: unknown, clientId: string): boolean =>
  typeof aud === "string"
    ? aud === clientId
    : Array.isArray(aud) && aud.length === 1 && aud[0] === clientId;

function checkClaims(
  claims: Record<string, unknown>,
  expected: IdTokenExpectations,
): void {
  if (typeof claims.iss !== "string" || !GOOGLE_ISSUERS.has(claims.iss))
    throw new GoogleIdTokenError("iss");
  if (!isAudience(claims.aud, expected.clientId))
    throw new GoogleIdTokenError("aud");
  if (typeof claims.exp !== "number" || claims.exp <= expected.nowSeconds)
    throw new GoogleIdTokenError("exp");
  if (
    typeof claims.nonce !== "string" ||
    !sameText(claims.nonce, expected.nonce)
  )
    throw new GoogleIdTokenError("nonce");
  if (
    typeof claims.sub !== "string" ||
    claims.sub.trim() === "" ||
    claims.sub.length > MAX_SUB_LENGTH
  )
    throw new GoogleIdTokenError("sub");
  if (
    typeof claims.email !== "string" ||
    claims.email.length > MAX_EMAIL_LENGTH ||
    !claims.email.includes("@")
  )
    throw new GoogleIdTokenError("email");
}

/**
 * The identity in an ID token taken straight from Google's token endpoint over TLS.
 *
 * The signature is deliberately not checked: OpenID Connect Core 1.0 §3.1.3.7 (6) allows TLS
 * server validation of the token endpoint to stand in for it when the client receives the
 * token directly from that endpoint. That holds only because `exchangeGoogleCode` posts to the
 * hard-coded Google URL and this function is never fed a token from anywhere else (a browser,
 * a query string, a stored value). Every other claim check still runs.
 */
export function identityFromIdToken(
  idToken: unknown,
  expected: IdTokenExpectations,
): GoogleIdentity {
  const claims = decodePayload(idToken);
  checkClaims(claims, expected);
  return {
    sub: claims.sub as string,
    email: claims.email as string,
    // Google sends a boolean; older tokens carried the string "true".
    emailVerified:
      claims.email_verified === true || claims.email_verified === "true",
  };
}
