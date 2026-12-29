import { pickSortColumn } from "../../common/utils/sort-column.util";
import { Injectable, HttpStatus, Logger } from "@nestjs/common";
import { ApiErrors } from "../../common/errors/ApiError";
import { InjectRepository, InjectDataSource } from "@nestjs/typeorm";
import {
  Repository,
  DataSource,
  EntityManager,
  In,
  SelectQueryBuilder,
} from "typeorm";
import { MAX_BATCH_ORDERS } from "./dto/batch-orders.dto";
import { Order, OrderStatus } from "./entities/order.entity";
import { OrderItem } from "./entities/order-item.entity";
import { IdempotencyKey } from "./entities/idempotency-key.entity";
import { Product } from "../products/entities/product.entity";
import { Recipient } from "../recipients/entities/recipient.entity";
import { CreateOrderDto } from "./dto/create-order.dto";
import { UpdateOrderDto } from "./dto/update-order.dto";
import { PaginationDto, SortOrder } from "../../common/dto/pagination.dto";
import { PaginatedResponse } from "../../common/interfaces/paginated-response.interface";
import { ReceiptsService } from "../receipts/receipts.service";
import { CacheService } from "../../common/services/cache.service";
import { User } from "../users/entities/user.entity";
import { SubscriptionService } from "../subscription/subscription.service";
import { SettingsService } from "../settings/services/settings.service";
import { containsPattern } from "../../common/utils/like-pattern.util";
import { dashboardCachePattern } from "./dashboard-cache";
import { draftLineCost, snapshotCost } from "./order-item-cost";
import { nextOrderNumber } from "./order-number";
import { MAX_INT4 } from "../../common/dto/trimmed-string";

export interface OrderListFilters {
  startDate?: Date;
  endDate?: Date;
  minAmount?: number;
  maxAmount?: number;
  productId?: string;
}

const ORDER_SORTABLE_COLUMNS: Record<string, string> = {
  created_at: "order.created_at",
  order_number: "order.order_number",
  total_cents: "order.total_cents",
  status: "order.status",
  recipient_name: "recipient.name",
};

// Idempotency key expiration time (24 hours)
const IDEMPOTENCY_KEY_EXPIRATION_HOURS = 24;

export interface IdempotencyResponse {
  statusCode: number;
  data: any;
  isFromCache: boolean;
}

/**
 * The tenant advisory lock of receipts and document configuration (generation, promotion,
 * retention). Taken first in the transaction, before any row lock (lock-order rule in
 * docs/context/backend-patterns.md).
 */
async function lockTenantDocuments(
  manager: EntityManager,
  userId: string,
): Promise<void> {
  await manager.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 1))", [
    userId,
  ]);
}

@Injectable()
export class OrdersService {
  private readonly logger = new Logger(OrdersService.name);

  constructor(
    @InjectRepository(Order)
    private ordersRepository: Repository<Order>,
    @InjectRepository(OrderItem)
    private orderItemsRepository: Repository<OrderItem>,
    @InjectRepository(IdempotencyKey)
    private idempotencyKeyRepository: Repository<IdempotencyKey>,
    @InjectRepository(Product)
    private productsRepository: Repository<Product>,
    @InjectRepository(Recipient)
    private recipientsRepository: Repository<Recipient>,
    @InjectDataSource()
    private dataSource: DataSource,
    private receiptsService: ReceiptsService,
    private cacheService: CacheService,
    private subscriptionService: SubscriptionService,
    private settingsService: SettingsService,
  ) {}

  private async invalidateDashboardCache(userId: string): Promise<void> {
    await this.cacheService.delByPattern(dashboardCachePattern(userId));
  }

  /** Row lock on a live order; every lifecycle transition starts here. */
  private async lockOrder(
    manager: EntityManager,
    id: string,
    userId: string,
  ): Promise<Order> {
    const order = await manager.findOne(Order, {
      where: { id, user_id: userId },
      lock: { mode: "pessimistic_write" },
    });
    if (!order) throw ApiErrors.ORDER_NOT_FOUND(id);
    return order;
  }

  /** Status change fenced by the status observed under the row lock. */
  private async transition(
    manager: EntityManager,
    order: Order,
    status: OrderStatus,
  ): Promise<void> {
    const result = await manager.update(
      Order,
      { id: order.id, user_id: order.user_id, status: order.status },
      { status },
    );
    if (result.affected !== 1)
      throw ApiErrors.ORDER_CANNOT_BE_MODIFIED(order.id);
  }

