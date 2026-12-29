# ReceiptMaster — Agent Context

**Last Updated:** 2026-12-28

Start here. This folder is the engineering context set for **AI coding agents** working on
ReceiptMaster. Read the one or two documents relevant to your task (routing table below) — you
should not need to read all four to be productive.

> These are *how the code works* docs. For product/marketing framing see the root
> [`README.md`](../../README.md), [`PROJECT.md`](../../PROJECT.md), and
> [`docs/PRODUCT_DOCUMENTATION.md`](../PRODUCT_DOCUMENTATION.md).

---

## 30-second overview

ReceiptMaster is a **multi-tenant SaaS** for order management, invoice/receipt PDF generation,
and business analytics. Users create orders for recipients, generate branded receipt PDFs
(async), and have plan limits (Free / Pro / Business). Creem payments are explicitly disabled
by default; existing entitlements and quotas still apply.

| Layer | Stack |
|---|---|
| **Frontend** | React 19 + TypeScript, Vite, Tailwind CSS v4, React Router 7, TanStack React Query 5, i18next (en/ru/uk), Axios |
| **Backend** | NestJS 10, TypeORM 0.3 + PostgreSQL, Passport + JWT, BullMQ + Redis (jobs), Zod (env), Swagger |
| **Infra** | Docker Compose, single Hetzner server, Nginx, S3 (receipt storage), Telegram (notifications) |
| **Repo** | Yarn workspaces monorepo (`backend/`, `frontend/`) — Node 20 |

Multi-tenancy is enforced by `user_id` scoping **plus** post-auth tenant context on each query connection and PostgreSQL Row-Level Security — see
[backend-patterns.md](./backend-patterns.md).

---

## Which doc should I read?

