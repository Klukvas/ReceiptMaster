import { createHmac, timingSafeEqual } from "crypto";

/**
 * Versioned, so the derived key can be rotated apart from the JWT secret it comes from.
 * Rotating JWT_SECRET (or this context) makes every unsubscribe link already sent stop working.
 */
const KEY_CONTEXT = "email-unsubscribe:v1";
const TOKEN_VERSION = "1";

/** What a token may switch off. Only trial reminders today; payment and security mail cannot be refused. */
export const UNSUBSCRIBE_SCOPE = "lifecycle";

// `<version>.<user uuid>.<43-char base64url HMAC-SHA256>`, nothing else.
const TOKEN_PATTERN =
  /^([0-9])\.([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.([A-Za-z0-9_-]{43})$/;
export const MAX_UNSUBSCRIBE_TOKEN_LENGTH = 128;

/**
 * Tokens that can only switch an account's lifecycle emails off. They name the account (the
 * server must know whose emails to stop) but carry no other data, and the endpoint that takes
 * them answers the same whether or not they are valid.
 */
export class UnsubscribeTokens {
  private readonly key: Buffer;

  constructor(serverSecret: string | undefined) {
    if (typeof serverSecret !== "string" || serverSecret.length === 0)
      throw new Error("JWT_SECRET is required to sign unsubscribe links");
    this.key = createHmac("sha256", serverSecret).update(KEY_CONTEXT).digest();
  }

  sign(userId: string): string {
    const normalized = userId.toLowerCase();
    return `${TOKEN_VERSION}.${normalized}.${this.mac(normalized)}`;
  }

  /** The account a genuine token was issued for, or null for anything else. */
  verify(token: unknown): string | null {
    if (
      typeof token !== "string" ||
      token.length > MAX_UNSUBSCRIBE_TOKEN_LENGTH
    )
      return null;
    const match = TOKEN_PATTERN.exec(token);
    if (!match) return null;
    const [, version, userId, presented] = match;
    if (version !== TOKEN_VERSION) return null;
    const expected = Buffer.from(this.mac(userId));
    const given = Buffer.from(presented);
    // Both are 43 ASCII characters here, so the lengths always match.
    return given.length === expected.length && timingSafeEqual(given, expected)
      ? userId
      : null;
  }

  private mac(userId: string): string {
    return createHmac("sha256", this.key)
      .update(`${UNSUBSCRIBE_SCOPE}\n${TOKEN_VERSION}\n${userId}`)
      .digest("base64url");
  }
}
