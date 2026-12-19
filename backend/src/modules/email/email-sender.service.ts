import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { EnvConfig } from "../../config/env.schema";
import { DailyBudget } from "./daily-budget";
import {
  type EmailEnv,
  type EmailSenderIdentity,
  resolveEmailConfig,
} from "./email.config";
import { EmailPermanentError, EmailTransientError } from "./email.errors";
import { emitEmailLog, idempotencyRef, maskRecipient } from "./email-log";
import { assertValidEmailMessage } from "./email-message.validation";
import type {
  EmailAttempt,
  EmailKind,
  EmailMessage,
  EmailProviderName,
  EmailSendResult,
  EmailSender,
} from "./email.types";
import {
  type CircuitFailure,
  ProviderCircuit,
  cooldownFor,
} from "./provider-circuit";
import { BrevoProvider } from "./providers/brevo.provider";
import type {
  EmailProvider,
  ProviderOutcome,
} from "./providers/email-provider";
import { ResendProvider } from "./providers/resend.provider";
import {
  EMAIL_RETRY_PAUSE,
  type RetryPause,
  SAME_KEY_RETRY_DELAY_MS,
  waitFor,
} from "./retry-pause";

const PROVIDER_FACTORIES: Readonly<
  Record<EmailProviderName, (apiKey: string) => EmailProvider>
> = {
  resend: (apiKey) => new ResendProvider(apiKey),
  brevo: (apiKey) => new BrevoProvider(apiKey),
};

type FailedOutcome = Extract<
  ProviderOutcome,
  { kind: "provider_failure" | "ambiguous" }
>;

/** What every log line about one message carries. Never the address itself or the key. */
type MessageContext = {
  readonly kind: EmailKind;
  readonly ref: string;
  readonly userId: string | null;
  readonly to: string;
};

interface SenderIdentity {
  readonly from: EmailSenderIdentity;
  readonly replyTo: string | null;
}

function readEmailEnv(configService: ConfigService<EnvConfig>): EmailEnv {
  return {
    RESEND_API_KEY: configService.get("RESEND_API_KEY"),
    BREVO_API_KEY: configService.get("BREVO_API_KEY"),
    EMAIL_FROM: configService.get("EMAIL_FROM"),
    EMAIL_REPLY_TO: configService.get("EMAIL_REPLY_TO"),
    EMAIL_PRIMARY_PROVIDER: configService.get("EMAIL_PRIMARY_PROVIDER"),
    EMAIL_RESEND_DAILY_CAP: configService.get("EMAIL_RESEND_DAILY_CAP"),
    EMAIL_BREVO_DAILY_CAP: configService.get("EMAIL_BREVO_DAILY_CAP"),
  };
}

/**
 * Sends through the configured providers in order. One rule: an ambiguous outcome on a provider
 * that honours idempotency keys is retried once with the same key after a short pause, any other
 * provider-side failure moves on at once, and a rejection of the message itself stops without
 * failover. Any 2xx is "sent": an accepted message is never offered to another provider.
 */
@Injectable()
export class EmailSenderService implements EmailSender {
  private readonly logger = new Logger(EmailSenderService.name);
  private readonly identity: SenderIdentity | null;
  private readonly chain: readonly EmailProvider[];
  private readonly circuit = new ProviderCircuit();
  private readonly budget: DailyBudget;

  constructor(
    configService: ConfigService<EnvConfig>,
    @Optional()
    @Inject(EMAIL_RETRY_PAUSE)
    private readonly pause: RetryPause = waitFor,
  ) {
    const { config, problems } = resolveEmailConfig(
      readEmailEnv(configService),
    );
    for (const { key, problem } of problems)
      emitEmailLog(this.logger, "error", "email.config.invalid", {
        key,
        problem,
      });
    this.budget = new DailyBudget(config.dailyCaps);
    if (config.status === "dormant") {
      emitEmailLog(this.logger, "warn", "email.dormant", {
        reason: config.reason,
      });
      this.identity = null;
      this.chain = [];
      return;
    }
    this.identity = { from: config.from, replyTo: config.replyTo };
    this.chain = config.providers.map(({ name, apiKey }) =>
      PROVIDER_FACTORIES[name](apiKey),
    );
  }

