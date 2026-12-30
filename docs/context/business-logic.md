# Business Logic & Domain Model

**Last Updated:** 2026-12-30

This document describes the core business flows, entities, and rules that govern ReceiptMaster.

## Domain Entities & Relationships

```
User (subscription owner)
├── many Products        (owned by user, scoped to tenant)
├── many Recipients      (owned by user, scoped to tenant)
├── many Orders          (created by user)
├── many Receipts        (generated from orders)
└── one UserSubscription (plan, Creem integration)

Order
├── one Recipient        (to)
├── many OrderItems      (line items)
│   └── each OrderItem
│       └── one Product  (what was sold)
└── many Receipts        (generated documents)

Receipt
└── one Order            (source transaction)
```

All entities are tenant-scoped via `user_id` foreign key.

**Goods and services.** Every product has a `kind` (`goods` | `service`, NOT NULL, default `goods`,
migration `AddServiceProducts1794700000000`), and each order line freezes its product's kind in
`order_items.kind` when the line is written. Services never touch stock, have no purchase cost or
supplier, cannot be returned and get no automatic waybill; details in *Products* (§6), *Repeat
order*, the receipt sections and *Invariants* (§9). The account's **business mode**
(`user_settings.business_mode`) is a UI preference only (§7). Services are UAH-only for now
(owner decision SF-D1); the API does not enforce it, the UI only offers UAH.

---

## Core Flows

### 1. Order Lifecycle

**States:** DRAFT → CONFIRMED; DRAFT or CONFIRMED → CANCELLED (terminal). Deletion is separate.

File: `backend/src/modules/orders/entities/order.entity.ts`

```typescript
export enum OrderStatus {
  DRAFT = "draft",            // In progress, can be edited
  CONFIRMED = "confirmed",    // Locked, ready for receipt
  CANCELLED = "cancelled",    // Terminal status; the order stays as history (not deleted)
}
```

**Creation Flow:**

1. **Check Idempotency**
   - If `Idempotency-Key` is provided, lock it and replay the cached response before checking quota
   - Replays still work when the account has since reached its monthly order limit
   - Expires after 24 hours; response includes `X-Idempotency-Replayed: true`
   - File: `backend/src/modules/orders/entities/idempotency-key.entity.ts`

2. **Validate Subscription Limits**
   - Acquire a transaction-scoped advisory lock per user before counting monthly orders
   - This serializes creates across different products, including accounts with no subscription row
   - Reject an additional order beyond the plan limit with `ORDER_MONTHLY_LIMIT_EXCEEDED`
   - Cancelled and deleted orders do not count toward the month, so cancelling frees a place (it does not return the stock; only deleting the order does)
   - File: `backend/src/modules/subscription/subscription.service.ts::assertCanCreateOrderInTx()`

3. **Validate References**
   - Recipient must exist and belong to the user
   - Each Product in OrderItems must exist and belong to the user
   - Throw `RECIPIENT_NOT_FOUND` or `PRODUCT_NOT_FOUND` (naming the first missing product id) if missing
   - Reject duplicate `productId` entries and mixed product currencies with 400 `VALIDATION_ERROR`
   - Optional custom `unitPriceCents` is an integer from 0 to 2147483647; explicit zero is preserved;
     `qty` is an integer of at least 1
   - The order total must fit the `integer` columns (`total_cents`, `line_total_cents`): above
     2147483647 cents the create or update is 400 `VALIDATION_ERROR` (`items`) before any write

4. **Create Atomic Transaction**
   - Insert Order (DRAFT status)
   - Insert OrderItems for each line item, each freezing the locked product's purchase cost in
     `unit_cost_cents` (see *Historical profit* below) and its `kind`. A service line freezes
     `unit_cost_cents = null` (unknown profit), skips the stock check and deducts no stock
     (`order-item-cost.ts`, `orders.service.ts`)
   - Calculate total (subtotal + tax/discounts, if any)
   - Cache idempotency response

5. **Invalidate Dashboard Cache**
   - Clear dashboard metrics cache so next dashboard query is fresh

File: `backend/src/modules/orders/orders.service.ts::create()`

**Confirmation Flow:**

Only DRAFT orders can be confirmed. `confirm()` locks the order row (`FOR UPDATE`), checks DRAFT under
the lock and updates conditionally, so a cancel that committed first is seen and wins.
`approveBatch()` locks all its orders in id order (like `deleteBatch`) and checks DRAFT under the
locks. Once confirmed:
- Status changes to CONFIRMED
- Order is locked (cannot be edited)
- Can now generate Receipt
- Line costs are not re-read: they were frozen when the draft lines were written

**Auto-generated receipt (opt-in):** when `user_settings.autoGenerateReceipt` is on, `confirm()` and `approveBatch()` call `ReceiptsService.generateReceipt(orderId, user)` with default settings for every newly confirmed order, after the status change has committed. Calls are sequential (generation takes the per-tenant advisory lock). Any failure — plan limits, snapshot validation, a settings lookup error — is logged and swallowed: confirmation always succeeds and the manual "Generate receipt" path remains. Because the account keeps only the 10 newest generated receipts of each type, bulk-approving many orders with the flag on evicts older receipts (see the ten-generated-receipt limit in step 2 below). **Service-only orders are skipped:** `autoGenerateReceipts()` first reads which of the orders have at least one `kind = 'goods'` line and generates only for those (a failed lookup logs and skips the whole batch; confirmation still succeeds).

File: `backend/src/modules/orders/orders.service.ts::confirm()` / `autoGenerateReceipts()`

**Cancellation Flow:**

Cancellation is a status change to CANCELLED, allowed from DRAFT and from CONFIRMED (the UI offers
both). It is not a deletion and returns no stock. One transaction:

1. Tenant lock `pg_advisory_xact_lock(hashtextextended(userId, 1))` — the receipt generation/promotion
   lock — then the order row `FOR UPDATE` (404 if missing; `ORDER_ALREADY_CANCELLED` if cancelled).
2. Always (a DRAFT order may carry a quotation): `ReceiptsService.voidForCancellation()` locks the order's non-void receipts in id
   order and voids each (`void_reason = "order_cancelled"`, `voided_at`), revoking `public_token` and
   clearing `replacement_*` and every `pending_*` field. A pending logo that differs from the active one
   gets its 24 h cleanup grace; the active PDF, frozen content and active logo stay as history. The
   order's `is_locked` is left alone (a cancelled order is never edited again).
3. Conditional update to CANCELLED. After commit: dashboard cache invalidation, return `findOne`.

Receipts voided by hand before the cancel keep their own reason and timestamp. Stock comes back only
from deleting the order (single or batch), exactly once, cancelled or not.

Races (all PostgreSQL-tested in `test/order-lifecycle.e2e-spec.ts` unless noted):

| Concurrent with cancel | Outcome |
|---|---|
| confirm / `approveBatch` | order lock + DRAFT check under it: whichever commits second sees the other; a confirm can never resurrect a cancelled order |
| generation request (manual or auto) | precreation re-checks the type's allowed order status (CONFIRMED; DRAFT or CONFIRMED for a quotation) under tenant → order locks; if it committed first, the cancel voids its PROCESSING receipt; after the cancel it is rejected (auto-generation logs and swallows) |
| queued/in-flight render | claim, promotion (`CONFIRMED` check under tenant → order locks, `matches`) and `failed()` all no-op on a VOID receipt; the outbox deletes the entry; no `receipt.completed` event |
| regenerate / repair / share / manual void | 409 / conflict / 400 / 400 on the VOID receipt |
| edit / delete | order row lock; edit rejected (not DRAFT), delete restores stock once |
| eviction | runs under the same tenant lock |

Lock order everywhere: tenant → order → receipts → leases; manual void and repair start at the order
row and never take the tenant lock afterwards, so no cycle exists.

Deletion is a separate soft-delete operation:
- Lock live orders inside the transaction before restoring stock and setting `deleted_at`
- Single and overlapping batch deletes restore reserved quantities exactly once
- Batch order locks and affected product locks follow deterministic ID order
- Updating line items locks and persists the union of old/new products, so removed products regain stock
- Order updates/deletes invalidate dashboard caches

Files: `backend/src/modules/orders/orders.service.ts::cancel()`,
`backend/src/modules/receipts/receipts.service.ts::voidForCancellation()`

#### Repeat order ("Повторити за місяць")

`POST /orders/:id/repeat` copies an order for the next billing month (`OrderRepeatService`,
`order-repeat.ts`). What is copied: recipient, `productId`, `qty`, and each source line's own
`unit_price_cents`. Everything else is fresh, because the copy goes through the ordinary create
(`OrdersService.createInTransaction`, unchanged for `POST /orders`): new `order_number`, dates, line
costs, status DRAFT → CONFIRMED (`confirmInTransaction` when `confirm`), `is_locked = false`,
`returned_qty = 0`, no receipts or share links. Document numbers are not copied either: the client
issues the invoice and then the act through `POST /receipts/orders/:newId/documents`, and the
response's `contractRef` (the source's live act) and `actPeriod` prefill the act.

One transaction, in lock order: the repeat's idempotency key lock (`order-repeat:<sha256>`) → with
`topUpShortfall` the monthly-quota lock and the products `FOR UPDATE` in id order, adding exactly
`needed − available` per product and writing a `STOCK_TOP_UP` row to `audit_logs` → create (takes
the quota lock again, which PostgreSQL allows) → confirm. Any failure rolls the top-up back with it.

Rules:
- The order counts against the monthly quota like any create (402 when full).
- Another tenant's id or a deleted source is 404 `ORDER_NOT_FOUND`; a deleted recipient or product
  of the source gives the create's own 404 codes.
- A **cancelled source may be repeated**: cancelling voided its documents and freed its quota
  place, but its lines still describe the sale. Its voided act gives no `contractRef`. The client's
  "Повторити минулий місяць" picks the newest non-cancelled order of the previous month, else the
  newest non-cancelled order.
- The act period is the previous calendar month in the account's document time zone
  (`accountTimeZone`), editable in the dialog.
- Without `topUpShortfall`, a shortfall is the usual 400 quantity error. Only goods lines count
  stock: service lines never cause a shortfall and are never topped up (the top-up still locks
  every product of the source in id order, like create, to avoid deadlocks). A repeat replayed
  from a key stored before the migration reports its lines as goods.
- The client's "Повторити минулий місяць" follows the business mode: in service mode it picks only
  service orders (every line `kind = 'service'`), in goods mode the rule above is unchanged
  (`RepeatLastMonthButton.tsx`). The repeat preview ignores service quantities.
- The Free plan has no acts: the dialog shows the act locked, with a trial link while a trial is
  available and an upgrade link otherwise, and issues only what the plan allows. If a document fails after the copy (e.g. 422 missing requisites), the client
  opens the new order, whose document card offers Retry.

Tests: `orders/order-repeat.spec.ts`, `order-repeat.service.spec.ts`,
`test/order-repeat.e2e-spec.ts` (PostgreSQL, restricted role), `frontend/e2e/order-repeat.spec.mjs`.

---

### 2. Receipt & Invoice PDF Generation

**Retention cap:** an account keeps a number of generated documents **of each document type** set by its plan (`PlanLimits.documentsRetainedPerType`: 10, 100, or all). The cap is enforced when a document is **promoted** to `GENERATED` (`ReceiptArtifactService.enforceRetention`, under the tenant lock), never when its row is created, so a generation that fails costs nobody their place. **One promotion retires at most one document** (`RETIRED_PER_PROMOTION`): an account far over the cap (after a downgrade, or for a type that had no cap before plans set one) stops growing instead of losing everything above the cap with its next document; types the plan cannot create are never trimmed. What "retire" means depends on the type (`document-retention.ts::retentionAction`). **Standard waybill, sales receipt, packing list and quotation are deleted** (`evictOverCap`): the row goes with its PDF, number and public link. Both waybill forms share one cap. When the oldest eligible waybill is primary, `evictOverCap` purges its content and retains the row, number, active snapshot and order lock. Only unpurged waybills count and qualify for retirement. **Invoice, act and return note are purged** (`purgeOverCap`): deleting an invoice or act would free its one-per-order slot (the same order could be invoiced twice under another number) and a return note is the record behind the quantities counted on the order lines, so the row stays with its number and `active_snapshot`, while the PDF, frozen HTML, logo lease, pending replacement and `public_token` go and `receipts.content_purged_at` is set. A purged record no longer counts towards the cap; its download, share and regeneration answer 410 `DOCUMENT_CONTENT_PURGED`, projections carry `purged: true`, and it can still be voided. A record whose replacement is being rendered is skipped for that promotion, and a queued candidate is dropped if its record was purged meanwhile. `GET /receipts/retention` (`?type=`, default `waybill`) returns `{ limit, count, action, replaces }` with `limit: null` on a plan that keeps everything; before a manual generation at the cap the UI asks for confirmation, naming the document that will be replaced or lose its file; Confirm / bulk Approve with auto-generate on show a notice afterwards instead. The backend itself never asks.

**Document numbers** (`"2026-000007"` by default) are per account **and per document type**: `receipts/receipt-number.ts::nextDocumentNumber(manager, userId, type)` upserts the `(user_id, document_type)` row of `document_counters` in one statement (`INSERT … ON CONFLICT DO UPDATE … RETURNING value, prefix, padding, include_year`, so concurrent generations queue on that row, including the first insert, and never collide; a number is never reused, even after the retention cap evicts its document). It returns `{ number, value }`: the format is read in the same statement as the value, so a prefix change racing a draw yields a whole old or whole new number. Uniqueness is `(user_id, document_type, number)`; nothing looks a document up by number (public links use `public_token`, the API uses ids), and the download file name carries the type: `receipt-<number>.pdf` for a waybill, `<type>-<number>.pdf` for every other type (`invoice-…`, `act-…`, `quote-…`, `sales_receipt-…`, `packing_list-…`, `return_note-…`; `receipts.service.ts`), so equal numbers of two types never share a file name. An invoice and a waybill may both be `2026-000001`.

*Format and start.* Each counter row also holds `prefix` (`varchar(16)`, default `''`), `padding` (1 to 9, default 6) and `include_year` (default true); `formatDocumentNumber(format, value, year)` prints `prefix + separator + (includeYear ? "<year>-" : "") + String(value).padStart(padding, "0")`, where `separator` is `"-"` when the (trimmed) prefix ends in a letter or digit and empty when it already ends in `. _ -` or a space: the prefix is trimmed on save, so `"КП "` is stored as `КП` and prints `КП-2026-000001`, not `КП2026-000001` (the same function backs the `nextNumber` preview, so preview and issued number agree). The separator is applied to new draws only: numbers already issued are never rewritten, and a counter row whose stored prefix is a letter prefix without a separator starts printing the `-` from its next number (a different text from every number issued before, so nothing collides). The defaults reproduce the historical `YYYY-NNNNNN` byte for byte, so accounts that never touch the setting see no change. `DocumentNumberingService` (`receipts/document-numbering.service.ts`, routes under `/settings/document-numbering`) saves a format and may raise the counter (`startNumber`) in one transaction that locks the counter row, then (waybill) the user row, the same order `BUMP_WAYBILL_COUNTER` takes them in. The effective counter is `GREATEST(document_counters.value, users.receipt_counter)` for a waybill, plain `value` otherwise; a start below `effective + 1` is `409 NUMBERING_START_TOO_LOW` (`minStart = effective + 1`) and saves nothing. A start only ever raises the counter; for a waybill it raises `users.receipt_counter` as well. The number is frozen into `receipts.number` and the HTML at the draw; changing the format later never renumbers a document. A retry of a FAILED document keeps its number (if the slot row found under the lock carries another number than the one the candidate was built around, the request is a `409 Generation changed; refresh and retry` and the drawn number is handed back, so a PDF never shows a number its document lacks); a voided invoice/act/quotation issued again draws a new number in the format that applies then. The counter column is a 32-bit integer: a self-heal never raises it to the maximum (a hand-made number at `2147483647` is ignored), and a draw past the maximum is refused with 409 `DOCUMENT_NUMBERS_EXHAUSTED`, no number drawn.

