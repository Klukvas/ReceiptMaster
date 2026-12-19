import type { ProviderFailureClass, ProviderOutcome } from "./email-provider";

export const PROVIDER_TIMEOUT_MS = 8_000;

/**
 * A validation rejection that names the sender, the domain or a header is our configuration,
 * not the recipient's address or the content, so another provider may still deliver it.
 */
export const SENDER_SIDE_REJECTION =
  /\b(from|sender|domain|reply_?to|headers?)\b/i;

// The connection was never established, so the provider cannot have accepted anything.
const NOT_SENT_ERROR_CODES = new Set([
  "ECONNREFUSED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "UND_ERR_CONNECT_TIMEOUT",
]);

export type HttpExchange =
  | {
      readonly kind: "response";
      readonly status: number;
      readonly headers: Headers;
      readonly body: unknown;
    }
  | { readonly kind: "not_sent" }
  | { readonly kind: "lost"; readonly code: "timeout" | "connection_lost" };

const nameOf = (error: unknown): string | undefined =>
  typeof error === "object" && error !== null && "name" in error
    ? String(error.name)
    : undefined;

const causeCodeOf = (error: unknown): string | undefined => {
  if (typeof error !== "object" || error === null || !("cause" in error))
    return undefined;
  const { cause } = error;
  return typeof cause === "object" && cause !== null && "code" in cause
    ? String(cause.code)
    : undefined;
};

function exchangeForError(error: unknown): HttpExchange {
  const name = nameOf(error);
  if (name === "TimeoutError" || name === "AbortError")
    return { kind: "lost", code: "timeout" };
  return NOT_SENT_ERROR_CODES.has(causeCodeOf(error) ?? "")
    ? { kind: "not_sent" }
    : { kind: "lost", code: "connection_lost" };
}

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

/** POSTs JSON and never rejects. A body that is not JSON reads as null. */
export async function postJson(
  url: string,
  headers: Readonly<Record<string, string>>,
  body: unknown,
): Promise<HttpExchange> {
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
    });
    const text = await response.text();
    return {
      kind: "response",
      status: response.status,
      headers: response.headers,
      body: parseJson(text),
    };
  } catch (error) {
    return exchangeForError(error);
  }
}

/** Only a short machine code reaches the logs; anything else from a provider body becomes "unknown". */
export function toLogCode(value: unknown): string {
  return typeof value === "string" && /^[A-Za-z0-9_.-]{1,64}$/.test(value)
    ? value.toLowerCase()
    : "unknown";
}

/** Reads a header holding whole seconds; anything else is ignored. */
export function secondsHeaderMs(headers: Headers, name: string): number | null {
  const value = headers.get(name)?.trim();
  if (!value || !/^\d+$/.test(value)) return null;
  return Number(value) * 1000;
}

export function isSuccessStatus(status: number): boolean {
  return status >= 200 && status < 300;
}

export function providerFailure(
  httpStatus: number | null,
  code: string,
  failure: ProviderFailureClass,
  retryAfterMs: number | null = null,
): ProviderOutcome {
  return { kind: "provider_failure", httpStatus, code, failure, retryAfterMs };
}

/** The outcome of a request that never produced a provider response. */
export function outcomeWithoutResponse(
  exchange: Exclude<HttpExchange, { kind: "response" }>,
): ProviderOutcome {
  return exchange.kind === "not_sent"
    ? providerFailure(null, "network_error", "transient")
    : { kind: "ambiguous", httpStatus: null, code: exchange.code };
}
