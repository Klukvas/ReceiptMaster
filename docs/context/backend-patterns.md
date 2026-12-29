# Backend Patterns & Architecture

**Last Updated:** 2026-12-30

This document describes how the ReceiptMaster backend is structured, the patterns used, and how to build new features.

## Stack Overview

- **Framework:** NestJS 10
- **Database:** PostgreSQL 15+ with TypeORM 0.3
- **Auth:** Passport + JWT (RS256 keyset)
- **Job Queue:** BullMQ + ioredis
- **Validation:** class-validator, class-transformer, Zod (env)
- **API Docs:** Swagger/OpenAPI on `/api/v1/docs`
- **Node:** 20 LTS
- **Package Manager:** Yarn (monorepo workspaces). The root `yarn.lock` is authoritative; `backend/yarn.lock` and `frontend/yarn.lock` are byte-for-byte copies of it so each package's Docker build can run `yarn install --frozen-lockfile` — after any dependency change copy the root lock over both (CI fails on drift). `yarn lint` only checks; `yarn lint:fix` applies fixes.

Entry points:
- `backend/src/main.ts` — bootstraps NestJS, configures global pipes/CORS/Swagger
- `backend/src/app.module.ts` — root module, imports all feature modules, registers global guards/interceptors/filters
- `backend/src/config/` — env validation (Zod), database config, TypeORM ORM config, migrations

## Standard NestJS Module Anatomy

A feature module has this structure. Here's **orders** as the canonical example:

```
backend/src/modules/orders/
├── orders.module.ts        # DI container — imports entities, registers service/controller
├── orders.controller.ts    # HTTP routes — parse input, call service, return response
├── orders.service.ts       # Business logic — validates, queries DB, fires events
├── orders-dashboard.service.ts  # Read-only cached dashboard aggregates (raw SQL)
├── idempotency-cleanup.service.ts  # Supporting service — called by scheduler
├── dto/                    # Request/Response DTOs — validate input shape, document API
│   ├── create-order.dto.ts
│   ├── update-order.dto.ts
│   └── dashboard-response.dto.ts
└── entities/               # TypeORM entities — database schema, relations, indexes
    ├── order.entity.ts
    ├── order-item.entity.ts
    └── idempotency-key.entity.ts
```

### 1. Module Registration (`orders.module.ts`)

```typescript
@Module({
  imports: [
    TypeOrmModule.forFeature([Order, OrderItem, IdempotencyKey, Product, Recipient]),
    ReceiptsModule,     // Cross-module dependency
    SubscriptionModule,
  ],
  controllers: [OrdersController],
  providers: [OrdersService, OrdersDashboardService, IdempotencyCleanupService],
  exports: [OrdersService],  // Let other modules inject OrdersService
})
export class OrdersModule {}
```

**Key points:**
- `TypeOrmModule.forFeature([...])` registers repositories (injected as `Repository<Entity>`)
- Import other modules for cross-module service injection
- Export your main service so other modules can use it

### 2. Controller — Define Routes

File: `backend/src/modules/orders/orders.controller.ts`

```typescript
@ApiTags("orders")
@ApiBearerAuth("bearer")
@Controller("orders")
@UseGuards(JwtAuthGuard)  // Protect all routes; use @Public() decorator to opt-out (not in this project)
export class OrdersController {
  constructor(private readonly ordersService: OrdersService) {}

  @Post()
  @ApiOperation({ summary: "Create order" })
  @ApiResponse({ status: 201, description: "...", type: Order })
  @ApiHeader({
    name: "Idempotency-Key",
    description: "Idempotency key (valid 24h)",
    required: false,
  })
  async create(
    @Body() createOrderDto: CreateOrderDto,    // Auto-validated by global ValidationPipe
    @Request() req: { user: User },            // Populated by JwtAuthGuard (Passport)
    @Headers("idempotency-key") idempotencyKey: string | undefined,
    @Res() res: Response,
  ): Promise<Response> {
    const result = await this.ordersService.create(
      createOrderDto,
      req.user,
      idempotencyKey,
    );
    if (result.isFromCache) {
      res.setHeader("X-Idempotency-Replayed", "true");
    }
    return res.status(result.statusCode).json(result.data);
  }

  @Get()
  @ApiQuery({ name: "status", required: false })
  @ApiQuery({ name: "minAmount", required: false })
  async findAll(
    @Query() paginationDto: PaginationDto,  // { limit: 10, offset: 0, sort?: string }
    @Query() dateRange: DateRangeDto,       // { startDate?: string, endDate?: string }
    @Request() req: { user: User },
    @Query("status") status?: OrderStatus,  // Enum queries
  ): Promise<PaginatedResponse<Order>> {
    // Service handles multi-tenant scoping automatically
    return this.ordersService.findAll(paginationDto, req.user, status, ...);
  }

  @Patch(":id")
  @ApiResponse({ status: 400, description: "Cannot update order" })
  async update(
    @Param("id") id: string,
    @Body() updateOrderDto: UpdateOrderDto,
    @Request() req: { user: User },
  ) {
    return this.ordersService.update(id, updateOrderDto, req.user);
  }
}
```

**Conventions:**
- Route summary and responses in `@ApiOperation` + `@ApiResponse`
- Use `@Request() req: { user: User }` to get the authenticated user (populated by middleware)
- Input DTOs are validated by the global `ValidationPipe` — class-validator decorators on DTO properties
- Always pass `req.user` to service methods; multi-tenancy is enforced in the service layer

### 3. Service — Business Logic & Queries

File: `backend/src/modules/orders/orders.service.ts` (excerpt)

```typescript
@Injectable()
export class OrdersService {
  constructor(
    @InjectRepository(Order)
    private ordersRepository: Repository<Order>,
    @InjectRepository(OrderItem)
    private orderItemsRepository: Repository<OrderItem>,
    @InjectDataSource()
    private dataSource: DataSource,
    private receiptsService: ReceiptsService,
    private subscriptionService: SubscriptionService,
  ) {}

  // Validate input, check subscription limits, acquire advisory lock for idempotency
  async create(
    createOrderDto: CreateOrderDto,
    user: User,
    idempotencyKey?: string,
  ): Promise<IdempotencyResponse> {
    const result = await this.dataSource.transaction(async (manager) => {
      // Prevent race conditions on duplicate create requests
      if (idempotencyKey) {
        await manager.query(
          `SELECT pg_advisory_xact_lock(hashtext($1))`,
          [idempotencyKey],
        );
        // Check if key already exists in this transaction
        const cachedResponse = await this.getIdempotentResponse(...);
        if (cachedResponse) {
          return { statusCode: 200, data: cachedResponse, isFromCache: true };
        }
      }

      // Serialize per-user quota checks after idempotency replay
      await this.subscriptionService.assertCanCreateOrderInTx(manager, user.id);

      // Create order + order items in one transaction
      const order = manager.create(Order, {
        user_id: user.id,
        recipient_id: createOrderDto.recipient_id,
        ...
      });
      await manager.save(order);

      const items = createOrderDto.items.map((item) =>
        manager.create(OrderItem, {
          order_id: order.id,
          product_id: item.product_id,
          ...
        }),
      );
      await manager.save(items);

      // Cache idempotency response
      if (idempotencyKey) {
        await manager.save(IdempotencyKey, {
          idempotency_key: idempotencyKey,
          order_id: order.id,
          response_data: order,
          created_at: new Date(Date.now() + 24 * 3600 * 1000),  // 24h TTL
        });
      }

      return { statusCode: 201, data: order, isFromCache: false };
    });

    // Invalidate dashboard cache after modification
    await this.invalidateDashboardCache(user.id);

    return result;
  }

  async findAll(
    paginationDto: PaginationDto,
    user: User,
    status?: OrderStatus,
    filters?: OrderFilters,
  ): Promise<PaginatedResponse<Order>> {
    // Start with multi-tenant query (post-guard tenant context + RLS enforce user_id)
    let query = this.ordersRepository
      .createQueryBuilder("order")
      .where("order.user_id = :userId", { userId: user.id })
      .leftJoinAndSelect("order.recipient", "recipient")
      .leftJoinAndSelect("order.items", "items")
      .leftJoinAndSelect("items.product", "product");

    // Apply optional filters
    if (status) {
      query = query.andWhere("order.status = :status", { status });
    }
    if (filters?.startDate) {
      query = query.andWhere("order.created_at >= :startDate", {
        startDate: filters.startDate,
      });
    }
    // ... more filters

    // Sorting with allowlist to prevent injection
    const sortableColumns: Record<string, string> = {
      created_at: "order.created_at",
      total_cents: "order.total_cents",
      status: "order.status",
    };
    if (paginationDto.sort && sortableColumns[paginationDto.sort]) {
      query = query.orderBy(
        sortableColumns[paginationDto.sort],
        paginationDto.sortOrder === "ASC" ? "ASC" : "DESC",
      );
    }

    // Pagination
    query = query
      .skip(paginationDto.offset || 0)
      .take(paginationDto.limit || 10);

    const [data, total] = await query.getManyAndCount();

    return {
      data,
      meta: { total, page: 0, limit: paginationDto.limit || 10 },
    };
  }

  // Every order write drops the tenant's cached dashboard entries (all key versions)
  private async invalidateDashboardCache(userId: string): Promise<void> {
    await this.cacheService.delByPattern(dashboardCachePattern(userId));
  }
}
```

Dashboard reads are a separate provider: `orders-dashboard.service.ts` (`OrdersDashboardService`,
injected with only `DataSource` + `CacheService`) holds the eight cached `get*` aggregates the
`/orders/dashboard/*` routes call, each wrapped in its private `cachedDashboard(key, fn)` with keys
from `dashboard-cache.ts` and profit SQL from `dashboard-profit.ts`. It never writes; invalidation
stays with the writers (`OrdersService` above, and `TelegramService` for bot-created orders).

**Conventions:**
- Inject repositories via `@InjectRepository(Entity)` and the `DataSource` for transactions
- Inject other services (cross-module) via constructor
- Always accept `user: User` and filter queries by `user.id` (multi-tenancy)
- Use TypeORM's `transaction()` for atomic operations (idempotency keys, ledger updates, etc.)
- Replay an existing idempotency response before quota checks; serialize monthly order quotas with a per-user advisory transaction lock even when no subscription row exists
- Lock live orders before stock changes; acquire affected order/product locks in deterministic ID order
- Reject duplicate products and mixed currencies on create/update; persist the old/new product union on item replacement
- Soft deletion must be explicit in raw SQL aggregates (`o.deleted_at IS NULL`), since ORM defaults do not apply to raw queries
- Use `.createQueryBuilder()` for complex queries; load relations with `leftJoinAndSelect`
- Use allowlist (e.g., `ORDER_SORTABLE_COLUMNS`) for sort column names to prevent SQL injection
- Cache expensive queries, invalidate on write (read side in `OrdersDashboardService`, invalidation in the writing service)
- A check-then-insert on a unique column (register by email) still needs the unique index to decide
  the race: catch `isUniqueViolationOf` / `isUniqueViolationOnColumn` (`common/utils/unique-violation.util.ts`,
  SQLSTATE 23505) around the insert and throw the same `ApiErrors` the pre-check throws — see
  `UsersService.register`
- Throw `ApiErrorResponse` from `common/errors/ApiError` — the global filter catches and returns it (an optional 4th constructor argument `details` is spread into the body, e.g. `DOCUMENT_REQUISITES_MISSING` adds `fields`/`warnings`)
- Never `save()` a whole entity loaded without a lock: write only the changed columns with a
  conditional `UPDATE` (QueryBuilder sets `updated_at`), and make counters such as product stock a
  precondition (`AND quantity = :expectedQuantity`, 409 on mismatch) — see `ProductsService.update`
- Check a quota and insert in **one** transaction, after taking the tenant's quota lock
- Idempotent creates go through `common/idempotency/idempotent-create.ts` (`createIdempotently`,
  used by `POST /products`, `POST /recipients` and `POST /suppliers`; orders keep their own older implementation).
  Inside the caller's transaction and before any other lock it validates the key (1–255 visible
  ASCII, else 400 `VALIDATION_ERROR`), takes `pg_advisory_xact_lock(hashtext(scopedKey))`, replays an
  unexpired `idempotency_keys` row for (scoped key, user) or deletes an expired one, runs the create
  and stores its JSON response with `status_code` 201 and a 24-hour `expires_at` (`order_id` NULL).
  The caller passes the request body as `payload`; its SHA-256 over key-sorted JSON
  (`payloadFingerprint`) is stored in the nullable `idempotency_keys.payload_hash` (migration
  `AddIdempotencyPayloadHash1792800000000`), and a replay whose fingerprint differs throws 422
  `IDEMPOTENCY_KEY_REUSED` (`ApiErrors.IDEMPOTENCY_KEY_REUSED`). A row with NULL `payload_hash`
  (written before the column existed) replays unchecked. `scopedKey` is `<scope>:` + SHA-256 hex of the client key: it
  fits `varchar(255)` for every accepted key and never equals an order key, which is stored raw in
  the same `(key, user_id)`-unique column. The controller sets `X-Idempotency-Replayed: true` on a
  replay (`@Res({ passthrough: true })`, so interceptors still see the body); without the header the
  original create path runs unchanged. Guarantee: within 24 h, retries with one key — concurrent
  ones too — create at most one entity and get the first response. Not covered: a failed create
  stores nothing (a retry runs it again), and the client must keep its key (the onboarding keeps it only in memory)

#### Tenant advisory locks and lock ordering

Transaction-scoped (`pg_advisory_xact_lock`) keys in use:

| Key | Taken by | Serializes |
|---|---|---|
| `hashtext(idempotencyKey)` | `OrdersService.create` with an `Idempotency-Key` | replay of one key (key-scoped, not a tenant lock) |
| `hashtext('product:' \|\| sha256(key))` / `hashtext('recipient:' \|\| sha256(key))` / `hashtext('supplier:' \|\| sha256(key))` | `createIdempotently` (`POST /products`, `POST /recipients`, `POST /suppliers` with an `Idempotency-Key`) | replay of one key (key-scoped, not a tenant lock) |
| `(hashtext('order-monthly-quota'), hashtext(userId))` | `SubscriptionService.assertCanCreateOrderInTx` | monthly order quota |
| `(hashtext('product-quota'), hashtext(userId))` | `SubscriptionService.assertCanCreateProductInTx` (product create) | product quota |
| `hashtextextended(userId, 1)` | receipt generation/promotion, document-config writes, order cancel, batch order delete | receipts and document configuration |
| `hashtextextended(userId, 2)` | document storage cleanup | storage sweeps |

Migrations additionally hold a session-level `pg_advisory_lock` (`common/services/migration.service.ts`).

**Ordering rule** (prevents lock-order deadlocks): a transaction takes at most one tenant advisory
lock, and takes it first; row locks follow in ascending id order (`ORDER BY id … FOR UPDATE`). The
only combinations of advisory locks in use start with an idempotency key lock, which is not a tenant
lock and is always taken first: order create with a key takes key lock → order-quota lock → product
rows; product create with a key takes key lock → `product-quota`; recipient create with a key takes
only its key lock. Product create takes `product-quota` (never `hashtextextended(userId, 1)`); a
product update takes no advisory lock and at most its own row lock. Order cancel takes `hashtextextended(userId, 1)` → order row → the order's receipt rows (id
order) → logo asset rows, the same tenant → order → receipt order as generation and promotion.
`deleteBatch` takes `hashtextextended(userId, 1)` first (`lockTenantDocuments`), then the order rows
in id order, then revokes their receipts' links: it locks several orders and then receipts, the
order retention eviction (under the same tenant lock) works in, so without the lock the two could deadlock.
Confirm, `approveBatch` (id order), edit and single delete take order row locks without a tenant lock;
manual void and repair start at the order row too — none of them takes the tenant lock after a row
lock.

### 4. DTO — Input/Output Validation

File: `backend/src/modules/orders/dto/create-order.dto.ts`

```typescript
import { Type } from "class-transformer";
import {
  IsUUID,
  IsArray,
  ValidateNested,
  IsInt,
  Min,
} from "class-validator";
import { ApiProperty } from "@nestjs/swagger";

export class OrderItemDto {
  @ApiProperty({ description: "Product UUID" })
  @IsUUID()
  product_id: string;

  @ApiProperty({ description: "Quantity" })
  @IsInt()
  @Min(1)
  quantity: number;

  @ApiProperty({ description: "Unit price in cents" })
  @IsInt()
  @Min(0)
  unit_price_cents: number;
}

export class CreateOrderDto {
  @ApiProperty({ description: "Recipient UUID" })
  @IsUUID()
  recipient_id: string;

  @ApiProperty({ type: [OrderItemDto], description: "Order line items" })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => OrderItemDto)
  items: OrderItemDto[];
}
```