*Yearly reset (optional, off by default).* `document_counters.reset_every_year` (default false, `resetEveryYear` in the numbering settings) makes the counter per (account, type, **year**), the year being the one printed in the number (document time zone, below). The yearly values live in `document_year_counters (user_id, document_type, year, value)` (FORCE RLS, created lazily); `document_counters.start_number` (default 1) is the value a new year starts at. `nextDocumentNumber` takes the year as `$3` and does the whole draw in one statement: the format row is upserted (its flat `value` is left untouched while the reset is on), then the year row is inserted or bumped with `ON CONFLICT (user_id, document_type, year) DO UPDATE value = value + 1`. A new year's row is created at `GREATEST(start_number - 1, highest value already issued in that year) + 1`, the second part read from `receipts` (numbers ending in `YYYY-<digits>`, at most 10 digits and 2 147 483 647) **only when the row is missing**; so the first draw of 1 January (document zone) is `…-000001` (or the start number), two parallel draws across the border get different numbers per year with no gaps, and numbers issued before the switch was turned on, by an older image or by hand are never repeated. The result is `DrawnNumber { number, value, year? }`; `year` is set for a yearly draw so `releaseDocumentNumber(…, year)` and `raiseCounterToIssued(…, year)` (the collision self-heal) act on that year's row only. The reset **requires `includeYear`** (a unique index on `receipts` has no year column, so `000001` of two years would collide): `400 VALIDATION_ERROR` on `resetEveryYear`, and the `CHK_document_counters_reset_needs_year` constraint. Settings semantics: `PUT` leaves the saved switch alone when `resetEveryYear` is omitted; `minStart`/`nextValue` describe the current year while it is on; a `startNumber` below the current year's next value is `409 NUMBERING_START_TOO_LOW`; the saved start number is what every later year starts at. Turning the reset off raises the flat counter to the current year's value (so the flat counter never issues a number the year counter already did). The waybill under the reset neither reads nor writes `users.receipt_counter`. With the switch off nothing reads `document_year_counters` and numbering is exactly as before.

*The year* is the calendar year **in the document's time zone** (`formatting.timeZone`, `Europe/Kyiv` for an account without a saved configuration), not UTC: `documentYear(now, timeZone)` in `receipt-number.ts` (via `issueDateIn`), so the number and the date printed next to it always agree (31 December 22:30 UTC is already 2027 in Kyiv). The zone is known only after the configuration is resolved, so every type (the waybill too) draws its number inside `ReceiptSnapshotService.prepare`, after the logo is staged; the preview `nextNumber` of the numbering settings uses the account's zone as well (`receipts/account-time-zone.ts`, which ignores a stored zone that is not an IANA name).

*Invariant: a prefix never ends with a digit.* Allowed prefix characters are letters, digits, `. _ -` and space (trimmed); `/ \ "` and control characters are refused (they would break the download file name and HTML attributes). Because the prefix ends in a non-digit, every number ends in exactly one maximal digit run, and that run is the counter value; so two different formats can never print the same text for different values (`A` + `2026-000001` and `A2026-` + `000001` are the same value 1, which a counter never issues twice), and the unique index on receipts needs no knowledge of formats. The rule is enforced three times: the DTO (`VALIDATION_ERROR`, field `prefix`), the migration's `CHECK` constraints (`CHK_document_counters_prefix`, `CHK_document_counters_padding`) and the unit test over several formats.

*Releasing a number.* A number is handed back only when it certainly never reached a committed document: a failure before the document transaction, or inside it (rolled back). It is **not** handed back when the insert collides on the number index (`IDX_receipts_user_type_number`, SQLSTATE 23505: the number exists, releasing would hand the same value out again) or when `COMMIT` itself fails (it may have landed; a gap is harmless, a reused number is not). **Self-heal:** (`raiseCounterToIssued` and `releaseDocumentNumber` read their `UPDATE … RETURNING` through a `WITH … SELECT` wrapper: the postgres driver answers a bare `UPDATE … RETURNING` with `[rows, count]`, not the rows, which once made the repair read `NaN` and `release` report `true` for every non-waybill type; `test/document-counter-repair.e2e-spec.ts` proves both on a real server.) On a number collision `raiseCounterToIssued` locks the counter row (then, for a waybill, the user row), raises the counter to the highest counter value found in the account's numbers of that type (the whole trailing digit run, up to 10 digits and at most 2 147 483 647, the `integer` column; never lowers; waybill also raises `users.receipt_counter`) and the generation is retried once with a fresh number; a second collision is `409`. The hand-back is a compare-and-set decrement by **value** (`releaseDocumentNumber(manager, userId, type, value)`: `WHERE value = $drawn`), which only works while no later number was drawn; otherwise a gap stays. It no longer parses the printed number, so it works for every format. Waybill numbers also keep `users.receipt_counter` in step for one release so an image rolled back without reverting the migration cannot reissue a number. Migration `DocumentCounters1792900000000` seeded each account's waybill counter with the higher of its old `receipt_counter` and the highest number it holds; `PerAccountReceiptNumbers1792700000000` earlier made numbers per account (the old global `generate_receipt_number()` function and sequence remain unused).

*Rollback.* `DocumentNumberingFormat1793400000000` is additive. An older image ignores the format columns and keeps issuing `YYYY-NNNNNN` from the same counters (still unique, since the old numbers are in the same value space); the deploy script's rollback note says so. Its `down` drops the constraints and columns, losing the saved formats. `DocumentCounterYear1793700000000` is additive too (two defaulted columns on `document_counters`, one new table); an older image ignores them. Its `down` first raises each flat counter (and the legacy waybill counter) to the highest yearly value, using temporary `TO CURRENT_USER` policies because both tables force row security against the owner role, then drops the table and columns (saved reset switches and year counters are lost).

**Dates in documents:** the live render path (`DocumentRenderService.prepare`) formats order date and "generated at" with `formatDocumentDate` and the saved document formatting (language, locale, style, hour cycle, one time zone for both). `TemplateService.prepareTemplateData` takes the same `Formatting` (default `DEFAULT_DOCUMENT_FORMATTING`, UTC; the live path for an account without saved `documentConfig` uses `legacyConfig`, i.e. `Europe/Kyiv`) so the `pdf-test` template preview and legacy `PdfGeneratorService` cannot drift to the server's locale/time zone. The old React-PDF `standard`/`compact` templates were unreachable and are deleted. The Telegram bot's order confirmation is Russian-only by design (`ru-RU`).

