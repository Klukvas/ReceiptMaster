import { ZodError } from "zod";
import {
  dispute,
  paid,
  paidAt,
  refund,
  subscription,
  transaction,
} from "../../../test/helpers/creem-events";
import { setup, linked, event } from "../../../test/helpers/creem-service";
import { parseAdjustment } from "./creem.webhook";
import { runDisputeLost } from "./creem-dispute-lost.cli";

const id = "f1051996-9e79-405b-8637-844bfdd1b001";
const refundEvent = (object: unknown) => event("refund.created", object);
const current = linked({
  creem_subscription_id: subscription.id,
  creem_transaction_id: transaction.id,
});

describe("adjustment parsing and amounts", () => {
  it("uses the charged amount including tax and ignores prices and order currency", () => {
    const data = refund("ref_tax", 1000);
    expect(
      parseAdjustment(
        refundEvent({ ...data, order: { amount_paid: 500, currency: "USD" } }),
      ),
    ).toEqual({
      kind: "refund",
      objectId: "ref_tax",
      transactionId: transaction.id,
      subscriptionId: subscription.id,
      canceled: true,
      amount: 1000,
      paid: 1210,
      currency: "EUR",
      createdAt: new Date(data.created_at),
      paidAt: new Date(paidAt),
      periodStart: null,
      periodEnd: null,
    });
  });

  it("falls back to transaction.amount when amount_paid is absent", () => {
    const data = refund("ref_partial", 100);
    expect(
      parseAdjustment(
        refundEvent({
          ...data,
          transaction: {
            ...data.transaction,
            amount_paid: null,
            refunded_amount: 800,
          },
        }),
      ),
    ).toMatchObject({ paid: 1000, amount: 100 });
  });

  it("persists provider-confirmed full coverage even with a missing partial", () => {
    const data = refund("ref_final", 10);
    expect(
      parseAdjustment(
        refundEvent({
          ...data,
          transaction: { ...data.transaction, refunded_amount: 1210 },
        }),
      ),
    ).toMatchObject({ paid: 1210, amount: 1210 });
  });

  it.each([
    { id: "evt_wrong" },
    { refund_amount: -1 },
    { refund_amount: 3.4 },
    { refund_amount: 2147483648 },
    { transaction: { id: "invalid" } },
  ])("rejects malformed adjustment fields %p", (fields) => {
    expect(() =>
      parseAdjustment(refundEvent({ ...refund(), ...fields })),
    ).toThrow(ZodError);
  });

  it("does not interpret a dispute's refunded_amount as a refund", () => {
    expect(parseAdjustment(event("dispute.created", dispute))).toMatchObject({
      kind: "dispute",
      objectId: dispute.id,
      amount: 1210,
      canceled: false,
    });
  });
});

