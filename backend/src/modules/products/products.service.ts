import { pickSortColumn } from "../../common/utils/sort-column.util";
import { Injectable } from "@nestjs/common";
import { ApiErrors } from "../../common/errors/ApiError";
import { InjectRepository } from "@nestjs/typeorm";
import { EntityManager, Repository } from "typeorm";
import { Product, Currency } from "./entities/product.entity";
import { CreateProductDto } from "./dto/create-product.dto";
import { UpdateProductDto } from "./dto/update-product.dto";
import { InventoryValueDto } from "./dto/inventory-value.dto";
import { ProductListDto } from "./dto/product-list.dto";
import { SortOrder } from "../../common/dto/pagination.dto";
import { PaginatedResponse } from "../../common/interfaces/paginated-response.interface";
import { User } from "../users/entities/user.entity";
import { Supplier } from "../suppliers/entities/supplier.entity";
import { SubscriptionService } from "../subscription/subscription.service";
import { assertPlanFeature } from "../subscription/plan-access";
import { containsPattern } from "../../common/utils/like-pattern.util";
import {
  IdempotentCreateResult,
  createIdempotently,
} from "../../common/idempotency/idempotent-create";
import { assertNoNullForRequiredFields } from "../../common/utils/null-fields.util";
import { isUniqueViolationOf } from "../../common/utils/unique-violation.util";
import { isForeignKeyViolationOf } from "../../common/utils/foreign-key-violation.util";

const PRODUCT_SORTABLE_COLUMNS: Record<string, string> = {
  name: "product.name",
  purchase_price_cents: "product.purchase_price_cents",
  sale_price_cents: "product.sale_price_cents",
  quantity: "product.quantity",
  created_at: "product.created_at",
};

type ProductChanges = Omit<
  UpdateProductDto,
  "kind" | "expectedQuantity" | "supplierId" | "purchasePrice"
>;

/** Stock is never written blind: quantity and expectedQuantity travel together. */
function assertStockPrecondition(
  quantity: number | undefined,
  expectedQuantity: number | undefined,
): void {
  if (quantity === undefined && expectedQuantity === undefined) return;
  if (typeof quantity !== "number" || typeof expectedQuantity !== "number") {
    throw ApiErrors.VALIDATION_ERROR(
      "expectedQuantity",
      "quantity and expectedQuantity must be sent together",
    );
  }
}

/** Every column except supplier_id is NOT NULL, so only it may be cleared. */
const CLEARABLE_FIELDS: ReadonlySet<string> = new Set(["supplier_id"]);

/** Partial unique index on (user_id, name) WHERE deleted_at IS NULL. */
const PRODUCT_NAME_UNIQUE_INDEX = "IDX_products_user_name";

/** FK from products.supplier_id to suppliers.id (ON DELETE SET NULL). */
const PRODUCT_SUPPLIER_FOREIGN_KEY = "FK_products_supplier";

/**
 * The index is the only duplicate-name check, so it also settles racing
 * creates and renames; its violation becomes the documented 409. A supplier
 * deleted between assertOwnSupplier and the write fails the foreign key; that
 * is the same 404 as a supplier that was never there. A write that sets
 * neither field cannot hit either constraint, so its errors pass untouched.
 */
async function rejectingWriteConflicts<T>(
  fields: { name?: string; supplier_id?: string | null },
  write: () => Promise<T>,
): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if (
      fields.name !== undefined &&
      isUniqueViolationOf(error, PRODUCT_NAME_UNIQUE_INDEX)
    ) {
      throw ApiErrors.PRODUCT_ALREADY_EXISTS(fields.name);
    }
    if (
      typeof fields.supplier_id === "string" &&
      isForeignKeyViolationOf(error, PRODUCT_SUPPLIER_FOREIGN_KEY)
    ) {
      throw ApiErrors.SUPPLIER_NOT_FOUND(fields.supplier_id);
    }
    throw error;
  }
}

/** Absent fields are left alone; an explicit null (supplier_id only) is kept. */
function presentFields(fields: ProductChanges): Partial<Product> {
  return Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined),
  ) as Partial<Product>;
}

/**
 * `suppliers` has no row-level security, so the FK alone would accept another
 * tenant's supplier. An absent or null id (null unlinks) needs no check.
 */
async function assertOwnSupplier(
  manager: EntityManager,
  supplierId: string | null | undefined,
  user: User,
): Promise<void> {
  if (supplierId === undefined || supplierId === null) return;
  const isOwn = await manager.exists(Supplier, {
    where: { id: supplierId, user_id: user.id },
  });
  if (!isOwn) throw ApiErrors.SUPPLIER_NOT_FOUND(supplierId);
}

/**
 * Linking a product to a supplier is part of the `suppliers` plan feature. Only a new
 * link is checked: a form that resends the supplier the product already has, or
 * unlinks it with null, must keep working after a downgrade.
 */
