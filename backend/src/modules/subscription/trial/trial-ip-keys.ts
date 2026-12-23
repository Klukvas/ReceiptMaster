import { createHmac } from "crypto";
import { clientIpRateSubject } from "../../users/client-ip-subject";

/** Versioned, so the derived key can be rotated apart from the JWT secret it comes from. */
const KEY_CONTEXT = "start-trial-ip:v1";

/**
 * Per-IP trial counter keys: an HMAC under a key derived from a server secret, so no client
 * address can be recovered from Redis by hashing guesses. One key per IPv4 address and per
 * IPv6 /64 (see clientIpRateSubject).
 */
export class TrialIpKeys {
  private readonly key: Buffer;

  constructor(serverSecret: string | undefined) {
    if (typeof serverSecret !== "string" || serverSecret.length === 0)
      throw new Error("JWT_SECRET is required to key the trial IP limit");
    this.key = createHmac("sha256", serverSecret).update(KEY_CONTEXT).digest();
  }

  forIp(clientIp: string): string {
    return createHmac("sha256", this.key)
      .update(`ip\n${clientIpRateSubject(clientIp)}`, "utf8")
      .digest("hex");
  }
}