describe("reversals", () => {
  function arrange(row = current, reversed = true) {
    const values = setup({ CREEM_PRO_PRODUCT_ID: "prod_pro" });
    const { repository, alerts } = values;
    repository.findOne.mockResolvedValue(row);
    const manager = repository.manager;
    const payment = {
      id,
      transactionId: transaction.id,
      subscriptionId: subscription.id,
    };
    manager.query.mockImplementation(async (sql: string) => {
      if (sql.includes("INSERT INTO creem_adjustments")) return [{ id }];
      if (sql.includes("SELECT id,")) return [payment];
      if (sql.includes("SET resolved_lost_at")) return [[], 1];
      if (sql.includes("HAVING")) return reversed ? [payment] : [];
      return [];
    });
    manager.transaction.mockImplementation(async (work) => {
      const result = await work(manager);
      expect(alerts.notify).not.toHaveBeenCalled();
      return result;
    });
    return { ...values, manager };
  }

  it("ignores an unsuccessful refund", async () => {
    const { service, manager } = arrange();
    await service.handleWebhookEvent(
      refundEvent({ ...refund(), status: "pending" }),
    );
    expect(manager.transaction).not.toHaveBeenCalled();
  });

  it.each([{ currency: "USD" }, { amount_paid: null, amount: null }])(
    "keeps access and requests review when charges are incomparable %p",
    async (fields) => {
      const { service, alerts, repository } = arrange();
      await service.handleWebhookEvent(
        refundEvent({
          ...refund(),
          transaction: { ...refund().transaction, ...fields },
        }),
      );
      expect(repository.update).not.toHaveBeenCalled();
      expect(alerts.notify).toHaveBeenCalledWith({
        category: "creem_refund_review",
        id,
      });
    },
  );

  it("logs a partial without an alert or plan change", async () => {
    const { service, alerts, repository } = arrange(current, false);
    await service.handleWebhookEvent(refundEvent(refund("ref_one", 1)));
    expect(repository.update).not.toHaveBeenCalled();
    expect(alerts.notify).not.toHaveBeenCalled();
  });

  it("uses the subscription link on a legacy row and retains billing unless canceled", async () => {
    const { service, repository, alerts } = arrange({
      ...current,
      creem_transaction_id: null,
    });
    repository.findOne.mockResolvedValueOnce(null);
    await service.handleWebhookEvent(
      refundEvent(refund("ref_live", 1210, "active")),
    );
    expect(repository.update).toHaveBeenCalledWith(current.id, {
      plan: "free",
      creem_status: "active",
      current_period_end: null,
      creem_transaction_id: transaction.id,
      creem_paid_at: new Date(paidAt),
    });
    expect(alerts.notify).toHaveBeenCalledWith({
      category: "creem_cancel_billing",
      id,
    });
  });

  it("clears the link for a canceled subscription", async () => {
    const { service, repository, alerts } = arrange();
    await service.handleWebhookEvent(refundEvent(refund()));
    expect(repository.update).toHaveBeenCalledWith(
      current.id,
      expect.objectContaining({
        plan: "free",
        creem_subscription_id: null,
        creem_customer_id: null,
      }),
    );
    expect(alerts.notify).not.toHaveBeenCalled();
  });

  it("leaves a later payment intact", async () => {
    const { service, repository } = arrange({
      ...current,
      creem_transaction_id: "tran_later",
      creem_paid_at: new Date(paidAt + 1),
    });
    await service.handleWebhookEvent(refundEvent(refund()));
    expect(repository.update).not.toHaveBeenCalled();
  });

  const threeDays = 3 * 24 * 60 * 60 * 1000;
  const end = Date.parse(subscription.current_period_end_date);
  it.each([
    [{ period_end: end - threeDays - 1 }, false, null],
    [{ period_end: end - threeDays }, true, null],
    [{ period_end: end }, true, null],
    [{ created_at: paidAt - threeDays }, true],
    [{ created_at: paidAt - threeDays - 1 }, false],
    [{ created_at: paidAt - threeDays - 1, period_start: paidAt }, true],
    [{ created_at: paidAt - threeDays - 1, period_end: paidAt + 1 }, true],
    [{ created_at: paidAt - 1, period_end: paidAt }, false],
    [{ created_at: paidAt - 1, period_end: paidAt - 1 }, false],
    [{ created_at: null }, true],
  ] as const)(
    "uses the same period boundary for grants and reversals with %p",
    async (dates, applies, start = paidAt) => {
      const row = {
        ...current,
        creem_transaction_id: null,
        creem_paid_at: start === null ? null : new Date(start),
        current_period_end: new Date(end),
      };
      const grant = arrange(row, false);
      const reversal = arrange(row);
      await grant.service.handleWebhookEvent(
        event(
          "subscription.paid",
          {
            ...subscription,
            last_transaction: { ...transaction, ...dates },
          },
          paidAt - 1,
        ),
      );
      await reversal.service.handleWebhookEvent(
        refundEvent({
          ...refund(),
          transaction: { ...refund().transaction, ...dates },
        }),
      );
      for (const { repository } of [grant, reversal]) {
        expect(repository.update).toHaveBeenCalledTimes(applies ? 1 : 0);
      }
    },
  );

  it("alerts after commit on a dispute and ignores the conflicting insert", async () => {
    const { service, alerts, manager, repository } = arrange();
    await service.handleWebhookEvent(event("dispute.created", dispute));
    expect(alerts.notify.mock.calls).toEqual([
      [{ category: "creem_dispute", id }],
    ]);
    alerts.notify.mockClear();
    manager.query.mockResolvedValue([]);
    await service.handleWebhookEvent(event("dispute.created", dispute));
    expect(alerts.notify).not.toHaveBeenCalled();
    expect(repository.update).not.toHaveBeenCalled();
  });

  it("never alerts for a rolled-back dispute", async () => {
    const { service, alerts, manager } = arrange();
    manager.transaction.mockImplementation(async (work) => {
      await work(manager);
      throw new Error("commit failed");
    });
    await expect(
      service.handleWebhookEvent(event("dispute.created", dispute)),
    ).rejects.toThrow("commit failed");
    expect(alerts.notify.mock.calls).toEqual([
      [{ category: "webhook_failed", id: "webhook" }],
    ]);
  });

  it.each([
    "subscription.active",
    "subscription.update",
    "subscription.trialing",
    "subscription.paid",
    "subscription.paused",
    "subscription.unpaid",
    "subscription.scheduled_cancel",
  ])("guards %s even without a transaction", async (type) => {
    const { service, repository, manager } = arrange();
    repository.findOneBy.mockResolvedValue(current);
    await service.handleWebhookEvent(event(type, subscription));
    expect(manager.query).toHaveBeenCalledWith(
      expect.stringContaining("pg_advisory_xact_lock"),
      [transaction.id],
    );
    expect(repository.update).not.toHaveBeenCalled();
  });

  it("rejects an older payment even on a fresh event", async () => {
    const { service, repository } = arrange(
      { ...current, creem_paid_at: new Date(paidAt) },
      false,
    );
    await service.handleWebhookEvent(
      event("subscription.paid", paid("tran_old", paidAt - 1)),
    );
    expect(repository.update).not.toHaveBeenCalled();
  });

  it("accepts a distinct new payment and updates the pointer", async () => {
    const { service, repository } = arrange(
      { ...current, creem_paid_at: new Date(paidAt) },
      false,
    );
    await service.handleWebhookEvent(
      event("subscription.paid", paid("tran_new", paidAt + 1)),
    );
    expect(repository.update).toHaveBeenCalledWith(
      { id: current.id },
      expect.objectContaining({
        plan: "pro",
        creem_transaction_id: "tran_new",
        creem_paid_at: new Date(paidAt + 1),
      }),
    );
  });

  it.each([
    {
      last_transaction: {
        ...transaction,
        created_at: null,
        period_start: paidAt,
      },
    },
    { last_transaction_date: new Date(paidAt).toISOString() },
    { current_period_start_date: new Date(paidAt).toISOString() },
  ])(
    "uses provider dates without a transaction timestamp %p",
    async (dates) => {
      const { service, repository, alerts } = arrange(current, false);
      await service.handleWebhookEvent(
        event("subscription.paid", {
          ...subscription,
          last_transaction_id: transaction.id,
          ...dates,
        }),
      );
      expect(repository.update).toHaveBeenCalledWith(
        { id: current.id },
        expect.objectContaining({ creem_paid_at: new Date(paidAt) }),
      );
      expect(alerts.notify).not.toHaveBeenCalled();
    },
  );

  it("requests review after commit for an undated payment over a reversed pointer", async () => {
    const { service, repository, alerts, manager } = arrange({
      ...current,
      plan: "free",
      creem_paid_at: null,
    });
    manager.query.mockImplementation(async (sql: string, [key]: string[]) =>
      sql.includes("HAVING") && key === transaction.id
        ? [{ transactionId: key }]
        : [],
    );
    await service.handleWebhookEvent(
      event("subscription.paid", {
        ...subscription,
        last_transaction_id: "tran_older",
      }),
    );
    expect(repository.update).not.toHaveBeenCalled();
    expect(alerts.notify.mock.calls).toEqual([
      [{ category: "creem_payment_review", id: current.id }],
    ]);
  });

  it("validates CLI arguments before reading the database", async () => {
    for (const args of [
      [],
      ["disp_one", "disp_two"],
      ["ref_one"],
      ["disp_';"],
    ]) {
      await expect(runDisputeLost(args, {} as never)).rejects.toThrow("Usage");
    }
  });

  it("refuses an unknown dispute", async () => {
    const { manager } = arrange();
    manager.query.mockResolvedValue([]);
    await expect(
      runDisputeLost([dispute.id], { manager } as never),
    ).rejects.toThrow("Dispute not found");
  });

  it("marks a loss, revokes and requests cancellation only once", async () => {
    const { manager, repository, alerts } = arrange();
    const run = () =>
      runDisputeLost([dispute.id], { manager } as never, alerts as never);
    expect(await run()).toBe(true);
    expect(alerts.notify).toHaveBeenCalledWith({
      category: "creem_cancel_billing",
      id,
    });
    alerts.notify.mockClear();
    manager.query.mockResolvedValue([[], 0]);
    expect(await run()).toBe(false);
    expect(repository.update).toHaveBeenCalledTimes(1);
    expect(alerts.notify).not.toHaveBeenCalled();
  });
});