**Conventions:**
- One DTO per request/response shape
- Use class-validator decorators (`@IsUUID()`, `@IsInt()`, etc.) to validate shape and constraints
- Use `@Type()` from class-transformer to cast types (e.g., string ID to UUID)
- Use `@ApiProperty()` to document request/response in Swagger
- The global `ValidationPipe` runs automatically on all controller inputs, after
  `RejectUnsafeInputPipe` (`common/pipes/reject-unsafe-input.pipe.ts`, registered first in `main.ts`
  and `test/helpers/test-app.ts`): it walks every body, query and route parameter iteratively and
  answers 400 `VALIDATION_ERROR` for a NUL character in a string or key (Postgres text cannot hold
  it) or nesting deeper than `MAX_INPUT_DEPTH` (32; the ValidationPipe's recursive
  `stripProtoKeys` overflowed the stack on a few thousand levels). Integer columns get `@IsInt()`
  (not `@IsNumber()`) and `@Max(MAX_INT4)`, so a fraction or an overflow is a 400, never a 500
- Zod-validated bodies (`@Body() body: unknown`) are invisible to Swagger: register the schema in `src/openapi/api-components.ts` and document the route with `src/openapi/api-docs.decorators.ts` (`ApiJsonBody`, `ApiDocumentDraftBody` for the JSON/multipart draft envelope, `ApiDataResponse`, `ApiFailureResponses` for the shared `{ error, errorCode }` body)

### 5. Entity — Database Schema

File: `backend/src/modules/orders/entities/order.entity.ts`

```typescript
import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  DeleteDateColumn,
  ManyToOne,
  OneToMany,
  JoinColumn,
  Index,
} from "typeorm";
import { ApiProperty, ApiHideProperty } from "@nestjs/swagger";

export enum OrderStatus {
  DRAFT = "draft",
  CONFIRMED = "confirmed",
  CANCELLED = "cancelled",
}

@Entity("orders")
@Index(["recipient_id"])                    // Query filter
@Index(["created_at"])                      // Time-range queries
@Index(["user_id", "status"])               // Multi-tenant scoping
@Index(["user_id", "created_at"])           // Listing by date
export class Order {
  @ApiProperty()
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @ApiHideProperty()
  @Column({ type: "uuid" })
  user_id: string;

  @ApiHideProperty()
  @ManyToOne(() => User, (user) => user.orders)
  @JoinColumn({ name: "user_id" })
  user: User;

  @ApiProperty()
  @Column({ type: "uuid" })
  recipient_id: string;

  @ApiProperty()
  @ManyToOne(() => Recipient, (recipient) => recipient.orders)
  @JoinColumn({ name: "recipient_id" })
  recipient: Recipient;

  @ApiProperty()
  @Column({ type: "enum", enum: OrderStatus, default: OrderStatus.DRAFT })
  status: OrderStatus;

  @ApiProperty()
  @Column({ type: "integer" })  // in cents
  subtotal_cents: number;

  @ApiProperty()
  @Column({ type: "integer" })  // in cents
  total_cents: number;

  @ApiProperty()
  @Column({ type: "varchar", length: 3 })  // e.g., "EUR"
  currency: string;

  @ApiProperty()
  @OneToMany(() => OrderItem, (item) => item.order, { cascade: true })
  items: OrderItem[];

  @ApiProperty()
  @OneToMany(() => Receipt, (receipt) => receipt.order)
  receipts: Receipt[];

  @ApiProperty()
  @CreateDateColumn()
  created_at: Date;

  @ApiProperty()
  @UpdateDateColumn()
  updated_at: Date;

  @ApiProperty({ required: false })
  @DeleteDateColumn()  // Soft delete
  deleted_at?: Date;
}
```

**Conventions:**
- Columns storing money as integers in cents (no float precision issues)
- Always include `user_id` foreign key for multi-tenant queries
- Add indexes on filter/join/sort columns (scan the queries first)
- Use soft delete (`@DeleteDateColumn()`) for audit trails
- Use `cascade: true` for dependent entities (OrderItem cascades on Order delete)
- Use `@ApiProperty()` / `@ApiHideProperty()` to document Swagger schema

---

## Common Layer — Shared Infrastructure

### Guards (Authentication & Authorization)

File: `backend/src/modules/users/guards/jwt-auth.guard.ts`

```typescript
@Injectable()
export class JwtAuthGuard extends AuthGuard("jwt") {}
```

This guard wraps Passport's JWT strategy. Applied to controllers:

```typescript
@UseGuards(JwtAuthGuard)  // All routes in this controller need a valid JWT
export class OrdersController { ... }
```

**JWT Strategy:** Reads Authorization header, validates signature and expiry, then loads the user
(one query) and populates `req.user`. 401 `UNAUTHORIZED` when the subject is not a uuid, the user
is missing or inactive, or the token is **revoked**.

File: `backend/src/modules/users/strategies/jwt.strategy.ts` (standard Passport pattern)

**Revocable access tokens (`users.token_version`).** Access JWTs live `JWT_EXPIRES_IN` (24 h), so
they are made revocable by a version: every token carries `tv`, the user's `token_version` when it
was signed (`accessTokenClaims` in `users/access-token.ts`; login, register, refresh rotation and
change-password all sign through `UsersService.signAccessToken`). `findAccessTokenOwner` loads the
user and compares `(payload.tv ?? 0)` with the column in the same query; a mismatch is the same 401
as an invalid token. Tokens from before the claim existed count as 0, so they stayed valid across
the deploy. `bumpTokenVersion(manager, userId)` adds 1 in SQL (`"token_version" + 1 … RETURNING`,
never read-modify-write, `updatedAt` untouched) and runs on **logout** (before revoking the refresh
token, users row first) and on **password change** (same transaction as the password update and the
refresh-token revocation, after which a fresh pair is issued to the caller). The column is
`select: false` and `@ApiHideProperty`: the strategy reads it as a raw column beside the entity, so
`req.user` and profile responses never carry it; login and rotation select it explicitly. The
receipts WebSocket gateway (`receipts.gateway.ts`) calls the same `findAccessTokenOwner` once per
connection (so `ReceiptsModule` registers `User` in `TypeOrmModule.forFeature`). Migration
`1794000000000-UserTokenVersion`; `rm_app` writes it through the table-level `UPDATE` grant.

Before every receipt event, the gateway fetches the room's sockets and rechecks the account's
current token version, disconnecting stale sockets before delivery. If either the socket lookup
or the database recheck fails, it logs the error and suppresses that event (including completed
payloads with a PDF URL). Sends remain serialized per user; a suppressed event resolves normally
so later events can recheck and resume delivery in order. There is no replay of suppressed events;
the frontend's HTTP refetch/polling remains the source of truth.

**Related files:**
- `backend/src/modules/users/access-token.ts` — access-token claims, the version check
  (`findAccessTokenOwner`, `isCurrentTokenVersion`) and the atomic `bumpTokenVersion`
