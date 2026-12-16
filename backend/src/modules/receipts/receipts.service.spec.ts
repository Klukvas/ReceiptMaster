import { ReceiptSnapshotService } from "./services/receipt-snapshot.service";
import { ReceiptArtifactService } from "./services/receipt-artifact.service";
import { DocumentConfigService } from "../settings/services/document-config.service";
import { ReceiptsController } from "./receipts.controller";
import { buildBuyer } from "./document-requisites";
import {
  DocumentRenderService,
  sampleOrder,
  captureOrder,
} from "./services/document-render.service";
import { legacyConfig } from "../settings/document-config";
// The plan lookup needs a database; these suites are about the document flow, so the
// account is on the top plan unless a test sets another one.
jest.mock("../subscription/plan-access", () => {
  const actual = jest.requireActual("../subscription/plan-access");
  const { PLAN_LIMITS } = jest.requireActual(
    "../subscription/config/plans.config",
  );
  return {
    ...actual,
    readPlanLimits: jest.fn(async () => PLAN_LIMITS.business),
  };
});
// Mock fs/promises before any imports
jest.mock("fs/promises", () => ({
  readFile: jest.fn().mockResolvedValue(Buffer.from("fake-pdf")),
  access: jest.fn().mockResolvedValue(undefined),
}));

import { Test, TestingModule } from "@nestjs/testing";
import { getRepositoryToken, getDataSourceToken } from "@nestjs/typeorm";
import { getQueueToken } from "@nestjs/bullmq";
import { ConfigService } from "@nestjs/config";
import { ReceiptsService } from "./receipts.service";
import {
  DocumentType,
  Receipt,
  ReceiptStatus,
} from "./entities/receipt.entity";
import { Order, OrderStatus } from "../orders/entities/order.entity";
import { PdfStorageService } from "../../common/services/pdf-storage.service";
import { ApiErrorResponse } from "../../common/errors/ApiError";
import { User } from "../users/entities/user.entity";
import { ReceiptOutboxService } from "./receipt-outbox.service";
import { ReceiptGenerationOutbox } from "./entities/receipt-generation-outbox.entity";
import { RECEIPT_GENERATION_QUEUE } from "./receipt-generation.processor";
import * as fs from "fs/promises";
import { IsNull, Not, QueryFailedError } from "typeorm";
import { readPlanLimits } from "../subscription/plan-access";
import { PLAN_LIMITS } from "../subscription/config/plans.config";

