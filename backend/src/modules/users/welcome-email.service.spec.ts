import { Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import {
  RESET_USER_EMAIL,
  RESET_USER_ID,
  capturingSender,
  type CapturingSender,
} from "./password-reset.fixtures";
import { WelcomeEmailService } from "./welcome-email.service";

const ACCOUNT = { id: RESET_USER_ID, email: RESET_USER_EMAIL };
const flush = () => new Promise((resolve) => setImmediate(resolve));

describe("WelcomeEmailService", () => {
  let sender: CapturingSender;
  let warn: jest.SpyInstance;
  let service: WelcomeEmailService;

  beforeEach(() => {
    sender = capturingSender();
    warn = jest.spyOn(Logger.prototype, "warn").mockImplementation();
    const config = {
      get: (key: string) =>
        key === "FRONTEND_URL" ? "https://app.example.test" : undefined,
    };
    service = new WelcomeEmailService(
      config as unknown as ConfigService,
      sender,
    );
  });

  afterEach(() => jest.restoreAllMocks());

  it("sends one welcome email keyed by the user id, linking to the configured app", async () => {
    service.sendDetached(ACCOUNT, "ru");
    await flush();

    expect(sender.sent).toHaveLength(1);
    const [message] = sender.sent;
    expect(message).toMatchObject({
      kind: "welcome",
      locale: "ru",
      to: { email: RESET_USER_EMAIL, userId: RESET_USER_ID },
      idempotencyKey: `welcome:${RESET_USER_ID}`,
    });
    expect(message.html).toContain('href="https://app.example.test"');
  });

  it("falls back to English without a locale", async () => {
    service.sendDetached(ACCOUNT);
    await flush();

    expect(sender.sent[0].locale).toBe("en");
  });

  it("returns before the provider answers", () => {
    jest.spyOn(sender, "send").mockReturnValue(new Promise(() => undefined));

    expect(service.sendDetached(ACCOUNT, "uk")).toBeUndefined();
    expect(sender.send).toHaveBeenCalledTimes(1);
  });

  it("never throws: a failing provider is only logged, without the address", async () => {
    jest.spyOn(sender, "send").mockRejectedValue(new Error("quota"));

    expect(() => service.sendDetached(ACCOUNT, "uk")).not.toThrow();
    await flush();

    expect(warn).toHaveBeenCalledWith(
      `welcome_email.failed user=${RESET_USER_ID} Error`,
    );
    expect(JSON.stringify(warn.mock.calls)).not.toContain(RESET_USER_EMAIL);
  });
});