  isEnabled(): boolean {
    return this.identity !== null;
  }

  providers(): readonly EmailProviderName[] {
    return this.chain.map(({ name }) => name);
  }

  async send(message: EmailMessage): Promise<EmailSendResult> {
    assertValidEmailMessage(message);
    const context: MessageContext = {
      kind: message.kind,
      ref: idempotencyRef(message.idempotencyKey),
      userId: message.to.userId,
      to: maskRecipient(message.to.email),
    };
    if (this.identity === null) {
      emitEmailLog(this.logger, "log", "email.dormant", context);
      return { status: "dormant" };
    }
    const order = this.chooseProviders(message.kind, context);
    if (order.length === 0) return this.skippedForBudget(context);
    return this.deliver(message, order, context);
  }

  private chooseProviders(
    kind: EmailKind,
    context: MessageContext,
  ): readonly EmailProvider[] {
    const now = Date.now();
    const affordable = this.chain.filter((provider) =>
      this.budget.allows(provider.name, kind, now),
    );
    for (const provider of this.chain.filter((p) => !affordable.includes(p)))
      this.logBudgetSkip(provider.name, context);
    const ready = affordable.filter(
      (provider) => !this.circuit.isSkipped(provider.name, now),
    );
    if (ready.length > 0 || affordable.length === 0) return ready;
    // A direct send has no later retry, so a provider still cooling down beats not sending.
    emitEmailLog(this.logger, "warn", "email.circuit.all_open", context);
    return affordable;
  }

  private async deliver(
    message: EmailMessage,
    order: readonly EmailProvider[],
    context: MessageContext,
  ): Promise<EmailSendResult> {
    const attempts: EmailAttempt[] = [];
    for (const provider of order) {
      // Reserved with nothing awaited since the check, so concurrent sends cannot overshoot.
      const reservation = this.budget.tryReserve(
        provider.name,
        message.kind,
        Date.now(),
      );
      if (reservation === null) {
        this.logBudgetSkip(provider.name, context);
        continue;
      }
      const startedAt = Date.now();
      const firstAttempt = attempts.length;
      const outcome = await this.tryProvider(
        provider,
        message,
        attempts,
        context,
      );
      if (outcome.kind === "sent")
        return this.delivered(
          provider.name,
          outcome,
          startedAt,
          attempts,
          context,
        );
      // After an ambiguous attempt the provider may have accepted the message and spent quota.
      const mayHaveBeenAccepted = attempts
        .slice(firstAttempt)
        .some((attempt) => attempt.outcome === "ambiguous");
      if (!mayHaveBeenAccepted) this.budget.release(reservation);
      if (outcome.kind === "permanent")
        throw this.rejected(message.kind, attempts, context);
      this.openCircuit(provider.name, outcome);
    }
    if (attempts.length === 0) return this.skippedForBudget(context);
    throw this.exhausted(message.kind, order, attempts, context);
  }

  /** Warn only: another provider may still deliver; skippedForBudget reports a lost message. */
  private logBudgetSkip(
    provider: EmailProviderName,
    context: MessageContext,
  ): void {
    emitEmailLog(this.logger, "warn", "email.budget.provider_skipped", {
      ...context,
      provider,
      usedToday: this.budget.usedToday(provider, Date.now()),
    });
  }

  /** Error level: no provider had budget left, so a real user is not getting this mail. */
  private skippedForBudget(context: MessageContext): EmailSendResult {
    emitEmailLog(this.logger, "error", "email.budget.skipped", context);
    return { status: "skipped", reason: "budget" };
  }