- `backend/src/modules/users/users.service.ts` — `register()`, `login()`, `refreshToken()`,
  `revokeRefreshToken()` (logout), `changePassword()` (returns the caller's new pair).
  Refresh rotation is atomic: inside `refreshTokenRepository.manager.transaction` it finds the token
  by hash, locks the owner `FOR NO KEY UPDATE` (serializes one user's rotations and password
  changes; lock order users → refresh_tokens, shared with `changePassword`), redeems with a conditional QueryBuilder
  `UPDATE … WHERE id AND revoked = false AND expires_at > now RETURNING id` (read the rows from
  `UpdateResult.raw`; `manager.query` would return the driver's `[rows, count]` tuple), then
  `issueRefreshToken(manager, userId, familyId)` inserts the successor in the same transaction. The
  transaction returns a `RefreshOutcome` (`rotated | rejected | replayed`) and the 401 is thrown after
  commit, so a replay's family revocation is not rolled back. `refresh_tokens` has no RLS and refresh
  runs without tenant context
- `backend/src/modules/users/refresh-tokens.ts` — token hashing (SHA-256), lookup with the
  plaintext fallback for pre-hashing rows, redemption, family revocation, the 30 s replay grace
- `backend/src/config/trusted-proxy.ts` — `trustReverseProxy(app)` (`trust proxy` = 1 hop, the
  frontend nginx), called from `main.ts`; per-IP throttles depend on it, and on that nginx restoring
  the client address from Cloudflare (`set_real_ip_from` + `CF-Connecting-IP` in `frontend/nginx.conf`)
- `backend/src/config/env.schema.ts` — `JWT_SECRET`, `JWT_EXPIRES_IN`
- `backend/src/common/guards/user-throttler.guard.ts` — `UserThrottlerGuard`, a `ThrottlerGuard`
  that counts per signed-in user id (`user:<id>`, falling back to `req.ip`) instead of per address,
  and answers `429 { error, errorCode: "RATE_LIMITED", retryAfterSeconds }` (plus the library's
  `Retry-After`). Use it after `JwtAuthGuard` on expensive authenticated routes with
  `@UseGuards(UserThrottlerGuard) @Throttle({ default: { ttl, limit } })`; the counter key includes
  the handler, so each route has its own budget, unless the route carries `@ThrottleBucket("name")`: all routes with the same bucket name share one counter. The default in-memory storage is per process
  (single server today). In use on the document issuing routes (20/min in ONE bucket, `document-issue`: the three `/receipt*` routes, `/documents` and `/:id/regenerate`, via the `IssueThrottle()` decorator), `POST /receipts/test-preview` (10/min), `POST /receipts/preview` (30/min, a live preview re-renders as the form changes) and `PUT /settings/signoff/:kind` (10/min), all answering `429 RATE_LIMITED`.
  `receipts-throttle.http.spec.ts` shows the pattern with the real guard stack.

### Middleware (Request Context)

#### RequestIdMiddleware

Auto-generates `req.requestId` for logging and tracing. Applied globally.

#### Tenant context after authentication

`common/tenancy/tenant.interceptor.ts` is registered before the audit interceptor. Guards
populate `req.user` first, then the interceptor subscribes to the request handler inside
`runWithTenant(user.id, ...)`. Middleware cannot establish this context before JWT guards run.

`common/tenancy/tenant-context.ts` stores either a validated UUID tenant or a validated public
receipt token in AsyncLocalStorage. Receipt workers (including exhausted-failure callbacks) and
Telegram owner entry points establish their own tenant context explicitly.

#### Connection-level RLS enforcement

`common/tenancy/tenant-data-source.ts` decorates each TypeORM QueryRunner. Every contextual
query, including SELECT and raw SQL, installs parameterized transaction-local
`app.current_user_id` and `app.public_receipt_token` values on the same connection executing it.
Ordinary contextual queries use a short BEGIN/COMMIT transaction; existing service transactions
retain their atomic boundary and savepoints. Queries on a runner are serialized, transaction
context changes are rejected, and failures roll back without leaking settings through the pool.
Failed explicit transaction-control commands and uncertain COMMIT outcomes discard the physical
connection; rollback/cleanup failures preserve the original operation error.
Streaming queries fail closed until a tenant-aware streaming implementation exists.

Telegram update-id storage is provisioned by migration, with no runtime table DDL. Rollback keeps
the legacy `tg_updates` table and its idempotency history.

The earlier pre-auth TenantMiddleware and write-only TenantContextSubscriber are not registered.
Service predicates still filter by `user_id`; PostgreSQL RLS supplies a second boundary.

RLS requires a runtime database role that is neither a table owner, superuser nor BYPASSRLS.
The application does not provision or change production roles. `backend/db/roles/` holds the
operator scripts and rollout runbook for `rm_owner` (migrations), `rm_app` (runtime) and `rm_backup`
(S3 dumps). Run the release migrations through the gate's `migrate` service, and set
`AUTO_RUN_MIGRATIONS=false` for the restricted runtime role.
The switch parses the literal strings `true` and `false`; a typo fails startup validation.
Tests use a disposable PostgreSQL cluster with a restricted non-owner role and a single pool
connection; normal database defaults are never used by the opt-in audit suite (parameters under
*Tests* below). `test/db-roles.e2e-spec.ts` runs the production role scripts, with suite-owned role
names, and CI repeats `test/e2e` as `rm_app` on a database converted with them. Neither is
evidence of what is deployed; `scripts/deploy-production.sh` reports that from the backend's own
connection on every release. `REQUIRE_RESTRICTED_APP_ROLE` is `True`, so a release is blocked if the
app role is a superuser, has `BYPASSRLS`, can create roles or databases, or owns objects in `public`.

Cross-tenant background work needs no role of its own. The outbox, storage sweep schedule,
idempotency keys, Telegram update ids and subscriptions have no RLS and hold identifiers or billing
state; anything touching tenant rows after them enters `runWithTenant`. `supplier_products`
(legacy, no runtime reader), `user_settings`, `user_subscriptions`, `audit_logs`,
`idempotency_keys` and `refresh_tokens` are tenant-owned but rely on application scoping only, so a
foreign key into one of them is no tenant fence: logout revokes a refresh token only with
`user_id = req.user.id`. `suppliers` has row security since `SuppliersRowLevelSecurity1793900000000`
(ENABLE, not FORCE, `USING` and `WITH CHECK` on `user_id`; the migration first unlinked products
pointing at another account's supplier). `ProductsService` still checks `products.supplier_id`
against the user's own suppliers (404 `SUPPLIER_NOT_FOUND`), and a supplier deleted between that
check and the write fails `FK_products_supplier`, which maps to the same 404.

Public sharing uses SELECT-only capability policies on receipts, orders, order_items and
recipients. A token grants access to exactly its generated receipt and related graph, not the
owner's other data; it grants no writes. Revoked or void receipts are inaccessible. No public
handler enters a full owner tenant context. Sharing uses a generated-status/NULL-token conditional
update, so concurrent creators receive the same winning token and cannot restore a voided status.
PDF regeneration updates only PDF fields, fenced by generated status; finishing a delayed render
cannot restore a revoked token or overwrite a concurrent void. The receipt policy does not query orders, avoiding
recursive RLS policy evaluation.

### Interceptors (Response & Audit)

#### AuditLogInterceptor

File: `backend/src/common/interceptors/audit-log.interceptor.ts`

```typescript
@Injectable()
export class AuditLogInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    const request = context.switchToHttp().getRequest();
    const method = request.method;

    if (!AUDIT_METHODS.has(method)) {  // Only POST, PUT, PATCH, DELETE
      return next.handle();
    }

    const user = request.user;
    const entityType = context.getClass().name.replace("Controller", "").toLowerCase();
    const entityId = request.params?.id;

    return next.handle().pipe(
      tap((responseData) => {
        this.auditLogService.log({
          userId: user?.id,
          action: this.mapAction(method, context.getHandler().name),
          entityType,
          entityId: entityId || responseData?.id,
          newValues: this.sanitize(request.body),
          ipAddress: request.ip,
          requestId: request["requestId"],
        });
      }),
    );
  }
}
```

**Behavior:**
- Logs mutations (POST/PUT/PATCH/DELETE) to the `audit_log` table. `UNAUDITED_CONTROLLERS` excludes `PublicToolsController` before the interceptor reads its body or records its IP.
- Sanitizes the body recursively: passwords/tokens and counterparty/bank requisites (any key containing `iban`, `taxId`, `legalName`, `legalAddress`, `bankName`, `vatId`, `signatory`, `contractRef`, `companyAddress`, snake or camel case) are stored as `***`, so `audit_logs` shows that a field changed but not its value
- A multipart document request carries its JSON in one `payload` string field; the interceptor parses it first so the same masking applies inside (a `payload` that is not JSON is stored as `***`, never raw)
- Personal data is masked too, by where the key sits: a recipient's `name`/`email`/`phone`/`address` (the top level of a `RecipientsController` body, or any object under a `recipient`/`recipients` key), a supplier's `name`/`email`/`phone`/`address`/`contactPerson`/`notes` (the top level of a `SuppliersController` body, or under `supplier`/`suppliers`), `companyEmail`/`companyPhone`/`*swift*` and `recipientName|Email|Phone|Address` anywhere, `reason`/`completionText`/`paymentTerms`/`deliveryTerms` inside `details`, and the top-level `reason` of a void body (any `void*` handler). These personal-data keys are masked whatever the JSON type of the value (string, number, object); only `null`/absent values and booleans stay readable, so the visibility switches of a document configuration still show. A product `name` stays readable
- Password reset: the body key `token` is masked everywhere (`SECRET_KEYS`), and `PasswordResetController` has its own scope `account`, so the top-level `email` of a reset request is masked (the address typed there may not be the caller's). A completed reset is also written explicitly by `PasswordResetService` as action `PASSWORD_RESET` with the user id
- Google sign-in: the body keys `code` and `state` are masked everywhere (`SECRET_KEYS`; Google's code and our one-time code are single use but still credentials while live), `GoogleAuthController` has the scope `account`, and `GoogleAuthController.exchange` is a sign-up handler, so its `attribution` is masked like registration's. Never log the ID token, the Google email or the subject id
- Webhook calls (all of `TelegramController` and `CreemController`, i.e. `/tg/*` and `/creem/*` outside the API prefix) are recorded without a body (`newValues` empty). Matched by controller class, not by path, because Express routes are case-insensitive (`/TG/webhook` reaches the same handler)
- Runs after the handler returns (in `tap()`), so it has the response data. The change is committed
  by then, so building the entry is wrapped in try/catch: a failure is logged and the client still
  gets its success, never a 500 for a write that happened
- Body keys are client input: scope lookups use a `Map` (`PARENT_KEY_SCOPES`), not an object
  literal, so keys such as `constructor`, `toString` or `__proto__` cannot resolve to
  `Object.prototype` members (a top-level `"constructor"` key used to commit the change and then
  answer 500 with no audit row)

### Filters (Global Exception Handler)

File: `backend/src/common/filters/GlobalExceptionFilter.ts`

```typescript
@Catch()
export class GlobalExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const response = host.switchToHttp().getResponse<Response>();

    if (exception instanceof ApiErrorResponse) {
      // Our custom errors
      return response.status(exception.statusCode).json(exception.toJSON()); // includes details
    }

    if (exception instanceof HttpException) {
      // NestJS validation/auth errors
      const status = exception.getStatus();
      const exceptionResponse = exception.getResponse();
      // ... normalize to { error: string, errorCode: string }
      return response.status(status).json(errorResponse);
    }

    if (exception instanceof Error) {
      // Unexpected errors, QueryFailedError included: the message never leaves the server
      return response.status(500).json({
        error: "Internal server error",
        errorCode: "INTERNAL_SERVER_ERROR",
      });
    }

    // Unknown error
    return response.status(500).json({
      error: "Unknown error occurred",
      errorCode: "UNKNOWN_ERROR",
    });
  }
}
```

Only `ApiErrorResponse` and Nest `HttpException` messages reach the client — they are written for
it, deliberate 5xx such as `RECEIPT_GENERATION_FAILED` included. Every other error gets the fixed
body above (before 2026-10-30 its raw message was sent, leaking SQL from database errors). Each
error is logged once with `error`, `errorCode`, `status`, `detail` (the original message) and
`stack`, so the cause of a generic 500 lives in the log only.

Two non-`HttpException` errors are client errors and mapped before the generic 500:
- `ThrottlerException` from the stock `ThrottlerGuard` (login, register, refresh, public links,
  Creem) becomes `429 { error, errorCode: "RATE_LIMITED", retryAfterSeconds }`, the seconds read
  from the `Retry-After` header the guard set (60 if absent), the same body as `UserThrottlerGuard`
- express body-parser errors (`http-errors` objects with `expose: true` and a 4xx `status`): a body
  above the size limit (`type: "entity.too.large"`) is `413 PAYLOAD_TOO_LARGE`, any other keeps its
  status with `HTTP_EXCEPTION`. Malformed JSON is a `SyntaxError` that Nest already maps to 400

The controller-scoped `PublicToolsExceptionFilter` maps `UnsafeInputError` to a dotted validation field and logs routed 4xx responses at warn with status and code only. Body-parser failures occur before routing and use the global filter.

Public tools 429 responses include `retryAfterSeconds` in the JSON body and the same delay in the `Retry-After` header.

**Error Response Shape:**

All errors return:

```typescript
{
  error: string;           // User-facing message (no stack traces or SQL)
  errorCode: string;       // Machine-readable code (e.g., "ORDER_NOT_FOUND")
}
```

**Throwing Errors:**

```typescript
// From common/errors/ApiError.ts — predefined errors with proper HTTP status
throw ApiErrors.ORDER_NOT_FOUND(orderId);           // 404
throw ApiErrors.PRODUCT_LIMIT_EXCEEDED(limit);      // 402
throw ApiErrors.INVALID_CREDENTIALS();              // 401
throw ApiErrors.BAD_REQUEST("Invalid input");       // 400
```

---

## Background Jobs (BullMQ)

**Queue Setup:** `backend/src/common/modules/queue.module.ts`

```typescript
@Global()
@Module({
  imports: [
    BullModule.forRootAsync({
      useFactory: (configService: ConfigService) => ({
        connection: {
          host: configService.get("REDIS_HOST", "localhost"),
          port: configService.get("REDIS_PORT", 6379),
        },
      }),
      inject: [ConfigService],
    }),
  ],
})
export class QueueModule {}
```

**Receipt rendering:** `modules/receipts/services/template.service.ts` exposes an awaited
`ready` promise for translations and fonts. `renderTemplate()` waits for it and fills
assets even if `prepareTemplateData()` was called during startup. All 15 HTML styles use
the shared Handlebars `printLayout` partial from `templates/print-layout.ts` for text
containment, logo bounds and print fragmentation. Preview fixtures use the same data
preparation and dictionaries as production.

**Typed documents:** `ReceiptsService.generateDocument(orderId, user, type, selection, details?, file?)`
is the single pipeline. The legacy `generateReceipt` wrapper creates standard waybills and retries either frozen form. Per-type rules are data in
`receipts/document-types.ts` (`DOCUMENT_TYPE_SPECS`, kept consistent with `order-lock.ts` by a test). A spec may set `multiplePerOrder: true` (only `return_note` does): the pipeline then skips the one-live-row-per-order-and-type logic (every request inserts a new row, never `DOCUMENT_ALREADY_EXISTS`). The generation path reads the flag from the spec it already holds (`spec.multiplePerOrder` → `hasSingleSlot` in `ReceiptsService`); `isMultiplePerOrder(type)` is the helper for code that has only a type (the void guard `assertVoidable`). The frontend mirrors the flag and `e2e/document-types-parity.spec.mjs` compares it. The goods return ledger (`receipts/return-note.ts`, `return-note-ledger.ts`) adjusts `order_items.returned_qty` inside the generation transaction (reserve with a guarded `UPDATE`, release on void) and refuses with `RETURN_QUANTITY_EXCEEDED` (422).
Use `specFor(type)` for order status, locking and slot rules. For a document block, pass a `DocumentRequest` or `FrozenDocument` to `blockSpecFor`. It selects `PRIMARY_WAYBILL_SPEC` for a waybill and the regular type spec otherwise. A standard waybill has no block. `isPrimaryWaybill(snapshot)` checks for the block on a waybill row. The request selector never enters frozen details. Reject a VOID waybill with `RECEIPT_ALREADY_EXISTS` before comparing forms. For other rows, including FAILED, check the pending or active snapshot before preflight. A different form on generic create returns 409 `WAYBILL_FORM_CONFLICT`.

**Rollback.** Deploy 1 teaches the engine, retries, replacements, return ledger and retention to handle primary waybills. Deploy 2 enables creation and the public tool. Once any primary waybill exists, do not roll back past deploy 1. Older images can mishandle those snapshots or delete their records.

Everything that can refuse a request without a number (`ReceiptSnapshotService.preflight`: order status
from the spec, template support, requisites, dates) runs before `nextDocumentNumber`, which sits outside the
transaction. `RenderSnapshot.document` (every typed document, including the primary waybill) carries the frozen requisites; the four styles in
`layout.allowedStyles` (standard, classic, minimal, corporate) carry five Handlebars slots, registered from
`templates/document-blocks.ts` (`DOCUMENT_PARTIALS`): `documentStyles` (`doc-*` CSS, after `printLayout`),
`documentParties` + `documentPayment` (where the style's recipient/company block was, which is wrapped in
`{{#unless document}}`), `documentTotals` (replaces the style's totals via `{{#if document}}…{{else}}…{{/if}}`) and
`documentClosing` (due date / quotation validity and terms / act statement and signatures, before the footer). Every allowed style also wraps everything from the totals to the end of the footer in `<div class="doc-tail">` (own `{{#if document}}` lines; `break-inside: avoid`), because `break-after: avoid` alone does not stop Chromium from printing the footer by itself on a last page; `services/document-pagination.spec.ts` prints real PDFs (needs Chromium and poppler, skipped otherwise) to guard it. Templates read only ready flags
(`document.payment`, `document.act`, `document.offer`, `document.totals` (with `net`/`vat`/`noVat`), `document.quantities`, `document.notice`, `document.hidesItemPrices`, `document.itemUnit`, `document.signatures.buyer` (with `nameCaption`)/`caption`), never the document type. The layout flags in `DocumentLayoutSpec` (`money`, `notice`: `NoticeLabelKey | null`, `grandTotalLabel`, `unknownVatNotice`, `itemsHeading`, `itemUnit`, `buyerAddress`, `signatures`, `sellerRole`/`buyerRole`) decide which of them `buildDocumentRenderData` sets (`notice` picks which label is printed above the parties; `grandTotalLabel` swaps `view.labels.grandTotal` for a copy of the labels, other types share the original object; `document.offer` appears whenever the frozen details carry `validUntil`, i.e. for a quotation). `documentTotals` is wrapped in `{{#if document.totals}}` and adds a `{{#if document.quantities}}` summary for no-money documents; CSS that only some types need (`.doc-notice`, `.doc-quantities`) sits behind `{{#if}}` in `documentStyles` so the invoice/act goldens stay byte-identical. The four styles wrap their price/amount `<th>`/`<td>` in `{{#unless document.hidesItemPrices}}` (`@root.document` inside `{{#each items}}`) and print the unit-of-measure column (`class="doc-unit"`, `document.labels.unitOfMeasure` / `@root.document.itemUnit`) inside `{{#if document}}` / `{{#if @root.document}}`; Corporate sizes its columns by `nth-child`, so it has a separate width block for typed documents nested inside the waybill's (a nested `{{#if}}`, not `{{else if}}`, which left indentation behind and changed the waybill bytes); each block tag sits on
its own line so Handlebars drops it and a waybill's HTML stays byte-identical (guarded by
`services/waybill-html-golden.spec.ts`; change that digest list only when a waybill's output is meant to change).
The other 11 styles carry no slot. Wording lives in `templates/translations/document-labels.ts`
(`DOCUMENT_LABELS`, `STYLE_LABEL_OVERRIDES` for receipt-only labels, `TAX_ID_LABELS`). Every typed document overrides the style's `invoiceNo` / `invoiceDate` labels, so the base `translations/{en,ru,uk}.json` values are the waybill's own: they are type-neutral ("Номер документа:" / "Document No:", "Дата документа:", `invoiceTotal` "Загальна сума"), never "invoice", because a waybill's heading may be a custom title or "Проформа-інвойс"; the render service blanks
`companyTaxId/Iban/Swift` in the style header for typed documents because the blocks print them.
`services/document-layout.spec.ts` holds the sha256 goldens for type x style x language. The heading comes from `TemplateData.documentTitle`, which
wins over every title rule in `renderTemplate()`. Lock order is unchanged (tenant advisory → settings row →
order → recipient FOR SHARE → receipts); the buyer is compared by `buyerFingerprint` in `validatePrepared`.

`PlaywrightPdfGenerator` waits for `document.fonts.ready` before PDF capture. Thermal
metadata requests `contentBasedHeight`: the generator lays out at the printable roll
width and measures body height plus page margins. `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`
can optionally select an installed browser (for local offline verification); when unset,
Playwright uses its normal bundled Chromium. No machine-specific path is in production
code. The offline regression entry points are `backend/test/verify-receipt-templates.ts`
and `backend/test/verify-receipt-pdfs.py`; evidence belongs in a fresh
`backend/temp/receipt-fix-*` directory and requires no DB, S3, printer or external API.

**Receipt worker:** `modules/receipts/receipt-generation.processor.ts`

```typescript
export interface ReceiptGenerationJobData {
  receiptId: string;
  orderId: string;
  userId: string;
  generationId: string;
}
```

`ReceiptGenerationProcessor` runs sequentially (`concurrency: 1`) in the validated job tenant. `ReceiptSnapshotService` resolves authoritative configuration, captures transaction/recipient data, normalizes/loads immutable logos and compiles final HTML **before** durable intent. No S3 or Chromium work runs under a database lock. A short transaction rechecks account/preset revisions, locked source fingerprints (the order fingerprint, `orderFingerprint`, covers only what prints: lines, totals, recipient contacts and status; not `updated_at` or `is_locked`, which a concurrent promotion of another document of the order moves), entitlement and order eligibility, then stores one pending candidate plus the identifier-only outbox entry. Tenant quota enforcement remains serialized; the plan's `documentsRetainedPerType` (counted per `document_type`) drives retention at promotion; see `business-logic.md`, *Retention cap*.

`ReceiptArtifactService` renders only stored HTML and complete PDF options, then uploads to an immutable attempt key. Promotion checks tenant, generation, pending identity, expected active revision, an order status the receipt's own type allows (`specFor(type).allowedOrderStatuses`, so a quotation promotes on a DRAFT order) and, for locking types, a locked order and non-void lifecycle, switching all active artifact/config/template/public metadata together. It never writes public-token fields. A generated document stays generated and publicly downloadable during replacement, with separate `replacement_status`/`replacement_error`. Failed candidates remain retryable; explicit new config on a failed generation replaces its design, while a plain retry reuses the frozen candidate. The outbox recognizes replacements and reconciles exhausted jobs without destroying active PDFs.

`receipts.document_type` (enum `receipts_document_type_enum`, default `waybill`, migration `AddReceiptDocumentType1792850000000`) replaced the unique `order_id` with the partial unique index `(order_id, document_type) WHERE document_type <> 'return_note'`. Today's predicate also excludes VOID invoice, act and quote rows (`ReissueVoidedDocuments1793100000000` added invoice and act, `ReissueVoidedQuotes1793200000000` added quote: `WHERE document_type <> 'return_note' AND (status <> 'void' OR document_type NOT IN ('invoice','act','quote'))`), so a voided reissuable document frees its slot while a voided waybill, sales receipt or packing list keeps it. Any code that looks a receipt up by `order_id` must also say which type; `voidForCancellation` and file cleanup intentionally act on all types of an order. `orders.service` loads `order.receipts` (all types), so consumers that take `receipts[0]` must filter by `waybill` once other types exist.

`document_counters(user_id, document_type, value)` (entity `DocumentCounter`, migration `DocumentCounters1792900000000`) holds the per-account, per-type number counter. It has FORCE RLS with the usual `tenant_isolation` policy, so `nextDocumentNumber` must run with the tenant context set (it does: generation is behind the tenant interceptor). The migration backfilled before enabling RLS because `rm_owner` has no `BYPASSRLS`; `down()` refuses while non-waybill documents exist and runs `NO FORCE` before reading the table back into `users.receipt_counter`. `db/roles/04-verify.sql` lists the table among the RLS/FORCE tables.

Counterparty requisites (migration `AddCounterpartyRequisites1793000000000`) add nullable, default-free columns with CHECKs to `user_settings` (seller) and `recipients` (buyer); `down()` drops the constraints and columns. Add the migration name to both `EXPECTED_MIGRATIONS` and `KNOWN_MIGRATIONS` in `scripts/deploy-production.sh`. Validators are pure functions in `common/utils/ua-requisites.util.ts` (`normalizeIban`, `isValidUaIban`, `inferTaxIdKind`, ...) shared by the class-validator decorators in `common/dto/ua-requisites.ts` (`@NormalizedIban`, `@IsUaIban`, `@IsUaTaxId`) and the Zod `settingsInput.company` schema.

Snapshot/HTML/pending-asset entity columns use `select: false`; internal services explicitly select them. Receipt controllers return an allowlist, and nested order receipts cannot load the large private columns by default. Public metadata explicitly selects and projects frozen visible values; it never queries live settings for new documents.

`DocumentConfigService` owns validated V1 configuration and preset persistence, optimistic revisions, narrow legacy-setting adapters and authoritative entitlement reads. `DocumentAssetsService` normalizes to a compact PNG (600 px longest side, at most 512 KiB), reserves a leased tenant asset, uploads a unique key, then attaches the pointer/config in a short transaction. Removal detaches; it never eagerly deletes. `DocumentStorageMaintenanceService` runs every minute, claiming at most ten due tenant IDs from the identifier/timing-only `document_storage_sweeps` queue, then enters each tenant context. It collects at most 25 logos and 25 PDFs per tenant, rechecking account/preset/active/pending logo references and active PDF paths under asset/lease locks before marking deleting. Attach rejects deleting state under the same locks. S3 deletion runs after the claim transaction; failures retain deleting intent for retry (tenant sweeps recur hourly). Leases and detached/superseded logos and PDFs have a 24-hour grace; a released signature or stamp has `SIGNOFF_RELEASE_GRACE_MS` (10 minutes, `document-storage-sweep.ts`) and `release()` schedules the tenant's sweep for when it ends, because issued documents carry the image bytes in their frozen HTML and nothing reads a released one. `DocumentArtifactsService` reserves intent before each immutable PDF upload; promotion/repair attach the ready lease and retire the former PDF in the pointer-switch transaction. Confirmed losing attempts and failed uploads expire; ambiguous commits are never eagerly deleted, and the collector retains referenced objects. Eviction schedules retirement and drops active/pending pointers transactionally, preserving the plan's per-type cap. Legacy local filesystem files are not processed by immutable object-storage cleanup.

The additive `1792300000000-AddOrderItemUnitCost` migration adds nullable `order_items.unit_cost_cents`
with `CHK_order_items_unit_cost_non_negative` (`IS NULL OR >= 0`) and no default; on its own it left
legacy lines NULL. `ADD COLUMN … NULL` is metadata-only; the inline CHECK costs one scan of
`order_items` under the ACCESS EXCLUSIVE lock that `ADD COLUMN` already holds. `NOT VALID` + `VALIDATE`
would not shorten that lock because `scripts/deploy-production.sh` runs every pending migration in one
transaction (`transaction: 'all'`, `lock_timeout` 30 s); the table is small for this product. The
row-level `tenant_isolation_order_items` policy and table-level grants cover the new column unchanged.
Rollout: the deploy script applies it with the new image before swapping containers (it is listed in
`KNOWN_MIGRATIONS`/`EXPECTED_MIGRATIONS`); the old image ignores the column and its inserts store
NULL; rolling back the image is safe; `down` drops captured costs and must not run in production.
`test/order-item-cost-migration.e2e-spec.ts` runs the chain up to the previous release, seeds legacy
lines, then up → CHECK → restricted-role write under RLS → down → up on a fresh database.

`1792310000000-BackfillOrderItemUnitCost` adds `order_items.unit_cost_estimated` (boolean, NOT NULL,
default false) and sets every NULL `unit_cost_cents` to the same tenant's product
`purchase_price_cents` when that is ≥ 0, flagging those lines. It is an owner decision recorded in the
file: the value is an estimate, and it deliberately supersedes the "no backfill" comment in the
already-applied migration above, which stays unedited. Raw SQL so soft-deleted products are reached.
One guard fails closed: `row_security_active()` must be false for both tables in `up` and `down`,
because row security would narrow the writes and any verifying count alike (with no tenant set every
row is hidden, so a zero-row UPDATE would look like success); the chain leaves both tables ENABLE
without FORCE, so that holds for a superuser or the table owner. A line pointing at another tenant's
product does not stop the release: it is not backfilled and stays unknown. After the UPDATE, the NULL
lines whose product has a non-negative cost are exactly that set, and their count (never ids or tenant
data) is logged through Nest's `Logger`, because TypeORM's logger is off in production. `run_migration`
in the deploy script prints that one line; every other line of migration output stays unechoed. No
trigger exists on either table. `down` nulls only flagged lines, then drops the flag. The entity maps the flag with
`select: false` and `@ApiHideProperty()`, so it reaches no response, document or OpenAPI schema, and
no application code writes it; lines rewritten by a draft edit take the default. Under the deploy
script it runs in the same one-transaction path (`lock_timeout` 30 s, `statement_timeout` 180 s) with
the backend stopped, so the UPDATE has no concurrent writers. To undo it, roll back to the old image
before running `down`: TypeORM includes the defaulted column in INSERT … RETURNING, so the current
entity cannot write order lines once the column is gone.
`test/order-item-cost-backfill.e2e-spec.ts` seeds the previous release's state, then covers values and
flags, profit against the pre-change formula, a later price change, restricted-role reads, the
cross-tenant warning, the row-security refusal, and down → up.

The additive `1792400000000-HashRefreshTokens` migration adds nullable `refresh_tokens.token_hash`
(unique, `UQ_refresh_tokens_token_hash`), `family_id` (partial index on live rows) and `redeemed_at` (timestamptz, set only by a rotation),
and drops NOT NULL from `token`. It backfills `token_hash = encode(sha256(convert_to(token,'UTF8')),'hex')`
and `family_id = id`; `token` was never unique, so all but the newest copy of a duplicated plaintext
lose both hash and plaintext (and are revoked) before the unique index is built. Rollout is
expand-only: existing rows keep their plaintext so the previous image — which a failed release rolls
back to with the migration retained — still redeems them, and its plaintext-only inserts still fit;
the current code reads plaintext only where `token_hash IS NULL`. Tokens issued by the new image are
hash-only, so after a rollback those sessions must log in again. Once no plaintext row can be live
(30 days after release) a later release may drop `token` and the fallback. `down` deletes hash-only
rows (ending those sessions) to restore NOT NULL. Listed in `KNOWN_MIGRATIONS`/`EXPECTED_MIGRATIONS`.
`test/refresh-token-hash-migration.e2e-spec.ts` covers backfill, dedup, previous-image writes, the
current service through a restricted role, down and re-apply.

The additive `1792100000001-DocumentStorageLeases` migration adds tenant-RLS PDF leases, bounded-cleanup indexes and the operational sweep queue; existing logo tenants are queued without scanning customer content. No migration is applied by verification.

The additive `1792100000000-DocumentConfiguration` migration adds config/revision/logo columns, tenant assets/presets, one active snapshot and one pending replacement. New tables have FORCE RLS with explicit USING/WITH CHECK and tenant-qualified asset foreign keys. A trigger validates the legacy varchar settings tenant against the asset owner. It deliberately does not retrofit unrelated settings RLS.

The anonymous document controller in `receipts/public-tools/` uses `PublicToolsThrottlerGuard` to count six requests per minute per IPv4 address or IPv6 /64. `PublicToolLimiter` holds one slot from preparation through rendering and counts 20 admitted starts per rolling minute per process, refunding starts that end in a 4xx. It checks `PlaywrightPdfGenerator.inFlight` before preparation and again before rendering so paid work can take priority. Busy responses request a three-second wait. Exhausting the budget returns the time until its oldest start expires.

`receipts/public-tools/tool-catalog.ts` defines the public slugs, document types, languages and attachment prefixes. The wire enum and the keys of the validation rules and `TOOL_CAMPAIGNS` derive from this catalogue. The controller passes one timestamp to `toolRequestSchemaAt` and `toToolDocument` so a request spanning midnight in Kyiv uses the same issue date throughout. Cross-field checks report VAT ID errors first, followed by tool rules, the issue date window and item totals.

The server passes the selected slug through `PlanBranding.toolDocument` to `withAttribution(html, language, tool)`. The slug chooses the campaign and the catalogue language chooses the disclaimer. Account documents retain their existing attribution without a tool disclaimer.

Preview captures the complete raw multipart envelope in a buffer capped at 6 MiB (including preamble/epilogue, independent of Content-Length), then replays it to Multer after parser setup. Oversize returns 413; incomplete/aborted requests never reach the controller. JSON paths are unchanged. Multer retains one payload ≤64 KiB, one file ≤5 MiB and bounded parts/headers. Expensive preview work is limited per process to `PREVIEW_GLOBAL_LIMIT` (2) concurrent renders and `PREVIEW_PER_USER_LIMIT` (1) per account (`document-render.service.ts`), so one tenant cannot hold every slot; either limit answers 429 "Preview busy; retry shortly". It normalizes staged images in memory and returns `private, no-store` PDF bytes without account, asset, receipt, outbox or PDF persistence. The Chrome context disables page JavaScript/service workers and blocks external/file requests. Interface language is separate from document language and bounded Intl formatting, including an explicit IANA timezone.

The existing dispatcher still publishes after commit, every 10 seconds, with stable receipt/generation job IDs and bounded Redis calls. Publication failure leaves durable intent. Jobs carry IDs only.

Jobs retry three times with exponential backoff. Workers throw for missing receipt/order rows
so transient visibility failures retry. Progress, completion and exhausted-failure writes all
match receipt, tenant, generation and PROCESSING or pending-replacement status. Superseded jobs cannot overwrite a new
manual retry. Existing queued/active generations are never reset merely because created_at is
old. The upgrade migration backfills legacy PROCESSING rows into a fresh durable generation.

**Processors registered in module:**

```typescript
@Module({
  imports: [
    BullModule.registerQueue({ name: RECEIPT_GENERATION_QUEUE }),
  ],
  providers: [ReceiptGenerationProcessor, ReceiptsService],
})
export class ReceiptsModule {}
```

---

## Error Handling Conventions

### Throw Errors Early with Context

```typescript
async findOne(id: string, user: User) {
  const order = await this.ordersRepository.findOne({
    where: { id, user_id: user.id },
  });

  if (!order) {
    throw ApiErrors.ORDER_NOT_FOUND(id);  // Throws, returns 404
  }

  return order;
}
```

### Catch and Re-throw with Context

```typescript
async generate(orderId: string, user: User): Promise<Receipt> {
  try {
    const order = await this.ordersRepository.findOneOrFail({ where: { id: orderId } });
    const pdf = await this.externalPdfService.generate(order);
    return pdf;
  } catch (error) {
    this.logger.error("PDF generation failed", { orderId, error });
    throw ApiErrors.RECEIPT_GENERATION_FAILED(orderId);  // User-friendly error
  }
}
```

### Map Known Constraint Violations in the Service

When a database constraint is the rule (no racy pre-check), catch its violation where the write
happens and throw the domain error; let everything else through. Match the constraint by name —
for a unique *index* Postgres reports the index name:

```typescript
// Simplified: products.service.ts wraps this in rejectingDuplicateName(name, write),
// used by create, createWithIdempotencyKey and the rename path of update.
// IDX_products_user_name is the partial (user_id, name) index.
try {
  return await this.productsRepository.manager.transaction(/* insert */);
} catch (error) {
  if (isUniqueViolationOf(error, "IDX_products_user_name")) {
    throw ApiErrors.PRODUCT_ALREADY_EXISTS(dto.name); // 409
  }
  throw error; // anything else → generic 500
}
```

`isUniqueViolationOf` lives in `common/utils/unique-violation.util.ts` (SQLSTATE 23505 + constraint
name). Catch outside `manager.transaction(...)`: the transaction has already rolled back.

### Refuse null for NOT NULL Fields in PATCH Bodies

`PartialType` adds `@IsOptional`, which lets `null` through class-validator. Services whose update
DTO allows clearing some columns call `assertNoNullForRequiredFields(fields, clearableFields)`
(`common/utils/null-fields.util.ts`) before touching the database: `null` for any other field is a
400 `VALIDATION_ERROR` instead of a NOT NULL violation (products: only `supplier_id` is clearable;
recipients: `email`, `phone`, `address`).

### Global Filter Handles the Rest

Any unhandled error bubbles up and the `GlobalExceptionFilter` catches it, logging its message and
stack and returning a generic 500 (`Internal server error` / `INTERNAL_SERVER_ERROR`).

---

## Environment & Configuration

File: `backend/src/config/env.schema.ts`

```typescript
import { z } from "zod";

export const envSchema = z.object({
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  PORT: z.coerce.number().default(3000),

  // Database
  DB_HOST: z.string().default("localhost"),
  DB_PORT: z.coerce.number().default(5432),
  DB_USERNAME: z.string().default("postgres"),
  DB_PASSWORD: z.string().default("postgres"),
  DB_NAME: z.string().default("market_db"),

  // Redis (BullMQ + caching)
  REDIS_HOST: z.string().default("localhost"),
  REDIS_PORT: z.coerce.number().default(6379),

  // JWT
  JWT_SECRET: z.string().min(32),  // Required, no default
  JWT_EXPIRES_IN: z.string().default("24h"),

  // Creem billing
  CREEM_API_KEY: z.string().optional(),
  CREEM_WEBHOOK_SECRET: z.string().optional(),
  CREEM_PRO_PRODUCT_ID: z.string().optional(),
  CREEM_BUSINESS_PRODUCT_ID: z.string().optional(),
  CREEM_ENVIRONMENT: z.enum(["test", "production"]).optional(), // "" counts as unset

  // Telegram Bot
  TELEGRAM_BOT_TOKEN: z.string().optional(),
  TELEGRAM_WEBHOOK_SECRET: z.string().optional(),

  // S3 (Hetzner Object Storage)
  S3_ENDPOINT: z.string().optional(),
  AWS_ACCESS_KEY_ID: z.string().optional(),
  AWS_SECRET_ACCESS_KEY: z.string().optional(),
  LOGOS_BUCKET: z.string().optional(),
  RECEIPTS_BUCKET: z.string().optional(),

  // Transactional email: optional strings where "" reads as unset
  // (const optionalSetting = z.preprocess((v) => (v === "" ? undefined : v), z.string().optional())).
  // The email module validates them; no value here can stop the app from booting.
  RESEND_API_KEY: optionalSetting,
  BREVO_API_KEY: optionalSetting,
  EMAIL_FROM: optionalSetting, // "address", "Name <address>" or "\"Name\" <address>"
  EMAIL_REPLY_TO: optionalSetting, // one address
  EMAIL_PRIMARY_PROVIDER: optionalSetting, // "resend" (default) or "brevo"
  EMAIL_RESEND_DAILY_CAP: optionalSetting, // whole number, default 100
  EMAIL_BREVO_DAILY_CAP: optionalSetting, // whole number, default 300

  // Google sign-in: both or neither (a superRefine fails startup with only one set)
  GOOGLE_OAUTH_CLIENT_ID: optionalSetting,
  GOOGLE_OAUTH_CLIENT_SECRET: optionalSetting,
  // Advertising pixels: trimmed, blank = unset, any other malformed value fails startup
  META_PIXEL_ID: /* /^\d{5,20}$/ */ z.string().optional(),
  GOOGLE_TAG_ID: /* /^(G|AW)-[A-Z0-9]{4,20}$/ */ z.string().optional(),
  GOOGLE_ADS_SIGNUP_LABEL: /* /^[\w-]{1,64}$/ */ z.string().optional(),

  // Own Start trial; blank reads as the default, any other malformed value fails startup
  TRIAL_ENABLED: /* trimmed, any case: "true" | "false" | "1" | "0" */ z.boolean().default(true),
  TRIAL_DAILY_CAP: /* digits only */ z.number().int().min(0).max(100_000).default(50),
});

export type EnvConfig = z.infer<typeof envSchema>;
```

**Validation at startup:**

```typescript
// app.module.ts
ConfigModule.forRoot({
  isGlobal: true,
  validate: (config) => {
    const result = envSchema.safeParse(config);
    if (!result.success) {
      throw new Error(`Configuration validation error: ${result.error.message}`);
    }
    return result.data;
  },
})
```

Production always requires `FRONTEND_URL` to be the bare `https` origin customers reach, with no
path or trailing slash, whether billing is on or off. Public receipt links and the Creem checkout return URL are
built from it, and both consumers keep a `http://localhost:5173` fallback that only development and
test can reach. Production with `BILLING_ENABLED=true` additionally requires nonempty `CREEM_API_KEY`,
`CREEM_WEBHOOK_SECRET`, `CREEM_PRO_PRODUCT_ID`, `CREEM_BUSINESS_PRODUCT_ID`, and explicitly
`CREEM_ENVIRONMENT=production`. Missing values or test mode fail startup. Development/test
may leave billing disabled. `.env.example` lists empty configuration keys; production image
selection uses an explicit immutable `IMAGE_TAG`. Test-mode boot ignores `.env` files.
If a required variable is missing, the app fails to start with a clear error.

**Database session time zone.** Every TypeORM connection (the app in `app.module.ts`, and the
`database.config.ts` / `ormconfig.ts` data sources) sends `extra.options = DB_SESSION_OPTIONS`
(`-c timezone=UTC`, `config/database-session.ts`), so `now()`, `::date` casts and date filters see UTC
whatever the server's or role's default zone. The deploy script's migration run overrides
`extra.options` with its own lock/statement timeouts and does not pin the zone (no migration depends on it).

Most date columns are `timestamp without time zone` holding UTC wall time. Loading
`database-session.ts` also makes node-postgres read them as UTC (`parseUtcTimestamp` for OID 1114)
and write `Date` parameters as UTC (`defaults.parseInputDatesAsUTC`); by default it used the Node
process's zone, so a backend not running in UTC (a developer's machine) shifted every time by its
offset. Production was never affected (the containers run in UTC; `Dockerfile.playwright` now sets
`TZ=UTC` explicitly). The columns are deliberately not migrated to `timestamptz`: that rewrites
every table for no visible gain.

---

## DTO Composition (Pagination, Date Ranges, etc.)

Common DTOs shared across modules:

**Pagination:** `backend/src/common/dto/pagination.dto.ts`

```typescript
export class PaginationDto {
  @IsOptional()
  @IsInt()
  @Min(0)
  offset?: number = 0;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1000)
  limit?: number = 10;

  @IsOptional()
  @IsString()
  sort?: string;

  @IsEnum(["ASC", "DESC"])
  @IsOptional()
  sortOrder?: SortOrder = "DESC";
}
```

**Date Range:** `backend/src/common/dto/date-range.dto.ts`

```typescript
export class DateRangeDto {
  @IsOptional()
  @IsDateString()
  startDate?: string;

  @IsOptional()
  @IsDateString()
  endDate?: string;

  // Parsed & validated versions (computed by getter)
  get startDateParsed(): Date | undefined { ... }
  // A date-only value (YYYY-MM-DD) ends at 23:59:59.999Z of that UTC day;
  // queries compare with `<=`, so the selected day is included.
  get endDateParsed(): Date | undefined { ... }
}
```

**Usage in controller:**

```typescript
async findAll(
  @Query() paginationDto: PaginationDto,
  @Query() dateRange: DateRangeDto,
) {
  // Both DTOs are validated & their parsed values are available
}
```

---

### Input hygiene helpers

Use these instead of ad-hoc handling when a DTO or query touches the same kind of value:

- `@NormalizedEmail()` (`common/dto/normalized-email.ts`) trims and lowercases an email before `@IsEmail()`; service lookups compare `LOWER(email)` so older mixed-case accounts still match.
- `@Trimmed()`, `PHONE_PATTERN` and `MAX_INT4` (`common/dto/trimmed-string.ts`): reject names of only spaces, malformed phones, and integers above the Postgres `integer` limit (otherwise the database answers 500).
- `containsPattern(text)` (`common/utils/like-pattern.util.ts`) wraps text for an `ILIKE` "contains" search and escapes `%`, `_` and `\`; searching for `%` must not match everything.
- `DateRangeDto.endDateParsed` treats a date-only end as the whole day.

---

## Transactional email

Directory `backend/src/modules/email/`. Sends account email (password reset, welcome, and the lifecycle service emails trial ending and payment failed) through Resend first and Brevo as the fallback. It never throws at boot: a missing or unusable setting leaves it dormant.

**Layout.**

- `email.module.ts` — `EmailModule` provides `EmailSenderService` and exports the `EMAIL_SENDER` token. It imports no domain module.
- `email.types.ts` — `EmailMessage` (optional `listUnsubscribeUrl`), `EmailSendResult`, the `EmailSender` interface, `EMAIL_SENDER`, kinds (`password_reset`, `welcome`, `trial_ending`, `payment_failed`; the last two are `LIFECYCLE_EMAIL_KINDS`), locales (`uk`, `ru`, `en`).
- `email.config.ts` — `resolveEmailConfig(env)`: reads the seven keys, returns the config plus a list of problems (key name only, never the value).
- `email-sender.service.ts` — the failover loop; `provider-circuit.ts` — the per-provider skip window; `daily-budget.ts` — the daily budget guard; `retry-pause.ts` — the pause before a same-key retry (`EMAIL_RETRY_PAUSE` optional provider, so specs can pass an instant one); `email-address.ts` — the recipient/sender address rule.
- `providers/` — `resend.provider.ts`, `brevo.provider.ts`, `provider-http.ts`, the `EmailProvider` contract. A message with `listUnsubscribeUrl` is sent with `List-Unsubscribe: <url>` and `List-Unsubscribe-Post: List-Unsubscribe=One-Click` (`listUnsubscribeHeaders`, the `headers` field of both APIs); validation accepts only an absolute http(s) URL without whitespace, `<`, `>`, `,` or quotes.
- `templates/` — `render-email.ts`, `email-copy.ts`, `lifecycle-copy.ts` (trial ending, payment failed; dates written in `Europe/Kyiv`), `email-layout.ts` (optional unsubscribe line above the footer); `email-locale.ts` resolves a requested locale (English when absent or unknown); `email-message.validation.ts`; `email-log.ts`; `email.errors.ts`.

**Environment keys** (all optional, empty = unset): `RESEND_API_KEY`, `BREVO_API_KEY`, `EMAIL_FROM` (`address` or `Name <address>`; one pair of double quotes around the name is stripped, so `"Name" <address>` works too), `EMAIL_REPLY_TO` (one address), `EMAIL_PRIMARY_PROVIDER` (`resend` or `brevo`, default `resend`; anything else is reported and ignored), `EMAIL_RESEND_DAILY_CAP` (default 100), `EMAIL_BREVO_DAILY_CAP` (default 300). Caps are whole numbers from 1 to 1,000,000. The try order is the primary first, then the other, and only providers that have a key.

**How to send.** Import `EmailModule`, inject `@Inject(EMAIL_SENDER) sender: EmailSender`, render with a function from `templates/render-email.ts` and call `sender.send({ kind, locale, to: { email, userId }, subject, html, text, idempotencyKey })`. `idempotencyKey` must match `/^[A-Za-z0-9:._-]{1,128}$/` and be stable for one logical email (Resend gets it as `Idempotency-Key`). `send` resolves with `{ status: "sent" | "dormant" | "skipped" }` and rejects only with `EmailMessageInvalidError` (caller bug), `EmailPermanentError` (a provider rejected the message) or `EmailTransientError` (every provider tried failed; carries `retryAfterMs`). The callers (`PasswordResetService`, `WelcomeEmailService`) do not await `send` in the request path and log failures with the user id and the error name only. Link origin comes from `FRONTEND_URL` (`users/frontend-origin.ts`), never from request headers.

**Addresses.** Recipients, `EMAIL_FROM` and `EMAIL_REPLY_TO` are checked by `isDeliverableAddress` (`email-address.ts`): the same validator.js rule the registration and reset DTOs use (`@IsEmail()`, so `a&b@example.com` or `user@пошта.укр` can be mailed), plus exactly one plain mailbox (no whitespace, `,`, `<`, `>` or quotes); the 254-character limit is `isEmail`'s own. The mailer is deliberately stricter for quoted local parts: `"john doe"@example.com` passes the DTOs but is never mailed, so such an account gets no email.

**Outcome classification.** Each provider attempt ends as one of: `sent` (any 2xx, even when the body carries no readable message id — then `providerMessageId: null`; an accepted message is never offered to the other provider); `permanent` (the message itself was rejected: recipient or payload); `provider_failure` (carries a class such as `auth` or `quota`, and optionally `retryAfterMs`); `ambiguous` (timeout or lost connection: the provider may have accepted it).

**Failover rule** (`email-sender.service.ts`): `permanent` stops at once, no failover. `ambiguous` on a provider that honours idempotency keys (Resend) is retried once with the same key after a 1.5 s pause (`SAME_KEY_RETRY_DELAY_MS`: an immediate retry would usually meet 409 `concurrent_idempotent_requests` while the first request is still processed); then, like any `provider_failure`, the next provider is tried. If all fail, `EmailTransientError`. The provider that sent it is not the primary → `failedOver: true`.

**Skip window** (`provider-circuit.ts`, in process memory): a failed provider is skipped until a time that depends on the failure — `auth` 15 min; `quota` until the next UTC midnight, at most 6 h; anything else at least 1 min, or the provider's `Retry-After`, at most 15 min. A success clears it only if that attempt started after the window was last opened, so a slow success from earlier cannot cancel a fresh cooldown (e.g. a quota answer to a concurrent send). If every affordable provider is cooling down, the send still tries them rather than not sending.

**Daily budget** (`daily-budget.ts`, in process memory, UTC day): counts sends per provider. A provider is skipped for a kind once its count reaches `cap × share`; share is 1 for `password_reset`, 0.5 for `welcome` and 0.3 for `trial_ending` and `payment_failed`, so neither welcome mail nor a lifecycle backlog can use up the allowance resets depend on. Shares compare against the one shared count, so both lifecycle kinds together stop at 30%. A slot is reserved right before each provider attempt (`tryReserve`: check and count with nothing awaited between), so a concurrent burst cannot overshoot. The slot is released after a provider-side failure or a permanent rejection, but **kept** when any attempt on that provider was `ambiguous` (the provider may have accepted the message and spent its quota); a slot reserved before UTC midnight is not given back to the new day. Each provider passed over for budget logs `email.budget.provider_skipped` at warn level (another provider may still deliver). Only when no provider had budget is the result `{ status: "skipped", reason: "budget" }`, logged once as `email.budget.skipped` at error level, the only sign that real users get no mail. Counters reset on restart.

**Dormant mode.** No API key, no `EMAIL_FROM`, or an invalid `EMAIL_FROM` → `isEnabled()` is false, `send` resolves `{ status: "dormant" }`, one `email.dormant` warning is logged at boot. In dormant mode the password-reset request stores no link and still answers 202.

**Logging.** One line per event, `<event> {json}` (`email-log.ts`), scalars only. The recipient appears as `***@domain`, the message as a 12-character hash of its idempotency key. Never logged: an API key, the address, a reset link or token, the subject or body, a provider's response body, an error object. Config problems name the key only.

**Password-reset store** (`users/password-reset-store.ts`, `password-reset-redis.ts`). Links live in Redis as `pwreset:t:<sha256 of token>` with a 30-minute TTL. Request counters are fixed windows, `pwreset:rate:email:1h:<id>` (limit 3), `pwreset:rate:email:24h:<id>` (5) and `pwreset:rate:ip:24h:<id>` (20), all incremented in one `MULTI` (`countRequests`); the per-IP counter is left out when the request has no address (`req.ip`, else `req.socket.remoteAddress`). `<id>` is an HMAC-SHA256 of the normalised address or the client IP subject (`users/client-ip-subject.ts`: IPv4 as is, IPv4-mapped IPv6 as its IPv4, other IPv6 by its /64 prefix) under a key derived as HMAC(`JWT_SECRET`, `"password-reset-rate:v1"`) (`password-reset-rate-limit.ts`), so Redis holds neither, and a known address cannot be matched by hashing it. It has its own `ioredis` client (`PASSWORD_RESET_REDIS`): offline queue off, command timeout 500 ms, connect timeout 2 s, one retry — unlike the shared cache client, which queues offline and swallows errors. Consuming a link is one `GETDEL`. A Redis error is a `PasswordResetStoreError`: the request route still answers 202, confirm answers 503 `PASSWORD_RESET_UNAVAILABLE`. A link carries a fingerprint of the account's password hash and email; a changed password or email retires every older link.

**JSON-only guard.** `PasswordResetController` uses `JsonContentTypeGuard` after `ThrottlerGuard`: any `Content-Type` other than `application/json` is `415 UNSUPPORTED_MEDIA_TYPE`. It stops plain cross-site HTML form posts only; it is not a CORS defence, since production nginx answers every `/api/` preflight with `Access-Control-Allow-Origin: *`.

**Module rule.** `Email*` modules must not import Users, Subscription or Receipts modules (or any other domain module): domain modules import `EmailModule`, never the reverse, so there is no import cycle. `LifecycleEmailModule` (`email/lifecycle/`, registered in `app.module.ts`) imports only `EmailModule`; it reads `users` and `user_subscriptions` with plain SQL through the `DataSource` and uses two plain files from `users/` (`frontend-origin.ts`, `guards/jwt-auth.guard.ts`), not the module.

### Lifecycle emails (`email/lifecycle/`)

- `lifecycle-email.service.ts` — `@Cron("30 * * * *")` (half past the hour, away from the billing downgrade on the hour). `scan()` returns `null` at once while `!sender.isEnabled()` (dormant: no connection is opened, no table read). Otherwise it takes a **session-level** `pg_try_advisory_lock(hashtext('email-lifecycle-scan'))` on a dedicated query runner (outside any tenant context), returns `null` if another instance holds it, and unlocks in `finally`. `runScheduledScan` logs a failed run (`email.lifecycle.failed`, error name only); one summary line per kind (`email.lifecycle.scan`).
- `lifecycle-candidates.ts` — the two candidate queries, `SEND_WINDOWS` in hours (trial ending: 48–72 h ahead; payment failed: period end from 72 h ago to 31 days ahead), `SCAN_BATCH_LIMIT` 500 per kind, and `periodKeyOf` (UTC date of the trial end or period end, the only content of `dedupe_key`). `users` and `user_subscriptions` have no row security, so the scan reads them without a tenant context. The trial query reads `user_subscriptions.trial_ends_at`, which `AddStartTrial1794400000000` adds, and selects only a running trial in the sense of `effectivePlanOf`: stored plan `free`, no `creem_subscription_id`, and `creem_event_at IS NULL`. A payment keeps a future `trial_ends_at` (Creem only fills an empty one) and the hourly downgrade keeps `creem_event_at`, so without that last filter an account that paid during its trial and was moved back to Free before that date would still get the reminder.
- `delivery-claims.ts` — `claimDelivery` (`INSERT … ON CONFLICT DO NOTHING RETURNING id`) and `releaseDelivery`, each inside `runWithTenant(userId, …)`: `email_deliveries` is **ENABLE + FORCE RLS** with the NULLIF tenant policy (`AddEmailPreferences1794500000000`), so `rm_app` can neither see nor write a claim outside that account's context. It is listed in both RLS lists of `db/roles/04-verify.sql`; `rm_app` gets its rights from `rm_owner`'s default privileges.
- Outcome per account: already claimed → skipped; `sent` → claim kept; `EmailTransientError` or any unexpected error → claim released (`email.lifecycle.failed`); `EmailPermanentError` / `EmailMessageInvalidError` → claim kept (`email.lifecycle.claim_kept`, no hourly retry storm); `skipped` (budget) or `dormant` → claim released and that kind stops for the run. A failed release is logged and leaves the claim (that email is then not retried).
- Message: locale `users.email_locale` via `resolveEmailLocale` (English fallback); idempotency key `<kind>:<userId>:<dedupeKey>`; links from `LifecycleLinks` (`FRONTEND_URL` + `/profile`, `/unsubscribe#t=<token>`, and the one-click `FRONTEND_URL/<API_PREFIX>/email/unsubscribe?t=<token>`, which assumes the API is served under the frontend origin as in production). Only `trial_ending` gets `listUnsubscribeUrl` and the body unsubscribe line.
- `unsubscribe-token.ts` — `UnsubscribeTokens`: token `1.<user uuid>.<base64url HMAC-SHA256>` over `"lifecycle\n1\n<uuid>"` under a key derived as HMAC(`JWT_SECRET`, `"email-unsubscribe:v1"`); `verify` checks shape and version and compares with `timingSafeEqual`. Tokens do not expire; they can only switch reminders off.
- `email-preferences.service.ts` / `.controller.ts` — `GET/PATCH /email/preferences` (`JwtAuthGuard`) and the public `POST /email/unsubscribe` (`ThrottlerGuard`, 10/min per IP, body read untyped so every token gets the same 202; JSON `{ token }` or RFC 8058 form post with `?t=`). The audit interceptor redacts `token` in stored bodies.

### Production email runbook

**Where settings come from.** Use the running backend's Compose labels. The
`com.docker.compose.project.environment_file` label records the server env file, normally
`/opt/market/market/.env`. Preserve all files in order if it lists several. Without the label,
precheck accepts `.env` in the recorded working directory only if the rendered configuration
matches both running applications. **Never edit or replace the frozen server Compose base.**
The copy in a release bundle is for reference. Keep every historical override on disk.

After precheck, under the deploy lock, `scripts/deploy-production.sh` uses Compose to resolve
the seven email settings privately. A failed or incomplete render stops deployment before
image changes. Each `release.override.json` maps all seven keys on the backend only. A value
that is nonempty after trimming gets a placeholder such as `${RESEND_API_KEY:-}`. An absent,
empty or whitespace-only value gets a literal `""`, masking any older mapping. A sender
without a provider key, or a key without a sender, produces one warning and the release
continues. The application validates the sender and decides whether to send.

**First activation**

1. Record the last healthy release and securely back up the server env files. Deploy the
   mapping with all seven settings empty. Check application health and the `email.dormant`
   boot warning.
2. Set up the provider accounts, verify the sender domain and DNS records, and update
   privacy and cookie disclosures before the first real send. Before enabling Brevo in
   production, disable tracking and verify that a test reset link arrives unchanged.
3. Confirm the label paths again. Preserve file permissions and unrelated settings. Set
   `EMAIL_FROM` to a verified sender and add `RESEND_API_KEY`, `BREVO_API_KEY` or both in the
   effective server env file. Optionally set `EMAIL_REPLY_TO`, `EMAIL_PRIMARY_PROVIDER`,
   `EMAIL_RESEND_DAILY_CAP` and `EMAIL_BREVO_DAILY_CAP` there. No separate enable flag is needed.
   **Keep dollar signs out of all seven values.** Compose renders a literal `$` as `$$`,
   so the next release can fail the exact backend environment comparison even if nothing
   changed. If this happens, use the rotation procedure below to replace the affected value
   with one that contains no `$`.
4. Run a normal main release. Check health and boot logs for dormant or invalid settings.
   Verify welcome mail with a controlled account and follow a password-reset link through
   completion. Release health checks alone cannot confirm delivery.

**Adding a second provider.** Complete its verification steps, add the previously empty key
and run a normal release. Check delivery again. Precheck renders the retained chain against
the current env files. The previous literal empty string still matches the running backend,
so only the new override starts using the key. Leave already mapped settings unchanged,
including the primary provider and caps, unless following the procedure below.

**Rotation or removal.** Changing or clearing an interpolated value changes the effective
configuration. The next precheck rejects a different Compose hash or application environment.

1. Pause releases and hold the host lock with `flock -n /opt/market/.receiptmaster-deploy.lock bash`.
   In that shell, save the previous values securely and apply the edit. If the edit already
   blocked a release, restore the previous values or reconcile the running applications below.
2. Reuse the exact project, working directory, ordered `--env-file` arguments and every
   `-f` file from the running backend's `com.docker.compose.project`, `.working_dir`,
   `.environment_file` and `.config_files` labels, including rollback overrides. With those
   Compose arguments, run `up -d --no-deps --no-build --pull never --force-recreate backend`,
   then repeat for `frontend` to refresh nginx's backend DNS. Check API and frontend health,
   logs and expected email behaviour before exiting the lock shell.
3. After removal, run a normal release with the cleared setting still empty **before adding it
   back**. This dormant release for that setting replaces its placeholder with `""`. Another
   configured provider can continue sending throughout.

**Unsubscribe links and `JWT_SECRET`.** Unsubscribe tokens are signed with a key derived from `JWT_SECRET`. Rotating `JWT_SECRET` (or bumping the `email-unsubscribe:v1` context) makes every unsubscribe link in emails already sent stop working: the endpoint still answers 202 but switches nothing off. Users can still switch reminders off in Profile; the next trial email carries a fresh link.

**Rollback.** Automatic image rollback uses the original Compose chain and does not restore
edited server env values. Restore the saved values under the lock. A controlled recreate
and health checks are sufficient only for settings that still have active placeholders.
If a completed dormant release pinned a setting to `""`, recreating the applications keeps
it empty. After restoring the value and releasing the lock, run a normal release to
reactivate it and verify delivery. To switch email off, clear **both** provider keys,
reconcile the applications under the lock and confirm `email.dormant`. Complete a dormant
release before reactivation.

---

## Sentry error reporting

At bootstrap, `backend/src/main.ts` passes the backend DSN and release from `ConfigService`
to `initSentry` in `backend/src/common/sentry.ts`. Use a separate HTTPS EU project DSN
(`o<digits>.ingest.de.sentry.io`) for each application. An absent or invalid backend DSN
leaves capture disabled. SDK initialization and delivery failures must leave HTTP responses
unchanged.

`GlobalExceptionFilter` manually reports each unexpected 5xx once. Expected API and HTTP
exceptions bypass capture. Keep default integrations off to avoid automatic request data,
breadcrumbs and duplicate reports. Tracing and Replay are disabled. Both `beforeSend` hooks
allowlist event metadata, limit exception types to standard error class names (default `Error`)
and replace messages with a fixed generic message. They replace stack filenames with `<file>`
and function names with `<fn>`, retaining only integer line and column numbers from 0 to 999,999.
Never forward raw messages, request bodies, headers, cookies, URLs, query strings, fragments or user context.

Use `captureUnexpectedException` or `captureFrontendError`. Never call `Sentry.captureException`
directly outside these wrappers. Each calls its adjacent `sentry-guard.ts` before the SDK.
The guard hashes the normalized name and message plus up to five stack locations in memory.
It never logs or sends the fingerprint. Suppressed repeats do not extend the five minutes
after an admitted capture.

Each backend process admits 100 captures per rolling hour and warns once when further
reports are blocked. A new warning is possible after reporting resumes. Each replica has
its own budget and a restart resets it. The frontend allows 20 captures per tab session,
so totals grow with tabs and users. These limits count SDK capture attempts. Review SDK
internal recapture separately if changing the event scrubbing hooks.

Keep `@sentry/nestjs` and `@sentry/react` pinned to the same exact 10.x version. Version 11
removes `sendDefaultPii: false` and changes collection defaults. Review the serialized event
contents before upgrading.

## Public runtime configuration

`GET /api/v1/public-config` is unauthenticated, uses the default throttle and returns
`Cache-Control: public, max-age=300`. The controller in `backend/src/modules/public-config/`
returns exactly these fields:

```ts
{
  sentryDsn: string | null;
  cfBeaconToken: string | null;
  release: string | null;
  attributionEnabled: boolean;
  googleSignIn: boolean;              // both Google OAuth keys set
  emailLive: boolean;                 // resolveEmailConfig(...).config.status === "enabled"
  metaPixelId: string | null;
  googleTagId: string | null;
  googleAdsSignupLabel: string | null;
}
```

`emailLive` reuses the email module's own rule (`email/email.config.ts` → `resolveEmailConfig`:
a provider key and a valid `EMAIL_FROM`), so the UI never offers a reset link that cannot be sent.
`googleSignIn` and `emailLive` are booleans only; the OAuth secret and email keys never leave the
server. The pixel ids are validated at boot (see below) and returned trimmed, `null` when unset.

The browser fetches this once at startup without blocking render. A failed fetch leaves browser
integrations disabled. The frontend validates the four original fields as one strict shape and
each newer field on its own, so an older backend (without them) or one malformed id only switches
that feature off. Keep it independent of billing, whose fetch can be skipped. Allow five
minutes for cached responses after changes. Only the frontend DSN is public. Never fall back
to the backend DSN or expose either operator Telegram setting.

## Integration environment variables

All twelve settings are optional. Empty values disable the corresponding feature or omit its
release metadata. The release override maps them on the backend only. The browser receives
public values through the endpoint above, without frontend build arguments.

| Variable | Visibility | Purpose |
| --- | --- | --- |
| `SENTRY_DSN` | Private | Backend error reporting |
| `SENTRY_FRONTEND_DSN` | Public | `sentryDsn` for browser error reporting |
| `CF_BEACON_TOKEN` | Public | `cfBeaconToken` for Cloudflare Web Analytics |
| `ATTRIBUTION_ENABLED` | Public | `attributionEnabled` gates browser capture, storage, submission and backend persistence. Defaults to false. |
| `SENTRY_RELEASE` | Public | `release` identifies the deployed revision |
| `OPS_TELEGRAM_BOT_TOKEN` | Private | Operator alert bot credential |
| `OPS_TELEGRAM_CHAT_ID` | Private | Operator alert destination |
| `GOOGLE_OAUTH_CLIENT_ID` | Private (only `googleSignIn` is public) | Google sign-in OAuth client. Set both or neither: one alone stops the backend at boot (`env.schema.ts` refine). Redirect URI `{FRONTEND_URL}/api/v1/auth/google/callback` |
| `GOOGLE_OAUTH_CLIENT_SECRET` | Private | Pair of the above |
| `META_PIXEL_ID` | Public | `metaPixelId`; digits, 5–20 (`/^\d{5,20}$/`), else boot fails |
| `GOOGLE_TAG_ID` | Public | `googleTagId`; `G-` or `AW-` plus 4–20 of `A-Z0-9`, else boot fails |
| `GOOGLE_ADS_SIGNUP_LABEL` | Public | `googleAdsSignupLabel`, the Google Ads registration conversion label (`/^[\w-]{1,64}$/`); used only with an `AW-` tag |

**Deployment.** Under the deploy lock, `scripts/deploy-production.sh` probes eleven server settings (`INTEGRATION_KEYS`)
(plus the two trial settings, see *Own Start trial settings*) in the same private Compose render as email. Only presence flags leave the probe. Each
`release.override.json` stores a placeholder such as `${SENTRY_DSN:-}` for a nonblank value
and a literal `""` otherwise, masking older mappings. The script writes `SENTRY_RELEASE` directly
from the validated 40-character lowercase hexadecimal release SHA. Server env files cannot
override it.

A release warns (it does not stop) when exactly one of the two Google OAuth keys is set, since
the new backend would then refuse to start and the release would roll back.

**Activation.** Start with the eleven server settings absent or empty. Add previously empty
settings to the effective server env file and run a normal release. Leave
`ATTRIBUTION_ENABLED` empty until the owner approves activation after the privacy notice
period. Then set it to `true`. Explicit `false` disables attribution but creates a live
placeholder, so a later change to `true` triggers drift.

**Rotation or removal.** Changing an interpolated value trips the Compose hash or environment
check. Follow the [production email runbook](#production-email-runbook) for the same locked
recreation of backend and frontend with the recorded Compose chain. Avoid literal dollar
signs in values. Verify health and the affected integration. After removal, complete a release
with the value empty before adding it back. Image rollback retains the original chain and
does not restore edited env files.

## Operator Telegram alerts

Package D implements `OpsAlertsService` in `backend/src/common/ops-alerts/`. It reads
`OPS_TELEGRAM_BOT_TOKEN` and `OPS_TELEGRAM_CHAT_ID` through `ConfigService`. Alerts stay
disabled unless both are set. Keep operator credentials separate from customer Telegram
settings. Alert payloads contain only the category, internal identifier and plan.
`trial_cap` (identifier: the UTC day) fires once, from the grant that fills `TRIAL_DAILY_CAP`.

## Own Start trial settings

`TRIAL_ENABLED` (default true) and `TRIAL_DAILY_CAP` (default 50) are optional server settings.
They ride the same delivery as the integration settings above: `scripts/deploy-production.sh`
lists them in `TRIAL_KEYS`, part of `PROBE_KEYS`, so the locked probe maps a nonblank value as
`${TRIAL_ENABLED:-}` and pins an absent or blank one to `""`, which the backend reads as the
default. `TRIAL_ENABLED` accepts `true`/`false`/`1`/`0` in any case with surrounding spaces;
anything else stops the backend at boot. Set `TRIAL_ENABLED=false` in the server env file and run
a normal release to stop new trials (running ones continue); rotation and removal follow the
integration rules above. The per-IP counter has no setting: its HMAC key is derived from
`JWT_SECRET` (context `start-trial-ip:v1`), so rotating `JWT_SECRET` only restarts the 24-hour IP
windows (the promo-code log HMAC, context `promo-log:v1`, is derived the same way). The trial
uses its own fail-fast Redis client (`subscription/trial/trial-redis.ts`), like password reset.
**Redis down:** `POST /subscription/trial` is refused (`TRIAL_UNAVAILABLE`, logged
`trial.ip_check_failed on_failure=refuse`) and the status reports `unavailable`; the
registration grant skips the IP cap (logged `on_failure=grant`), so only `TRIAL_DAILY_CAP` bounds
sign-up trials until Redis is back. The grant transaction sets `lock_timeout = '2s'`; a timeout
is logged `trial.grant_lock_timeout` and the account stays Free.

**Runbook, trial-cap abuse.** The `trial_cap` alert fires once per UTC day, on the grant that fills
the cap. When it repeats on consecutive days without matching sign-up growth, lower
`TRIAL_DAILY_CAP` (`0` grants none) or set `TRIAL_ENABLED=false`, then run a normal release. The
kill switch stops only new trials: accounts already inside a trial keep Start until their
`trial_ends_at`. Never end running trials by a manual database write; that is a production data
change for the owner.

**Migration and rollback.** `AddStartTrial1794400000000` adds `user_subscriptions.trial_ends_at`
and `IDX_user_subscriptions_trial_ends_at` (partial, `WHERE trial_ends_at IS NOT NULL`); it is in
both `EXPECTED_MIGRATIONS` and `KNOWN_MIGRATIONS`. It is additive, so the deploy keeps it on an
image rollback, and the previous image ignores the column: **on an image rollback every account
inside its trial drops to Free** until the new image is back (nothing is lost; the trial resumes
with its original end). `down()` drops the index and the column, losing every trial and the
"trial used" marks, so it is not for production.

---

## Recipe: Add a New Endpoint

1. **Create DTO** (`backend/src/modules/[feature]/dto/[action]-[entity].dto.ts`)
   ```typescript
   export class CreateProductDto {
     @IsString()
     name: string;
     // ... more fields
   }
   ```

2. **Add route to controller** (`backend/src/modules/[feature]/[feature].controller.ts`)
   ```typescript
   @Post()
   @ApiOperation({ summary: "Create product" })
   @ApiResponse({ status: 201, type: Product })
   async create(
     @Body() dto: CreateProductDto,
     @Request() req: { user: User },
   ) {
     return this.productsService.create(dto, req.user);
   }
   ```

3. **Implement service method** (`backend/src/modules/[feature]/[feature].service.ts`)
   ```typescript
   async create(dto: CreateProductDto, user: User): Promise<Product> {
     // Quota check and insert commit together under the tenant's quota lock
     return this.productsRepository.manager.transaction(async (manager) => {
       await this.subscriptionService.assertCanCreateProductInTx(manager, user.id);
       const product = manager.create(Product, { ...dto, user_id: user.id });
       return manager.save(product);
     });
   }
   ```

4. **Contract** — run `yarn openapi:export` in `backend/` and commit `backend/openapi.json`. CI (`contract-test`) runs `node dist/openapi/generate-openapi.js --check`, which fails when the code and the committed contract differ or when a routed handler is missing from the document, then regenerates the frontend types and type-checks them. The exporter boots Nest in preview mode with forced test env (`NODE_ENV=test`, no migrations, billing off, `.invalid` DB/Redis hosts): no provider, queue, cron, migration, webhook or storage client runs, so it needs no services.

5. **Tests** — See `*.spec.ts` files for patterns. Minimal expectations:
   - Unhappy path: test that the error is thrown with correct HTTP status
   - Happy path: test that the entity is saved & returned

   **API e2e** (`yarn test:e2e`, `test/e2e/*`) truncates every table. `test/helpers/test-app.ts`
   refuses to compile the app unless `NODE_ENV=test` and `DB_NAME` ends in `_test`.

   **Isolated PostgreSQL suites** — `src/common/tenancy/tenant-data-source.pg.spec.ts` (tenant
   RLS, connection-context reset, transactions, and — on a fully migrated database — delayed
   explicit/repair regeneration that cannot restore a revoked share token or undo a concurrent
   void), `test/orders-audit.e2e-spec.ts`, `test/template-features-sql.e2e-spec.ts`,
   `test/products-concurrency.e2e-spec.ts` (stock precondition writes, lock-parked conflicts,
   product-quota races and rollback), `test/refresh-rotation.e2e-spec.ts` (single-use rotation
   under concurrency, hash-only successors, successor-insert rollback, expiry),
   `test/refresh-token-security.e2e-spec.ts` (inactive users, replay inside/after the grace window
   and family revocation, plaintext rows of a rolled-back image, logout, a password change racing a
   rotation parked on an advisory lock), `test/refresh-token-hash-migration.e2e-spec.ts`,
   `test/order-lifecycle.e2e-spec.ts`
   (confirm/approve/cancel races, cancel voiding documents and links, delayed workers after a
   cancel, rejected follow-ups), `test/order-profit-snapshot.e2e-spec.ts` (cost capture, profit from
   snapshots, unknown vs zero cost, daily gaps, sort order, cache versions),
   `test/idempotent-create.e2e-spec.ts` (product/recipient replay, concurrent same-key requests parked
   on the key lock, order/product/recipient keys of one value kept apart, replay at the product quota,
   refused creates not stored, expiry, other tenants, unchanged keyless create),
   `test/order-item-cost-migration.e2e-spec.ts`, `test/order-item-cost-backfill.e2e-spec.ts` and
   `test/db-roles.e2e-spec.ts` (the production role scripts: idempotency, drift detection, escalation
   denial, `pg_dump` per role, restore, the migration chain as the owner, and the gate's own SQL) —
   create and drop their own uniquely named
   databases and a `NOSUPERUSER NOBYPASSRLS` login role. Most of them run services as that role
   through the production tenant query context — `test/helpers/restricted-app-database.ts`
   (entity-synchronized schema plus the RLS policy migration) or `test/helpers/migrated-app-database.ts`
   (the full migration chain: functions, FORCE RLS policies, outbox and storage tables), both granted
   through the production `03-grants.sql` — and park concurrent calls on real row/table/advisory
   locks, polling `pg_stat_activity` instead of sleeping.
   Teardown goes through `teardownIsolatedPostgres` /
   `destroyDataSources`: every data source is settled independently, each database is dropped
   `WITH (FORCE)`, each role is dropped and the maintenance client is closed even when an earlier
   step fails; all failures are rethrown together. `test/helpers/isolated-postgres.ts` gates them:

   | Variable | Meaning |
   |---|---|
   | `AUDIT_PG_PORT=55439` / `TEMPLATE_PG_PORT=55447` | Opt-in; must be exactly that port. The host is always `127.0.0.1` |
   | `ISOLATED_PG_USER` (alias `TEMPLATE_PG_USER`) | Required admin user of the disposable cluster; there is no OS-username fallback |
   | `ISOLATED_PG_PASSWORD` | Optional admin password |
   | `REQUIRE_PG_SUITES=1` | A missing opt-in fails instead of skipping (CI `e2e-backend` sets it) |
   | Sentinel database `receiptmaster_isolated_pg_sentinel` | Must exist in the cluster; it marks the cluster as disposable (CI creates it before the suites) |

   Without an opt-in the suites skip; an incomplete or wrong opt-in fails with the reason. Each
   suite connects to the `postgres` maintenance database first and, before creating anything,
   refuses a cluster that lacks the sentinel database or contains `market_db` — so another
   project's cluster on the same port is refused too. Locally, in a cluster started only for these
   suites, for example:
   `docker run -d --rm --name pg-isolated -p 127.0.0.1:55439:5432 -p 127.0.0.1:55447:5432 -e POSTGRES_PASSWORD=postgres postgres:15-alpine`
   (check first that nothing else listens on those ports; the cluster must be PostgreSQL 13 or newer
   because teardown uses `DROP DATABASE … WITH (FORCE)`), then
   `docker exec pg-isolated psql -U postgres -c "CREATE DATABASE receiptmaster_isolated_pg_sentinel"`,
   then from `backend/`: `ISOLATED_PG_USER=postgres ISOLATED_PG_PASSWORD=postgres AUDIT_PG_PORT=55439 TEMPLATE_PG_PORT=55447 REQUIRE_PG_SUITES=1 yarn jest src/common/tenancy/tenant-data-source.pg.spec.ts`
   and `yarn jest --config test/jest-e2e.json --runInBand orders-audit template-features-sql products-concurrency refresh-rotation refresh-token-security refresh-token-hash-migration order-lifecycle order-profit-snapshot order-item-cost-migration order-item-cost-backfill idempotent-create`.
   `test/isolated-postgres-teardown.e2e-spec.ts` checks the failure-safe teardown with fakes and needs
   no database.
   Evidence written by the template e2e specs defaults to `os.tmpdir()`; set `TEMPLATE_EVIDENCE` to move it.

---

## Key Takeaways

- **Multi-tenant by design:** Every service method accepts `user: User`, filters by `user_id`, and the post-guard interceptor and query-runner context enforce it at the DB level
- **Type-safe errors:** Use `ApiErrors.*` constants; never expose internals
- **Async transactions:** For writes, use `dataSource.transaction()` to ensure atomicity and consistency
- **Cache invalidation:** On write, invalidate related cache entries to prevent stale data
- **Validation at boundaries:** DTOs validate input shape; services validate business rules
- **Cross-module imports:** If service A needs service B, import its module in A's module
- **Immutable patterns:** TypeORM handles this—use `.create()` and `.save()`, never mutate in place

---

## See Also

- [api-reference.md](./api-reference.md) — All HTTP endpoints, request/response shapes
- [business-logic.md](./business-logic.md) — Domain flows, subscriptions, billing, order lifecycle
- [frontend.md](./frontend.md) — React client, components, state management

### Explicit billing capability and releases

**Plan checks.** Read the plan through `subscription/plan-access.ts` (`readPlanLimits`,
`assertPlanFeature`, `isTemplateAllowed`, `isDocumentTypeAllowed`) with the `EntityManager` the code
already holds, or through `SubscriptionService` where it is injected. They enforce the effective
plan (`effectivePlanOf`: a running own trial reads as `pro`); only billing code reads the stored
`plan` (`paidPlanOf`). Never read `UserSubscription.plan` directly for a gate. Never compare plan names:
add a limit or a feature flag to `PLAN_LIMITS` and test that. A count limit is checked inside the
creating transaction under a per-user advisory lock (`assertCanCreate*InTx`). Unit specs with a
mocked manager either return a `UserSubscription` row from `findOne` or mock `readPlanLimits`;
the database suites run with `test/helpers/paid-plan-default.ts`, which makes an account without
a subscription row top-plan (`planDefaults.withoutSubscription`), so a suite about free limits
sets it back to `"free"` or inserts a row.

`BILLING_ENABLED` accepts only boolean true/false or exact strings `true`/`false`,
defaulting to false. Empty optional Creem settings are accepted while OFF; ON production
requires complete keys, product IDs and explicit production environment.
`CreemService` guards payment creation/portal, signature verification,
direct webhook handling and scheduled subscription downgrades. Stored entitlements and
quota enforcement remain independent. See `.github/DEPLOYMENT.md` and
`scripts/deploy-production.sh` for locked additive migration, verified backup, immutable
app-only deployment and retained-image rollback without production env rewrites.
A release turns payments on only when the repository variable `BILLING_ENABLED` is `true`: the
frontend image is built with billing on, the release override maps the Creem keys from the
server's environment file, and the release fails unless production then reports billing on.

The server's Compose file and `.env` are not updated by releases, so anything the new backend needs
from them belongs in `release_override()` in that script. `FRONTEND_URL` is set there as the literal
`PUBLIC_ORIGIN`, the same way as `BILLING_ENABLED`; credentials stay `${...}` placeholders. A new
required backend setting has to ship in the same change as its override entry, because the image and
the script deploy together and a backend that fails validation rolls the release back.
The [production email runbook](#production-email-runbook) explains why the override pins
unused email settings to empty strings and how to activate or rotate them.

After `DEPLOY PASS`, still under the deploy lock, the gate removes old application images so the
root disk does not fill up. It never runs in the precheck phase or on a failure or rollback path. It
keeps the last `RETAINED_RELEASES` (3) releases, counted from the `release.override.json` entries in
the Compose override chain because a rolled-back release leaves only a `rollback.override.json` there,
plus the old pair the current run captured. Images are kept whole, so every tag of a retained image
survives. Removal is `docker rmi` without force, on exact
`<registry>/receiptmaster-{backend,frontend}:<sha>` and
`receiptmaster-rollback-{backend,frontend}:<run>-<attempt>` tags only. `postgres`, `redis`,
`market-db-backup` and any other tag, including `latest`, are out of reach. Cleanup stops after
`IMAGE_CLEANUP_SECONDS`, and every failure only prints a `WARNING`, so a live release stays complete
and the next verified release retries. A server already below the precheck's free-space floor never
gets that far, so it needs one manual `docker rmi` of old tags first. Keep every
`/opt/market/releases/*` directory: precheck requires each override in the chain to exist, though
Compose resolves only the newest override's images, so removing old images does not affect the chain.

CI's `test-release-gate` job runs `python3 scripts/deploy-production.test.py` on pull requests and
pushes, and `build-and-deploy` needs it, so a failing gate test stops publication and deployment. The
real-Compose tests skip without `docker`, so the job checks for the Compose CLI first and fails
instead. Run the file locally before pushing a gate change; it needs `python3`, `node` and
`docker compose`, and it never contacts production.

## Rolling back the image after a document reissue

`ReissueVoidedDocuments1793100000000` and `ReissueVoidedQuotes1793200000000` only loosen a unique index, so they are additive and the deploy
script keeps them on a failed release. The old image does not know voided rows free a slot: once an
invoice, act or quote has been reissued, an order holds two rows of that type (the void one and the live
one) and the previous code, which looks up `(order, document_type)` without a status filter, may pick
either. Roll the image back before the first reissue is harmless; after it, either keep the new
image or revert the migrations, **`1793200000000` first, then `1793100000000`** (each `down` refuses while such orders exist for the types it covers, and the voided history is
never deleted to make it pass). After the first reissue of a quotation an order holds two `quote` rows, the voided one and the live one.

## Goods return note migration and deploy lists

`AddOrderItemReturnedQty1793300000000` adds `order_items.returned_qty integer NOT NULL DEFAULT 0` with `CHK_order_items_returned_qty_range` (`0 <= returned_qty <= qty`), so existing rows are valid without a backfill and the old image simply ignores the column. Add the name to both `EXPECTED_MIGRATIONS` and `KNOWN_MIGRATIONS` in `scripts/deploy-production.sh` (done; `KNOWN_MIGRATIONS` stays sorted). The deploy script's rollback notice warns that once a return note has been issued, `returned_qty` is the only record of the returned quantities, so reverting this migration refuses while any line has returned goods. The unique index of `receipts` already excludes `return_note` (since `AddReceiptDocumentType1792850000000`), so the type needs no index change, and `DocumentType.RETURN_NOTE` was already a value of the enum.

## Numbering format and signature/stamp migrations and deploy lists

Both migrations are additive; add the names to `EXPECTED_MIGRATIONS` and `KNOWN_MIGRATIONS` (kept sorted) in `scripts/deploy-production.sh` (done). Their `down` is real, and `deploy-production.sh`'s rollback notice says what an old image does not do.

- `DocumentNumberingFormat1793400000000` adds `document_counters.prefix varchar(16) NOT NULL DEFAULT ''`, `padding smallint NOT NULL DEFAULT 6`, `include_year boolean NOT NULL DEFAULT true`, with `CHK_document_counters_padding` (1 to 9) and `CHK_document_counters_prefix` (no trailing digit, none of `/ \ "` or control characters). Constant defaults, so no table rewrite and every existing row keeps printing `YYYY-NNNNNN`. The old image never reads the columns and keeps issuing `YYYY-NNNNNN` numbers from the same counters.
- `DocumentArtifactCreatedAt1793600000000` adds `document_artifacts.created_at timestamptz NOT NULL DEFAULT now()` (a stable default, no table rewrite; existing rows get the migration time, which only postpones their cleanup), the clock for dropping a failed upload's tombstone after `LATE_WRITE_WINDOW_MS`. The old image never reads it; `down` drops the column. It is listed in `EXPECTED_MIGRATIONS` and `KNOWN_MIGRATIONS` of `scripts/deploy-production.sh`, which refuse a history they do not know.
- `DocumentCounterYear1793700000000` (yearly numbering reset): adds `document_counters.reset_every_year boolean NOT NULL DEFAULT false` and `start_number integer NOT NULL DEFAULT 1` (CHECKs `CHK_document_counters_start_number` 1..2e9 and `CHK_document_counters_reset_needs_year`: `NOT reset_every_year OR include_year`) and the table `document_year_counters (user_id, document_type, year, value)` with FORCE RLS and the `tenant_isolation` policy (it joins the RLS list of `db/roles/04-verify.sql`). Defaults leave every existing account as it was; no backfill is needed because a year row is created lazily above the numbers already issued in that year, whatever their origin. `down` runs as a row-security-filtered owner: it creates temporary `TO CURRENT_USER` policies, raises each flat counter and `users.receipt_counter` (waybill) to the highest yearly value, drops them, then drops the table and columns. Listed in `EXPECTED_MIGRATIONS` and `KNOWN_MIGRATIONS` (kept sorted) of `scripts/deploy-production.sh`, whose rollback notice says an old image ignores the reset. Specs: `test/document-counter-year-migration.e2e-spec.ts` (up, down as a non-bypass owner, up, seeded legacy data) and the "yearly reset" block of `test/document-numbering.e2e-spec.ts` (border of the year, parallel draws, release, self-heal, RLS).
- `RecipientEmailUnique1793800000000` creates the partial unique index `IDX_recipients_user_email_unique` on `recipients (user_id, lower(email)) WHERE email IS NOT NULL AND email <> ''`. Before the index it dedups (never assuming clean data): in each group of one account's recipients sharing `lower(email)` only the newest row (`created_at`, then `id`) keeps its email, the others get `NULL`. It refuses to run when row security filters `recipients` for the migrating role (duplicates could hide). `down` drops the index; nulled emails are not restored. `RecipientsService` maps the index's 23505 to 409 `RECIPIENT_ALREADY_EXISTS` (`rejectingDuplicateEmail`). Listed in `EXPECTED_MIGRATIONS` and `KNOWN_MIGRATIONS` (sorted) of `scripts/deploy-production.sh`; an old image only answers a racing duplicate with 500 instead of 409. Spec: `test/recipient-email-unique-migration.e2e-spec.ts`.
- `AddOrderItemReturnedQty1793300000000` first counts order lines with a negative `qty` and stops with a message naming how to list them (the CHECK would fail anyway, but without saying which rows). `DocumentNumberingFormat1793400000000` prints the calendar year **in the document's time zone**, not UTC.
- `DocumentSignoffAssets1793500000000` adds `document_assets.kind` (`logo` default; `CHK_document_assets_kind` allows `logo`, `signature`, `stamp`), widens the width/height CHECKs from 600 to 800 (a signature is stored up to 800 px wide), adds nullable `user_settings.signature_asset_id` / `stamp_asset_id` (FK to `document_assets(id)`, `select: false` on the entity so settings reads and saves never touch them), creates the trigger function `document_settings_signoff_owner` (the asset belongs to the same user **and** has the column's kind) and tightens `document_settings_logo_owner` to `kind = 'logo'`. `down` drops the trigger/function/columns, restores the logo function, deletes signature/stamp rows (lifting FORCE row security for that statement; the owner role is otherwise subject to it) and restores the 600 px CHECKs.
- **Rolling the image back after `DocumentSignoffAssets1793500000000` is not harmless.** The old `collectExpired` does not know `signature_asset_id` / `stamp_asset_id`, so about 24 hours after the rollback it deletes the storage objects of the *active* signature and stamp (the rows stay, `state = 'deleting'`, because of the foreign key). Rolling forward again, `DocumentSignoffService.load` skips such an asset with a warning and documents generate without the image; the signature and stamp must be uploaded again. The deploy script's rollback notice says this. Reverting the migration itself deletes the rows but not the `signoffs/` objects, which stay orphaned until a bucket lifecycle rule or a manual cleanup removes them.
- Test suites that build the schema by hand (`test/template-features-sql.e2e-spec.ts`) must also apply this migration, because the `DocumentAsset` and `UserSettings` entities map its columns.
- Tests: `test/document-format-migrations.e2e-spec.ts` runs both up/down/up on a database built by the previous release, with data.

## Google sign-in migration, deploy lists and rollback

`AddGoogleSignIn1794600000000` (decision B2-D2) adds `users.google_sub varchar(255) NULL` with the partial unique index `UQ_users_google_sub` (`WHERE google_sub IS NOT NULL`) and `users.password_set boolean NOT NULL DEFAULT true`. `password` stays NOT NULL: an account created through Google stores a bcrypt hash of 32 random bytes. Both columns are `select: false` on the entity. Purely additive; `down` drops the index and both columns (every Google link is lost). `rm_app` writes both through its table-level grants on `users` (no row security there). Listed in `EXPECTED_MIGRATIONS` (timestamp order) and `KNOWN_MIGRATIONS` (sorted) of `scripts/deploy-production.sh`. Spec: `test/google-sign-in-migration.e2e-spec.ts`.

**Rollback.** The old image ignores both columns: password accounts are unaffected, but a Google-only account cannot sign in there (no Google routes, and its random password never matches) until a roll forward or a password reset (only once email is live). Revert order: roll the image back first; revert the migration only with an image without Google sign-in running, because an image with it answers 500 for Google-only accounts and wherever it reads `google_sub`/`password_set` on a schema without them. The deploy script's rollback notice says this.

## Service products migration, deploy lists and rollback

`AddServiceProducts1794700000000` (service-first, decisions SF-D2/SF-D4/SF-D10) adds three columns,
each `text NOT NULL DEFAULT 'goods'` with a CHECK (`CHK_<table>_<column>`, `IN ('goods', 'service')`):
`products.kind`, `order_items.kind` and `user_settings.business_mode`. Existing rows become goods;
there is no backfill inference (a product with zero stock or cost stays goods). `down()` follows the
`1793300000000` precedent: it needs a transaction, takes `ACCESS EXCLUSIVE` locks on the three
tables, refuses when row security would filter its checks, refuses while any row (soft-deleted
included) holds `service`, then drops the columns. Tests:
`test/service-products-migration.e2e-spec.ts`, `test/service-orders.e2e-spec.ts`.

- **Deploy lists:** the name is in both `EXPECTED_MIGRATIONS` and `KNOWN_MIGRATIONS` (kept sorted) in
  `scripts/deploy-production.sh`, covered by `scripts/deploy-production.test.py`.
- **No automatic rollback guard** (SF-D10 final, 2026-12-28). The plan's earlier guard that refused
  the automatic rollback once services existed was removed: no service rows can exist inside this
  release's deploy window, and later rollback targets already carry the migration. The deploy
  script's automatic rollback is unchanged and keeps the additive schema.
- **Manual rollback:** image first, schema kept. The rollback notice now says so: once service
  products or service order items exist, **roll forward** instead of going back to an image
  without this migration (the old image would treat services as stocked goods with 0 quantity;
  the `down()` refuses anyway while service data exists).
- Code that reads `kind` from a row that may predate the column treats a missing value as goods:
  idempotent replays of product creates and order repeats stored by the previous image, and the
  return-note ledger SQL (`COALESCE(to_jsonb(order_items)->>'kind', 'goods')`).
- `SettingsService.getOnboardingStatus` no longer creates a settings row on read. A business-mode
  write (`PUT /settings/business-mode`, onboarding completion) upserts the row inside a transaction
  that takes the same advisory lock as `DocumentConfigService.lock`, so a first mode save cannot
  slip between a concurrent settings lookup and company save.

## Document assets: kinds, references and the cleanup collector

`document_assets` holds every immutable tenant image: logos and, since stage 5, signatures and stamps (`kind`). Rules for code that touches it:

- **Always ask by kind.** `DocumentAssetsService.owned(userId, id, manager, lock, kind = "logo")` filters on `kind`, so `config.logo.assetId` can never resolve to a signature; `stageSignoff` and `readSignoff` use the same lease cycle (`reserveUpload` → upload → `settleUpload`) and a sha256 check on read. Object keys: `logos/{userId}/{assetId}.png` and `signoffs/{userId}/{assetId}.png` in the same private bucket; `LogoStorageService.uploadImmutable/readImmutable` take the prefix and `readImmutable` matches `^(logos|signoffs)/<userId>/<uuid>.png$` strictly.
- **Every new column that points at `document_assets` must be added to `collectExpired`**, both in the batch `NOT EXISTS` subquery and in the per-asset re-check. It now lists `user_settings.logo_asset_id`, `signature_asset_id`, `stamp_asset_id`, `document_presets.logo_asset_id` and `receipts.active_logo_asset_id / pending_logo_asset_id`. Forgetting one deletes the object 24 hours after upload while it is still in use; `test/document-signoff.e2e-spec.ts` ("never deletes the active signature or stamp") pins it.
- Replacing or removing a signature/stamp is `DocumentSignoffService`: storage work first, outside any transaction; then one transaction under `DocumentConfigService.lock` (the same advisory lock every settings write takes) that attaches the new asset, releases the old one (24 h grace) and updates the pointer.
- Documents never reference a signature/stamp asset: the bytes are embedded in the frozen HTML, and the snapshot keeps only ids and sha256 (`RenderSnapshot.signoff`).

### Signature and stamp in templates

`templates/document-blocks.ts` exports `SIGNOFF_PARTIALS` (`waybillSignoffStyles`, `waybillSignoff`) **separately** from `DOCUMENT_PARTIALS`; the "five slots exactly once" rule applies to `DOCUMENT_PARTIALS` only. `TemplateService` registers both maps. Only `standard`, `classic`, `minimal` and `corporate` carry `{{#if signoff}}{{> waybillSignoffStyles}}{{/if}}` in the style block and `{{#if signoff}}{{> waybillSignoff}}{{/if}}` before the footer; `getTemplateCapabilities(id).signoff` is true for exactly those. `DocumentRenderService.prepare(..., signoffSource)` ignores the images when `caps.signoff` is false, passes data URIs to `buildDocumentRenderData` for typed documents (`document.signatures.seller.image`, `document.signatures.stampImage` only when `layout.signatures.stamp`, `document.signatures.hasImages` for the CSS) and a `signoff` object (`signatureImage`, `stampImage`, `labels`) to a standard waybill's template data. Data URIs are built only on the server, from stored normalized PNGs.

**Embedded fonts.** Every style embeds NotoSans-Regular and NotoSans_Condensed-Bold (`src/assets/fonts`, loaded by `TemplateService.loadFonts`) as `url('data:font/ttf;base64,{{{fontRegular}}}')`. The triple stash is required: `{{…}}` HTML-escapes the base64 padding "=" to "&#x3D;", which a `<style>` element never decodes, so the regular font used to be an invalid data URL (ERR_INVALID_URL in previews) and PDFs printed regular text in whatever system font the host had. `renderTemplate` passes only base64 characters (`base64Font`), anything else becomes empty.

**Golden rule for template changes.** Every new optional block must keep the output of a document that does not use it byte-identical: put `{{#if}}`, `{{else}}` and `{{/if}}` each on its own line (Handlebars drops standalone block tags) and keep the `else` branch's indentation equal to the old line. `waybill-html-golden.spec.ts` and `document-layout.spec.ts` (sha256 per type x style x language) must pass **unchanged** after such a change; the new case gets its own digests (`services/document-signoff-render.spec.ts`, recorded for invoice/act/quote/waybill in the four styles). Digests of the image case must not depend on an encoder, so that spec uses fixed PNG bytes.

### Number format in code

`receipts/receipt-number.ts` exports `NumberFormat`, `DEFAULT_NUMBER_FORMAT`, the pure `formatDocumentNumber(format, value, year)`, `nextDocumentNumber` (returns `{ number, value }`) and `releaseDocumentNumber(manager, userId, type, value)` (by value; no parsing of the printed text). `ReceiptsService.runGeneration` keeps the whole `DrawnNumber` so a failure can hand the value back. `DocumentNumberingController`/`Service` live in the receipts module (the settings module cannot import receipts: cycle) and validate by hand (`parseUpdateNumbering`) so every refusal is a `400 VALIDATION_ERROR` naming the field, not the global pipe's generic `HTTP_EXCEPTION`.

## Documents list query

`GET /receipts` uses `ListDocumentsQueryDto` (`IntersectionType(PaginationDto, DateRangeDto)` plus `type`, `status`, trimmed `search`, calendar-checked `YYYY-MM-DD` dates, empty value = no filter; `offset` and `limit` are integers, `offset` at most 1,000,000 and `limit` at most 100, so `1e30` or `Infinity` is a 400, not a database error). `ReceiptsService.findAll` builds one QueryBuilder (`receipts r LEFT JOIN orders o … LEFT JOIN recipients rec`, `withDeleted()` plus an explicit `o.deleted_at IS NULL` so TypeORM does not turn a deleted order into `order: null`), selects only the order and recipient columns the response needs, passes the day bounds as `CAST(:d AS date)` (independent of the Node process's time zone), escapes LIKE wildcards with `containsPattern`, sorts by an allowlist with the id as tie-break, and pages with `offset/limit` (safe: both joins are to-one). No new index.

## Settings writes and logo images

Settings use a partial TypeORM `upsert` on the existing unique `userId`: only supplied columns participate in `ON CONFLICT DO UPDATE`, so independent field saves cannot replay stale whole-row snapshots. All settings request bodies use Zod schemas in `settings/dto/settings-input.ts` and map validation issues to the existing API error envelope. Combined footer updates validate both fields before one upsert. Seller requisites (`REQUISITE_KEYS` in `SettingsService`) are not document fields: `updateCompanyInfo` splits them off, and `DocumentConfigService.patchLegacy(userId, updates, passthrough)` writes them in the same transaction and lock after the config commit. They must never go through `updates`, because `legacyConfig` reads only the company fields it knows and `document_config` is parsed strictly; a requisite-only save is a plain upsert. Regression tests exercise detached in-memory snapshots, actual generated PostgreSQL SQL without a connection, and the real Nest HTTP controller against synthetic repositories.

LogoStorageService accepts validated PNG/JPEG/GIF/static SVG buffers and normalizes them through the backend runtime `sharp` dependency. Both uploads and legacy reads return real PNG bytes at the historical fixed key; reads do not mutate storage. SVG is decoded from memory without a base file, rejects active/external content, and is never served raw. Pixel/dimension/byte limits and a decoder timeout reduce abuse; they are not a hard process memory/CPU sandbox for native SVG metadata parsing.

FIX2 fencing: initial promotions take the same tenant advisory lock as creation and evict only oldest existing generated receipts when needed, so multiple queued initial candidates cannot exceed ten generated documents. Replacement reconciliation CAS includes observed processing state, active revision and pending ID; promotion/new candidates/void win. Workers emit progress only after a conditional observed-candidate claim, with no async gap before emission. Missing-path/hash repair uses SQL `IS NULL` guards.

Upload cleanup records now carry `upload_pending`, `cleanup_token` and capped retry attempts (unapplied migration `1792100000002-DocumentUploadFencing`). Across logos and PDFs, at most 25 live unexpired uploading leases per tenant may reserve intent, serialized separately from content transactions. Expired uncertain PUTs retain deleting tombstones and repeat reference-checked collection after 24 hours until the uploader settles. A rejected or failed PUT turns its lease into such a tombstone at once (`abandonUpload`, `document-storage-cleanup.ts`; the intent stays for a late write), so a storage outage cannot fill the 25 live slots and lock the tenant out of documents and image uploads for the 24 h lease. Deleting tombstones never consume upload capacity, including when collection extends their cleanup retry time; ordinary new uploads need no operational reconciliation. A tombstone of an unsettled PUT is kept for `LATE_WRITE_WINDOW_MS` (7 days after the upload started, `document-storage-sweep.ts`; the storage client times out after 60 s and the lease is 24 h, so a week is far beyond any real late write) and each daily pass deletes the object again; the first pass after the window deletes the object one last time and drops the row (`collectClaim`, using `created_at`, which `document_artifacts` has since `DocumentArtifactCreatedAt1793600000000`; `document_assets` always had it), so a failed upload no longer costs a delete every 24 h forever. Settlement fences expired uploaders and refreshes/recreates reference-aware cleanup intent with a new token. Collector finalization CAS cannot remove that refreshed intent. Each object failure moves its retry time by exponential backoff capped at 24 hours; each collector runs independently. No S3/browser work occurs in DB transactions. Migration backfills use temporary owner-only policies in a transaction and drop them before commit, preserving FORCE RLS. The settings logo-owner trigger covers changes to both logo pointer and tenant key.

Installed TypeORM MigrationExecutor uses its default `all` transaction mode for all three document migrations. Neither storage migration declares a per-migration transaction override; both backfill guards require an active transaction. Synthetic executor regressions cover ordered up/down, temporary owner-only SELECT/UPDATE policies removed before commit, and rollback without residual policies. Live PostgreSQL behavior remains an opt-in verification.

FIX4 retirement ordering: oldest eligible selection precedes stable-ID batch receipt locks/refetch (including select:false active/pending logo references and current PDF path), before any retirement lease or delete. Promotion/repair lock their current receipt before PDF attachment/retirement. Order-file deletion requires an explicit tenant and locks tenant before order, then the receipt batch; no external I/O runs under these locks. Synthetic wait-for regressions exercise precreation/promotion eviction against repair, stale pointer refetch and order deletion; live PostgreSQL remains opt-in.


## Client-supplied sort keys

Never index an allowlist literal with `sortBy` (`MAP[sortBy] || default`): `constructor`, `toString` and `__proto__` are inherited keys that resolve to functions and objects and reach the query builder. Use `common/utils/sort-column.util.ts::pickSortColumn(allowed, sortBy, fallback)` (own keys only, string values only); the orders, products, suppliers, recipients and documents (`receipts.service.ts`) lists all use it, each with a `__proto__` / `constructor` regression test.

## Public share page in nginx

`frontend/nginx.conf` has a dedicated `location ^~ /r/` for the share page: `Referrer-Policy: no-referrer` (the token in the URL must not leak in a `Referer`), `X-Robots-Tag: noindex, nofollow`, and the server-level security headers repeated, because an `add_header` inside a location replaces all inherited ones. It still serves the SPA (`try_files /index.html`). `src/modules/receipts/public-share-nginx.spec.ts` reads the file and pins these headers; verified with a local `nginx` against a copy of the config.

`location /api/` sets `client_max_body_size 7m;` (nginx's default is 1m): document requests may be 6 MiB (logo up to 5 MiB plus the payload field) and the same spec pins it. A stored time zone that is not an IANA name (including a fixed offset such as `+05:00`, which `Intl` accepts) is treated as unset by `accountTimeZone`, with the same `isIanaTimeZone` the document-config schema applies on save.

## Retention, numbers and the documents list: where the rules live

- Retention by the plan's per-type cap runs only at a successful first promotion (`ReceiptArtifactService.enforceRetention`), one document per promotion; creating a `PROCESSING` row never retires anything. `document-retention.ts::retentionAction` says which types are deleted and which keep their row and lose only their file (invoice, act, return note); `getRetention` reports the action with the document it would hit. For the shared waybill cap, count and select only rows with `content_purged_at IS NULL`. `waybillRetentionAction` reads `active_snapshot ? $1` with `document` as the parameter. Purge a primary candidate to preserve its number and order lock, and delete a standard candidate.
- A counter is never raised to the integer maximum: `raiseCounterToIssued` and the yearly first-draw lookup accept issued values up to `MAX_ACCEPTED_ISSUED_VALUE` (`MAX_COUNTER_VALUE - 1`, `receipt-number-sql.ts`), so the next draw still fits the `integer` column. A draw that would pass `MAX_COUNTER_VALUE` (SQLSTATE 22003) is refused with 409 `DOCUMENT_NUMBERS_EXHAUSTED` instead of a 500.
- `ReceiptsService` takes `ReceiptSnapshotService`, `ReceiptArtifactService`, `DocumentConfigService` and `DocumentRenderService` as required dependencies (no `@Optional()`); hand-built instances in specs pass them (or `undefined` where a suite never reaches them). Same-key generations are serialized once, by `generationMutex` in `generateDocument`; there is no second inner lock.
- `ReceiptsService.runGeneration` releases a drawn number only for failures before the document transaction or inside it, never for a number-index collision (23505) or a failed `COMMIT`; a collision triggers `raiseCounterToIssued` and one retry (`NumberCollisionRepaired`). `nextDocumentNumber(manager, userId, type, { timeZone, now? })` takes the document's time zone; `ReceiptSnapshotService.prepare` hands it the resolved `formatting.timeZone`.
- `frontend/nginx.conf` is the only nginx configuration (the legacy `nginx/nginx.conf` was never deployed and is deleted). It restores the client address from Cloudflare's `CF-Connecting-IP` for Cloudflare peers only and rate-limits `/api/`; `public-share-nginx.spec.ts` pins both, the `/r/` headers and the upload size.
- `GET /receipts` date bounds are `CAST(:date AS date)` converted with `AT TIME ZONE :zone` (zone from `account-time-zone.ts`), never JS `Date` objects.
