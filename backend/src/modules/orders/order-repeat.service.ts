import { Injectable } from "@nestjs/common";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource, EntityManager, In } from "typeorm";
import { ApiErrors } from "../../common/errors/ApiError";
import { AuditLog } from "../../common/entities/audit-log.entity";
import { CacheService } from "../../common/services/cache.service";
import { Product } from "../products/entities/product.entity";
import { accountTimeZone } from "../receipts/account-time-zone";
import { SubscriptionService } from "../subscription/subscription.service";
import { User } from "../users/entities/user.entity";
import { dashboardCachePattern } from "./dashboard-cache";
import { RepeatOrderDto, RepeatOrderResponse } from "./dto/repeat-order.dto";
import { Order } from "./entities/order.entity";
import {
  buildRepeatPayload,
  previousMonthPeriod,
  stockShortfalls,
} from "./order-repeat";
import { repeatIdempotently } from "./order-repeat-idempotency";
import { OrdersService } from "./orders.service";

/** Audit action of a stock top-up made by a repeat. */
export const STOCK_TOP_UP_ACTION = "STOCK_TOP_UP";

export type RepeatOutcome = Readonly<{
  response: RepeatOrderResponse;
  replayed: boolean;
}>;

/**
 * "Repeat for a month": a fresh copy of an order (recipient, products, quantities, line
 * prices) in one transaction — an optional stock top-up, the ordinary create, and the
 * confirm. Documents are not issued here: the client issues the invoice and the act through
 * the receipts endpoints, with the `contractRef` and `actPeriod` this answers.
 */
@Injectable()
export class OrderRepeatService {
  constructor(
    @InjectDataSource()
    private readonly dataSource: DataSource,
    private readonly ordersService: OrdersService,
    private readonly subscriptionService: SubscriptionService,
    private readonly cacheService: CacheService,
  ) {}

  async repeat(
    sourceId: string,
    dto: RepeatOrderDto,
    user: User,
    idempotencyKey: string,
  ): Promise<RepeatOutcome> {
    const outcome = await this.dataSource.transaction((manager) =>
      repeatIdempotently(
        manager,
        {
          key: idempotencyKey,
          userId: user.id,
          payload: {
            sourceOrderId: sourceId,
            confirm: dto.confirm,
            topUpShortfall: dto.topUpShortfall,
          },
        },
        () => this.copyInTransaction(manager, sourceId, dto, user),
      ),
    );

    const order = outcome.data as Order;
    if (outcome.replayed) {
      // A repeat cached before the migration contains only historical goods.
      for (const item of order.items ?? []) item.kind ??= "goods";
    } else {
      await this.cacheService.delByPattern(dashboardCachePattern(user.id));
      if (dto.confirm) {
        await this.ordersService.autoGenerateReceipts([order.id], user);
      }
    }

    const manager = this.dataSource.manager;
    const [contractRef, timeZone] = await Promise.all([
      sourceActContractRef(manager, sourceId, user.id),
      accountTimeZone(manager, user.id),
    ]);
    return {
      replayed: outcome.replayed,
      response: {
        order,
        contractRef,
        actPeriod: previousMonthPeriod(new Date(), timeZone),
      },
    };
  }

  /**
   * A cancelled source may be repeated: cancelling voided its documents and freed its quota
   * place, but its lines still say what was sold. The source itself is only read.
   */
  private async copyInTransaction(
    manager: EntityManager,
    sourceId: string,
    dto: RepeatOrderDto,
    user: User,
  ): Promise<Order> {
    const source = await manager.findOne(Order, {
      where: { id: sourceId, user_id: user.id },
      relations: ["items"],
    });
    if (!source) throw ApiErrors.ORDER_NOT_FOUND(sourceId);

    if (dto.topUpShortfall) {
      await this.topUpShortfall(manager, source, user.id);
    }
    const created = await this.ordersService.createInTransaction(
      manager,
      buildRepeatPayload(source),
      user,
    );
    if (dto.confirm) {
      await this.ordersService.confirmInTransaction(
        manager,
        created.id,
        user.id,
      );
    }
    return manager.findOneOrFail(Order, {
      where: { id: created.id, user_id: user.id },
      relations: ["recipient", "items", "receipts"],
    });
  }

  /**
   * Adds exactly the missing units, so `create()` takes stock down to zero for those
   * products and leaves every other product as it was. The quota lock is taken before the
   * product rows (lock-order rule); `create()` takes it again, which PostgreSQL allows.
   * Each top-up is an audit row in the same transaction: it commits or rolls back with it.
   */
  private async topUpShortfall(
    manager: EntityManager,
    source: Order,
    userId: string,
  ): Promise<void> {
    const goods = source.items.filter((item) => item.kind === "goods");
    if (!goods.length) return;
    // Lock the entire mixed order in the same id order as create. Locking
    // goods first and services later could deadlock against a concurrent edit.
    const productIds = source.items.map((item) => item.product_id);
    await this.subscriptionService.assertCanCreateOrderInTx(manager, userId);
    const products = await manager.find(Product, {
      where: { id: In(productIds), user_id: userId },
      order: { id: "ASC" },
      lock: { mode: "pessimistic_write" },
    });

    const stock = products.filter((product) => product.kind === "goods");
    for (const shortfall of stockShortfalls(goods, stock)) {
      await manager.increment(
        Product,
        { id: shortfall.productId, user_id: userId, kind: "goods" },
        "quantity",
        shortfall.missing,
      );
      // Typed as the entity so its jsonb columns keep their declared type; insert()'s
      // QueryDeepPartialEntity rejects plain object literals there.
      const auditRow: Partial<AuditLog> = {
        user_id: userId,
        action: STOCK_TOP_UP_ACTION,
        entity_type: "products",
        entity_id: shortfall.productId,
        old_values: { quantity: shortfall.available },
        new_values: {
          quantity: shortfall.needed,
          added: shortfall.missing,
          reason: "order_repeat",
          sourceOrderId: source.id,
        },
      };
      await manager.insert(AuditLog, auditRow);
    }
  }
}

/**
 * The `contractRef` of the source order's live act (any status but void), read from its
 * frozen document; null when there is none or it names no contract.
 */
async function sourceActContractRef(
  manager: EntityManager,
  orderId: string,
  userId: string,
): Promise<string | null> {
  const [row]: Array<{ contract_ref: string | null }> = await manager.query(
    `SELECT COALESCE("active_snapshot", "pending_snapshot")
              -> 'document' -> 'details' ->> 'contractRef' AS contract_ref
       FROM "receipts"
      WHERE "order_id" = $1 AND "user_id" = $2
        AND "document_type" = 'act' AND "status" <> 'void'
      ORDER BY "created_at" DESC
      LIMIT 1`,
    [orderId, userId],
  );
  return row?.contract_ref || null;
}