  private async tryProvider(
    provider: EmailProvider,
    message: EmailMessage,
    attempts: EmailAttempt[],
    context: MessageContext,
  ): Promise<ProviderOutcome> {
    const first = await this.attempt(provider, message, attempts, context);
    if (first.kind !== "ambiguous" || !provider.honoursIdempotencyKey)
      return first;
    // Same key: if the first request was accepted, the provider answers without sending again.
    await this.pause(SAME_KEY_RETRY_DELAY_MS);
    return this.attempt(provider, message, attempts, context);
  }

  private async attempt(
    provider: EmailProvider,
    message: EmailMessage,
    attempts: EmailAttempt[],
    context: MessageContext,
  ): Promise<ProviderOutcome> {
    const startedAt = Date.now();
    const { from, replyTo } = this.identity;
    const outcome = await provider.send({ message, from, replyTo });
    const attempt: EmailAttempt = {
      provider: provider.name,
      outcome: outcome.kind,
      httpStatus: outcome.httpStatus,
      code: outcome.code,
      durationMs: Date.now() - startedAt,
    };
    attempts.push(attempt);
    const level = outcome.kind === "sent" ? "log" : "warn";
    emitEmailLog(this.logger, level, "email.attempt", {
      ...context,
      ...attempt,
    });
    return outcome;
  }

  private delivered(
    provider: EmailProviderName,
    { messageId }: Extract<ProviderOutcome, { kind: "sent" }>,
    startedAt: number,
    attempts: readonly EmailAttempt[],
    context: MessageContext,
  ): EmailSendResult {
    if (this.circuit.close(provider, startedAt))
      emitEmailLog(this.logger, "log", "email.circuit.close", { provider });
    const failedOver = provider !== this.chain[0].name;
    emitEmailLog(this.logger, "log", "email.sent", {
      ...context,
      provider,
      failedOver,
      attempts: attempts.length,
    });
    return {
      status: "sent",
      provider,
      providerMessageId: messageId,
      failedOver,
      attempts: [...attempts],
    };
  }

  private openCircuit(
    provider: EmailProviderName,
    outcome: FailedOutcome,
  ): void {
    const now = Date.now();
    const failure: CircuitFailure =
      outcome.kind === "ambiguous" ? "ambiguous" : outcome.failure;
    const retryAfterMs =
      outcome.kind === "provider_failure" ? outcome.retryAfterMs : null;
    const cooldownMs = cooldownFor(failure, retryAfterMs, now);
    this.circuit.open(provider, cooldownMs, now);
    const { httpStatus, code } = outcome;
    emitEmailLog(this.logger, "warn", "email.circuit.open", {
      provider,
      failure,
      cooldownMs,
      code,
    });
    if (failure === "auth")
      emitEmailLog(this.logger, "error", "email.provider.misconfigured", {
        provider,
        httpStatus,
        code,
      });
    if (failure === "quota")
      emitEmailLog(this.logger, "error", "email.provider.quota", {
        provider,
        httpStatus,
        code,
      });
  }

  private rejected(
    kind: EmailKind,
    attempts: readonly EmailAttempt[],
    context: MessageContext,
  ): EmailPermanentError {
    emitEmailLog(this.logger, "warn", "email.failed", {
      ...context,
      reason: "rejected",
      attempts: attempts.length,
    });
    return new EmailPermanentError(
      "The email provider rejected the message",
      kind,
      [...attempts],
    );
  }

  private exhausted(
    kind: EmailKind,
    order: readonly EmailProvider[],
    attempts: readonly EmailAttempt[],
    context: MessageContext,
  ): EmailTransientError {
    const now = Date.now();
    const reopenTimes = order.map(
      ({ name }) => this.circuit.reopensAt(name) ?? now,
    );
    const retryAfterMs = Math.max(0, Math.min(...reopenTimes) - now);
    emitEmailLog(this.logger, "error", "email.failed", {
      ...context,
      reason: "all_providers_failed",
      attempts: attempts.length,
      retryAfterMs,
    });
    return new EmailTransientError(
      "No email provider accepted the message",
      kind,
      [...attempts],
      retryAfterMs,
    );
  }
}
