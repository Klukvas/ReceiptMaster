import { BadRequestException } from "@nestjs/common";
import { ApiErrors } from "../../../common/errors/ApiError";
import { PublicToolLimiter } from "./public-tool-limiter";
import { PlaywrightPdfGenerator } from "../services/playwright-pdf-generator.service";

describe("public render admission", () => {
  const generator = { inFlight: 0 };
  let limiter: PublicToolLimiter;
  const render = jest.fn(async () => 1);
  beforeEach(() => {
    generator.inFlight = 0;
    limiter = new PublicToolLimiter(generator as PlaywrightPdfGenerator);
    render.mockClear();
  });
  it("yields to paid renders before preparing anything", async () => {
    generator.inFlight = 1;
    await expect(limiter.run(render)).rejects.toMatchObject({
      statusCode: 429,
      errorCode: "RATE_LIMITED",
      details: { retryAfterSeconds: 3 },
    });
    expect(render).not.toHaveBeenCalled();
  });
  it("rejects a second tool and releases the slot after failure", async () => {
    let fail: (error: Error) => void;
    const first = limiter.run(
      () =>
        new Promise((_, reject) => {
          fail = reject;
        }),
    );
    await expect(limiter.run(render)).rejects.toMatchObject({
      statusCode: 429,
    });
    fail(new Error("render failed"));
    await expect(first).rejects.toThrow("render failed");
    await expect(limiter.run(render)).resolves.toBe(1);
  });
  it("refunds only the admitted run on client errors and a late busy check", async () => {
    for (let i = 0; i < 19; i++) await limiter.run(render);
    for (const error of [
      new BadRequestException(),
      ApiErrors.DOCUMENT_REQUISITES_MISSING("invoice", ["seller.iban"], []),
    ]) {
      await expect(
        limiter.run(async () => {
          throw error;
        }),
      ).rejects.toBe(error);
    }
    await expect(
      limiter.run(async () => {
        generator.inFlight = 1;
        limiter.assertRendererAvailable();
      }),
    ).rejects.toMatchObject({ statusCode: 429 });
    generator.inFlight = 0;
    await expect(limiter.run(render)).resolves.toBe(1);
    await expect(limiter.run(render)).rejects.toMatchObject({
      statusCode: 429,
    });
  });

  it("expires individual starts after 60 seconds", async () => {
    jest.useFakeTimers().setSystemTime(0);
    try {
      await limiter.run(render);
      jest.setSystemTime(1000);
      for (let i = 1; i < 20; i++) await limiter.run(render);
      jest.setSystemTime(59_100);
      await expect(limiter.run(render)).rejects.toMatchObject({
        details: { retryAfterSeconds: 1 },
      });
      jest.setSystemTime(60_000);
      await limiter.run(render);
      await expect(limiter.run(render)).rejects.toMatchObject({
        details: { retryAfterSeconds: 1 },
      });
    } finally {
      jest.useRealTimers();
    }
  });
});