| If you're working on… | Read |
|---|---|
| A backend module, guard, interceptor, job, auth, tenancy, "how do we do X in Nest" | [**backend-patterns.md**](./backend-patterns.md) |
| A domain flow — orders, receipt/PDF generation, billing, subscriptions, notifications | [**business-logic.md**](./business-logic.md) |
| Calling / changing an HTTP endpoint (all 126 HTTP operations, 125 on 96 paths in the OpenAPI contract, request/response shapes, webhooks) | [**api-reference.md**](./api-reference.md) |
| Sentry initialization, unexpected 5xx capture, EU DSNs and event filtering | [Sentry error reporting](./backend-patterns.md#sentry-error-reporting) |
| `GET /api/v1/public-config`, browser settings and caching | [Public runtime configuration](./backend-patterns.md#public-runtime-configuration) |
| Integration env variables, release overrides, attribution activation and rotation | [Integration environment variables](./backend-patterns.md#integration-environment-variables) |
| Operator Telegram bot and chat configuration | [Operator Telegram alerts](./backend-patterns.md#operator-telegram-alerts) |
| Transactional email (Resend/Brevo failover, dormant mode), password reset, welcome email, email change with the current password | [backend-patterns.md](./backend-patterns.md) ("Transactional email"), [business-logic.md](./business-logic.md) (user management), [api-reference.md](./api-reference.md) (`/auth/password-reset/*`), [frontend.md](./frontend.md) (`/forgot-password`, `/reset-password`) |
| 14-day Start trial and promo codes (`subscription/trial/`: grant, per-IP and daily caps, `POST /subscription/trial`; `TrialBanner`) | [backend-patterns.md](./backend-patterns.md#own-start-trial-settings), [business-logic.md](./business-logic.md) (billing and entitlements), [API](./api-reference.md#start-trial), [frontend.md](./frontend.md#start-trial-and-promo-codes) |
| Lifecycle emails (`email/lifecycle/`: trial-ending and failed-payment scan, dormant), `/email/preferences`, `/email/unsubscribe` and the `/unsubscribe` page | [backend-patterns.md](./backend-patterns.md#lifecycle-emails-emaillifecycle), [business-logic.md](./business-logic.md) (user management), [API](./api-reference.md#unsubscribe-from-trial-reminders), [frontend.md](./frontend.md) (`/unsubscribe`) |
| Google sign-in (dormant: `users/google/`, PKCE, binding cookie, linking rule, `AddGoogleSignIn1794600000000`, `/auth/google/done`, Profile "Connect Google") | [API](./api-reference.md#sign-in-with-google), [business-logic.md](./business-logic.md) (user management), [migration and rollback](./backend-patterns.md#google-sign-in-migration-deploy-lists-and-rollback), [frontend.md](./frontend.md) (AuthContext, `/auth/google/done`) |
| Consent banner, Meta Pixel / Google tag (dormant), `trackSignUp`, `navigateAfterAuth`, attribution waiting for consent | [frontend.md](./frontend.md#consent-banner-and-ad-pixels-shipped-dormant), [Integration environment variables](./backend-patterns.md#integration-environment-variables) |
| Services vs goods (`products.kind`, `order_items.kind`, no stock/returns/auto-waybill for services, SWIFT and per-line units on invoices), business mode (`PUT /settings/business-mode`, `useBusinessMode`), service onboarding wizard, Services/Clients navigation, `AddServiceProducts1794700000000` | [business-logic.md](./business-logic.md) ("Goods and services", §6 Products, §9 invariants), [frontend.md](./frontend.md#business-mode-and-service-first-ui), [API](./api-reference.md#update-business-mode), [deploy/rollback](./backend-patterns.md#service-products-migration-deploy-lists-and-rollback) |
| NBU payment QR on UAH invoices (`receipts/payment-qr.ts`) | [business-logic.md](./business-logic.md) ("NBU payment QR on invoices") |
| Repeat an order for a month (`POST /orders/:id/repeat`, then invoice and act) | [business-logic.md](./business-logic.md#repeat-order-повторити-за-місяць), [API](./api-reference.md#repeat-order), [frontend.md](./frontend.md#orders-repeat-for-a-month) |
| `/uk/it-fop` landing for IT sole proprietors (prerendered, Ukrainian only) | [frontend.md](./frontend.md) ("Prerendered pages") |
| Anonymous invoice, act, primary waybill, sales receipt and quote generators (`receipts/public-tools/`) | [API contract](./api-reference.md#public-tools), [rendering and limits](./backend-patterns.md), [document rules](./business-logic.md) |
| Ukrainian tool directory and `/tools/vydatkova-nakladna`, PDF forms and blog links | [Frontend routes and prerendering](./frontend.md), [public tools API](./api-reference.md#public-tools) |
| Any frontend work — pages, localized landing routes, prerendering and sitemap generation, data fetching, hooks, contexts, checkout, i18n, order documents (standard and primary waybill/quote/invoice/act/sales receipt/packing list/return note), requisites forms, the `/documents` list, document numbering and signature/stamp settings | [**frontend.md**](./frontend.md) |

Common combinations: a **full-stack feature** → `backend-patterns` + `frontend` + `api-reference`;
**understanding a business rule** → `business-logic` (+ `api-reference` for the surface).

---

## Repo map

```
market/
├── backend/                 # NestJS API
│   ├── db/roles/            # production role scripts + rollout runbook (README.md)
│   └── src/
│       ├── main.ts, app.module.ts
│       ├── modules/         # orders (incl. order repeat), products, receipts, recipients,
│       │                    #   settings, subscription (trial/ = 14-day Start trial and caps),
│       │                    #   suppliers, users, creem, telegram, email (provider failover;
│       │                    #   imports no domain module; lifecycle/ = trial and failed-payment
│       │                    #   emails, preferences, unsubscribe)
│       ├── common/          # guards, interceptors, filters, pipes, subscribers,
│       │                    #   tenancy (ALS/interceptor/query runners), idempotency (keyed creates),
│       │                    #   middleware, services, utils, entities, dto
│       ├── config/          # env schema (Zod), TypeORM config, migrations
│       └── openapi/         # contract exporter/--check, shared Zod-derived schemas, doc decorators
├── frontend/                # React app
│   ├── src/
│   │   ├── main.tsx, App.tsx (routing + providers)
│   │   ├── pages/           # public and dashboard routes, including DocumentsPage at /documents,
│   │   │                    #   UnsubscribePage at /unsubscribe, ItFopLandingPage at /uk/it-fop
│   │   │   └── tools/       # directory and eight tools, including WaybillToolPage and Ukrainian content
│   │   ├── components/      # per-feature UI; documents/ = /documents page, settings/ = document editor, numbering, signoff,
│   │   │                    #   orders/ = order list and the repeat-for-a-month dialog, subscription/ = TrialBanner
│   │   ├── services/        # OrderService, ReceiptService
│   │   ├── lib/             # api.ts (Axios client + interceptors), auth-session.ts
│   │   │                    #   (cross-tab refresh outcome), api-errors.ts, profit.ts
│   │   │                    #   (unknown/partial profit display helpers), chunk-load.ts
│   │   │                    #   (stale-chunk reload guard for AppErrorBoundary)
│   │   │   └── tools/       # tool registry, form profiles, request builder and anonymous client
│   │   ├── hooks/           # useOrders, useCheckout, useReceiptSocket, useServerPagination, …
│   │   ├── contexts/        # AuthContext, ThemeContext
│   │   ├── providers/       # BillingProvider
│   │   └── prerender/       # landing, legal, blog and tool pages as static HTML: route list, build renderer, takeover
│   ├── prerender.mjs        # build step after `vite build` (see frontend.md, "Prerendered pages")
│   └── e2e/                 # browser regression suite (`node frontend/e2e/run.mjs`)
│                            #   — see frontend/e2e/README.md
├── docker-compose*.yml      # dev / self-built prod / production variants
├── nginx/                   # reverse proxy
└── docs/context/            # ← you are here
```

## Running it

```bash
yarn install:all         # install root + workspaces
yarn dev                 # backend (start:dev) + frontend (vite) concurrently
yarn docker:up           # full stack via docker-compose
yarn db:migrate          # run TypeORM migrations
```

Dev servers run in **tmux** (a hook enforces this). See the root [`README.md`](../../README.md)
for the full script list and [`PROJECT.md`](../../PROJECT.md) for infrastructure detail.

---

## Keeping these docs honest

These describe real code as of the *Last Updated* date, with file paths so you can verify.
If you change a documented pattern, endpoint, or flow, update the matching doc in the same
change — the routing table above is only useful if an agent can trust it.

## Document customization map

Account configuration, tenant presets and immutable logo assets live in `backend/src/modules/settings/document-config*`, `services/document-*.service.ts` and their entities. Frozen preparation/promotion live in receipt `services/document-render`, `receipt-snapshot`, `receipt-artifact` and `receipt-projection`. `frontend/src/hooks/useDocumentDraft.ts` and settings `DocumentEditor` share the Settings and Orders customization workflow. No permanent render-history subsystem is added; each receipt has one active document and at most one pending candidate.

Typed documents (including the primary waybill, excluding the standard waybill) live in `backend/src/modules/receipts/`:

| File | What it owns |
|---|---|
| `document-types.ts` | `DOCUMENT_TYPE_SPECS`: per type the allowed order statuses, `locking`, `requiresMoney`, required requisites and warnings, `multiplePerOrder`, fixed heading, and `layout` (party roles, payment block, `money`, notice, grand-total label, unknown-VAT notice, items heading and unit, signatures, allowed styles); `REISSUABLE_DOCUMENT_TYPES` |
| `frozen-document.ts` | `buildFrozenDocument`: the requisites, details (due date, quotation validity, return lines) and issue date frozen at generation |
| `services/document-view.ts` | `buildDocumentRenderData`: frozen document + order → the pre-formatted `document` view the templates print (totals and VAT, payment purpose, IBAN grouping, unit, signatures) and the translation overrides |
| `templates/document-blocks.ts` | `DOCUMENT_PARTIALS`: the five Handlebars slots (`documentStyles`, `documentParties`, `documentPayment`, `documentTotals`, `documentClosing`) the four document styles include |
| `templates/translations/document-labels.ts` | `DOCUMENT_LABELS` (all wording of the blocks, uk/ru/en, key parity checked), `STYLE_LABEL_OVERRIDES` (receipt-only style labels per type), `TAX_ID_LABELS` |
| `return-note.ts`, `return-note-ledger.ts` | return-note lines and source (`ReturnSource`), the `order_items.returned_qty` ledger, duplicate-submit detection |
| `order-lock.ts` | `LOCKING_DOCUMENT_TYPES` and `syncOrderLock` (kept equal to the specs' `locking` by a test) |
| `document-retention.ts` | Which document types are deleted and which only lose their file when the plan's per-type limit is passed |

### Adding a document type

First decide whether the feature needs a new type or a form of an existing type. The primary waybill shares the waybill row, counter, plan entitlement and order lock. Its request selects `details.form: "primary"`. The frozen `snapshot.document` block identifies the form for retries, replacement, return notes and retention. Keep `DOCUMENT_TYPE_SPECS.waybill` for standard waybills and use `blockSpecFor` for typed blocks, including `PRIMARY_WAYBILL_SPEC`. Check both forms in the frontend parity spec and preserve the standard waybill goldens.

For a new type follow these steps.

1. Add the value to `DocumentType` (`entities/receipt.entity.ts`) with a migration for the Postgres enum, and decide whether the partial unique index (one live row per order and type) applies.
2. Add its spec to `DOCUMENT_TYPE_SPECS` (`document-types.ts`); add it to `LOCKING_DOCUMENT_TYPES` (`order-lock.ts`) if `locking`, to `REISSUABLE_DOCUMENT_TYPES` if a void frees the slot, and to `RECORD_KEPT_TYPES` (`document-retention.ts`) if its row must outlive the plan's limit and lose only its file.
3. Add its `details` schema (`document-schemas.ts`) and freezing (`frozen-document.ts`), and any new view field in `services/document-view.ts`; templates read only view flags, never the type.
4. Add every new label to all three languages of `DOCUMENT_LABELS` and an entry to `STYLE_LABEL_OVERRIDES` (`document-labels.ts`).
5. Check the create targets, design filter, requisites forecast, request builder and retention behavior. Mirror the type in the frontend (`frontend/src/lib/document-types.ts`, locales); `frontend/e2e/document-types-parity.spec.mjs` compares the two.
6. Record golden digests for the new type (`services/document-layout.spec.ts`) and check the waybill goldens (`waybill-html-golden.spec.ts`) did not move.
7. Update `business-logic.md`, `api-reference.md` and `frontend.md`, and the Terms/Privacy pages if the type has legal meaning.
