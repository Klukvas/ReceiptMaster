import type { ErrorEvent as SentryEvent, StackFrame } from "@sentry/react";
import { isChunkLoadError } from "./chunk-load";
import { createReportGuard } from "./sentry-guard";

type PublicConfig = {
  sentryDsn: string | null;
  release: string | null;
};

let initialization: Promise<void> | undefined;
let capture: typeof import("@sentry/react").captureException | undefined;
const reported = new WeakSet<object>();
const countKey = "sentry-sent-count";
const guard = createReportGuard({
  dedupeMs: 5 * 60_000,
  cap: 20,
  capWindowMs: Infinity,
  load: () => sessionStorage.getItem(countKey),
  save: (count) => sessionStorage.setItem(countKey, String(count)),
  onCapped: () => console.warn("Error reporting paused for this tab"),
});

// Exception names and stack text can be user-controlled.
const errorTypes = new Set([
  "Error",
  "TypeError",
  "RangeError",
  "ReferenceError",
  "SyntaxError",
  "EvalError",
  "URIError",
  "AggregateError",
  "DOMException",
]);

function position(value?: number): number | undefined {
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0 &&
    value < 1_000_000
    ? value
    : undefined;
}

// Arbitrary frame strings can leak unbounded private data. The owner can use
// the release tag and line/column to consult that release's source maps offline.
function sanitizeFrame(frame: StackFrame): StackFrame {
  const inApp = frame.in_app;
  return {
    filename: "<file>",
    function: "<fn>",
    lineno: position(frame.lineno),
    colno: position(frame.colno),
    in_app: typeof inApp === "boolean" ? inApp : undefined,
  };
}

export function sanitizeEvent(event: SentryEvent): SentryEvent {
  return {
    type: undefined,
    event_id: event.event_id,
    timestamp: event.timestamp,
    platform: event.platform,
    level: event.level,
    release: event.release,
    environment: event.environment,
    exception: {
      values: event.exception?.values?.map(({ type, stacktrace }) => ({
        type: type && errorTypes.has(type) ? type : "Error",
        value: "Unexpected frontend error",
        stacktrace: stacktrace && {
          frames: stacktrace.frames?.map(sanitizeFrame),
        },
      })),
    },
  };
}

export function captureFrontendError(error: unknown): void {
  if (!capture) return;
  try {
    if (error !== null && typeof error === "object") {
      if (reported.has(error)) return;
      reported.add(error);
    }
    if (guard(error)) capture(error);
  } catch {
    // Reporting must never interrupt recovery.
  }
}

function captureWindowError(error: unknown): void {
  try {
    // The boundary decides whether a failed chunk needs a reload or a fallback.
    if (error != null && !isChunkLoadError(error)) captureFrontendError(error);
  } catch {
    // A thrown value can itself have a throwing message getter.
  }
}

async function start(dsn: string, release: string | null): Promise<void> {
  try {
    const sentry = await import("@sentry/react");
    const client = sentry.init({
      dsn,
      release: release?.trim() || undefined,
      sendDefaultPii: false,
      defaultIntegrations: false,
      integrations: [],
      beforeSend: sanitizeEvent,
    });
    if (!client) return;
    window.addEventListener("error", (event) => captureWindowError(event.error));
    window.addEventListener("unhandledrejection", (event) =>
      captureWindowError(event.reason),
    );
    capture = sentry.captureException;
  } catch {
    // An unavailable SDK or browser API leaves reporting disabled.
  }
}

export async function initSentry<T extends PublicConfig>(config: T): Promise<void> {
  try {
    if (typeof window === "undefined" || !config.sentryDsn) return;
    const dsn = config.sentryDsn.trim();
    const url = new URL(dsn);
    if (
      url.protocol !== "https:" ||
      !/^o\d+\.ingest\.de\.sentry\.io$/.test(url.hostname) ||
      !/^[a-zA-Z0-9]+$/.test(url.username) ||
      !/^\/\d+$/.test(url.pathname) ||
      url.password ||
      url.port ||
      url.search ||
      url.hash
    ) {
      return;
    }
    initialization ??= start(dsn, config.release);
    await initialization;
  } catch {
    // Invalid public configuration is equivalent to disabled reporting.
  }
}