**Statuses** (`ReceiptStatus`): `PROCESSING` → `GENERATED`, or `FAILED`; a generated
receipt can later be `VOID`. A receipt has a `document_type` (`DocumentType`: `waybill`,
`invoice`, `quote`, `act`, `sales_receipt`, `packing_list`, `return_note`; default `waybill`, the
видаткова накладна). An order carries **one live receipt row per type** (partial unique index
`IDX_receipts_order_document_type` on `(order_id, document_type)`, excluding `return_note`, which an
order may carry several of, and excluding `VOID` invoice, act and quote rows, which are history and free the slot for a reissue; a voided waybill, sales receipt or packing list keeps its slot, so the database itself refuses to issue those again), so a retry reuses the same
live row rather than inserting a new one. A voided **invoice, act or quotation** frees its slot: generating the
type again inserts a fresh row with a new number from the type's counter, the buyer and seller read
from current data, never from the voided document, which stays untouched (PDF kept, share link
revoked). A voided waybill, sales receipt or packing list stays closed and still answers
`DOCUMENT_ALREADY_EXISTS` (`REISSUABLE_DOCUMENT_TYPES` in `receipts/document-types.ts`). Because that void
is final for the order, only an issued (`GENERATED`) waybill, sales receipt or packing list can be voided
by hand: voiding one still `PROCESSING` or `FAILED` is a 409 `DOCUMENT_NOT_VOIDABLE` (retry the
generation instead). Invoices, acts, quotations and return notes can be voided in any live status, as before. Every lookup by
`(order, type)` in the generation path filters out `VOID` rows, so a retry resumes only its own live row.
`waybill`, `invoice` (рахунок на оплату), `act` (акт виконаних робіт), `sales_receipt` (товарний чек), `packing_list` (пакувальний лист) and `quote` (комерційна пропозиція) are generated, through one pipeline
(`ReceiptsService.generateDocument`; `generateReceipt` is the waybill wrapper): lookups, numbering, retention
and the unique row are all per type. `return_note` (накладна на повернення товару) is generated through the same pipeline but is the one type an order may carry several of (`multiplePerOrder` in its spec; see *Goods return note*). Per-type rules live in
`receipts/document-types.ts` (`DOCUMENT_TYPE_SPECS`: allowed order statuses, locking, required requisites,
warnings, heading, `layout`: party roles, payment block, completion statement, `money`, `notice` (`nonFiscalNotice` for the sales receipt, `quoteNotice` for the quotation, `returnNotice` for the return note, otherwise `null`), optional `grandTotalLabel` (`offerTotal` quotation, `saleTotal` sales receipt and primary waybill, `returnTotal` return note), optional `unknownVatNotice` (invoice, act and primary waybill), `itemsHeading` (`workDescription` for the act, `goodsDescription` for the primary waybill, `itemDescription` otherwise), `itemUnit` (`unitService` for the act, `unitPiece` otherwise), `buyerAddress`, `signatures` (seller/buyer heading keys and whether the caption mentions a seal), allowed HTML styles; invariant, tested: `requiresMoney === layout.money`); every typed document except the quotation needs a CONFIRMED order; all of them are available on every plan and are never
auto-generated (only the standard waybill is, on confirm, and only for an order with at least one goods line). The invoice, act, sales receipt and packing list lock the order; the quotation and the return note do not (see *Order lock*). The quotation also takes a DRAFT order (the order-status gate in `generateDocument`, the promotion in `ReceiptArtifactService.execute` and the repair all read `allowedOrderStatuses` of the receipt's own type, not a hard-coded CONFIRMED). Numbering is per type (see *Document numbers*); the retention cap is per type.

**Waybill forms.** Both use one slot, one counter and the same confirmed-order lock. One-click, legacy and automatic creation use the standard form. The generic route selects the primary form with `details: { form: "primary" }`. The first attempt fixes the form. A generic request for the other form returns 409 `WAYBILL_FORM_CONFLICT` before preflight, including on failed rows. A voided waybill always returns 409 `RECEIPT_ALREADY_EXISTS`. Retrying a failed primary with only the form selector reuses the frozen candidate. Legacy retries and replacements preserve the frozen form.

The primary waybill uses `PRIMARY_WAYBILL_SPEC` in standard, classic, minimal and corporate. Its fixed heading is «Видаткова накладна» / «Расходная накладная» / "Delivery Note". It prints supplier and buyer, goods in pieces (шт.), totals with VAT and amount in words, and Відвантажив / Отримав signatures with М.П. It omits payment details. Seller name and tax ID are mandatory, as is VAT ID for a payer. Unknown VAT status and missing buyer tax ID produce warnings. The free `vydatkova-nakladna` tool uses this layout in Ukrainian and UAH.

**Invoice and act layout:** only `standard`, `classic`, `minimal` and `corporate` carry them (`layout.allowedStyles`; other styles are `DOCUMENT_TEMPLATE_UNSUPPORTED`). `services/document-view.ts::buildDocumentRenderData` turns the frozen document and the order into the `document` view the blocks print. Invoice: supplier and payer (code with its ЄДРПОУ/РНОКПП label, address, ІПН of a VAT payer), payment details (IBAN printed in groups of four, "UA21 3223 …", while the stored value keeps no spaces (`groupIban`); bank; SWIFT/BIC — the optional seller `companySwift`, frozen with the seller requisites — printed once in the payment block when set and visible (`isShown("companySwift")`; header suppression stays, so it never repeats in the header); payment purpose "Оплата згідно з рахунком № … від 10.11.2026"; МФО is not printed), totals, amount in words, due date, issuer signature. Act: contractor and customer, completion statement, contract, period, two signature columns, М.П. The completion sentence is the language default unless `details.completionText` is set (below). VAT: `seller.vatPayer === true` splits the (VAT-inclusive) total with `calculateVatBreakdown(mode: "included", rate)`, prints "Сума без ПДВ" (the total less the VAT, the same rounding, so the two always add up) before "У тому числі ПДВ (20%)" on every money document, and renames the price columns "… з ПДВ"; `false` prints "Без ПДВ"; unknown prints "Інформація про ПДВ не зазначена" / "Информация об НДС не указана" / "VAT information not specified" on the invoice, act and primary waybill (`layout.unknownVatNotice`) and nothing about VAT on the other types. The rate is `UA_VAT_RATE_PERCENT` (20, assumed not configurable yet), frozen in `FrozenDocument.vatRatePercent`. The builder refuses an order whose `total_cents` differs from the sum of its lines, but only for a document that prints money (`layout.money`): a packing list never fails on a bad order total, and no VAT is computed for it. The document date shown is the frozen issue date, not the order date.

**Items table of typed documents.** All four styles print a unit-of-measure column ("Од. вим." / "Ед. изм." / "Unit") on every typed document (`{{#if document}}` header and cell, class `doc-unit`, so a standard waybill's HTML is unchanged); every line reads "шт." / "шт." / "pcs", the act's "посл." / "усл." / "service" (`DocumentView.itemUnit` from `layout.itemUnit`). **Per-line unit on invoices:** an invoice line whose frozen `kind` is `service` prints the service unit (`labels.unitService`) instead, so a mixed invoice shows both; legacy lines without `kind` are goods (`document-render.service.ts`). No configurable units. The description column is "Найменування робіт (послуг)" / "Наименование работ (услуг)" / "Description of work (services)" on the act and the neutral "Опис" / "Описание" / "Description" on every other type, in every style (`translationOverrides.description` and `productName`; Corporate used to print "Назва товару"); the Corporate price column is "Ціна" / "Цена" / "Price" (`rate`), renamed "… з ПДВ" for a VAT payer like the other styles. **Buyer signature column** (act "Від Замовника", packing list "Отримав", return note "Повернув"): the buyer's organisation above the signature line, the usual caption, then a second blank line captioned "посада, ПІБ" / "должность, ФИО" / "position, full name" for the person who signs (`signatures.buyer.nameCaption`).

**Tax codes and the act's VAT id.** The parties block prints a seller's or buyer's code only when its kind is known (`taxIdKind` is `edrpou` or `rnokpp`, so the label «ЄДРПОУ» / «РНОКПП» is true); a code of unknown kind is hidden rather than printed under no label (`document-view.ts`). The act now requires `seller.vatId` from a VAT payer, like the invoice, sales receipt and quotation (`requiresVatIdForPayer: true` in `document-types.ts`); a missing one is `422 DOCUMENT_REQUISITES_MISSING` with `seller.vatId` in `fields`.

**Sales receipt (товарний чек) and packing list (пакувальний лист):** both CONFIRMED-only, locking (the sales receipt is on every plan, the packing list not on free), never auto-generated, styles `standard`/`classic`/`minimal`/`corporate` only (`thermal`/`delivery` are `DOCUMENT_TEMPLATE_UNSUPPORTED`), no `details`. The sales receipt is explicitly **not a fiscal document**: it prints the notice "Не є фіскальним документом і не замінює розрахунковий документ РРО/ПРРО" / "Не является фискальным документом и не заменяет расчётный документ РРО/ПРРО" / "Not a fiscal receipt; does not replace a settlement document issued by a cash register (RRO/PRRO)." above the parties (the forbidden-wording spec exempts exactly this English sentence through its `ALLOWED_SENTENCES` list; any other "cash" or "fiscal receipt" still fails), does not replace a РРО/ПРРО receipt and is never called a cash or fiscal receipt anywhere (a spec scans labels, templates and locales for those words). It has seller/buyer parties, the invoice's items, totals, VAT lines (payer: "У тому числі ПДВ (20%)", non-payer "Без ПДВ") and amount in words, no payment block, and a single seller signature captioned "Підпис" without a seal. Hard requisite: `seller.name` (plus `seller.vatId` for a VAT payer); warnings `seller.taxId`, `seller.vatPayer`. The packing list is a **no-money** document (`layout.money === false`): shipper/consignee parties (the consignee's address is the delivery address, then the legal one), items with quantities only, a summary "Найменувань / Загальна кількість", no VAT line of the seller, signatures "Відправив"/"Отримав" (with the "посада, ПІБ" line under the consignee's). Hard requisite: `seller.name` only. `DocumentView.hidesItemPrices` makes the four styles drop the price and amount columns (`{{#unless document.hidesItemPrices}}`), and `DocumentRenderService.prepare` passes empty price strings to the template, so no price reaches the frozen HTML (and therefore the PDF). The public projection of a packing list is built with `money: false`: no `subtotal_cents`/`total_cents`, items reduced to `product_name` and `qty` (the same stripping the `delivery` style gets). Fixed headings: Товарний чек / Товарный чек / Sales Receipt; Пакувальний лист / Упаковочный лист / Packing List. A packing list locks its order although it carries no money.

**Quotation (комерційна пропозиція, `quote`):** an offer, not a bill. Order status DRAFT or CONFIRMED (CANCELLED is `ORDER_CANNOT_BE_MODIFIED`), **non-locking** (the order stays editable; issuing a quotation on a draft and then editing the order leaves the frozen quotation as it was, replace it to refresh), not on the free plan, never auto-generated, styles `standard`/`classic`/`minimal`/`corporate` only. Own number counter (`YYYY-NNNNNN`), file `quote-<number>.pdf`, heading Комерційна пропозиція / Коммерческое предложение / Quotation. `details` (strict; unknown keys such as `dueDate` or `paymentTermDays` are a 400): `validUntil` (calendar date), `paymentTerms`, `deliveryTerms` (trimmed text, 1..300 chars, `QUOTE_TERMS_MAX_LENGTH`). `frozen-document.ts::resolveQuoteDetails`: without `validUntil` the server uses issue date + 14 days (`QUOTE_DEFAULT_VALIDITY_DAYS`, `validUntilSource: "default"`, else `"request_date"`); the issue date is the calendar day in `formatting.timeZone` (an account without saved formatting gets `DEFAULT_DOCUMENT_TIME_ZONE = "Europe/Kyiv"` from `legacyConfig`, never the server's own zone, so 23:30 UTC on 2 Nov is already 3 Nov); the date must be neither before the issue date nor later than issue date + 365 days (`QUOTE_MAX_VALIDITY_DAYS`), otherwise `400 VALIDATION_ERROR` ("Validation error for details.validUntil: must not be earlier than the issue date" / "…: must be within 365 days of the issue date"), always in preflight, so no number is burned. The resolved details live in `active_snapshot.document.details` (no DB column); a replacement carries them over unchanged (`carryOver.details`), a FAILED retry re-resolves them from the new request. Requisites: hard `seller.name` (plus `seller.vatId` for a VAT payer), warnings `seller.taxId`, `seller.legalForm`, `seller.vatPayer`; no IBAN, no buyer requirement. Layout: supplier/buyer parties, the notice "Комерційна пропозиція не є рахунком. Для оплати буде виставлено рахунок." / "Коммерческое предложение не является счётом. Для оплаты будет выставлен счёт." / "This quotation is not an invoice. An invoice will be issued for payment." (`quoteNotice`) above them, items, totals with the VAT lines like an invoice but the last line is "Загальна вартість" (`offerTotal`, set through `layout.grandTotalLabel`; the invoice keeps "Всього до сплати", the sales receipt prints the neutral "Всього" / `saleTotal`, the return note "Вартість повернутого товару"), amount in words, **no payment block**, then "Пропозиція дійсна до" and the optional "Умови оплати" / "Умови поставки" (`DocumentView.offer`, printed by the `documentClosing` partial under `{{#if document.offer}}`), one supplier signature "Від Постачальника" with "Підпис / М.П.". It is reissuable (`REISSUABLE_DOCUMENT_TYPES`), so voiding frees the slot and the order may carry the voided row plus a live one. Cancelling the order (DRAFT or CONFIRMED) voids a live quotation with the other documents (`order_cancelled`, link revoked). Deleting the order (`remove` / `deleteBatch`) does not void anything but revokes the public link of every document the order carries (`ReceiptsService.revokePublicLinksForOrders`, `public_token = null`, same transaction, before the soft delete). Voiding a quotation never unlocks an order that a waybill or invoice still locks. **Stale quotation:** because the quotation is non-locking, a DRAFT order can be edited after it was issued and the frozen PDF then no longer matches the order; the product does not void or refresh it. The frontend warns instead (before saving in the edit form, and with a notice after), telling the user to void the quotation and issue a new one (`orders.staleQuoteWarning` / `orders.staleQuoteSaved`). The create dialog counts the suggested validity date from "today" in the account's `formatting.timeZone` (fallback `Europe/Kyiv`), matching the server's issue date. User-facing wording for `deliveryTerms` is «Умови поставки» / «Условия поставки» / "Delivery terms", as in the PDF. The Terms of Service and Privacy Policy describe the quotation as an informational offer, not an invoice, primary document or basis for payment/accounting, and list it among the stored types (10 per type).

**Goods return note (накладна на повернення товару, `return_note`):** records goods that come back under a CONFIRMED order. **Service lines cannot be returned:** the preflight (`findReturnShortfalls` in `return-note.ts`) counts their remaining as 0 and the ledger SQL reserves only goods lines (`GOODS_LINE` in `return-note-ledger.ts`), so a request naming a service line is 422 `RETURN_QUANTITY_EXCEEDED` with `remaining: 0`; the orders UI does not offer service lines for return. **Informational only**: it does not change product stock, is not a fiscal document and is not a «розрахунок коригування» to a tax invoice (the Terms say so), does not lock the order, and is never auto-generated. `POST /receipts/orders/:orderId/documents` takes `details: { lines: [{ orderItemId, qty }], reason? }` (api-reference). **Several live notes per order** are allowed (partial returns), so none of the one-live-row-per-type logic applies: every request inserts a new row, existing notes never produce `DOCUMENT_ALREADY_EXISTS`, and the partial unique index excludes the type. **Ledger:** `order_items.returned_qty` (migration `AddOrderItemReturnedQty1793300000000`, `CHECK 0 <= returned_qty <= qty`) is the units already taken back by non-void notes; issuing a note increments it for its lines inside the issuing transaction (guarded atomically, so parallel notes cannot over-return: `422 RETURN_QUANTITY_EXCEEDED` with the short lines), and **voiding a note decrements it again**, so the quantities can be returned by a new note. **A note that ends `failed` also gives its quantities back**: the status change and the guarded release run in one transaction, exactly once (`receipts/receipt-failure.ts`, called by both the worker failure path and the outbox reconciliation); failure is final (no retry, `regenerate` on a failed return note returns 409 «issue a new one»), and voiding a failed note does not release a second time. A failure with no readable frozen lines logs a warning and releases nothing. Void and failure release through one function, `releaseReturnNoteQuantities` (`return-note-ledger.ts`); a line whose guarded release finds less returned than the note holds (the ledger disagrees with an issued note) is logged at **error** level with the note, order, user and item ids and quantities, and the void or failure still goes ahead. **Cancelling the order keeps the quantities.** **Return notes are never evicted**: the 10-per-type cap does not apply to them (see *Retention cap*), so no note row is ever deleted by it and the returned quantities always keep their record. The note freezes the returned lines (priced per piece; a line returned in full keeps its stored total), the reason text and the source it is made against (newest issued waybill, else newest issued invoice, else the order). The basis says what the **source document's own PDF says**: its printed heading (a standard waybill's own title, e.g. «Видаткова накладна», or «Інвойс» on one issued before that default changed, or «Накладна на відвантаження» from the `delivery` style, read from its frozen `publicProjection.companyInfo.receiptTitle`, so changing the default never rewrites the basis of an existing note; the frozen `document.title` for a primary waybill or invoice) and its printed date (a standard waybill prints the order date, taken from its frozen order in its own time zone; the frozen `document.issueDate` for a primary waybill or invoice, never recomputed from the row's creation time). A source without a usable snapshot falls back to the generic label («Видаткова накладна» / «Расходная накладная» / "Delivery note", «Рахунок на оплату») and the row's creation date; an order basis is unchanged (`ReturnSource.title` in `return-note.ts`, `resolveReturnSource` in `return-note-ledger.ts`). The reason is stored with the frozen document and printed in the PDF (disclosed in the Privacy Policy). The frontend offers the note while any line has `qty - returned_qty > 0`, lists every note as its own card, and shows no retry for a failed one (see frontend.md).

**Double submit of a return note.** Because a return note repeats freely, a double click would otherwise issue two notes. `ReceiptsService` therefore asks `findRecentIdenticalReturnNote` (`return-note-ledger.ts`) first, before the preflight quantity check, and again under the order row lock: a processing or generated note of the same order created within `DUPLICATE_RETURN_WINDOW_SECONDS` (10, database clock) with the same sorted `(orderItemId, qty)` lines and the same reason is returned instead of creating another one (its drawn number is handed back, `returned_qty` counts once). Different lines/quantities/reason, a voided or failed first note, or a request after the window are new returns. The order lock is what makes this work across processes. In-process, `ReceiptsService.generateDocument` runs **every** type, return notes and the waybill included, under one keyed mutex per `(user, order, type)` (`generationMutex`, a `KeyedMutex`), so a concurrent duplicate waits and then meets the first request's row (or its identical return note) before it draws a number; before this a burst of identical requests left gaps in the waybill and return-note sequences (only the highest drawn number can be handed back).

**Document formatting details.** The payment purpose of an invoice ("Оплата згідно з рахунком № … від 10.11.2026, у т.ч. ПДВ 20% — 200,00 грн"; ru "Оплата по счёту № … от 10.11.2026"; en "Payment for invoice No. … dated 10.11.2026") prints the issue date as a short numeric `dd.mm.yyyy`, whatever the account's date style, and the VAT amount with `formatPlainAmount`: ordinary spaces (no U+00A0/U+202F) and the unit as letters ("грн" for UAH in uk/ru, otherwise the ISO code), never the "₴" symbol, because banks' payment forms reject or mangle them. The seller's name is printed with its legal form via `nameWithLegalForm` ("ТОВ" + "Ромашка"), but a name that already starts with the form as a whole word ("ТОВ Ромашка") is not prefixed again. The wording of the delivery/supply terms is «Умови поставки» / «Условия поставки» / "Delivery terms" on both the quotation and the proforma (`translations/{uk,ru,en}.json` equals `DOCUMENT_LABELS`, pinned by a spec).

**Invoice due date.** An explicit `details.dueDate` must lie within `[issueDate, issueDate + 365 days]` (`INVOICE_MAX_TERM_DAYS`, the ceiling `paymentTermDays` already had); both bounds are `400` before a number is drawn. **Packing list preflight** skips the amount checks (`amountInWords`, money formatting): it prints no money, so a bad order total cannot fail it.

**Documents list sort by number.** `GET /receipts?sortBy=number` orders by the counter value read back from the number text (the trailing digit run, at most 18 digits; prefixes never end in a digit, so the run is exactly the counter value), then by the text and id, nulls last, so "РФ-9" sorts before "РФ-10". The value is not stored on the row (no migration); numbers across types or prefixes interleave by value.

**Order lock (`orders.is_locked`):** promotion of a *locking* document (`waybill`, `invoice`, `act`, `sales_receipt`, `packing_list`; `receipts/order-lock.ts::LOCKING_DOCUMENT_TYPES`) sets it; `quote` and `return_note` do not. A manual void recomputes it with `syncOrderLock()`: the order unlocks only when no GENERATED locking document remains. The replace/repair/promotion gates that require a locked order apply to locking types only. Eviction by the retention cap does recompute it: `ReceiptArtifactService.evictOverCap` collects the orders of the evicted locking documents, locks those order rows in id order **before** it locks the evicted receipts, deletes eligible rows or purges a primary waybill while retaining its lock, then calls `syncOrderLock` for each, so an order whose only locking document was deleted becomes editable again. No cycle with a manual void is possible: the promotion already holds tenant → promoted order → promoted receipt, a void of another order holds only that order and waits only for that order's receipts, which the eviction has not locked yet when it queues for the order row.

File: `backend/src/modules/receipts/entities/receipt.entity.ts`

**Trigger:** User requests PDF for a CONFIRMED order, or the order is confirmed while the account's `autoGenerateReceipt` setting is on.

**High-Level Process:**

1. **Prepare and freeze outside locks.** Resolve authoritative account defaults or a preset plus validated document overrides. Capture transaction/recipient values, title provenance, contact visibility, document language and formatting. Load immutable normalized logo bytes and compile final HTML with embedded fonts/logo and complete PDF options.
2. **Commit durable intent.** Revalidate authoritative revisions and locked order/recipient inputs in a short transaction. Create/reuse the unique order receipt, save one pending candidate, and insert an identifier-only outbox entry. Quota enforcement is serialized; the plan's per-type retention is applied later, at promotion (see *Retention cap*). Publish to Redis after commit.
3. **Render the frozen candidate.** BullMQ retries use stored HTML/options only; changes to settings, logos, recipients or templates do not change a queued candidate. Each attempt uploads to a fresh immutable key. Promotion atomically checks tenant/generation/pending/active-version/order/lifecycle and switches the entire active document.
4. **Retry and replacement.** Initial generation uses PROCESSING/FAILED. A generated document keeps its active PDF and public availability during replacement, with separate processing/failed replacement status. A failed candidate stays retryable and the old artifact is never deleted first. A default failed-generation retry reuses its frozen candidate; an explicitly supplied new configuration prepares a new design while retaining captured transaction inputs. Legacy jobs without frozen candidates require explicit owner reconstruction. Empty-body regeneration now reproduces frozen content; applying current/new design requires explicit `replace`. This deliberately changes the former current-settings regeneration behavior. Missing active files repair only from trustworthy frozen HTML/options; temporary download failures do not cause reconstruction. Legacy missing snapshots require explicit owner-confirmed reconstruction, and historical fidelity is not invented. Share revocation and concurrent void cannot be undone by promotion. The order part of the commit-time recheck compares only what the document prints (lines, totals, recipient contacts, status), so promoting another document of the same order meanwhile (which locks the order and moves `updated_at`) does not fail the generation with "Order changed".

5. **Emit Progress** (WebSocket)
   - On job start, each stage, and completion/failure
   - Events: `receipt.progress`, `receipt.completed`, `receipt.failed` (room `user:<id>`)
   - File: `backend/src/modules/receipts/receipts.gateway.ts`
   - **Delivery is best-effort.** The socket can be blocked or drop mid-job, so the UI
     never treats a missing `receipt.completed` as "still generating": it falls back to
     the receipt's real status (`GET /receipts/:id`, and polling `GET /orders` while any
     receipt is `PROCESSING`). See `docs/context/frontend.md` → Real-Time Updates.

**Receipt Templates:**

15 styles available, set in UserSettings:

```typescript
export enum ReceiptStyle {
  STANDARD,   // Default
  COMPACT,    // Minimal fields
  CLASSIC,    // Formal invoice
  MODERN,     // Clean, contemporary
  ELEGANT,    // Serif fonts, sophisticated
  VINTAGE,    // Warm, retro
  TECH,       // Futuristic, minimal
  WAVE,       // Wavy graphics
  MINIMAL,    // Bare essentials
  CORPORATE,  // Business letterhead
  THERMAL,    // Receipt-printer style
  DARK,       // Dark background
  BRANDED,    // With logo & branding
  DELIVERY,   // For delivery orders
  PROFORMA,   // Pro-forma invoice (not payment-received)
}
```

Files: `backend/src/modules/receipts/templates/` (contains HTML templates)

**Plan-Based Restrictions:**

- free: `standard` only
- pro ("Start"): 10 templates
- business ("Pro"): all 15 templates

See *Plans & Limits* for the list and for what happens to a saved template the plan lost.

File: `backend/src/modules/subscription/config/plans.config.ts`

**Language Support:**

Receipt title and the HTML `lang` use the selected `en`/`ru`/`uk` language. A standard waybill
without a saved title is headed «Видаткова накладна» / «Расходная накладная» / "Delivery
note" (`DEFAULT_RECEIPT_TITLE` in `templates/translations/defaults.ts`; it was «Інвойс» /
«Инвойс» / "Invoice" before 2026-11-10, which issued waybills keep in their frozen HTML).
Delivery and Proforma use their localised document names when the raw stored title is null,
empty or whitespace: the price-less Delivery style is «Накладна на відвантаження» /
«Отгрузочная накладная» / "Shipping note" (it carries no prices, so it is not called a
видаткова накладна), Proforma «Проформа-інвойс». Explicitly saved nonempty titles are
preserved even when equal to the language's default (an account that saved «Інвойс» keeps it).
The footer stamp reads «Документ сформовано:» / «Документ сформирован:» / "Document
generated:" (it said «Чек згенеровано» before).
`SettingsService.getAllPdfSettings()` preserves this provenance in the internal
`hasCustomReceiptTitle` flag, passed through generation, regeneration and test receipts.
Legacy callers that omit provenance still recognise the language's default title. Delivery remains
price-free and Proforma retains its watermark; neither implies payment was received.
Every style supports footer title and subtitle independently. Waybill item columns display
only real order fields (description, quantity, unit price and line total), without invented
units or item taxes; typed documents add a fixed unit of measure (see *Items table of typed
documents*). Corporate does not label an ordinary invoice a debit memo.

A4 styles wrap long fields, bound logos in both dimensions, keep fitting item rows intact,
and keep totals/end blocks together. The Standard footer flows after the totals. Thermal
is an 80 mm roll with a height measured from the rendered content, including loaded fonts;
production PDFs and test PDFs use the same metadata and generator. Modern has no QR payment
feature and Wave graphics are static in PDF.

File: `backend/src/modules/settings/services/settings.service.ts::getTemplateLanguage()`

---

Sharing stores a random 64-character hexadecimal token. Revocation and voiding persist SQL NULL;
both public metadata and PDF paths return 404 after revocation/voiding. Delayed PDF regeneration
updates only PDF fields and cannot restore an old token/status. Concurrent share creation uses
one winning token and cannot attach a token to an already voided receipt.

**NBU payment QR on invoices.** Invoices in UAH with a valid UA IBAN print an NBU payment QR (resolution №97, format 002, Windows-1251, `https://bank.gov.ua/qr/<base64url>`, unpadded). It holds exactly the printed recipient (with legal form), IBAN, grand total (shortest form: `UAH3`, `UAH1234.50`), seller code and purpose. If anything cannot be encoded exactly (currency, IBAN, amount, code, charset, length, size), the QR is left out and only the reason is logged. Version 10–17, level Q then M, ₴ as a vector in a white circle, a fixed 46.5 mm box. Invoices issued before the release keep their stored HTML, so they get no QR. Code: `receipts/payment-qr.ts` (the final display line end is the one constant `ENDS_WITH_DISPLAY_LINE_END = false`, following NBU example 1).

### 3. Subscription & Billing (Creem)

Payments are an explicit capability: strict `BILLING_ENABLED` defaults to false. The
current release disables new payments, portal management, webhook processing and the
scheduled canceled-subscription downgrade. Existing free/paid plans, stored subscription
data, usage reads and quota enforcement are preserved. Disabled payment endpoints return
503 `BILLING_DISABLED`; Creem is never called. Enabling billing in production requires
complete Creem credentials, product IDs, frontend URL and explicit production environment.


**Entities:**

- `UserSubscription`: Plan, Creem customer/subscription IDs and status (`creem_*` columns, status typed as `BillingStatus`), `creem_event_at` (time of the last applied webhook event), end of the paid period, and `trial_ends_at` (the own Start trial, `AddStartTrial1794400000000`, additive: older images ignore it and read trial accounts as free). Created by `1794100000000-ReplaceBillingProviderColumns`, which also drops the previous provider's columns. That migration is **not additive**: the deploy keeps migrations when it rolls images back, and the earlier images select the dropped columns, so a rollback of this release also needs the migration reverted (its `down` re-creates them empty)
- `Product`: User's products (not to be confused with Creem products, which are the Pro and Business plans; these are the items being sold)
- `Order`: Transactions recorded in ReceiptMaster

**Plans & Limits:**

File: `backend/src/modules/subscription/config/plans.config.ts`

The stored plan names are `free` / `pro` / `business`; they are **sold as Free / Start / Pro**
(`pro` = Start, $9; `business` = Pro, $19). Stored values were not renamed, so a rollback stays safe.

| | free | pro ("Start") | business ("Pro") |
|---|---|---|---|
| Orders per month | 20 | 150 | 1500 |
| Products | 10 | 500 | unlimited |
| Recipients | 10 | 300 | unlimited |
| Templates | `standard` | 10 (adds compact, minimal, thermal, classic, corporate, modern, wave, delivery, proforma) | all 15 |
| Document types | waybill, invoice, sales receipt | all 7 | all 7 |
| Generated documents kept per type | 10 | 100 | all |
| Presets | 0 | 3 | 20 |
| Analytics history | none (home shows turnover of the current UTC month) | 90 days | all |
| Features (`features`) | none | all but `csvExport` | all |
| "Made with ReceiptMaster" line (`hasAttribution`) | yes | no | no |

Features are `analytics`, `profit`, `csvExport` (UI only: the CSV is built in the browser), `logo`,
`signoff`, `customNumbering`, `autoReceipt`, `suppliers`, `stockInsights`.

**Effective vs stored plan.** Every check enforces the *effective* plan
(`plan-access.ts::effectivePlanOf` / `readEffectivePlan`): the stored plan when it is not `free`;
otherwise `pro` (Start) while `trial_ends_at > now()`; otherwise `free`. The trial therefore ends
by itself at `trial_ends_at` with no job and no write, and the existing downgrade behaviour (data
kept, templates fall back, retention trims over-limit documents of purge types one by one) covers
its end. Billing reads the *stored* plan (`paidPlanOf`): checkout, `changePlan`, the webhook, and
the paid-user counts of the growth funnel (`reporting.growth_funnel` reads the `plan` column).

**Where the plan is read.** `subscription/plan-access.ts` (`readPlan` = the effective plan,
`readPlanLimits`, `assertPlanFeature`) works with any `EntityManager`, so a check runs inside the caller's
transaction without new dependencies; `SubscriptionService` wraps the same functions. A missing
subscription row is the free plan and no row is created by a check. Refusals are HTTP 402:
`PRODUCT_LIMIT_EXCEEDED`, `ORDER_MONTHLY_LIMIT_EXCEEDED`, `RECIPIENT_LIMIT_EXCEEDED`,
`PRESET_LIMIT_EXCEEDED`, `TEMPLATE_PLAN_RESTRICTED`, `DOCUMENT_TYPE_PLAN_RESTRICTED`,
`PLAN_FEATURE_RESTRICTED` (`feature` names what is missing).

**What each gate does:**

- *Counts* (products, recipients, orders) are checked in the creating transaction under a
  per-user advisory lock. Web and Telegram creation both check; an idempotent replay returns the
  stored response before the check. Data above a lower plan's limit stays; only new creates stop.
- *Templates.* Picking a template outside the plan is refused. A saved default that the plan no
  longer includes (after a downgrade or a change of the table) is **not** an error: generation,
  the draft preview and the test receipt fall back to `standard`
  (`document-config.service.ts::templateWithinPlan`) and other settings stay editable
  (`assertTemplateChange` checks only a change of template, for the account and for a preset).
- *Document types* are checked in `ReceiptsService.generateDocument` and on a `replace`
  regeneration; redrawing the frozen content of an existing document stays allowed.
- *Logo, signature, stamp.* Uploading needs the feature, including a logo sent with one
  document; already stored images are kept but not
  printed on a plan without it (`templates/attribution.ts::planBranding`, applied in
  `DocumentRenderService.prepare`). The same place appends the service line on a plan with
  `hasAttribution`. New free documents include the localized receiptmaster.org link with PDF campaign parameters in their hashed HTML. The legacy reconstruction guard rejects external `href="https:` in unverified HTML. Modern snapshots verify their stored hash. Issued documents are frozen and never change.
- *Anonymous tool documents.* The standard template uses the supplied number (default `1`), the account VAT and amount-in-words logic, and the actual generation timestamp. The issue date determines invoice due dates and quote validity (default 14 days, maximum 365). The flow creates no order, counter, receipt, audit row or stored PDF.
  - Ukrainian UAH tools map `rakhunok-na-oplatu` to INVOICE (`tool_rakhunok`), `akt-vykonanykh-robit` to ACT (`tool_akt`), `tovarnyi-chek` to SALES_RECEIPT (`tool_chek`, non-fiscal notice) and `komertsiyna-propozytsiya` to QUOTE (`tool_kp`, offer notice and optional payment and delivery terms).
  - `invoice-fop` maps to INVOICE (`tool_invoice_fop`) in English for non-VAT sellers in USD or EUR. The bank line reads `<bank>, SWIFT/BIC: <code>`. The account payment template is unchanged.
  - The receipt, quote and foreign invoice forms omit signatory fields. The API accepts them and the renderer prints supplied names and positions. Only invoices print the payment block.
  - Each footer links back to its tool and says the free generator does not verify the seller or payment details. The English disclaimer also advises confirming bank details with the seller through a trusted channel before paying. Account attribution uses `made_with`.
- *Numbering, auto-receipt, suppliers.* Changing a numbering format, turning auto-receipt on, and
  creating or editing a supplier or linking a new one to a product need the feature. Existing
  formats and suppliers stay and can be read and removed; auto-receipt is silently skipped on a
  plan without it. `quantity` and `purchase_price_cents` are never gated: orders depend on them.
  `GET /products/low-stock` and `/products/stock-value` need `stockInsights`.
- *Analytics* (`orders/dashboard-plan-window.ts`). Without `analytics` only `status-summary` and
  `total-turnover` answer, the latter forced to the current UTC month; the other six dashboard
  routes are 402. With `analyticsHistoryDays` = N the range covers N calendar days ending
  today (UTC), the same span as the daily series, and
  `daily-revenue` `days` is capped. Refusal and clamping happen before the cache key is built.
- *Presets.* Creating one past `maxPresets` is 402; a plan with none cannot generate from a preset.

**Rollout.** These limits apply to every account, including existing free ones. They must ship
together with billing going live: with `BILLING_ENABLED=false` nobody can buy the higher plan.

**Own Start trial (14 days, no card).** Module `subscription/trial/` (`TrialModule`, imported
by both `UsersModule` and `SubscriptionModule`, so there is no Users↔Subscription import).

- *Eligible:* stored plan `free`, `trial_ends_at`, `creem_subscription_id` and `creem_event_at`
  all empty (never trialled, never paid). A missing row is eligible.
- *Grant points:* `POST /auth/register` after the account is committed (awaited, never throws:
  a refusal or failure is logged and the account starts on Free), and `POST /subscription/trial`
  for an existing free account (409 `TRIAL_NOT_ELIGIBLE` / `TRIAL_UNAVAILABLE`).
- *Atomic grant* (`TrialService.grant`): inside one transaction with `SET LOCAL lock_timeout =
  '2s'` and holding `pg_advisory_xact_lock(hashtext('start-trial-grant'))`, count today's grants,
  then one
  `INSERT … ON CONFLICT (user_id) DO UPDATE SET trial_ends_at = now() + 14 days WHERE
  trial_ends_at IS NULL AND plan = 'free' AND creem_subscription_id IS NULL AND creem_event_at
  IS NULL RETURNING trial_ends_at`. No row returned = not eligible (a concurrent grant or payment
  won). Concurrent grants for one account grant exactly one. A lock wait over 2 s (PostgreSQL
  `55P03`) is a refusal (`busy`): a stalled grant never holds registrations, which still succeed
  on Free.
- *Kill switch* `TRIAL_ENABLED` (default true): off grants nothing; running trials continue.
- *Daily cap* `TRIAL_DAILY_CAP` (default 50) per UTC day across all accounts, counted from the
  column (`trial_ends_at >= today 00:00 UTC + 14 days`, partial index). The grant that fills the
  cap sends one operator alert `trial_cap <YYYY-MM-DD>` (`OpsAlertsService`).
- *Per-IP cap:* 3 grants per IPv4 address or IPv6 /64 in 24 h, in Redis under
  `trial:ip:<HMAC>` (key derived from `JWT_SECRET` with context `start-trial-ip:v1`, subject from
  `users/client-ip-subject.ts`), on its own fail-fast Redis client. The slot is reserved before
  the grant transaction by one Lua script (`INCR`, `EXPIRE` on the first slot, put back and
  refused when the count exceeds 3), so parallel requests from one address grant at most 3. A
  grant that is then refused (daily cap, lock timeout), finds the account ineligible or fails
  gives the slot back (`DECR`). *Redis down:* `POST /subscription/trial` fails closed (refused as
  `TRIAL_UNAVAILABLE`, reason `ip_unchecked`, logged `trial.ip_check_failed on_failure=refuse`)
  and the status reports `unavailable`; the registration grant fails open (logged
  `on_failure=grant`) and skips the IP cap, so only the daily cap bounds it.
- *Refusal:* the account stays Free and `GET /subscription/status` reports
  `trial.status = "unavailable"` while the refusal would repeat (see `api-reference.md`).
- *Sticky consumption:* every activation webhook writes `trial_ends_at = COALESCE(trial_ends_at,
  now())`, so a paying account keeps a running trial's end (irrelevant: the paid plan wins) and an
  account that ever paid can never trial later, even after the downgrade cron (which never
  touches `trial_ends_at`) and even when the event carried no `created_at`.
- *Paying during the trial* is a normal checkout: the account has no Creem subscription yet. The
  frontend must send every paid card to checkout, never `change-plan`, during the trial. If that
  subscription is downgraded before the original `trial_ends_at` (cancelled, refunded), the
  account reads as Start again until that original end: COALESCE kept the end (B1-D3), so the
  remaining trial days come back. It is never a new trial; the grant stays refused.
- *Known gap (accepted):* an account that paid **before this release**, whose activation webhook
  had no `created_at` and that was already downgraded to Free, has `creem_event_at`,
  `creem_subscription_id` and `trial_ends_at` all NULL, so it can start one trial. No data
  backfill: that is a production data write the owner must approve, and the cost is at most one
  14-day trial per such account.
- *Rollback:* an image rollback ignores the column, so trial accounts read as Free until the new
  image is back; `down()` drops the column and index (trials lost).
- Package D's "trial ends in 3 days" scan uses the same partial index.
- *Runbook, trial-cap abuse:* when the `trial_cap` alert repeats on consecutive days without
  matching sign-up growth, lower `TRIAL_DAILY_CAP` (0 grants none) or set `TRIAL_ENABLED=false`
  in the server env file and run a normal release. The kill switch stops only new trials:
  running trials keep Start until their `trial_ends_at`.

**Promo codes.** Checkout accepts `discountCode` (`^[A-Za-z0-9_.-]{1,64}$`), sent to Creem as
`discount_code`. Creem validates it. Only a 400/422 whose body mentions the discount is retried
once without the code under the distinct `request_id` `<userId>:nodiscount` (so Creem cannot
dedupe it against the refused attempt; webhooks link the account by `metadata.userId`), answering
`discountApplied: false`; any other error propagates as 502. Codes reach logs only as
`hmac:<16 hex>`, an HMAC-SHA256 under a key derived from `JWT_SECRET` with context
`promo-log:v1`, so a short code cannot be recovered by hashing guesses.

**Subscription Lifecycle:**

1. **User Registers**
   - Starts on FREE plan, with the own 14-day Start trial when it is granted (above)
   - Granted default admin user subscription at startup (via seed data)

2. **User Upgrades to Pro**
   - Clicks "Upgrade" in app; the backend creates a Creem checkout for the plan's product
     with `metadata.userId` and returns `checkoutUrl`
   - The tab navigates to the Creem-hosted checkout (there is no overlay or frontend SDK);
     Creem returns the user to `/settings?tab=subscription`
   - A second checkout is refused while a subscription is live (any status but `canceled`).
     The guard only sees what a webhook already stored: two checkouts opened before the first
     payment lands can both be paid. Activation then logs an error naming both subscription
     ids, and one has to be cancelled in Creem by hand
   - The redirect back grants nothing: only webhooks change the plan
   - An optional `discountCode` is passed to Creem; a refused code never blocks the checkout

3. **Creem Webhook Received** (`POST /creem/webhook`)
   - `creem-signature` is the hex HMAC-SHA256 of the raw body with `CREEM_WEBHOOK_SECRET`
   - `checkout.completed`, `subscription.active`, `subscription.paid`, `subscription.trialing`:
     the plan comes from the product id (`CREEM_PRO_PRODUCT_ID` / `CREEM_BUSINESS_PRODUCT_ID`).
     The row is found by `metadata.userId` (must be a UUID) or, for renewals without metadata,
     by the already linked `creem_subscription_id`. An unknown product grants nothing.
     `checkout.completed` falls back to the checkout's own metadata when the nested
     subscription's names no user.
   - **Ordering** uses `creem_event_at` to ignore older status updates and replays of the
     same payment. The cron keeps that timestamp. Manual resends have a new envelope time,
     so a distinct dated payment is compared with `creem_paid_at` even if its envelope
     predates the last delivery. The event timestamp never supplies the payment date.
     Such a late payment of the row's own subscription (`GrantContext.late`) moves only the
     payment pointer, paid-at and period end, on every apply path: the stored
     `creem_status` and a stored paid plan stay, so a `canceled`/`paused` row still ends at
     the cron (a free row, e.g. after a refund, gets the plan but keeps its status). A late
     payment for another subscription, or on an unlinked row (after a refund or the cron
     unlinked it), is dropped unless its `current_period_end_date` is in the future; when it
     applies (`GrantContext.lateUnlinked`) it links the subscription with `creem_status`
     `canceled`, so access lasts to that period end and the cron then ends it, and raises one
     `creem_payment_review` alert with the local row id after the transaction. A later fresh
     (newer) event from a live subscription restores `active`.
   - `subscription.update`: plan, status and period end are synced; unknown values keep the
     stored ones
   - `subscription.scheduled_cancel` (cancel at period end), `subscription.canceled` and
     `subscription.paused`: only the status and period end change. The plan stays until the
     hourly cron `downgradeCanceledSubscriptions` finds `creem_status` `canceled` or `paused`
     with `current_period_end` in the past (or unknown) and resets the row to free. The
     cron leaves a `paused` row that is already free (a reversed payment) linked: Creem
     can still resume it, so a second checkout stays blocked. A `paused` row with a paid
     plan is still ended.
   - A `subscription.canceled` or `subscription.paused` delivered before the payment that
     links the row (no row has that `creem_subscription_id`) is stored on the free,
     unlinked row of the user named in its `metadata.userId`
     (`creem-payments.ts::linkEndingStatus`): link, customer, status and `creem_event_at`
     only, no plan, payment pointer or period. Payments delivered after it are older, so
     they count as late and the row stays ending. A paid row, a row linked meanwhile or a
     row with a newer `creem_event_at` is left alone; without the metadata the event is
     dropped as before
   - `subscription.past_due` / `subscription.unpaid`: status `past_due`, plan kept while Creem
     retries the payment
   - `refund.created` and `dispute.created` are processed independently of event ordering.
     Other unhandled event types are logged only.
   - A signed body with an invalid event envelope returns 400 `WEBHOOK_PAYLOAD_INVALID`.
     An unexpected object inside a valid event is logged and acknowledged with 200.
     A database failure returns 500 and Creem retries.
   - Files: `backend/src/modules/creem/creem.service.ts::handleWebhookEvent()`,
     `creem.webhook.ts` (signature, zod payload schemas), `creem.client.ts` (HTTP calls)

   **Refunds and disputes**

   The additive migration `AddCreemAdjustments1794800000000` adds the last payment
   (`creem_transaction_id`, `creem_paid_at`) and the global `creem_adjustments` table.
   Like subscriptions, adjustments sit outside tenant RLS. Records contain provider IDs,
   the local subscription UUID when known, monetary values, timestamps and the provider's
   cancellation flag. The transaction date and cancellation flag let a late checkout honor
   an earlier reversal. No raw webhook or customer details are stored. The migration refuses to drop a populated table.
   Rolling the image back leaves these records intact, but older code ignores reversals.

   - `creem-adjustments.ts` records each successful refund or opened dispute once by kind
     and provider object ID. A manual resend can have a different event ID. Each write
     runs under the same transaction and subscription advisory locks as grants, with the
     subscription row locked for update.
   - Compare refunds in the charged currency with `transaction.amount_paid`, falling back
     to `transaction.amount`. A currency mismatch or unknown charge keeps access and raises
     `creem_refund_review`. Distinct partial refunds keep access until their sum covers the
     charge. A full cumulative `transaction.refunded_amount` also suffices if a delivery was
     missed. In that case the stored `amount` represents full coverage of the charge.
     Use Creem for accounting totals.
   - The newest provider-dated payment is current, whether it first appears in a grant,
     a refund or a confirmed dispute loss. A renewal reversal can end access before
     the renewal webhook arrives. Without a transaction ID, `creem_paid_at` holds
     the subscription's current period start when known. For that subscription, a
     transaction belongs to a past period only if its `period_end` is at or before
     this start, or if both transaction period fields are absent and `created_at`
     is more than three days before this start. Without a known start, grants and
     reversals count as current unless the transaction's `period_end` is more than
     three days before the stored `current_period_end`.
     Adjustments retain both transaction period dates so the
     lost-dispute command applies the same rule. Neither delivery nor cancellation
     time orders payments.
     A full reversal of the current payment immediately sets the plan to free
     and clears the period end. An unexpired own Start trial continues.
     Confirmed cancellation clears both provider links and the billing status. Otherwise
     the links and the provider's billing status remain (`active`, `trialing`,
     `past_due`, `scheduled_cancel`, or `paused`; a reversal never turns `paused` into
     `active`) so Settings can show Cancel and a second checkout is blocked. If the refund
     arrives before the local user is known, the late checkout or payment establishes the
     link without granting access. While the link is retained, a newer event (by
     `creem_event_at`) stores its status and event time (paused, resumed to `active`,
     past due, scheduled to cancel) without access; a newer cancellation unlinks and
     stores its time. So an older payment delivered later counts as late and cannot grant
     a non-ending row once Creem paused or canceled. A late payment never moves the
     retained status. A free account with this link cannot switch plans or resume billing.
     On `creem_cancel_billing`, check the subscription in Creem and cancel any remaining
     billing for that reversed payment. Refunds never trigger a provider API call.
   - `creem-payments.ts` checks checkout order transactions and subscription payments,
     including change-plan, cancel and resume responses. Downgrades retain the payment
     pointer. A reversed transaction cannot restore access. Events without a transaction
     use the current pointer, or the subscription ID before the first payment is linked.
     Payment dates come from the transaction or checkout order creation time, with the
     transaction date or billing period start as fallbacks. A first payment without a
     date or prior reversal grants silently. An undated payment cannot
     replace an existing pointer or grant over a reversal. A dated newer payment can
     restore access. For `creem_payment_review`, use the local `user_subscriptions.id`
     UUID to check the undated payment and its order in Creem, or, for a late payment
     granted on an unlinked row as `canceled`, whether that subscription is still billed.
   - A dispute keeps access and raises `creem_dispute` once after commit. The dispute,
     refund review and cancellation alerts contain only the local `creem_adjustments.id` UUID. Look up that row
     for the provider object and transaction IDs. Alert failures do not change the webhook
     response.

   **Resolving a dispute** requires checking the outcome in Creem. A win needs no action.
   There is no loss webhook. For a confirmed loss, run
   `node dist/modules/creem/creem-dispute-lost.cli.js <disp_id>` from the built backend
   with the recorded `disp_…` provider ID. The command stamps `resolved_lost_at` and
   applies the same current-payment check as a full refund. Repeating it is safe.
   Check for ongoing billing in Creem. A subsequent refund cannot revoke a newer payment.

   **Changing or cancelling a live subscription** happens in the app, not in Creem's portal
   (`POST /subscription/change-plan`, `/cancel`, `/resume` → `CreemService.changePlan()`,
   `cancelSubscription()`, `resumeSubscription()`):
   - A plan change is allowed while the status is `active` or `trialing`. Moving up charges
     the prorated difference at once; moving down switches at once with no charge and no
     credit, and the lower price applies from the next period
   - A cancellation is always scheduled for the end of the paid period (`scheduled_cancel`):
     the plan stays, and the hourly cron moves the account to free after Creem reports
     `canceled`. It can be undone with resume until then. A `past_due` subscription can be
     cancelled too
   - Creem's answer is stored at once, with `creem_event_at` left alone, so the webhook that
     follows is still newer and wins. When Creem fails, nothing is stored (502)
   - The portal link remains available while both Creem identifiers are linked

