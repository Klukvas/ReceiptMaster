import { Injectable, Logger } from "@nestjs/common";
import { isUUID } from "class-validator";
import { ConfigService } from "@nestjs/config";

const adjustmentCategories = [
  "creem_dispute",
  "creem_cancel_billing",
  "creem_refund_review",
  "creem_payment_review",
] as const;

type OpsAlert =
  | { category: "public_pdf_failed"; id?: never; plan?: never }
  | {
      // trial_cap: the id is the UTC day the global trial grant cap was reached.
      category:
        | (typeof adjustmentCategories)[number]
        | "webhook_failed"
        | "webhook_malformed"
        | "pdf_failed"
        | "trial_cap";
      id: string;
      plan?: never;
    }
  | {
      category: "payment_unapplied";
      id: string;
      plan?: "pro" | "business";
    };

const categories = new Set<OpsAlert["category"]>([
  ...adjustmentCategories,
  "webhook_failed",
  "webhook_malformed",
  "payment_unapplied",
  "pdf_failed",
  "public_pdf_failed",
  "trial_cap",
]);

const TTL = 5 * 60_000;
const MAX_KEYS = 512;
const PER_MINUTE = 10;

// Reject extra fields even when a caller passes a variable instead of a literal.
type AlertPayload<T extends OpsAlert> = T &
  Record<Exclude<keyof T, keyof OpsAlert>, never>;

@Injectable()
export class OpsAlertsService {
  private readonly logger = new Logger(OpsAlertsService.name);
  private readonly token: string;
  private readonly chat: string;
  private readonly expires = new Map<string, number>();
  private readonly starts = new Map<OpsAlert["category"], number[]>();

  constructor(config: ConfigService) {
    this.token = config.get<string>("OPS_TELEGRAM_BOT_TOKEN")?.trim() ?? "";
    this.chat = config.get<string>("OPS_TELEGRAM_CHAT_ID")?.trim() ?? "";
  }

  notify<T extends OpsAlert>(alert: AlertPayload<T>): void {
    if (!this.token || !this.chat) return;
    // Keep even synchronous preparation failures outside the caller's path.
    void this.send(alert).catch(() => {
      // Fetch errors can include the full URL, including the bot credential.
      this.logger.warn("Operator alert delivery failed");
    });
  }

  private async send(alert: OpsAlert): Promise<void> {
    const { category } = alert;
    if (!categories.has(category)) return;
    if (
      adjustmentCategories.some((name) => name === category) &&
      !isUUID(alert.id)
    )
      return;
    const id = category === "public_pdf_failed" ? "" : cleanId(alert.id);
    const plan =
      category === "payment_unapplied" &&
      (alert.plan === "pro" || alert.plan === "business")
        ? alert.plan
        : "";
    if (!this.reserve(category, id, Date.now())) return;

    const response = await fetch(
      `https://api.telegram.org/bot${this.token}/sendMessage`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(5000),
        redirect: "error",
        body: JSON.stringify({
          chat_id: this.chat,
          text: [category, id, plan].filter(Boolean).join(" "),
        }),
      },
    );
    if (!response.ok) {
      this.logger.warn(
        `Operator alert delivery failed (HTTP ${response.status})`,
      );
    }
    // The response can contain chat details. Never parse or log it.
    await response.body?.cancel();
  }

  private reserve(
    category: OpsAlert["category"],
    id: string,
    now: number,
  ): boolean {
    for (const [key, until] of this.expires) {
      if (until <= now) this.expires.delete(key);
    }
    const key = `${category}:${id}`;
    if (this.expires.has(key)) return false;
    const recent = (this.starts.get(category) ?? []).filter(
      (start) => start > now - 60_000,
    );
    if (recent.length >= PER_MINUTE) return false;
    this.starts.set(category, [...recent, now]);
    if (this.expires.size >= MAX_KEYS) {
      this.expires.delete(this.expires.keys().next().value!);
    }
    this.expires.set(key, now + TTL);
    return true;
  }
}

function cleanId(value: string): string {
  if (value.includes("@")) return "";
  // Preserve the event type when no local subscription row was found.
  if (/^(checkout|subscription)\.[a-z_]+$/.test(value)) {
    return value.slice(0, 80);
  }
  return value
    .replace(/[^a-zA-Z0-9_-]/g, "")
    .replace(/^[-_]+/, "")
    .slice(0, 80)
    .replace(/[-_]+$/, "");
}

/** A synchronous provider failure must not change a webhook or PDF outcome. */
export function notifyOps(
  alerts: OpsAlertsService | undefined,
  alert: OpsAlert,
): void {
  try {
    alerts?.notify(alert);
  } catch {
    Logger.warn("Operator alert dispatch failed", OpsAlertsService.name);
  }
}
