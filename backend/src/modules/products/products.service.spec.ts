import { Test, TestingModule } from "@nestjs/testing";
import { getRepositoryToken, getDataSourceToken } from "@nestjs/typeorm";
import { ProductsService } from "./products.service";
import { Currency, Product } from "./entities/product.entity";
import { Supplier } from "../suppliers/entities/supplier.entity";
import { ApiErrorResponse, ApiErrors } from "../../common/errors/ApiError";
import { User } from "../users/entities/user.entity";
import { SortOrder } from "../../common/dto/pagination.dto";
import { SubscriptionService } from "../subscription/subscription.service";
import { CreateProductDto } from "./dto/create-product.dto";
import { QueryFailedError } from "typeorm";

const uniqueViolation = (constraint: string) =>
  new QueryFailedError(
    'INSERT INTO "products"',
    [],
    Object.assign(new Error("duplicate key value violates unique constraint"), {
      code: "23505",
      constraint,
    }),
  );

describe("ProductsService", () => {
  let service: ProductsService;
  let productsRepo: any;
  let dataSource: any;
  let txManager: any;
  let queryBuilder: any;
  let subscriptionService: {
    assertCanCreateProductInTx: jest.Mock;
    assertFeature: jest.Mock;
  };
  // The subscription row both managers read; null is an account without one (free).
  let subscription: { plan: string } | null;
  const mockUser = { id: "user-1" } as User;

  const mockProduct: Partial<Product> = {
    id: "prod-1",
    name: "Widget",
    purchase_price_cents: 500,
    sale_price_cents: 1000,
    quantity: 50,
    user_id: "user-1",
  };

  beforeEach(async () => {
    const mockQueryBuilder = {
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      skip: jest.fn().mockReturnThis(),
      take: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      addSelect: jest.fn().mockReturnThis(),
      getManyAndCount: jest.fn().mockResolvedValue([[mockProduct], 1]),
      getMany: jest.fn().mockResolvedValue([mockProduct]),
      getRawOne: jest.fn(),
      update: jest.fn().mockReturnThis(),
      set: jest.fn().mockReturnThis(),
      execute: jest.fn().mockResolvedValue({ affected: 1 }),
    };

    queryBuilder = mockQueryBuilder;
    subscription = { plan: "business" };
    const findSubscription = () => Promise.resolve(subscription);
    txManager = {
      findOne: jest.fn(findSubscription),
      create: jest.fn((_entity, data) => ({ ...data })),
      save: jest.fn((data) => Promise.resolve({ id: "prod-1", ...data })),
      exists: jest.fn().mockResolvedValue(true),
    };
    productsRepo = {
      findOne: jest.fn(),
      createQueryBuilder: jest.fn().mockReturnValue(mockQueryBuilder),
      softDelete: jest.fn().mockResolvedValue({ affected: 1 }),
      manager: {
        findOne: jest.fn(findSubscription),
        transaction: jest.fn((work) => work(txManager)),
        exists: jest.fn().mockResolvedValue(true),
      },
    };
    subscriptionService = {
      assertCanCreateProductInTx: jest.fn(),
      assertFeature: jest.fn().mockResolvedValue(undefined),
    };

    dataSource = {
      query: jest.fn().mockResolvedValue([{ count: "0" }]),
      transaction: jest.fn((cb) =>
        cb({
          query: jest.fn(),
          delete: jest.fn(),
        }),
      ),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ProductsService,
        { provide: getRepositoryToken(Product), useValue: productsRepo },
        { provide: getDataSourceToken(), useValue: dataSource },
        { provide: SubscriptionService, useValue: subscriptionService },
      ],
    }).compile();

    service = module.get<ProductsService>(ProductsService);
  });

  describe("create", () => {
    it("should create a product", async () => {
      const dto = {
        name: "Widget",
        purchase_price_cents: 500,
        sale_price_cents: 1000,
        quantity: 50,
        currency: "UAH",
      };

      const result = await service.create(dto as any, mockUser);

      expect(txManager.create).toHaveBeenCalledWith(
        Product,
        expect.objectContaining({ ...dto, user_id: "user-1" }),
      );
      expect(txManager.save).toHaveBeenCalled();
      expect(result).toBeDefined();
    });

    it("checks the quota in the same transaction, before the insert", async () => {
      await service.create({ name: "Widget" } as any, mockUser);

      expect(
        subscriptionService.assertCanCreateProductInTx,
      ).toHaveBeenCalledWith(txManager, "user-1");
      expect(
        subscriptionService.assertCanCreateProductInTx.mock
          .invocationCallOrder[0],
      ).toBeLessThan(txManager.save.mock.invocationCallOrder[0]);
    });

    it("does not insert when the quota is exhausted", async () => {
      subscriptionService.assertCanCreateProductInTx.mockRejectedValue(
        ApiErrors.PRODUCT_LIMIT_EXCEEDED(10),
      );

      await expect(
        service.create({ name: "Widget" } as any, mockUser),
      ).rejects.toMatchObject({ errorCode: "PRODUCT_LIMIT_EXCEEDED" });
      expect(txManager.save).not.toHaveBeenCalled();
    });

    it("maps a duplicate live name (unique index) to 409 PRODUCT_ALREADY_EXISTS", async () => {
      txManager.save.mockRejectedValue(
        uniqueViolation("IDX_products_user_name"),
      );

      await expect(
        service.create({ name: "Widget" } as CreateProductDto, mockUser),
      ).rejects.toMatchObject({
        statusCode: 409,
        errorCode: "PRODUCT_ALREADY_EXISTS",
        error: "Product with name Widget already exists",
      });
    });

    it("rethrows a unique violation of any other constraint unchanged", async () => {
      const otherViolation = uniqueViolation("UQ_some_other_constraint");
      txManager.save.mockRejectedValue(otherViolation);

      await expect(
        service.create({ name: "Widget" } as CreateProductDto, mockUser),
      ).rejects.toBe(otherViolation);
    });
  });

  describe("services", () => {
    const input: CreateProductDto = {
      name: "Consulting",
      kind: "service",
      currency: Currency.UAH,
      sale_price_cents: 500,
    };

    it("stores zero stock and purchase price even when supplied", async () => {
      const result = await service.create(
        { ...input, quantity: 42, purchase_price_cents: 999 },
        mockUser,
      );
      expect(result).toMatchObject({
        ...input,
        quantity: 0,
        purchase_price_cents: 0,
      });
    });

    it("rejects a supplier before plan or ownership checks", async () => {
      await expect(
        service.create({ ...input, supplier_id: "supplier" }, mockUser),
      ).rejects.toMatchObject({ statusCode: 400 });
      expect(txManager.exists).not.toHaveBeenCalled();
      expect(txManager.save).not.toHaveBeenCalled();
    });

    it.each([
      { quantity: 1, expectedQuantity: 0 },
      { purchase_price_cents: 0 },
      { purchasePrice: 0 },
      { supplierId: null },
      { supplier_id: "supplier" },
      { supplier_id: null },
      { kind: "goods" },
    ])("refuses forbidden PATCH fields %p before writing", async (patch) => {
      productsRepo.findOne.mockResolvedValue(input);
      await expect(
        service.update("prod-1", patch as any, mockUser),
      ).rejects.toMatchObject({ statusCode: 400 });
      expect(queryBuilder.execute).not.toHaveBeenCalled();
    });

    it("drops camel-case extras before writing a goods rename", async () => {
      productsRepo.findOne.mockResolvedValue({ ...mockProduct, kind: "goods" });
      await service.update(
        "prod-1",
        { name: "New", purchasePrice: 99, supplierId: null },
        mockUser,
      );
      expect(queryBuilder.set).toHaveBeenCalledWith({ name: "New" });
    });

    it("keeps list filtering independent of the two goods-only insights", async () => {
      await service.findAll({ kind: "service" }, mockUser);
      await service.getLowStockProducts(mockUser);
      await service.getInventoryValue(mockUser);
      expect(queryBuilder.andWhere.mock.calls).toEqual([
        ["product.kind = :kind", { kind: "service" }],
        ["product.kind = :kind", { kind: "goods" }],
        ["product.quantity < :threshold", { threshold: 10 }],
        ["product.kind = :kind", { kind: "goods" }],
      ]);
    });
  });

  describe("supplier ownership", () => {
    const supplierId = "11111111-1111-4111-8111-111111111111";

    beforeEach(() => {
      productsRepo.findOne.mockResolvedValue(mockProduct);
    });

    it("creates a product linked to the user's own supplier", async () => {
      await service.create(
        { name: "Widget", supplier_id: supplierId } as any,
        mockUser,
      );

      expect(txManager.exists).toHaveBeenCalledWith(Supplier, {
        where: { id: supplierId, user_id: "user-1" },
      });
      expect(txManager.save).toHaveBeenCalled();
    });

    it("rejects another tenant's or an unknown supplier on create with 404", async () => {
      txManager.exists.mockResolvedValue(false);

      await expect(
        service.create(
          { name: "Widget", supplier_id: supplierId } as any,
          mockUser,
        ),
      ).rejects.toMatchObject({
        statusCode: 404,
        errorCode: "SUPPLIER_NOT_FOUND",
      });
      expect(txManager.save).not.toHaveBeenCalled();
    });

    it("rejects another tenant's supplier on update before writing", async () => {
      productsRepo.manager.exists.mockResolvedValue(false);

      await expect(
        service.update("prod-1", { supplier_id: supplierId }, mockUser),
      ).rejects.toMatchObject({
        statusCode: 404,
        errorCode: "SUPPLIER_NOT_FOUND",
      });
      expect(queryBuilder.execute).not.toHaveBeenCalled();
    });

    it("maps a supplier deleted after the ownership check to 404 on create and update", async () => {
      const vanished = new QueryFailedError(
        'INSERT INTO "products"',
        [],
        Object.assign(new Error("violates foreign key constraint"), {
          code: "23503",
          constraint: "FK_products_supplier",
        }),
      );
      txManager.save.mockRejectedValue(vanished);
      queryBuilder.execute.mockRejectedValue(vanished);

      await expect(
        service.create(
          { name: "Widget", supplier_id: supplierId } as any,
          mockUser,
        ),
      ).rejects.toMatchObject({
        statusCode: 404,
        errorCode: "SUPPLIER_NOT_FOUND",
      });
      await expect(
        service.update("prod-1", { supplier_id: supplierId }, mockUser),
      ).rejects.toMatchObject({
        statusCode: 404,
        errorCode: "SUPPLIER_NOT_FOUND",
      });
    });

    it("unlinks with supplier_id null without a supplier lookup", async () => {
      productsRepo.findOne.mockResolvedValue(mockProduct);

      await service.update("prod-1", { supplier_id: null }, mockUser);

      expect(productsRepo.manager.exists).not.toHaveBeenCalled();
      expect(queryBuilder.set).toHaveBeenCalledWith({ supplier_id: null });
    });

    it("does not look up a supplier when the body has none", async () => {
      await service.create({ name: "Widget" } as any, mockUser);

      expect(txManager.exists).not.toHaveBeenCalled();
    });
  });

  describe("supplier link on a plan without suppliers", () => {
    const supplierId = "11111111-1111-4111-8111-111111111111";
    const otherSupplierId = "22222222-2222-4222-8222-222222222222";
    const restricted = {
      statusCode: 402,
      errorCode: "PLAN_FEATURE_RESTRICTED",
      details: { feature: "suppliers" },
    };

    it.each([
      ["the free plan", { plan: "free" }],
      ["an account without a subscription row", null],
    ])("refuses a supplier on create on %s", async (_name, row) => {
      subscription = row;

      await expect(
        service.create(
          { name: "Widget", supplier_id: supplierId } as any,
          mockUser,
        ),
      ).rejects.toMatchObject(restricted);
      expect(txManager.save).not.toHaveBeenCalled();
    });

    it("creates a product without a supplier", async () => {
      subscription = { plan: "free" };

      await service.create(
        { name: "Widget", quantity: 3, purchase_price_cents: 100 } as any,
        mockUser,
      );

      expect(txManager.save).toHaveBeenCalled();
    });

    it("refuses changing to another supplier on update", async () => {
      subscription = { plan: "free" };
      productsRepo.findOne.mockResolvedValue({
        ...mockProduct,
        supplier_id: supplierId,
      });

      await expect(
        service.update("prod-1", { supplier_id: otherSupplierId }, mockUser),
      ).rejects.toMatchObject(restricted);
      expect(queryBuilder.execute).not.toHaveBeenCalled();
    });

    it("refuses linking a product that had no supplier", async () => {
      subscription = { plan: "free" };
      productsRepo.findOne.mockResolvedValue({
        ...mockProduct,
        supplier_id: null,
      });

      await expect(
        service.update("prod-1", { supplier_id: supplierId }, mockUser),
      ).rejects.toMatchObject(restricted);
    });

    it("accepts a PATCH that resends the unchanged supplier", async () => {
      subscription = { plan: "free" };
      productsRepo.findOne.mockResolvedValue({
        ...mockProduct,
        supplier_id: supplierId,
      });

      await service.update(
        "prod-1",
        { name: "Renamed", supplier_id: supplierId },
        mockUser,
      );

      expect(queryBuilder.execute).toHaveBeenCalled();
    });

    it("accepts unlinking and stock or cost changes", async () => {
      subscription = { plan: "free" };
      productsRepo.findOne.mockResolvedValue(mockProduct);

      await service.update(
        "prod-1",
        {
          supplier_id: null,
          quantity: 5,
          expectedQuantity: 50,
          purchase_price_cents: 700,
        },
        mockUser,
      );

      expect(queryBuilder.execute).toHaveBeenCalled();
    });

    it("lets a paid plan change the supplier", async () => {
      productsRepo.findOne.mockResolvedValue({
        ...mockProduct,
        supplier_id: supplierId,
      });

      await service.update(
        "prod-1",
        { supplier_id: otherSupplierId },
        mockUser,
      );

      expect(queryBuilder.set).toHaveBeenCalledWith({
        supplier_id: otherSupplierId,
      });
    });
  });

  describe("stock insights", () => {
    it("refuses low stock and stock value without the plan feature", async () => {
      subscriptionService.assertFeature.mockRejectedValue(
        ApiErrors.PLAN_FEATURE_RESTRICTED("stockInsights"),
      );

      await expect(service.getLowStockProducts(mockUser)).rejects.toMatchObject(
        { statusCode: 402 },
      );
      await expect(service.getInventoryValue(mockUser)).rejects.toMatchObject({
        errorCode: "PLAN_FEATURE_RESTRICTED",
      });
      expect(subscriptionService.assertFeature).toHaveBeenCalledWith(
        "user-1",
        "stockInsights",
      );
      expect(productsRepo.createQueryBuilder).not.toHaveBeenCalled();
    });
  });

  describe("createWithIdempotencyKey", () => {
    const useTransaction = (stored: unknown) => {
      const calls: string[] = [];
      Object.assign(txManager, {
        queryRunner: { isTransactionActive: true },
        query: jest.fn(async (sql: string) => {
          calls.push(sql.includes("hashtext($1))") ? "key-lock" : sql);
          return [];
        }),
        findOne: jest.fn().mockResolvedValue(stored),
        delete: jest.fn(),
        insert: jest.fn().mockResolvedValue({}),
      });
      subscriptionService.assertCanCreateProductInTx.mockImplementation(
        async () => {
          calls.push("quota");
        },
      );
      return calls;
    };

    it("takes the key lock before the quota lock and stores the response", async () => {
      const calls = useTransaction(null);

      const result = await service.createWithIdempotencyKey(
        { name: "Widget" } as any,
        mockUser,
        "key-1",
      );

      expect(calls).toEqual(["key-lock", "quota"]);
      expect(txManager.query.mock.calls[0][1][0]).toMatch(/^product:/);
      expect(result).toEqual({
        replayed: false,
        data: {
          id: "prod-1",
          name: "Widget",
          kind: "goods",
          user_id: "user-1",
        },
      });
      expect(txManager.insert).toHaveBeenCalledTimes(1);
    });

    it("replays without checking the quota or inserting", async () => {
      const calls = useTransaction({
        id: "row-1",
        response: { id: "prod-1", name: "Widget" },
        expires_at: new Date(Date.now() + 60_000),
      });

      const result = await service.createWithIdempotencyKey(
        { name: "Widget" } as any,
        mockUser,
        "key-1",
      );

      expect(result).toEqual({
        replayed: true,
        data: { id: "prod-1", name: "Widget", kind: "goods" },
      });
      expect(calls).toEqual(["key-lock"]);
      expect(txManager.save).not.toHaveBeenCalled();
    });

    it("maps a duplicate name to 409 and stores no replayable response", async () => {
      useTransaction(null);
      txManager.save.mockRejectedValue(
        uniqueViolation("IDX_products_user_name"),
      );

      await expect(
        service.createWithIdempotencyKey(
          { name: "Widget" } as CreateProductDto,
          mockUser,
          "key-1",
        ),
      ).rejects.toMatchObject({
        statusCode: 409,
        errorCode: "PRODUCT_ALREADY_EXISTS",
      });
      expect(txManager.insert).not.toHaveBeenCalled();
    });
  });

  describe("findAll", () => {
    it("should return paginated products", async () => {
      const result = await service.findAll({ limit: 10, offset: 0 }, mockUser);

      expect(result.data).toHaveLength(1);
      expect(result.total).toBe(1);
      expect(result.offset).toBe(0);
      expect(result.limit).toBe(10);
    });

    it("should apply search filter", async () => {
      const qb = productsRepo.createQueryBuilder();

      await service.findAll(
        { limit: 10, offset: 0, search: "Widget" },
        mockUser,
      );

      expect(qb.andWhere).toHaveBeenCalled();
    });

    it("should apply custom sort", async () => {
      const qb = productsRepo.createQueryBuilder();

      await service.findAll(
        { limit: 10, offset: 0, sortBy: "name", sortOrder: SortOrder.ASC },
        mockUser,
      );

      expect(qb.orderBy).toHaveBeenCalledWith("product.name", "ASC");
    });

    it.each(["__proto__", "constructor", "toString", "hasOwnProperty"])(
      "ignores the inherited sort key %s and sorts by the default",
      async (sortBy) => {
        const qb = productsRepo.createQueryBuilder();
        const before = Object.getOwnPropertyNames(Object.prototype).sort();

        await service.findAll({ limit: 10, offset: 0, sortBy }, mockUser);

        expect(qb.orderBy).toHaveBeenCalledWith(
          "product.created_at",
          expect.any(String),
        );
        expect(Object.getOwnPropertyNames(Object.prototype).sort()).toEqual(
          before,
        );
      },
    );
  });

  describe("findOne", () => {
    it("should return a product", async () => {
      productsRepo.findOne.mockResolvedValue(mockProduct);

      const result = await service.findOne("prod-1", mockUser);

      expect(result).toEqual(mockProduct);
    });

    it("should throw if product not found", async () => {
      productsRepo.findOne.mockResolvedValue(null);

      await expect(service.findOne("unknown", mockUser)).rejects.toThrow(
        ApiErrorResponse,
      );
    });
  });

  describe("update", () => {
    const updateQuery = () => queryBuilder;

    it("writes only the fields present in the body", async () => {
      productsRepo.findOne.mockResolvedValue({ ...mockProduct, name: "New" });

      const result = await service.update(
        "prod-1",
        { name: "New", supplier_id: null, sale_price_cents: undefined },
        mockUser,
      );

      expect(updateQuery().set).toHaveBeenCalledWith({
        name: "New",
        supplier_id: null,
      });
      expect(updateQuery().andWhere).toHaveBeenCalledWith("user_id = :userId", {
        userId: "user-1",
      });
      expect(updateQuery().andWhere).toHaveBeenCalledWith("deleted_at IS NULL");
      expect(updateQuery().andWhere).not.toHaveBeenCalledWith(
        "quantity = :expectedQuantity",
        expect.anything(),
      );
      expect(result.name).toBe("New");
    });

    it("conditions a quantity write on expectedQuantity", async () => {
      productsRepo.findOne.mockResolvedValue({ ...mockProduct, quantity: 15 });

      await service.update(
        "prod-1",
        { quantity: 15, expectedQuantity: 8 },
        mockUser,
      );

      expect(updateQuery().set).toHaveBeenCalledWith({ quantity: 15 });
      expect(updateQuery().andWhere).toHaveBeenCalledWith(
        "quantity = :expectedQuantity",
        { expectedQuantity: 8 },
      );
    });

    it.each([
      [{ quantity: 15 }],
      [{ expectedQuantity: 8 }],
      [{ quantity: null, expectedQuantity: 8 }],
    ])("rejects %p with VALIDATION_ERROR before querying", async (body) => {
      await expect(
        service.update("prod-1", body as any, mockUser),
      ).rejects.toMatchObject({
        statusCode: 400,
        errorCode: "VALIDATION_ERROR",
      });
      expect(productsRepo.createQueryBuilder).not.toHaveBeenCalled();
    });

    it.each([
      ["name"],
      ["purchase_price_cents"],
      ["sale_price_cents"],
      ["currency"],
    ])(
      "rejects null %s with VALIDATION_ERROR instead of a NOT NULL failure",
      async (field) => {
        await expect(
          service.update("prod-1", { [field]: null } as any, mockUser),
        ).rejects.toMatchObject({
          statusCode: 400,
          errorCode: "VALIDATION_ERROR",
        });
        expect(productsRepo.createQueryBuilder).not.toHaveBeenCalled();
      },
    );

    it("rejects a null quantity even with expectedQuantity", async () => {
      await expect(
        service.update(
          "prod-1",
          { quantity: null, expectedQuantity: 8 } as any,
          mockUser,
        ),
      ).rejects.toMatchObject({ errorCode: "VALIDATION_ERROR" });
      expect(productsRepo.createQueryBuilder).not.toHaveBeenCalled();
    });

    it("returns 409 when the row exists but the stock moved", async () => {
      updateQuery().execute.mockResolvedValue({ affected: 0 });
      productsRepo.findOne.mockResolvedValue({ ...mockProduct, quantity: 8 });

      await expect(
        service.update(
          "prod-1",
          { quantity: 15, expectedQuantity: 10 },
          mockUser,
        ),
      ).rejects.toMatchObject({
        statusCode: 409,
        errorCode: "PRODUCT_QUANTITY_CONFLICT",
      });
    });

    it("maps a rename onto another live product's name to 409", async () => {
      updateQuery().execute.mockRejectedValue(
        uniqueViolation("IDX_products_user_name"),
      );

      await expect(
        service.update("prod-1", { name: "Gadget" }, mockUser),
      ).rejects.toMatchObject({
        statusCode: 409,
        errorCode: "PRODUCT_ALREADY_EXISTS",
        error: "Product with name Gadget already exists",
      });
    });

    it("returns 404 when no row matched and the product is gone", async () => {
      updateQuery().execute.mockResolvedValue({ affected: 0 });
      productsRepo.findOne.mockResolvedValue(null);

      await expect(
        service.update("unknown", { name: "New" }, mockUser),
      ).rejects.toMatchObject({
        statusCode: 404,
        errorCode: "PRODUCT_NOT_FOUND",
      });
    });

    it("an empty body changes nothing and returns the product", async () => {
      productsRepo.findOne.mockResolvedValue(mockProduct);

      await expect(service.update("prod-1", {}, mockUser)).resolves.toEqual(
        mockProduct,
      );
      expect(productsRepo.createQueryBuilder).not.toHaveBeenCalled();
    });
  });

  describe("remove", () => {
    it("should soft delete product", async () => {
      productsRepo.findOne.mockResolvedValue(mockProduct);

      await service.remove("prod-1", mockUser);

      expect(productsRepo.softDelete).toHaveBeenCalledWith({
        id: "prod-1",
        user_id: "user-1",
      });
    });

    it("should throw if product not found", async () => {
      productsRepo.findOne.mockResolvedValue(null);

      await expect(service.remove("prod-1", mockUser)).rejects.toThrow(
        ApiErrorResponse,
      );
    });
  });

  describe("removeBulk", () => {
    it("should delete multiple products and track skipped", async () => {
      productsRepo.findOne
        .mockResolvedValueOnce(mockProduct) // prod-1 found
        .mockResolvedValueOnce(null); // prod-2 not found → skipped

      const result = await service.removeBulk(["prod-1", "prod-2"], mockUser);

      expect(result.deleted).toBe(1);
      expect(result.skipped).toContain("prod-2");
      expect(productsRepo.softDelete).toHaveBeenCalledTimes(1);
    });
  });

  describe("getLowStockProducts", () => {
    it("should return products below threshold", async () => {
      const result = await service.getLowStockProducts(mockUser, 10);

      expect(result).toBeDefined();
      expect(productsRepo.createQueryBuilder).toHaveBeenCalled();
    });

    it("should default to threshold of 10", async () => {
      const qb = productsRepo.createQueryBuilder();

      await service.getLowStockProducts(mockUser);

      expect(qb.andWhere).toHaveBeenCalledWith(
        "product.quantity < :threshold",
        { threshold: 10 },
      );
    });
  });

  describe("getInventoryValue", () => {
    it("maps the aggregate to numbers and scopes to the user", async () => {
      const qb = productsRepo.createQueryBuilder();
      qb.getRawOne.mockResolvedValue({
        purchaseValueCents: "150000",
        saleValueCents: "250000",
        totalUnits: "80",
        productCount: "3",
      });

      const result = await service.getInventoryValue(mockUser);

      expect(result).toEqual({
        currency: "UAH",
        purchaseValueCents: 150000,
        saleValueCents: 250000,
        totalUnits: 80,
        productCount: 3,
      });
      expect(qb.where).toHaveBeenCalledWith("product.user_id = :userId", {
        userId: mockUser.id,
      });
    });

    it("widens to bigint before multiplying int4 quantity by int4 price", async () => {
      const qb = productsRepo.createQueryBuilder();
      qb.getRawOne.mockResolvedValue({
        purchaseValueCents: "4611686014132420609",
        saleValueCents: "0",
        totalUnits: "2147483647",
        productCount: "1",
      });

      const result = await service.getInventoryValue(mockUser);

      expect(qb.select.mock.calls[0][0]).toContain(
        "product.quantity::bigint * product.purchase_price_cents",
      );
      expect(qb.addSelect.mock.calls[0][0]).toContain(
        "product.quantity::bigint * product.sale_price_cents",
      );
      expect(typeof result.purchaseValueCents).toBe("number");
      expect(JSON.parse(JSON.stringify(result)).purchaseValueCents).toBe(
        result.purchaseValueCents,
      );
    });

    it("returns zeros when the user has no products", async () => {
      const qb = productsRepo.createQueryBuilder();
      qb.getRawOne.mockResolvedValue(undefined);

      const result = await service.getInventoryValue(mockUser);

      expect(result).toEqual({
        currency: "UAH",
        purchaseValueCents: 0,
        saleValueCents: 0,
        totalUnits: 0,
        productCount: 0,
      });
    });
  });
});
