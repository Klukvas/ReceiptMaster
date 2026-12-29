import "reflect-metadata";
import { randomBytes, randomUUID } from "crypto";
import { INestApplication, ValidationPipe } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { JwtService } from "@nestjs/jwt";
import { Test } from "@nestjs/testing";
import { ThrottlerModule } from "@nestjs/throttler";
import { getRepositoryToken } from "@nestjs/typeorm";
import request = require("supertest");
import { GlobalExceptionFilter } from "../src/common/filters/GlobalExceptionFilter";
import { CacheService } from "../src/common/services/cache.service";
import { LogoStorageService } from "../src/common/services/logo-storage.service";
import { TenantInterceptor } from "../src/common/tenancy/tenant.interceptor";
import { IdempotencyKey } from "../src/modules/orders/entities/idempotency-key.entity";
import { OrderItem } from "../src/modules/orders/entities/order-item.entity";
import { Order } from "../src/modules/orders/entities/order.entity";
import { OrderRepeatService } from "../src/modules/orders/order-repeat.service";
import { OrdersDashboardService } from "../src/modules/orders/orders-dashboard.service";
import { OrdersController } from "../src/modules/orders/orders.controller";
import { OrdersService } from "../src/modules/orders/orders.service";
import { Product } from "../src/modules/products/entities/product.entity";
import { ProductsController } from "../src/modules/products/products.controller";
import { ProductsService } from "../src/modules/products/products.service";
import { ReceiptsService } from "../src/modules/receipts/receipts.service";
import { Recipient } from "../src/modules/recipients/entities/recipient.entity";
import { UserSettings } from "../src/modules/settings/entities/user-settings.entity";
import { SettingsService } from "../src/modules/settings/services/settings.service";
import { SettingsController } from "../src/modules/settings/settings.controller";
import { UserSubscription } from "../src/modules/subscription/entities/user-subscription.entity";
import { SubscriptionService } from "../src/modules/subscription/subscription.service";
import { User } from "../src/modules/users/entities/user.entity";
import { JwtStrategy } from "../src/modules/users/strategies/jwt.strategy";
import {
  AUDIT_CLUSTER,
  describeIsolatedPostgres,
} from "./helpers/isolated-postgres";
import {
  RestrictedAppDatabase,
  openRestrictedAppDatabase,
} from "./helpers/restricted-app-database";

