import { ValidationPipe } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { NestExpressApplication } from "@nestjs/platform-express";
import { ThrottlerModule } from "@nestjs/throttler";
import * as request from "supertest";
import { trustReverseProxy } from "../../../config/trusted-proxy";
import { GlobalExceptionFilter } from "../../../common/filters/GlobalExceptionFilter";
import { RejectUnsafeInputPipe } from "../../../common/pipes/reject-unsafe-input.pipe";
import { AuditLogInterceptor } from "../../../common/interceptors/audit-log.interceptor";
import { AuditLogService } from "../../../common/services/audit-log.service";
import { DocumentRenderService } from "../services/document-render.service";
import { PlaywrightPdfGenerator } from "../services/playwright-pdf-generator.service";
import { PublicToolsController } from "./public-tools.controller";
import { PublicToolLimiter } from "./public-tool-limiter";
import {
  nakladnaBody,
  chekBody,
  kpBody,
  fopBody,
} from "./public-tools.fixtures";

describe("public catalogue downloads", () => {
  let app: NestExpressApplication;
  const generator = { inFlight: 0 };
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
  afterEach(() => expect(audit.log).not.toHaveBeenCalled());
  const post = (ip: string, body: object) =>
    request(app.getHttpServer())
      .post("/api/v1/public/tools/documents")
      .set("X-Forwarded-For", ip)
      .send(body);
  it.each([
    [nakladnaBody, "nakladna"],
    [chekBody, "chek"],
    [kpBody, "kp"],
    [fopBody, "invoice"],
  ] as const)("downloads %j as %s", async (body, prefix) => {
    const result = await post("192.0.2.1", body).expect(200);
    expect(result.headers["content-disposition"]).toBe(
      `attachment; filename="${prefix}-1.pdf"`,
    );
    expect(result.body).toEqual(pdf);
  });

  async function rejected(body: object, field: string, ip = "192.0.2.2") {
    const result = await post(ip, body).expect(400);
    expect(result.body).toEqual({
      error: "Invalid document request",
      errorCode: "VALIDATION_ERROR",
      field,
    });
  }

  it("rejects banking details on a primary waybill", () =>
    rejected(
      { ...nakladnaBody, seller: { ...nakladnaBody.seller, bankName: "Bank" } },
      "seller.bankName",
      "192.0.2.5",
    ));

  it.each([
    ["invoice", { invoice: {} }],
    ["act", { act: {} }],
    ["seller.swift", { seller: { ...nakladnaBody.seller, swift: "PBANUA2X" } }],
  ] as const)("returns the rejected waybill field %s", (field, patch) =>
    rejected({ ...nakladnaBody, ...patch }, field, "192.0.2.6"),
  );

  it("redacts out-of-range quote dates", () =>
    rejected(
      { ...kpBody, quote: { validUntil: "9999-12-31" } },
      "quote.validUntil",
    ));
  it.each(["\u202e", "\u200b"])("rejects unsafe terms %j", (value) =>
    rejected(
      { ...kpBody, quote: { paymentTerms: value + "terms" } },
      "quote.paymentTerms",
    ),
  );
  it("redacts unsupported currencies", () =>
    rejected({ ...fopBody, currency: "GBP" }, "currency"));
  it.each(["\u202e", "\u200b", "x"])("rejects invalid SWIFT %j", (value) =>
    rejected(
      { ...fopBody, seller: { ...fopBody.seller, swift: value + "PBANUA2X" } },
      "seller.swift",
      "192.0.2.3",
    ),
  );
  it.each([
    "Bank 12345678",
    "UA21 3223 1300 0002 6007 2335 6600 1",
    "1234 5678 9012",
    "12.34.56-78",
  ])("redacts bank details %s", (bankName) =>
    rejected(
      { ...fopBody, seller: { ...fopBody.seller, bankName } },
      "seller.bankName",
      "192.0.2.4",
    ),
  );
});
