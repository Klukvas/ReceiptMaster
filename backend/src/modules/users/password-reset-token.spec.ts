import {
  RESET_TOKEN_PATTERN,
  accountFingerprint,
  fingerprintsMatch,
  hashResetToken,
  newResetToken,
  resetEmailIdempotencyKey,
} from "./password-reset-token";

describe("password reset tokens", () => {
  it("issues 32 random bytes as 43 base64url characters, never the same twice", () => {
    const tokens = Array.from({ length: 50 }, newResetToken);

    for (const token of tokens) expect(token).toMatch(RESET_TOKEN_PATTERN);
    expect(new Set(tokens).size).toBe(tokens.length);
  });

  it("stores a SHA-256 hex digest, never the token", () => {
    const token = newResetToken();

    expect(hashResetToken(token)).toMatch(/^[a-f0-9]{64}$/);
    expect(hashResetToken(token)).not.toContain(token);
  });

  it("derives the email idempotency key from the first 16 hex of the token hash", () => {
    const tokenHash = "0123456789abcdef".repeat(4);

    expect(resetEmailIdempotencyKey(tokenHash)).toBe(
      "password_reset:0123456789abcdef",
    );
  });

  describe("account fingerprint", () => {
    const hash = "$2b$10$abcdefghijklmnopqrstuv";

    it("is 16 hex characters and ignores the address's casing", () => {
      expect(accountFingerprint(hash, "Jane@Example.com")).toMatch(
        /^[a-f0-9]{16}$/,
      );
      expect(accountFingerprint(hash, "Jane@Example.com")).toBe(
        accountFingerprint(hash, "jane@example.com"),
      );
    });

    it("moves on when the password or the email changes", () => {
      const original = accountFingerprint(hash, "jane@example.com");

      expect(accountFingerprint(`${hash}x`, "jane@example.com")).not.toBe(
        original,
      );
      expect(accountFingerprint(hash, "john@example.com")).not.toBe(original);
    });

    it("compares fingerprints of any length without throwing", () => {
      const fingerprint = accountFingerprint(hash, "jane@example.com");

      expect(fingerprintsMatch(fingerprint, fingerprint)).toBe(true);
      expect(fingerprintsMatch(fingerprint, "0".repeat(16))).toBe(false);
      expect(fingerprintsMatch(fingerprint, "short")).toBe(false);
    });
  });
});
