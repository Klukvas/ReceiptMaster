import { UserSubscription } from "./entities/user-subscription.entity";
import {
  effectivePlanOf,
  paidPlanOf,
  planDefaults,
  readEffectivePlan,
  readPlanLimits,
} from "./plan-access";
import { PLAN_LIMITS } from "./config/plans.config";

const NOW = new Date("2026-12-23T12:00:00.000Z");
const at = (offsetMs: number) => new Date(NOW.getTime() + offsetMs);
const row = (
  plan: string,
  trialEndsAt: Date | null,
): Pick<UserSubscription, "plan" | "trial_ends_at"> =>
  ({ plan, trial_ends_at: trialEndsAt }) as never;

describe("effectivePlanOf", () => {
  it.each([
    ["two weeks before the end", at(14 * 86_400_000), "pro"],
    ["one millisecond before the end", at(1), "pro"],
    ["exactly at the end", at(0), "free"],
    ["one millisecond after the end", at(-1), "free"],
    ["never trialled", null, "free"],
  ] as const)("a free account %s reads as %s", (_name, endsAt, expected) => {
    expect(effectivePlanOf(row("free", endsAt), NOW)).toBe(expected);
  });

  it.each(["pro", "business"] as const)(
    "a stored %s plan wins over any trial",
    (plan) => {
      expect(effectivePlanOf(row(plan, at(86_400_000)), NOW)).toBe(plan);
      expect(effectivePlanOf(row(plan, at(-86_400_000)), NOW)).toBe(plan);
    },
  );

  it("never lets a trial lower the default of an account without a row", () => {
    expect(effectivePlanOf(null, NOW)).toBe(planDefaults.withoutSubscription);
  });

  it("reads an unknown stored plan as the default, trial or not", () => {
    expect(paidPlanOf(row("enterprise", null))).toBe("free");
    expect(effectivePlanOf(row("enterprise", at(1000)), NOW)).toBe("pro");
  });
});

describe("readEffectivePlan", () => {
  const manager = (subscription: unknown) =>
    ({ findOne: jest.fn().mockResolvedValue(subscription) }) as never;

  it("reads the row without creating one and applies the trial", async () => {
    await expect(
      readEffectivePlan(manager(row("free", at(60_000))), "user-1", NOW),
    ).resolves.toBe("pro");
    await expect(
      readEffectivePlan(manager(row("free", at(-60_000))), "user-1", NOW),
    ).resolves.toBe("free");
    await expect(readEffectivePlan(manager(null), "user-1", NOW)).resolves.toBe(
      "free",
    );
  });

  it("gives the trial account Start limits through readPlanLimits", async () => {
    const endsSoon = new Date(Date.now() + 60_000);
    await expect(
      readPlanLimits(manager(row("free", endsSoon)), "user-1"),
    ).resolves.toBe(PLAN_LIMITS.pro);
  });
});
