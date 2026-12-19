import { Request } from "express";
import { PasswordResetController } from "./password-reset.controller";
import { PasswordResetService } from "./password-reset.service";

describe("PasswordResetController.request", () => {
  let controller: PasswordResetController;
  let passwordReset: { requestReset: jest.Mock };

  const body = { email: "jane@example.test", locale: "en" as const };
  const fakeRequest = (parts: Record<string, unknown>) =>
    parts as unknown as Request;

  beforeEach(() => {
    passwordReset = { requestReset: jest.fn().mockResolvedValue(undefined) };
    controller = new PasswordResetController(
      passwordReset as unknown as PasswordResetService,
    );
  });

  it("passes req.ip as the client address", async () => {
    await controller.request(
      body,
      fakeRequest({ ip: "203.0.113.7", socket: { remoteAddress: "10.0.0.1" } }),
    );

    expect(passwordReset.requestReset).toHaveBeenCalledWith({
      ...body,
      clientIp: "203.0.113.7",
    });
  });

  it("falls back to the socket address when req.ip is missing", async () => {
    await controller.request(
      body,
      fakeRequest({ ip: undefined, socket: { remoteAddress: "10.0.0.1" } }),
    );

    expect(passwordReset.requestReset).toHaveBeenCalledWith({
      ...body,
      clientIp: "10.0.0.1",
    });
  });

  it("passes null when no address is known", async () => {
    await controller.request(body, fakeRequest({ ip: undefined, socket: {} }));

    expect(passwordReset.requestReset).toHaveBeenCalledWith({
      ...body,
      clientIp: null,
    });
  });
});