4. **Entitlement Check on Action**
   - On every `createOrder()`, `createProduct()`, or template selection, assert limits
   - File: `backend/src/modules/subscription/subscription.service.ts::assertCanCreate*()`
   - Order and product quotas are checked inside the creating transaction
     (`assertCanCreateOrderInTx`, `assertCanCreateProductInTx`) under a per-user advisory lock,
     reading the plan without creating a subscription row (no row = free)
   - Throws 402 (Payment Required) if limit exceeded or template restricted

**Creem Configuration:**

File: `backend/src/config/env.schema.ts`

```
CREEM_API_KEY                  # For server-side API calls (x-api-key)
CREEM_WEBHOOK_SECRET           # For signature verification
CREEM_PRO_PRODUCT_ID           # Creem product for the Pro plan
CREEM_BUSINESS_PRODUCT_ID      # Creem product for the Business plan
CREEM_ENVIRONMENT              # "test" (test-api.creem.io) or "production" (api.creem.io)
TRIAL_ENABLED                  # own Start trial kill switch; default true ("" = default)
TRIAL_DAILY_CAP                # trial grants per UTC day; default 50 ("" = default), 0..100000
```

**Webhook Handling:**

File: `backend/src/modules/creem/creem.controller.ts`

```typescript
@Post("creem/webhook")
@HttpCode(HttpStatus.OK)
async webhook(
  @Req() req: RawBodyRequest<Request>,
  @Headers("creem-signature") signature?: string,
) {
  // Step 1: Verify signature (if invalid, return 400 — don't retry)
  const event = this.creemService.verifyWebhook(rawBody, signature);

  // Step 2: Process event (if error, return 500 — Creem retries)
  await this.creemService.handleWebhookEvent(event);

  return { ok: true };
}
```

