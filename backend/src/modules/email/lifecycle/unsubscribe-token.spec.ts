import { createHmac } from "crypto";
import {
  MAX_UNSUBSCRIBE_TOKEN_LENGTH,
  UnsubscribeTokens,
} from "./unsubscribe-token";

const SECRET = "test-jwt-secret-that-is-at-least-32-characters";
const USER = "0b6c2f8e-7d4a-4f1e-9c3b-5a6d7e8f9a0b";
const OTHER_USER = "1c7d3a9f-8e5b-4a2f-8d4c-6b7e8f9a0b1c";

describe("UnsubscribeTokens", () => {
  const tokens = new UnsubscribeTokens(SECRET);

  it("verifies a token it signed and names its account", () => {
    const token = tokens.sign(USER);
    expect(token).toMatch(/^1\.[0-9a-f-]{36}\.[A-Za-z0-9_-]{43}$/);
    expect(tokens.verify(token)).toBe(USER);
  });

  it("signs the same account the same way, upper or lower case", () => {
    expect(tokens.sign(USER.toUpperCase())).toBe(tokens.sign(USER));
  });

  it("refuses a token moved to another account", () => {
    const [version, , mac] = tokens.sign(USER).split(".");
    expect(tokens.verify(`${version}.${OTHER_USER}.${mac}`)).toBeNull();
  });

  it("refuses a token signed under another secret", () => {
    const foreign = new UnsubscribeTokens(`${SECRET}-rotated`).sign(USER);
    expect(tokens.verify(foreign)).toBeNull();
  });

  it("refuses a token signed with the JWT secret itself instead of the derived key", () => {
    const mac = createHmac("sha256", SECRET)
      .update(`lifecycle\n1\n${USER}`)
      .digest("base64url");
    expect(tokens.verify(`1.${USER}.${mac}`)).toBeNull();
  });

  it("refuses another version, a changed MAC and anything malformed", () => {
    const token = tokens.sign(USER);
    const [, , mac] = token.split(".");
    const flipped = `${mac.slice(0, -1)}${mac.endsWith("A") ? "B" : "A"}`;
    for (const candidate of [
      `2.${USER}.${mac}`,
      `1.${USER}.${flipped}`,
      `${token}x`,
      ` ${token}`,
      "",
      "1..",
      "x".repeat(MAX_UNSUBSCRIBE_TOKEN_LENGTH + 1),
      undefined,
      null,
      42,
      { token },
      [token],
    ])
      expect(tokens.verify(candidate)).toBeNull();
  });

  it("will not start without a secret", () => {
    expect(() => new UnsubscribeTokens(undefined)).toThrow(/JWT_SECRET/);
    expect(() => new UnsubscribeTokens("")).toThrow(/JWT_SECRET/);
  });
});