  /**
   * Queues receipts for freshly confirmed orders when the account opted in.
   * Confirmation is already committed, so a generation failure (plan limits,
   * snapshot errors) is logged and the order keeps its manual "Generate" path.
   * Sequential on purpose: generation serializes on a per-tenant advisory lock.
   */
  async autoGenerateReceipts(orderIds: string[], user: User): Promise<void> {
    const isEnabled = await this.settingsService
      .getAutoGenerateReceipt(user.id)
      .catch((error: unknown) => {
        this.logger.error(
          `Auto-receipt setting lookup failed for user ${user.id}`,
          error instanceof Error ? error.stack : String(error),
        );
        return false;
      });
    if (!isEnabled) return;
    // The flag outlives a downgrade; the plan decides whether it still applies.
    if (!(await this.planHasAutoReceipt(user.id))) return;

    // Confirm, batch approval and repeat all come through here after commit.
    let withGoods: Set<string>;
    try {
      const lines = await this.orderItemsRepository.find({
        select: { order_id: true },
        where: { user_id: user.id, order_id: In(orderIds), kind: "goods" },
      });
      withGoods = new Set(lines.map((line) => line.order_id));
    } catch (error) {
      this.logger.error(
        `Auto-receipt line lookup failed for user ${user.id}`,
        error instanceof Error ? error.stack : String(error),
      );
      return;
    }
    for (const orderId of orderIds) {
      if (!withGoods.has(orderId)) continue;
      try {
        await this.receiptsService.generateReceipt(orderId, user);
      } catch (error) {
        this.logger.warn(
          `Auto-receipt failed for order ${orderId} (user ${user.id}): ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
  }

  private async planHasAutoReceipt(userId: string): Promise<boolean> {
    try {
      const limits = await this.subscriptionService.getPlanLimits(userId);
      return limits.features.autoReceipt;
    } catch (error) {
      this.logger.error(
        `Auto-receipt plan lookup failed for user ${userId}`,
        error instanceof Error ? error.stack : String(error),
      );
      return false;
    }
  }

  private validateItems(items: CreateOrderDto["items"]): void {
    if (!items.length) {
      throw ApiErrors.VALIDATION_ERROR(
        "items",
        "Order must contain at least one item",
      );
    }
    if (new Set(items.map((item) => item.productId)).size !== items.length) {
      throw ApiErrors.VALIDATION_ERROR(
        "items",
        "Each product may appear only once in an order",
      );
    }
  }

  /**
   * Line and order totals are int4 columns. Lines are non-negative, so the
   * subtotal bounds every line; checking it before any write turns a database
   * overflow (a 500 after partial work) into a clean 400.
   */
  private assertStorableTotal(subtotalCents: number): void {
    if (subtotalCents > MAX_INT4) {
      throw ApiErrors.VALIDATION_ERROR(
        "items",
        `Order total cannot exceed ${MAX_INT4} cents`,
      );
    }
  }

  private orderCurrency(products: Product[]): string {
    const currency = products[0]?.currency;
    if (
      !currency ||
      products.some((product) => product.currency !== currency)
    ) {
      throw ApiErrors.VALIDATION_ERROR(
        "currency",
        "All order products must use the same currency",
      );
    }
    return currency;
  }

  async create(
    createOrderDto: CreateOrderDto,
    user: User,
    idempotencyKey?: string,
  ): Promise<IdempotencyResponse> {
    // Advisory lock + idempotency check + order creation in a single transaction
    const result = await this.dataSource.transaction(async (manager) => {
      // Acquire advisory lock if idempotency key is provided (prevents race conditions)
      if (idempotencyKey) {
        await manager.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
          idempotencyKey,
        ]);

        const existingKey = await manager.findOne(IdempotencyKey, {
          where: { key: idempotencyKey, user_id: user.id },
        });

        if (existingKey) {
          if (existingKey.expires_at < new Date()) {
            await manager.delete(IdempotencyKey, { id: existingKey.id });
          } else {
            return {
              statusCode: existingKey.status_code,
              data: existingKey.response,
              isFromCache: true,
            } as IdempotencyResponse;
          }
        }
      }

      const savedOrder = await this.createInTransaction(
        manager,
        createOrderDto,
        user,
      );

      // Save idempotency key if provided
      if (idempotencyKey) {
        const expiresAt = new Date();
        expiresAt.setHours(
          expiresAt.getHours() + IDEMPOTENCY_KEY_EXPIRATION_HOURS,
        );

        const idempotencyRecord = manager.create(IdempotencyKey, {
          key: idempotencyKey,
          user_id: user.id,
          order_id: savedOrder.id,
          response: savedOrder,
          status_code: HttpStatus.CREATED,
          expires_at: expiresAt,
        });

        await manager.save(IdempotencyKey, idempotencyRecord);
      }

      return {
        statusCode: HttpStatus.CREATED,
        data: savedOrder,
        isFromCache: false,
      } as IdempotencyResponse;
    });

    if (!result.isFromCache) {
      await this.invalidateDashboardCache(user.id);
    }

    return result;
  }

  /**
   * The body of an order create inside the caller's transaction: quota check, recipient and
   * product checks under product row locks, the DRAFT order with its lines, and the stock
   * decrement. Also used by a repeat (`OrderRepeatService`), which runs it after its own
   * stock top-up in the same transaction.
   */
  async createInTransaction(
    manager: EntityManager,
    createOrderDto: CreateOrderDto,
    user: User,
  ): Promise<Order> {
    await this.subscriptionService.assertCanCreateOrderInTx(manager, user.id);
    this.validateItems(createOrderDto.items);

    // Check recipient existence and ownership
    const recipient = await manager.findOne(Recipient, {
      where: { id: createOrderDto.recipientId, user_id: user.id },
    });
    if (!recipient) {
      throw ApiErrors.RECIPIENT_NOT_FOUND(createOrderDto.recipientId);
    }

    // Get products with pessimistic locking to prevent race conditions
    const productIds = createOrderDto.items.map((item) => item.productId);
    const products = await manager.find(Product, {
      where: { id: In(productIds), user_id: user.id },
      order: { id: "ASC" },
      lock: { mode: "pessimistic_write" },
    });

    const productMap = new Map(products.map((p) => [p.id, p]));
    const missingProductId = productIds.find((pid) => !productMap.has(pid));
    if (missingProductId) {
      throw ApiErrors.PRODUCT_NOT_FOUND(missingProductId);
    }

    // Check product quantities and calculate amounts
    let subtotalCents = 0;
    const currency = this.orderCurrency(products);

    for (const itemDto of createOrderDto.items) {
      const product = productMap.get(itemDto.productId)!;

      // Check if product has enough quantity
      if (product.kind === "goods" && product.quantity < itemDto.qty) {
        throw ApiErrors.VALIDATION_ERROR(
          "quantity",
          `Not enough stock for "${product.name}". Available: ${product.quantity}, requested: ${itemDto.qty}`,
        );
      }

      // Use custom price if provided, otherwise use product's sale price
      const unitPriceCents = itemDto.unitPriceCents ?? product.sale_price_cents;
      const lineTotalCents = unitPriceCents * itemDto.qty;
      subtotalCents += lineTotalCents;
    }
    this.assertStorableTotal(subtotalCents);

    // Create order with calculated amounts
    const newOrder = manager.create(Order, {
      order_number: await nextOrderNumber(manager, user.id),
      recipient_id: createOrderDto.recipientId,
      status: OrderStatus.DRAFT,
      currency: currency,
      subtotal_cents: subtotalCents,
      total_cents: subtotalCents,
      created_by: "manually",
      user_id: user.id,
    });

    const savedOrder = await manager.save(Order, newOrder);

    // Create order items
    for (const itemDto of createOrderDto.items) {
      const product = productMap.get(itemDto.productId)!;
      // Use custom price if provided, otherwise use product's sale price
      const unitPriceCents = itemDto.unitPriceCents ?? product.sale_price_cents;
      const lineTotalCents = unitPriceCents * itemDto.qty;

      const orderItem = manager.create(OrderItem, {
        order_id: savedOrder.id,
        product_id: product.id,
        product_name: product.name,
        kind: product.kind,
        unit_price_cents: unitPriceCents,
        unit_cost_cents: snapshotCost(product),
        qty: itemDto.qty,
        line_total_cents: lineTotalCents,
        user_id: user.id,
      });

      await manager.save(OrderItem, orderItem);

      if (product.kind === "service") continue;
      await manager.save(Product, {
        ...product,
        quantity: product.quantity - itemDto.qty,
      });
    }

    return savedOrder;
  }

  /** Narrows an orders query by the list's search box, status and filters. */
  private applyListFilters(
    queryBuilder: SelectQueryBuilder<Order>,
    search: string | undefined,
    status: OrderStatus | undefined,
    filters: OrderListFilters | undefined,
  ): void {
    if (status) {
      queryBuilder.andWhere("order.status = :status", { status });
    }

    if (search && search.trim()) {
      // "17" or "#17" finds order 17 as well as recipients with 17 in their name.
      const orderNumber = /^#?(\d{1,9})$/.exec(search.trim())?.[1];
      queryBuilder.andWhere(
        orderNumber
          ? "(recipient.name ILIKE :search OR order.order_number = :orderNumber)"
          : "recipient.name ILIKE :search",
        {
          search: containsPattern(search),
          ...(orderNumber && { orderNumber: Number(orderNumber) }),
        },
      );
    }

    if (filters?.startDate) {
      queryBuilder.andWhere("order.created_at >= :startDate", {
        startDate: filters.startDate,
      });
    }

    if (filters?.endDate) {
      queryBuilder.andWhere("order.created_at <= :endDate", {
        endDate: filters.endDate,
      });
    }

    if (filters?.productId) {
      queryBuilder.andWhere("items.product_id = :productId", {
        productId: filters.productId,
      });
    }

    if (filters?.minAmount !== undefined) {
      queryBuilder.andWhere("order.total_cents >= :minAmount", {
        minAmount: filters.minAmount,
      });
    }

    if (filters?.maxAmount !== undefined) {
      queryBuilder.andWhere("order.total_cents <= :maxAmount", {
        maxAmount: filters.maxAmount,
      });
    }
  }

  async findAll(
    paginationDto: PaginationDto,
    user: User,
    status?: OrderStatus,
    filters?: OrderListFilters,
  ): Promise<PaginatedResponse<Order>> {
    const {
      offset = 0,
      limit = 10,
      search,
      sortBy,
      sortOrder = SortOrder.DESC,
    } = paginationDto;

    const queryBuilder = this.ordersRepository
      .createQueryBuilder("order")
      .leftJoinAndSelect("order.recipient", "recipient")
      .leftJoinAndSelect("order.items", "items")
      .leftJoinAndSelect("order.receipts", "receipts")
      .where("order.user_id = :userId", { userId: user.id });

    this.applyListFilters(queryBuilder, search, status, filters);

    const sortColumn = pickSortColumn(
      ORDER_SORTABLE_COLUMNS,
      sortBy,
      "order.created_at",
    );
    const direction = sortOrder === SortOrder.ASC ? "ASC" : "DESC";
    queryBuilder.orderBy(sortColumn, direction);

    const [data, total] = await queryBuilder
      .skip(offset)
      .take(limit)
      .getManyAndCount();

    return { data, total, offset, limit };
  }

  /**
   * The ids of every order the list would show for these filters (newest first), for
   * "select all N". It stops at one batch: `total` is the full match count, so the
   * caller can tell when the ids are only the first part.
   */
  async findMatchingIds(
    paginationDto: PaginationDto,
    user: User,
    status?: OrderStatus,
    filters?: OrderListFilters,
  ): Promise<{ ids: string[]; total: number }> {
    const queryBuilder = this.ordersRepository
      .createQueryBuilder("order")
      .leftJoin("order.recipient", "recipient")
      .leftJoin("order.items", "items")
      .where("order.user_id = :userId", { userId: user.id });

    this.applyListFilters(queryBuilder, paginationDto.search, status, filters);

    const total = await queryBuilder
      .clone()
      .select("COUNT(DISTINCT order.id)", "count")
      .getRawOne<{ count: string }>()
      .then((row) => Number(row?.count ?? 0));

    const rows = await queryBuilder
      .select("order.id", "id")
      .addSelect("order.created_at", "created_at")
      .distinct(true)
      .orderBy("order.created_at", "DESC")
      .limit(MAX_BATCH_ORDERS)
      .getRawMany<{ id: string }>();

    return { ids: rows.map((row) => row.id), total };
  }

  async findOne(id: string, user: User): Promise<Order> {
    const order = await this.ordersRepository.findOne({
      where: { id, user_id: user.id },
      relations: ["recipient", "items", "receipts"],
    });
    if (!order) {
      throw ApiErrors.ORDER_NOT_FOUND(id);
    }
    return order;
  }

  /**
   * DRAFT → CONFIRMED under the order row lock, so a cancel that committed first
   * is seen and wins. Line costs are not touched: they were frozen when the draft
   * lines were written. Auto-generation runs only after the commit.
   */
  async confirm(id: string, user: User): Promise<Order> {
    const confirmed = await this.dataSource.transaction(async (manager) => {
      await this.confirmInTransaction(manager, id, user.id);
      return manager.findOneOrFail(Order, {
        where: { id, user_id: user.id },
        relations: ["recipient", "items", "receipts"],
      });
    });
    await this.invalidateDashboardCache(user.id);
    await this.autoGenerateReceipts([confirmed.id], user);
    return confirmed;
  }

  /** The confirm transition inside the caller's transaction; the caller runs `autoGenerateReceipts` after commit. */
  async confirmInTransaction(
    manager: EntityManager,
    id: string,
    userId: string,
  ): Promise<void> {
    const order = await this.lockOrder(manager, id, userId);
    if (order.status !== OrderStatus.DRAFT) {
      throw ApiErrors.ORDER_CANNOT_BE_MODIFIED(id);
    }
    await this.transition(manager, order, OrderStatus.CONFIRMED);
  }

  /**
   * DRAFT or CONFIRMED → CANCELLED in one transaction, taking the tenant receipt
   * lock first and then the order row (the same tenant → order → receipt order as
   * generation and promotion). Cancelling voids the order's active documents
   * and pending candidates and revokes the share links (a draft carries
   * documents too: a quotation); voided documents stay as history. Stock is not returned here — only deleting the order does
   * that, exactly once.
   */
  async cancel(id: string, user: User): Promise<Order> {
    await this.dataSource.transaction(async (manager) => {
      await lockTenantDocuments(manager, user.id);
      const order = await this.lockOrder(manager, id, user.id);
      if (order.status === OrderStatus.CANCELLED) {
        throw ApiErrors.ORDER_ALREADY_CANCELLED(id);
      }
      await this.receiptsService.voidForCancellation(manager, id, user.id);
      await this.transition(manager, order, OrderStatus.CANCELLED);
    });
    await this.invalidateDashboardCache(user.id);
    return this.findOne(id, user);
  }

  async update(
    id: string,
    updateOrderDto: UpdateOrderDto,
    user: User,
  ): Promise<Order> {
    const result = await this.dataSource.transaction(async (manager) => {
      // Load order without relations to avoid conflicts with cascade operations
      const order = await manager.findOne(Order, {
        where: { id, user_id: user.id },
        lock: { mode: "pessimistic_write" },
      });

      if (!order) {
        throw ApiErrors.ORDER_NOT_FOUND(id);
      }

      // Can only edit orders in "draft" status
      if (order.status !== OrderStatus.DRAFT) {
        throw ApiErrors.ORDER_CANNOT_BE_MODIFIED(id);
      }

      // Cannot edit locked orders (receipt has been generated)
      if (order.is_locked) {
        throw ApiErrors.ORDER_CANNOT_BE_MODIFIED(id);
      }

      // If recipient is being updated
      if (updateOrderDto.recipientId) {
        const recipient = await manager.findOne(Recipient, {
          where: { id: updateOrderDto.recipientId, user_id: user.id },
        });
        if (!recipient) {
          throw ApiErrors.RECIPIENT_NOT_FOUND(updateOrderDto.recipientId);
        }
        order.recipient_id = updateOrderDto.recipientId;
      }

      // If products are being updated
      if (updateOrderDto.items) {
        this.validateItems(updateOrderDto.items);
        // First, restore quantities from existing order items with pessimistic locking
        const existingOrderItems = await manager.find(OrderItem, {
          where: { order_id: id, user_id: user.id },
        });

        // Collect all product IDs that need to be updated (old + new)
        const oldProductIds = existingOrderItems
          .filter((item) => item.kind === "goods")
          .map((item) => item.product_id);
        const newProductIds = updateOrderDto.items.map(
          (item) => item.productId,
        );
        const allProductIds = [
          ...new Set([...oldProductIds, ...newProductIds]),
        ];

        // Lock all products that will be affected
        const allProducts = await manager.find(Product, {
          where: { id: In(allProductIds), user_id: user.id },
          order: { id: "ASC" },
          lock: { mode: "pessimistic_write" },
        });
        const productMap = new Map(allProducts.map((p) => [p.id, p]));

        // Restore quantities from existing order items
        for (const existingItem of existingOrderItems) {
          const product = productMap.get(existingItem.product_id);
          if (existingItem.kind === "goods" && product?.kind === "goods") {
            productMap.set(product.id, {
              ...product,
              quantity: product.quantity + existingItem.qty,
            });
          }
        }

        // Verify ownership of new products
        const products = newProductIds
          .map((pid) => productMap.get(pid))
          .filter(Boolean) as Product[];
        const ownedProducts = products.filter((p) => p.user_id === user.id);
        const missingProductId = newProductIds.find(
          (pid) => productMap.get(pid)?.user_id !== user.id,
        );
        if (missingProductId) {
          throw ApiErrors.PRODUCT_NOT_FOUND(missingProductId);
        }

        // Check quantities and calculate new amounts
        let subtotalCents = 0;
        const currency = this.orderCurrency(ownedProducts);

        for (const itemDto of updateOrderDto.items) {
          const product = productMap.get(itemDto.productId)!;

          // Check if product has enough quantity
          if (product.kind === "goods" && product.quantity < itemDto.qty) {
            throw ApiErrors.VALIDATION_ERROR(
              "quantity",
              `Not enough stock for "${product.name}". Available: ${product.quantity}, requested: ${itemDto.qty}`,
            );
          }

          // Use custom price if provided, otherwise use product's sale price
          const unitPriceCents =
            itemDto.unitPriceCents ?? product.sale_price_cents;
          const lineTotalCents = unitPriceCents * itemDto.qty;
          subtotalCents += lineTotalCents;
        }
        this.assertStorableTotal(subtotalCents);

        // Update order amounts
        order.subtotal_cents = subtotalCents;
        order.total_cents = subtotalCents;
        order.currency = currency;

        // Unchanged lines keep their frozen cost; see draftLineCost.
        const previousLines = new Map(
          existingOrderItems.map((item) => [item.product_id, item]),
        );

        // First delete all existing order items
        await manager.delete(OrderItem, { order_id: id, user_id: user.id });

        // Create new order items
        for (const itemDto of updateOrderDto.items) {
          const product = productMap.get(itemDto.productId)!;
          // Use custom price if provided, otherwise use product's sale price
          const unitPriceCents =
            itemDto.unitPriceCents ?? product.sale_price_cents;
          const lineTotalCents = unitPriceCents * itemDto.qty;

          const orderItem = manager.create(OrderItem, {
            order_id: id,
            product_id: product.id,
            product_name: product.name,
            kind: product.kind,
            unit_price_cents: unitPriceCents,
            unit_cost_cents: draftLineCost(
              previousLines.get(product.id),
              itemDto.qty,
              product,
            ),
            qty: itemDto.qty,
            line_total_cents: lineTotalCents,
            user_id: user.id,
          });

          await manager.save(OrderItem, orderItem);

          if (product.kind === "service") continue;
          productMap.set(product.id, {
            ...product,
            quantity: product.quantity - itemDto.qty,
          });
        }

        // Persist the union, including products removed from the order.
        const goods = [...productMap.values()].filter(
          (p) => p.kind === "goods",
        );
        if (goods.length) await manager.save(Product, goods);
      }

      // Save order
      await manager.save(Order, order);

      // Return order with full relations
      return manager.findOne(Order, {
        where: { id, user_id: user.id },
        relations: ["recipient", "items", "receipts"],
      });
    });
    await this.invalidateDashboardCache(user.id);
    return result;
  }

  private async restoreStock(
    manager: EntityManager,
    items: OrderItem[],
    userId: string,
  ): Promise<void> {
    const quantities = new Map<string, number>();
    for (const item of items) {
      if (item.kind !== "goods") continue;
      quantities.set(
        item.product_id,
        (quantities.get(item.product_id) ?? 0) + item.qty,
      );
    }
    for (const [id, qty] of [...quantities].sort(([a], [b]) =>
      a.localeCompare(b),
    )) {
      await manager.increment(
        Product,
        { id, user_id: userId, kind: "goods" },
        "quantity",
        qty,
      );
    }
  }

  async remove(id: string, user: User): Promise<void> {
    // The live-order lock makes stock restoration single-winner, including batch overlap.
    await this.dataSource.transaction(async (manager) => {
      const order = await manager.findOne(Order, {
        where: { id, user_id: user.id },
        lock: { mode: "pessimistic_write" },
      });
      if (!order) throw ApiErrors.ORDER_NOT_FOUND(id);

      const orderItems = await manager.find(OrderItem, {
        where: { order_id: id, user_id: user.id },
      });

      await this.restoreStock(manager, orderItems, user.id);

      await this.receiptsService.revokePublicLinksForOrders(
        manager,
        [id],
        user.id,
      );

      // Soft delete the order (sets deleted_at timestamp)
      await manager.softDelete(Order, { id, user_id: user.id });
    });
    await this.invalidateDashboardCache(user.id);
  }

  async markAsLocked(orderId: string, user: User): Promise<void> {
    await this.ordersRepository.update(
      { id: orderId, user_id: user.id },
      { is_locked: true },
    );
  }

  async unlockOrder(orderId: string, user: User): Promise<void> {
    await this.ordersRepository.update(
      { id: orderId, user_id: user.id },
      { is_locked: false },
    );
  }

  async approveBatch(
    orderIds: string[],
    user: User,
  ): Promise<{ approved: number }> {
    // Match PostgreSQL's lowercase UUIDs before deduplication and waybill lookup.
    const uniqueIds = [...new Set(orderIds.map((id) => id.toLowerCase()))];
    const lockOrderIds = [...uniqueIds].sort();

    const result = await this.dataSource.transaction(async (manager) => {
      // Same deterministic row-lock order as deleteBatch; DRAFT is checked under it.
      const orders = await manager.find(Order, {
        where: { id: In(lockOrderIds), user_id: user.id },
        order: { id: "ASC" },
        lock: { mode: "pessimistic_write" },
      });

      if (orders.length !== uniqueIds.length) {
        const foundIds = new Set(orders.map((o) => o.id));
        const missingIds = uniqueIds.filter((id) => !foundIds.has(id));
        throw ApiErrors.ORDER_NOT_FOUND(missingIds.join(", "));
      }

      const nonDraftOrders = orders.filter(
        (o) => o.status !== OrderStatus.DRAFT,
      );
      if (nonDraftOrders.length > 0) {
        throw ApiErrors.BATCH_ORDERS_NOT_ALL_DRAFT(
          nonDraftOrders.map((o) => o.id),
        );
      }

      await manager.update(
        Order,
        { id: In(lockOrderIds), user_id: user.id, status: OrderStatus.DRAFT },
        { status: OrderStatus.CONFIRMED },
      );

      return { approved: orders.length };
    });

    await this.invalidateDashboardCache(user.id);
    await this.autoGenerateReceipts(uniqueIds, user);
    return result;
  }

  async deleteBatch(
    orderIds: string[],
    user: User,
  ): Promise<{ deleted: number }> {
    const uniqueIds = [...new Set(orderIds)].sort();

    const result = await this.dataSource.transaction(async (manager) => {
      // Tenant lock first, as cancel and document retention take it: retention evicts
      // receipts under it, and this batch locks several orders, then their receipts.
      await lockTenantDocuments(manager, user.id);
      const orders = await manager.find(Order, {
        where: { id: In(uniqueIds), user_id: user.id },
        order: { id: "ASC" },
        lock: { mode: "pessimistic_write" },
      });

      if (orders.length !== uniqueIds.length) {
        const foundIds = new Set(orders.map((o) => o.id));
        const missingIds = uniqueIds.filter((id) => !foundIds.has(id));
        throw ApiErrors.ORDER_NOT_FOUND(missingIds.join(", "));
      }

      // Batch load all order items for all orders at once
      const allOrderItems = await manager.find(OrderItem, {
        where: { order_id: In(uniqueIds), user_id: user.id },
      });

      await this.restoreStock(manager, allOrderItems, user.id);

      await this.receiptsService.revokePublicLinksForOrders(
        manager,
        uniqueIds,
        user.id,
      );
      await manager.softDelete(Order, { id: In(uniqueIds), user_id: user.id });

      return { deleted: orders.length };
    });

    await this.invalidateDashboardCache(user.id);
    return result;
  }
}