**Important:** Signature verification must pass, or the webhook is rejected (400). Processing errors return 500, and Creem retries.

---

### 4. Telegram Notifications

**Purpose:** Notify user when order is created or receipt is generated.

**Configuration:**

File: `backend/src/config/env.schema.ts`

```
TELEGRAM_BOT_TOKEN              # Bot API token (from @BotFather)
TELEGRAM_BOT_OWNER_USER_ID      # UUID of the app owner (receives notifications)
TELEGRAM_WEBHOOK_SECRET         # Signing key for Telegram webhook
```

**Flow:**

1. **Order Created** → TelegramService sends message to owner
   - "New order from [recipient name]: [total] [currency]"

2. **Receipt Generated** → TelegramService sends message
   - "Receipt PDF generated for order [id]"

File: `backend/src/modules/telegram/telegram.service.ts`

**Webhook Handling:**

Telegram can send updates to `/tg/webhook` (exempt from API prefix). The controller:
- Verifies webhook secret
- Parses message
- Dispatches to appropriate handler

File: `backend/src/modules/telegram/telegram.controller.ts`

#### Operator alerts

`OpsAlertsService` uses a separate bot and requires both `OPS_TELEGRAM_BOT_TOKEN` and
`OPS_TELEGRAM_CHAT_ID`. Verified webhook failures, malformed events and unapplied
payments identify the local subscription row when known, otherwise `webhook`.
An invalid signed envelope uses `envelope`. Bad signatures trigger no alert.
Telegram messages exclude external Creem IDs and customer data.

