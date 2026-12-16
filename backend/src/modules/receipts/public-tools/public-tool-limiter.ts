import { HttpException, Injectable } from "@nestjs/common";
import { ApiErrorResponse } from "../../../common/errors/ApiError";
import { PlaywrightPdfGenerator } from "../services/playwright-pdf-generator.service";

@Injectable()
export class PublicToolLimiter {
  private running = false;
  private starts: number[] = [];
  constructor(private readonly generator: PlaywrightPdfGenerator) {}

  async run<T>(render: () => Promise<T>): Promise<T> {
    const now = Date.now();
    this.starts = this.starts.filter((start) => start > now - 60_000);
    if (this.starts.length >= 20)
      throw this.rateLimited(Math.ceil((this.starts[0] + 60_000 - now) / 1000));
    if (this.running) throw this.rateLimited(3);
    this.assertRendererAvailable();
    this.running = true;
    this.starts.push(now);
    try {
      return await render();
    } catch (error) {
      const status =
        error instanceof ApiErrorResponse
          ? error.statusCode
          : error instanceof HttpException
            ? error.getStatus()
            : undefined;
      // Only this run can append a start while it holds the slot.
      if (
        status >= 400 &&
        status < 500 &&
        this.starts[this.starts.length - 1] === now
      )
        this.starts.pop();
      throw error;
    } finally {
      this.running = false;
    }
  }

  assertRendererAvailable() {
    if (this.generator.inFlight > 0) throw this.rateLimited(3);
  }

  private rateLimited(retryAfterSeconds: number) {
    return new ApiErrorResponse("PDF renderer busy", "RATE_LIMITED", 429, {
      retryAfterSeconds,
    });
  }
}