describeIsolatedPostgres(
  "service catalog and orders through authenticated HTTP under the restricted role",
  AUDIT_CLUSTER,
  (connection) => {
    let db: RestrictedAppDatabase;
    let api: INestApplication;
    let owner: User;
    let other: User;
    let recipientId: string;
    const secret = randomBytes(32).toString("hex");
    const jwt = new JwtService({ secret });
    const auth = (user = owner) => ({
      Authorization: `Bearer ${jwt.sign({ sub: user.id, tv: 0 })}`,
    });
    const http = () => request(api.getHttpServer());
    const generateReceipt = jest.fn();
    const service = {
      name: "Consulting",
      kind: "service",
      sale_price_cents: 500,
      currency: "UAH",
    };

    beforeAll(async () => {
      db = await openRestrictedAppDatabase(connection, "audit_services");
      const { app } = db;
      const cache = {
        get: async () => null,
        set: async () => undefined,
        del: async () => undefined,
        delByPattern: async () => undefined,
      } as unknown as CacheService;
      const subscription = new SubscriptionService(
        app.getRepository(UserSubscription),
        app.getRepository(Product),
        app.getRepository(Order),
        app,
      );
      const settings = new SettingsService(
        app.getRepository(UserSettings),
        cache,
      );
      const products = new ProductsService(
        app.getRepository(Product),
        subscription,
      );
      const orders = new OrdersService(
        app.getRepository(Order),
        app.getRepository(OrderItem),
        app.getRepository(IdempotencyKey),
        app.getRepository(Product),
        app.getRepository(Recipient),
        app,
        {
          generateReceipt,
          revokePublicLinksForOrders: async () => 0,
          voidForCancellation: async () => 0,
        } as unknown as ReceiptsService,
        cache,
        subscription,
        settings,
      );
      const module = await Test.createTestingModule({
        imports: [ThrottlerModule.forRoot([{ ttl: 60_000, limit: 100 }])],
        controllers: [ProductsController, OrdersController, SettingsController],
        providers: [
          JwtStrategy,
          {
            // ConfigService.get reads process.env before its internal config, so a
            // JWT_SECRET in the environment (CI sets one) would win over `secret` and
            // reject every token this suite signs.
            provide: ConfigService,
            useValue: {
              get: (key: string) => (key === "JWT_SECRET" ? secret : undefined),
            },
          },
          {
            provide: getRepositoryToken(User),
            useValue: app.getRepository(User),
          },
          { provide: LogoStorageService, useValue: {} },
          { provide: SubscriptionService, useValue: subscription },
          { provide: SettingsService, useValue: settings },
          { provide: ProductsService, useValue: products },
          { provide: OrdersService, useValue: orders },
          { provide: OrdersDashboardService, useValue: {} },
          {
            provide: OrderRepeatService,
            useValue: new OrderRepeatService(app, orders, subscription, cache),
          },
        ],
      }).compile();
      api = module.createNestApplication();
      api.useGlobalPipes(
        new ValidationPipe({ whitelist: true, transform: true }),
      );
      api.useGlobalInterceptors(new TenantInterceptor());
      api.useGlobalFilters(new GlobalExceptionFilter());
      await api.init();
    }, 30000);

    afterAll(async () => {
      await api?.close();
      await db?.close();
    });

    beforeEach(async () => {
      generateReceipt.mockClear();
      const user = () =>
        db.admin.getRepository(User).save({
          email: `${randomUUID()}@service.invalid`,
          password: "fixture",
        });
      owner = await user();
      other = await user();
      await db.admin.getRepository(UserSubscription).save({
        user_id: owner.id,
        plan: "business",
      });
      const buyer = await db.admin.getRepository(Recipient).save({
        name: "Client",
        user_id: owner.id,
      });
      recipientId = buyer.id;
    });

    const createProduct = async (input: object): Promise<Product> =>
      (await http().post("/products").set(auth()).send(input).expect(201)).body;
    const paper = {
      name: "Paper",
      currency: "UAH",
      sale_price_cents: 200,
      purchase_price_cents: 100,
      quantity: 5,
    };
    const createGoods = () => createProduct(paper);
    const read = (id: string) =>
      db.admin.getRepository(Product).findOneByOrFail({ id });
    const draft = async (
      items: { productId: string; qty: number }[],
    ): Promise<string> => {
      const result = await http()
        .post("/orders")
        .set(auth())
        .send({ recipientId, items })
        .expect(201);
      return result.body.id;
    };

    it("stores mode only for the signed-in user and never converts products", async () => {
      const mode = "/settings/business-mode";
      const status = "/settings/onboarding-status";
      await http().put(mode).send({ businessMode: "service" }).expect(401);
      const goods = await createGoods();
      await http()
        .get(status)
        .set(auth())
        .expect(200, {
          data: { completed: false, businessMode: "goods" },
        });
      await http()
        .post("/settings/onboarding-complete")
        .set(auth())
        .send({ businessMode: "service" })
        .expect(201);
      await http()
        .get(status)
        .set(auth())
        .expect(200, {
          data: { completed: true, businessMode: "service" },
        });
      await http()
        .get(status)
        .set(auth(other))
        .expect(200, {
          data: { completed: false, businessMode: "goods" },
        });
      await http()
        .put(mode)
        .set(auth(other))
        .send({ userId: owner.id, businessMode: "goods" })
        .expect(400);
      expect(await read(goods.id)).toMatchObject({
        kind: "goods",
        quantity: 5,
      });
      const item = await createProduct(service);
      await http()
        .put(mode)
        .set(auth())
        .send({ businessMode: "goods" })
        .expect(200, { businessMode: "goods" });
      await http()
        .get(status)
        .set(auth())
        .expect(200, {
          data: { completed: true, businessMode: "goods" },
        });
      expect(await read(item.id)).toMatchObject({
        kind: "service",
        quantity: 0,
      });
      await http()
        .put(mode)
        .set(auth(other))
        .send({ businessMode: "service" })
        .expect(200, { businessMode: "service" });
      await http()
        .get(status)
        .set(auth(other))
        .expect(200, {
          data: { completed: false, businessMode: "service" },
        });
      await http()
        .get(status)
        .set(auth())
        .expect(200, {
          data: { completed: true, businessMode: "goods" },
        });
    });

    it("queues both mode writes behind the first company settings insert", async () => {
      let writes: Promise<unknown>;
      await db.admin.transaction(async (manager) => {
        // Model DocumentConfigService.lock between its lookup and first insert.
        await manager.query(
          "SELECT pg_advisory_xact_lock(hashtextextended($1, 1))",
          [owner.id],
        );
        const where = { userId: owner.id };
        expect(await manager.findOneBy(UserSettings, where)).toBeNull();
        const mode = { businessMode: "service" };
        writes = Promise.all([
          http()
            .put("/settings/business-mode")
            .set(auth())
            .send(mode)
            .expect(200),
          http()
            .post("/settings/onboarding-complete")
            .set(auth())
            .send(mode)
            .expect(201),
        ]);
        writes.catch(() => undefined);
        expect(await db.waitForLockWaiters(2)).toBeGreaterThanOrEqual(2);
        await manager.insert(UserSettings, { ...where, companyName: "Studio" });
      });
      await writes;
      const saved = await db.admin.getRepository(UserSettings).findOneByOrFail({
        userId: owner.id,
      });
      expect(saved).toMatchObject({
        companyName: "Studio",
        businessMode: "service",
        onboardingCompleted: true,
      });
    }, 15000);

    it("ignores camel-case extras on goods create, replay and rename", async () => {
      const key = randomUUID();
      const create = (body: object) =>
        http()
          .post("/products")
          .set(auth())
          .set("Idempotency-Key", key)
          .send(body)
          .expect(201);
      const { body } = await create({ ...paper, supplierId: null });
      expect((await create(paper)).body.id).toBe(body.id);
      await http()
        .patch(`/products/${body.id}`)
        .set(auth())
        .send({ name: "Card", purchasePrice: 999, supplierId: randomUUID() })
        .expect(200);
      expect(await read(body.id)).toMatchObject({
        ...paper,
        name: "Card",
        kind: "goods",
        supplier_id: null,
      });
    });

    it("validates create and PATCH, filters the catalog and scopes stock insights", async () => {
      for (const fields of [
        { currency: "EUR" },
        { kind: "goods" },
        { supplier_id: randomUUID() },
        { supplierId: randomUUID() },
        { supplierId: null },
      ]) {
        await http()
          .post("/products")
          .set(auth())
          .send({ ...service, ...fields })
          .expect(400);
      }
      const item = await createProduct({
        ...service,
        quantity: 7,
        purchase_price_cents: 9,
      });
      expect(item).toMatchObject({
        ...service,
        quantity: 0,
        purchase_price_cents: 0,
      });
      const goods = await createGoods();
      expect(goods.kind).toBe("goods");
      for (const patch of [
        { kind: "goods" },
        { kind: null },
        { quantity: 1, expectedQuantity: 0 },
        { purchase_price_cents: 50 },
        { supplier_id: randomUUID() },
        { purchasePrice: 50 },
        { supplierId: null },
        { supplierId: randomUUID() },
      ]) {
        await http()
          .patch(`/products/${item.id}`)
          .set(auth())
          .send(patch)
          .expect(400);
      }
      await http()
        .patch(`/products/${goods.id}`)
        .set(auth())
        .send({ kind: "service" })
        .expect(400);
      await http()
        .patch(`/products/${item.id}`)
        .set(auth())
        .send({ name: "New service", sale_price_cents: 600 })
        .expect(200);
      await http().get(`/products/${item.id}`).set(auth(other)).expect(404);
      await http().get("/products?kind=other").set(auth()).expect(400);
      for (const { id, kind } of [goods, item]) {
        const { body } = await http()
          .get(`/products?kind=${kind}`)
          .set(auth())
          .expect(200);
        expect(body.total).toBe(1);
        expect(body.data).toMatchObject([{ id, kind }]);
      }
      const low = await http()
        .get("/products/low-stock")
        .set(auth())
        .expect(200);
      expect(low.body).toMatchObject([{ id: goods.id, kind: "goods" }]);
      const value = await http()
        .get("/products/stock-value")
        .set(auth())
        .expect(200);
      expect(value.body).toMatchObject({
        productCount: 1,
        totalUnits: 5,
        purchaseValueCents: 500,
      });
    });

    it("edits, confirms, repeats and deletes zero-stock services without a product write or waybill", async () => {
      await http()
        .post("/settings/auto-receipt")
        .set(auth())
        .send({ enabled: true })
        .expect(201);
      const item = await createProduct(service);
      const version = () =>
        db.admin.query("SELECT xmin::text FROM products WHERE id = $1", [
          item.id,
        ]);
      const before = await version();
      const id = await draft([{ productId: item.id, qty: 2 }]);
      await http().get(`/orders/${id}`).set(auth(other)).expect(404);
      const edited = await http()
        .patch(`/orders/${id}`)
        .set(auth())
        .send({ items: [{ productId: item.id, qty: 4 }] })
        .expect(200);
      expect(edited.body).toMatchObject({
        total_cents: 2000,
        items: [{ kind: "service", qty: 4, unit_cost_cents: null }],
      });
      await http().patch(`/orders/${id}/confirm`).set(auth()).expect(200);
      const copy = await http()
        .post(`/orders/${id}/repeat`)
        .set(auth())
        .set("Idempotency-Key", randomUUID())
        .send({ confirm: true, topUpShortfall: true })
        .expect(201);
      expect(copy.body.order.items).toMatchObject([
        { kind: "service", unit_cost_cents: null },
      ]);
      expect(generateReceipt).not.toHaveBeenCalled();
      await http().patch(`/orders/${id}/cancel`).set(auth()).expect(200);
      await http().delete(`/orders/${id}`).set(auth()).expect(200);
      await http()
        .post("/orders/batch-delete")
        .set(auth())
        .send({ orderIds: [copy.body.order.id] })
        .expect(201);
      expect(await version()).toEqual(before);
      expect((await read(item.id)).quantity).toBe(0);
    });

    it("restores only goods on draft edits and batch deletion and queues only mixed waybills", async () => {
      await http()
        .post("/settings/auto-receipt")
        .set(auth())
        .send({ enabled: true })
        .expect(201);
      const item = await createProduct(service);
      const goods = await createGoods();
      const line = { productId: item.id, qty: 3 };
      const stock = { productId: goods.id, qty: 2 };
      const mixed = await draft([line, stock]);
      const edited = await draft([line, stock]);
      expect((await read(goods.id)).quantity).toBe(1);
      await http()
        .patch(`/orders/${edited}`)
        .set(auth())
        .send({ items: [stock] })
        .expect(200);
      expect((await read(item.id)).quantity).toBe(0);
      await http()
        .patch(`/orders/${edited}`)
        .set(auth())
        .send({ items: [line] })
        .expect(200);
      expect((await read(goods.id)).quantity).toBe(3);
      const result = await http()
        .get(`/orders/${mixed}`)
        .set(auth())
        .expect(200);
      expect(result.body.total_cents).toBe(1900);
      expect(result.body.items).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ kind: "service", unit_cost_cents: null }),
          expect.objectContaining({ kind: "goods", unit_cost_cents: 100 }),
        ]),
      );
      // The repeat picker reads these snapshots from the ordinary order list.
      const list = await http().get("/orders").set(auth()).expect(200);
      const candidates = (list.body.data as Order[]).filter((order) =>
        order.items.every((item) => item.kind === "service"),
      );
      expect(candidates.map((order) => order.id)).toEqual([edited]);
      const orderIds = [mixed, edited];
      await http()
        .post("/orders/batch-approve")
        .set(auth())
        .send({ orderIds })
        .expect(201);
      expect(generateReceipt).toHaveBeenCalledTimes(1);
      expect(generateReceipt).toHaveBeenCalledWith(
        mixed,
        expect.objectContaining({ id: owner.id }),
      );
      await http()
        .post("/orders/batch-delete")
        .set(auth())
        .send({ orderIds })
        .expect(201);
      expect((await read(goods.id)).quantity).toBe(5);
      expect((await read(item.id)).quantity).toBe(0);
    });
  },
);
