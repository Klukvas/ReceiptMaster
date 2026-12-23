import { BadRequestException, Logger, ValidationPipe } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { NestExpressApplication } from "@nestjs/platform-express";
import { ThrottlerModule } from "@nestjs/throttler";
import * as request from "supertest";
import { trustReverseProxy } from "../../../config/trusted-proxy";
import { GlobalExceptionFilter } from "../../../common/filters/GlobalExceptionFilter";
import { OpsAlertsService } from "../../../common/ops-alerts/ops-alerts.service";
import { RejectUnsafeInputPipe } from "../../../common/pipes/reject-unsafe-input.pipe";
import { AuditLogInterceptor } from "../../../common/interceptors/audit-log.interceptor";
import { AuditLogService } from "../../../common/services/audit-log.service";
import { ApiErrors } from "../../../common/errors/ApiError";
import { DocumentRenderService } from "../services/document-render.service";
import { PlaywrightPdfGenerator } from "../services/playwright-pdf-generator.service";
import { PublicToolsController } from "./public-tools.controller";
import { PublicToolLimiter } from "./public-tool-limiter";
import { actBody, invoiceBody } from "./public-tools.fixtures";

describe("anonymous PDF route", () => {
  let app: NestExpressApplication;
  const generator = { inFlight: 0 };
  const alerts = { notify: jest.fn() };
  const audit = { log: jest.fn() };
  const pdf = Buffer.from("%PDF-test");
  const renders = {
    prepare: jest.fn().mockResolvedValue({ html: "", snapshot: {} }),
    render: jest.fn().mockResolvedValue(pdf),
  };
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot([{ ttl: 60_000, limit: 30 }])],
      controllers: [PublicToolsController],
      providers: [
        PublicToolLimiter,
        { provide: OpsAlertsService, useValue: alerts },
        { provide: PlaywrightPdfGenerator, useValue: generator },
        { provide: DocumentRenderService, useValue: renders },
      ],
    }).compile();
    app = module.createNestApplication<NestExpressApplication>();
    trustReverseProxy(app);
    app.setGlobalPrefix("api/v1");
    app.useGlobalFilters(new GlobalExceptionFilter());
    app.useGlobalPipes(
      new RejectUnsafeInputPipe(),
      new ValidationPipe({ transform: true, whitelist: true }),
    );
    app.useGlobalInterceptors(
      new AuditLogInterceptor(audit as unknown as AuditLogService),
    );
    await app.init();
  });
  afterAll(async () => app.close());
  beforeEach(() => {
    alerts.notify.mockReset();
  });
  afterEach(() => expect(audit.log).not.toHaveBeenCalled());
  const post = (ip: string, body: object = invoiceBody) =>
    request(app.getHttpServer())
      .post("/api/v1/public/tools/documents")
      .set("X-Forwarded-For", ip)
      .send(body);
  it.each([
    [invoiceBody, "rakhunok"],
    [actBody, "akt"],
  ] as const)(
    "downloads an attachment without credentials",
    async (body, prefix) => {
      const res = await post("192.0.2.1", { ...body, number: "№ 7/1" }).expect(
        200,
      );
      expect(res.headers).toMatchObject({
        "content-type": "application/pdf",
        "cache-control": "private, no-store",
        "x-robots-tag": "noindex",
        "content-disposition": `attachment; filename="${prefix}-__7_1.pdf"`,
      });
      expect(res.body).toEqual(pdf);
    },
  );
  it("blocks the seventh request across IPv6 addresses in one /64", async () => {
    for (let i = 0; i < 6; i++) await post(`2001:db8::${i + 1}`).expect(200);
    const res = await post("2001:0db8:0000:0000:ffff:0:0:1").expect(429);
    expect(res.body).toMatchObject({
      errorCode: "RATE_LIMITED",
      retryAfterSeconds: expect.any(Number),
    });
    expect(Number(res.headers["retry-after"])).toBeGreaterThan(0);
    await post("2001:db8:0:1::1").expect(200);
  });
  it("gives IPv4 clients independent budgets including mapped addresses", async () => {
    for (let i = 0; i < 6; i++) await post("192.0.2.5").expect(200);
    await post("::ffff:192.0.2.5").expect(429);
    await post("192.0.2.6").expect(200);
  });
  it.each(["\x00secret", "\u200bsecret"])(
    "returns dotted validation fields and warns without a stack or values",
    async (name) => {
      const warn = jest.spyOn(Logger.prototype, "warn");
      try {
        const res = await post("192.0.2.2", {
          ...invoiceBody,
          items: [...invoiceBody.items, { ...invoiceBody.items[0], name }],
        }).expect(400);
        expect(res.body).toEqual({
          error: "Invalid document request",
          errorCode: "VALIDATION_ERROR",
          field: "items.1.name",
        });
        expect(warn).toHaveBeenCalledWith(
          "Public tools HTTP 400 VALIDATION_ERROR",
        );
      } finally {
        warn.mockRestore();
      }
    },
  );
  it("leaves malformed JSON before routing to the global filter", async () => {
    const res = await request(app.getHttpServer())
      .post("/api/v1/public/tools/documents")
      .set("Content-Type", "application/json")
      .send("{")
      .expect(400);
    expect(res.body.errorCode).toBe("HTTP_EXCEPTION");
  });

  it("normalizes other routed bad requests", async () => {
    renders.prepare.mockRejectedValueOnce(
      new BadRequestException("private detail"),
    );
    const res = await post("192.0.2.8").expect(400);
    expect(alerts.notify).not.toHaveBeenCalled();
    expect(res.body).toEqual({
      error: "Invalid document request",
      errorCode: "VALIDATION_ERROR",
      field: "body",
    });
  });

  it.each(["prepare", "render"] as const)(
    "alerts on %s failure and preserves the global response",
    async (step) => {
      if (step === "render") {
        alerts.notify.mockImplementationOnce(() => {
          throw new Error("alert unavailable");
        });
      }
      renders[step].mockRejectedValueOnce(new Error("internal render detail"));
      const res = await post("192.0.2.9").expect(500);
      expect(alerts.notify.mock.calls).toEqual([
        [{ category: "public_pdf_failed" }],
      ]);
      expect(res.body).toEqual({
        error: "Internal server error",
        errorCode: "INTERNAL_SERVER_ERROR",
      });
    },
  );

  it("returns a short retry while paid rendering is active", async () => {
    generator.inFlight = 1;
    try {
      const res = await post("192.0.2.3").expect(429);
      expect(res.body).toMatchObject({
        errorCode: "RATE_LIMITED",
        retryAfterSeconds: 3,
      });
      expect(res.headers["retry-after"]).toBe("3");
    } finally {
      generator.inFlight = 0;
    }
  });
  it("yields when a paid render starts during preparation", async () => {
    const completed = renders.render.mock.calls.length;
    renders.prepare.mockImplementationOnce(async () => {
      generator.inFlight = 1;
      return { html: "", snapshot: {} };
    });
    try {
      await post("192.0.2.7").expect(429);
      expect(renders.render).toHaveBeenCalledTimes(completed);
      expect(alerts.notify).not.toHaveBeenCalled();
    } finally {
      generator.inFlight = 0;
    }
  });
  it("translates an unexpected missing requisite into a field error", async () => {
    renders.prepare.mockRejectedValueOnce(
      ApiErrors.DOCUMENT_REQUISITES_MISSING("invoice", ["seller.iban"], []),
    );
    const res = await post("192.0.2.4").expect(400);
    expect(alerts.notify).not.toHaveBeenCalled();
    expect(res.body).toMatchObject({
      errorCode: "VALIDATION_ERROR",
      field: "seller.iban",
    });
  });
});
