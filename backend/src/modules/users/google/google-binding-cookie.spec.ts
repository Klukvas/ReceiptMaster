import { ConfigService } from "@nestjs/config";
import {
  BINDING_COOKIE,
  bindingCookieOf,
  bindingMatches,
} from "./google-binding-cookie";
import { googleOAuthConfig } from "./google-config";
import { sha256Hex } from "./google-oauth-client";

const VALUE = "A".repeat(43);

const configOf = (values: Record<string, string | undefined>) =>
  ({ get: (key: string) => values[key] }) as unknown as ConfigService;

describe("bindingCookieOf", () => {
  it.each([
    [`${BINDING_COOKIE}=${VALUE}`, VALUE],
    [`theme=dark; ${BINDING_COOKIE}=${VALUE}; other=1`, VALUE],
    [`${BINDING_COOKIE}=short`, null],
    [`${BINDING_COOKIE}=${VALUE}x`, null],
    [`x${BINDING_COOKIE}=${VALUE}`, null],
    ["theme=dark", null],
    [undefined, null],
  ])("reads %p as %p", (cookie, expected) => {
    expect(bindingCookieOf({ headers: { cookie } })).toBe(expected);
  });
});

describe("bindingMatches", () => {
  it("matches only the value whose hash was stored", () => {
    expect(bindingMatches(sha256Hex(VALUE), VALUE)).toBe(true);
    expect(bindingMatches(sha256Hex(VALUE), "B".repeat(43))).toBe(false);
    expect(bindingMatches(sha256Hex(VALUE), null)).toBe(false);
  });
});

describe("googleOAuthConfig", () => {
  const keys = {
    GOOGLE_OAUTH_CLIENT_ID: "client-1",
    GOOGLE_OAUTH_CLIENT_SECRET: "secret-1",
    FRONTEND_URL: "https://receiptmaster.example/",
  };

  it("builds the callback from the configured origin and API prefix", () => {
    expect(googleOAuthConfig(configOf(keys))).toEqual({
      clientId: "client-1",
      clientSecret: "secret-1",
      publicOrigin: "https://receiptmaster.example",
      routesPath: "/api/v1/auth/google",
      redirectUri: "https://receiptmaster.example/api/v1/auth/google/callback",
    });
    expect(
      googleOAuthConfig(configOf({ ...keys, API_PREFIX: "/api/v2/" }))
        ?.redirectUri,
    ).toBe("https://receiptmaster.example/api/v2/auth/google/callback");
  });

  it.each([
    ["no client id", { GOOGLE_OAUTH_CLIENT_ID: undefined }],
    ["a blank client id", { GOOGLE_OAUTH_CLIENT_ID: "  " }],
    ["no secret", { GOOGLE_OAUTH_CLIENT_SECRET: undefined }],
    ["an empty secret", { GOOGLE_OAUTH_CLIENT_SECRET: "" }],
  ])("is dormant (null) with %s", (_label, override) => {
    expect(googleOAuthConfig(configOf({ ...keys, ...override }))).toBeNull();
  });
});
