import { AuditLog } from "../../common/entities/audit-log.entity";
import { CacheService } from "../../common/services/cache.service";
import { Product } from "../products/entities/product.entity";
import { SubscriptionService } from "../subscription/subscription.service";
import { User } from "../users/entities/user.entity";
import { IdempotencyKey } from "./entities/idempotency-key.entity";
import { Order, OrderStatus } from "./entities/order.entity";
import { repeatIdempotencyKey } from "./order-repeat-idempotency";
import {
  OrderRepeatService,
  STOCK_TOP_UP_ACTION,
} from "./order-repeat.service";
import { OrdersService } from "./orders.service";
import { payloadFingerprint } from "../../common/idempotency/idempotent-create";

describe("OrderRepeatService", () => {
  const user = { id: "user-1" } as User;
  const KEY = "repeat-key-1";
  const source = {
    id: "src-1",
    user_id: "user-1",
    recipient_id: "rec-1",
    status: OrderStatus.CANCELLED,
    items: [
      { kind: "goods", product_id: "p-1", qty: 3, unit_price_cents: 700 },
      { kind: "goods", product_id: "p-2", qty: 1, unit_price_cents: 100 },
    ],
  };
  const created = { id: "new-1", status: OrderStatus.CONFIRMED };

  let manager: Record<string, jest.Mock>;
  let readQuery: jest.Mock;
  let ordersService: Record<string, jest.Mock>;
  let subscription: { assertCanCreateOrderInTx: jest.Mock };
  let cache: { delByPattern: jest.Mock };
  let service: OrderRepeatService;
  const calls: string[] = [];

  const storedKey = (payload: unknown, response: unknown) => ({
    id: "k-1",
    key: repeatIdempotencyKey(KEY),
    response,
    payload_hash: payloadFingerprint(payload),
    expires_at: new Date(Date.now() + 60_000),
  });

  beforeEach(() => {
    calls.length = 0;
    manager = {
      query: jest.fn().mockResolvedValue([]),
      findOne: jest.fn(async (entity: unknown) =>
        entity === Order ? { ...source } : null,
      ),
      find: jest.fn(async () => {
        calls.push("lock products");
        return [
          { id: "p-1", kind: "goods", quantity: 1 },
          { id: "p-2", kind: "goods", quantity: 4 },
        ];
      }),
      increment: jest.fn(),
      insert: jest.fn(),
      delete: jest.fn(),
      findOneOrFail: jest.fn().mockResolvedValue(created),
    };
    readQuery = jest.fn(async (sql: string) =>
      sql.includes("receipts")
        ? [{ contract_ref: "Договір №5" }]
        : [{ zone: "Europe/Kyiv" }],
    );
    const dataSource = {
      transaction: jest.fn(async (run: (m: unknown) => unknown) =>
        run(manager),
      ),
      manager: { query: readQuery },
    };
    ordersService = {
      createInTransaction: jest.fn(async () => {
        calls.push("create");
        return { id: "new-1" };
      }),
      confirmInTransaction: jest.fn(async () => calls.push("confirm")),
      autoGenerateReceipts: jest.fn(),
    };
    subscription = {
      assertCanCreateOrderInTx: jest.fn(async () => calls.push("quota")),
    };
    cache = { delByPattern: jest.fn() };
    service = new OrderRepeatService(
      dataSource as never,
      ordersService as unknown as OrdersService,
      subscription as unknown as SubscriptionService,
      cache as unknown as CacheService,
    );
  });

  it("creates the copy from the source lines, confirms it and answers the act prefill", async () => {
    const outcome = await service.repeat(
      "src-1",
      { confirm: true, topUpShortfall: false },
      user,
      KEY,
    );

    expect(ordersService.createInTransaction).toHaveBeenCalledWith(
      manager,
      {
        recipientId: "rec-1",
        items: [
          { productId: "p-1", qty: 3, unitPriceCents: 700 },
          { productId: "p-2", qty: 1, unitPriceCents: 100 },
        ],
      },
      user,
    );
    expect(ordersService.confirmInTransaction).toHaveBeenCalledWith(
      manager,
      "new-1",
      "user-1",
    );
    expect(manager.increment).not.toHaveBeenCalled();
    expect(outcome.replayed).toBe(false);
    expect(outcome.response).toMatchObject({
      order: created,
      contractRef: "Договір №5",
      actPeriod: {
        from: expect.stringMatching(/^\d{4}-\d{2}-01$/),
        to: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      },
    });
    expect(cache.delByPattern).toHaveBeenCalled();
    expect(ordersService.autoGenerateReceipts).toHaveBeenCalledWith(
      ["new-1"],
      user,
    );
  });

  it("stores the response under the scoped key with the request fingerprint", async () => {
    await service.repeat(
      "src-1",
      { confirm: false, topUpShortfall: false },
      user,
      KEY,
    );

    expect(manager.insert).toHaveBeenCalledWith(
      IdempotencyKey,
      expect.objectContaining({
        key: repeatIdempotencyKey(KEY),
        user_id: "user-1",
        payload_hash: payloadFingerprint({
          sourceOrderId: "src-1",
          confirm: false,
          topUpShortfall: false,
        }),
        status_code: 201,
      }),
    );
    expect(ordersService.confirmInTransaction).not.toHaveBeenCalled();
    expect(ordersService.autoGenerateReceipts).not.toHaveBeenCalled();
  });

  it("tops up exactly the shortfall after the quota lock and before create, and audits it", async () => {
    await service.repeat(
      "src-1",
      { confirm: false, topUpShortfall: true },
      user,
      KEY,
    );

    expect(calls).toEqual(["quota", "lock products", "create"]);
    expect(manager.find).toHaveBeenCalledWith(
      Product,
      expect.objectContaining({
        order: { id: "ASC" },
        lock: { mode: "pessimistic_write" },
      }),
    );
    // p-1 needs 3 and has 1; p-2 has enough.
    expect(manager.increment).toHaveBeenCalledTimes(1);
    expect(manager.increment).toHaveBeenCalledWith(
      Product,
      { id: "p-1", user_id: "user-1", kind: "goods" },
      "quantity",
      2,
    );
    expect(manager.insert).toHaveBeenCalledWith(AuditLog, {
      user_id: "user-1",
      action: STOCK_TOP_UP_ACTION,
      entity_type: "products",
      entity_id: "p-1",
      old_values: { quantity: 1 },
      new_values: {
        quantity: 3,
        added: 2,
        reason: "order_repeat",
        sourceOrderId: "src-1",
      },
    });
  });

  it("skips the stock lock, top-up and audit for service-only repeats", async () => {
    manager.findOne.mockImplementation(async (entity: unknown) =>
      entity === Order
        ? {
            ...source,
            items: source.items.map((item) => ({ ...item, kind: "service" })),
          }
        : null,
    );
    await service.repeat(
      "src-1",
      { confirm: true, topUpShortfall: true },
      user,
      KEY,
    );
    expect(calls).toEqual(["create", "confirm"]);
    expect(manager.increment).not.toHaveBeenCalled();
    expect(manager.insert).not.toHaveBeenCalledWith(
      AuditLog,
      expect.anything(),
    );
  });

  it("answers 404 for an order the tenant does not own, creating nothing", async () => {
    manager.findOne.mockResolvedValue(null);

    await expect(
      service.repeat(
        "src-x",
        { confirm: true, topUpShortfall: true },
        user,
        KEY,
      ),
    ).rejects.toMatchObject({ statusCode: 404, errorCode: "ORDER_NOT_FOUND" });
    expect(manager.findOne).toHaveBeenCalledWith(Order, {
      where: { id: "src-x", user_id: "user-1" },
      relations: ["items"],
    });
    expect(ordersService.createInTransaction).not.toHaveBeenCalled();
    expect(cache.delByPattern).not.toHaveBeenCalled();
  });

  it("replays a stored response without creating, confirming or invalidating", async () => {
    const payload = {
      sourceOrderId: "src-1",
      confirm: true,
      topUpShortfall: true,
    };
    manager.findOne.mockImplementation(async (entity: unknown) =>
      entity === IdempotencyKey
        ? storedKey(payload, { ...created, items: [{ product_id: "p-1" }] })
        : null,
    );

    const outcome = await service.repeat(
      "src-1",
      { confirm: true, topUpShortfall: true },
      user,
      KEY,
    );

    expect(outcome.replayed).toBe(true);
    expect(outcome.response.order).toEqual({
      ...created,
      items: [{ product_id: "p-1", kind: "goods" }],
    });
    expect(ordersService.createInTransaction).not.toHaveBeenCalled();
    expect(manager.increment).not.toHaveBeenCalled();
    expect(cache.delByPattern).not.toHaveBeenCalled();
    expect(ordersService.autoGenerateReceipts).not.toHaveBeenCalled();
  });

  it("refuses the same key for another source order with 422", async () => {
    manager.findOne.mockImplementation(async (entity: unknown) =>
      entity === IdempotencyKey
        ? storedKey(
            { sourceOrderId: "src-0", confirm: true, topUpShortfall: true },
            created,
          )
        : null,
    );

    await expect(
      service.repeat(
        "src-1",
        { confirm: true, topUpShortfall: true },
        user,
        KEY,
      ),
    ).rejects.toMatchObject({
      statusCode: 422,
      errorCode: "IDEMPOTENCY_KEY_REUSED",
    });
  });

  it("answers a null contractRef when the source has no live act", async () => {
    readQuery.mockImplementation(async (sql: string) =>
      sql.includes("receipts") ? [] : [{ zone: null }],
    );

    const outcome = await service.repeat(
      "src-1",
      { confirm: true, topUpShortfall: false },
      user,
      KEY,
    );

    expect(outcome.response.contractRef).toBeNull();
  });
});
