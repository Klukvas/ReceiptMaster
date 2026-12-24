import { createHash, randomBytes } from "crypto";
import type { GoogleOAuthConfig } from "./google-config";

/** Hard-coded on purpose: the ID token is trusted without a signature check only from here. */
export const GOOGLE_TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
export const GOOGLE_AUTHORIZATION_ENDPOINT =
  "https://accounts.google.com/o/oauth2/v2/auth";

const TOKEN_REQUEST_TIMEOUT_MS = 5000;
const RANDOM_BYTES = 32;

/** 32 random bytes as base64url without padding: always 43 characters. */
export const RANDOM_VALUE_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export const newRandomValue = (): string =>
  randomBytes(RANDOM_BYTES).toString("base64url");

export const sha256Hex = (value: string): string =>
  createHash("sha256").update(value, "utf8").digest("hex");

/** RFC 7636 S256: base64url(SHA-256(verifier)). */
export const pkceChallengeOf = (verifier: string): string =>
  createHash("sha256").update(verifier, "ascii").digest("base64url");

export interface AuthorizationRequest {
  readonly state: string;
  readonly nonce: string;
  readonly codeVerifier: string;
}

/** The Google consent URL. Only `openid email`: the app needs nothing else of the account. */
export function googleAuthorizationUrl(
  config: GoogleOAuthConfig,
  request: AuthorizationRequest,
): string {
  const params = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: "code",
    scope: "openid email",
    state: request.state,
    nonce: request.nonce,
    code_challenge: pkceChallengeOf(request.codeVerifier),
    code_challenge_method: "S256",
    // Always ask which Google account: a shared browser must not sign in the wrong person.
    prompt: "select_account",
  });
  return `${GOOGLE_AUTHORIZATION_ENDPOINT}?${params.toString()}`;
}

/** The token request failed. Carries the phase and HTTP status only, never a response body. */
export class GoogleTokenExchangeError extends Error {
  constructor(phase: string) {
    super(`token_exchange ${phase}`);
    this.name = new.target.name;
  }
}

async function readIdToken(response: Response): Promise<string> {
  if (response.status !== 200)
    throw new GoogleTokenExchangeError(`status_${response.status}`);
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new GoogleTokenExchangeError("invalid_json");
  }
  const idToken = (body as { id_token?: unknown } | null)?.id_token;
  if (typeof idToken !== "string")
    throw new GoogleTokenExchangeError("no_id_token");
  return idToken;
}

/**
 * Redeems Google's authorization code for the ID token. Redirects are refused, so the
 * response can only come from the hard-coded endpoint; a slow Google fails after 5 s.
 */
export async function exchangeGoogleCode(
  config: GoogleOAuthConfig,
  code: string,
  codeVerifier: string,
): Promise<string> {
  let response: Response;
  try {
    response = await fetch(GOOGLE_TOKEN_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        code_verifier: codeVerifier,
        client_id: config.clientId,
        client_secret: config.clientSecret,
        redirect_uri: config.redirectUri,
      }).toString(),
      redirect: "error",
      signal: AbortSignal.timeout(TOKEN_REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    throw new GoogleTokenExchangeError(
      error instanceof Error ? `request_${error.name}` : "request",
    );
  }
  return readIdToken(response);
}
