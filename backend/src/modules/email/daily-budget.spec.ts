import { DailyBudget } from "./daily-budget";

const now = Date.parse("2026-12-19T12:00:00.000Z");
const nextDay = Date.parse("2026-12-20T00:00:00.000Z");

const spend = (budget: DailyBudget, count: number, at = now) => {
  for (let sent = 0; sent < count; sent += 1)
    budget.tryReserve("resend", "password_reset", at);
};

describe("DailyBudget", () => {
  it("refuses welcome mail once half the cap is used", () => {
    const budget = new DailyBudget({ resend: 100, brevo: 300 });
    spend(budget, 49);
    expect(budget.allows("resend", "welcome", now)).toBe(true);

    spend(budget, 1);
    expect(budget.allows("resend", "welcome", now)).toBe(false);
    expect(budget.allows("resend", "password_reset", now)).toBe(true);
  });

  it.each(["trial_ending", "payment_failed"] as const)(
    "stops %s at 30%% of the cap and leaves the rest to password resets",
    (kind) => {
      const budget = new DailyBudget({ resend: 100, brevo: 300 });
      const granted = Array.from({ length: 50 }, () =>
        budget.tryReserve("resend", kind, now),
      ).filter((reservation) => reservation !== null);

      expect(granted).toHaveLength(30);
      expect(budget.allows("resend", kind, now)).toBe(false);
      expect(budget.allows("resend", "welcome", now)).toBe(true);
      expect(budget.allows("resend", "password_reset", now)).toBe(true);
    },
  );

  it("shares the 30% between both lifecycle kinds, not 30% each", () => {
    const budget = new DailyBudget({ resend: 100, brevo: 300 });
    for (let sent = 0; sent < 30; sent += 1)
      budget.tryReserve(
        "resend",
        sent % 2 ? "trial_ending" : "payment_failed",
        now,
      );

    expect(budget.allows("resend", "trial_ending", now)).toBe(false);
    expect(budget.allows("resend", "payment_failed", now)).toBe(false);
    expect(budget.usedToday("resend", now)).toBe(30);
  });

  it("lets password resets use the whole cap and no more", () => {
    const budget = new DailyBudget({ resend: 100, brevo: 300 });
    spend(budget, 99);
    expect(budget.tryReserve("resend", "password_reset", now)).not.toBeNull();

    expect(budget.tryReserve("resend", "password_reset", now)).toBeNull();
    expect(budget.usedToday("resend", now)).toBe(100);
  });

  it("counts a reservation at once, so 40 back-to-back welcomes at 49/100 get one slot", () => {
    const budget = new DailyBudget({ resend: 100, brevo: 300 });
    spend(budget, 49);

    const granted = Array.from({ length: 40 }, () =>
      budget.tryReserve("resend", "welcome", now),
    ).filter((reservation) => reservation !== null);

    expect(granted).toHaveLength(1);
    expect(budget.usedToday("resend", now)).toBe(50);
  });

  it("gives a released slot back the same day", () => {
    const budget = new DailyBudget({ resend: 2, brevo: 2 });
    const reservation = budget.tryReserve("resend", "welcome", now);
    expect(budget.tryReserve("resend", "welcome", now)).toBeNull();

    budget.release(reservation);

    expect(budget.usedToday("resend", now)).toBe(0);
    expect(budget.tryReserve("resend", "welcome", now)).not.toBeNull();
  });

  it("does not take a slot from the new day when yesterday's send fails", () => {
    const budget = new DailyBudget({ resend: 2, brevo: 2 });
    const yesterday = budget.tryReserve(
      "resend",
      "password_reset",
      nextDay - 1,
    );
    budget.tryReserve("resend", "password_reset", nextDay);

    budget.release(yesterday);

    expect(budget.usedToday("resend", nextDay)).toBe(1);
  });

  it("counts each provider separately", () => {
    const budget = new DailyBudget({ resend: 2, brevo: 2 });
    spend(budget, 2);

    expect(budget.allows("resend", "password_reset", now)).toBe(false);
    expect(budget.allows("brevo", "password_reset", now)).toBe(true);
  });

  it("starts over at UTC midnight", () => {
    const budget = new DailyBudget({ resend: 2, brevo: 2 });
    spend(budget, 2);

    expect(budget.usedToday("resend", nextDay - 1)).toBe(2);
    expect(budget.usedToday("resend", nextDay)).toBe(0);
    expect(budget.allows("resend", "welcome", nextDay)).toBe(true);
  });
});
