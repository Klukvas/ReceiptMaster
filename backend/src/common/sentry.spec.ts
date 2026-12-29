import { Logger } from "@nestjs/common";
import * as Sentry from "@sentry/nestjs";
import { captureUnexpectedException, initSentry } from "./sentry";

jest.mock("@sentry/nestjs", () => ({
  init: jest.fn(() => ({})),
  captureException: jest.fn(),
}));

const dsn = "https://abc@o123.ingest.de.sentry.io/1";
const release = "a".repeat(40);
const markers = [
  "UA213223130000026007233566001",
  "1234567890",
  "Bearer secret-token",
  "secret-token",
  "customer@example.test",
  "?key=private",
  "#fragment",
  "AbCdEfGhIjKlMnOp",
  "abcdEFGHijklMNOPqrst",
  "abcdef012345abcdef01",
  "87654321",
];
const raw = markers.join(" ");

describe("manual Sentry reporting", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    initSentry();
  });

  it.each([
    undefined,
    " ",
    "invalid",
    "https://example.test",
    "http://abc@o123.ingest.de.sentry.io/1",
    "https://abc@o123.ingest.us.sentry.io/1",
    "https://o123.ingest.de.sentry.io/1",
    dsn + "?token=private",
  ])("stays dormant for %p", (value) => {
    initSentry(value);
    captureUnexpectedException(new Error());
    expect(Sentry.init).not.toHaveBeenCalled();
    expect(Sentry.captureException).not.toHaveBeenCalled();
  });

  it("serializes only allowlisted event and stack fields", async () => {
    initSentry(dsn, release);
    const [options] = jest.mocked(Sentry.init).mock.calls[0];
    expect(options).toMatchObject({
      dsn,
      release,
      sendDefaultPii: false,
      defaultIntegrations: false,
      integrations: [],
      skipOpenTelemetrySetup: true,
    });
    expect(options).not.toHaveProperty("tracesSampleRate");
    expect(options).not.toHaveProperty("tracesSampler");
    expect(options).not.toHaveProperty("enableTracing");
    expect(options).not.toHaveProperty("tracePropagationTargets");
    const metadata = {
      event_id: "b".repeat(32),
      timestamp: 123,
      platform: "node",
      level: "error" as const,
      release,
      environment: "production",
    };
    const event: Sentry.ErrorEvent = {
      type: undefined,
      ...metadata,
      message: raw,
      request: {
        url: raw,
        data: raw,
        cookies: { session: raw },
        headers: { authorization: raw },
        query_string: raw,
      },
      user: { email: raw },
      breadcrumbs: [{ message: raw }],
      extra: { raw },
      contexts: { custom: { raw } },
      server_name: raw,
      exception: {
        values: [
          {
            type: "TypeError",
            value: raw,
            stacktrace: {
              frames: [
                {
                  filename:
                    "/private/customer@example.test/app.js?key=private#fragment",
                  function: "Orders.save",
                  lineno: 42,
                  colno: 999_999,
                  in_app: true,
                  vars: { raw },
                  context_line: raw,
                  pre_context: [raw],
                  post_context: [raw],
                  abs_path: raw,
                },
                {
                  filename: "secret-token.js",
                  function: "AbCdEfGhIjKlMnOp",
                  lineno: 1234567890,
                  colno: 1_000_000,
                  in_app: false,
                },
                {
                  filename: "chunk-87654321.tsx",
                  function: "abcdEFGHijklMNOPqrst",
                  lineno: -1,
                  colno: 1.5,
                },
                { filename: "abcdef012345abcdef01.js", function: raw },
                { filename: "AbCdEfGhIjKlMnOp.js", function: raw },
                { filename: "GlobalExceptionFilter.js", function: raw },
                { filename: "public-config.controller.js", function: raw },
              ],
            },
          },
          { type: "AbCdEfGhIjKlMnOp", value: raw },
        ],
      },
    };
    const serialized = JSON.stringify(await options.beforeSend(event, {}));
    for (const marker of markers) expect(serialized).not.toContain(marker);
    expect(JSON.parse(serialized)).toStrictEqual({
      ...metadata,
      exception: {
        values: [
          {
            type: "TypeError",
            value: "Unexpected server error",
            stacktrace: {
              frames: [
                {
                  filename: "<file>",
                  function: "<fn>",
                  lineno: 42,
                  colno: 999_999,
                  in_app: true,
                },
                { filename: "<file>", function: "<fn>", in_app: false },
                { filename: "<file>", function: "<fn>" },
                { filename: "<file>", function: "<fn>" },
                { filename: "<file>", function: "<fn>" },
                { filename: "<file>", function: "<fn>" },
                { filename: "<file>", function: "<fn>" },
              ],
            },
          },
          { type: "Error", value: "Unexpected server error" },
        ],
      },
    });
  });

  describe("flood protection", () => {
    beforeEach(() => {
      jest.useFakeTimers();
      initSentry(dsn);
    });

    afterEach(() => {
      jest.useRealTimers();
      jest.restoreAllMocks();
    });

    it("captures one fresh error from a loop", () => {
      for (let i = 0; i < 1000; i++) {
        captureUnexpectedException(new Error("boom"));
      }
      expect(Sentry.captureException).toHaveBeenCalledTimes(1);
    });

    it("limits a rolling hour and warns once per capped episode", () => {
      const warn = jest.spyOn(Logger.prototype, "warn").mockImplementation();
      const report = (column: number) => {
        const error = new Error(raw);
        error.name = raw;
        error.stack = "    at save (/" + raw + "/index.js:1:" + column + ")";
        captureUnexpectedException(error);
      };
      report(1);
      jest.advanceTimersByTime(60_000);
      for (let i = 2; i <= 150; i++) report(i);
      expect(Sentry.captureException).toHaveBeenCalledTimes(100);
      const warning =
        "Sentry event cap reached; reporting paused for the rest of the hour";
      expect(warn.mock.calls).toEqual([[warning]]);
      jest.advanceTimersByTime(3_540_000);
      report(151);
      report(152);
      report(153);
      expect(Sentry.captureException).toHaveBeenCalledTimes(101);
      expect(warn.mock.calls).toEqual([[warning], [warning]]);
      for (const marker of markers) {
        expect(JSON.stringify(warn.mock.calls)).not.toContain(marker);
      }
    });
  });

  it("removes private markers from the SDK's serialized envelope", async () => {
    const sdk = jest.requireActual<typeof Sentry>("@sentry/nestjs");
    jest.mocked(Sentry.init).mockImplementationOnce(sdk.init);
    const bodies: string[] = [];
    try {
      initSentry(dsn, release, (options) =>
        sdk.createTransport(options, async ({ body }) => {
          bodies.push(
            typeof body === "string" ? body : Buffer.from(body).toString(),
          );
          return { statusCode: 200 };
        }),
      );
      const names = ["AbCdEfGhIjKlMnOp", raw];
      for (const name of names) {
        jest
          .mocked(Sentry.captureException)
          .mockImplementationOnce(sdk.captureException);
        const error = Object.assign(new Error(raw), {
          name,
          details: { raw },
          authorization: "Bearer secret-token",
        });
        error.stack = [
          `${error.name}: ${raw}`,
          "    at AbCdEfGhIjKlMnOp (/AbCdEfGhIjKlMnOp.js:11:3)",
          "    at abcdEFGHijklMNOPqrst (/secret-token-AbCdEfGhIjKlMnOp.js:1234567890:1234567890)",
          "    at UA213223130000026007233566001 (/UA213223130000026007233566001.js:10:2)",
          "    at 1234567890 (/1234567890.js:12:4)",
          "    at secret-token (/secret-token.js:13:5)",
          "    at abcdef012345abcdef01 (/abcdef012345abcdef01.js:14:6)",
          "    at Orders.save (/customer@example.test/app.js?key=private#fragment:42:7)",
        ].join("\n");
        captureUnexpectedException(error);
      }
      expect(await sdk.flush(2000)).toBe(true);
      expect(bodies).toHaveLength(names.length);
      const redacted = { filename: "<file>", function: "<fn>" };
      for (const envelope of bodies) {
        for (const marker of markers) expect(envelope).not.toContain(marker);
        const event = JSON.parse(envelope.split("\n")[2]);
        expect(event.exception.values).toEqual([
          {
            type: "Error",
            value: "Unexpected server error",
            stacktrace: { frames: expect.any(Array) },
          },
        ]);
        const frames: Sentry.StackFrame[] =
          event.exception.values[0].stacktrace.frames;
        expect(frames).toHaveLength(7);
        for (const frame of frames) {
          expect(frame).toMatchObject(redacted);
          if ("in_app" in frame) expect(typeof frame.in_app).toBe("boolean");
        }
        expect(frames.map(({ lineno, colno }) => [lineno, colno])).toEqual(
          expect.arrayContaining([
            [undefined, undefined],
            [10, 2],
            [11, 3],
            [12, 4],
            [13, 5],
            [14, 6],
            [42, 7],
          ]),
        );
      }
    } finally {
      await sdk.close(2000);
    }
  });

  it("logs an initialization failure without details and stays disabled", () => {
    const warn = jest.spyOn(Logger.prototype, "warn").mockImplementation();
    jest.mocked(Sentry.init).mockImplementationOnce(() => {
      throw new Error(dsn);
    });
    try {
      expect(() => initSentry(dsn)).not.toThrow();
      expect(warn).toHaveBeenCalledWith("Sentry initialization failed");
      captureUnexpectedException(new Error());
      expect(Sentry.captureException).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it("contains SDK failures without retrying capture", () => {
    initSentry(dsn);
    jest.mocked(Sentry.captureException).mockImplementationOnce(() => {
      throw new Error("transport failed");
    });
    const error = new Error("unexpected");
    expect(() => captureUnexpectedException(error)).not.toThrow();
    expect(Sentry.captureException).toHaveBeenCalledTimes(1);
    expect(Sentry.captureException).toHaveBeenCalledWith(error);
  });
});
