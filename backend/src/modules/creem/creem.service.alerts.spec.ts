import { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { ThrottlerGuard } from "@nestjs/throttler";
import { createHmac } from "crypto";
import * as request from "supertest";
import { GlobalExceptionFilter } from "../../common/filters/GlobalExceptionFilter";
import { CreemController } from "./creem.controller";
import { CreemService } from "./creem.service";
import {
  WEBHOOK_SECRET,
  linked,
  setup,
  subscriptionPayload,
  event,
} from "../../../test/helpers/creem-service";

describe("CreemService webhook failure alerts", () => {
  it("rethrows a lookup failure and uses the webhook fallback", async () => {
    const { service, repository, alerts } = setup();
    const failure = new Error("connection lost");
    repository.findOne.mockRejectedValueOnce(failure);

    await expect(
      service.handleWebhookEvent(
        event("subscription.canceled", subscriptionPayload()),
      ),
    ).rejects.toBe(failure);
    expect(alerts.notify.mock.calls).toEqual([
      [{ category: "webhook_failed", id: "webhook" }],
    ]);
  });

  it.each([
    "subscription.paid",
    "subscription.update",
    "subscription.canceled",
  ])(
    "reports the local row and rethrows a failed %s write",
    async (eventType) => {
      const { service, repository, alerts } = setup();
      const failure = new Error("update failed");
      repository.findOne.mockResolvedValueOnce(linked());
      repository.update.mockRejectedValueOnce(failure);

      await expect(
        service.handleWebhookEvent(event(eventType, subscriptionPayload())),
      ).rejects.toBe(failure);
      expect(alerts.notify.mock.calls).toEqual([
        [{ category: "webhook_failed", id: "row-1" }],
      ]);
    },
  );

  it("acknowledges and reports an unknown product before lookup", async () => {
    const { service, repository, alerts } = setup();
    const payload = subscriptionPayload({ product: "prod_unknown" });

    await expect(
      service.handleWebhookEvent(event("subscription.paid", payload)),
    ).resolves.toBeUndefined();
    expect(repository.findOne).not.toHaveBeenCalled();
    expect(repository.update).not.toHaveBeenCalled();
    expect(alerts.notify.mock.calls).toEqual([
      [{ category: "payment_unapplied", id: "webhook" }],
    ]);
  });

  it("acknowledges and reports a missing subscription row", async () => {
    const { service, repository, alerts } = setup();
    repository.findOne.mockResolvedValueOnce(null);

    await expect(
      service.handleWebhookEvent(
        event("subscription.paid", subscriptionPayload()),
      ),
    ).resolves.toBeUndefined();
    expect(repository.update).not.toHaveBeenCalled();
    expect(alerts.notify.mock.calls).toEqual([
      [{ category: "payment_unapplied", id: "webhook", plan: "pro" }],
    ]);
  });
});

describe("Creem webhook HTTP responses when alert dispatch fails", () => {
  let app: INestApplication;
  const { service, alerts, repository } = setup();
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [CreemController],
      providers: [{ provide: CreemService, useValue: service }],
    })
      .overrideGuard(ThrottlerGuard)
      .useValue({ canActivate: () => true })
      .compile();
    app = module.createNestApplication({ rawBody: true });
    app.useGlobalFilters(new GlobalExceptionFilter());
    await app.init();
  });
  afterAll(async () => app.close());
  beforeEach(() => {
    alerts.notify.mockClear().mockImplementation(() => {
      throw new Error("alert unavailable");
    });
  });

  function postEnvelope(envelope: unknown, valid = true) {
    const body = JSON.stringify(envelope);
    const signature = createHmac("sha256", WEBHOOK_SECRET)
      .update(body)
      .digest("hex");
    return request(app.getHttpServer())
      .post("/creem/webhook")
      .set("Content-Type", "application/json")
      .set("creem-signature", valid ? signature : "invalid")
      .send(body);
  }

  function post(object: unknown, valid = true) {
    return postEnvelope(event("subscription.paid", object), valid);
  }

  it("preserves the 400 response for an invalid signed envelope", async () => {
    await postEnvelope({}).expect(400, {
      error: "Invalid webhook payload",
      errorCode: "WEBHOOK_PAYLOAD_INVALID",
    });
    expect(alerts.notify.mock.calls).toEqual([
      [{ category: "webhook_malformed", id: "envelope" }],
    ]);
  });

  it.each([
    subscriptionPayload(),
    subscriptionPayload({
      last_transaction: {
        id: "tran_first",
        created_at: 1728734327109,
        status: "paid",
      },
    }),
  ])("grants a successful first payment without an alert %#", async (data) => {
    repository.update.mockClear();
    await post(data).expect(200, { ok: true });
    expect(repository.update).toHaveBeenCalledWith(
      { id: "row-1" },
      expect.objectContaining({ plan: "pro" }),
    );
    expect(alerts.notify).not.toHaveBeenCalled();
  });

  it("acknowledges malformed events even if the alert fails", async () => {
    await post({}).expect(200, { ok: true });
    expect(alerts.notify.mock.calls).toEqual([
      [{ category: "webhook_malformed", id: "webhook" }],
    ]);
  });

  it("acknowledges unapplied payments even if the alert fails", async () => {
    repository.findOne.mockResolvedValueOnce(null);
    await post(
      subscriptionPayload({
        last_transaction: {
          id: "tran_first",
          created_at: 1728734327109,
          status: "paid",
        },
      }),
    ).expect(200, { ok: true });
    expect(alerts.notify.mock.calls).toEqual([
      [{ category: "payment_unapplied", id: "webhook", plan: "pro" }],
    ]);
  });

  it("keeps database failures retryable", async () => {
    repository.update.mockRejectedValueOnce(new Error("db offline"));
    await post(subscriptionPayload()).expect(500, {
      error: "Internal server error",
      errorCode: "INTERNAL_SERVER_ERROR",
    });
    expect(alerts.notify.mock.calls).toEqual([
      [{ category: "webhook_failed", id: "row-1" }],
    ]);
  });

  it("rejects an invalid signature without sending an alert", async () => {
    await post(subscriptionPayload(), false).expect(400);
    expect(alerts.notify).not.toHaveBeenCalled();
  });
});
