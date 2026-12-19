import { Logger } from "@nestjs/common";
import {
  EmailMessageInvalidError,
  EmailPermanentError,
  EmailTransientError,
} from "./email.errors";
import {
  callsTo,
  configServiceFor,
  fullEmailEnv,
  jsonResponse,
  routeFetch,
  testMessage,
  timeoutError,
} from "./email.fixtures";
import type { EmailEnv } from "./email.config";
import { EmailSenderService } from "./email-sender.service";
import { SAME_KEY_RETRY_DELAY_MS } from "./retry-pause";

const NOON = Date.parse("2026-12-19T12:00:00.000Z");
const MINUTE = 60_000;

const resendOk = () => jsonResponse({ id: "re_1" });
const brevoOk = () => jsonResponse({ messageId: "<b1@relay>" }, 201);
const resendDown = () =>
  jsonResponse({ name: "application_error", message: "x" }, 503);
const brevoDown = () => jsonResponse({ code: "x", message: "x" }, 502);
const resendTimeout = (): Response => {
  throw timeoutError();
};

describe("EmailSenderService", () => {
  let fetchMock: jest.SpiedFunction<typeof fetch>;
  let clock: number;
  let warnLog: jest.SpyInstance;
  let errorLog: jest.SpyInstance;
  let pause: jest.Mock<Promise<void>, [number]>;

  const makeSender = (env: EmailEnv = fullEmailEnv) =>
    new EmailSenderService(configServiceFor(env), pause);
  const loggedEvents = (spy: jest.SpyInstance) =>
    spy.mock.calls.map(([line]) => String(line).split(" ")[0]);

  beforeEach(() => {
    clock = NOON;
    pause = jest.fn().mockResolvedValue(undefined);
    jest.spyOn(Date, "now").mockImplementation(() => clock);
    fetchMock = jest.spyOn(globalThis, "fetch");
    jest.spyOn(Logger.prototype, "log").mockImplementation();
    warnLog = jest.spyOn(Logger.prototype, "warn").mockImplementation();
    errorLog = jest.spyOn(Logger.prototype, "error").mockImplementation();
  });
  afterEach(() => jest.restoreAllMocks());

  describe("failover", () => {
    it("sends through the primary when it accepts", async () => {
      routeFetch(fetchMock, { resend: [resendOk] });

      const result = await makeSender().send(testMessage());

      expect(result).toEqual({
        status: "sent",
        provider: "resend",
        providerMessageId: "re_1",
        failedOver: false,
        attempts: [
          expect.objectContaining({ provider: "resend", outcome: "sent" }),
        ],
      });
      expect(callsTo(fetchMock, "brevo")).toHaveLength(0);
    });

    it("fails over at once on a 5xx, without an idempotency key for Brevo", async () => {
      routeFetch(fetchMock, { resend: [resendDown], brevo: [brevoOk] });

      const result = await makeSender().send(testMessage());

      expect(result).toMatchObject({
        status: "sent",
        provider: "brevo",
        failedOver: true,
      });
      expect(callsTo(fetchMock, "resend")).toHaveLength(1);
      expect(callsTo(fetchMock, "brevo")[0].headers).not.toHaveProperty(
        "Idempotency-Key",
      );
    });

    it("fails over on Resend's unverified-domain 403 and logs it as misconfiguration", async () => {
      routeFetch(fetchMock, {
        resend: [
          () =>
            jsonResponse(
              { name: "validation_error", message: "domain not verified" },
              403,
            ),
        ],
        brevo: [brevoOk],
      });

      await expect(makeSender().send(testMessage())).resolves.toMatchObject({
        provider: "brevo",
      });
      expect(loggedEvents(errorLog)).toContain("email.provider.misconfigured");
    });

    it("stops on a permanent rejection without trying Brevo", async () => {
      routeFetch(fetchMock, {
        resend: [
          () =>
            jsonResponse(
              { name: "validation_error", message: "Invalid `to` field." },
              422,
            ),
        ],
        brevo: [brevoOk],
      });

      const failure = await makeSender()
        .send(testMessage())
        .catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(EmailPermanentError);
      expect(failure).toMatchObject({
        retryable: false,
        kind: "password_reset",
      });
      expect(callsTo(fetchMock, "brevo")).toHaveLength(0);
    });

    it("throws a transient error when every provider fails", async () => {
      routeFetch(fetchMock, { resend: [resendDown], brevo: [brevoDown] });

      const failure = await makeSender()
        .send(testMessage())
        .catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(EmailTransientError);
      expect(failure).toMatchObject({
        retryable: true,
        retryAfterMs: MINUTE,
        attempts: [
          expect.objectContaining({ provider: "resend" }),
          expect.objectContaining({ provider: "brevo" }),
        ],
      });
    });

    it("retries an ambiguous Resend timeout once with the same key, then fails over", async () => {
      routeFetch(fetchMock, { resend: [resendTimeout], brevo: [brevoOk] });
      const message = testMessage();

      const result = await makeSender().send(message);

      const resendCalls = callsTo(fetchMock, "resend");
      expect(resendCalls).toHaveLength(2);
      for (const call of resendCalls)
        expect(call.headers).toMatchObject({
          "Idempotency-Key": message.idempotencyKey,
        });
      expect(pause).toHaveBeenCalledTimes(1);
      expect(pause).toHaveBeenCalledWith(SAME_KEY_RETRY_DELAY_MS);
      expect(SAME_KEY_RETRY_DELAY_MS).toBe(1_500);
      expect(result).toMatchObject({ provider: "brevo", failedOver: true });
      if (result.status !== "sent") throw new Error("expected a send");
      expect(result.attempts.map(({ outcome }) => outcome)).toEqual([
        "ambiguous",
        "ambiguous",
        "sent",
      ]);
    });

    it("retries a concurrent idempotent request and keeps Resend when it then answers", async () => {
      routeFetch(fetchMock, {
        resend: [
          () =>
            jsonResponse(
              { name: "concurrent_idempotent_requests", message: "x" },
              409,
            ),
          resendOk,
        ],
        brevo: [brevoOk],
      });

      await expect(makeSender().send(testMessage())).resolves.toMatchObject({
        provider: "resend",
        failedOver: false,
      });
      expect(callsTo(fetchMock, "resend")).toHaveLength(2);
      expect(callsTo(fetchMock, "brevo")).toHaveLength(0);
    });

    it("waits before the same-key retry instead of repeating at once", async () => {
      let releasePause: () => void = () => undefined;
      pause.mockReturnValue(
        new Promise<void>((resolve) => (releasePause = resolve)),
      );
      routeFetch(fetchMock, { resend: [resendTimeout, resendOk] });

      const sending = makeSender().send(testMessage());
      await new Promise((resolve) => setImmediate(resolve));
      expect(callsTo(fetchMock, "resend")).toHaveLength(1);

      releasePause();
      await expect(sending).resolves.toMatchObject({ provider: "resend" });
      expect(callsTo(fetchMock, "resend")).toHaveLength(2);
    });

    it("counts a 2xx without an id as sent and never offers it to Brevo", async () => {
      routeFetch(fetchMock, {
        resend: [() => jsonResponse({}, 200)],
        brevo: [brevoOk],
      });

      await expect(makeSender().send(testMessage())).resolves.toMatchObject({
        status: "sent",
        provider: "resend",
        providerMessageId: null,
      });
      expect(callsTo(fetchMock, "brevo")).toHaveLength(0);
    });

    it("never repeats an ambiguous Brevo send", async () => {
      routeFetch(fetchMock, {
        brevo: [
          () => {
            throw timeoutError();
          },
        ],
        resend: [resendOk],
      });

      const result = await makeSender({
        ...fullEmailEnv,
        EMAIL_PRIMARY_PROVIDER: "brevo",
      }).send(testMessage());

      expect(callsTo(fetchMock, "brevo")).toHaveLength(1);
      expect(result).toMatchObject({ provider: "resend", failedOver: true });
    });
  });

  describe("cooldown", () => {
    it("skips a failed provider for a minute, then tries it again", async () => {
      routeFetch(fetchMock, {
        resend: [resendDown, resendOk],
        brevo: [brevoOk],
      });
      const sender = makeSender();
      await sender.send(testMessage());

      clock = NOON + 30_000;
      await expect(sender.send(testMessage())).resolves.toMatchObject({
        provider: "brevo",
      });
      expect(callsTo(fetchMock, "resend")).toHaveLength(1);

      clock = NOON + MINUTE;
      await expect(sender.send(testMessage())).resolves.toMatchObject({
        provider: "resend",
        failedOver: false,
      });
      expect(callsTo(fetchMock, "resend")).toHaveLength(2);
    });

    it("keeps a provider whose quota is spent out until UTC midnight, at most 6 hours", async () => {
      routeFetch(fetchMock, {
        resend: [
          () =>
            jsonResponse({ name: "daily_quota_exceeded", message: "x" }, 429),
        ],
        brevo: [brevoOk],
      });
      const sender = makeSender();
      await sender.send(testMessage());
      expect(loggedEvents(errorLog)).toContain("email.provider.quota");

      clock = NOON + 6 * 60 * MINUTE - 1;
      await sender.send(testMessage());
      expect(callsTo(fetchMock, "resend")).toHaveLength(1);

      clock = NOON + 6 * 60 * MINUTE;
      await sender.send(testMessage());
      expect(callsTo(fetchMock, "resend")).toHaveLength(2);
    });

    it("keeps a fresh cooldown when a send that started earlier succeeds late", async () => {
      let answerSlowSend: (response: Response) => void = () => undefined;
      routeFetch(fetchMock, {
        resend: [
          () => new Promise<Response>((resolve) => (answerSlowSend = resolve)),
          () =>
            jsonResponse({ name: "daily_quota_exceeded", message: "x" }, 429),
        ],
        brevo: [brevoOk],
      });
      const sender = makeSender();
      const slow = sender.send(testMessage({ idempotencyKey: "slow:1" }));
      await new Promise((resolve) => setImmediate(resolve));

      clock = NOON + 1_000;
      await sender.send(testMessage({ idempotencyKey: "quota:1" }));
      answerSlowSend(resendOk());
      await expect(slow).resolves.toMatchObject({ provider: "resend" });

      clock = NOON + 2_000;
      await expect(
        sender.send(testMessage({ idempotencyKey: "next:1" })),
      ).resolves.toMatchObject({ provider: "brevo" });
      expect(callsTo(fetchMock, "resend")).toHaveLength(2);
    });

    it("tries every provider anyway when all are cooling down", async () => {
      routeFetch(fetchMock, {
        resend: [resendDown, resendOk],
        brevo: [brevoDown, brevoOk],
      });
      const sender = makeSender();
      await sender.send(testMessage()).catch(() => undefined);

      clock = NOON + 10_000;
      await expect(sender.send(testMessage())).resolves.toMatchObject({
        provider: "resend",
      });
    });
  });

  describe("daily budget", () => {
    const capped = {
      ...fullEmailEnv,
      EMAIL_RESEND_DAILY_CAP: "2",
      EMAIL_BREVO_DAILY_CAP: "2",
    };
    const welcome = testMessage({
      kind: "welcome",
      idempotencyKey: "welcome:user-1",
    });

    it("moves welcome mail on at half the cap, then skips it, and keeps resets going", async () => {
      routeFetch(fetchMock, { resend: [resendOk], brevo: [brevoOk] });
      const sender = makeSender(capped);

      await expect(sender.send(welcome)).resolves.toMatchObject({
        provider: "resend",
      });
      await expect(sender.send(welcome)).resolves.toMatchObject({
        provider: "brevo",
      });
      await expect(sender.send(welcome)).resolves.toEqual({
        status: "skipped",
        reason: "budget",
      });
      await expect(sender.send(testMessage())).resolves.toMatchObject({
        provider: "resend",
      });
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(
        loggedEvents(errorLog).filter(
          (event) => event === "email.budget.skipped",
        ),
      ).toHaveLength(1);
      expect(loggedEvents(warnLog)).toContain("email.budget.provider_skipped");
      expect(loggedEvents(warnLog)).not.toContain("email.budget.skipped");
    });

    it("warns, without an error, when a spent provider is passed over and the next one delivers", async () => {
      routeFetch(fetchMock, { resend: [resendOk], brevo: [brevoOk] });
      const sender = makeSender(capped);
      await sender.send(welcome);

      await expect(sender.send(welcome)).resolves.toMatchObject({
        provider: "brevo",
      });

      expect(loggedEvents(warnLog)).toContain("email.budget.provider_skipped");
      expect(loggedEvents(errorLog)).not.toContain("email.budget.skipped");
    });

    it("reserves a slot before each attempt, so a concurrent burst cannot overshoot", async () => {
      routeFetch(fetchMock, { resend: [resendOk], brevo: [brevoOk] });
      const sender = makeSender({
        ...fullEmailEnv,
        EMAIL_RESEND_DAILY_CAP: "4",
        EMAIL_BREVO_DAILY_CAP: "2",
      });

      const results = await Promise.all(
        Array.from({ length: 10 }, (_, index) =>
          sender.send(
            testMessage({
              kind: "welcome",
              idempotencyKey: `welcome:${index}`,
            }),
          ),
        ),
      );

      const statuses = results.map((result) =>
        result.status === "sent" ? result.provider : result.status,
      );
      expect(statuses.filter((status) => status === "resend")).toHaveLength(2);
      expect(statuses.filter((status) => status === "brevo")).toHaveLength(1);
      expect(statuses.filter((status) => status === "skipped")).toHaveLength(7);
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    it("gives the slot back when the provider does not accept the message", async () => {
      routeFetch(fetchMock, {
        resend: [resendDown, resendOk],
        brevo: [brevoOk],
      });
      const sender = makeSender(capped);

      await expect(sender.send(welcome)).resolves.toMatchObject({
        provider: "brevo",
      });
      clock = NOON + MINUTE;
      await expect(sender.send(welcome)).resolves.toMatchObject({
        provider: "resend",
      });
    });
  });

  describe("budget slots after an ambiguous outcome", () => {
    it("keeps the slot, since the provider may have accepted the message", async () => {
      routeFetch(fetchMock, {
        resend: [resendTimeout, resendTimeout, resendOk],
        brevo: [brevoOk],
      });
      const sender = makeSender({
        ...fullEmailEnv,
        EMAIL_RESEND_DAILY_CAP: "2",
        EMAIL_BREVO_DAILY_CAP: "2",
      });
      const welcome = (n: number) =>
        testMessage({ kind: "welcome", idempotencyKey: `welcome:${n}` });

      await expect(sender.send(welcome(1))).resolves.toMatchObject({
        provider: "brevo",
      });
      clock = NOON + 30 * MINUTE;

      await expect(sender.send(welcome(2))).resolves.toEqual({
        status: "skipped",
        reason: "budget",
      });
      expect(callsTo(fetchMock, "resend")).toHaveLength(2);
    });
  });

  describe("recipients", () => {
    it.each(["a&b@example.com", "user@пошта.укр"])(
      "sends to %p, an address registration accepts",
      async (email) => {
        routeFetch(fetchMock, { resend: [resendOk] });

        await expect(
          makeSender().send(testMessage({ to: { email, userId: "user-1" } })),
        ).resolves.toMatchObject({ status: "sent" });
        expect(
          JSON.parse(String(callsTo(fetchMock, "resend")[0].body)).to,
        ).toEqual([email]);
      },
    );
  });

  describe("configuration", () => {
    it("is dormant without keys: boots, warns once and sends nothing", async () => {
      const sender = makeSender({ EMAIL_FROM: "no-reply@example.test" });

      expect(sender.isEnabled()).toBe(false);
      expect(sender.providers()).toEqual([]);
      await expect(sender.send(testMessage())).resolves.toEqual({
        status: "dormant",
      });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(loggedEvents(warnLog)).toEqual(["email.dormant"]);
    });

    it("is dormant with a malformed sender, logging an error instead of failing boot", async () => {
      const sender = makeSender({ ...fullEmailEnv, EMAIL_FROM: "Receipt <x" });

      expect(sender.isEnabled()).toBe(false);
      expect(loggedEvents(errorLog)).toEqual(["email.config.invalid"]);
      await expect(sender.send(testMessage())).resolves.toEqual({
        status: "dormant",
      });
    });

    it("uses a single configured provider with nothing to fail over to", async () => {
      routeFetch(fetchMock, { brevo: [brevoDown] });
      const sender = makeSender({
        BREVO_API_KEY: fullEmailEnv.BREVO_API_KEY,
        EMAIL_FROM: fullEmailEnv.EMAIL_FROM,
      });

      expect(sender.providers()).toEqual(["brevo"]);
      await expect(sender.send(testMessage())).rejects.toBeInstanceOf(
        EmailTransientError,
      );
      expect(callsTo(fetchMock, "resend")).toHaveLength(0);
    });

    it.each([
      ["a line break in the subject", { subject: "Hi\r\nBcc: x@y.test" }],
      ["a blank subject", { subject: "  " }],
      ["a bad idempotency key", { idempotencyKey: "has spaces" }],
      [
        "two recipients",
        { to: { email: "a@example.test, b@example.test", userId: null } },
      ],
      ["an empty text part", { text: "" }],
      [
        "a quoted local part with a line break",
        { to: { email: '"a\r\nb"@example.test', userId: null } },
      ],
    ])(
      "refuses a message with %s before any request",
      async (_name, change) => {
        await expect(
          makeSender().send(testMessage(change)),
        ).rejects.toBeInstanceOf(EmailMessageInvalidError);
        expect(fetchMock).not.toHaveBeenCalled();
      },
    );
  });
});
