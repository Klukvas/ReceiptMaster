import "reflect-metadata";
import { randomUUID } from "crypto";
import { CacheService } from "../src/common/services/cache.service";
import { runWithTenant } from "../src/common/tenancy/tenant-context";
import { AuditLog } from "../src/common/entities/audit-log.entity";
import {
  Product,
  Currency,
} from "../src/modules/products/entities/product.entity";
import { Recipient } from "../src/modules/recipients/entities/recipient.entity";
import { OrdersService } from "../src/modules/orders/orders.service";
import { OrderRepeatService } from "../src/modules/orders/order-repeat.service";
import { repeatIdempotencyKey } from "../src/modules/orders/order-repeat-idempotency";
import {
  Order,
  OrderStatus,
} from "../src/modules/orders/entities/order.entity";
import { OrderItem } from "../src/modules/orders/entities/order-item.entity";
import { IdempotencyKey } from "../src/modules/orders/entities/idempotency-key.entity";
import {
  DocumentType,
  Receipt,
  ReceiptStatus,
} from "../src/modules/receipts/entities/receipt.entity";
import { User } from "../src/modules/users/entities/user.entity";
import { SubscriptionService } from "../src/modules/subscription/subscription.service";
import { UserSubscription } from "../src/modules/subscription/entities/user-subscription.entity";
import { PLAN_LIMITS } from "../src/modules/subscription/config/plans.config";
import { ReceiptsService } from "../src/modules/receipts/receipts.service";
import { SettingsService } from "../src/modules/settings/services/settings.service";
import {
  AUDIT_CLUSTER,
  describeIsolatedPostgres,
} from "./helpers/isolated-postgres";
import {
  RestrictedAppDatabase,
  openRestrictedAppDatabase,
} from "./helpers/restricted-app-database";
import { useFreePlanWithoutSubscription } from "./helpers/plan-overrides";

// The quota test is about an account without a subscription row on the free plan.
useFreePlanWithoutSubscription();

