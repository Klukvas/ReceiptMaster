import {
  GoogleIdTokenError,
  identityFromIdToken,
  type IdTokenExpectations,
} from "./google-id-token";

const NOW = 1_800_000_000;
const expected: IdTokenExpectations = {
  clientId: "client-1.apps.googleusercontent.com",
  nonce: "nonce-value",
  nowSeconds: NOW,
};

const validClaims = {
  iss: "https://accounts.google.com",
  aud: expected.clientId,
  exp: NOW + 600,
  iat: NOW,
  nonce: expected.nonce,
  sub: "110169484474386276334",
  email: "person@example.com",
  email_verified: true,
};

const segment = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

/** An unsigned token: the signature segment is never looked at. */
const tokenWith = (claims: Record<string, unknown>) =>
  `${segment({ alg: "RS256" })}.${segment(claims)}.c2lnbmF0dXJl`;

const rejection = (claims: Record<string, unknown>) => {
  try {
    identityFromIdToken(tokenWith(claims), expected);
  } catch (error) {
    return error;
  }
  return null;
};

describe("identityFromIdToken", () => {
  it("returns sub, email and the verified flag of a valid token", () => {
    expect(identityFromIdToken(tokenWith(validClaims), expected)).toEqual({
      sub: validClaims.sub,
      email: validClaims.email,
      emailVerified: true,
    });
  });

  it.each(["https://accounts.google.com", "accounts.google.com"])(
    "accepts the issuer %s",
    (iss) => {
      expect(
        identityFromIdToken(tokenWith({ ...validClaims, iss }), expected).sub,
      ).toBe(validClaims.sub);
    },
  );

  it("accepts an audience array holding only this client", () => {
    const token = tokenWith({ ...validClaims, aud: [expected.clientId] });
    expect(identityFromIdToken(token, expected).sub).toBe(validClaims.sub);
  });

  it.each<[string, Record<string, unknown>, string]>([
    ["another issuer", { iss: "https://evil.example" }, "iss"],
    ["a missing issuer", { iss: undefined }, "iss"],
    ["another audience", { aud: "other-client" }, "aud"],
    [
      "an audience array with another client",
      { aud: [expected.clientId, "x"] },
      "aud",
    ],
    ["an expired token", { exp: NOW - 1 }, "exp"],
    ["a token expiring now", { exp: NOW }, "exp"],
    ["a missing expiry", { exp: undefined }, "exp"],
    ["another nonce", { nonce: "other-nonce" }, "nonce"],
    ["a missing nonce", { nonce: undefined }, "nonce"],
    ["a missing sub", { sub: undefined }, "sub"],
    ["an empty sub", { sub: "  " }, "sub"],
    ["a numeric sub", { sub: 42 }, "sub"],
    ["a missing email", { email: undefined }, "email"],
  ])("refuses %s", (_label, override, check) => {
    const error = rejection({ ...validClaims, ...override });

    expect(error).toBeInstanceOf(GoogleIdTokenError);
    expect((error as Error).message).toBe(`id_token ${check}`);
  });

  it.each([
    ["not a string", 42],
    ["two segments", "a.b"],
    [
      "a payload that is not JSON",
      `x.${Buffer.from("nope").toString("base64url")}.y`,
    ],
    ["a payload that is an array", `x.${segment([1])}.y`],
    ["an oversized token", "a".repeat(9000)],
  ])("refuses %s as malformed", (_label, token) => {
    expect(() => identityFromIdToken(token, expected)).toThrow(
      "id_token malformed",
    );
  });

  it.each([
    [false, false],
    ["true", true],
    [undefined, false],
    ["yes", false],
  ])("reads email_verified %p as %p", (flag, verified) => {
    const token = tokenWith({ ...validClaims, email_verified: flag });
    expect(identityFromIdToken(token, expected).emailVerified).toBe(verified);
  });

  it("never puts a claim value into the error message", () => {
    const error = rejection({ ...validClaims, aud: "leak-check-audience" });
    expect((error as Error).message).not.toContain("leak-check");
  });
});