async function assertCanLinkSupplier(
  manager: EntityManager,
  supplierId: string | null | undefined,
  currentSupplierId: string | null | undefined,
  user: User,
): Promise<void> {
  if (supplierId === undefined || supplierId === null) return;
  if (supplierId === currentSupplierId) return;
  await assertPlanFeature(manager, user.id, "suppliers");
}

@Injectable()
export class ProductsService {
  constructor(
    @InjectRepository(Product)
    private productsRepository: Repository<Product>,
    private subscriptionService: SubscriptionService,
  ) {}

  /**
   * The quota check and the insert commit together. The transaction takes only
   * the tenant's product-quota advisory lock, so it cannot deadlock with order
   * or receipt transactions that hold other tenant locks.
   */
  async create(
    createProductDto: CreateProductDto,
    user: User,
  ): Promise<Product> {
    return rejectingWriteConflicts(createProductDto, () =>
      this.productsRepository.manager.transaction((manager) =>
        this.insertWithinQuota(manager, createProductDto, user),
      ),
    );
  }

  /**
   * A repeated Idempotency-Key replays the first create instead of adding a
   * duplicate. The key lock comes before the product-quota lock (as for order
   * create), so a replay still succeeds once the plan limit is reached.
   */
  async createWithIdempotencyKey(
    createProductDto: CreateProductDto,
    user: User,
    idempotencyKey: string,
  ): Promise<IdempotentCreateResult<Product>> {
    const result = await rejectingWriteConflicts(createProductDto, () =>
      this.productsRepository.manager.transaction((manager) =>
        createIdempotently(
          manager,
          {
            scope: "product",
            key: idempotencyKey,
            userId: user.id,
            payload: createProductDto,
          },
          () => this.insertWithinQuota(manager, createProductDto, user),
        ),
      ),
    );
    // Keys saved by the preceding image can still replay for 24 hours.
    if (result.replayed && result.data.kind === undefined) {
      return { replayed: true, data: { ...result.data, kind: "goods" } };
    }
    return result;
  }

  private async insertWithinQuota(
    manager: EntityManager,
    createProductDto: CreateProductDto,
    user: User,
  ): Promise<Product> {
    const kind = createProductDto.kind ?? "goods";
    if (kind === "service" && createProductDto.supplier_id !== undefined) {
      throw ApiErrors.VALIDATION_ERROR(
        "supplier_id",
        "Services cannot have a supplier",
      );
    }
    await assertCanLinkSupplier(
      manager,
      createProductDto.supplier_id,
      undefined,
      user,
    );
    await assertOwnSupplier(manager, createProductDto.supplier_id, user);
    await this.subscriptionService.assertCanCreateProductInTx(manager, user.id);
    const product = manager.create(Product, {
      ...createProductDto,
      kind,
      ...(kind === "service" && { quantity: 0, purchase_price_cents: 0 }),
      user_id: user.id,
    });
    return manager.save(product);
  }

  async findAll(
    pagination: ProductListDto,
    user: User,
  ): Promise<PaginatedResponse<Product>> {
    const {
      offset = 0,
      limit = 10,
      search,
      sortBy,
      sortOrder = SortOrder.DESC,
    } = pagination;

    const queryBuilder = this.productsRepository
      .createQueryBuilder("product")
      .where("product.user_id = :userId", { userId: user.id });

    if (pagination.kind) {
      queryBuilder.andWhere("product.kind = :kind", { kind: pagination.kind });
    }
    if (search && search.trim()) {
      queryBuilder.andWhere("product.name ILIKE :search", {
        search: containsPattern(search),
      });
    }

    const sortColumn = pickSortColumn(
      PRODUCT_SORTABLE_COLUMNS,
      sortBy,
      "product.created_at",
    );
    const direction = sortOrder === SortOrder.ASC ? "ASC" : "DESC";
    queryBuilder.orderBy(sortColumn, direction);

    const [data, total] = await queryBuilder
      .skip(offset)
      .take(limit)
      .getManyAndCount();

    return { data, total, offset, limit };
  }

  async findOne(id: string, user: User): Promise<Product> {
    const product = await this.productsRepository.findOne({
      where: { id, user_id: user.id },
    });
    if (!product) {
      throw ApiErrors.PRODUCT_NOT_FOUND(id);
    }
    return product;
  }