// Services run as a restricted role inside the production tenant query context, so the
// tenant boundary under test is the same RLS + user_id scoping request handlers get.
describeIsolatedPostgres(
  "order repeat on PostgreSQL",
  AUDIT_CLUSTER,
  (connection) => {
    const FREE_ORDER_LIMIT = PLAN_LIMITS.free.maxOrdersPerMonth ?? 0;
    // Seeded rows carry their own number, well clear of the ones the service hands out.
    const SEEDED_ORDER_NUMBER_BASE = 1000;
    let db: RestrictedAppDatabase;
    let orders: OrdersService;
    let repeats: OrderRepeatService;
    let user: User;
    let buyer: Recipient;

    beforeAll(async () => {
      db = await openRestrictedAppDatabase(connection, "audit_order_repeat");
      const { app } = db;
      const subscription = new SubscriptionService(
        app.getRepository(UserSubscription),
        app.getRepository(Product),
        app.getRepository(Order),
        app,
      );
      const cache = {
        delByPattern: async () => undefined,
      } as unknown as CacheService;
      orders = new OrdersService(
        app.getRepository(Order),
        app.getRepository(OrderItem),
        app.getRepository(IdempotencyKey),
        app.getRepository(Product),
        app.getRepository(Recipient),
        app,
        {} as ReceiptsService,
        cache,
        subscription,
        {
          getAutoGenerateReceipt: async () => false,
        } as unknown as SettingsService,
      );
      repeats = new OrderRepeatService(app, orders, subscription, cache);
    }, 30000);

    afterAll(async () => {
      await db?.close();
    });

    const newUser = () =>
      db.admin.getRepository(User).save({
        email: `${randomUUID()}@order-repeat.invalid`,
        password: "fixture",
      });

    beforeEach(async () => {
      user = await newUser();
      buyer = await db.admin
        .getRepository(Recipient)
        .save({ name: "Monthly client", user_id: user.id });
    });

    const seedProduct = (
      quantity: number,
      owner = user,
      kind: Product["kind"] = "goods",
    ) =>
      db.admin.getRepository(Product).save({
        kind,
        name: `${kind}-${randomUUID()}`,
        purchase_price_cents: 0,
        sale_price_cents: 900,
        quantity,
        currency: Currency.UAH,
        user_id: owner.id,
      });

    /** The source order: two lines, the first at a custom price; confirmed. */
    const createSource = async (consulting: Product, hosting: Product) => {
      const created = await runWithTenant(user.id, () =>
        orders.create(
          {
            recipientId: buyer.id,
            items: [
              { productId: consulting.id, qty: 2, unitPriceCents: 1500 },
              { productId: hosting.id, qty: 1 },
            ],
          },
          user,
        ),
      );
      const id = (created.data as Order).id;
      await runWithTenant(user.id, () => orders.confirm(id, user));
      return id;
    };

    const repeat = (
      sourceId: string,
      body = { confirm: true, topUpShortfall: false },
      key = randomUUID(),
      owner = user,
    ) =>
      runWithTenant(owner.id, () => repeats.repeat(sourceId, body, owner, key));

    const ordersOf = (owner = user) =>
      db.admin.getRepository(Order).find({
        where: { user_id: owner.id },
        relations: ["items"],
        order: { order_number: "ASC" },
      });
    const stockOf = async (product: Product) =>
      (
        await db.admin
          .getRepository(Product)
          .findOneByOrFail({ id: product.id })
      ).quantity;

    it("creates a fresh confirmed copy with a new number and the source line prices", async () => {
      const consulting = await seedProduct(10);
      const hosting = await seedProduct(10);
      const sourceId = await createSource(consulting, hosting);
      const sourceBefore = await db.admin
        .getRepository(Order)
        .findOneOrFail({ where: { id: sourceId }, relations: ["items"] });
      // The source is locked by its documents; the copy must not inherit that.
      await db.admin.getRepository(Order).update(sourceId, { is_locked: true });
      await db.admin
        .getRepository(Product)
        .update(consulting.id, { sale_price_cents: 99999 });

      const { response, replayed } = await repeat(sourceId);

      expect(replayed).toBe(false);
      const copy = response.order;
      expect(copy.id).not.toBe(sourceId);
      expect(copy.order_number).toBe(sourceBefore.order_number + 1);
      expect(copy.status).toBe(OrderStatus.CONFIRMED);
      expect(copy.is_locked).toBe(false);
      expect(copy.recipient_id).toBe(buyer.id);
      expect(copy.total_cents).toBe(2 * 1500 + 900);
      expect(copy.receipts).toEqual([]);
      expect(
        copy.items
          .map((item) => [
            item.product_id,
            item.qty,
            item.unit_price_cents,
            item.returned_qty,
          ])
          .sort(),
      ).toEqual(
        [
          [consulting.id, 2, 1500, 0],
          [hosting.id, 1, 900, 0],
        ].sort(),
      );
      expect(new Date(copy.created_at).getTime()).toBeGreaterThan(
        new Date(sourceBefore.created_at).getTime(),
      );
      const sourceAfter = await db.admin
        .getRepository(Order)
        .findOneOrFail({ where: { id: sourceId }, relations: ["items"] });
      const lines = (order: Order) =>
        order.items
          .map((item) => [item.id, item.qty, item.unit_price_cents])
          .sort();
      expect(sourceAfter).toMatchObject({
        order_number: sourceBefore.order_number,
        status: OrderStatus.CONFIRMED,
        total_cents: sourceBefore.total_cents,
        is_locked: true,
      });
      expect(lines(sourceAfter)).toEqual(lines(sourceBefore));
      expect(await stockOf(consulting)).toBe(10 - 2 - 2);
      expect(await stockOf(hosting)).toBe(10 - 1 - 1);
    });

    it("leaves the copy a draft when confirm is false", async () => {
      const sourceId = await createSource(
        await seedProduct(5),
        await seedProduct(5),
      );

      const { response } = await repeat(sourceId, {
        confirm: false,
        topUpShortfall: false,
      });

      expect(response.order.status).toBe(OrderStatus.DRAFT);
    });

    it("refuses a shortfall without topUpShortfall and creates nothing", async () => {
      const consulting = await seedProduct(2);
      const hosting = await seedProduct(5);
      const sourceId = await createSource(consulting, hosting);

      await expect(repeat(sourceId)).rejects.toMatchObject({
        statusCode: 400,
        errorCode: "VALIDATION_ERROR",
      });
      expect(await ordersOf()).toHaveLength(1);
      expect(await stockOf(consulting)).toBe(0);
    });

    it.each([false, true])(
      "repeats services with zero stock without top-ups or audit (topUpShortfall=%s)",
      async (topUpShortfall) => {
        const a = await seedProduct(0, user, "service");
        const b = await seedProduct(0, user, "service");
        const source = await createSource(a, b);
        const { response } = await repeat(source, {
          confirm: true,
          topUpShortfall,
        });
        expect(response.order.total_cents).toBe(3900);
        expect(response.order.items).toMatchObject([
          { kind: "service", unit_cost_cents: null },
          { kind: "service", unit_cost_cents: null },
        ]);
        expect(await stockOf(a)).toBe(0);
        expect(await stockOf(b)).toBe(0);
        expect(
          await db.admin.getRepository(AuditLog).countBy({
            user_id: user.id,
            action: "STOCK_TOP_UP",
          }),
        ).toBe(0);
      },
    );

    it("tops up and audits only the goods in a mixed order", async () => {
      const goods = await seedProduct(2);
      const service = await seedProduct(0, user, "service");
      const source = await createSource(goods, service);
      await repeat(source, { confirm: true, topUpShortfall: true });
      const audit = await db.admin.getRepository(AuditLog).findBy({
        user_id: user.id,
        action: "STOCK_TOP_UP",
      });
      expect(audit).toMatchObject([
        { entity_id: goods.id, new_values: { added: 2 } },
      ]);
      expect(await stockOf(service)).toBe(0);
      expect(await stockOf(goods)).toBe(0);
    });

    it("tops up exactly the shortfall in the same transaction and audits it", async () => {
      const consulting = await seedProduct(3);
      const hosting = await seedProduct(5);
      const sourceId = await createSource(consulting, hosting);
      // consulting: 1 left, 2 needed; hosting: 4 left, 1 needed.

      await repeat(sourceId, { confirm: true, topUpShortfall: true });

      expect(await stockOf(consulting)).toBe(0);
      expect(await stockOf(hosting)).toBe(3);
      const audit = await db.admin
        .getRepository(AuditLog)
        .find({ where: { user_id: user.id, action: "STOCK_TOP_UP" } });
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({
        entity_type: "products",
        entity_id: consulting.id,
        old_values: { quantity: 1 },
        new_values: {
          quantity: 2,
          added: 1,
          reason: "order_repeat",
          sourceOrderId: sourceId,
        },
      });
    });

    it("rolls the top-up back when the copy fails", async () => {
      const consulting = await seedProduct(2);
      const hosting = await seedProduct(5);
      const sourceId = await createSource(consulting, hosting);
      await db.admin.getRepository(Product).softDelete(hosting.id);

      await expect(
        repeat(sourceId, { confirm: true, topUpShortfall: true }),
      ).rejects.toMatchObject({
        statusCode: 404,
        errorCode: "PRODUCT_NOT_FOUND",
      });
      expect(await stockOf(consulting)).toBe(0);
      expect(
        await db.admin
          .getRepository(AuditLog)
          .count({ where: { user_id: user.id, action: "STOCK_TOP_UP" } }),
      ).toBe(0);
    });

    it("counts against the monthly order quota like any create", async () => {
      const consulting = await seedProduct(100);
      const hosting = await seedProduct(100);
      const sourceId = await createSource(consulting, hosting);
      await db.admin.getRepository(Order).save(
        Array.from({ length: FREE_ORDER_LIMIT - 1 }, (_, index) => ({
          order_number: SEEDED_ORDER_NUMBER_BASE + index,
          recipient_id: buyer.id,
          status: OrderStatus.CONFIRMED,
          currency: "UAH",
          subtotal_cents: 100,
          total_cents: 100,
          created_by: "manually",
          user_id: user.id,
        })),
      );

      await expect(
        repeat(sourceId, { confirm: true, topUpShortfall: true }),
      ).rejects.toMatchObject({ errorCode: "ORDER_MONTHLY_LIMIT_EXCEEDED" });
      expect(await ordersOf()).toHaveLength(FREE_ORDER_LIMIT);
      expect(await stockOf(consulting)).toBe(98);
    });

    it("answers 404 for another tenant's order and leaves both tenants as they were", async () => {
      const sourceId = await createSource(
        await seedProduct(5),
        await seedProduct(5),
      );
      const stranger = await newUser();

      await expect(
        repeat(
          sourceId,
          { confirm: true, topUpShortfall: true },
          randomUUID(),
          stranger,
        ),
      ).rejects.toMatchObject({
        statusCode: 404,
        errorCode: "ORDER_NOT_FOUND",
      });
      expect(await ordersOf(stranger)).toHaveLength(0);
      expect(await ordersOf()).toHaveLength(1);
    });

    it("replays one key without a second order, and refuses it for another source", async () => {
      const consulting = await seedProduct(10);
      const hosting = await seedProduct(10);
      const sourceId = await createSource(consulting, hosting);
      const otherSourceId = await createSource(consulting, hosting);
      const key = randomUUID();
      const body = { confirm: true, topUpShortfall: true };

      const [first, second] = await Promise.all([
        repeat(sourceId, body, key),
        repeat(sourceId, body, key),
      ]);

      expect([first.replayed, second.replayed].sort()).toEqual([false, true]);
      expect(second.response.order.id).toBe(first.response.order.id);
      expect(await ordersOf()).toHaveLength(3);
      expect(await stockOf(consulting)).toBe(10 - 2 * 3);
      await expect(repeat(otherSourceId, body, key)).rejects.toMatchObject({
        statusCode: 422,
        errorCode: "IDEMPOTENCY_KEY_REUSED",
      });
      const keys = await db.admin
        .getRepository(IdempotencyKey)
        .find({ where: { user_id: user.id } });
      expect(keys.map((row) => row.key)).toEqual([repeatIdempotencyKey(key)]);
    });

    it("repeats a cancelled source, which has no live act to carry a contract", async () => {
      const sourceId = await createSource(
        await seedProduct(5),
        await seedProduct(5),
      );
      await db.admin.getRepository(Receipt).save({
        order_id: sourceId,
        user_id: user.id,
        document_type: DocumentType.ACT,
        number: "A-1",
        status: ReceiptStatus.VOID,
        active_snapshot: {
          document: { details: { contractRef: "Old contract" } },
        } as unknown as Receipt["active_snapshot"],
      });
      await db.admin
        .getRepository(Order)
        .update(sourceId, { status: OrderStatus.CANCELLED });

      const { response } = await repeat(sourceId);

      expect(response.order.status).toBe(OrderStatus.CONFIRMED);
      expect(response.contractRef).toBeNull();
    });

    it("answers the live act's contractRef and the previous month as the act period", async () => {
      const sourceId = await createSource(
        await seedProduct(5),
        await seedProduct(5),
      );
      await db.admin.getRepository(Receipt).save({
        order_id: sourceId,
        user_id: user.id,
        document_type: DocumentType.ACT,
        number: "A-2",
        status: ReceiptStatus.GENERATED,
        active_snapshot: {
          document: { details: { contractRef: "Договір №12 від 01.01.2026" } },
        } as unknown as Receipt["active_snapshot"],
      });

      const { response } = await repeat(sourceId);

      expect(response.contractRef).toBe("Договір №12 від 01.01.2026");
      expect(response.actPeriod.from).toMatch(/^\d{4}-\d{2}-01$/);
      expect(response.actPeriod.to.slice(0, 7)).toBe(
        response.actPeriod.from.slice(0, 7),
      );
    });
  },
);
