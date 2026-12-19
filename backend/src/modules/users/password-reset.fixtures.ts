import type { EmailMessage, EmailSender } from "../email/email.types";
import {
  PasswordResetStore,
  PasswordResetStoreError,
  type PasswordResetRecord,
  type RateCounter,
} from "./password-reset-store";

/** Test doubles for the password reset specs. No value here is a real account or secret. */
export const RESET_USER_ID = "7f1c3c52-3f0e-4d6e-9a59-2f3c1b9f0a11";
export const RESET_USER_EMAIL = "jane.reset@customer.example";
export const RESET_PASSWORD_HASH =
  "$2b$10$fixtureFixtureFixtureFixtureFixtureFixtureFixtureFi";
/** Stands in for JWT_SECRET, from which the rate-limit key is derived. */
export const RESET_TEST_SECRET = "test-only-jwt-secret-LEAKCHECK-0123456789";

/** Lets the detached part of a reset request (store, render, send) run to its end. */
export const flushDetached = (): Promise<void> =>
  new Promise((resolve) => setImmediate(resolve));

type StoreSurface = Pick<PasswordResetStore, "save" | "take" | "countRequests">;

/** Behaves like the Redis store (single-use take, per-key counters that never expire); `down` fails every call. */
export class InMemoryResetStore implements StoreSurface {
  readonly records = new Map<string, PasswordResetRecord>();
  readonly counters = new Map<string, number>();
  down = false;

  async save(tokenHash: string, record: PasswordResetRecord): Promise<void> {
    this.assertUp("save");
    this.records.set(tokenHash, record);
  }

  async take(tokenHash: string): Promise<PasswordResetRecord | null> {
    this.assertUp("take");
    const record = this.records.get(tokenHash) ?? null;
    this.records.delete(tokenHash);
    return record;
  }

  async countRequests(counters: readonly RateCounter[]): Promise<number[]> {
    this.assertUp("countRequests");
    return counters.map(({ key }) => {
      const count = (this.counters.get(key) ?? 0) + 1;
      this.counters.set(key, count);
      return count;
    });
  }

  asStore(): PasswordResetStore {
    return this as unknown as PasswordResetStore;
  }

  private assertUp(operation: string): void {
    if (this.down) {
      throw new PasswordResetStoreError(
        operation,
        new Error("Connection is closed."),
      );
    }
  }
}

export interface CapturingSender extends EmailSender {
  readonly sent: EmailMessage[];
  enabled: boolean;
}

/** A sender that records every message and reports it as sent; spy on it to vary that. */
export function capturingSender(): CapturingSender {
  const sent: EmailMessage[] = [];
  return {
    sent,
    enabled: true,
    isEnabled() {
      return this.enabled;
    },
    providers: () => ["resend"],
    async send(message: EmailMessage) {
      sent.push(message);
      return {
        status: "sent",
        provider: "resend",
        providerMessageId: "msg-1",
        failedOver: false,
        attempts: [],
      };
    },
  };
}

const RESET_LINK_TOKEN = /#token=([A-Za-z0-9_-]{43})/;

/** The token inside a captured reset email, as the user's browser would read it. */
export function tokenFromResetEmail(message: EmailMessage): string {
  const match = RESET_LINK_TOKEN.exec(message.text);
  if (!match) throw new Error("No reset link in the captured email");
  return match[1];
}