Newly paying users appear in the [growth funnel report](../../ops/reports/growth-funnel.psql).
Telegram sends no notification when a user starts paying.

The worker and outbox share `updateReceiptOnFailure`. Only a successful terminal
generation or replacement update sends the receipt ID. Anonymous renderer failures
send only the category. Delivery is detached, deduplicated and rate-limited in memory.
See [monitoring setup](../../ops/monitoring.md).

---

### 5. User Management & Authentication

**Entities:**

- `User`: Email, hashed password, active/inactive status
- Related: Products, Recipients, Orders, Receipts

**Welcome email.** After `POST /auth/register` commits the account, `WelcomeEmailService.sendDetached` sends one welcome email in the `locale` of the request (`uk`, `ru`, `en`; English when absent). It is not awaited and a failure is logged only (user id and error name): registration never waits for it or fails with it. Idempotency key `welcome:<userId>`. It uses at most half of a provider's daily cap (a slot is reserved before each attempt, so a burst of registrations cannot overshoot), so it cannot starve password resets. While email is dormant nothing is sent.

**Email language.** Registration stores the request `locale` in `users.email_locale` (`uk`, `ru`, `en`, or NULL when absent). Lifecycle emails use it; NULL falls back to English.

**Lifecycle emails (service emails, shipped dormant).** An hourly scan (`email/lifecycle/lifecycle-email.service.ts`, at minute 30) sends two factual emails and nothing else; there is no marketing email and no consent flag (moved to a later block, decision B1-D6):

- **Trial ending:** to an active account whose `user_subscriptions.trial_ends_at` (from the trial migration `AddStartTrial1794400000000`) is 2 to 3 days away, that is still on the stored plan `free` with no Creem subscription and has never paid (`creem_event_at IS NULL`, the same "never paid" marker the trial grant uses; an account that paid during its trial and was moved back to Free keeps a future `trial_ends_at`), and that has not switched reminders off (`users.lifecycle_email_opt_out_at IS NULL`). It states the end date, that the account then returns to the Free limits with no automatic charge, and that orders, clients and documents stay (with the Free retention rule). It carries a body link to `/unsubscribe#t=<token>` and the `List-Unsubscribe` / `List-Unsubscribe-Post: List-Unsubscribe=One-Click` headers.
- **Payment failed:** to an active account whose `creem_status` is `past_due` and whose `current_period_end` is between 3 days ago and 31 days from now. It says the payment did not go through, to update the payment method on the billing page from the profile, and that past the period end the account returns to Free. It is sent whatever the opt-out says and has no unsubscribe link.

Each email is sent at most once per period: the scan inserts a claim `(user_id, kind, dedupe_key)` into `email_deliveries` (`dedupe_key` = the UTC date of the trial end or the period end) with `ON CONFLICT DO NOTHING` before it sends. A transient failure, a spent budget or email going dormant mid-run gives the claim back (the next hourly run retries; a budget or dormant stop ends that kind for the run); a provider rejection or an unmailable address keeps it, so it is never retried. Both kinds together use at most 30% of a provider's daily cap. Templates are tested to contain no sales wording, prices or amounts, and carry no client names or document links. While email is dormant the scan returns before reading the database.

**Switching trial reminders off.** Either the Profile switch (`GET/PATCH /email/preferences`) or the email's unsubscribe link (`POST /email/unsubscribe`, same answer for any token) sets `lifecycle_email_opt_out_at`; the Profile switch can turn them back on. Deleting an account deletes its `email_deliveries` rows.

**Email change needs the current password.** `PATCH /auth/profile` with an email that is another mailbox than the current one (case-insensitive compare) requires `currentPassword`; a missing one is `VALIDATION_ERROR` "Current password is required to change the email", a wrong one "Current password is incorrect". The check runs before the duplicate-email check. Reason: a stolen access token alone must not move the account to a mailbox where a password reset would make the takeover permanent. Keeping the same address does not need the password.

**Password reset flow** (`users/password-reset.service.ts`):

1. `POST /auth/password-reset/request` with `email` (+ `locale`). The answer is always the same 202. Nothing happens when email is dormant, when a limit is reached (3 requests per address per hour, 5 per address per 24 hours, 20 per client IP per 24 hours, an IPv6 client counted by its /64 prefix and an IPv4-mapped one as its IPv4 address; counters keyed by an HMAC, never the raw address or IP), or when no active account has that address. Before answering, every request does the same work (counters, then the account lookup, which runs even over a limit); storing the link and sending happen afterwards, so the response time does not tell a real account from an unknown one.
2. Otherwise, after the response, a random 32-byte token is made; only its SHA-256 is stored in Redis for 30 minutes together with the user id and a fingerprint of the account's current password hash and email. The email, sent in the background, carries `{FRONTEND_URL}/reset-password#token=<token>` (the token is in the fragment, so it is not sent to servers or in `Referer`). Several links of one account may be live; each works once.
3. `POST /auth/password-reset/confirm` with `token` and `password`. The link is consumed first (one atomic `GETDEL`), then in one transaction the account row is locked, the stored fingerprint is compared with the account's current one (a changed password or email retires the link; an inactive account is refused), the password is replaced, the token version is bumped and every refresh token is revoked. All failures of the link are one `PASSWORD_RESET_TOKEN_INVALID`.
4. Every session ends, including other devices; no tokens are issued, the user signs in with the new password. An audit row `PASSWORD_RESET` and a log line `password_reset.completed user=<id>` are written.
5. If Redis is unreachable: the request still answers 202 (and sends nothing; a failure to store the link after the response is logged only), confirm answers 503 `PASSWORD_RESET_UNAVAILABLE` and changes nothing.

**Known limits of the reset flow.**

- Links live only in Redis: a Redis restart without persistence kills every outstanding link (the user requests a new one).
- A consumed token is not restored if the transaction fails afterwards (database error): the link stays spent and the user requests a new one.
- Rare cross-provider duplicates are accepted: when the first provider's answer is lost (timeout, even after the same-key retry 1.5 s later) and the message is then sent through the other provider, the user may get two emails (Resend's idempotency key covers only Resend). Any 2xx answer, with or without a message id, counts as sent and is never re-sent elsewhere.
- Registration still reveals whether an account exists (`409 USER_ALREADY_EXISTS`); only the reset request hides it.
- A fresh request does not invalidate older unused links of the same account.

**Google sign-in (shipped dormant)** (`users/google/`, routes in `api-reference.md` → Sign in with Google). Off until `GOOGLE_OAUTH_CLIENT_ID` and `GOOGLE_OAUTH_CLIENT_SECRET` are both set; then `GET /public-config` reports `googleSignIn: true` and the button appears. Accounts are keyed on the Google subject id (`users.google_sub`, at most one account per Google account), never on the email. The ID token is read only from Google's token endpoint response; `aud`, `exp`, `nonce` and `iss` (`https://accounts.google.com` or `accounts.google.com`) are checked.

Linking rule on `/auth/google/exchange`:

1. The subject id is linked to an account → sign in to it (refused as `GOOGLE_SIGN_IN_FAILED` when inactive).
2. Otherwise Google must have verified the email (`GOOGLE_EMAIL_UNVERIFIED`).
3. No account has that email → create one: a bcrypt hash of 32 random bytes as `password` (it stays NOT NULL), `password_set = false`, attribution sanitized as at registration; it gets the welcome email and the Start trial like a sign-up.
4. An account with that email exists → 409 `GOOGLE_ACCOUNT_EXISTS` with the verified email; it is **never linked silently**. The owner signs in with the password and connects Google in Profile.

Connecting from Profile (`POST /auth/google/link`) needs the current password; the Google account's email must equal the account's email (`GOOGLE_EMAIL_MISMATCH`) and its subject id must not be linked elsewhere (`GOOGLE_LINK_CONFLICT`). An account with `password_set = false` cannot change its password or email (`PASSWORD_NOT_SET`); a password reset sets a real password and `password_set = true`, so until email is live such an account has no way to set one. The profile shows `googleLinked` and `hasPassword`, never the subject id.

**Accepted risks (Growth Block 2, decision B2-D8).**

- 409 `GOOGLE_ACCOUNT_EXISTS` reveals that an email is registered; registration already does (`409 USER_ALREADY_EXISTS`).
- The anonymous `/tools` invoice generator prints a payment QR for any IBAN, as it already prints the IBAN itself.
- Google's authorization code can appear in nginx/Cloudflare access logs on `/auth/google/callback`; it is single use and useless without the PKCE verifier and the client secret.
- Only invoices issued after the release get a payment QR: older ones keep their stored `html_snapshot`.

### Counterparty requisites and typed documents

Both sides of a document may carry optional legal requisites. Seller: `user_settings` columns
`companyTaxIdKind`, `companyLegalForm`, `companyBankName`, `companyVatPayer`, `companyVatId`
(10 or 12 digits), `companySignatoryName`/`Position`, `defaultPaymentTermDays` (1..365). Buyer:
`recipients.legal_name`, `tax_id` + `tax_id_kind` (8 digits ЄДРПОУ / 10 digits РНОКПП, always set
together, kind derived from the length), `iban` (UA, mod-97), `bank_name`, `legal_address`. Nothing is
mandatory to save. They are deliberately outside `DocumentConfig` and `FrozenOrder`/`captureOrder`
(so `orderFingerprint` and standard waybill snapshots are unchanged). Tax-id checksums are not verified.

A typed document, including a primary waybill, reads them at generation time: `receipts/document-requisites.ts` builds the seller
(resolved config company + the columns) and the buyer (the order's recipient), `receipts/frozen-document.ts`
checks them and resolves the issue date (generation day in `formatting.timeZone`), the invoice due date
(request date, request days, `defaultPaymentTermDays`, else 5 days; `details.dueDateSource` records which) and
the fixed heading. The result is `snapshot.document` (`type, title, details, issueDate, seller, buyer,
warnings, buyerFingerprint`); a standard waybill snapshot has no such key. It is not in `publicProjection`, so the buyer's
IBAN/tax id, the VAT id and the signatory are never public; the seller's IBAN/tax code appear publicly only via
`companyInfo` under the usual visibility switches. Missing hard requisites are `422 DOCUMENT_REQUISITES_MISSING`
(see api-reference); the check runs before a number is allocated (a refusal never burns one: order status,
template support, requisites, dates are pre-checked, and the number is drawn only after the logo is staged, so a bad logo file, quota or upload failure never burns one, and an unprintable order total or currency is refused in preflight (`DOCUMENT_AMOUNT_INVALID`); two parallel requests for one order and type are serialized in-process per tenant+order+type, so the second gets the first's row; across several backend processes the unique row index still keeps one row but a loser may burn a number) and again inside the transaction, where the buyer is
also compared by `buyerFingerprint` and the seller columns by value. A FAILED retry with new `details` and a replacement both take the buyer from the frozen document.
A retry of a FAILED document keeps the issue date of the first attempt (`runGeneration` puts the frozen `issueDate` into `carryOver` next to the buyer, also when the retry carries explicit config or details; the number stays too, so the year in the number and the printed date never part); a replacement keeps the issue date and the resolved
details and rebuilds the seller, configuration and heading. A voided invoice, act or quotation can be issued again for the same
order under a new number (return notes are not reissued: they repeat freely and a void only gives their quantities back; the void row is history and no longer counts for the per-type unique index, whose predicate is `document_type <> 'return_note' AND (status <> 'void' OR document_type NOT IN ('invoice','act','quote'))`, widened to include `quote` by migration `ReissueVoidedQuotes1793200000000`);
a voided sales receipt or packing list is not reissued, as for a waybill. A cross-process race on the
slot ends in a `23505` that is answered with the winner's pending row, or `DOCUMENT_ALREADY_EXISTS`.

The "Дата" line a typed document prints is `snapshot.document.issueDate` (formatted as a calendar date), not the
order's date. Rendering uses the `document-blocks` partials (parties, payment, totals, closing with signatures)
in the four styles listed under *Invoice and act layout*; every other style is `400 DOCUMENT_TEMPLATE_UNSUPPORTED`.
On such documents corporate omits its own empty "Note:" line but prints the user's footer title and subtitle when they are set (the standard waybill's footer block is unchanged).

**Per-document options of the typed layout.**
- *"Original" mark.* Corporate is the only style that prints it (`translations.original`, top right of the heading strip). `layout.originalMark` (document-types.ts) is true for invoice, act and packing list and false for primary waybill, sales receipt, quotation and return note, whose `DocumentView.hidesOriginalMark` makes corporate leave the mark out; the standard waybill (no `document`) keeps it. No other style prints such a mark.
- *Act completion sentence.* `details.completionText` (act only, optional, trimmed, 1..`ACT_COMPLETION_TEXT_MAX_LENGTH` = 300, `document-schemas.ts`) replaces the printed "Роботи виконано в повному обсязі…" line. Without it the language default (`labels.actStatement`) is printed and nothing is frozen. A given text is frozen into `active_snapshot.document.details.completionText`; a replacement carries `details` over unchanged (`carryOver.details`), so the text survives; a frozen FAILED candidate retry (`{}`) reuses the frozen html.
- *Visibility switches.* Typed documents honour the same per-contact switches as the waybill (`config.visibility`): `companyAddress` and `companyTaxId` hide the seller's address and tax code (`DocumentView.seller.address` / `.code`), and `recipientAddress` hides the delivery address on the packing list (its consignee address). The primary waybill, invoice and act always print the seller's address and tax code (`layout.mandatorySellerRequisites`) because the document is meaningless without them. The switches apply to the document PDF, which is what the public link serves; the public JSON keeps its own rules.

**Flows:**

#### Registration

File: `backend/src/modules/users/users.service.ts::register()`

```typescript
async register(registerDto: RegisterDto): Promise<AuthResponseDto> {
  // Validate email not already in use
  const existing = await this.usersRepository.findOne({ where: { email: registerDto.email } });
  if (existing) throw ApiErrors.USER_ALREADY_EXISTS(registerDto.email);

  // Hash password using bcrypt
  const hashedPassword = await bcrypt.hash(registerDto.password, 10);

  // Create user
  const user = this.usersRepository.create({
    email: registerDto.email,
    password: hashedPassword,
    isActive: true,
  });
  await this.usersRepository.save(user);

  // Grant free subscription
  // (auto-created by SubscriptionService.getOrCreate() on first access)

  // Issue JWT & refresh token
  const tokens = this.issueTokens(user);
  return { user, ...tokens };
}
```

#### Login

File: `backend/src/modules/users/users.service.ts::login()`

```typescript
async login(loginDto: LoginDto): Promise<AuthResponseDto> {
  const user = await this.usersRepository.findOne({ where: { email: loginDto.email } });
  if (!user) throw ApiErrors.INVALID_CREDENTIALS();

  const passwordValid = await bcrypt.compare(loginDto.password, user.password);
  if (!passwordValid) throw ApiErrors.INVALID_CREDENTIALS();

  // Rate limiting is handled by @Throttle decorator in controller

  const tokens = this.issueTokens(user);
  return { user, ...tokens };
}
```

#### Token Refresh

File: `backend/src/modules/users/users.service.ts::refreshToken()`

Refresh/logout bodies use a real `RefreshTokenDto`: `refresh_token` must be a string of
exactly 128 lowercase hexadecimal characters (the format produced by `randomBytes(64)`).
The service independently rejects malformed input before any token repository lookup/update.
It does not decode refresh tokens as JWTs.

Storage (`refresh_tokens`, helpers in `users/refresh-tokens.ts`): only `token_hash` (hex SHA-256 of
the 512-bit token, unique) is written; `token` holds plaintext only on rows from before migration
`1792400000000-HashRefreshTokens` (or written by a rolled-back image), and lookups fall back to it
only where `token_hash IS NULL`. Those rows expire within 30 days. Each login/register starts a
`family_id`; successors inherit it. `redeemed_at` (timestamptz) is set only when a rotation redeems
a token — never by logout, a password change or a family revocation.

Rotation, in one transaction:
1. Find the presented token (no lock); unknown → 401.
2. Lock its owner `FOR NO KEY UPDATE`; missing or `isActive = false` → 401, the token stays
   unredeemed. This serializes every rotation and password change of one user (FK checks of inserts
   that reference the user take `FOR KEY SHARE` and are not blocked), so a family or password
   revocation never misses a successor that a concurrent rotation is still committing.
3. Conditional `UPDATE … SET revoked = true, redeemed_at = now WHERE id AND revoked = false AND
   expires_at > now RETURNING id`; on a match insert the successor (same family) and return it.
   Concurrent refreshes with one token serialize on the user lock: the first commits, the rest
   re-check and match nothing. A failed successor insert rolls the redemption back, so the token
   still works.
4. No match: re-read the token. Not redeemed (expired, logged out, revoked by a password change or a
   family revocation, or revoked before `redeemed_at` existed) → plain 401, untouched. Redeemed within
   `REPLAY_GRACE_MS` (30 s) → plain 401 — the losing tab of a multi-tab race adopts the winner's
   session (`frontend/src/lib/auth-session.ts`). Redeemed earlier → a replay: every live token of the
   family is revoked and a warning is logged (count, user and family ids, never the token). The
   transaction returns an outcome and the 401 is thrown only after it commits, so the family
   revocation persists.

Password change: `UPDATE users` (password, then `token_version + 1`) and revoking every live token
run in one transaction, users row first. A rotation in flight holds that row `FOR NO KEY UPDATE`, so
the password change waits for it and its revocation (a later statement) sees and revokes the
successor; a rotation that starts later finds its token revoked. Last in the same transaction it
issues a new pair for the calling session (a new family, inserted after the revocation, access
token signed with the bumped version) and returns it: **the caller stays signed in, every other
session — other devices, other browsers — is signed out** (their access tokens fail the version
check, their refresh tokens are revoked). Tabs of the caller's browser share its storage and
continue with the new pair.

Logout revokes by hash (plaintext for pre-hashing rows) and leaves `redeemed_at` alone. It also
bumps `token_version` first (same transaction, users row first): every access token of the user
dies at once, but other devices keep their refresh tokens and refresh silently on their next 401.

**Session revocation (`users.token_version`).** An access token is valid only while its `tv` claim
equals the user's `token_version` (a missing claim counts as 0, for tokens signed before the claim
existed). Bumps happen only on logout and password change; nothing else revokes access tokens
early. See `backend-patterns.md` (Guards) for the mechanics.