describe("ReceiptsService", () => {
  let service: ReceiptsService;
  let receiptsRepo: any;
  let dataSource: any;
  let pdfStorageService: any;
  let receiptQueue: any;
  let artifacts: {
    repair: jest.Mock;
    retire: jest.Mock;
    lockRetirements: jest.Mock;
  };
  let snapshots: {
    internal: jest.Mock;
    preflight: jest.Mock;
    prepare: jest.Mock;
    validatePrepared: jest.Mock;
    candidate: jest.Mock;
    active: jest.Mock;
    releaseLogo: jest.Mock;
  };
  let documents: {
    read: jest.Mock;
    assertTemplate: jest.Mock;
    planLimits: jest.Mock;
    templateForRender: jest.Mock;
  };
  let renders: { preview: jest.Mock };
  const mockUser = { id: "user-1" } as User;

  const mockReceipt: Partial<Receipt> = {
    id: "receipt-1",
    order_id: "order-1",
    number: "2025-000001",
    status: ReceiptStatus.GENERATED,
    pdf_path: "/path/to/receipt.pdf",
    user_id: "user-1",
  };

  const mockOrder: Partial<Order> = {
    id: "order-1",
    recipient_id: "rec-1",
    status: OrderStatus.CONFIRMED,
    total_cents: 5000,
    currency: "UAH",
    user_id: "user-1",
    items: [],
    recipient: { name: "John", email: "john@test.com" } as any,
  };

  // Fluent fake of the documents-list query builder; every call is recorded.
  let listQuery: Record<string, jest.Mock>;

  beforeEach(async () => {
    jest.clearAllMocks();

    listQuery = {};
    for (const name of [
      "withDeleted",
      "leftJoin",
      "addSelect",
      "where",
      "andWhere",
      "orderBy",
      "addOrderBy",
      "offset",
      "limit",
    ])
      listQuery[name] = jest.fn().mockReturnValue(listQuery);
    listQuery.getManyAndCount = jest.fn().mockResolvedValue([[mockReceipt], 1]);

    receiptsRepo = {
      find: jest.fn().mockResolvedValue([mockReceipt]),
      findAndCount: jest.fn().mockResolvedValue([[mockReceipt], 1]),
      createQueryBuilder: jest.fn(() => listQuery),
      findOne: jest.fn(),
      count: jest.fn().mockResolvedValue(0),
      findOneOrFail: jest.fn().mockResolvedValue(mockReceipt),
      save: jest.fn((data) => Promise.resolve(data)),
      update: jest.fn().mockImplementation(async (_where, values) => {
        receiptsRepo.findOneOrFail.mockResolvedValue({
          ...mockReceipt,
          ...values,
        });
        return { affected: 1 };
      }),
      delete: jest.fn(),
    };

    artifacts = {
      lockRetirements: jest.fn(async (rows) => rows),
      retire: jest.fn().mockResolvedValue(undefined),
      repair: jest
        .fn()
        .mockRejectedValue(new Error("Frozen repair unavailable")),
    };
    snapshots = {
      internal: jest.fn(),
      preflight: jest.fn().mockResolvedValue(undefined),
      prepare: jest.fn(),
      validatePrepared: jest.fn(),
      candidate: jest.fn().mockReturnValue({ pending_id: "candidate" }),
      active: jest.fn(),
      releaseLogo: jest.fn().mockResolvedValue(undefined),
    };
    documents = {
      read: jest
        .fn()
        .mockResolvedValue({ config: legacyConfig(null), revision: 0 }),
      planLimits: jest.fn().mockResolvedValue(PLAN_LIMITS.business),
      templateForRender: jest.fn(async (_userId: string, id: string) => id),
      assertTemplate: jest.fn().mockResolvedValue(undefined),
    };
    renders = {
      preview: jest.fn().mockResolvedValue(Buffer.from("%PDF preview")),
    };
    dataSource = {
      manager: {
        findOne: jest.fn().mockResolvedValue(null),
        query: jest.fn().mockResolvedValue([{ value: 1 }]),
      },
      transaction: jest.fn(),
      query: jest.fn(),
    };

    pdfStorageService = {
      parseObjectStoragePath: jest.fn(),
      downloadFile: jest.fn(),
      deleteFile: jest.fn(),
      fileExists: jest.fn(),
    };

    receiptQueue = {
      add: jest.fn().mockResolvedValue({}),
      dispatch: jest.fn().mockResolvedValue(undefined),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ReceiptsService,
        { provide: ReceiptArtifactService, useValue: artifacts },
        { provide: ReceiptSnapshotService, useValue: snapshots },
        { provide: DocumentConfigService, useValue: documents },
        { provide: DocumentRenderService, useValue: renders },
        { provide: ReceiptOutboxService, useValue: receiptQueue },
        { provide: getRepositoryToken(Receipt), useValue: receiptsRepo },
        { provide: PdfStorageService, useValue: pdfStorageService },
        { provide: getDataSourceToken(), useValue: dataSource },
        { provide: ConfigService, useValue: { get: jest.fn() } },
        {
          provide: getQueueToken(RECEIPT_GENERATION_QUEUE),
          useValue: receiptQueue,
        },
      ],
    }).compile();

    service = module.get<ReceiptsService>(ReceiptsService);
  });

  const usePlan = (plan: keyof typeof PLAN_LIMITS) =>
    (readPlanLimits as jest.Mock).mockResolvedValue(PLAN_LIMITS[plan]);

  describe("getRetention", () => {
    beforeEach(() => usePlan("free"));
    afterEach(() => usePlan("business"));

    it("reports the count without a replaced receipt while under the cap", async () => {
      receiptsRepo.count = jest.fn().mockResolvedValue(4);

      const result = await service.getRetention(mockUser);

      expect(result).toEqual({
        limit: 10,
        count: 4,
        action: "delete",
        replaces: null,
      });
      expect(receiptsRepo.findOne).not.toHaveBeenCalled();
    });

    it("names the oldest receipt and defaults to delete if the waybill lookup misses", async () => {
      receiptsRepo.count = jest.fn().mockResolvedValue(10);
      receiptsRepo.findOne.mockResolvedValue({
        id: "rec-oldest",
        number: "2026-000004",
        order_id: "order-old",
      });

      const result = await service.getRetention(mockUser);

      expect(result).toEqual({
        limit: 10,
        count: 10,
        action: "delete",
        replaces: {
          id: "rec-oldest",
          number: "2026-000004",
          order_id: "order-old",
        },
      });
      expect(receiptsRepo.findOne).toHaveBeenCalledWith(
        expect.objectContaining({
          order: { created_at: "ASC", id: "ASC" },
        }),
      );
    });

    it("uses the plan's limit, and none at all on a plan that keeps everything", async () => {
      receiptsRepo.count = jest.fn().mockResolvedValue(50);

      usePlan("pro");
      await expect(service.getRetention(mockUser)).resolves.toMatchObject({
        limit: 100,
        replaces: null,
      });

      usePlan("business");
      await expect(service.getRetention(mockUser)).resolves.toMatchObject({
        limit: null,
        replaces: null,
      });
      expect(receiptsRepo.findOne).not.toHaveBeenCalled();
    });
  });

  describe("getRetention per document type", () => {
    beforeEach(() => usePlan("free"));
    afterEach(() => usePlan("business"));

    it("counts only the requested type and defaults to waybill", async () => {
      receiptsRepo.count = jest.fn().mockResolvedValue(2);

      await service.getRetention(mockUser);
      expect(receiptsRepo.count).toHaveBeenLastCalledWith({
        where: {
          user_id: mockUser.id,
          status: ReceiptStatus.GENERATED,
          document_type: DocumentType.WAYBILL,
          content_purged_at: IsNull(),
        },
      });

      // A record whose file was already removed no longer counts towards the limit.
      await service.getRetention(mockUser, DocumentType.INVOICE);
      expect(receiptsRepo.count).toHaveBeenLastCalledWith({
        where: {
          user_id: mockUser.id,
          status: ReceiptStatus.GENERATED,
          document_type: DocumentType.INVOICE,
          content_purged_at: IsNull(),
        },
      });
    });

    it("reports a purge when the oldest waybill is primary", async () => {
      receiptsRepo.count.mockResolvedValue(10);
      receiptsRepo.findOne.mockResolvedValue({ id: "oldest" });
      dataSource.manager.findOne.mockResolvedValue({
        active_snapshot: { document: {} },
      });
      await expect(service.getRetention(mockUser)).resolves.toMatchObject({
        action: "purge",
        replaces: { id: "oldest" },
      });
    });

    it("looks for the receipt to replace within the same type", async () => {
      receiptsRepo.count = jest.fn().mockResolvedValue(10);
      receiptsRepo.findOne.mockResolvedValue({
        id: "inv-oldest",
        number: "INV-1",
        order_id: "o1",
      });

      const result = await service.getRetention(mockUser, DocumentType.QUOTE);

      expect(result.replaces?.id).toBe("inv-oldest");
      expect(receiptsRepo.findOne).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            document_type: DocumentType.QUOTE,
            status: ReceiptStatus.GENERATED,
            user_id: mockUser.id,
          }),
        }),
      );
    });

    it.each([DocumentType.INVOICE, DocumentType.ACT, DocumentType.RETURN_NOTE])(
      "says the oldest %s will lose its file, not its record",
      async (type) => {
        receiptsRepo.count = jest.fn().mockResolvedValue(10);
        receiptsRepo.findOne.mockResolvedValue({
          id: "oldest",
          number: "N-1",
          order_id: "o1",
        });

        const result = await service.getRetention(mockUser, type);

        expect(result).toMatchObject({
          action: "purge",
          replaces: { id: "oldest" },
        });
      },
    );
  });

  describe("findAll", () => {
    const conditions = () =>
      listQuery.andWhere.mock.calls.map(([condition]) =>
        typeof condition === "string" ? condition : "<brackets>",
      );

    it("returns the page scoped to the account, hiding deleted orders", async () => {
      const result = await service.findAll(mockUser);

      expect(result).toEqual({
        data: [mockReceipt],
        total: 1,
        offset: 0,
        limit: 20,
      });
      expect(listQuery.where).toHaveBeenCalledWith("r.user_id = :userId", {
        userId: "user-1",
      });
      expect(conditions()).toEqual(["o.deleted_at IS NULL"]);
      expect(listQuery.withDeleted).toHaveBeenCalled();
    });

    it.each([
      [true, "r.public_token IS NOT NULL"],
      [false, "r.public_token IS NULL"],
    ] as const)(
      "scopes shared=%s to the requesting tenant",
      async (shared, condition) => {
        await service.findAll(mockUser, { shared });
        expect(listQuery.where).toHaveBeenCalledWith("r.user_id = :userId", {
          userId: mockUser.id,
        });
        expect(conditions()).toContain(condition);
      },
    );

    it("sorts newest first with the id as tie-break by default", async () => {
      await service.findAll(mockUser);
      expect(listQuery.orderBy).toHaveBeenCalledWith("r.created_at", "DESC");
      expect(listQuery.addOrderBy).toHaveBeenCalledWith("r.id", "DESC");
    });

    it("sorts by number as the counter value read from the text, then the text, then the id", async () => {
      await service.findAll(mockUser, {
        sortBy: "number",
        sortOrder: "ASC" as never,
      });
      expect(listQuery.orderBy).toHaveBeenCalledWith(
        expect.stringMatching(
          /CAST\(substring\(r\.number from '\[0-9\]\{1,18\}\$'\) AS bigint\)/,
        ),
        "ASC",
        "NULLS LAST",
      );
      expect(listQuery.addOrderBy.mock.calls).toEqual([
        ["r.number", "ASC"],
        ["r.id", "ASC"],
      ]);
    });

    it.each([
      ["document_type", "r.document_type"],
      ["status", "r.status"],
    ])("sorts by %s from the allowlist", async (sortBy, column) => {
      await service.findAll(mockUser, { sortBy, sortOrder: "ASC" as never });
      expect(listQuery.orderBy).toHaveBeenCalledWith(column, "ASC");
    });

    it.each(["__proto__", "constructor", "toString"])(
      "ignores the inherited key %s",
      async (sortBy) => {
        await service.findAll(mockUser, { sortBy });
        expect(listQuery.orderBy).toHaveBeenCalledWith("r.created_at", "DESC");
      },
    );

    it("ignores a sort key outside the allowlist", async () => {
      await service.findAll(mockUser, { sortBy: "pdf_path; DROP TABLE x" });
      expect(listQuery.orderBy).toHaveBeenCalledWith("r.created_at", "DESC");
    });

    it("filters by type, status and the account's local days, as dates plus a zone name", async () => {
      dataSource.manager.query.mockResolvedValueOnce([
        { zone: "America/New_York" },
      ]);

      await service.findAll(mockUser, {
        type: DocumentType.INVOICE,
        status: ReceiptStatus.VOID,
        startDate: "2026-03-01",
        endDate: "2026-03-31",
      });

      const bounds = conditions().filter((c) => c.includes("created_at"));
      expect(bounds).toHaveLength(2);
      expect(bounds[0]).toContain("CAST(:startDate AS date)");
      expect(bounds[1]).toContain("CAST(:endDate AS date) + 1");
      for (const bound of bounds)
        expect(bound).toContain("AT TIME ZONE :zone) AT TIME ZONE 'UTC'");
      const params = Object.assign(
        {},
        ...listQuery.andWhere.mock.calls.map(([, values]) => values),
      );
      expect(params).toMatchObject({
        startDate: "2026-03-01",
        endDate: "2026-03-31",
        zone: "America/New_York",
      });
      expect(dataSource.manager.query).toHaveBeenCalledWith(
        expect.stringContaining("formatting"),
        [mockUser.id],
      );
    });

    it("uses Europe/Kyiv for an account without a saved configuration", async () => {
      dataSource.manager.query.mockResolvedValueOnce([]);
      await service.findAll(mockUser, { startDate: "2026-03-01" });
      const [, params] =
        listQuery.andWhere.mock.calls[listQuery.andWhere.mock.calls.length - 1];
      expect(params.zone).toBe("Europe/Kyiv");
    });

    it("falls back to Europe/Kyiv when the stored zone is not a real one", async () => {
      dataSource.manager.query.mockResolvedValueOnce([
        { zone: "Mars/Olympus" },
      ]);
      await service.findAll(mockUser, { endDate: "2026-03-01" });
      const [, params] =
        listQuery.andWhere.mock.calls[listQuery.andWhere.mock.calls.length - 1];
      expect(params.zone).toBe("Europe/Kyiv");
    });

    it("does not look the zone up when no date is asked for", async () => {
      await service.findAll(mockUser, {});
      expect(dataSource.manager.query).not.toHaveBeenCalled();
    });

    it("escapes LIKE wildcards in the search and adds the order number for digits", async () => {
      await service.findAll(mockUser, { search: "50%_off" });
      const [, plain] =
        listQuery.andWhere.mock.calls[listQuery.andWhere.mock.calls.length - 1];
      expect(plain).toEqual({ pattern: "%50\\%\\_off%" });

      await service.findAll(mockUser, { search: "#17" });
      const [, numeric] =
        listQuery.andWhere.mock.calls[listQuery.andWhere.mock.calls.length - 1];
      expect(numeric).toEqual({ pattern: "%#17%", orderNumber: 17 });
    });

    it("does not treat a number too large for an order as an order number", async () => {
      await service.findAll(mockUser, { search: "12345678901234" });
      const [, values] =
        listQuery.andWhere.mock.calls[listQuery.andWhere.mock.calls.length - 1];
      expect(values).not.toHaveProperty("orderNumber");
    });

    it("pages with offset and limit, capping the limit at 100", async () => {
      await service.findAll(mockUser, { offset: 10, limit: 500 });
      expect(listQuery.offset).toHaveBeenCalledWith(10);
      expect(listQuery.limit).toHaveBeenCalledWith(100);
    });
  });

  describe("findOne", () => {
    it("should return a receipt with relations", async () => {
      receiptsRepo.findOne.mockResolvedValue(mockReceipt);

      const result = await service.findOne("receipt-1", mockUser);

      expect(result).toEqual(mockReceipt);
    });

    it("should throw if receipt not found", async () => {
      receiptsRepo.findOne.mockResolvedValue(null);

      await expect(service.findOne("unknown", mockUser)).rejects.toThrow(
        ApiErrorResponse,
      );
    });
  });

  const firstAttempt = {
    type: DocumentType.WAYBILL,
    buyer: buildBuyer({ name: "Frozen buyer" }),
    issueDate: "2025-11-12",
    vatRatePercent: 17,
    details: {},
  };

  // Exercise the real snapshot and requisite checks. Only the final HTML template is stubbed.
  function useWaybillSnapshots(primary: boolean, templateId = "standard") {
    const order = { ...sampleOrder(mockUser.id), is_locked: true };
    const config = legacyConfig(null);
    config.templateId = templateId;
    config.company.companyName = "Seller";
    config.company.companyTaxId = primary ? "12345678" : "";
    const manager = {
      findOne: jest.fn(async (entity) => (entity === Order ? order : null)),
      query: jest.fn(),
    };
    const configs = {
      resolve: async () => ({
        config,
        revision: 1,
        limits: PLAN_LIMITS.business,
      }),
      assertTemplate: jest.fn(),
      lock: jest.fn(),
      read: async () => ({ revision: 1 }),
    };
    const templates = {
      prepareTemplateData: () => ({}),
      renderTemplate: async () => "<html></html>",
    };
    const real = new ReceiptSnapshotService(
      { manager } as never,
      configs as never,
      { stage: jest.fn(), attach: jest.fn() } as never,
      new DocumentRenderService(templates as never, undefined, undefined),
    );
    snapshots.prepare.mockImplementation(real.prepare.bind(real));
    snapshots.preflight.mockImplementation(real.preflight.bind(real));
    return { real, manager, order };
  }

  describe("generateReceipt frozen durable intent", () => {
    function transaction(existing: Partial<Receipt> | null = null) {
      const manager = {
        findOne: jest.fn(async (entity) =>
          entity === Order ? mockOrder : existing,
        ),
        findOneOrFail: jest.fn(async () => ({
          ...existing,
          status: ReceiptStatus.PROCESSING,
        })),
        create: jest.fn((_entity, value) => value),
        save: jest.fn(async (_entity, value) => ({
          id: "receipt-1",
          ...value,
        })),
        query: jest.fn(),
        update: jest.fn(),
        count: jest.fn().mockResolvedValue(0),
      };
      snapshots.prepare.mockResolvedValue({
        html: "frozen",
        snapshot: { config: legacyConfig(null) },
      });
      snapshots.validatePrepared.mockResolvedValue(mockOrder);
      dataSource.transaction.mockImplementation(async (callback) =>
        callback(manager),
      );
      return manager;
    }
    it.each(["legacy route", "generateReceipt", "generic route"])(
      "issues a standard waybill without tax or VAT IDs via %s",
      async (path) => {
        transaction();
        useWaybillSnapshots(false);
        if (path === "legacy route")
          await new ReceiptsController(service).createReceipt("order-1", {
            user: mockUser,
          });
        else if (path === "generateReceipt")
          await service.generateReceipt("order-1", mockUser);
        else
          await service.generateDocument(
            "order-1",
            mockUser,
            DocumentType.WAYBILL,
          );
        expect(snapshots.prepare.mock.calls[0][6]).toBeUndefined();
        expect(
          snapshots.candidate.mock.calls[0][0].snapshot,
        ).not.toHaveProperty("document");
        expect(receiptQueue.dispatch).toHaveBeenCalled();
      },
    );

    it("creates a primary waybill through the generic controller without freezing the selector", async () => {
      transaction();
      useWaybillSnapshots(true);
      await new ReceiptsController(service).createDocument(
        "order-1",
        { user: mockUser },
        { type: "waybill", details: { form: "primary" } },
      );
      expect(snapshots.prepare.mock.calls[0][6]).toMatchObject({
        type: DocumentType.WAYBILL,
        details: {},
      });
      expect(
        snapshots.candidate.mock.calls[0][0].snapshot.document,
      ).toMatchObject({ type: DocumentType.WAYBILL, details: {} });
      expect(receiptQueue.dispatch).toHaveBeenCalled();
    });

    describe.each([true, false])(
      "when the original waybill is primary = %s",
      (primary) => {
        it.each([
          ReceiptStatus.FAILED,
          ReceiptStatus.PROCESSING,
          ReceiptStatus.GENERATED,
        ])("rejects a form change before preflight for %s", async (status) => {
          const prior = {
            ...mockReceipt,
            status,
            generation_id: "old",
            document_type: DocumentType.WAYBILL,
          };
          receiptsRepo.findOne.mockResolvedValue(prior);
          const snapshot = primary ? { document: firstAttempt } : {};
          snapshots.internal.mockResolvedValue({
            ...prior,
            ...([ReceiptStatus.FAILED, ReceiptStatus.PROCESSING].includes(
              status,
            )
              ? { pending_snapshot: snapshot }
              : { active_snapshot: snapshot }),
          });
          await expect(
            service.generateDocument(
              "order-1",
              mockUser,
              DocumentType.WAYBILL,
              undefined,
              primary ? undefined : { form: "primary" },
            ),
          ).rejects.toMatchObject({
            statusCode: 409,
            errorCode: "WAYBILL_FORM_CONFLICT",
          });
          expect(snapshots.preflight).not.toHaveBeenCalled();
          expect(snapshots.prepare).not.toHaveBeenCalled();
          expect(dataSource.transaction).not.toHaveBeenCalled();
        });
      },
    );

    it.each(["generic", "legacy"])(
      "keeps the buyer and issue date on a %s retry of a failed primary waybill",
      async (path) => {
        const existing = {
          ...mockReceipt,
          document_type: DocumentType.WAYBILL,
          status: ReceiptStatus.FAILED,
          generation_id: "old",
        };
        transaction(existing);
        const { order } = useWaybillSnapshots(true);
        receiptsRepo.findOne.mockResolvedValue(existing);
        snapshots.internal.mockResolvedValue({
          ...existing,
          pending_snapshot: {
            order: captureOrder(order),
            document: firstAttempt,
          },
          pending_html: "old",
        });
        if (path === "generic") {
          await service.generateDocument(
            "order-1",
            mockUser,
            DocumentType.WAYBILL,
            { logoAction: "remove" },
            { form: "primary" },
          );
        } else {
          await service.generateReceipt("order-1", mockUser, {
            logoAction: "remove",
          });
        }
        expect(snapshots.prepare.mock.calls[0][6]).toEqual({
          type: DocumentType.WAYBILL,
          details: {},
          carryOver: {
            buyer: firstAttempt.buyer,
            issueDate: firstAttempt.issueDate,
          },
        });
        expect(
          snapshots.candidate.mock.calls[0][0].snapshot.document,
        ).toMatchObject({
          buyer: firstAttempt.buyer,
          issueDate: firstAttempt.issueDate,
          details: {},
        });
      },
    );

    function competingWaybill(stage: string, status: ReceiptStatus) {
      const prior = {
        ...mockReceipt,
        status,
        generation_id: "winner",
        document_type: DocumentType.WAYBILL,
      };
      const manager = transaction(stage === "order lock" ? prior : null);
      receiptsRepo.findOne.mockResolvedValueOnce(
        stage === "initial lookup" ? prior : null,
      );
      if (stage === "insert race") {
        receiptsRepo.findOne.mockResolvedValueOnce(prior);
        manager.save.mockRejectedValueOnce(
          new QueryFailedError("insert", [], {
            code: "23505",
            constraint: "IDX_receipts_order_document_type",
          } as any),
        );
      }
      return prior;
    }

    it.each(["order lock", "insert race"])(
      "rejects a competing standard waybill at %s instead of returning its processing job",
      async (stage) => {
        const winner = competingWaybill(stage, ReceiptStatus.PROCESSING);
        snapshots.internal.mockResolvedValue({
          ...winner,
          pending_snapshot: {},
        });
        await expect(
          service.generateDocument(
            "order-1",
            mockUser,
            DocumentType.WAYBILL,
            undefined,
            { form: "primary" },
          ),
        ).rejects.toMatchObject({
          statusCode: 409,
          errorCode: "WAYBILL_FORM_CONFLICT",
        });
        expect(receiptQueue.dispatch).not.toHaveBeenCalled();
      },
    );

    it.each(["initial lookup", "order lock", "insert race"])(
      "refuses a void waybill before checking its form at %s",
      async (stage) => {
        competingWaybill(stage, ReceiptStatus.VOID);
        await expect(
          service.generateDocument(
            "order-1",
            mockUser,
            DocumentType.WAYBILL,
            undefined,
            { form: "primary" },
          ),
        ).rejects.toMatchObject({
          statusCode: 409,
          errorCode: "RECEIPT_ALREADY_EXISTS",
        });
        expect(snapshots.internal).not.toHaveBeenCalled();
      },
    );

    it.each(["generic", "legacy"])(
      "reuses frozen HTML on a %s retry of a failed primary without customization",
      async (path) => {
        const existing = {
          ...mockReceipt,
          document_type: DocumentType.WAYBILL,
          status: ReceiptStatus.FAILED,
          generation_id: "old",
        };
        const manager = transaction(existing);
        receiptsRepo.findOne.mockResolvedValue(existing);
        snapshots.internal.mockResolvedValue({
          ...existing,
          pending_snapshot: { document: firstAttempt },
          pending_html: "frozen",
        });
        if (path === "generic")
          await service.generateDocument(
            "order-1",
            mockUser,
            DocumentType.WAYBILL,
            undefined,
            { form: "primary" },
          );
        else await service.generateReceipt("order-1", mockUser);
        expect(snapshots.preflight).not.toHaveBeenCalled();
        expect(snapshots.prepare).not.toHaveBeenCalled();
        expect(manager.update.mock.calls[0][2]).not.toHaveProperty(
          "pending_snapshot",
        );
      },
    );

    it("refuses an invalid primary waybill amount before numbering", async () => {
      const { real, order } = useWaybillSnapshots(true);
      order.total_cents = -1;
      await expect(
        real.preflight(
          mockUser.id,
          order.id,
          { logoAction: "keep" },
          { type: DocumentType.WAYBILL, details: {} },
        ),
      ).rejects.toMatchObject({ errorCode: "DOCUMENT_AMOUNT_INVALID" });
    });

    it("rechecks VAT registration for a primary waybill under the lock", async () => {
      const { real, manager, order } = useWaybillSnapshots(true);
      const prepared = await real.prepare(
        mockUser.id,
        order.id,
        "N",
        { logoAction: "keep" },
        undefined,
        undefined,
        { type: DocumentType.WAYBILL, details: {} },
      );
      manager.findOne.mockImplementation(async (entity) =>
        entity === Order ? order : ({ companyVatPayer: true } as never),
      );
      await expect(
        real.validatePrepared(
          mockUser.id,
          order.id,
          prepared,
          manager as never,
        ),
      ).rejects.toMatchObject({
        errorCode: "DOCUMENT_REQUISITES_MISSING",
        details: { fields: ["seller.vatId"] },
      });
    });

    it("freezes content before committing receipt and identifier-only outbox, then publishes", async () => {
      const manager = transaction();
      const result = await service.generateReceipt("order-1", mockUser);
      expect(snapshots.prepare).toHaveBeenCalled();
      expect(manager.save).toHaveBeenCalledWith(
        ReceiptGenerationOutbox,
        expect.objectContaining({
          receipt_id: "receipt-1",
          generation_id: result.generation_id,
        }),
      );
      expect(receiptQueue.dispatch).toHaveBeenCalledTimes(1);
    });
    it("does not publish when the candidate transaction rolls back", async () => {
      const manager = transaction();
      manager.save.mockRejectedValueOnce(new Error("write failed"));
      await expect(
        service.generateReceipt("order-1", mockUser),
      ).rejects.toThrow("write failed");
      expect(receiptQueue.dispatch).not.toHaveBeenCalled();
    });
    it("returns a pending generation without preparing new content or publishing again", async () => {
      const existing = {
        ...mockReceipt,
        status: ReceiptStatus.PROCESSING,
        generation_id: "old",
      };
      receiptsRepo.findOne.mockResolvedValue(existing);
      expect(await service.generateReceipt("order-1", mockUser)).toEqual(
        existing,
      );
      expect(snapshots.prepare).not.toHaveBeenCalled();
    });
    it("retries a failed frozen candidate with a new generation, preserving share-token state", async () => {
      const existing = {
        ...mockReceipt,
        status: ReceiptStatus.FAILED,
        generation_id: "old",
      };
      const manager = transaction(existing);
      receiptsRepo.findOne.mockResolvedValue(existing);
      snapshots.internal.mockResolvedValue({
        ...existing,
        pending_html: "frozen",
        pending_snapshot: {},
      });
      await service.generateReceipt("order-1", mockUser);
      expect(snapshots.prepare).not.toHaveBeenCalled();
      expect(manager.update).toHaveBeenCalledWith(
        Receipt,
        expect.any(Object),
        expect.objectContaining({
          status: ReceiptStatus.PROCESSING,
          generation_id: expect.not.stringMatching(/^old$/),
        }),
      );
      expect(manager.update.mock.calls[0][2]).not.toHaveProperty(
        "public_token",
      );
    });
    it("refuses an existing generated receipt", async () => {
      receiptsRepo.findOne.mockResolvedValue({
        ...mockReceipt,
        status: ReceiptStatus.GENERATED,
      });
      await expect(
        service.generateReceipt("order-1", mockUser),
      ).rejects.toThrow(ApiErrorResponse);
    });
    it("hands the number back when the final transaction fails", async () => {
      const manager = transaction();
      receiptsRepo.findOne.mockResolvedValue(null);
      manager.save.mockRejectedValueOnce(new Error("write failed"));
      await expect(
        service.generateReceipt("order-1", mockUser),
      ).rejects.toThrow("write failed");
      const sql: string[] = dataSource.manager.query.mock.calls.map(
        (call: unknown[]) => call[0],
      );
      expect(sql[0]).toContain("+ 1");
      expect(sql[1]).toContain('"value" - 1');
    });
    it("keeps the number of a retried document and releases nothing", async () => {
      const existing = {
        ...mockReceipt,
        status: ReceiptStatus.FAILED,
        generation_id: "old",
      };
      transaction(existing);
      receiptsRepo.findOne.mockResolvedValue(existing);
      snapshots.internal.mockResolvedValue({
        ...existing,
        pending_html: "frozen",
        pending_snapshot: {},
      });
      dataSource.transaction.mockRejectedValueOnce(new Error("write failed"));
      await expect(
        service.generateReceipt("order-1", mockUser),
      ).rejects.toThrow("write failed");
      expect(dataSource.manager.query).not.toHaveBeenCalled();
    });
    it("propagates authoritative preparation failure without durable writes", async () => {
      transaction();
      snapshots.prepare.mockRejectedValue(new Error("Order changed"));
      await expect(
        service.generateReceipt("order-1", mockUser),
      ).rejects.toThrow("Order changed");
      expect(dataSource.transaction).not.toHaveBeenCalled();
    });
  });

  describe("reissue of voided documents", () => {
    const liveOnly = expect.objectContaining({
      where: expect.objectContaining({ status: Not(ReceiptStatus.VOID) }),
    });
    function transaction(existing: Partial<Receipt> | null = null) {
      const manager = {
        findOne: jest.fn(async (entity) =>
          entity === Order ? mockOrder : existing,
        ),
        findOneOrFail: jest.fn(async () => ({
          ...existing,
          status: ReceiptStatus.PROCESSING,
        })),
        create: jest.fn((_entity, value) => value),
        save: jest.fn(async (_entity, value) => ({ id: "new-row", ...value })),
        query: jest.fn(),
        update: jest.fn(),
        count: jest.fn().mockResolvedValue(0),
      };
      snapshots.prepare.mockImplementation(
        async (_user, _order, number: () => Promise<string>) => ({
          html: "frozen",
          number: await number(),
          snapshot: { config: legacyConfig(null) },
        }),
      );
      snapshots.validatePrepared.mockResolvedValue(mockOrder);
      dataSource.transaction.mockImplementation(async (callback) =>
        callback(manager),
      );
      return manager;
    }

    it.each([DocumentType.INVOICE, DocumentType.ACT])(
      "creates a new %s row with a new number when only a voided one exists",
      async (type) => {
        const manager = transaction();
        receiptsRepo.findOne.mockResolvedValue(null);
        dataSource.manager.query.mockResolvedValue([{ value: 2 }]);

        const result = await service.generateDocument(
          "order-1",
          mockUser,
          type,
        );

        expect(receiptsRepo.findOne).toHaveBeenCalledWith(liveOnly);
        expect(manager.findOne).toHaveBeenCalledWith(Receipt, liveOnly);
        expect(receiptsRepo.count).not.toHaveBeenCalled();
        expect(manager.update).not.toHaveBeenCalled();
        expect(manager.save).toHaveBeenCalledWith(
          Receipt,
          expect.objectContaining({
            document_type: type,
            status: ReceiptStatus.PROCESSING,
            number: expect.stringMatching(/2$/),
          }),
        );
        expect(result.id).toBe("new-row");
        expect(receiptQueue.dispatch).toHaveBeenCalledTimes(1);
      },
    );

    it.each([
      DocumentType.WAYBILL,
      DocumentType.SALES_RECEIPT,
      DocumentType.PACKING_LIST,
    ])("keeps a voided %s closed", async (type) => {
      transaction();
      receiptsRepo.findOne.mockResolvedValue(null);
      receiptsRepo.count.mockResolvedValue(1);

      await expect(
        service.generateDocument("order-1", mockUser, type),
      ).rejects.toThrow(ApiErrorResponse);
      expect(receiptsRepo.count).toHaveBeenCalledWith({
        where: expect.objectContaining({
          document_type: type,
          status: ReceiptStatus.VOID,
        }),
      });
      expect(dataSource.transaction).not.toHaveBeenCalled();
    });

    it("re-checks a voided closed type inside the transaction", async () => {
      const manager = transaction();
      receiptsRepo.findOne.mockResolvedValue(null);
      manager.count.mockResolvedValue(1);

      await expect(
        service.generateDocument(
          "order-1",
          mockUser,
          DocumentType.PACKING_LIST,
        ),
      ).rejects.toThrow(ApiErrorResponse);
      expect(manager.save).not.toHaveBeenCalledWith(Receipt, expect.anything());
    });

    it("retries a failed invoice on its own live row and keeps its number", async () => {
      const failed = {
        ...mockReceipt,
        id: "live-invoice",
        document_type: DocumentType.INVOICE,
        status: ReceiptStatus.FAILED,
        generation_id: "old",
      };
      const manager = transaction(failed);
      receiptsRepo.findOne.mockResolvedValue(failed);
      snapshots.internal.mockResolvedValue({
        ...failed,
        pending_html: "frozen",
        pending_snapshot: {},
      });

      await service.generateDocument("order-1", mockUser, DocumentType.INVOICE);

      expect(manager.update).toHaveBeenCalledWith(
        Receipt,
        { id: "live-invoice", user_id: "user-1" },
        expect.objectContaining({ status: ReceiptStatus.PROCESSING }),
      );
      expect(dataSource.manager.query).not.toHaveBeenCalled();
    });

    it("retries a failed invoice with an explicit configuration under its first issue date, buyer and number", async () => {
      const buyer = { name: "Покупець", legalName: "ТОВ Покупець" };
      const failed = {
        ...mockReceipt,
        id: "live-invoice",
        number: "2025-000007",
        document_type: DocumentType.INVOICE,
        status: ReceiptStatus.FAILED,
        generation_id: "old",
      };
      const manager = transaction(failed);
      receiptsRepo.findOne.mockResolvedValue(failed);
      snapshots.internal.mockResolvedValue({
        ...failed,
        pending_html: "frozen",
        pending_snapshot: {
          order: { id: "order-1" },
          document: { issueDate: "2025-12-31", buyer },
        },
      });

      await service.generateDocument(
        "order-1",
        mockUser,
        DocumentType.INVOICE,
        { logoAction: "keep" },
        { paymentTermDays: 10 },
      );

      const request = expect.objectContaining({
        type: DocumentType.INVOICE,
        details: { paymentTermDays: 10 },
        carryOver: { buyer, issueDate: "2025-12-31" },
      });
      expect(snapshots.preflight).toHaveBeenCalledWith(
        "user-1",
        "order-1",
        expect.anything(),
        request,
      );
      expect(snapshots.prepare).toHaveBeenCalledWith(
        "user-1",
        "order-1",
        expect.any(Function),
        expect.anything(),
        undefined,
        { id: "order-1" },
        request,
      );
      // The candidate is built around the first attempt's number; nothing is drawn.
      const allocate = snapshots.prepare.mock
        .calls[0][2] as () => Promise<string>;
      await expect(allocate()).resolves.toBe("2025-000007");
      expect(dataSource.manager.query).not.toHaveBeenCalled();
      expect(manager.save).not.toHaveBeenCalledWith(Receipt, expect.anything());
      expect(manager.update).toHaveBeenCalledWith(
        Receipt,
        { id: "live-invoice", user_id: "user-1" },
        expect.objectContaining({ status: ReceiptStatus.PROCESSING }),
      );
      expect(manager.update.mock.calls[0][2]).not.toHaveProperty("number");
    });

    it("returns the live pending row for a concurrent reissue", async () => {
      const pending = {
        ...mockReceipt,
        id: "live-invoice",
        document_type: DocumentType.INVOICE,
        status: ReceiptStatus.PROCESSING,
        generation_id: "g1",
      };
      receiptsRepo.findOne.mockResolvedValue(pending);

      expect(
        await service.generateDocument(
          "order-1",
          mockUser,
          DocumentType.INVOICE,
        ),
      ).toEqual(pending);
      expect(snapshots.prepare).not.toHaveBeenCalled();
    });

    it("serializes concurrent waybill requests so a double click draws no extra number", async () => {
      const pending = {
        ...mockReceipt,
        status: ReceiptStatus.PROCESSING,
        generation_id: "g1",
      };
      // The first request sees no row; by the time the second one starts, the first
      // has committed its PROCESSING row, so the second must return it without preparing.
      snapshots.internal.mockResolvedValue(pending);
      let firstFinished = false;
      receiptsRepo.findOne.mockImplementation(async () =>
        firstFinished ? pending : null,
      );
      let signalEntered: () => void = () => undefined;
      const firstEnteredPrepare = new Promise<void>((resolve) => {
        signalEntered = resolve;
      });
      let releaseFirst: () => void = () => undefined;
      const firstMayFinish = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      snapshots.prepare.mockImplementationOnce(async () => {
        signalEntered();
        await firstMayFinish;
        firstFinished = true;
        throw new Error("stop after the first draw");
      });

      const requests = [
        service.generateDocument("order-1", mockUser, DocumentType.WAYBILL),
        service.generateDocument("order-1", mockUser, DocumentType.WAYBILL),
      ];
      // Both requests are issued while the first one is still preparing.
      await firstEnteredPrepare;
      releaseFirst();
      const results = await Promise.allSettled(requests);

      expect(snapshots.prepare).toHaveBeenCalledTimes(1);
      expect(results[0].status).toBe("rejected");
      expect(results[1]).toEqual({ status: "fulfilled", value: pending });
    });

    it("answers a lost cross-process race with the winner's pending row", async () => {
      const manager = transaction();
      const winner = {
        ...mockReceipt,
        status: ReceiptStatus.PROCESSING,
        generation_id: "g1",
      };
      receiptsRepo.findOne
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(winner);
      manager.save.mockRejectedValueOnce(
        Object.assign(
          new QueryFailedError("insert", [], {
            code: "23505",
            constraint: "IDX_receipts_order_document_type",
          } as any),
          {},
        ),
      );

      expect(
        await service.generateDocument(
          "order-1",
          mockUser,
          DocumentType.INVOICE,
        ),
      ).toEqual(winner);
      expect(receiptQueue.dispatch).not.toHaveBeenCalled();
    });

    it("reports the race as already existing when the winner is not pending", async () => {
      const manager = transaction();
      receiptsRepo.findOne.mockResolvedValueOnce(null).mockResolvedValueOnce({
        ...mockReceipt,
        status: ReceiptStatus.GENERATED,
      });
      manager.save.mockRejectedValueOnce(
        new QueryFailedError("insert", [], {
          code: "23505",
          constraint: "IDX_receipts_order_document_type",
        } as any),
      );

      await expect(
        service.generateDocument("order-1", mockUser, DocumentType.INVOICE),
      ).rejects.toThrow(ApiErrorResponse);
    });
  });

  describe("voidReceipt", () => {
    let manager$: any;
    it("should void a receipt and unlock order", async () => {
      const voidedReceipt = {
        ...mockReceipt,
        status: ReceiptStatus.VOID,
        void_reason: "Duplicate",
        voided_at: expect.any(Date),
        order: mockOrder,
      };
      dataSource.transaction.mockImplementation(async (cb: any) => {
        const manager = {
          findOne: jest.fn().mockResolvedValue({
            ...mockReceipt,
            status: ReceiptStatus.GENERATED,
            order: mockOrder,
          }),
          findOneOrFail: jest.fn().mockResolvedValue(voidedReceipt),
          save: jest.fn((entity, data) => Promise.resolve(data)),
          update: jest.fn(),
          exists: jest.fn().mockResolvedValue(false),
        };
        manager$ = manager;
        return cb(manager);
      });

      const result = await service.voidReceipt(
        "receipt-1",
        mockUser,
        "Duplicate",
      );

      expect(result.status).toBe(ReceiptStatus.VOID);
      expect(result.void_reason).toBe("Duplicate");
      expect(manager$.update).toHaveBeenLastCalledWith(
        Order,
        { id: mockReceipt.order_id, user_id: mockUser.id },
        { is_locked: false },
      );
    });

    const voidingManager = (receipt: Partial<Receipt>) => ({
      findOne: jest.fn(async (entity) =>
        entity === Order ? mockOrder : receipt,
      ),
      findOneOrFail: jest.fn(async () => ({
        ...receipt,
        status: ReceiptStatus.VOID,
      })),
      update: jest.fn(),
      exists: jest.fn().mockResolvedValue(false),
    });

    it.each([
      [DocumentType.WAYBILL, ReceiptStatus.PROCESSING],
      [DocumentType.WAYBILL, ReceiptStatus.FAILED],
      [DocumentType.SALES_RECEIPT, ReceiptStatus.FAILED],
      [DocumentType.PACKING_LIST, ReceiptStatus.PROCESSING],
    ])(
      "refuses to void a %s that is %s, which would close its slot for good",
      async (document_type, status) => {
        const manager = voidingManager({
          ...mockReceipt,
          document_type,
          status,
        });
        dataSource.transaction.mockImplementation(async (cb: any) =>
          cb(manager),
        );

        await expect(
          service.voidReceipt("receipt-1", mockUser, "stuck"),
        ).rejects.toMatchObject({
          statusCode: 409,
          errorCode: "DOCUMENT_NOT_VOIDABLE",
        });
        expect(manager.update).not.toHaveBeenCalled();
      },
    );

    it.each([
      [DocumentType.INVOICE, ReceiptStatus.FAILED],
      [DocumentType.QUOTE, ReceiptStatus.PROCESSING],
      [DocumentType.WAYBILL, ReceiptStatus.GENERATED],
    ])("still voids a %s that is %s", async (document_type, status) => {
      const manager = voidingManager({ ...mockReceipt, document_type, status });
      dataSource.transaction.mockImplementation(async (cb: any) => cb(manager));

      await expect(
        service.voidReceipt("receipt-1", mockUser, "x"),
      ).resolves.toMatchObject({ status: ReceiptStatus.VOID });
      expect(manager.update).toHaveBeenCalledWith(
        Receipt,
        { id: "receipt-1", user_id: "user-1" },
        expect.objectContaining({ status: ReceiptStatus.VOID }),
      );
    });

    it("should throw if receipt not found", async () => {
      dataSource.transaction.mockImplementation(async (cb: any) => {
        const manager = {
          findOne: jest.fn().mockResolvedValue(null),
        };
        return cb(manager);
      });

      await expect(
        service.voidReceipt("unknown", mockUser, "reason"),
      ).rejects.toThrow(ApiErrorResponse);
    });

    it("should throw if receipt already voided", async () => {
      dataSource.transaction.mockImplementation(async (cb: any) => {
        const manager = {
          findOne: jest.fn().mockResolvedValue({
            ...mockReceipt,
            status: ReceiptStatus.VOID,
          }),
        };
        return cb(manager);
      });

      await expect(
        service.voidReceipt("receipt-1", mockUser, "reason"),
      ).rejects.toMatchObject({
        statusCode: 400,
        errorCode: "RECEIPT_IS_ALREADY_VOIDED",
      });
    });
  });

  describe("voidForCancellation", () => {
    const cancellationManager = (rows: Partial<Receipt>[]) => ({
      find: jest.fn().mockResolvedValue(rows),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
    });

    it("locks live documents in id order and voids them with the shared field list", async () => {
      const manager = cancellationManager([
        {
          id: "receipt-1",
          user_id: "user-1",
          active_logo_asset_id: "logo-active",
          pending_logo_asset_id: "logo-pending",
        },
      ]);

      const voided = await service.voidForCancellation(
        manager as never,
        "order-1",
        "user-1",
      );

      expect(voided).toBe(1);
      expect(manager.find).toHaveBeenCalledWith(Receipt, {
        where: {
          order_id: "order-1",
          user_id: "user-1",
          status: expect.objectContaining({ _type: "not" }),
        },
        select: [
          "id",
          "user_id",
          "active_logo_asset_id",
          "pending_logo_asset_id",
        ],
        order: { id: "ASC" },
        lock: { mode: "pessimistic_write" },
      });
      const [, where, values] = manager.update.mock.calls[0];
      expect(where).toMatchObject({ id: "receipt-1", user_id: "user-1" });
      expect(values).toEqual({
        status: ReceiptStatus.VOID,
        voided_at: expect.any(Date),
        void_reason: "order_cancelled",
        public_token: null,
        replacement_status: null,
        replacement_error: null,
        pending_id: null,
        pending_snapshot: null,
        pending_html: null,
        pending_logo_asset_id: null,
        pending_expected_revision: null,
      });
      expect(values).not.toHaveProperty("pdf_path");
      expect(snapshots.releaseLogo).toHaveBeenCalledWith(
        "user-1",
        "logo-pending",
        manager,
      );
      // A cancelled order is never unlocked for editing.
      expect(
        manager.update.mock.calls.some(([entity]) => entity === Order),
      ).toBe(false);
    });

    it("keeps a pending logo that is also the active logo", async () => {
      const manager = cancellationManager([
        {
          id: "receipt-1",
          user_id: "user-1",
          active_logo_asset_id: "logo-1",
          pending_logo_asset_id: "logo-1",
        },
      ]);

      await service.voidForCancellation(manager as never, "order-1", "user-1");

      expect(snapshots.releaseLogo).not.toHaveBeenCalled();
    });

    it("does nothing when the order has no live document", async () => {
      const manager = cancellationManager([]);

      expect(
        await service.voidForCancellation(
          manager as never,
          "order-1",
          "user-1",
        ),
      ).toBe(0);
      expect(manager.update).not.toHaveBeenCalled();
    });
  });

  describe("getReceiptPdf", () => {
    it("returns an existing local PDF without resolving current settings", async () => {
      receiptsRepo.findOne.mockResolvedValue(mockReceipt);
      const result = await service.getReceiptPdf("receipt-1", mockUser);
      expect(result.filename).toBe("receipt-2025-000001.pdf");
      expect(artifacts.repair).not.toHaveBeenCalled();
    });
    it("returns an existing stored PDF", async () => {
      receiptsRepo.findOne.mockResolvedValue({
        ...mockReceipt,
        pdf_path: "object-storage://receipts/key.pdf",
      });
      pdfStorageService.parseObjectStoragePath.mockReturnValue({
        bucket: "bucket",
        key: "key.pdf",
      });
      pdfStorageService.fileExists.mockResolvedValue(true);
      pdfStorageService.downloadFile.mockResolvedValue(
        Buffer.from("%PDF stored"),
      );
      expect(
        (await service.getReceiptPdf("receipt-1", mockUser)).buffer.toString(),
      ).toBe("%PDF stored");
    });
    it("repairs a missing local PDF from its frozen active snapshot", async () => {
      receiptsRepo.findOne.mockResolvedValue(mockReceipt);
      (fs.readFile as jest.Mock).mockRejectedValueOnce(
        Object.assign(new Error("missing"), { code: "ENOENT" }),
      );
      artifacts.repair.mockResolvedValue(Buffer.from("%PDF frozen"));
      const result = await service.getReceiptPdf("receipt-1", mockUser);
      expect(result.buffer.toString()).toBe("%PDF frozen");
      expect(artifacts.repair).toHaveBeenCalledWith("receipt-1", mockUser.id);
    });
    it("repairs a missing stored PDF without deleting the old reference first", async () => {
      receiptsRepo.findOne.mockResolvedValue({
        ...mockReceipt,
        pdf_path: "object-storage://receipts/missing.pdf",
      });
      pdfStorageService.parseObjectStoragePath.mockReturnValue({
        bucket: "bucket",
        key: "missing.pdf",
      });
      pdfStorageService.fileExists.mockResolvedValue(false);
      artifacts.repair.mockResolvedValue(Buffer.from("%PDF repaired"));
      await service.getReceiptPdf("receipt-1", mockUser);
      expect(pdfStorageService.deleteFile).not.toHaveBeenCalled();
    });
    it("reports reconstruction required when frozen content is unavailable", async () => {
      receiptsRepo.findOne.mockResolvedValue(mockReceipt);
      (fs.readFile as jest.Mock).mockRejectedValueOnce(
        Object.assign(new Error("missing"), { code: "ENOENT" }),
      );
      await expect(
        service.getReceiptPdf("receipt-1", mockUser),
      ).rejects.toThrow("Frozen repair unavailable");
    });
  });

  describe("generateTestReceipt", () => {
    it("returns direct in-memory preview bytes with no receipt or storage writes", async () => {
      const bytes = await service.generateTestReceipt(mockUser);
      expect(bytes.toString()).toBe("%PDF preview");
      expect(renders.preview).toHaveBeenCalledWith(
        mockUser.id,
        { config: legacyConfig(null), logoAction: "keep" },
        expect.any(Object),
        undefined,
        { allowsLogo: true, allowsSignoff: true, hasAttribution: false },
      );
      expect(receiptsRepo.save).not.toHaveBeenCalled();
    });

    it("shows a free account what it would really issue: the fallback template, no logo, the service line", async () => {
      documents.planLimits.mockResolvedValue(PLAN_LIMITS.free);
      documents.templateForRender.mockResolvedValue("standard");
      documents.read.mockResolvedValue({
        config: { ...legacyConfig(null), templateId: "compact" },
        revision: 0,
      });

      await service.generateTestReceipt(mockUser);

      expect(documents.templateForRender).toHaveBeenCalledWith(
        mockUser.id,
        "compact",
      );
      expect(renders.preview).toHaveBeenCalledWith(
        mockUser.id,
        expect.objectContaining({
          config: expect.objectContaining({ templateId: "standard" }),
        }),
        expect.any(Object),
        undefined,
        { allowsLogo: false, allowsSignoff: false, hasAttribution: true },
      );
    });
  });

  describe("plan limits on documents", () => {
    afterEach(() => usePlan("business"));

    it.each([
      DocumentType.ACT,
      DocumentType.QUOTE,
      DocumentType.PACKING_LIST,
      DocumentType.RETURN_NOTE,
    ])(
      "refuses a %s on the free plan before anything is prepared",
      async (type) => {
        usePlan("free");

        await expect(
          service.generateDocument("order-1", mockUser, type),
        ).rejects.toMatchObject({
          errorCode: "DOCUMENT_TYPE_PLAN_RESTRICTED",
          statusCode: 402,
          details: { documentType: type },
        });
        expect(snapshots.prepare).not.toHaveBeenCalled();
      },
    );

    it("refuses replacing a document whose type the plan no longer has, but not redrawing it", async () => {
      usePlan("free");
      snapshots.internal.mockResolvedValue({
        ...mockReceipt,
        document_type: DocumentType.ACT,
        active_revision: 1,
      });

      await expect(
        service.regenerateReceiptPdf("receipt-1", mockUser, {
          mode: "replace",
          expectedActiveRevision: 1,
        }),
      ).rejects.toMatchObject({ errorCode: "DOCUMENT_TYPE_PLAN_RESTRICTED" });
    });

    it.each([
      ["downloading", () => service.getReceiptPdf("receipt-1", mockUser)],
      [
        "regenerating",
        () => service.regenerateReceiptPdf("receipt-1", mockUser),
      ],
      ["sharing", () => service.generatePublicToken("receipt-1", mockUser)],
    ])(
      "answers 410 when %s a record whose file was removed",
      async (_name, act) => {
        const purged = {
          ...mockReceipt,
          status: ReceiptStatus.GENERATED,
          content_purged_at: new Date(),
          pdf_path: null,
          order: { id: "order-1" },
        };
        receiptsRepo.findOne.mockResolvedValue(purged);
        snapshots.internal.mockResolvedValue(purged);

        await expect(act()).rejects.toMatchObject({
          errorCode: "DOCUMENT_CONTENT_PURGED",
          statusCode: 410,
        });
      },
    );
  });

  describe("regenerateReceiptPdf", () => {
    function replaceWaybill(
      primary: boolean,
      style = "standard",
      failed = false,
    ) {
      const { order } = useWaybillSnapshots(primary, style);
      const snapshot = {
        order: captureOrder(order),
        ...(primary ? { document: firstAttempt } : {}),
      };
      const active = {
        ...mockReceipt,
        document_type: DocumentType.WAYBILL,
        ...(failed
          ? {
              status: ReceiptStatus.FAILED,
              active_revision: 0,
              pending_snapshot: snapshot,
            }
          : { active_revision: 1, active_snapshot: snapshot }),
      };
      snapshots.internal.mockResolvedValue(active);
      snapshots.validatePrepared.mockResolvedValue(order);
      dataSource.transaction.mockImplementation(async (callback) =>
        callback({
          findOne: async () => active,
          update: jest.fn(),
          create: jest.fn(),
          save: jest.fn(),
          findOneOrFail: async () => active,
        }),
      );
      return service.regenerateReceiptPdf("receipt-1", mockUser, {
        mode: "replace",
        expectedActiveRevision: active.active_revision,
      });
    }

    it("replaces a standard waybill without tax or VAT IDs", async () => {
      await replaceWaybill(false);
      expect(snapshots.prepare.mock.calls[0][6]).toBeUndefined();
      expect(snapshots.candidate.mock.calls[0][0].snapshot).not.toHaveProperty(
        "document",
      );
    });

    it("keeps the primary buyer, date, details and VAT rate on replacement", async () => {
      await replaceWaybill(true);
      const { buyer, issueDate, details, vatRatePercent } = firstAttempt;
      expect(snapshots.prepare.mock.calls[0][6]).toEqual({
        type: DocumentType.WAYBILL,
        details: {},
        carryOver: { buyer, issueDate, details, vatRatePercent },
      });
      expect(
        snapshots.candidate.mock.calls[0][0].snapshot.document,
      ).toMatchObject(firstAttempt);
    });

    it("uses the pending primary snapshot when replacing a failed first attempt", async () => {
      await replaceWaybill(true, "standard", true);
      expect(
        snapshots.candidate.mock.calls[0][0].snapshot.document,
      ).toMatchObject(firstAttempt);
    });

    it("refuses delivery on a primary replacement", async () => {
      await expect(replaceWaybill(true, "delivery")).rejects.toMatchObject({
        errorCode: "DOCUMENT_TEMPLATE_UNSUPPORTED",
      });
      expect(dataSource.transaction).not.toHaveBeenCalled();
    });

    it("defaults to frozen reproduction and queues a candidate while preserving the active PDF", async () => {
      const active = {
        ...mockReceipt,
        active_revision: 1,
        generation_id: "old",
      };
      snapshots.internal.mockResolvedValue(active);
      snapshots.active.mockReturnValue({ html: "frozen", snapshot: {} });
      const manager = {
        findOne: jest.fn().mockResolvedValue(active),
        update: jest.fn(),
        create: jest.fn((_entity, value) => value),
        save: jest.fn(),
        findOneOrFail: jest
          .fn()
          .mockResolvedValue({ ...active, replacement_status: "processing" }),
      };
      dataSource.transaction.mockImplementation(async (callback) =>
        callback(manager),
      );
      await service.regenerateReceiptPdf("receipt-1", mockUser);
      expect(manager.update).toHaveBeenCalledWith(
        Receipt,
        expect.any(Object),
        expect.objectContaining({ replacement_status: "processing" }),
      );
      expect(manager.update.mock.calls[0][2]).not.toHaveProperty("pdf_path");
      expect(manager.update.mock.calls[0][2]).not.toHaveProperty(
        "public_token",
      );
      expect(pdfStorageService.deleteFile).not.toHaveBeenCalled();
    });
    it("requires a revision and reconstruction confirmation for legacy replacement", async () => {
      snapshots.internal.mockResolvedValue({
        ...mockReceipt,
        active_revision: 0,
      });
      await expect(
        service.regenerateReceiptPdf("receipt-1", mockUser, {
          mode: "replace",
        }),
      ).rejects.toThrow("Expected active revision");
      await expect(
        service.regenerateReceiptPdf("receipt-1", mockUser, {
          mode: "replace",
          expectedActiveRevision: 0,
        }),
      ).rejects.toThrow("Confirm reconstruction");
    });
    it("rejects stale active revisions before rendering", async () => {
      snapshots.internal.mockResolvedValue({
        ...mockReceipt,
        active_revision: 2,
      });
      await expect(
        service.regenerateReceiptPdf("receipt-1", mockUser, {
          expectedActiveRevision: 1,
        }),
      ).rejects.toThrow("Document changed");
      expect(snapshots.prepare).not.toHaveBeenCalled();
    });
  });

  describe("generatePublicToken", () => {
    const tokenUpdate = {
      update: jest.fn().mockReturnThis(),
      set: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      execute: jest.fn(),
    };
    const liveOrder = { id: "order-1", deleted_at: null };
    const shareable = (overrides: Record<string, unknown> = {}) => ({
      ...mockReceipt,
      status: ReceiptStatus.GENERATED,
      public_token: null,
      order: liveOrder,
      ...overrides,
    });
    beforeEach(() => {
      tokenUpdate.execute.mockResolvedValue({ affected: 1 });
      receiptsRepo.createQueryBuilder = jest.fn().mockReturnValue(tokenUpdate);
      (service as any).configService = {
        get: jest.fn().mockReturnValue("https://app.example.com"),
      };
    });

    it("should generate a public token for a generated receipt", async () => {
      receiptsRepo.findOne.mockResolvedValue(shareable());

      const result = await service.generatePublicToken("receipt-1", mockUser);

      expect(result.token).toBeDefined();
      expect(result.token).toHaveLength(64);
      expect(result.url).toContain("/r/");
      expect(tokenUpdate.set).toHaveBeenCalledWith({
        public_token: expect.any(String),
      });
      // Re-checked inside the UPDATE, so an order deleted in between gets no link.
      expect(tokenUpdate.andWhere).toHaveBeenCalledWith(
        expect.stringContaining('"o"."deleted_at" IS NULL'),
      );
    });

    it("loads the order with the receipt, so a soft-deleted one is absent", async () => {
      receiptsRepo.findOne.mockResolvedValue(shareable());

      await service.generatePublicToken("receipt-1", mockUser);

      expect(receiptsRepo.findOne).toHaveBeenCalledWith({
        where: { id: "receipt-1", user_id: mockUser.id },
        relations: { order: true },
      });
    });

    it("answers a document of a deleted order with 404 RECEIPT_NOT_FOUND", async () => {
      // The join drops a soft-deleted order, so the receipt comes back without it.
      receiptsRepo.findOne.mockResolvedValue(shareable({ order: null }));

      await expect(
        service.generatePublicToken("receipt-1", mockUser),
      ).rejects.toMatchObject({
        statusCode: 404,
        errorCode: "RECEIPT_NOT_FOUND",
      });
      expect(tokenUpdate.execute).not.toHaveBeenCalled();
    });

    it("answers 404 RECEIPT_NOT_FOUND when the order was deleted before the UPDATE", async () => {
      receiptsRepo.findOne
        .mockResolvedValueOnce(shareable())
        .mockResolvedValueOnce(shareable({ order: null }));
      tokenUpdate.execute.mockResolvedValue({ affected: 0 });

      await expect(
        service.generatePublicToken("receipt-1", mockUser),
      ).rejects.toMatchObject({
        statusCode: 404,
        errorCode: "RECEIPT_NOT_FOUND",
      });
    });

    it("returns the winning token of a concurrent share", async () => {
      receiptsRepo.findOne
        .mockResolvedValueOnce(shareable())
        .mockResolvedValueOnce(shareable({ public_token: "winner" }));
      tokenUpdate.execute.mockResolvedValue({ affected: 0 });

      const result = await service.generatePublicToken("receipt-1", mockUser);

      expect(result.token).toBe("winner");
    });

    it("should return existing token if already shared", async () => {
      receiptsRepo.findOne.mockResolvedValue(
        shareable({ public_token: "existing-token-abc" }),
      );

      const result = await service.generatePublicToken("receipt-1", mockUser);

      expect(result.token).toBe("existing-token-abc");
      expect(result.url).toBe("https://app.example.com/r/existing-token-abc");
      expect(receiptsRepo.save).not.toHaveBeenCalled();
    });

    it("should throw if receipt not found", async () => {
      receiptsRepo.findOne.mockResolvedValue(null);

      await expect(
        service.generatePublicToken("unknown", mockUser),
      ).rejects.toMatchObject({
        statusCode: 404,
        errorCode: "RECEIPT_NOT_FOUND",
      });
    });

    it.each([ReceiptStatus.PROCESSING, ReceiptStatus.VOID])(
      "answers a %s document with 400",
      async (status) => {
        receiptsRepo.findOne.mockResolvedValue(shareable({ status }));

        await expect(
          service.generatePublicToken("receipt-1", mockUser),
        ).rejects.toMatchObject({ statusCode: 400 });
      },
    );
  });

  describe("revokePublicToken", () => {
    it("should set public_token to null", async () => {
      receiptsRepo.findOne.mockResolvedValue({
        ...mockReceipt,
        public_token: "some-token",
      });
      receiptsRepo.findOneOrFail.mockResolvedValue({
        ...mockReceipt,
        public_token: null,
      });

      await service.revokePublicToken("receipt-1", mockUser);

      expect(receiptsRepo.update).toHaveBeenCalledWith(
        { id: "receipt-1", user_id: mockUser.id },
        expect.objectContaining({ public_token: null }),
      );
      expect(receiptsRepo.findOneOrFail).toHaveBeenCalledWith({
        where: { id: "receipt-1", user_id: mockUser.id },
      });
    });

    it("should throw if receipt not found", async () => {
      receiptsRepo.findOne.mockResolvedValue(null);

      await expect(
        service.revokePublicToken("unknown", mockUser),
      ).rejects.toThrow(ApiErrorResponse);
    });
  });

  describe("getPublicReceipt", () => {
    it.each(["free", "business"] as const)(
      "returns frozen details and current %s attribution",
      async (plan) => {
        documents.planLimits.mockResolvedValue(PLAN_LIMITS[plan]);
        const query = {
          addSelect: jest.fn().mockReturnThis(),
          where: jest.fn().mockReturnThis(),
          getOne: jest.fn().mockResolvedValue({
            ...mockReceipt,
            active_snapshot: {
              publicProjection: {
                companyInfo: { companyName: "Frozen Corp" },
                order: { id: "order" },
              },
            },
          }),
        };
        receiptsRepo.createQueryBuilder = jest.fn().mockReturnValue(query);
        const result = await service.getPublicReceipt("a".repeat(64));
        expect(result.companyInfo.companyName).toBe("Frozen Corp");
        expect(result.hasAttribution).toBe(plan === "free");
        expect(documents.planLimits).toHaveBeenCalledWith(mockReceipt.user_id);
      },
    );
    it("rejects malformed public tokens", async () => {
      await expect(service.getPublicReceipt("bad-token")).rejects.toThrow(
        ApiErrorResponse,
      );
    });
  });

  describe("getPublicReceiptPdf", () => {
    it("should return PDF buffer from local file", async () => {
      receiptsRepo.findOne.mockResolvedValue({
        ...mockReceipt,
        public_token: "a".repeat(64),
        pdf_path: "/local/receipt.pdf",
      });

      const result = await service.getPublicReceiptPdf("a".repeat(64));

      expect(result.filename).toBe("receipt-2025-000001.pdf");
      expect(Buffer.isBuffer(result.buffer)).toBe(true);
    });

    it("should return PDF buffer from object storage", async () => {
      receiptsRepo.findOne.mockResolvedValue({
        ...mockReceipt,
        public_token: "a".repeat(64),
        pdf_path: "object-storage://bucket/key.pdf",
      });

      pdfStorageService.parseObjectStoragePath.mockReturnValue({
        bucket: "bucket",
        key: "key.pdf",
      });
      pdfStorageService.fileExists.mockResolvedValue(true);
      pdfStorageService.downloadFile.mockResolvedValue(
        Buffer.from("pdf-content"),
      );

      const result = await service.getPublicReceiptPdf("a".repeat(64));

      expect(result.filename).toBe("receipt-2025-000001.pdf");
      expect(pdfStorageService.downloadFile).toHaveBeenCalledWith(
        "bucket",
        "key.pdf",
      );
    });

    it("should throw 404 if token not found", async () => {
      receiptsRepo.findOne.mockResolvedValue(null);

      await expect(service.getPublicReceiptPdf("bad-token")).rejects.toThrow(
        ApiErrorResponse,
      );
    });

    it("should throw if receipt has no pdf_path", async () => {
      receiptsRepo.findOne.mockResolvedValue({
        ...mockReceipt,
        public_token: "a".repeat(64),
        pdf_path: null,
      });

      await expect(service.getPublicReceiptPdf("a".repeat(64))).rejects.toThrow(
        ApiErrorResponse,
      );
    });

    it("should throw if object storage path is invalid", async () => {
      receiptsRepo.findOne.mockResolvedValue({
        ...mockReceipt,
        public_token: "a".repeat(64),
        pdf_path: "object-storage://invalid",
      });

      pdfStorageService.parseObjectStoragePath.mockReturnValue(null);

      await expect(service.getPublicReceiptPdf("a".repeat(64))).rejects.toThrow(
        ApiErrorResponse,
      );
    });
  });

  describe("getPublicReceiptPdf - the 404 never names the storage path", () => {
    it.each([
      [
        "the object is gone",
        { bucket: "secret-bucket", key: "u-1/x.pdf" },
        false,
      ],
      ["the stored path cannot be parsed", null, true],
    ])("when %s", async (_name, parsed, exists) => {
      receiptsRepo.findOne.mockResolvedValue({
        ...mockReceipt,
        public_token: "a".repeat(64),
        pdf_path: "object-storage://secret-bucket/u-1/x.pdf",
      });
      pdfStorageService.parseObjectStoragePath.mockReturnValue(parsed);
      pdfStorageService.fileExists.mockResolvedValue(exists);
      const warn = jest.spyOn((service as any).logger, "warn");

      const error = (await service
        .getPublicReceiptPdf("a".repeat(64))
        .catch((caught: unknown) => caught)) as ApiErrorResponse;

      expect(error).toMatchObject({
        statusCode: 404,
        errorCode: "FILE_NOT_FOUND",
        message: "File not found: receipt PDF",
      });
      expect(JSON.stringify(error.toJSON())).not.toMatch(/secret-bucket|u-1/);
      // The path is kept for operators.
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining("object-storage://secret-bucket/u-1/x.pdf"),
      );
    });
  });

  describe("getPublicReceiptPdf - object storage file not found", () => {
    it("should throw when object storage file does not exist", async () => {
      receiptsRepo.findOne.mockResolvedValue({
        ...mockReceipt,
        public_token: "a".repeat(64),
        pdf_path: "object-storage://bucket/key.pdf",
      });

      pdfStorageService.parseObjectStoragePath.mockReturnValue({
        bucket: "bucket",
        key: "key.pdf",
      });
      pdfStorageService.fileExists.mockResolvedValue(false);

      await expect(service.getPublicReceiptPdf("a".repeat(64))).rejects.toThrow(
        ApiErrorResponse,
      );
    });
  });

  describe("PDF recovery boundaries", () => {
    it("does not repair or rewrite a PDF on a transient storage failure", async () => {
      receiptsRepo.findOne.mockResolvedValue({
        ...mockReceipt,
        pdf_path: "object-storage://receipts/old.pdf",
      });
      pdfStorageService.parseObjectStoragePath.mockReturnValue({
        bucket: "bucket",
        key: "old.pdf",
      });
      pdfStorageService.fileExists.mockRejectedValue(
        new Error("Temporary storage outage"),
      );
      await expect(
        service.getReceiptPdf("receipt-1", mockUser),
      ).rejects.toThrow("Temporary storage outage");
      expect(artifacts.repair).not.toHaveBeenCalled();
    });
    it("uses frozen repair when active PDF metadata has no path", async () => {
      receiptsRepo.findOne.mockResolvedValue({
        ...mockReceipt,
        pdf_path: null,
      });
      artifacts.repair.mockResolvedValue(Buffer.from("%PDF frozen"));
      expect(
        (await service.getReceiptPdf("receipt-1", mockUser)).buffer.toString(),
      ).toBe("%PDF frozen");
    });
  });
});
