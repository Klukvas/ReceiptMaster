import {
  AUTH_COOLDOWN_MS,
  MAX_QUOTA_COOLDOWN_MS,
  MAX_RETRY_AFTER_COOLDOWN_MS,
  ProviderCircuit,
  TRANSIENT_COOLDOWN_MS,
  cooldownFor,
} from "./provider-circuit";

const at = (iso: string) => Date.parse(iso);
const MINUTE = 60_000;

describe("cooldownFor", () => {
  const noon = at("2026-12-19T12:00:00.000Z");

  it.each(["transient", "ambiguous"] as const)(
    "waits a minute after a %s failure",
    (failure) => {
      expect(cooldownFor(failure, null, noon)).toBe(TRANSIENT_COOLDOWN_MS);
      expect(cooldownFor(failure, 5_000, noon)).toBe(TRANSIENT_COOLDOWN_MS);
    },
  );

  it("honours a longer retry-after, capped at 15 minutes", () => {
    expect(cooldownFor("transient", 5 * MINUTE, noon)).toBe(5 * MINUTE);
    expect(cooldownFor("transient", 60 * MINUTE, noon)).toBe(
      MAX_RETRY_AFTER_COOLDOWN_MS,
    );
  });

  it("waits 15 minutes after an auth or account failure", () => {
    expect(cooldownFor("auth", 60 * MINUTE, noon)).toBe(AUTH_COOLDOWN_MS);
    expect(AUTH_COOLDOWN_MS).toBe(15 * MINUTE);
  });

  it("waits for UTC midnight after a quota error, at most 6 hours", () => {
    expect(cooldownFor("quota", null, at("2026-12-19T22:30:00.000Z"))).toBe(
      90 * MINUTE,
    );
    expect(cooldownFor("quota", null, noon)).toBe(MAX_QUOTA_COOLDOWN_MS);
  });
});

describe("ProviderCircuit", () => {
  const now = at("2026-12-19T12:00:00.000Z");

  it("skips a provider until its cooldown ends, then lets it through", () => {
    const circuit = new ProviderCircuit();
    circuit.open("resend", MINUTE, now);

    expect(circuit.isSkipped("resend", now + MINUTE - 1)).toBe(true);
    expect(circuit.isSkipped("brevo", now)).toBe(false);
    expect(circuit.isSkipped("resend", now + MINUTE)).toBe(false);
  });

  it("never shortens a longer cooldown", () => {
    const circuit = new ProviderCircuit();
    circuit.open("brevo", 15 * MINUTE, now);
    circuit.open("brevo", MINUTE, now);

    expect(circuit.reopensAt("brevo")).toBe(now + 15 * MINUTE);
  });

  it("forgets the cooldown once an attempt started after it delivers", () => {
    const circuit = new ProviderCircuit();
    circuit.open("resend", MINUTE, now);

    expect(circuit.close("resend", now + 1)).toBe(true);
    expect(circuit.close("resend", now + 2)).toBe(false);
    expect(circuit.isSkipped("resend", now)).toBe(false);
    expect(circuit.reopensAt("resend")).toBeNull();
  });

  it("keeps a cooldown opened after a slow success had already started", () => {
    const circuit = new ProviderCircuit();
    const slowAttemptStartedAt = now - 5_000;
    circuit.open("resend", 6 * 60 * MINUTE, now);

    expect(circuit.close("resend", slowAttemptStartedAt)).toBe(false);
    expect(circuit.close("resend", now)).toBe(false);
    expect(circuit.isSkipped("resend", now + MINUTE)).toBe(true);
  });
});
