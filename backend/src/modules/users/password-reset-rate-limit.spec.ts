import { createHash } from "crypto";
import {
  RESET_RATE_LIMITS,
  ResetRateLimitKeys,
} from "./password-reset-rate-limit";

const SECRET = "test-only-jwt-secret-0123456789abcdef";
const EMAIL = "jane@example.com";
const IP = "203.0.113.7";

describe("ResetRateLimitKeys", () => {
  const keys = new ResetRateLimitKeys(SECRET);

  it("keys an address the same whatever its spelling", () => {
    expect(keys.forEmail(" Jane@Example.COM ")).toBe(keys.forEmail(EMAIL));
  });

  it("is a keyed MAC: not the plain SHA-256 and different under another secret", () => {
    const plain = createHash("sha256").update(EMAIL).digest("hex");

    expect(keys.forEmail(EMAIL)).toMatch(/^[a-f0-9]{64}$/);
    expect(keys.forEmail(EMAIL)).not.toBe(plain);
    expect(new ResetRateLimitKeys(`${SECRET}x`).forEmail(EMAIL)).not.toBe(
      keys.forEmail(EMAIL),
    );
  });

  it("never lets an address key collide with an IP key", () => {
    expect(keys.forIp("1.2.3.4")).not.toBe(keys.forEmail("1.2.3.4"));
  });

  it("checks 3 an hour and 5 a day per address, 20 a day per IP, with opaque keys", () => {
    const checks = keys.checksFor(EMAIL, IP);

    expect(
      checks.map(({ name, limit, windowSeconds }) => [
        name,
        limit,
        windowSeconds,
      ]),
    ).toEqual([
      ["perEmailHourly", 3, 3600],
      ["perEmailDaily", 5, 86400],
      ["perIpDaily", 20, 86400],
    ]);
    expect(checks[0].key).toBe(`email:1h:${keys.forEmail(EMAIL)}`);
    expect(checks[2].key).toBe(`ip:24h:${keys.forIp(IP)}`);
    const allKeys = checks.map(({ key }) => key).join(" ");
    expect(allKeys).not.toContain("jane");
    expect(allKeys).not.toContain(IP);
    expect(Object.keys(RESET_RATE_LIMITS)).toHaveLength(3);
  });

  it("leaves the per-IP counter out when there is no client IP", () => {
    expect(keys.checksFor(EMAIL, null).map(({ name }) => name)).toEqual([
      "perEmailHourly",
      "perEmailDaily",
    ]);
  });

  it("shares one IP key per IPv6 /64 and between an IPv4 address and its mapped form", () => {
    expect(keys.forIp("::ffff:203.0.113.7")).toBe(keys.forIp(IP));
    expect(keys.forIp("2001:db8:1:2::1")).toBe(
      keys.forIp("2001:db8:1:2:a:b:c:d"),
    );
    expect(keys.forIp("2001:db8:1:2::1")).not.toBe(
      keys.forIp("2001:db8:1:3::1"),
    );
  });

  it("refuses to start without a server secret", () => {
    expect(() => new ResetRateLimitKeys(undefined)).toThrow(/JWT_SECRET/);
    expect(() => new ResetRateLimitKeys("")).toThrow(/JWT_SECRET/);
  });
});
