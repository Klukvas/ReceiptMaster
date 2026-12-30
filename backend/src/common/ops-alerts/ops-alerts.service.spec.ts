import { Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { OpsAlertsService } from "./ops-alerts.service";

const token = "123:private-token";
const alert = { category: "pdf_failed", id: "receipt-1" } as const;
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

function setup(bot = token, chat = "42") {
  return new OpsAlertsService(
    new ConfigService({
      OPS_TELEGRAM_BOT_TOKEN: bot,
      OPS_TELEGRAM_CHAT_ID: chat,
    }),
  );
}

describe("OpsAlertsService", () => {
  let fetchMock: jest.SpiedFunction<typeof fetch>;
  beforeEach(() => {
    fetchMock = jest
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response());
    jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it("stays disabled with either setting absent or blank", () => {
    new OpsAlertsService({ get: () => undefined } as never).notify(alert);
    setup("", "42").notify(alert);
    setup(token, "  ").notify(alert);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("builds plain text only from bounded, sanitized fields", () => {
    const service = setup();
    const extra = {
      category: "payment_unapplied",
      id: "**[_abc]\n" + "x".repeat(100),
      plan: "pro",
      email: "private@example.test",
      customer: "private",
    } as const;
    // @ts-expect-error Customer fields are forbidden even on a variable.
    expect(service.notify(extra)).toBeUndefined();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`https://api.telegram.org/bot${token}/sendMessage`);
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({
      chat_id: "42",
      text: `payment_unapplied abc${"x".repeat(77)} pro`,
    });
    service.notify({ ...extra, category: "public_pdf_failed" } as never);
    expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body)).text).toBe(
      "public_pdf_failed",
    );
  });

  it.each([
    "creem_dispute",
    "creem_refund_review",
    "creem_payment_review",
    "creem_cancel_billing",
  ] as const)("sends only local UUIDs for %s", (category) => {
    const service = setup();
    const id = "8631d263-2b15-438e-ba6b-7607f5aeba35";
    service.notify({ category, id: "disp_provider" });
    service.notify({ category, id: "buyer@example.test" });
    service.notify({ category, id });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body)).text).toBe(
      `${category} ${id}`,
    );
  });

  it("preserves the webhook fallback when the local row is unknown", () => {
    setup().notify({ category: "webhook_failed", id: "webhook" });
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body)).text).toBe(
      "webhook_failed webhook",
    );
  });

  it("sends the trial cap alert with the UTC day it was reached", async () => {
    setup().notify({ category: "trial_cap", id: "2026-12-23" });
    await flush();
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body)).text).toBe(
      "trial_cap 2026-12-23",
    );
  });

  it("drops addresses, unrecognized plans and unknown categories", () => {
    const service = setup();
    service.notify({
      category: "payment_unapplied",
      id: "private@example.test",
      plan: "**private**\n",
    } as never);
    service.notify({ category: "private", id: "row-1" } as never);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({
      chat_id: "42",
      text: "payment_unapplied",
    });
  });

  it.each(["timeout", "rejection", "throw", "429", "500"])(
    "detaches and logs %s without the URL or token",
    async (failure) => {
      const controller = new AbortController();
      const timeout = jest
        .spyOn(AbortSignal, "timeout")
        .mockReturnValue(controller.signal);
      const error = new Error(
        `https://api.telegram.org/bot${token}/sendMessage`,
      );
      if (failure === "timeout") {
        fetchMock.mockImplementationOnce(
          (_url, init) =>
            new Promise<Response>((_resolve, reject) => {
              init?.signal?.addEventListener("abort", () => reject(error));
            }),
        );
      } else if (failure === "rejection") {
        fetchMock.mockRejectedValueOnce(error);
      } else if (failure === "throw") {
        fetchMock.mockImplementationOnce(() => {
          throw error;
        });
      } else {
        fetchMock.mockResolvedValueOnce(
          new Response(token, { status: Number(failure) }),
        );
      }
      expect(setup().notify(alert)).toBeUndefined();
      expect(timeout).toHaveBeenCalledWith(5000);
      controller.abort();
      await flush();
      expect(Logger.prototype.warn).toHaveBeenCalledTimes(1);
      const warnings = jest.mocked(Logger.prototype.warn).mock.calls;
      const logs = JSON.stringify(warnings);
      expect(logs).not.toContain(token);
      expect(logs).not.toContain("telegram.org");
    },
  );

  it("deduplicates per category and id for five minutes", () => {
    const now = jest.spyOn(Date, "now").mockReturnValue(0);
    const service = setup();
    service.notify(alert);
    service.notify(alert);
    service.notify({ ...alert, category: "webhook_failed" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    now.mockReturnValue(300_000);
    service.notify(alert);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("suppresses anonymous repeats and ignores plan changes in the key", () => {
    const service = setup();
    const payment = { category: "payment_unapplied", id: "row-1" } as const;
    service.notify({ category: "public_pdf_failed" });
    service.notify({ category: "public_pdf_failed" });
    service.notify({ ...payment, plan: "pro" });
    service.notify({ ...payment, plan: "business" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("limits each category independently over a rolling minute", () => {
    const now = jest.spyOn(Date, "now").mockReturnValue(0);
    const service = setup();
    for (let i = 0; i < 12; i++) service.notify({ ...alert, id: String(i) });
    expect(fetchMock).toHaveBeenCalledTimes(10);
    service.notify({ category: "public_pdf_failed" });
    now.mockReturnValue(60_000);
    service.notify({ ...alert, id: "11" });
    expect(fetchMock).toHaveBeenCalledTimes(12);
  });
});