  /**
   * Writes only the columns present in the body in one conditional UPDATE, so a
   * stale form cannot replay a full entity over stock changed by orders. A sent
   * quantity applies only while the stored stock still equals expectedQuantity;
   * an UPDATE parked behind an order's row lock re-checks after that commit.
   */
  async update(
    id: string,
    updateProductDto: UpdateProductDto,
    user: User,
  ): Promise<Product> {
    const { kind, expectedQuantity, supplierId, purchasePrice, ...fields } =
      updateProductDto;
    if (kind !== undefined) {
      throw ApiErrors.VALIDATION_ERROR("kind", "Product kind is immutable");
    }
    assertNoNullForRequiredFields(fields, CLEARABLE_FIELDS);
    assertStockPrecondition(fields.quantity, expectedQuantity);
    const changes = presentFields(fields);
    const hasChanges = Object.keys(changes).length > 0;
    const manager = this.productsRepository.manager;
    const goodsFields = [
      "quantity",
      "purchase_price_cents",
      "supplier_id",
    ] as const;
    const goodsField =
      goodsFields.find((field) => fields[field] !== undefined) ??
      (supplierId !== undefined ? "supplierId" : undefined) ??
      (purchasePrice !== undefined ? "purchasePrice" : undefined);
    if (goodsField || !hasChanges) {
      const current = await this.findOne(id, user);
      if (goodsField && current.kind === "service") {
        throw ApiErrors.VALIDATION_ERROR(
          goodsField,
          "Services have no stock, purchase cost or supplier",
        );
      }
      if (!hasChanges) return current;
      await assertCanLinkSupplier(
        manager,
        fields.supplier_id,
        current.supplier_id,
        user,
      );
    }
    await assertOwnSupplier(manager, fields.supplier_id, user);

    const query = this.productsRepository
      .createQueryBuilder()
      .update(Product)
      .set(changes)
      .where("id = :id", { id })
      .andWhere("user_id = :userId", { userId: user.id })
      .andWhere("deleted_at IS NULL");
    if (goodsField) query.andWhere("kind = :kind", { kind: "goods" });
    if (expectedQuantity !== undefined) {
      query.andWhere("quantity = :expectedQuantity", { expectedQuantity });
    }
    const { affected } = await rejectingWriteConflicts(fields, () =>
      query.execute(),
    );
    if (!affected) {
      // A missing or soft-deleted row is a 404; an existing one lost the race.
      await this.findOne(id, user);
      throw ApiErrors.PRODUCT_QUANTITY_CONFLICT(id);
    }
    return this.findOne(id, user);
  }

  async remove(id: string, user: User): Promise<void> {
    await this.findOne(id, user);
    await this.productsRepository.softDelete({ id, user_id: user.id });
  }

  async removeBulk(
    ids: string[],
    user: User,
  ): Promise<{ deleted: number; skipped: string[] }> {
    const skipped: string[] = [];
    let deleted = 0;

    for (const id of ids) {
      try {
        await this.remove(id, user);
        deleted++;
      } catch {
        skipped.push(id);
      }
    }

    return { deleted, skipped };
  }

  /**
   * Total worth of everything in stock for a user — at both cost and retail
   * price. Soft-deleted products are excluded automatically by TypeORM.
   * All products share one currency (UAH), so a single total is returned.
   */
  async getInventoryValue(user: User): Promise<InventoryValueDto> {
    await this.subscriptionService.assertFeature(user.id, "stockInsights");
    // Both factors are int4, and so is their product: widen before multiplying.
    // SUM(bigint) is numeric, which pg returns as a string; Number() keeps the
    // JSON a plain number (exact up to 2^53 cents, about 90 trillion UAH).
    const raw = await this.productsRepository
      .createQueryBuilder("product")
      .select(
        "COALESCE(SUM(product.quantity::bigint * product.purchase_price_cents), 0)",
        "purchaseValueCents",
      )
      .addSelect(
        "COALESCE(SUM(product.quantity::bigint * product.sale_price_cents), 0)",
        "saleValueCents",
      )
      .addSelect("COALESCE(SUM(product.quantity), 0)", "totalUnits")
      .addSelect("COUNT(*)", "productCount")
      .where("product.user_id = :userId", { userId: user.id })
      .andWhere("product.kind = :kind", { kind: "goods" })
      .getRawOne<{
        purchaseValueCents: string;
        saleValueCents: string;
        totalUnits: string;
        productCount: string;
      }>();

    return {
      currency: Currency.UAH,
      purchaseValueCents: Number(raw?.purchaseValueCents ?? 0),
      saleValueCents: Number(raw?.saleValueCents ?? 0),
      totalUnits: Number(raw?.totalUnits ?? 0),
      productCount: Number(raw?.productCount ?? 0),
    };
  }

  async getLowStockProducts(
    user: User,
    threshold: number = 10,
    limit: number = 50,
  ): Promise<Product[]> {
    await this.subscriptionService.assertFeature(user.id, "stockInsights");
    return this.productsRepository
      .createQueryBuilder("product")
      .where("product.user_id = :userId", { userId: user.id })
      .andWhere("product.kind = :kind", { kind: "goods" })
      .andWhere("product.quantity < :threshold", { threshold })
      .orderBy("product.quantity", "ASC")
      .take(Math.min(limit, 100))
      .getMany();
  }
}
