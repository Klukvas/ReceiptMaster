import { Logger } from "@nestjs/common";
import * as Sentry from "@sentry/nestjs";
import { createReportGuard } from "./sentry-guard";

const logger = new Logger("Sentry");
let initialized = false;
let guard: ReturnType<typeof createReportGuard>;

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
function sanitizeFrame(frame: Sentry.StackFrame): Sentry.StackFrame {
  const inApp = frame.in_app;
  return {
    filename: "<file>",
    function: "<fn>",
    lineno: position(frame.lineno),
    colno: position(frame.colno),
    in_app: typeof inApp === "boolean" ? inApp : undefined,
  };
}

function beforeSend(event: Sentry.ErrorEvent): Sentry.ErrorEvent {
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
        value: "Unexpected server error",
        stacktrace: stacktrace && {
          frames: stacktrace.frames?.map(sanitizeFrame),
        },
      })),
    },
  };
}

export function canonicalSentryDsn(dsn?: string): string | null {
  const endpoint = dsn?.trim();
  if (!endpoint || !URL.canParse(endpoint)) return null;
  const url = new URL(endpoint);
  if (
    url.protocol !== "https:" ||
    !/^o\d+\.ingest\.de\.sentry\.io$/.test(url.hostname) ||
    !/^[a-zA-Z0-9]+$/.test(url.username) ||
    !/^\/\d+$/.test(url.pathname) ||
    url.password ||
    url.port ||
    endpoint.includes("?") ||
    endpoint.includes("#")
  ) {
    return null;
  }
  return `https://${url.username}@${url.hostname}${url.pathname}`;
}

export function initSentry(
  dsn?: string,
  release?: string,
  transport?: Sentry.NodeOptions["transport"],
): void {
  initialized = false;
  guard = createReportGuard({
    dedupeMs: 5 * 60_000,
    cap: 100,
    capWindowMs: 3_600_000,
    onCapped: () =>
      logger.warn(
        "Sentry event cap reached; reporting paused for the rest of the hour",
      ),
  });
  const endpoint = canonicalSentryDsn(dsn);
  if (!endpoint) return;

  try {
    initialized = Boolean(
      Sentry.init({
        dsn: endpoint,
        release: release?.trim() || undefined,
        sendDefaultPii: false,
        defaultIntegrations: false,
        integrations: [],
        skipOpenTelemetrySetup: true,
        ...(transport && { transport }),
        beforeSend,
      }),
    );
  } catch {
    logger.warn("Sentry initialization failed");
  }
}

export function captureUnexpectedException(error: unknown): void {
  if (!initialized) return;
  try {
    if (guard(error)) Sentry.captureException(error);
  } catch {
    // Reporting must never interrupt the exception response.
  }
}