**JWT Strategy:**

File: `backend/src/modules/users/strategies/jwt.strategy.ts`

- Reads Authorization header (`Bearer <token>`)
- Verifies signature and expiry using `JWT_SECRET`
- Loads the user with its `token_version` in one query; missing/inactive user or a stale `tv` → 401
  `UNAUTHORIZED` (the same answer as an invalid token)
- Populates `req.user` with the user entity (`token_version` is read beside it, never loaded onto it)

**Rate Limiting:**

File: `backend/src/app.module.ts`

```typescript
ThrottlerModule.forRoot([{ ttl: 60000, limit: 30 }])  // defaults only: no APP_GUARD applies them
```

There is no global API throttle; a route is limited only where it carries `ThrottlerGuard` (per IP)
or `UserThrottlerGuard` (per user). The production nginx (`frontend/nginx.conf`) limits `/api/` to
10 r/s per client with burst 40 (the client address restored from Cloudflare). The full
list is in `api-reference.md` *Rate Limiting*. Every 429 is `RATE_LIMITED` with `retryAfterSeconds`.

Per-route limits on the auth routes:

```typescript
@Throttle({ default: { ttl: 60000, limit: 5 } })  // login/register: 5 attempts per 60s
@Throttle({ default: { ttl: 60000, limit: 20 } }) // /auth/refresh: 20 per 60s
```

Limits are per `req.ip`. `main.ts` calls `trustReverseProxy(app)` (`config/trusted-proxy.ts`,
`trust proxy` = 1 hop): production traffic reaches the API only through the frontend nginx, so
`req.ip` is the address nginx appended to `X-Forwarded-For`. Without it every client shared one
bucket (nginx's address).

---

### 6. Products & Recipients

**Products:**

File: `backend/src/modules/products/entities/product.entity.ts`

- User-owned catalog of items being sold (SKUs, not Creem products)
- Name, price (in cents), currency
- Used when creating OrderItems
- Scoped to tenant via `user_id`
- Prices and quantity are integers (`@IsInt`); an optional `supplier_id` must be one of the user's own
  suppliers (404 `SUPPLIER_NOT_FOUND` otherwise, checked in the service because `suppliers` has no
  RLS); `null` unlinks
- Low stock (`GET /products/low-stock`, the dashboard widget) means `quantity < threshold` (default 10),
  goods only; the inventory value (`GET /products/stock-value`) also counts goods only

**Kind (`goods` | `service`):**

File: `backend/src/modules/products/products.service.ts`, `dto/create-product.dto.ts`, `dto/product-list.dto.ts`

- `POST /products` takes `kind` (default `goods`). Goods still require `quantity` and
  `purchase_price_cents`. A service is created with name, sale price and currency; both stock fields
  are optional and stored as 0, and `supplier_id` is refused (400 `VALIDATION_ERROR`)
- Kind is immutable: a `PATCH` carrying `kind` is 400. A `PATCH` of `quantity`,
  `purchase_price_cents` or `supplier_id` on a service is 400 (the UPDATE also adds `kind = 'goods'`)
- `GET /products?kind=goods|service` filters server-side; without it the list is the mixed catalog
- Services never touch stock anywhere: order create/edit, draft restore, deletion (single and batch
  restore only goods lines), repeat top-up and Telegram (every Telegram product lookup has a goods
  predicate). Cancellation keeps its no-restock behaviour
- A product create replayed from a key stored before the migration reports `kind: goods`

**Creation:**

File: `backend/src/modules/products/products.service.ts::create()`

- One transaction: `assertCanCreateProductInTx` takes `pg_advisory_xact_lock(hashtext('product-quota'),
  hashtext(userId))`, reads the plan (no subscription row = free), counts the tenant's products with
  the ORM (soft-deleted ones excluded), then the product is inserted
- Two creates for the last free slot: one succeeds, the other gets 402 `PRODUCT_LIMIT_EXCEEDED`;
  a create that rolls back after its insert releases the slot
- The audit log entry is written by `AuditLogInterceptor` only after the handler succeeds, so a
  rolled-back or rejected create is never logged
- The onboarding sample order uses one unit only when the product has stock and both product and recipient were saved. Deleting the draft restores the unit. An ambiguous create replays its key and body. A definitive refusal lets onboarding finish without an order.
- With an `Idempotency-Key` (the onboarding wizard sends one) the transaction first takes the key's
  advisory lock and replays a stored response from the last 24 hours, so a retried or concurrent
  repeat creates nothing — even at the plan limit, because the quota lock comes after the key. Only
  a successful create stores its response (`common/idempotency/idempotent-create.ts`)
- Duplicate live names are rejected only by the partial unique index `IDX_products_user_name`
  `(user_id, name) WHERE deleted_at IS NULL` — no pre-check, so racing creates are settled by the
  database too. `ProductsService` maps that index's unique violation (SQLSTATE 23505, matched by
  index name via `common/utils/unique-violation.util.ts`) to 409 `PRODUCT_ALREADY_EXISTS` after the
  transaction rolls back; any other constraint violation stays a generic 500. A soft-deleted
  product's name is free again, and the same name in another tenant is unaffected

**Stock edits (`update()`):**

- Only fields present in the body are written, in one conditional `UPDATE … WHERE id AND user_id
  AND deleted_at IS NULL`; the product form sends only fields that differ from what it loaded
- `quantity` is a precondition write and requires `expectedQuantity`: the UPDATE adds
  `AND quantity = expectedQuantity`, so an edit based on a stale form cannot overwrite stock that an
  order changed (409 `PRODUCT_QUANTITY_CONFLICT`, nothing saved). A rename keeps the current stock
- A rename onto another live product's name hits the same index and is refused with 409
  `PRODUCT_ALREADY_EXISTS`, nothing saved
- Orders, order edits/deletes and Telegram orders keep changing stock under row locks or atomic
  increments; a stock edit parked behind such a lock re-checks after it commits

**Recipients:**

File: `backend/src/modules/recipients/entities/recipient.entity.ts`

- User-owned list of customers (recipients of orders)
- Name, email, address (optional)
- Used when creating Orders
- Scoped to tenant via `user_id`

**Creation:**

File: `backend/src/modules/recipients/recipients.service.ts::create()`

- One email per recipient within an account, case-insensitive: create, update and the
  `Idempotency-Key` path check it first (409 `RECIPIENT_ALREADY_EXISTS`), and the partial unique index
  `IDX_recipients_user_email_unique` on `(user_id, lower(email)) WHERE email IS NOT NULL AND email <> ''`
  (migration `RecipientEmailUnique1793800000000`) is the rule a race cannot slip past; its 23505 maps to
  the same 409. The migration first nulled the email of all but the newest of each duplicate group
- With an `Idempotency-Key`: same replay rules as products, in one transaction with the key lock; the
  email check runs after the key lookup, so a replay of a create that stored an email returns the
  stored response instead of a 409 for its own recipient

**Update (`update()`):** `null` clears `email`, `phone` or `address`. `name` is NOT NULL, so
`name: null` is refused with 400 `VALIDATION_ERROR` before the recipient is read — the same rule
(`common/utils/null-fields.util.ts`) products apply to every field except `supplier_id`

**Deletion (`remove()`):** a recipient row is really deleted, so it is refused with 409
`RECIPIENT_HAS_ORDERS` while any order references it, live or soft-deleted. `orders.recipient_id` is
`ON DELETE CASCADE`: deleting past a soft-deleted order would purge kept history, and
`receipts.order_id` has no cascade, so an order with a receipt would fail on its foreign key. Users
cannot restore or purge a soft-deleted order, so such a recipient stays in their list permanently

---

### 7. Settings & Customization

`user_settings` stores versioned complete `document_config`, a revision and a tenant-owned immutable logo pointer. Old individual field/logo endpoints adapt to this same persistence boundary. Explicit custom-title provenance is retained, including literal `Invoice` and surrounding nonblank whitespace. New V1 custom titles must contain non-whitespace text; automatic title mode resolves Delivery/Proforma by document language. The legacy title endpoint still maps blank/whitespace to automatic. Reads and preview do not create default settings rows.

Named tenant presets are independent copies (maximum 20, trimmed 1–80 character names, optimistic revisions). Explicit preset selection/use does not save account defaults. Per-document configuration is accepted from the Orders customization editor, with no account change. Unsupported template values remain in configurations but are excluded from rendering.

Money/date preferences control presentation only: bounded number/date locales, currency display, date/time style, hour cycle and valid IANA timezone. Integer cents and order currency are unchanged. Legacy defaults write money in the document language's locale (en-US, uk-UA, ru-RU; until 2026-11-11 always ru-RU, so English documents printed "1 234,56", and a saved ru-RU is still treated as that unchosen default when the language changes), document-language numeric dates with four-digit years and seconds, visible contacts, automatic logo sizing and the fixed default timezone `Europe/Kyiv` (`DEFAULT_DOCUMENT_TIME_ZONE`, not the server's own zone) for future documents of accounts without saved formatting; documents already issued keep their frozen dates. Numeric dates match the old TemplateService `toLocaleString(locale)` presentation in that timezone; en defaults h12, ru/uk h23. Short/medium/long date styles remain explicit choices. Configuration and timezone freeze with the candidate; existing stored choices and frozen HTML are unchanged.

Logo Save normalizes a compact PNG, uploads an immutable tenant asset before the settings transaction, then switches config/pointer in one DB commit. Upload or DB failure leaves the prior account configuration and logo valid. Removal detaches references; reference-aware leased cleanup runs through scheduled bounded tenant sweeps after a 24-hour grace. PDF uploads have durable intent, guarded attachment and transactional retirement; replacement failure preserves the active PDF. Cleanup retries storage failures and never deletes a referenced active/pending logo or active PDF. Preview normalization stays entirely in memory. Logo bytes are embedded once in frozen HTML and never repeated as base64 in configuration JSON.

Public metadata uses the active frozen visible projection. Internal snapshots/configs and pending asset references do not enter ordinary receipt/order/share JSON. Legacy PDFs with no frozen metadata remain downloadable with metadata explicitly unavailable.

---

**Business mode** (`user_settings.business_mode`, `goods` | `service`, default `goods`): a UI
preference only. It picks navigation labels, hides Suppliers, sends `/dashboard` to Orders, sets the
default kind of a new catalog item and the repeat candidates (see frontend.md). It converts no
products and the backend enforces nothing with it. It is saved with onboarding completion
(`POST /settings/onboarding-complete {businessMode?}`) and changed in Settings
(`PUT /settings/business-mode`); `GET /settings/onboarding-status` returns it (`goods` when no
settings row exists; that read no longer creates the row). Both writes are throttled 10/min per user.

---

### Signature and stamp

An account can store one **signature** and one **stamp** image (`/settings/signoff`, see [api-reference.md](./api-reference.md)). They are printed on documents of styles whose capabilities say `signoff: true` (`standard`, `classic`, `minimal`, `corporate`); every other style ignores them.

**Where they are printed.**
- *Typed documents* (`documentClosing` in `templates/document-blocks.ts`): the signature image replaces the empty signing line of the **seller** block (a taller line, `.doc-sign-line-image`; without an image the old `<div class="doc-sign-line"></div>` is emitted unchanged). The stamp is an absolutely positioned `.doc-stamp` inside the seller block, only when the type's layout carries a stamp (`layout.signatures.stamp`: primary waybill, invoice, act, quotation); a sales receipt, packing list or return note prints the signature only. The buyer's line is never touched.
- *Standard waybill*: a `.signoff` block with the signature and the stamp side by side and their captions, right before the footer (`SIGNOFF_PARTIALS`: `waybillSignoffStyles`, `waybillSignoff`, in the four styles only). The block is `break-inside: avoid` and `break-after: avoid`, so it stays with the footer.

**Storage and normalization.** The image goes through `common/services/signoff-image.ts::normalizeSignoffImage` (not the logo normalizer: no GIF, no SVG): size 1 byte to 2 MiB; the first bytes must be PNG or JPEG **and** match the declared MIME type; animated PNG (an `acTL` chunk) is refused; sharp decodes with a pixel limit, `failOn: "warning"`, one page; sides 32 to 4096 px; EXIF orientation is applied and all metadata is dropped; the result is a PNG fitted in 800 x 300 (signature) or 600 x 600 (stamp), without enlarging, at most 256 KiB (one halving, then refusal). Every refusal is the same `400 VALIDATION_ERROR` naming the kind. The PNG is stored in the private logos bucket under `signoffs/{userId}/{assetId}.png` as a `document_assets` row with `kind = 'signature' | 'stamp'`, and `user_settings.signature_asset_id` / `stamp_asset_id` point at it.

**Freeze.** Like the logo, the images are embedded in the frozen HTML as data URIs, built on the server only. `RenderSnapshot.signoff` records `{ signatureAssetId, stampAssetId, signatureSha256?, stampSha256? }` and never the bytes; the key exists only when the style prints images and at least one is set, so the snapshot of a document without images is unchanged. Repair, retry and "reproduce" re-render only the stored HTML, so replacing or removing the account's images never changes an issued document; "replace" rebuilds the document with the images current at that moment. An image that cannot be read when a document is prepared (its object is missing or fails its checksum, or the asset is no longer `ready`) is skipped with a warning log (user, asset, kind) and the document is generated without it (a storage failure, as opposed to a missing or corrupt asset, is retried twice first, after 150 ms and 450 ms, `SIGNOFF_READ_RETRY_DELAYS_MS`, so a blip does not strip the images), so a damaged asset never blocks issuing; the snapshot then records `null` for that kind, and the response of the issuing call carries `warnings: [{ code: "SIGNOFF_UNAVAILABLE", kinds, message }]` (`DocumentSignoffService.load` returns `unavailable`, `ReceiptSnapshotService.prepare` passes it as `signoffUnavailable`, `ReceiptsService` attaches it to the returned row, `issuedDocument()` puts it on the wire; transient, never stored, absent when empty; a call that only returns an existing document, such as the duplicate-return answer or an already running generation, attaches none). `validatePrepared` compares the pointers as read at preparation time (usable or not), not the embedded ids, so a skipped image cannot cause a 409 loop. `ReceiptSnapshotService.validatePrepared` re-reads the pointers under the settings lock: an image removed or replaced while a document was being prepared gives `409 "Defaults changed. Refresh and generate again."`, the drawn number is handed back, and nothing is issued with the stale image.

**Deleting.** `DELETE` (and a replacement) only detaches the image and gives the old asset a 10-minute lease (`SIGNOFF_RELEASE_GRACE_MS`; a logo keeps 24 hours) and schedules the tenant's storage sweep for then; `DocumentAssetsService.collectExpired` deletes the object after the grace period if nothing references it. The collector's reference check includes `signature_asset_id` and `stamp_asset_id` (without that an active signature would be deleted a day after upload); a test with an expired lease pins this. A document never references the asset (it embeds a copy), so issued documents are unaffected.

**Privacy.** The images are never part of the public projection (`GET /public/receipts/:token` returns data without images), never of any list or settings response, and are served only to their owner (`GET /settings/signoff/:kind/image`, `private, no-store`, bearer token). The PDF reached by a public share link does contain the images the document was issued with: anyone holding the link can see them, as with the logo and the printed company data. Row-level security covers `document_assets`; a trigger (`document_settings_signoff_owner`) rejects a pointer to another account's asset or to an asset of the wrong kind, and the logo owner trigger now also requires `kind = 'logo'`.

## Dashboard & Analytics

**Cached Queries:**

File: `backend/src/modules/orders/orders-dashboard.service.ts` (`OrdersDashboardService`, read side
only; the writers in `OrdersService` and `TelegramService` invalidate)

Dashboard metrics exclude soft-deleted orders in all six raw revenue/turnover methods.
Dashboard metrics are expensive (aggregations, date grouping). Solutions:

1. **Cache with TTL** (5 minutes)
   - Query runs, result stored in Redis
   - Subsequent queries return cached value
   - On order mutation, invalidate cache pattern

2. **Cache Keys** (`backend/src/modules/orders/dashboard-cache.ts`):
   - `dashboard:v2:{method}:{userId}:{JSON args}`. The version segment changes with the payload
     shape, so entries cached by an older release are never served (they expire)
   - `OrdersService.invalidateDashboardCache(userId)` deletes `dashboard:*:{userId}:*` — every version — on order
     create/update/confirm/cancel/delete/batch and on Telegram order creation
   - Product price changes need no invalidation: profit no longer reads the current price

**Historical profit (cost snapshots).** In code "revenue" means profit and "turnover" means gross.
Profit is Σ (`unit_price_cents` − `unit_cost_cents`) × `qty` over the order's lines, using the nullable
`order_items.unit_cost_cents` snapshot — never the product's current `purchase_price_cents`.

- **Capture:** at order create (web and Telegram) from the locked product row; on a DRAFT edit a line
  with the same product and quantity keeps its stored cost (including NULL), any other line captures
  the current cost. Nothing is captured on confirm; once confirmed the lines are immutable. A
  product cost that is not a non-negative integer is stored as NULL rather than guessed.
- **Legacy lines** (written before snapshots existed) hold an estimate. Migration
  `1792310000000-BackfillOrderItemUnitCost`, the owner's knowing decision so existing users get their
  analytics back, set `unit_cost_cents` to the product's purchase price at backfill time and
  `unit_cost_estimated` to true on every line without a cost: all order statuses, soft-deleted orders
  and lines on soft-deleted products. That price estimates the historical cost, it is not the truth.
  It stays frozen like any snapshot, so a later price change does not move it. New lines keep
  capturing real snapshots with the flag false, and a line that already had one was not touched.
- **Unknown** (NULL) now remains only where no valid cost could be assigned: a negative product cost
  is never stored, at capture or by the backfill, and the backfill skips a line whose product belongs
  to another tenant (it logs their count and the release continues).
- **Queries** drop the join to `products` (it never filtered rows: the line FK guarantees the product
  row and products are only soft-deleted) and report `unknown_cost_lines`,
  `unknown_cost_turnover_cents` and `profit_complete` per group. The profit is NULL when no line of a
  group has a known cost; a day without orders is a complete 0. Turnover is unchanged.
- **UI:** null profit reads "—" with "Cost unknown"; incomplete profit gets a "Partial" badge whose
  tooltip names the excluded lines and turnover; the sparkline leaves gaps; the CSV leaves the profit
  cell empty and adds `profit_complete`, `unknown_cost_lines`, `unknown_cost_turnover` columns.
- **Rollout:** `1792300000000-AddOrderItemUnitCost` (additive nullable column + CHECK ≥ 0) and
  `1792310000000-BackfillOrderItemUnitCost` (the `unit_cost_estimated` flag and the estimates) are
  applied by `scripts/deploy-production.sh` with the new image before containers swap. Old code
  ignores both columns (the flag has a default, its inserts store a NULL cost), so rolling back to the
  old image is safe. Never run `AddOrderItemUnitCost`'s `down` in production: it drops the captured
  costs. The backfill's `down` clears only flagged lines and drops the flag, so real snapshots survive;
  a draft line edited after the backfill is written again with the flag false, so one that kept its
  estimate stays populated. Roll back to the old image before running that `down`: TypeORM includes
  the defaulted column in INSERT … RETURNING, so the current entity cannot write order lines once the
  column is gone. The migration does not touch Redis: dashboard entries cached just before
  it can keep showing the old figures for up to their 5-minute TTL.

**Metrics Provided:**

Naming: the code and API call the profit metrics "revenue" (`SUM((unit_price - purchase_price) * qty)`), while "turnover" is the sales amount. The UI labels (en/ru/uk) say Profit / Прибыль / Прибуток for the revenue metrics and Turnover for sales; the translation keys keep the `revenue` names.

- Total Revenue (profit; all-time, selected period). A selected period is a range of UTC days with both ends
  included (`DateRangeDto`), the same days `daily-revenue` groups by
- Daily Revenue (time series)
- Revenue by Product (breakdown)
- Revenue by Recipient (breakdown)
- Order Status Summary (draft/confirmed/cancelled counts)
- Turnover (order count variants of above)

Files:
- `backend/src/modules/orders/dto/dashboard-response.dto.ts` — Response shapes
- `backend/src/modules/orders/orders-dashboard.service.ts` — Implementations (the eight cached `get*` methods)

---

## Data Model Diagram

```
┌─────────────┐
│ User        │
├─────────────┤
│ id (PK)     │
│ email (UQ)  │
│ password    │
│ isActive    │
└──────┬──────┘
       │
       ├─── 1:N ────→ Product (user_id FK)
       │
       ├─── 1:N ────→ Recipient (user_id FK)
       │
       ├─── 1:N ────→ Order (user_id FK)
       │               ├─── 1:N ────→ OrderItem
       │               │               └─── M:1 ────→ Product
       │               └─── 1:N ────→ Receipt
       │
       ├─── 1:1 ────→ UserSubscription
       │               └─── (creem_subscription_id, creem_status, plan)
       │
       └─── 1:1 ────→ UserSettings
                       └─── (receipt_template_id, logo_url, language)

┌────────────────┐
│ Order          │
├────────────────┤
│ id (PK)        │
│ user_id (FK)   │
│ recipient_id   │
│ status (enum)  │
│ total_cents    │
│ currency       │
│ created_at     │
│ updated_at     │
│ deleted_at     │ (soft delete)
└────────────────┘

┌──────────────────────┐
│ OrderItem            │
├──────────────────────┤
│ id (PK)              │
│ order_id (FK)        │
│ product_id (FK)      │
│ unit_price_cents     │
│ unit_cost_cents NULL │ (cost snapshot or backfilled estimate; NULL = unknown)
│ unit_cost_estimated  │ (true = backfilled estimate; internal, never selected)
│ qty                  │
│ line_total_cents     │
└──────────────────────┘

┌────────────────┐
│ Receipt        │
├────────────────┤
│ id (PK)        │
│ order_id (FK)  │
│ user_id (FK)   │
│ status (enum)  │
│ pdf_url        │
│ progress (0-100)
│ created_at     │
└────────────────┘

┌──────────────────────┐
│ IdempotencyKey       │
├──────────────────────┤
│ idempotency_key (PK) │
│ order_id (FK)        │
│ response_data        │
│ expires_at (24h TTL) │
└──────────────────────┘
```

---

## Invariants & Business Rules

1. **Order Creation:**
   - Every order gets `order_number`, a per-account counter (1, 2, 3, ...) that people quote instead of the UUID. It is taken inside the creating transaction (`orders/order-number.ts`, under a per-account advisory lock) and counts soft-deleted orders, so a number is never reused. The unique index `(user_id, order_number)` backs it, and a `BEFORE INSERT` trigger numbers any row inserted without one (seed scripts, manual SQL) under the same lock. Existing orders were numbered in creation order by migration `AddOrderNumber1792600000000`
   - Subscription limits must not be exceeded
   - Recipient must exist and belong to user
   - Products in OrderItems must exist and belong to user
   - Each OrderItem quantity must be ≥ 1

2. **Order State Machine:**
   - DRAFT → CONFIRMED
   - DRAFT → CANCELLED
   - CONFIRMED → CANCELLED (voids the order's documents and revokes share links; no stock return)
   - CANCELLED → terminal (cannot be confirmed, edited or re-cancelled; can still be deleted)
   - Every transition locks the order row and checks the status under the lock

3. **Receipt Generation:**
   - Can only generate receipt for CONFIRMED orders
   - Only one receipt per order
   - Template must be allowed by user's plan

4. **Subscription Entitlements:**
   - See the table in *Plans & Limits*: counts, templates, document types, retention and features

5. **Tenant Isolation:**
   - Every query must filter by `user_id`
   - A post-auth interceptor and same-connection transaction-local context apply RLS to reads and writes
   - Public receipt tokens grant only SELECT access to their receipt graph, never full owner access
   - No cross-tenant data leakage

6. **Idempotency:**
   - Same `Idempotency-Key` within 24 hours returns same response (orders, products, recipients, suppliers); for all but orders a different body under the same key is refused with 422 `IDEMPOTENCY_KEY_REUSED`
   - Prevents duplicate orders, products and recipients if the client retries, also concurrently
   - Keys are per user and per kind: an order, a product and a recipient key of the same value are
     independent

7. **Soft Deletes:**
   - Orders are deleted via the `deleted_at` timestamp; cancellation is a separate status change
     that keeps the order and its stock reservation
   - Queries exclude soft-deleted records unless explicitly included
   - A soft-deleted order still blocks deleting its recipient (`RECIPIENT_HAS_ORDERS`)
   - All six raw revenue/turnover aggregation queries also filter `o.deleted_at IS NULL`
   - Preserves audit trail

8. **Data Integrity:**
   - All monetary amounts in cents (no floats, no precision loss)
   - Transactions are ACID (no partial updates)
   - Foreign key constraints prevent orphans

9. **Goods and services:**
   - `products.kind` and `order_items.kind` are `goods` or `service` (CHECK); existing rows are goods,
     with no inference from zero stock or cost
   - A product's kind never changes; an order line's kind is frozen at creation
   - Service lines never read or write stock, freeze no cost, cannot be returned and never trigger
     an automatic waybill; an order with any goods line behaves as before
   - Business mode is a UI preference only; switching it converts nothing

---

## See Also

- [backend-patterns.md](./backend-patterns.md) — NestJS module structure, services, guards, interceptors
- [api-reference.md](./api-reference.md) — HTTP endpoints, request/response bodies
- [frontend.md](./frontend.md) — React UI, how these flows surface to users

## Receipt design settings consistency

Blank/null/whitespace stored receipt titles use the selected document language and template: the default is «Видаткова накладна» / «Расходная накладная» / "Delivery note", and Delivery/Proforma retain their specialized localized names («Накладна на відвантаження» / «Отгрузочная накладная» / "Shipping note"; «Проформа-інвойс»). A nonblank stored title, including the literal `Invoice` or «Інвойс» (the old default), remains custom. The UI receives explicit `hasCustomReceiptTitle` provenance; it shares the document-language query with the gallery rather than using the interface language for document previews.

Branded alone uses the configured accent (`#3B82F6` when unset); Proforma alone displays payment/delivery terms. All nine company fields survive partial company updates. Logo replacement validates and normalizes PNG/JPEG/GIF/static SVG to PNG before overwriting the existing fixed key; a failed upload does not pre-delete the previous logo. Footer title/subtitle save together atomically.

The plan's per-type document limit is rechecked under the tenant lock at each successful initial promotion, including multiple already queued candidates, one retirement per promotion. Only the eligible oldest generated document of the promoted document's type is deleted or purged; processing/failed receipts and other tenants are preserved. Eviction first chooses oldest rows, locks the orders of evicted locking documents in id order, then locks/refetches the receipt IDs in stable order before retiring any PDF/logo lease and deleting tenant-scoped pointers and recounting `orders.is_locked` of those orders. Repair and promotion acquire their current receipt row before PDF lease locks. Order-file deletion explicitly requires the tenant and takes tenant → order → receipt-batch → lease locks, with no tenant lock added after an order lock. Replacements do not consume another slot. Outbox terminal reconciliation cannot overwrite a promoted or changed candidate. Late uploads retain durable cleanup intent until settlement, while only live unexpired uploading leases consume the 25 concurrent-upload slots, with per-object backoff and independent PDF/logo sweeps; there is no eager deletion after ambiguous commits. Automatic logos retain each original template cap and spacing, including Corporate 80 px with 10 px bottom margin.
