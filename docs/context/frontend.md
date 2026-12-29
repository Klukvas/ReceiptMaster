# ReceiptMaster Frontend — Agent Onboarding

**Last Updated:** 2026-12-30
**Stack:** React 19.1, TypeScript ~5.8, Vite 7.1, Tailwind CSS v4, TanStack React Query 5.86

This document teaches an AI coding agent how the ReceiptMaster frontend works and how to build features here.

## Project Layout

Root: `/Users/andreypavlenko/Desktop/Projects/b2c/market`

```
frontend/
├── e2e/                      # Browser regression suite — see frontend/e2e/README.md
├── src/
│   ├── main.tsx              # App entry point (initializes React 19, loads i18n, error boundary)
│   ├── App.tsx               # Provider setup + routing (React Router 7.8)
│   ├── pages/                # Page components (lazy-loaded for code splitting)
│   ├── components/           # Organized by feature (orders/, products/, ui/, etc.)
│   ├── services/             # Business logic (OrderService, ReceiptService)
│   ├── hooks/                # Custom React hooks (useOrders, useAuth, useServerPagination, etc.)
│   ├── contexts/             # React Context (AuthContext, ThemeContext)
│   ├── providers/            # Context providers (BillingProvider for the billing capability)
│   ├── lib/                  # Utilities (api.ts, api-errors.ts, chunk-load.ts, i18n.ts)
│   ├── prerender/            # Static HTML for landing, legal, blog and tool pages: routes, build-time renderer, document composition, browser takeover
│   └── locales/              # i18next translations (en, ru, uk)
├── package.json
├── prerender.mjs             # Second half of `yarn build`: writes the prerendered pages into dist/
├── vite.config.ts
├── tailwind.config.js
└── tsconfig.app.json
```

## Bootstrap & Routing

### Entry Point: `main.tsx`
- Renders React app into `#root`, after `preloadPrerenderedPage` (see "Prerendered pages (blog)"; resolves at once for every other page)
- Loads i18n (lines 4–5) **before** `<App />`
- Strict mode on for dev
- Wraps `<App />` in `AppErrorBoundary`, so nothing that throws while rendering leaves a blank page

### Runtime config, public analytics and signup attribution

Before router effects, `main.tsx` snapshots the initial URL and referrer and starts
`lib/public-config.ts` independently of billing, prerender takeover and React mount.
`getPublicConfig()` shares one promise per document for an anonymous
`GET /api/v1/public-config` using the same `VITE_API_URL` base as the API client.
The response must carry the base shape
`{ sentryDsn: string | null, cfBeaconToken: string | null, release: string | null, attributionEnabled: boolean }`
and no keys beyond it and the five feature fields below; any deviation disables Sentry, the
beacon and attribution together. `getFeatureFlags()` reads the newer fields from the same
request, each validated on its own and off when missing or malformed: `googleSignIn` and
`emailLive` (`true` only), `metaPixelId` (`/^\d{5,20}$/`), `googleTagId`
(`/^(G|AW)-[A-Z0-9]{4,20}$/`), `googleAdsSignupLabel` (`/^[\w-]{1,64}$/`). So an older backend
without them keeps every base integration and leaves Google sign-in and the pixels dormant.
`components/auth/google-config.ts` and `lib/ad-pixel-config.ts` are thin readers of
`getFeatureFlags()`; there is no second request.
A non-200, network error or three-second timeout disables everything.
Once the public config resolves, `main.tsx` calls `initSentry(config)` on all routes
without delaying the first render. If initialization fails, error reporting stays disabled.

Use `captureFrontendError` in `lib/sentry.ts`. Never call `Sentry.captureException` directly.
The guard in `lib/sentry-guard.ts` suppresses repeats for five minutes in memory. Each tab
session allows 20 SDK capture attempts across reloads. Before capture the guard rereads
and increments only the count in `sessionStorage` under `sentry-sent-count`. A full budget,
invalid count or failed read or write blocks capture with one console warning per page load.
Totals grow with tabs and users. The backend separately allows 100 attempts per rolling
hour per process, with independent budgets for replicas and a fresh budget on restart.

`lib/analytics.ts` matches the original pathname against the prerender route registry.
The landing pages (`/`, `/uk`, `/ru`) include pricing anchors. Tools, legal pages
and the blog use routes without locale prefixes. Blog articles must match
the Markdown inventory, with Ukrainian translations using the `-uk` slug suffix.
Receipt links, shares, password and token links, private app pages and unknown paths are excluded.
With a nonblank token, the loader waits for window `load` and an idle callback
(timer fallback), rechecking the original public path and token exclusions at each step.
It inserts one deferred Cloudflare Web Analytics script with `spa: false`. Until the
script loads, a same-document navigation away from the eligible visit strips the token
and moves the pending script into an inert document to prevent execution. The loader
never reinjects on navigation. Keep automatic injection off at Cloudflare.

Only `attributionEnabled: true` enables capture in `lib/attribution.ts` on an eligible first visit,
including direct traffic. The first valid `rm.attribution.v1` localStorage record wins for
90 days. The registration request can carry `attribution` with `utmSource`, `utmMedium`,
`utmCampaign`, `utmContent`, `utmTerm` and `ref` (128 characters each), external HTTP(S)
`referrerOrigin` (255) and public `landingPath` (512, no query or fragment).
The client strips controls, trims and revalidates stored fields. Corrupt, expired or
inaccessible data never blocks registration. Signup waits up to 1.2 seconds for the shared
boot promise. With attribution enabled, signup reads an existing record even after a
private entry such as `/dashboard`. Private entries never capture a new first touch.
If config is still pending, failed or disabled, signup neither reads nor writes the record
and omits the request field. After successful registration, `AuthContext` attempts one guarded
`localStorage.removeItem("rm.attribution.v1")` before dashboard navigation regardless
of config state. Failed
registration leaves the record intact. The signup deadline leaves the shared config
fetch running, but a late response cannot recreate the record after success.
**While the consent banner is active** (a pixel id is set), `startConsentedAttribution`
stores the first touch only after the visitor accepts (the URL and referrer of the initial
landing are kept in memory until then); rejecting stores nothing. While dormant (no pixel id)
capture is exactly as described above.
Activation requires owner review after the 30-day notice period,
including any consent requirements for device storage. The CI runner lists suites explicitly.
Its `legal-pages` suite runs both the localized disclosures and `e2e/attribution.spec.mjs`
against intercepted config and registration requests.

### Consent banner and ad pixels (shipped dormant)

`components/consent/ConsentBanner.tsx` (mounted in `main.tsx`) appears only when
`metaPixelId` or `googleTagId` is set, and only on public pages (`isPublicVisit`). One category,
"analytics & advertising"; Accept and Reject are the same size and style. The choice is
`rm.consent.v1` in localStorage (`{ ads, version, at }`, `lib/consent.ts`). The footer's "Cookie
settings" (`CookieSettingsButton`, also on the Cookie Policy page) reopens it; withdrawing deletes
`_fbp`, `_ga*` and `_gcl*` (best effort) and reloads. Dormant, neither the banner nor the button
renders.

`lib/ad-pixels.ts` loads Meta Pixel (`autoConfig` false, `disablePushState = true`) and the Google
tag (`send_page_view: false`, consent granted after acceptance, `allow_google_signals: false`)
**only after acceptance and only on public pages**: never on the dashboard, `/r/:token`, reset,
unsubscribe or Google done pages. Page views are sent by hand with origin and path only. When the
SPA moves from a public to a private page with the scripts loaded, the page reloads so private
pages run in a fresh document. They never receive user data.

- `trackSignUp()`: a Google Ads conversion (`AW-` tag plus `googleAdsSignupLabel`) and Meta
  `CompleteRegistration`, no user data; a no-op unless the pixels are loaded, never throws.
  `AuthContext.register` calls it right after a successful email registration. Google sign-up
  does not report it: the exchange response does not say whether the account was created.
- `navigateAfterAuth(path)`: when the pixels are loaded, enters the app with
  `location.assign` (a full load) and returns true; otherwise false and the caller uses the router.
  `AuthContext` login and register go through it.

A future edge CSP must allow `connect.facebook.net` and `www.googletagmanager.com`.
Spec: `e2e/consent-banner.spec.mjs`.

### Render failures: `components/common/AppErrorBoundary.tsx`

The only error boundary, around the whole app (`App.tsx` itself has just `Suspense`). A tab left open
across a deploy asks for a lazy-route chunk that no longer exists, and `React.lazy` rethrows that
during render. `lib/chunk-load.ts` recognises the failure (`isChunkLoadError` knows the Chromium,
Firefox, Safari and Vite preload wording, plus Safari's "'text/html' is not a valid JavaScript
MIME type" for a host that answers the missing chunk with `index.html`). The boundary keeps `PageSpinner` up and reloads once,
which works because nginx serves `index.html` with `no-cache` and so returns the new chunk names.
`claimChunkReload` allows one reload per `CHUNK_RELOAD_GUARD_MS` (60 s, in `sessionStorage`), and
refuses when storage is unavailable, since an unguarded reload could loop. A chunk still failing
after that, or any other render error, shows `ErrorFallback` (`appError.*`) with a Reload button;
the detail goes to `console.error` only. The fallback replaces the whole tree, so it has no links
and a reload is the way out. Errors in event handlers and queries never reach it.

### App Structure: `App.tsx`
**Provider stack (top→down):**
1. `<HelmetProvider>` — react-helmet for SEO (title, meta tags)
2. `<QueryClientProvider>` — TanStack React Query (caching, server state)
3. `<ThemeProvider>` — dark/light mode context
4. `<AuthProvider>` — session + current user context
5. `<BrowserRouter>` — React Router 7.8 routing
6. `<BillingProvider>` — billing capability flag; inside the router because it does nothing on the public share route `/r/:token` (`providers/billing-route.ts`)
7. `<Toaster>` — react-hot-toast notifications (top-right; `bottom-center` on phones below `sm`, `hooks/useMediaQuery.ts`, so a toast never covers an open dialog's header and Close; `NotificationToast` follows the same rule)

**Query client config** (lines 73–82):
- Default `staleTime: 5 min`, `gcTime: 10 min` (keep unused data 10 min before GC)
- `retry: 1` on failed queries
- No refetch on window focus (good for long-running sessions)

### Route Map

| Path | Component | Auth | Layout | Notes |
|------|-----------|------|--------|-------|
| `/`, `/uk`, `/ru` | `HomePage` | No | None | English, Ukrainian and Russian landing pages with localized titles, descriptions and reciprocal hreflang links |
| `/dashboard` | `DashboardHomePage` | Yes | Layout | Main dashboard. Every query group shows an inline `role="alert"` with Retry on failure (never a 0 or an "all well-stocked" empty state; figures fall back to "—"); widget failures also feed the page banner via `useHasFailedQuery`. Skeletons live in `components/dashboard/DashboardSkeletons.tsx` (real heights, painted after 200 ms) |
| `/products` | `ProductsPage` | Yes | Layout | Manage products; in service mode the same route is the **Services** catalog (see *Business mode*) |
| `/recipients` | `RecipientsPage` | Yes | Layout | Manage buyers (labelled **Clients** in service mode) |
| `/suppliers` | `SuppliersPage` | Yes | Layout | Manage suppliers (hidden from the sidebar in service mode; the URL still opens) |
| `/orders` | `OrdersPage` | Yes | Layout | Core CRUD: orders. The status filter is kept in `?status=` (draft, confirmed or cancelled); clicking a row opens its details; bulk Approve asks for confirmation first (it locks the orders and may create receipts) |
| `/documents` | `DocumentsPage` | Yes | Layout | Every document across orders (table on desktop, cards on phones) with filters kept in the URL — see "Documents page" |
| `/analytics` | `DashboardPage` | Yes | Layout | Charts & analytics. The date range stays ordered (moving one end past the other drags the other along); CSV export is disabled for an empty period and prefixes cells starting with `= + - @` with `'` (`lib/csv-safety.ts`) so spreadsheets do not run them as formulas. Changing the period keeps the previous figures on screen (`placeholderData: keepPreviousData`), dimmed with `aria-busy` and an "Updating" cue; charts format money in the data's currency and honour reduced motion (`usePrefersReducedMotion`); date-only strings are formatted as local days (`periodLabel.ts`) |
| `/settings` | `SettingsPage` | Yes | Layout | One **Documents** tab, Subscription and Advanced. Documents has three sub-tabs (`components/settings/DocumentsTab.tsx`, `?section=company|design|numbering`, default `company`): **Company details** (the editor's business card, `CompanyRequisitesCard` «Tax, bank and signatory» right under it, customer details, then signature/stamp), **Design** (template, colour and logo, texts, language and formats, saved sets) and **Numbering**. One `useDocumentDraft` serves the first two, so an unsaved design change and the preview carry across them; `DocumentEditor`'s `visibleGroups` picks the groups (`DOCUMENT_GROUPS` in `document-layout.ts`). Old links keep working: `?tab=company` → Company details, `?tab=receipt|language` → Design. The last sub-tab is remembered while another tab is open. Tabs follow the ARIA tabs pattern (arrow keys, Home/End, roving tabindex) with a fade on the right while tabs are scrolled out of view. The sticky save bar of `DocumentEditor` appears only when there is a draft, a save in progress or an error (always in the "Customize document" modal); a successful save shows a toast. On the settings page it saves the design draft and the requisites together (`hooks/useDocumentsSave.ts`); while a sticky bar is on screen, `html` gets `scroll-padding-bottom` (`[data-sticky-save-bar]` in `index.css`) so a focused field is not hidden under it. `--color-ring` is opaque so the focus indicator stays above 3:1 |
| `/forgot-password` | `ForgotPasswordPage` | No | None | Asks for an account email and calls `authApi.requestPasswordReset({ email, locale })`; shows the same confirmation whatever the answer. Linked from `LoginForm` ("Forgot password?") |
| `/reset-password` | `ResetPasswordPage` | No | None | Reads the token from the URL fragment `#token=<43 base64url chars>` (`lib/password-reset-token.ts`), then removes the fragment from the address bar (history state kept) so it stays out of history and referrers; the token lives in component state only. A missing or malformed token shows the "link no longer works" stage. Submits `authApi.confirmPasswordReset({ token, password })`. Stages: form, success (button to `/?auth=login`), invalid. `PASSWORD_RESET_TOKEN_INVALID` drops the token and shows the invalid stage; any other error, including 503 `PASSWORD_RESET_UNAVAILABLE` (text in `errors.passwordResetUnavailable`), is shown as an alert and keeps the token and the form |
| `/auth/google/done` | `GoogleAuthDonePage` | No | None | Google sign-in lands here with `#code=<one-time code>` or `#error=access_denied\|invalid_state\|google_failed`. Clears the fragment with `history.replaceState` before anything else, redeems the code once through `POST /auth/google/exchange` and stores the session with the same helpers a login uses (`components/auth/google-session.ts`), then leaves through `navigateOutOfDialogs('/dashboard')`. `GOOGLE_ACCOUNT_EXISTS` shows `GoogleAccountExists`: the login form prefilled with the returned email, and "Forgot password?" only when `emailLive`, otherwise the support address. Spec: `e2e/google-sign-in.spec.mjs` |
| `/unsubscribe` | `UnsubscribePage` | No | None | Target of the trial-reminder email's body link. Reads the token only from the fragment `#t=<token>` (never the query string), posts it in the body to `POST /email/unsubscribe` and shows one neutral answer, the same for a valid or an invalid link. Sends no Referer while mounted (`<meta name="referrer" content="no-referrer">`) and removes the fragment from the address bar. Spec: `e2e/email-unsubscribe.spec.mjs` |
| `/profile` | `ProfilePage` | Yes | Layout | User profile. Editing the email shows a "Current password" field (`emailChangePassword`) that is sent as `currentPassword` and is required only while the email differs from the saved one; Cancel and a successful save clear it. There is no self-service account deletion yet: "Request deletion" opens a `mailto:` to the support address from the privacy policy |
| `/r/:token` | `PublicReceiptPage` | No | None | Public receipt share link; rendered with `<SEO noindex />` (a capability URL, kept out of search results; `public/robots.txt` must not disallow `/r/`, or crawlers never see the noindex) |
| `/tools` | `ToolsHubPage` | No | None | Ukrainian tool directory |
| `/tools/suma-propysom` | `AmountInWordsToolPage` | No | None | Offline UAH conversion |
| `/tools/rakhunok-na-oplatu`, `/tools/akt-vykonanykh-robit` | `InvoiceToolPage`, `ActToolPage` | No | None | Public PDF forms |
| `/tools/vydatkova-nakladna` | `WaybillToolPage` | No | None | Ukrainian primary waybill PDF in UAH |
| `/tools/tovarnyi-chek`, `/tools/komertsiyna-propozytsiya` | `SalesReceiptToolPage`, `QuoteToolPage` | No | None | Non-fiscal receipt and quote PDFs in UAH |
| `/tools/kalkulyator-pdv` | `VatCalculatorToolPage` | No | None | Client-side VAT breakdown and invoice handoff |
| `/tools/invoice-fop` | `InvoiceFopToolPage` | No | None | Ukrainian form for an English USD or EUR invoice for a non-VAT seller |
| `/uk/it-fop` | `ItFopLandingPage` | No | None | Ukrainian-only paid-traffic landing for IT sole proprietors (monthly invoice + act); see "Prerendered pages" |
| `/blog` | `BlogListPage` | No | None | Blog listing; prerendered at build time |
| `/blog/:slug` | `BlogPostPage` | No | None | Blog post (markdown); prerendered at build time |
| `/terms`, `/privacy`, `/refund-policy`, `/cookie-policy` | Legal pages | No | None | Prerender in English and follow the interface language (en/ru/uk; any other language shows English) — see "Legal pages" |
| `*` | `NotFoundPage` | No | Layout when signed in | 404 fallback: `NotFoundRoute` in `App.tsx` renders it inside `Layout` (sidebar kept, button goes to `/dashboard`, `isInLayout`) for a signed-in user and standalone for visitors (`/` link) |

**Protected routes** wrap with `<ProtectedRoute>` component (line 101ff):
- Checks `useAuth().isAuthenticated`
- Shows loading spinner while `isLoading: true`
- Falls back to `<LoginForm>` if not authenticated

**Auth form errors:** `LoginModal`, `RegisterModal` and `LoginForm` validate with `lib/auth-validation.ts` (`validateLogin` / `validateRegister` return a problem per field) and show it under the field via `useFieldErrors` + `components/ui/FieldError` (`role="alert"`, `aria-invalid`, `aria-describedby`); the forms are `noValidate` so the browser's own bubbles do not replace them. Focus goes to the first invalid field, and editing a field clears only its own error. A server `USER_ALREADY_EXISTS` lands on the email field; wrong login credentials stay one form-level alert; anything else is a toast. New problem kinds need a key in `PROBLEM_MESSAGE_KEYS` and in all three locales. `ProductForm` and `RecipientForm` follow the same pattern (`noValidate`, per-field `error`, focus on the first invalid field); a taken product name or recipient email comes back as `PRODUCT_ALREADY_EXISTS` / `RECIPIENT_ALREADY_EXISTS` and is shown on that field. Shared input shapes live in `lib/field-patterns.ts`.

**Select all N (orders):** ticking the page's header checkbox shows a banner offering to select every matching order; `ordersApi.getMatchingIds` (`GET /orders/ids`, same filters as the list, capped at one 500-order batch) fills `allMatching`, and the bulk bar, confirm dialog and `batch-approve`/`batch-delete` then use those ids. The choice dies with its view (any filter, search, sort or page change, or a refetch). Approve is offered for it only under the Drafts filter, because the ids carry no status.

**Order numbers:** orders are quoted as `#<order_number>` (`lib/order-number.ts`, `formatOrderNumber`) in the list (own sortable `No.` column), mobile cards, details header, cancel/delete dialogs, the dashboard and the recipient drawer; the search box also finds an order by its number.

**Orders deep links:** `/orders?status=<draft|confirmed|cancelled>` and `/orders?search=<text>` open the list already filtered; `search` seeds `useServerPagination({ initialSearch })` and is removed from the URL straight away (the recipient drawer's "View all orders" uses it with the recipient's name, since the orders API searches by recipient name). **Confirmations** use `ConfirmModal`, never `window.confirm` (preset delete, replace/discard in `CustomizeDocumentModal`). Icon-only controls take their `aria-label`/`title` from `common.*` keys. `OnboardingModal`'s Skip/Back/Next footer is sticky inside the scrolling dialog, so it stays reachable in a short window; icon-only buttons (row actions, logout, sidebar close, the `Modal` Close button) grow to 44px under `pointer-coarse:` (touch screens) while staying compact for a mouse; order cancel/delete dialogs name the order (number · recipient · total; `handleCancel` takes the whole `Order`, from the menu and from `OrderDetails`, and the order stays in `confirmAction` while the dialog closes so `returnFocus` can find its "More actions" button); `ConfirmModal` and `DeleteConfirmation` run their confirm action once per attempt (`hooks/useConfirmOnce.ts`: a synchronous lock released when `isLoading` goes back to false, the dialog closes, or after 500 ms for callers without `isLoading`), so a double click sends one request; the logo picker rejects non-image types and files over 5 MiB itself, because `accept=` only filters the file dialog.

**Layout component** wraps authenticated pages:
- Sidebar (desktop) + mobile drawer
- Header with user email + logout
- Receipt progress panel for real-time updates (WebSocket); while it shows cards, the generic "Generating document…" toast (`lib/generating-toast.ts`, one toast id) is dismissed and not shown, so on a phone it never covers the card's Download button
- "Skip to content" link (`common.skipToContent`, visible on focus) moves focus to `<main id="main-content">` (made `tabindex="-1"` only while it is focused, so a click on page text never focuses `<main>` and a dialog opened by that click still returns focus to its control); after a route change focus moves to `<main>` too, unless a dialog (or a field the page focused itself) already holds it. The first page load keeps the browser's focus
- Both skip-link activation and route navigation use the same temporary-tabindex focus helper with `preventScroll`; `uiq-shell` covers Enter activation without browser errors, Orders → Products keyboard navigation, tabindex removal on blur, and preservation of existing field/dialog focus
- Tailwind `lg:` breakpoints for responsive design
- `OfflineBanner` (`layout/OfflineBanner.tsx`, `hooks/useOnlineStatus.ts`): a sticky `role="status"` notice (`common.offlineNotice`) below the mobile header while `navigator.onLine` is false; loaded data stays readable, changes cannot be saved. The live region stays mounted
- Collapsed desktop sidebar keeps the theme and language switchers as icon buttons (`layout/SidebarCompactControls.tsx`; labelled, with a tooltip; the language button cycles en, ru, uk)
- Authenticated routes use `AuthenticatedPage` in `App.tsx` (`ProtectedRoute` + `Layout` + its own `Suspense`), so a lazy page chunk shows `ContentSpinner` inside the shell. `PageSpinner`/`ContentSpinner` paint after 200 ms and are `role="status"` with sr-only text

### Prerendered pages (blog)

The landing pages, the `/uk/it-fop` landing, four legal pages, tool directory, eight tools, blog list and every article are written out as static HTML at build time, so crawlers
and link previews that run no JavaScript get the article text and the page's own `<title>`, meta,
canonical and hreflang tags. `yarn build` is `vite build && node prerender.mjs`; plain `vite dev`
and a bare `vite build` produce no prerendered pages and behave as before.

| File | Role |
|---|---|
| `src/prerender/routes.tsx` | The prerendered routes: path constants, `prerenderedRouteElements` (the `<Route>`s that both `App.tsx` and the build mount, so they cannot drift), `findPrerenderedRoute` |
| `src/lib/preloadable-page.tsx` | `preloadablePage`: a lazy page whose chunk can be loaded before rendering (`React.lazy` always suspends on its first render) |
| `src/prerender/render.tsx` | Build-time entry: `prerenderTargets` (the URLs and their language) and `renderToDocument(template, target)` |
| `src/prerender/document.ts` | Pure string functions that know the document shape: `splitRenderedDocument`, `findRenderProblems`, `composePage` |
| `prerender.mjs` | Bundles `render.tsx` for Node, renders each target, writes `dist/landing.html` for `/`, `dist/<path>/index.html` for other targets and `dist/sitemap.xml` |
| `src/prerender/takeover.ts`, `PrerenderedRoutePage.tsx`, `head.ts` | The browser side: handing the static page over to the live app |

- **Which URLs:** The nine Ukrainian tool URLs, three landing URLs, `/uk/it-fop` (Ukrainian), four English legal pages, `/blog` in English, plus one page per post in `content/blog` in the post's
  language (`BlogPost.lang`, `en` or `uk`). Its registration link uses the language of the article.
- **Blog indexing** defaults to including new posts in the language lists and sitemap with their publication date.
  In `content/blog/index.ts`, `isIndexablePost` strips the optional `-uk` suffix and checks `EXCLUDED_BASE_SLUGS`.
  Both versions of each excluded post stay available at their original URLs (HTTP 200) but disappear from the sitemap
  and English and Ukrainian lists, including the English fallback for Russian readers.
- **IT-FOP landing (`/uk/it-fop`):** `pages/ItFopLandingPage.tsx` with its copy in `pages/landing-it-fop/` (written directly in Ukrainian, no locale keys; claims limited to features the app has, per advertising law art. 6 and 10). `IT_FOP_PATH` lives in `prerender/routes.tsx`; `render.tsx` targets it with `lang: "uk"`, and `sitemap.ts` lists it. `SEO` gets no `alternates`, so it is self-canonical with no hreflang. Its title and h1 ("Інвойс і акт щомісяця для IT-ФОП") differ from `/uk` and `/tools/invoice-fop`. With billing on it shows the 14-day Start trial with its conditions (`TrialOffer.tsx`) and links to `?auth=register&plan=start`; with billing off it shows plain `?auth=register` and no trial copy. It reuses the `public-tool` styles from `tools.css`. Being a prerendered route, Block 0 attribution and the beacon cover it with no extra code (`lib/analytics.ts` `isPublicPath`). It links to `/tools/invoice-fop`, and `ToolLayout` links back from that tool only. Internal links carry no UTM. The inline script in `index.html` sets `lang="uk"` for it before first paint, as for `/tools`.
- **Free tools (`/tools`):** `src/lib/tools/tool-registry.ts` supplies canonical paths, metadata, sitemap dates, related articles, download prefixes and registration labels. `ToolCta` (below the form and after a PDF download in `PdfResultPanel`): with billing on, every tool shows "Збережіть реквізити — 14 днів Start безкоштовно" linking to `?auth=register&plan=start`; with billing off it shows the tool's own label with plain `?auth=register`. Each tool uses its visible Ukrainian FAQ from `pages/tools/content` for structured data. Keep tool styles in `components/tools/tools.css`, imported by `main.tsx` so they reach prerendered pages.
- **Calculators:** `e2e/tools.spec.mjs` checks the import-free `lib/amount-in-words.ts` and `lib/vat.ts` ports against the backend. The VAT calculator extracts or adds 20%, 14% or 7%. Only a positive 20% gross total within `MAX_CENTS` links to the invoice with `?amount=<gross cents>&vat=1`. Only `rakhunok-na-oplatu` reads these parameters after mount. The amount-in-words tool passes only the amount.
- **PDF forms:** `lib/tools/tool-form-profiles.ts` holds plain data for the six forms and their shared request builder. Only the act collects signatory details. The API can still print an optional signatory supplied for a primary waybill, receipt, quote or foreign invoice. The receipt starts with an editable retail buyer. Quotes accept a validity date from issue through day 365 and two optional terms of up to 300 characters each. The foreign invoice requires both addresses, a UA IBAN, bank name and Ukrainian SWIFT/BIC (uppercased before submission). It omits buyer tax ID and VAT ID, forces `vatPayer: false` and displays English words in USD or EUR.
- **Primary waybill tool** (`vydatkova-nakladna`). The supplier and buyer form sends only base fields, with no bank details, foreign currency or invoice, act or quote fields. The tool slug selects the primary layout. Units are fixed to «шт.». The download prefix is `nakladna` and the CTA opens registration in both billing modes. The related article is `how-to-fill-in-a-waybill-uk`.
- **Submission:** Form state stays in memory. A separate anonymous client posts to `POST /api/v1/public/tools/documents`, downloads the returned PDF and displays field errors or a manual retry message. `e2e/tools.spec.mjs` and `e2e/tools-wave2.spec.mjs` exercise these flows with mocked responses.
- **Rendering:** `prerender.mjs` builds `render.tsx` with Vite's SSR build into
  `node_modules/.prerender` (as `.mjs`, with `react-helmet-async` bundled in, so loading it does
  not depend on Node guessing the module type; removed afterwards). `renderToDocument` renders
  the same route elements with `renderToString` inside a signed-out, light-theme provider stub.
  It renders a whole document so React collects the head tags that `<Helmet>` emits (plain
  elements on React 19) apart from the markup; JSON-LD scripts stay in the body. Anything a
  prerendered page imports must load without `window`/`document` (`lib/i18n.ts` guards its
  `document` access for this).
- **Output:** `composePage` builds each file from `dist/index.html`: `<html lang>` set, the
  block between the `seo:default:start`/`end` comments in `index.html` replaced by the page's
  tags (each marked `data-prerendered`), and the markup put into `#root`. The build fails when a
  page lacks a unique title or `<h1>` or has an unsafe path. Indexable pages require a canonical link and must omit
  `noindex`. Excluded posts require exactly one `noindex, follow` robots tag, no canonical or alternate links and an
  `<h1>` inside `<article>`. Missing posts use `noindex, nofollow` and fail either validation mode. nginx serves the
  files at the URLs without a trailing slash (see "Production image and proxy configuration").
- **In the browser** the app does not hydrate; it replaces the markup on its first commit.
  `main.tsx` first awaits `preloadPrerenderedPage`, which loads the page chunk when `#root`
  already has content, so that first commit is the live page and no spinner or layout shift
  appears in between. Until then the static page's buttons do nothing. `PrerenderedRoutePage`
  (the element of every prerendered route) then calls `resetPrerenderedHead`: React adds a
  page's head tags next to the prerendered ones rather than reusing them, so the marked copies
  are removed, except the `<title>`, which is reset to the default and kept as the fallback for
  pages that set none. `ScrollToTop` scrolls only on navigation, not on first load (on any
  route), so a reader who scrolled the static page is not thrown back up.
- What the visitor sees can differ from the prerender until the swap: the static page is
  signed-out, light-theme chrome in the content's language, and `/blog` is the English list
  (a Ukrainian interface gets the Ukrainian list once the app mounts). Post dates are formatted
  in UTC (`components/blog/format-post-date.ts`) so they read the same in the build and in
  every visitor's time zone.
- **Tests:** `e2e/site-prerender.spec.mjs` renders all targets and checks both billing modes, localized metadata, FAQ, registration links and the sitemap. `e2e/blog-prerender.spec.mjs` covers the document functions and the handover (on
  a page composed with `composePage` from the dev index.html, since the dev server prerenders
  nothing); `infra-audit` checks that the build script, the Dockerfile and nginx agree.
- **Fonts:** self-hosted, no Google Fonts. Manrope and Inter (variable) and DM Mono 400/500 woff2 files (latin and cyrillic subsets; DM Mono has latin only) with the OFL text live in `src/assets/fonts/`, which `SOURCE.md` ties to exact fontsource package versions and integrity hashes. `src/styles/fonts.css` (imported first in `main.tsx`) declares them under the family names `index.css` uses, with `font-display: swap` and fontsource unicode ranges. `index.html` preloads `/src/assets/fonts/manrope-cyrillic-wght-normal.woff2`; Vite rewrites it to the same hashed file the CSS references, and `composePage` keeps it on prerendered pages. nginx caches `woff2` with the other static assets for a year. `e2e/infra-audit.spec.mjs` builds into a temp directory and checks the output.
- To prerender another public page: add it to the routes in `routes.tsx`, list its URL(s) in
  `prerenderTargets`, and make sure it renders an `<SEO>` and an `<h1>`.

## Data Layer

### API Client: `lib/api.ts`

**Axios instance** (lines 52–59):
- Base URL: `VITE_API_URL` env var (defaults to `http://localhost:3000/api/v1`)
- 30-second timeout
- Default headers: `Content-Type: application/json`, `X-API-Key`

**Request interceptor** (lines 62–73):
- Adds `Authorization: Bearer {auth_token}` from `localStorage.getItem('auth_token')`

**Response interceptor** (`api.ts` + `lib/auth-session.ts`):
- Handles 401 (Unauthorized) on non-auth endpoints. Tokens live in `localStorage`, shared by all
  tabs; there is no cross-tab lock (no Web Locks), so tabs coordinate only through storage. The
  server redeems a refresh token once, so of two tabs refreshing with the same token one loses.
  - **Pre-check:** if storage already holds a different access token than the request carried
    (another tab or an earlier refresh rotated it), retry once with the stored token — no refresh
  - Otherwise send the stored `refresh_token` once per tab (requests arriving meanwhile are
    queued), store the new pair, retry the original request and release the queue
  - **Refresh failed:** `resolveRefreshFailure` decides from storage alone, comparing it with the
    session this tab sent. Storage holds a new pair → another tab won: adopt it and retry (the
    queue too). A 401/403 with storage unchanged may be an early loser whose winner has not answered
    yet: it waits for a `storage` event on `refresh_token` (written after the access token) for at
    most 3 s, then re-reads. A half-changed read (the two `setItem` calls are separate) or an emptied
    storage is re-read once after 300 ms. Still unchanged (or emptied by a logout) and 401/403 →
    genuine rejection: `clearAuthAndRedirect` clears storage and goes to `/`. Network/5xx → reject,
    keep storage. A rotation that keeps the access token and only changes the refresh token is
    adopted too
  - `clearAuthAndRedirect` is the only client code that ends a session on an API failure
  - On refresh failure clears auth and flags the session as expired (`lib/session-expiry.ts`). On a private page (`/dashboard`, `/orders`, `/documents`, ...; `PROTECTED_PATH_PREFIXES`) it reloads in place, so the inline login screen shows "Your session expired" on the same URL and `AuthContext.login` returns there via `postLoginPath`; elsewhere it goes to `/`
  - The 401 refresh handling is skipped for `/auth/login`, `/auth/register`, `/auth/password-reset/*` and `/auth/refresh` (`isAuthEndpoint` in `api.ts`): a bad or expired reset link (400) must not start a refresh
  - Deep link `/?auth=register` or `/?auth=login` makes `LandingShell` open that modal (used by the login screen's "Sign up here")
  - `?create=1` on `/products`, `/recipients` and `/orders` opens that page's create form (`hooks/useCreateIntent.ts`), then strips the parameter. `/orders?create=1&recipientId=<uuid>` preselects the recipient. Products and orders wait for the subscription status first so the plan limits still apply. The dashboard quick actions and the recipient drawer's "Create order" use it

**API method groups** (lines 159–497):
- `authApi.login()`, `register()`, `requestPasswordReset()`, `confirmPasswordReset()`, `refresh()`, `logout()`, `getProfile()`, `updateProfile()`, `changePassword()` (registration and the profile form require at least `MIN_PASSWORD_LENGTH` = 8 characters and at most `MAX_PASSWORD_BYTES` = 72 **UTF-8 bytes** (`lib/password-policy.ts`: `passwordByteLength` uses `TextEncoder`), mirroring the backend's `MAX_PASSWORD_BYTES` on register and change-password: bcrypt reads only 72 bytes, a Cyrillic letter is 2. There is no `maxLength` on the inputs, so nothing is cut silently; `components/auth/PasswordBytesHint.tsx` shows the rule and a live `used/72 bytes` count, and an oversized password is refused with `errors.passwordTooLong` (inline `passwordTooLong` problem in `lib/auth-validation.ts` on register, a toast on the profile). Spec: `e2e/auth-inline-errors.spec.mjs`)
- `productsApi.getAll()`, `getById()`, `create()`, `update()`, `delete()`, `bulkDelete()`, `getLowStock()`
- `recipientsApi.*` — same CRUD pattern; `recipientsApi.update` takes `UpdateRecipientRequest` (changed
  fields only, `null` clears an optional field)
- `productsApi.create(data, { idempotencyKey })` / `recipientsApi.create(data, { idempotencyKey })` / `suppliersApi.create(data, { idempotencyKey })` send
  the optional `Idempotency-Key` header (see *Onboarding wizard*)
- `suppliersApi.*` — same CRUD pattern
- `ordersApi.getAll()`, `getById()`, `create()`, `update()`, `confirm()`, `cancel()`, `delete()`, `batchApprove()`, `batchDelete()`
- `dashboardApi.*` — revenue & turnover analytics
- `receiptsApi.getAll(params: DocumentListParams)` (documents list: `type`, `status`, `startDate`/`endDate`, `search`, `sortBy`, `sortOrder`, paging; rows are `DocumentListItem`), `create()`, `getById()`, `getPdf()`, `regenerate()`, `void()`, `testPreview()`, `share()`, `revokeShare()`, `getTemplatePreviewHtml()`
- `settingsApi.*` — logo upload, receipt design, templates, company info, payment/delivery terms, auto-receipt flag (`getAutoReceipt` / `updateAutoReceipt`), document numbering (`getNumbering` / `updateNumbering`) and signature/stamp images (`getSignoff`, `getSignoffImage` as a blob, `uploadSignoff` multipart field `file`, `deleteSignoff`)

**Type exports**: All `api-types.ts` types (Product, Recipient, Order, Receipt, etc.) re-exported from `api.ts` for convenience. Wire types are derived from `api-types.generated.ts` (gitignored; `yarn openapi:generate` from `backend/openapi.json`) rather than hand-written: besides the entity types, `Receipt` (the `ReceiptProjection` the receipt routes return; `Order.receipts` reuses it), `InventoryValue` and the document types in `lib/document-config.ts` (`DocumentConfig`, `ConfigVersion`, `DocumentDraft`, `PresetSummary`, `Preset`) are aliases of `components["schemas"]`. `TemplateCapabilities`/`DocumentTemplate` stay hand-written (`TemplateCapabilities.signoff` says whether a style prints the signature and stamp). The documents-list, numbering and signoff wire types (`DocumentListItem`, `NumberingSetting`, `NumberingUpdate`, `SignoffImage`, `SignoffState`) are aliases of `components["schemas"]` re-exported from `lib/documents-api-types.ts`; only `DocumentListParams` (the list query) is hand-written. `templateId` is therefore the backend's template-ID union; values read from the templates list are narrowed at the call site.

**Utilities** (lines 500–528):
- `formatCurrency(cents, currency)` — e.g., `100` cents → "1.00 UAH"
- `formatDate(dateString)` → localized "uk-RU" format
- `formatDate(iso)` / `formatDateOnly(iso)` format in the viewer's time zone and the interface language (`ru` -> ru-RU, `uk` -> uk-UA, `en` -> en-GB); do not call `toLocaleDateString()` without a locale
- `amountToCents(amount: string | number)` → robust parsing (handles commas, spaces, NaN)

### Error Handling: `lib/api-errors.ts`

**parseApiError(error)**:
- Takes any error, returns `{ message: string; code: string }`
- Checks Axios error response format: `{ error: string; errorCode: string }`
- For generic codes (`VALIDATION_ERROR`, `BAD_REQUEST`, `HTTP_EXCEPTION`) the server's own detail (string or class-validator array, joined with `; `) wins over the generic translation
- Falls back to legacy `{ message: string }`
- Network errors → "Ошибка сети. Проверьте подключение..."
- **i18n-aware**: translates error codes via the camelCase locale key —
  `PRODUCT_ALREADY_EXISTS` → `i18n.t('errors.productAlreadyExists')` (until 2026-10-30 it looked up
  a lower snake_case key that no locale has, so ru/uk always showed English). A code without a
  locale entry falls back to `ERROR_MESSAGES` (English), then to the backend's `error` text.
  Guarded by `frontend/e2e/api-errors.spec.mjs` Forms show `parseApiError(error).message`, not a blanket "Bad request" or a hand-rolled `data.message` lookup: the API puts the text in `data.error`.
- Fallback to `ERROR_MESSAGES` constant if i18n not ready

**ErrorCode enum**:
- User: `USER_ALREADY_EXISTS`, `USER_NOT_FOUND`, `INVALID_CREDENTIALS`
- Order: `ORDER_NOT_FOUND`, `ORDER_ALREADY_CONFIRMED`, `ORDER_ALREADY_CANCELLED`, `ORDER_CANNOT_BE_MODIFIED`
- Receipt: `RECEIPT_NOT_FOUND`, `RECEIPT_ALREADY_EXISTS`, `RECEIPT_GENERATION_FAILED`
- Product/Recipient: `*_NOT_FOUND`, `*_ALREADY_EXISTS`
- Settings: `SETTINGS_NOT_FOUND`, `INVALID_SETTINGS`
- File: `FILE_NOT_FOUND`, `FILE_UPLOAD_FAILED`, `FILE_DELETE_FAILED`
- Generic: `INTERNAL_SERVER_ERROR`, `UNAUTHORIZED`, `FORBIDDEN`, `NOT_FOUND`, `BAD_REQUEST`, `UNKNOWN_ERROR`

**Helper functions:**
- `getErrorMessage(code, fallback?)` — look up user-friendly message by code
- `isErrorCode(error, code)` — check if error matches a code

### Service Layer: `services/`

**Service pattern**: Encapsulate business logic, handle errors + notifications, throw on failure.

**OrderService** (`services/OrderService.ts`):
```typescript
export class OrderService {
  async getAllOrders(limit = 50): Promise<Order[]>
  async confirmOrder(id: string): Promise<void>
  async cancelOrder(id: string): Promise<void>
  async deleteOrder(id: string): Promise<void>
  async batchApproveOrders(orderIds: string[]): Promise<{ approved: number }>
  async batchDeleteOrders(orderIds: string[]): Promise<{ deleted: number }>
}
export const orderService = new OrderService() // singleton
```
- Calls `ordersApi.*` from `lib/api.ts`
- Parses errors with `parseApiError()`
- Thin API wrapper: it neither logs nor notifies, it rethrows so the caller (the mutations in `useOrders`) shows exactly one toast per failure (`parseApiError(error).message`) and the matching success toast

**ReceiptService** (similar pattern):
```typescript
async generateReceipt(orderId: string): Promise<Receipt>
openReceiptForPrinting(receiptId: string): Promise<void>
async downloadReceipt(receiptId: string): Promise<void>
// ... more methods
```

**Printing happens in the browser.** There is no print endpoint (the backend's `lp`/`lpr` route was
removed: production runs in Docker with no printers). Every Print button (`DocumentCard`, the
Print item of `OrderActionsMenu`, both reaching `useOrders.handlePrintReceipt`) calls
`receiptService.openReceiptForPrinting(id)`, which opens an empty tab **synchronously, before the
first `await`** (`lib/pdf-utils.ts::openPendingPdfTab`; browsers allow `window.open` only while the
click is handled), then fetches `receiptsApi.getPdf(id)` and points the tab at a blob URL of the
PDF; the user prints from the browser's PDF viewer. If the tab is blocked (`window.open` returns
null) the PDF is downloaded instead (`downloadReceipt`); if the fetch fails, the tab is closed and
the error is a toast. Keep the whole chain from `onClick` to `openPendingPdfTab` free of `await`.
Spec: `e2e/documents-orders.spec.mjs` (`checkWaybillButtons`).

`ReceiptService` reports through react-hot-toast with translated messages. `generateReceipt` rethrows a failed POST and resolves on 202 (the PDF renders in the background; progress comes from `ReceiptProgressPanel`), so callers own the error toast. `PublicReceiptPage` treats only HTTP 404/410 as "not found"; other failures show a retry state.

**Singleton pattern**: All services export a singleton instance (e.g., `export const orderService = new OrderService()`). Always use the singleton, never instantiate directly.

### React Query + Custom Hooks

**Standard pattern** (from `hooks/useOrders.ts`):
```typescript
export const useOrders = () => {
  const queryClient = useQueryClient()
  
  // Mutations for state changes
  const confirmMutation = useMutation({
    mutationFn: (id: string) => orderService.confirmOrder(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['orders'] })
      // or update cache directly: queryClient.setQueryData(['orders', id], newData)
    }
  })
  
  // UI state (not cached)
  const [showForm, setShowForm] = useState(false)
  
  return { /* everything the component needs */ }
}
```

**Query keys** (cache invalidation):
- `['orders']` — list of orders
- `['receipts']` — list of receipts
- `['subscription', 'status']` — subscription plan
- `['products']`, `['recipients']`, `['suppliers']` — entity lists
- `['settings', 'document-numbering']`, `['settings', 'signoff']` — the Documents settings tab (set from each save's response, no refetch)

Always invalidate after mutations (`onSuccess` callback) so UI refetches fresh data.
Every order write (create in `OrderForm` / `CreateOrderModal`, edit in `EditOrderForm`, and
confirm, cancel, delete, bulk approve and bulk delete in `useOrders`) calls
`invalidateOrderDependentQueries` (`lib/order-queries.ts`), which invalidates `['orders']`, every
dashboard key — `['dashboard']`, `['totalRevenue']`, `['totalTurnover']`, `['dailyRevenue']`,
`['orderStatusSummary']` — and `['lowStockProducts']` (orders reserve stock). The default
`staleTime` is 5 minutes, so without this the dashboards would keep the figures from before the
write even though the API drops its own dashboard cache. Cancel also invalidates `['receipts']`
(a confirmed order's document is voided); confirm and bulk approve do too (auto-receipts).
Orders created by the Telegram bot do not reach the client cache: the dashboards show them once
their queries go stale. Spec: `e2e/profit-lifecycle.spec.mjs` (cancel and confirm refetch).

### Documents on an order (waybill, quote, invoice, act, sales receipt, packing list, return note)

An order carries several documents; `lib/document-types.ts` holds the per-type meta (mirror of the backend specs, kept in sync by `e2e/document-types-parity.spec.mjs`), `documentsOf/documentOf/voidedDocumentsOf/currentDocumentsOf/waybillOf/canCreate`. `documentOf(order, type)` is the newest non-void row of the type (by `created_at`; `order.receipts` is unordered), falling back to the newest void row, so a voided waybill stays "the waybill". `voidedDocumentsOf` is every other void row of the type, newest first (the history). `canCreate` is true when the order status allows it and the type has no document, the current one `failed`, or it is `void` **and the type is reissuable** (`REISSUABLE_DOCUMENT_TYPES` = invoice, act, quote, mirrored from the backend and covered by the parity spec). Waybill, sales receipt and packing list stay closed after a void (`DOCUMENT_ALREADY_EXISTS`). **Return note** (`return_note`, «Накладна на повернення товару», icon `Undo2`) is the exception, flagged `multiplePerOrder: true` in the meta (mirrored from the backend spec and covered by the parity spec): existing notes never block a new one, so `canCreate` is true for a CONFIRMED order while at least one `order.items` line has `remainingReturnQty(item) = qty - returned_qty > 0` (`OrderItem.returned_qty` is the backend ledger), `isMultiplePerOrder(type)` tells the repeatable type, `voidedDocumentsOf` returns `[]` for it and `currentDocumentsOf` therefore lists **every** note (void ones too, as their own cards with the Voided badge, no history footer). The card of a failed note shows the hint `documents.createAgain` instead of a Retry button (`retryBody` answers null, `retryDocument` does nothing), because an empty retry would not say which lines come back (the backend also answers 409 to a regenerate of a failed return note, and a failed note no longer holds its units, so they are returnable again). `VoidDocumentModal` uses `documents.voidMessageRepeatable` (quantities become available again), `CreateDocumentModal` never shows the reissue note for it. `OrderDocuments` renders one `DocumentCard` per current document (`currentDocumentsOf`) with a collapsible `VoidedDocumentHistory` ("Voided (n)": number, `voided_at`, reason, download only) as its footer; `OrderStatusBadge` shows chips for current documents only. `CreateDocumentModal` shows `documents.reissueNote` when it reissues over a void row, and `VoidDocumentModal` uses `documents.voidMessageReissuable` for the reissuable types.

- **Primary waybill**. Both `OrderActionsMenu` and `OrderDocuments` use `createTargets(order)`. They offer `documentTypes.waybill_primary` for a confirmed order only while there is no waybill row, using the waybill plan gate. Even a failed attempt fixes the form. Retry and replacement preserve it. One-click and automatic creation start with the standard form.
- **Primary creation dialog**. `metaFor("waybill")` selects `PRIMARY_WAYBILL_META` and the `sales_receipt` design filter (standard, classic, minimal, corporate). The forecast requires the seller name and tax ID plus a VAT ID for a payer. Missing seller VAT status and buyer tax ID are warnings. `buildDocumentRequest` sends `{ type: "waybill", details: { form: "primary" }, overrides: { templateId } }`. Both forms share numbering and the `waybill` retention lookup. When a primary waybill reaches the cap, its PDF and public link go while the record and number stay. Customize has no form detection and shows the existing error toast if the server refuses an unsupported design.
- **Menu** (`OrderActionsMenu`): "Generate waybill" stays one click. A flat group "Create document" (`role="group"`, heading `documents.createGroup`) lists the primary waybill when available, then "Quote…" / "Invoice…" / "Act…" / "Sales receipt…" / "Packing list…" / "Return note…" (`CREATABLE_TYPES` = `GENERATABLE_TYPES` minus the waybill, in `DOCUMENT_TYPE_META` key order; `OrderActionsMenu` and `OrderDocuments` both derive from it) for every type `canCreate` allows: a CONFIRMED order gets the group before Cancel, a DRAFT order gets it after Edit/Confirm/Cancel (only the quote, whose `allowedOrderStatuses` include `draft`); the one-click waybill is confirmed-only. Opening focuses the first item; Arrow Up/Down (wrapping), Home and End move real focus (items are `tabIndex=-1`, like `PortalDropdown`), and Escape or Tab close it with focus back on the trigger (`aria-haspopup`, `aria-expanded`, `aria-controls`). Its position comes from the rendered size (`hooks/useMenuPosition.ts` + `lib/menu-position.ts`, shared with `PortalDropdown`): below the trigger, above it when only that side has room, otherwise clamped into the viewport, and capped with `overflow-y: auto` when it is taller than the viewport. It is 192px wide and grows up to 20rem for long ru/uk labels, which then wrap. An item focuses the trigger before it acts, so the Cancel/Delete confirmation it opens hands focus back to that button. Items open `CreateDocumentModal`.
- **Return note dialog** (`details: "return_note"`, `ReturnNoteFields`, `lib/document-details.ts::ReturnNoteForm / buildReturnNoteDetails`): a list of **cards**, one per order line (checkbox + product, "Ordered" / "Already returned" (`returned_qty`), then a full-width quantity input: default what is left, enabled once ticked; a fully returned line is disabled; cards instead of a table so nothing scrolls sideways at 375px/640px), and an optional reason textarea (`maxLength` 300); "no refund, no stock change" is said once, by the dialog note `documents.notes.return_note`. Nothing is ticked at first. The form stores only the ticked ids and the typed quantities, and the remaining units are read from the current `order.items` at validation time, so a refetched order never leaves a stale limit; a ticked line whose remaining quantity has dropped to 0 (its checkbox is disabled, e.g. after `RETURN_QUANTITY_EXCEEDED` and the refetch) is shown unticked and ignored by `buildReturnNoteDetails`, so it cannot keep Create stuck. Client checks: at least one ticked line (`documents.errors.returnLinesEmpty`), each quantity a whole number `1..remaining` (`returnQtyInvalid` "Enter a whole number from 1 to {{max}}", `returnQtyExceeded` "You can return no more than {{max}} pcs.", both naming the remaining maximum in en/ru/uk), reason trimmed and ≤300 (`reasonTooLong`); the request is `{ type: "return_note", details: { lines: [{ orderItemId, qty }], reason? }, overrides }` (only ticked lines, a blank reason left out). A server `422 RETURN_QUANTITY_EXCEEDED` (`ErrorCode.RETURN_QUANTITY_EXCEEDED`, `errors.returnQuantityExceeded`) is shown in the dialog and refetches `['orders']` so the table shows the current ledger. Because several notes are legitimate, `CreateDocumentModal.submit` guards the whole submit with `isSubmittingRef` (a double click issues one note); the unique-row 409 that protects the other types does not exist here. `documents.notes.return_note` says the note is informational, does not change stock, is not fiscal and not a «розрахунок коригування». Spec: `e2e/documents-orders.spec.mjs` (`checkReturnNote*`), with the ledger simulated in `support/document-mocks.mjs`.
- **Stale quote warning** (`EditOrderForm`): a quote is a frozen copy, so editing the order (recipient, items, prices; only DRAFT, unlocked orders are editable) never changes an issued quote. When `issuedQuoteOf(order)` (`lib/document-types.ts`: `documentOf(order, "quote")` that is `generated` or `processing`, i.e. not `void` or `failed`) exists, the form shows a warning block (`data-testid="stale-quote-warning"`, `role="alert"` so it is announced when the form opens, `orders.staleQuoteWarning`: void it and create a new one) before saving, and a toast (`orders.staleQuoteSaved`, 8 s) after a successful save. Nothing is voided automatically. Spec: `e2e/documents-orders.spec.mjs` (`checkStaleQuoteWarning`, `checkQuoteClock`).
- **`CreateDocumentModal`** (`components/orders/`): invoice sends exactly one of `details.dueDate` / `details.paymentTermDays` (a due date before today in the document time zone is refused on the client with `documents.errors.dueDateBeforeToday`, and the picker's `min` is that day; a server refusal of the due date (400 `INVOICE_DUE_DATE_BEFORE_ISSUE_DATE`, body `{ error, errorCode, field: "details.dueDate", dueDate, issueDate }`; `validationField` reads the body's `field`) is shown under the date as `documents.errors.dueDateServer`, never as the server's English sentence) (default `defaultPaymentTermDays ?? 5` from the `['companyInfo']` cache, `hooks/useCompanyInfo.ts`); act sends `contractRef` (≤200) and an optional `period` (both dates, from ≤ to); the quote (`details: "quote"`, `QuoteDetailsFields`) has `validUntil` (date input, min today, max today+365, prefilled with today+14 computed once per dialog via `quoteDefaults(timeZone, now)`; "today" is the calendar day in the account's document time zone, `documentConfigQuery` → `config.formatting.timeZone` (`lib/document-clock.ts::documentToday`, the same day the server takes as the issue date, so it does not drift from the browser's day near midnight; fallback `Europe/Kyiv` while the settings load or when the zone is unusable). The clock is read once when the dialog opens and only the fields the user touched are stored, so an untouched date follows the zone once the settings arrive), `paymentTerms` and `deliveryTerms` (≤300, trimmed, blank ones omitted; the UI says «Умови поставки» / «Условия поставки» / "Delivery terms", the same words as the PDF, not «доставки»). `validUntil` is sent **only if the user changed it** from the suggested value, otherwise the server computes issueDate+14 in the account time zone; a date before today or beyond 365 days is refused on the client (`documents.errors.validUntil*`), a server 400 on `details.validUntil|paymentTerms|deliveryTerms` is shown under that field. A quote is allowed on drafts and does not lock the order; the note `documents.notes.quote` says to void and re-create to send an updated one. Details are built and validated in `lib/document-details.ts`. The detail fields follow `metaFor(type).details` (`"waybill"` / `"invoice"` / `"act"` / `"quote"` / `"return_note"` / `null`; `buildDocumentRequest` is an exhaustive switch on it): `sales_receipt` and `packing_list` have `details: null`, so the dialog shows only the design picker, the requisites notice and a short note (`meta.createNoteKey`: the receipt is not a fiscal document and does not replace a РРО/ПРРО receipt; the packing list shows no prices and locks the order), and `buildDocumentRequest` sends `{ type, overrides }` with no `details`. The sales receipt warns on `seller.taxId` / `seller.vatPayer` (soft, listed by `RequisitesNotice`); the packing list has no requisite warnings. Neither accepts the thermal or delivery styles (the design list is already filtered by `capabilities.documentTypes`). The design list comes from `['document-templates']` (`useDocumentTemplates`), filtered by `capabilities.documentTypes` (the backend reports it per style) and `!locked`; the account's design is preselected when it fits (`useTemplateChoice`). The request carries `overrides.templateId`.
- **Requisites**: before sending, `lib/document-requisites.ts#forecastRequisites` mirrors `DOCUMENT_TYPE_META.requiredSeller/warnings` against company info and the order's recipient (the server only reports soft `warnings` inside the 422, never on success). A 422 `DOCUMENT_REQUISITES_MISSING` (`fields`/`warnings` at the body root, `parseRequisitesError`) is shown by `RequisitesNotice` as a banner, not a toast. A VAT-paying seller must also give `seller.vatId` for every type with `requiresVatIdForPayer` (quote, invoice and, since the backend change, act); the forecast adds it as a required field for those. `seller.*` links to `/settings?tab=company&highlight=seller.iban,…`; `buyer.*` to `/recipients?edit=<id>&highlight=buyer.taxId,…`. `useHighlightedFields` marks and focuses the named inputs (`id="requisite-<key>"`); `RecipientsPage` opens the edit form from `?edit=`.
- **Retention**: `GET /receipts/retention?type=` runs first (`lib/document-retention.ts::retentionFindingFor`); if a document would be evicted `components/documents/RetentionConfirmModal.tsx` names its number ("`{{limit}}` most recent kept"). If the lookup fails, the same dialog asks in general terms under a hedged title (`documents.replaceOldestUnknownTitle` "The oldest document may be replaced", `documents.replaceOldestUnknownMessage`: this may delete the oldest document of the type) instead of creating silently, except for `RETENTION_EXEMPT_DOCUMENT_TYPES` (invoice, act, return note; `lib/document-types.ts`, mirror of the backend's `document-retention.ts`, guarded by `e2e/document-types-parity.spec.mjs`), which are created straight away.
- **Server refusals in the create dialog** never show the server's English text: a refusal naming a `details.*` field marks that field (`dueDate` has its own text; any other field gets `documents.errors.invalidField` plus the banner `documents.errors.checkFields`); otherwise the banner is `translatedApiError(error)` (`lib/api-errors.ts`: the translated text of a known code, the network / rate-limit text, or null for a generic or unknown code) or, for null, `documents.errors.requestRejected` (400/415/422) / `documents.errors.createFailed` (anything else).
- **Details section** (`OrderDocuments` + `DocumentCard`): one card per document with status (`DocumentStatusBadge`, the same badge as the documents page, so "Replacing" / "Replacement failed" show on the order card too; while replacing, the Replace button keeps its label and only goes inert, so "Replacing" is said once), Download / Print / Share (`ShareReceiptModal`), Replace (`CustomizeDocumentModal` with a `document` prop) and Void (`VoidDocumentModal`, `receiptsApi.void`; invoice/act warn that another of the type cannot be issued). A failed card's Retry is inert (`aria-disabled`) while its request runs (`hooks/useInFlightIds.ts`, shared with the documents page) and invalidates `['orders']` and `['receipts']`; the "Retry frozen" action in `CustomizeDocumentModal` invalidates both as well. The requisite links (`RequisitesNotice`) open in a new tab (`target="_blank" rel="noopener"`, with a screen-reader "opens in a new tab") so the dialog and what was typed survive; while the notice shows, coming back to the tab (window `focus` / `visibilitychange`, `hooks/useOnReturnToTab.ts`) refetches `['companyInfo']`, invalidates `['orders']` and drops a stale server refusal, so the notice reflects what is stored now. The act period inputs have visible labels. `OrdersPage` keeps the clicked order only as a fallback and shows the copy from the loaded list, so a new document appears without reopening.
- **Voiding is final for every type**: the backend keeps one row per order and type and refuses a new one once it is generated or void (`RECEIPT_ALREADY_EXISTS` / `DOCUMENT_ALREADY_EXISTS`). `VoidDocumentModal` always uses the final wording, and the waybill's "Generate waybill" entries (menu, details) follow `canCreate(order, "waybill")`, so they vanish after a void but stay for no waybill or a failed one. `DocumentCard` translates system void reasons (`order_cancelled`, `documents.voidReasons.*`) and shows typed ones as typed.
- **Replacing a non-waybill document**: `CustomizeDocumentModal` passes `documentType` to `DocumentEditor`, which disables (select) or hides (carousel) designs whose `capabilities.documentTypes` lacks the type; if the account's design does not fit, the draft is switched to one that does. `/receipts/preview` renders the waybill layout only, so the preview is replaced by an explanation for every non-waybill type. `documentError` maps `DOCUMENT_TEMPLATE_UNSUPPORTED`, `DOCUMENT_TYPE_NOT_SUPPORTED`, `DOCUMENT_ALREADY_EXISTS`, `DOCUMENT_NUMBERS_EXHAUSTED`, `RECEIPT_ALREADY_EXISTS` to `errors.*`, and any 429 to `errors.rateLimited`. A 429 from the live preview (`/receipts/preview`, also returned while another preview of the account is rendering) and from the test preview (`TestReceiptButton`) goes through `lib/api-errors.ts::previewRateLimitText`: a `RATE_LIMITED` body keeps the server's wait (`errors.rateLimitedIn`), any other 429 there shows `errors.previewBusy`. `documentError` also keeps `retryAfterSeconds` for a `RATE_LIMITED` 429.
- Errors `documentRequisitesMissing`, `documentAlreadyExists`, `documentTemplateUnsupported`, `documentTypeNotSupported`, `documentNotVoidable` (409 on voiding a processing/failed waybill, sales receipt or packing list) and `documentNumbersExhausted` (409 on create when the type's counter is used up) are in `errors.*`. `VoidDocumentModal` shows `translatedApiError(error)` or `documents.errors.voidFailed`, never the server's text; a 409 `DOCUMENT_NOT_VOIDABLE` (`isNotVoidableRefusal`) is shown inside the dialog (`data-testid="void-refusal"`) with Void inert (`ConfirmModal.confirmDisabled`) and refetches `['orders']`/`['receipts']` so the row's status is current.

### Documents page (`/documents`)

`pages/DocumentsPage.tsx` lists every document of the account (`GET /receipts`, rows are `DocumentListItem` = the document plus `order: { id, order_number, status, recipient_name } | null`; documents of deleted orders are hidden by the backend). The sidebar entry sits after Orders (`navigation.documents`, `FileText`).

- **Data:** `hooks/useDocumentsList.ts` wraps `useServerPagination` with `queryKey: "receipts"`, so every existing `invalidateQueries(['receipts'])` (void, replace, socket events) refreshes it. Filters go in `extraParams` (`type`, `status`, `startDate`, `endDate`; the dates are date-only values that the API cuts in the **document time zone** (`documentConfig.formatting.timeZone`, default Europe/Kyiv); `hooks/useDocumentTimeZone.ts` gives that zone, the table formats dates in it (`formatDate(iso, timeZone)`) and the filter bar names it, so the days match what the table shows); sort fields are `created_at|number|document_type|status`. While any row is `processing` or has `replacement_status === "processing"` it invalidates `['receipts']` every 4 s (the socket is an accelerator only).
- **URL state:** `hooks/useDocumentsFilters.ts` keeps `?type=&status=&from=&to=&search=` and the sort `?sort=<created_at|number|document_type|status>&order=<asc|desc>` (left out while it is the default `created_at` desc; a sort change drops `?page=`; `useServerPagination` takes a controlled `sort` for this); the date inputs go through `hooks/useDebouncedInput.ts` (600 ms, flushed on blur; `cancel()` on Clear filters and any `popstate` (Back/Forward) drops a pending typed date), so typing a year (0002, 0020, 0202, 2026) sends one request; on phones the fields fold behind a "Filters (n)" toggle (`#documents-filters-toggle`, `aria-expanded`; the reversed-range hint stays outside the fold) and the two dates share a row (`grid-cols-2`); the time zone hint names the zone as people say it (`lib/time-zone-phrase.ts`: «за київським часом» for Europe/Kyiv, "Coordinated Universal Time (UTC)" for UTC, else city + offset); unknown type/status values and malformed dates are ignored. Updates build on a ref of the latest params, because two changes in one tick (a date and a search) would otherwise overwrite each other. The page mirrors the search box into `?search=` and seeds it from there.
- **UI:** `components/documents/` — `DocumentsFilterBar` (labelled selects and date inputs, "Clear filters"), `DocumentsTable` (the shared `DataTable`: table on `lg:`, cards below; skeleton/spinner, empty, filtered-empty and error-with-Retry states come from it), `useDocumentColumns` (number, type via `documentTypes.*`, order link `/orders?search=<order_number>`, recipient, status, date), `DocumentStatusBadge` (status plus a "Replacing" / "Replacement failed" badge; a voided document is neutral (`bg-surface-alt text-content-secondary` with a border, since the order card has the same background), like the order chip; red is for failed and replacement failed) and `DocumentRowActions`. Which actions a row offers lives in `lib/document-actions.ts`: Download for `generated`, or `void` that still has a `pdf_url` (`receiptService.downloadReceipt`); Share (`ShareReceiptModal`) only for `generated`; Void (`VoidDocumentModal`, reason capped at 500 characters; a 400 on the reason, which arrives as a list of English messages, becomes `documents.errors.voidReasonInvalid` under the field and keeps the dialog open; it invalidates `['orders']` and `['receipts']`) only for `generated` with no replacement in progress (`canVoidDocument`); "Create again" for `failed` (`canRetryDocument` -> `receiptService.retryDocument(order_id, type)`, the same path as the order card; a failed return note has none and the order card says to create a new one). A failed row shows a translated reason (`DocumentFailureReason`; `lib/failure-reason.ts` maps the backend's English `error_message` to `documents.failureReasons.*`, anything unknown to a generic text; a row with no retry (a failed return note) gets the `*Final` wording, which does not say "try again"; the order's `DocumentCard` uses it too). A voided document on a cancelled order (`void_reason = "order_cancelled"` or order status `cancelled`) says no new document can be created (`documents.voidedOrderCancelled`) instead of offering a reissue or freed return quantities. "Clear filters" also clears the search box and `?search=`. The table uses `DataTable`'s `compact` mode (tight cell padding, sticky actions column) so the actions fit at 1280px. On phones the retention hint is a `<details>` whose summary is its first sentence (`documentsPage.retentionShort*`, rest in `retentionMore`). `documentsPage.retentionHint` says that the 10 latest generated waybills, quotes, sales receipts and packing lists are kept while invoices, acts, return notes, voided and failed documents stay (the backend no longer evicts invoices, acts and return notes: `GET /receipts/retention` answers `replaces: null` for them, so `CreateDocumentModal` shows no replace confirmation). Specs: `e2e/documents-page.spec.mjs`, `e2e/documents-dialogs.spec.mjs` (return note and invoice dialogs at 375/640/1280px; set `E2E_SHOT_DIR` to save screenshots).

### Documents: accessibility, wording and list behaviour (hardening pass)

- **Dialogs:** the `Dialog` primitive renders through a portal to `<body>` and, when dialogs stack, marks the ones underneath `inert` + `aria-hidden` (so only the front dialog is exposed; e2e `getByRole("dialog")` sees one); it takes `returnFocus` for when the opener is gone or was not focusable. `OrderDetails` is built on it (`role="dialog"`, `aria-modal`, labelled by its title, Tab trapped, named Close X) and returns focus to the row's "More actions" button (`data-order-actions`) after a row click or the menu's View, or to the card's View button. Spec: `e2e/documents-review.spec.mjs`.
- **Orders list:** `OrderStatusBadge` also flags a failed document (`documents.status.failed`) and a failed replacement (`documentsPage.replacementFailed`); a voided document's chip is neutral (`data-indicator="void"`) and says `documents.status.void`, the card's wording. Phone order cards read "#1 · Name"; the number and name in that `<h3>` are a button that opens `OrderDetails` (besides the card's View button), as a row click does on a desktop (44 px under `pointer-coarse:`, spec `e2e/uiq-orders.spec.mjs`). The app footer's legal links are 44 px rows under `pointer-coarse:` because they wrap to two rows on a phone.
- **Shared UI:** `Button` has `softDisabled` (renders `aria-disabled` instead of `disabled` while inert/loading so a pressed button keeps focus; used by numbering Save, the create dialog and `ConfirmModal`). `Dialog` focuses `[data-autofocus]`, else the first control that is not the header Close (`data-dialog-close`). `Dialog` moves Tab and Shift+Tab focus itself, wrapping inside, and treats a radio group as one stop. Safari's default Tab skips buttons and links, and from the last field it leaves the page. `DataTable` sets `aria-sort` on sortable headers, shows a sort `<select>` + direction button above cards on phones (it lists every sortable column, hidden ones too: products, recipients and suppliers have a hidden "Date added" column, `components/ui/date-added-column.tsx`, so their default `created_at` order shows and can be reversed; the button is disabled if the current sort is not in the list; the button's text is the current order, "Ascending"/"Descending", and `aria-describedby` says a press reverses it; the select and hint ids come from `useId`; the Columns button is hidden in the card layout), marks loading/empty as `role="status"` with `aria-busy`, and draws no table head when the first load failed.
- **Documents page URL state:** `?page=` joins `type/status/from/to/search`. `hooks/useMirroredUrlParam.ts` keeps search and page equal to the URL in both directions (a sidebar click or Back pulls the change into the state; echoes of our own writes are ignored). A change of any filter in the filter bar resets the page in the same handler (no effect, so no request for the old page with the new filter); Back and links carry their own `?page=`. `useServerPagination` takes `initialPage` and only resets to page 1 when the debounced search really changed. `useDocumentsList` polls at most 45 visible ticks and pauses while `document.hidden`; the attempts restart when the set of generating row ids changes (a new `processing` row after exhaustion). Once they run out for the current set, the page shows `documents-polling-stopped` (`documentsPage.stillGenerating` + Refresh, `refreshGenerating`: refetch and a fresh round of attempts; focus then moves to the page heading). Stale entries in `useMirroredUrlParam`'s in-flight writes expire after 2 s. The table's loading overlay and `aria-busy` show only for a page/sort/filter change (`isShowingPreviousQuery`), never for a polling refetch; the overlay is also `pointer-events-none aria-hidden`. A reversed date range (`from > to`) sends no request (`enabled: false`) and shows an empty list with the filter bar's hint (said once). "Create again" (`hooks/useDocumentRetry.ts`) runs the same retention lookup and confirmation as creating from the order for capped types (including the hedged lookup-failed one), confirms with the `receipts.generateStarted` toast, and ignores clicks while its request is in flight (`aria-disabled`), and "Clear filters" returns focus to the type select. The retention hint takes its number from `GET /receipts/retention` (`hooks/useRetentionLimit.ts`), with a number-free text until it loads.
- **Settings > Documents** stays mounted (only `hidden`). The signature/stamp and numbering cards mount on their sub-tab's first visit and are then only hidden, so their state survives switching tabs and sub-tabs; the editor's groups (with the requisites card inside the business group) are filtered per sub-tab instead (the design draft lives in `useDocumentDraft` and the requisites draft in `useRequisitesDraft`, both held by `DocumentsTab`, but a group's open/closed disclosures reset). A sub-tab whose forms hold unsaved edits gets a dot (8 px, `--color-warning-hover` for 3:1; in the corner of the tab below `sm`, so the three labels fit at 320 px; `aria-describedby` → `settings.documentSections.unsaved`): Company details for a changed `company`/`visibility` or a dirty requisites draft, Design for any other draft change or a staged logo (`lib/document-draft-sections.ts::draftChanges`), Numbering for a dirty row. Hidden forms are found through `useDirtyFormKeys()` (`hooks/useUnsavedChangesGuard.ts`) and the keys in `lib/unsaved-form-keys.ts`. `VoidDocumentModal` ignores close while the void request runs and shows the reason error only when the 400 blames `reason`. `numberingRefusal` translates VALIDATION_ERROR by field instead of showing the server's English sentence. A 429 on signature/stamp upload uses the shared `errors.rateLimited` / `rateLimitedIn` text (with `retryAfterSeconds`).
- **Rows and cards:** `VoidedDocumentNote` (reason or "No reason was given" plus what can be created next: reissuable / final / repeatable) is used by the list and `DocumentCard`; a failed row without a retry button (return note) points to the order (`failedNextStep`). Cards show labelled actions (`DocumentRowActions showLabels`); the table keeps icons with tooltips. Dates use `lib/document-date-format.ts::formatDocumentDateTime` (named month, minutes, document time zone). Order links use `orderSearchLink` (`encodeURIComponent`). `DocumentFailureReason` is plain text, not an alert. The reversed date range shows `documents-range-hint`.
- **Order chip:** `OrderStatusBadge` shows a void chip only if no newer document of that type exists (`isNewestOfType`), so a live return note is not shadowed by an old void one.
- **Create dialog:** the clock is `useDocumentNow(timeZone)` (refreshes only when the document-zone day changes; re-read at submit so an untouched quote date and the min dates never go stale). After a refusal focus moves to the first bad field (`lib/document-field-focus.ts`); act period errors are per field (`periodFrom` / `periodTo`) and go away as soon as the dates no longer have that problem (`withResolvedPeriodErrors`); return quantities have `aria-describedby` (max hint + error). Requisite banners say what blocks (`requisitesMissingTitle` / `requisitesRefusedTitle`) and what does not; `details.*` entries are labelled as fields of this dialog. Double submit stays guarded by `isSubmittingRef` / `isSendingRef` (the server also returns the first return note for an identical request within 10 s).
- **Void dialog:** title names the document with the type lower-cased mid-sentence (`Void invoice INV-7`, «Анулювати документ: рахунок на оплату …»), the reason textarea is auto-focused and linked to its error; `focusFallbackId` returns focus to the page/section heading when the opener is gone.
- **Numbering:** the preview is always "Number example"; "Minimum: N" is the start hint; hints explain prefix (automatic hyphen after a letter/digit, or a custom trailing separator), zero padding (with example), year (counter does not reset yearly) and why the start can only go up. Only the edited row has a delayed `role="status"` (`useSettledValue`). A refused save focuses the field.
- **Signature/stamp:** empty files are refused on the client (`signoff.errors.empty`), 5xx upload errors show a fixed message, the preview sits on a checkerboard and is keyed to the asset id (no revoked/broken image after a replace), `SettingsLoadError` no longer prints raw server text and the second Documents section announces as `status` so a failed tab is one alert.
- **Issue warnings and rate limits:** `lib/issue-warnings.ts::notifyIssueWarnings` reads the optional `warnings` of an issue response (`SIGNOFF_UNAVAILABLE`, `kinds`) and shows a 12 s toast (`signoff.unavailable.*`); wired into `useCreateDocument`, `ReceiptService` (waybill and retry) and `CustomizeDocumentModal` (replace). `parseApiError` turns `RATE_LIMITED` (+ `retryAfterSeconds`) into `errors.rateLimitedIn` / `errors.rateLimited`.
- Specs: `e2e/documents-hardening.spec.mjs` (aria-sort, void/failed notes, reversed range, phone sort), plus updated `documents-*`, `settings-*`.

### Document numbering and signature/stamp (Settings > Documents)

`SettingsPage` has a `documents` tab (`settings.tabDocuments`, in `VALID_TABS`); numbering is its Numbering sub-tab, signature/stamp sits on Company details.

- **Numbering** (`components/settings/DocumentNumberingSettings.tsx`, `NumberingRow.tsx`, `hooks/useDocumentNumbering.ts`, key `['settings','document-numbering']`): one form per document type (7) with prefix, digits (1..9), "include the year" and an optional "start from" that can only go up (`minStart` = the next number). A warning says a change affects new documents only. The live preview uses `lib/document-number-format.ts::formatDocumentNumber` (client mirror of the backend format: prefix + separator + optional `YYYY-` + zero-padded value; the separator is `-` when the trimmed prefix ends in a letter or digit, so «КП» prints КП-2026-000001 while «РФ-» and «A.» are used as typed; `e2e/numbering-format-parity.spec.mjs` runs the client copy against the backend's `formatDocumentNumber`); while the row is unchanged the server's `nextNumber` is shown, which is authoritative. Client checks mirror the server: trimmed prefix matching `^[\p{L}\p{N}._ -]{0,16}$` (`prefixProblem`), not ending with a digit, start a whole number >= `minStart`. The prefix example comes from the locale (`numbering.prefixExample`: «РН-» in uk/ru, "INV-" in en), and a trailing space shows `numbering.prefixSpaceHint` (it becomes a hyphen, with an example). Each `NumberingSetting` has `resetEveryYear`: the checkbox «Start the numbering anew every year» is disabled while «Include the year» is off, with visible text that says why (`numbering.resetNeedsYear`: without the year the restarted numbers would repeat), and switching the year off clears it; the hint and `nextValue`/`minStart` then refer to the current year (`numbering.startHintYearly`). A 400 naming `resetEveryYear` lands under that checkbox. Save sends `{ prefix, padding, includeYear, resetEveryYear?, startNumber? }` (`resetEveryYear` only when it changed, absent = keep on the server) and writes the response into the cache. Refusals map to a field in `lib/numbering-errors.ts`: 409 `NUMBERING_START_TOO_LOW` (`ErrorCode.NUMBERING_START_TOO_LOW`, `errors.numberingStartTooLow`, with `minStart` from the body root or `details.minStart`) goes under the start field and raises the row's minimum hint and client check to that value; a 400 `VALIDATION_ERROR` goes under the field whose name the message contains (prefix, padding, startNumber); anything else is a toast. The query refetches after a refusal so `minStart` is current. Spec: `e2e/settings-numbering.spec.mjs`.
- **Signature and stamp** (`SignoffSettings.tsx`, `SignoffUploader.tsx`, `hooks/useSignoff.ts` key `['settings','signoff']`, `hooks/useSignoffStyleSupport.ts`, `lib/signoff-file.ts`): two uploaders. The preview is a blob URL fetched from `GET /settings/signoff/:kind/image` (the endpoint needs the bearer token) and revoked when the image changes or the card unmounts. The client refuses anything that is not `image/png`/`image/jpeg` or is over 2 MiB before uploading (`accept=` only filters the dialog); a server 413 and 429 have their own messages (`signoff.errors.*`), 400/415/422 show `signoff.errors.rejected` and anything else untranslated `signoff.errors.failed` (never the server's English text). Upload and Delete of **both** cards are inert while any signature/stamp request runs (shared `mutationKey`, `useIsSignoffMutating`). Delete goes through `ConfirmModal` with per-kind wording (`signoff.deleteSignatureTitle` / `deleteStampTitle` and messages: «Видалити підпис?» … «його», «Видалити печатку?» … «її»). The note says issued documents do not change and names the styles that print the images, built from the templates list (`capabilities.signoff`, `useSignoffStyleSupport().supportingStyles`, joined with `Intl.ListFormat` and quoted by `signoff.styleQuoted`; `signoff.noteGeneric` until the list loads); a warning appears when the account's current style has `capabilities.signoff === false`. `CreateDocumentModal` adds `signoff.willBeAdded` when an image is stored and the chosen style supports it. `ShareReceiptModal` shows a warning note (`signoff.shareNote`, `data-testid="share-signoff-note"`) when `useSignoff` reports a stored signature or stamp: the PDF behind the public link carries them for documents issued with them. It does not block copying or revoking. Spec: `e2e/settings-signoff.spec.mjs`, `e2e/tax-id-checksum.spec.mjs` (share note).
- **Legal:** the privacy policy (3.2, 7) describes storage, EXIF removal, erasure within about 24 h of deletion and the copy that stays in issued documents; the terms (2.1) put the right to use the image on the user, say a facsimile is not a QES, and that a facsimile signature has legal effect only where the law provides for it or the parties agreed in writing (Art. 207 of the Civil Code of Ukraine; `TermsPage` last updated 2026-11-10). Keep the three languages' structure identical (`e2e/legal-pages.spec.mjs`).

### Orders: cancel warning

`OrdersPage` resolves the cancel target's status from the loaded list. Cancelling a confirmed order
(or one not on the page) adds `orders.cancelConfirmedWarning` (en/ru/uk) to the confirmation: the
receipt is voided, the public share link revoked, and stock is not returned — deleting the order
returns it. A draft gets the plain question.

### Dashboard: unknown and partial profit

"Revenue" is profit from the cost frozen on each order line. Lines from before cost snapshots hold a
backfilled estimate, which the API returns as an ordinary known cost, so history shows full figures
with no badge. The states below now appear only for lines with no valid cost: a negative product cost,
or a line whose product belongs to another tenant.
Profit payloads carry
`unknown_cost_lines`, `unknown_cost_turnover_cents` and `profit_complete`, and the profit may be null
(`lib/profit.ts`: `formatProfit`, `profitChartValue`, `combineCompleteness`).
`components/dashboard/ProfitStatus.tsx` renders nothing for complete figures, "Cost unknown"
(`dashboard.profitUnknown`) next to "—" for a null profit, and a "Partial" badge
(`dashboard.profitPartial`) whose tooltip (`dashboard.profitPartialTooltip`) names the excluded lines
and turnover. It is used by the KPI card (`KPIPrimaryCard`/`StatCard` `footer`), the recipient list
(`TopRecipientsList` accepts a null amount, sorted last, and a `status` node) and the sparkline
header, which passes `combineProfit` of the charted days (`lib/profit.ts`: null when no day has a
known-cost line, so all-unknown reads "Cost unknown" rather than "Partial"; empty days do not count). `RevenueChart` accepts null values (no bar) and its tooltip shows "—" with the row's note; when
every row is null it shows `unknownMessage` (`dashboard.profitChartUnknown`) instead of an empty plot.
The sparkline passes null days with `connectNulls={false}`, so an unknown day is a gap, not a zero,
and its tooltip shows "—" for that day's profit. Both tooltips set `filterNull={false}`: the Recharts
default drops null entries, and with them the whole bar tooltip. The analytics CSV leaves an
unknown profit cell empty and adds `profit_complete`, `unknown_cost_lines` and
`unknown_cost_turnover` columns (`dashboard.csv*` headers). Turnover views are unchanged.

### Dashboard: period presets

`DashboardPage` presets and the date inputs send date-only `startDate`/`endDate`, and the API reads
them as whole UTC days, both ends included. The days come from `lib/analytics-range.ts`: the end is
`utcToday()` and a preset of N days starts at `windowStartDay(N)`, N UTC calendar days with today as
the last (7d is today and the 6 days before), the same span as the home chart's 7d/30d
(`GET /orders/dashboard/daily-revenue`) and the API's plan window (`earliestAllowedStart`), which
also bounds the date inputs (`min`) on a plan with limited history. UTC days on purpose: today's
UTC day always contains "now", so a fresh order is in every preset; a local date would trail the
UTC day west of UTC and drop it. The orders list filters the same way. Specs:
`e2e/ui-helpers.spec.mjs` (window days), `e2e/profit-lifecycle.spec.mjs` (7d request),
`e2e/plan-gating.spec.mjs` (90-day window).

### Server-Side Pagination: `useServerPagination`

**Built-in hook** for tables with sorting, filtering, pagination:
```typescript
const { items, total, isLoading, currentPage, totalPages, itemsPerPage } = useServerPagination({
  queryKey: 'orders',
  queryFn: (params) => ordersApi.getAll(params),
  columns: [
    { key: 'recipient_name', header: 'Recipient', sortable: true, render: (o) => <div>{o.recipient_name}</div> },
    // ... more columns
  ],
  defaultSortBy: 'created_at',
  defaultSortOrder: 'DESC',
  defaultItemsPerPage: 10,
  extraParams: { status: 'pending' }, // merged into query
  debounceMs: 400, // delay for search input
  storageKeyPrefix: 'orders', // persist page size + column visibility to localStorage; add `columnsVersion: n` when a column default changes so older saved choices are ignored once (key becomes `<prefix>_v<n>_columns`)
})
```

**Features:**
- Debounced search (avoids hammering API on every keystroke)
- Multi-column sorting
- Column visibility toggle (persisted to localStorage)
- Optimistic pagination (doesn't refetch on page change if data in cache)

**Example usage** (OrdersPage.tsx, lines 89–160):
```typescript
const columns: ColumnDef<Order>[] = [
  { key: 'recipient_name', header: t('orders.recipient'), sortable: true, render: (o) => (...) },
  // ... more columns
]

const { items, total, isLoading, handleSort, visibleColumns } = useServerPagination({
  queryKey: 'orders',
  queryFn: (params) => ordersApi.getAll({ ...params, status: statusFilter, startDate, endDate }),
  columns,
  extraParams: { status: statusFilter, ... }, // re-runs query when this changes
})

// Render table with items, handle sort clicks
```

### Order forms and selection safety

- `useOrderProducts` / `useOrderRecipients` (`hooks/useOrderOptions.ts`) use server search
  with a 300ms debounce and explicit **25-record** pages. Load more fetches only the next
  page. List keys are `[entity, 'order-options', kind, search]`; selected record keys are
  `[entity, 'order-option', id]`. They never write into the table's list query keys.
  `useOrderProducts` sends `?kind=<business mode>` and waits until the mode is resolved (it reads
  `useCatalogMode`, so a failed first status load sends no products request at all rather than
  falling back to goods), so the create/edit pickers list only services in service mode and only
  goods in goods mode; already saved lines are still hydrated by id whatever their kind.
  It also returns `mode`, `modeFailed`, `modeRetrying` and `retryMode` (from
  `useCatalogModeState`). After a failed status read `CreateOrderModal` and `EditOrderForm` show
  `CatalogModeAlert` (`OrderLineItem.tsx`, `data-testid="order-mode-alert"`: the
  `services.modeLoadFailed` text plus a `common.retry` button, the same pattern as `/products`) in
  the products area, so the form never waits forever. The picker's open list shows the same text
  instead of «Завантаження...». Retry refetches the status, and the list then loads with
  `?kind=<mode>`. Save stays disabled until then. While the mode is unknown, the section heading
  is the neutral `orders.items` («Позиції»), not «Товари» / «Послуги». The search placeholder is
  `common.search`, and the add button is `common.add`.
- Service lines and service items show no stock badge, stock limit, margin or stock text
  (pickers, line items, edit order, cancellation dialog). `components/products/item-kind.ts`
  (`isService`, `isServiceOrder`) treats a missing `kind` as goods.
- Selected records are retained separately and hydrated with `GET /products/:id` and
  `GET /recipients/:id`, including original edit-order IDs beyond the first page.
  `OrderEntitySelect` connects this data to the server-search mode of `Combobox`;
  create-order product search keeps its viewport-aware portal.
- A custom price of **zero cents** is an explicit override. Empty input clears the override
  and uses the product price. Edit mutation failures render `parseApiError` messages in
  an alert and keep the form and its values open.
- Line totals use each product's currency; single-currency summaries use that currency.
  Mixed currencies show an error and cannot be submitted; no conversion rate exists.
- `OrdersPage` clears selection when search, filters, sort, page or page size changes,
  and while refetching. `useServerPagination.isSearchPending` also covers the debounce
  window. Bulk operations receive only selected IDs present in the current ready page;
  approval requires a nonempty selection of draft orders. Bulk deletion revalidates
  selection at confirmation time.

## State & Context

### AuthContext: `contexts/AuthContext.tsx` + `contexts/AuthContext.types.ts`

**AuthProvider** wraps entire app, stores:
- `user: User | null` — current user object
- `token: string | null` — access token from localStorage
- `isLoading: boolean` — loading user profile on mount
- `isAuthenticated: boolean` — derived (!!user && !!token)
- `refreshProfile()` — re-reads `/auth/profile` into `user` without the loading screen (used after an email change; no page reload)
- `hasProfileLoadError` / `retryLoadProfile()` — set when the startup profile request fails for a reason other than 401/403 (server down, 5xx). The tokens are kept, `ProtectedRoute` shows "Network error" with Retry instead of logging the user out

**Methods:**
- `login(email, password)` — calls `authApi.login()`, stores tokens through `auth-session.ts`
  `storeSession` (access token first, then refresh token — the key other tabs wait for), redirects
  to `/dashboard`. AuthContext reads/clears storage only through `auth-session.ts` helpers
- After success, login and register leave through `enterApp(path)`: `navigateAfterAuth(path)` from `lib/ad-pixels.ts` when the ad pixels ran on this page (a full load), else `navigateOutOfDialogs(path)` as before; register calls `trackSignUp()` first. With the pixels dormant both are no-ops and the behaviour is unchanged
- **Google sign-in** (dormant until `googleSignIn`): `GoogleSignInButton` (in the login/register dialogs and forms, with an "or" divider) sends the browser to `GET /auth/google/start?locale=`; it renders nothing until the flag loads true. Profile's `GoogleLinkSection` connects Google after a password check (`POST /auth/google/link` → navigate to the returned `url`) and, for an account without a password (`hasPassword: false`), explains that one must be set first. Strings: `googleSignIn.*`, `errors.google*`, `errors.passwordNotSet`
- `register(email, password)` — same as login, and sends `locale: currentApiLocale()` (`lib/api-locale.ts`: the interface language `uk`/`ru`/`en`, English otherwise) for the welcome email; the password-reset request sends the same `locale`. Both leave through `navigateOutOfDialogs` (`hooks/useBackClosesDialog.ts`): from the landing page's login/register dialog a normal close would step Back over the dialog's history marker and cancel the navigation, so the marker the user stands on is replaced by the target page instead; the dialog stays open and busy until the page unloads
- `logout()` — calls `authApi.logout()`, clears localStorage, redirects to home. The server also revokes every access token of the account; other devices recover through the normal 401 → refresh path
- `changePassword(passwords)` — calls `authApi.changePassword()` (used by `ProfilePage`). The server signs out every session, this one included, and returns a new `access_token`/`refresh_token` pair; AuthContext stores it with `storeSession` exactly like a login and updates `token`, so this tab stays on the page signed in. The success toast (`profile.passwordChanged`) says other devices and browsers were signed out
- Other tabs follow a sign-out: AuthContext listens to the `storage` event and, when `auth_token` disappears, clears its state and (on a private page) loads `/` — quietly, without the "session expired" notice a later 401 would have shown. When `auth_token` is replaced instead (a refresh or a password change in another tab), the listener only adopts the new token into its state; the API client reads storage on every request, so the tab continues with the new pair (`e2e/auth-multitab.spec.mjs`, "password change"). The writing tab gets no `storage` event, so `storeSession` also fires a same-tab event (`onSessionStored`) and AuthContext adopts the token from it too: after this tab's own refresh `token` equals the stored one, which `useOnboardingStatus`'s account check compares against (a stale `token` there was taken for a different account and failed the business-mode load; `auth-multitab` "late/early loser")
- `fetchUserProfile()` — called on mount if token exists; fetches `/auth/profile`. On failure it
  only marks this render signed out; it never touches storage (the interceptor decides, so a tab
  that lost a refresh race cannot wipe the session another tab just stored)

**Token storage:**
- Access token → `localStorage.auth_token` (a JWT valid for `JWT_EXPIRES_IN`, 24h by default, unless revoked earlier: logout and a password change bump the account's token version, which makes every issued access token answer 401; the interceptor then refreshes, or signs out if the refresh token was revoked too)
- Refresh token → `localStorage.refresh_token` (30 days, `REFRESH_TOKEN_EXPIRATION_DAYS` in `users/refresh-tokens.ts`)
- Token auto-refreshed by Axios interceptor on 401

**useAuth hook** (`hooks/useAuth.ts`):
```typescript
const { user, token, isAuthenticated, isLoading, login, register, logout } = useAuth()
```
- Throws if used outside AuthProvider
- Safe to call from any component

### ThemeContext: `contexts/ThemeContext.tsx` + `contexts/ThemeContextInstance.ts`

**ThemeProvider** stores:
- `theme: 'light' | 'dark'`
- Applies class to `<html>` (`.dark` or removed)
- Persists to `localStorage.theme`

**First paint:** `index.html` carries a small inline script that adds the `dark` class and sets `<html lang>` from the localized landing path or `localStorage` (`theme`, `i18nextLng`) before the bundle loads, so a dark theme does not flash white; keep it in sync with `getInitialTheme()` and `lib/i18n.ts`. Below 400 px the landing header hides the wordmark (icon only) so it cannot collide with the language switch.

**Native widgets:** `color-scheme` is `light` on `:root` and `dark` on `.dark`, so browser scrollbars and form controls follow the theme. Logout clears the saved table preferences (`*_columns`, `*_itemsPerPage`, `lib/table-preferences.ts`) but keeps theme and language.

**Text colour tokens** (`index.css`): `--color-text-secondary` and `--color-text-tertiary` are chosen to keep at least 4.5:1 against the page and card backgrounds in both themes (light 4.5–7:1, dark 4.8–8.5:1). Do not lighten them; use `text-content-tertiary` for the faintest readable text only. Status text uses its own tokens (`--color-text-accent|danger|success|warning`, applied through the `.text-*-base` classes in `index.css`): the fill tokens measured 2.6-4.3:1 as small text on their own tint, the text tokens keep at least 4.5:1 in both themes. Keep fills and text apart: change a fill via `--color-accent|danger|success|warning`, text via the `--color-text-*` ones. Form error lines (the `Input` primitive's `error`, the field errors of the document dialogs) use `text-danger-base`, like error banners. Accent-coloured text (the active sidebar link, the phone order card's View link, the sidebar avatar initial) uses `text-accent-base`, not `text-primary-600`, which measured 2.4:1 on the dark sidebar.

**Landmarks and names:** the sidebar `<nav>` and the footer's legal `<nav>` are named (`navigation.mainNavigation`, `navigation.legalLinks`), the phone top bar is a `<header>`, the public document page (`/r/:token`) is wrapped in `<main>`, the landing logo links carry `aria-label="ReceiptMaster"` (their text is hidden on phones) and the orders status filter is labelled. Spec: `e2e/a11y-names.spec.mjs`. The dark accent fill is `#6064F0` so white text on it reaches 4.5:1.

**Heading order:** every page has one `h1`; its sections are `h2` and their parts `h3`, never a skipped level. The dashboard and analytics cards (`ui/Card`'s `title`, the widgets in `components/dashboard/`), the phone order card title, the settings sections (`SettingsSection`, `CompanyRequisitesCard`, the subscription tab) are `h2`, numbering rows and signature/stamp slots `h3`. The document editor's section titles and preview title read `SectionHeadingContext` (`components/settings/document-layout.ts`): `h2` on the settings page, `h3` (the default) in dialogs and drawers, whose own title is the `h2`. Change the tag, not the classes, when moving a heading: Tailwind's preflight leaves `h2`/`h3` unstyled. `a11y-names` checks the outline of dashboard, analytics, settings and the phone orders list.

**Landing contrast:** the landing has its own tokens on `.landing-page` / `.dark .landing-page` (`index.css`). `--l-muted` and `--l-faint` keep 4.5:1 on every landing surface, including the nav pill and the feature pills, so faint is only slightly lighter than muted; do not lighten them. Status text uses `--l-green-text`, `--l-amber-text`, `--l-red-text` and indigo text `--l-indigo-text`; `--l-green`, `--l-amber`, `--l-indigo` are fills and dots. Text on the dark steps and CTA bands is white at 60% or more. The template thumbnails (`TemplatesSection`) are `aria-hidden` pictures but their labels still meet 4.5:1, since axe checks hidden text too; the big step numerals are an `aria-hidden` watermark.

**useTheme hook** (`hooks/useTheme.ts`):
```typescript
const { theme, toggleTheme, setTheme } = useTheme()
```

**Tailwind dark mode:**
- Light: CSS vars at root (--color-bg: white, etc.)
- Dark: CSS vars override when `.dark` class on `<html>`
- Example: `className="bg-surface"` picks var from root (light) or `.dark` (dark)

**Color design tokens** (see `contexts/theme-constants.ts`):
- Named scales: `surface`, `elevated`, `content`, `accent-base`, `warning-base`, `danger-base`, etc.
- Tailwind applies via CSS variables, not hardcoded colors

### Other Contexts

**BillingProvider** (`providers/BillingProvider.tsx`):
- Holds no payment SDK: Creem checkout and the portal are hosted pages the backend returns links to. It only resolves whether billing is on: the build flag `VITE_BILLING_ENABLED` and then the backend capability `GET /billing/config`, never on `/r/:token` (`isBillingAllowedOn`, case-insensitive like the router, so `/R/<token>` too; the recipient of a share link is not a customer). The check promise is kept in a ref, so returning from `/r/` (or a StrictMode re-run) reuses it instead of asking again
- Prerender and first client render use the build flag for pricing, paid FAQ and monthly offers. The capability response corrects the client value.
- No provider key or environment is built into the frontend
- Exported `useBilling()` hook provides `{ billingEnabled, isLoading }`
- It also runs `usePromoCapture()` (`providers/promo-capture.ts`): a `?promo=CODE` on any page except `/r/` is stored for the checkout (see "Start trial and promo codes")
- See `useCheckout` hook for usage

## Cross-Cutting Concerns

### i18n: i18next

**Setup** (`lib/i18n.ts`):
- 3 languages: `en`, `ru`, `uk`
- Loads translations from `locales/{lang}/translation.json` (static imports)
- Detection checks the exact landing path (`/uk` or `/ru`), localStorage, browser language and HTML lang in order. On `/`, HomePage replaces the URL for a detected Ukrainian or Russian preference, preserving query and fragment. The landing switcher navigates to the selected language URL. Opening `/uk` or `/ru` caches that language like a switcher choice, so it also becomes the interface language of the app (a deliberate trade-off: one stored language). `nonExplicitSupportedLngs` lets a cached regional code (`uk-UA`) match its base language.
- Syncs `<html lang>` right after init (bundled resources make init synchronous, so the "initialized" event cannot be listened to) and on every language change

**useTranslation hook** (`hooks/useTranslation.ts`):
```typescript
const { t, changeLanguage, currentLanguage, isReady } = useTranslation()
// t('orders.recipient') → looks up in translation JSON
// changeLanguage('ru') → switches language
// currentLanguage → 'en' | 'ru' | 'uk'
```

**Convention:** Organize translation keys hierarchically (orders.recipient, settings.receiptTitle, etc.). Check JSON files for the full key structure.

**Landing copy:** every claim on the landing page must be backed by code. The template count (`landing.stats.templatesValue`, `landing.grid.receipts.*`, `landing.templates.title`, the plan cards) must equal `TEMPLATE_METADATA` in `backend/src/modules/receipts/templates/metadata.ts`, and `e2e/locale-parity.spec.mjs` fails when any of them drifts. Plan limits (`landing.pricing.*`) mirror `PLAN_LIMITS` in `backend/src/modules/subscription/config/plans.config.ts`; the prerender spec checks displayed prices against the offer amounts derived from the plan catalog. There are no usage statistics, SLA, priority support or webhooks on the page because the product has none. The product now has a 14-day Start trial (see "Start trial and promo codes"), but the landing copy does not advertise it yet: adding it is a separate copy change. The hero's secondary button only scrolls to `#features`, so it says "See features". Keep copy plain: no internal tech names (Redis, S3, BullMQ) in user-facing text.

**Wording:** user-facing strings outside the landing say "document" (or "waybill" where the waybill is meant) instead of receipt/квитанція/чек; type names are `documentTypes.{waybill,quote,invoice,act,sales_receipt,packing_list,return_note}` (the sales receipt is "Товарний чек" / "Sales receipt"; never name a document "cash/касовий"), requisite labels `documentFields.{seller,buyer,details}.*`, document UI `documents.*`. Code identifiers keep the `receipt*` names. `avgOrderValue` ("Середній чек") is a retail term and stays.

**Public-page behaviour:** `.landing-page` uses `overflow-x: clip` so the landing/blog navigation stays sticky to the viewport, and the navigation sits below auth dialogs/backdrops. `LandingShell` scrolls to the URL hash after mount (including links from the blog to the landing page for the current interface language) and the sections carry `scroll-margin-top: 84px` for the sticky nav; smooth scrolling exists only under `prefers-reduced-motion: no-preference` (CSS) and script scrolls use `getScrollBehavior()` (`lib/scroll-behavior.ts`). The blog has posts in `en`/`uk` only: the list follows `uk` or English, and a Russian interface shows `blog.languageNote`. `LegalLayout`'s header carries the language switcher and theme toggle.

### Legal pages

`TermsPage`, `PrivacyPage`, `RefundPolicyPage` and `CookiePolicyPage` are thin wrappers: they pick the text for the interface language with `pickLegalContent` (`pages/legal/types.ts`; `ru`/`uk` or English for anything else) and render it inside `LegalLayout`. The texts are per-language content modules, `pages/legal/<slug>.{en,ru,uk}.tsx`, each exporting a `LegalContent` (`title`, `seoDescription`, `body` JSX); `<SEO>` gets the translated title/description and `lang`. Page chrome (the "Last updated" line, its date format, the footer links) uses the `legal.*` locale keys. The `ru`/`uk` texts are **unreviewed translations** of the English originals; the English text is the source of truth, so a change there must be mirrored in the other two files with the same section structure (`e2e/legal-pages.spec.mjs` compares headings, lists, tables and links across languages). They need a legal review before being relied on.

### Receipt template previews

`components/settings/TemplatePreviewIframe.tsx` is shared by template settings, the
carousel and onboarding. It loads authenticated HTML through React Query, keyed by
template and language. A4 previews use a 794×1123 CSS-pixel canvas; Thermal uses an
80 mm (about 302 px) canvas and measures its content after fonts finish loading, matching
the production roll layout. Thermal previews cap scale at 1 so a roll is not stretched
to A4 width. The iframe remains script-disabled; `allow-same-origin` permits its parent
to read layout dimensions. Format/accessibility and error labels use all three locales.

### Real-Time Updates: WebSocket

**useReceiptSocket hook** (`hooks/useReceiptSocket.ts`):
```typescript
useReceiptSocket({
  onProgress: (payload: ReceiptProgressPayload) => {},
  onCompleted: (payload: ReceiptCompletedPayload) => {},
  onFailed: (payload: ReceiptFailedPayload) => {},
})
```

**Connection:**
- URL: `resolveSocketUrl(VITE_WS_URL, VITE_API_URL, window.location.origin)` —
  `VITE_WS_URL` wins if set; otherwise an absolute `VITE_API_URL` supplies the origin
  and a relative one (the proxied production setup) means the page origin. Deployments
  only ever configure `VITE_API_URL`, so never reintroduce a hard-coded default here.
- Auth: passes the access token in the handshake (`auth` is a function, so every reconnection
  attempt reads the latest stored token)
- Transports: websocket primary, falls back to HTTP long-polling
- Reconnect: 10 attempts, exponential backoff (1s → 10s) after a network drop. A server-side
  disconnect (the API ends a socket whose token was revoked by a logout or password change on any
  device) is not retried by socket.io; the hook then checks every 3 s for a newer `auth_token`
  (stored by the API client's next refresh) and reconnects with it, never with the refused one
  (`e2e/receipt-socket-revoked.spec.mjs`)

**Events:**
- `receipt.progress` — emitted as receipt generates
- `receipt.completed` — final state, invalidates `['orders']` + `['receipts']` queries
- `receipt.failed` — error state, also invalidates queries

**Used by** OrdersPage (via ReceiptProgressPanel component) to show real-time status.

**Retry of a failed document.** `ReceiptProgressPanel` resolves the failed card's document type from
`useDocumentTypes(receipts)` (a receiptId → `document_type` map filled from `GET /receipts/:id` as
cards appear) or, failing that, a fresh lookup; if the type is still unknown it shows
`receipts.retryTypeUnknown` and does nothing — it never assumes a waybill. `receiptService.retryDocument(orderId, type)`
sends the waybill through its own endpoint, invoice/act/quote to `POST /receipts/orders/:id/documents` with empty
`details`, and sales receipt/packing list with just `{ type }` (a return note is never retried: it needs its lines; the server repeats the frozen candidate; without one it answers 409 `RECONSTRUCTION_REQUIRED`,
shown translated via `errors.reconstructionRequired`). A failed `DocumentCard` in the order details has the same explicit
Retry button (`OrderDocuments` calls `retryDocument`, then refreshes `['orders']`).
`CreateDocumentModal` cannot be closed while a request is in flight and refreshes `['orders']` on `DOCUMENT_ALREADY_EXISTS`.

**The socket is an accelerator, not the source of truth.** Nothing may depend on an
event actually arriving — it can be blocked, dropped, or missed across a reconnect:

- `ReceiptProgressPanel` runs a watchdog: a card that has heard nothing for ~8s asks
  `GET /receipts/:id` and resolves itself from the answer (per receipt id, so a sibling
  order that is genuinely still generating is untouched). Repeated lookup failures
  dismiss the card rather than spinning forever.
- `useReceiptGenerationPolling(orders)` (`hooks/useOrders.ts`, wired in `OrdersPage`)
  re-fetches `['orders']` every 4s while any listed order has a `processing` receipt,
  so the row's "generating" chip clears from server state without a page reload.

### Production image and proxy configuration

- CI publishes images only on a trusted `push` to `main`. Both Docker Hub images use
  the full commit SHA; production compose requires `IMAGE_TAG` for both services.
  Deployment transfers an allowlisted SHA archive and waits for both builds to succeed; existing production files are preserved.
- The current release sets `VITE_BILLING_ENABLED=false` and overrides backend
  `BILLING_ENABLED=false`, so Creem secrets may be absent. When explicitly enabled,
  the frontend build needs only the flag; backend
  production validation requires complete Creem settings and frontend URL. Example env
  files contain only empty values. Deployment preserves the existing secret environment.
- `.dockerignore` excludes local `.env*` files from the frontend build context. Every
  dependency comes from the public npm registry, so the image's `yarn install
  --frozen-lockfile` takes no package token (no build arg, secret mount or `.npmrc`).
  PR verification runs with a `contents: read` workflow token and no secrets;
  publish/deploy credentials are confined to main-push jobs (`infra-audit` checks both).
- Nginx serves the internal `landing.html` at `/`. Under `/blog/`, missing posts return the SPA shell with HTTP 404 and `X-Robots-Tag: noindex`. Other client routes retain the shell fallback.
- The image runs `yarn build`, which includes the prerender step. `location /` is
  `try_files $uri $uri/index.html /index.html`: a file, then a prerendered page (including the tool directory and generators)
  (`dist/blog/<slug>/index.html` answers `/blog/<slug>` with no trailing-slash redirect, which
  `$uri/` would cause), then the app. `infra-audit` checks the build script, the Dockerfile and
  this rule together.
- Nginx proxies the exact unprefixed `/creem/webhook` URI with its raw request body and
  `Creem-Signature` header. `/socket.io/` proxies polling and WebSocket Upgrade traffic
  directly to the backend. `/receipts` is the socket namespace, not the transport path.

### Billing & Checkout

Strict `VITE_BILLING_ENABLED` defaults to false. The provider makes no request while
disabled. An enabled build checks the authoritative public `/billing/config` capability;
only server-enabled billing shows purchase surfaces. Hooks guard programmatic
checkout/portal calls too. Disabled UI hides pricing/upgrade/manage actions, while current
plan and usage remain visible; quota dialogs explain the current plan without purchase
buttons. `release.json` exposes the immutable image SHA and billing flag for deployment
verification.


**useCheckout hook** (`hooks/useCheckout.ts`):
```typescript
const { loading, handleUpgrade, handleManage } = useCheckout()

// Navigate to the Creem-hosted checkout
<button onClick={() => handleUpgrade('pro')}>Upgrade to Pro</button>
```

**Flow:**
1. Call `subscriptionApi.checkout(plan, discountCode?)` → backend creates a Creem checkout; a stored promo code (`readPromoCode()`) goes along as `discountCode`
2. Backend returns `{ checkoutUrl, discountApplied }`. With a code sent and `discountApplied: false`, the stored code is forgotten and an error toast (`billing.promoNotApplied`, role `alert`) stays for 5 s before the redirect, so nobody reaches the payment page expecting a discount
3. `window.location.assign(checkoutUrl)` — the checkout replaces the tab (a popup after an await would be blocked); the button stays busy until the tab unloads
4. User pays on Creem's page; Creem returns them to `/settings?tab=subscription`
5. The plan changes when the backend receives the webhook, not on return

`handleManage` does the same with the portal link from `subscriptionApi.portal()`; its only caller
is the "payment failed" notice, where the card has to be replaced on Creem's side. A `pageshow`
listener resets the busy state when the page comes back from the back/forward cache.

**A live subscription is managed on the subscription tab, not in the portal.**
`hooks/useSubscriptionActions.ts` calls `subscriptionApi.changePlan / cancel / resume`; each
answers with the status after the change, which replaces the `["subscription","status"]` query
data, so every plan lock follows at once. `components/subscription/PlanCards.tsx` decides the
button of each plan card ("Switch to <plan>"):

- the own trial (`isTrialActive`, no live subscription): no card is "current", both paid cards read "Buy <plan>" (`billing.buyPlan`) and open the checkout, the Free card offers nothing, and the Start card notes the trial end (`trial.cardNote`). Never `changePlan`: the stored plan is still Free;
- no live subscription: a higher paid plan opens the checkout (`handleUpgrade`);
- `active` / `trialing` (`canChangePlan`): every other paid plan switches the subscription, and
  the Free card cancels it;
- `scheduled_cancel`, `past_due`, `paused`: no plan buttons. The "subscription will end" notice
  (shown for `scheduled_cancel` and `canceled`) carries "Resume subscription" while
  `canResumeSubscription`; a `canceled` subscription still on record can buy again.

"Cancel subscription" sits in the current-plan card (`canCancelSubscription`: also `past_due`).
Nothing is sent before `SubscriptionChangeConfirm` is confirmed: it says an upgrade is charged
now, a downgrade is not refunded, and a cancellation keeps the plan until the period end. A
failed attempt keeps the dialog open.

### Plan limits in the UI

Plans are stored as `free` / `pro` / `business` and **shown as Free / Start / Pro**
(`planDisplayName` in `lib/plan-catalog.ts` is the only mapping; `subscription.pro` reads "Start").
What an account may do always comes from `limits` in `GET /subscription/status`; the catalog is a
display copy for prices and comparison cards, and `e2e/locale-parity.spec.mjs` fails when the
catalog or the landing pricing cards drift from the backend `PLAN_LIMITS`.

| Piece | Role |
|---|---|
| `lib/subscriptionApi.ts` | Status types; `planAllows(status, feature)`; helpers for the recipient, preset and document-type limits |
| `hooks/usePlan.ts` | `{ limits, allows(feature), isSettled }`. **An unknown status (loading, failed or malformed: `parseSubscriptionStatus` rejects a body it does not recognise) locks nothing**; the server refuses anyway, and `UpgradeModal` then shows text without purchase buttons. Queries to plan-gated endpoints wait for `isSettled`, so a Free account whose status loaded sends no request that would be 402; if the status request itself fails, those requests are sent and refused |
| `components/subscription/PlanLock.tsx` | `PlanLockButton` and `PlanLockTile`: a locked control stays visible as a real button with a lock and a hint, and opens `UpgradeModal` |
| `hooks/usePlanLock.tsx` | `useUpgradePrompt()` opens the modal for a reason; `usePlanLockHint(reason)` |
| `components/subscription/UpgradeModal.tsx` | One modal for every limit and feature: `reason` → `subscription.reasons.<reason>.{title,description}`. Offers come from the catalog. Billing off: text and Close only; a live subscription: "Open plans", which goes to the subscription tab |
| `lib/plan-refusal.ts` | `planRefusalOf` maps a 402 (`errorCode`, `feature`) to an upgrade reason; an unknown code gives a null reason, shown as "not included in your plan" |
| `components/subscription/PlanRefusalNotice.tsx` | The inline notice a form shows after a 402, with a link to Settings → Subscription when billing is on |
| `hooks/useSubscriptionRefresh.ts` | Refetches the status on focus, visibility and back/forward restore (mounted in `Layout`), and re-checks for about 20 s when the page loads on `?tab=subscription` with billing on: the plan changes when the webhook arrives, which can lag the redirect from checkout |
| `components/subscription/PlanLimitsSummary.tsx` | The current plan's limits in Settings → Subscription |

Gated surfaces: the analytics page and its sidebar item, CSV export, the profit card, sparkline
and low-stock tile on the home page (`AnalyticsUpsell`, `AnalyticsHistoryNote` for the 90-day
window), logo, signature and stamp, numbering, presets, auto-receipt, locked templates (shown
disabled in every picker), document types in `OrderDocuments` and the order actions menu,
suppliers and the supplier select of the product form, recipients (limit pre-check and usage bar),
stock value on the products page. A document whose file the plan's limit removed (`purged`) shows
a "file removed" state without download, share or regenerate.

A 402 from the product, order or recipient form keeps the form and everything typed and shows
`PlanRefusalNotice` inline; a lock inside a form (the supplier select) is a text hint, not a button.
Forms never open the upgrade dialog themselves: their focus trap cannot hold a stacked dialog.
The template carousel owns its upgrade dialog and stops its key listener while it is open.
The hint on a locked template names the plan that really includes it (`templateIds` per plan in the
catalog, compared with the backend by `locale-parity`).

### Orders: repeat for a month

`components/orders/` holds the "Repeat for a month" flow (`POST /orders/:id/repeat`, see
business-logic.md "Repeat order"). `RepeatLastMonthButton` (Orders list header and dashboard) picks
the newest non-cancelled order of last month, else the newest one, and opens `RepeatOrderDialog`;
the order actions menu, row actions and `OrderDetails` open the same dialog for one order.
`useRepeatPreview` shows stock per line (from the product endpoint), which documents the plan
allows, what the retention cap would replace and the suggested act period (`previousMonthOf`: the
whole previous calendar month in the document time zone). `useRepeatSubmit` posts the repeat, then
the invoice, then the act, one after the other, and always lands on the new order; a document that
failed shows there with its Retry. A document the plan locks shows a "start trial" link only when
`useSubscription()` reports `trial.status === "available"`; otherwise, including while it loads,
the row shows "Upgrade to Start". Both links point to `SUBSCRIPTION_TAB_PATH`
(`/settings?tab=subscription`), where `Layout`'s `TrialBanner` offers the trial to an eligible
account. Spec: `e2e/order-repeat.spec.mjs`.

In service mode `RepeatLastMonthButton` looks only at service orders (every line `kind: service`;
mode from `useCatalogMode`, nothing is picked while the mode is unresolved), the preview ignores
service quantities (a deleted service says "service"), and a service-only order gets no waybill
emphasis (no primary/suggested waybill). The confirm-and-issue logic is shared with the service
wizard: `components/orders/issue-documents.ts` (`confirmDraft`, `issueDocuments`).

### Start trial and promo codes

`GET /subscription/status` sends the **effective** `plan` ("pro" = Start while the own 14-day
trial runs), so every lock and limit above follows the trial without change. `paidPlan` (the
stored plan) and `trial` (`{status:"active", endsAt}` / `{status:"available"}` /
`{status:"unavailable"}` / null) are parsed by `parseSubscriptionStatus`; an API that predates
them gives `paidPlan = plan` and `trial = null`, and an unknown trial state reads as null (nothing
is promised on a guess). Selling reads the stored plan: `canSellPlan` checks `paidPlan === "free"`,
so a trial account still buys through the checkout (`?checkout=` prompt, refusal "pay" link,
upgrade dialog, plan cards).

| Piece | Role |
|---|---|
| `components/subscription/TrialBanner.tsx` | Mounted in `Layout` under the offline banner. Active trial (every page): days left (plural keys `trial.active.daysLeft_*`, warning style from 3 days), the end date, the Free retention note (`trial.active.retentionNote`: after the trial each new document can remove the oldest one over the Free per-type limit, or its file) and "Buy Start" when billing is on. `available` (dashboard and settings only): "Try Start free for 14 days", no card, and a start button. `unavailable` (same pages): a plain note, no buttons. Nothing for null or an unknown status |
| `components/subscription/trial.ts` | `useStartTrial()` posts `POST /subscription/trial` and puts the answered status into `["subscription","status"]`; 409 `TRIAL_UNAVAILABLE` / `TRIAL_NOT_ELIGIBLE` toast `trial.errors.*` and reload the status, 429 shows the server's wait. `trialDaysLeft(endsAt)` counts a started day as one |
| `hooks/usePlanIntentOffer.tsx` | A stored Start intent during the trial shows `trial.intentCovered` (data-testid `plan-intent-trial`) on the dashboard instead of the offer, opens no checkout dialog and keeps the intent for after the trial. A Pro intent is still offered. A paid stored plan or a live subscription clears both the intent and the promo code |
| `components/layout/SidebarUser.tsx`, Settings → Subscription | The badge reads "Start · trial"; the current-plan card adds `trial.settingsNote` (no card, nothing charged) |
| `lib/plan-intent.ts` | Promo code: `savePromoCodeFromSearch` / `readPromoCode` / `clearPromoCode`, key `rm.promoCode`, 7 days, only codes matching `^[A-Za-z0-9_.-]{1,64}$` (the backend's `discountCode` rule); a malformed `?promo=` leaves the stored code alone. Logging out does not clear it |

While a code is stored, Settings → Subscription says it will be applied at checkout
(`billing.promoPending`). Copy lives in the top-level `trial` and `billing` locale namespaces.
Tests: `e2e/trial-banner.spec.mjs`,
the trial and promo cases in `e2e/plan-intent.spec.mjs` and `checkTrial` in `e2e/plan-gating.spec.mjs`.

**useSubscription hook** (`hooks/useSubscription.ts`):
- Fetches current plan + usage (e.g., orders count)
- Exposes: `{ status, isLoading, isError, refetch, billingEnabled }`
- Used by `SettingsPage` to show plan details + upgrade button
- Used by `OrdersPage` to enforce order limits
- `ProfilePage` reuses its error/refetch state for the subscription card's localized failure and Retry action

### Notifications: react-hot-toast

**Global Toaster** is `components/common/AppToaster.tsx`, rendered by App.tsx:
- Position: top-right on desktop; bottom-center on phones (`hooks/useIsDesktop.ts`), clear of the 56px header with Logout and of an open dialog's title and Close
- "Generating document…" goes through `showGeneratingToast()` (`lib/generating-toast.ts`) and gives way to `ReceiptProgressPanel` while the panel shows cards
- Duration: 4s (success 3s, error 7s); errors are announced as `role="alert"` (set at render time through a `ToastBar` wrapper, because react-hot-toast ignores per-type `ariaProps`)
- Styled with CSS vars for dark/light mode

**Usage:**
```typescript
import toast from 'react-hot-toast'

toast.success('Order confirmed')
toast.error('Failed to confirm order')
toast.loading('Processing...')
```

**Who toasts:** hooks and pages call `toast` (translated text, `parseApiError(error).message` for failures); services such as `OrderService` only throw, so one failure is one toast. The old `NotificationService` / `useNotifications` / `NotificationToast` trio is gone. Batch approve/delete success uses the plural keys `orders.batchApproved` / `orders.batchDeleted`.

### Styling: Tailwind CSS v4

**Setup** (`tailwind.config.js`):
- CSS variables mode (not hardcoded colors)
- Custom theme with semantic color names (surface, elevated, content, accent-base, etc.)
- Dark mode: class-based (toggle `.dark` on `<html>`)
- Typography plugin for markdown (blog posts, legal docs)

**Convention:**
- Use semantic classnames: `bg-surface`, `text-content`, `border-border`
- Avoid hardcoded hex colors in JSX
- Responsive: `lg:` breakpoint for desktop, mobile-first
- Animation: `animate-spin`, `transition-colors duration-200`

**Theme color tokens** defined in root CSS (compiled from config):
```css
:root {
  --color-surface: #ffffff;
  --color-elevated: #f5f5f5;
  /* ... */
}

html.dark {
  --color-surface: #1a1a1a;
  --color-elevated: #2a2a2a;
  /* ... */
}
```

Tailwind reads these and generates classes like `bg-[var(--color-surface)]`.

## Component Organization

### File Structure

```
components/
├── auth/              # Login, Protected routes
├── blog/              # Blog list, blog post display
├── common/            # Reusable UI (NotificationToast, badges, etc.)
├── dashboard/         # Analytics charts, widgets
├── documents/         # Documents page: filter bar, table/cards, row actions, status badge
├── landing/           # Homepage, hero, pricing
├── layout/            # Layout, Sidebar, Header
├── legal/             # LegalLayout (page chrome); the texts live in pages/legal/
├── onboarding/        # Onboarding flow
├── orders/            # Order CRUD, forms, filters, actions
├── products/          # Product CRUD
├── receipts/          # Receipt rendering, share modal, progress panel
├── recipients/        # Recipient CRUD
├── settings/          # Settings panels (receipt design, company info, etc.)
├── subscription/      # Plan cards, upgrade modal, usage bar
├── suppliers/         # Supplier CRUD
├── seo/               # SEO component wrappers
└── ui/                # Primitives (Button, Modal, DataTable, Tabs, etc.)
```

### Product form: stock edits (`components/products/ProductForm.tsx`)

Editing sends only the fields that differ from the product as loaded (`product-update.ts`
`buildProductUpdate`), so a rename is `PATCH { name }` and never carries a stale stock value. A
changed quantity is sent as `{ quantity, expectedQuantity }`, where `expectedQuantity` is the
baseline: the loaded stock, or the server's after a conflict. On 409 `PRODUCT_QUANTITY_CONFLICT`
(parsed with `lib/api-errors.ts`) the form stays open with every typed value, reloads
`GET /products/:id`, shows under the quantity field that stock is now N and the typed value was not
saved (`products.quantityConflict`, en/ru/uk), moves the baseline to N and invalidates
`["products"]`; saving again is an informed overwrite. A save with no changes just closes the form.
`productsApi.update` takes `UpdateProductRequest`: the generated `UpdateProductDto` fields with the
stock pair encoded as a union — either neither `quantity` nor `expectedQuantity`, or both.

Catalog thresholds live in `lib/product-metrics.ts` (spec: `e2e/ui-helpers.spec.mjs`): prices and
quantity above the database's int4 maximum are refused in the form (`products.priceTooHigh` /
`products.quantityTooHigh`, with the maximum) instead of showing the server's raw message;
`marginPercent` / `marginTone` give `ProductMarginBadge` and `ProductDrawer` the same colour
(>= 30% good, >= 10% fair, compared on the rounded value that is shown); low stock is
`quantity < LOW_STOCK_THRESHOLD` (10) in `ProductStockBadge` and in the dashboard's
`LowStockWidget`, which passes it to `GET /products/low-stock?threshold=`.

### Product form: similar products (`hooks/useSimilarProducts.ts`)

The create form warns about products with a similar name while the user types. The hook sends a
debounced `GET /products?search=<name>&limit=10` once the trimmed name has two characters, under
`["products", "similar", term]`, so saving a product invalidates it. It searches on the server
because `limit` is capped at 100 (`common/dto/pagination.dto.ts`): a client-side filter would see
only the newest page of the catalog. The hint is advisory, so a failed search just shows nothing.

### Recipients page: refused deletes (`pages/RecipientsPage.tsx`)

A refused delete closes the confirmation and shows `parseApiError(...).message` as a toast, so 409
`RECIPIENT_HAS_ORDERS` reads as `errors.recipientHasOrders` (en/ru/uk).

### Onboarding wizard (`components/onboarding/OnboardingModal.tsx`)

Four steps (company, template, first product, first customer); the parent keeps every step's input,
so Back/Next never lose it. Company and template call idempotent settings endpoints on each Next.
Product and customer steps keep an entity record in a ref (`onboarding-entities.ts`
`saveEntityStep`): `id` and the server's copy (`saved`) after a create, or `pending` — the exact body
and its `Idempotency-Key` (`crypto.randomUUID()`, one per create attempt) — while a create's outcome
is unknown. Revisiting a saved step sends nothing when the form still matches `saved`, otherwise a
PATCH with only the changed fields (products via `buildProductUpdate`: a changed quantity carries
`expectedQuantity`; a 409 reloads the product, keeps the input and shows `products.quantityConflict`).
A blank name never creates and never changes an existing entity.

- **Single flight:** one `inFlight` ref covers Next, Back, Skip, Finish, Retry and closing (Escape/X);
  Skip and Back are also disabled while saving, so a double click sends one request. The auth modals,
  in-place `LoginForm` and `ProfilePage` use the same synchronous `inFlight` ref.
- **Closing is not skipping:** X, Escape, the backdrop and browser Back only hide the wizard for this
  visit (`isDismissed`, no request, offered again next time); the explicit "Skip for now" is the only
  close that POSTs `onboarding-complete`. The step title is the Modal `title` (the dialog's name) and
  focus opens on the step's first field (`hooks/useFocusFirstField.ts`, skipped on touch screens).
- **Errors** keep the step and every value and show an inline alert: `parseApiError` text for a refused
  request (the next attempt sends the current form with a new key); for no response or a 502/503/504,
  `onboarding.saveUnconfirmed` with Retry, which resends the same body with the **same** key (the
  server replays the create if it happened) and then PATCHes any edits made meanwhile.
- **Completion:** Finish calls `onComplete({ draftOrderId })` only after `POST /settings/onboarding-complete`
  succeeds; on failure the modal stays open with `onboarding.finishFailed` and Retry (saved steps are
  not re-sent). A failed Skip closes the wizard for this visit with the `onboarding.skipFailed` toast
  (offered again next time). The Finish button stays "Get started"; nothing here mentions a PDF.
- **Limits:** product and recipient keys live only in memory — a reload or another tab during an unconfirmed save can
  still create a duplicate.

Onboarding accepts optional tax ID and IBAN. With a saved customer and at least one unit of the saved product, Finish creates a draft for one unit before completing setup. The order request and key survive a same-tab remount in user-scoped session storage. A definitive order refusal allows setup to finish. A successful draft opens through `/orders?view=<uuid>`. The order drawer highlights Confirm, then Generate, for the user to click.

The dashboard checklist reads company details, order count, generated documents and active share links. It disappears when all four are present. Dismissal is local to the account and browser.

Landing plan links accept `start` (Start), `pro` and `business` (Pro). A paid pricing CTA stores the internal plan for 14 days. An eligible free account sees the chosen plan first after document completion or by clicking the dashboard banner. Showing the offer, logout or a paid/live subscription clears the stored intent. A known 402 on Free offers checkout in a separate subscription-settings tab so the form stays open. The tab removes the checkout parameter and asks the user to confirm the displayed plan and monthly price before contacting checkout.

Ukrainian and Russian pricing cards show approximate hryvnia amounts alongside USD. Review the rate in `plan-catalog.ts` (41.7 UAH per USD as of 2026-12) when updating the estimate. Creem charges in USD. Public share pages link to localized registration when the owner's current plan includes attribution.

### Business mode and service-first UI

The account's **business mode** (`goods` | `service`, `GET /settings/onboarding-status` →
`businessMode`, absent = goods) is a UI preference only; see business-logic.md.

- **Hook:** `hooks/useBusinessMode.ts` — `useOnboardingStatus(revalidateOnEntry?)` (query key
  `['onboarding-status', userId]`, mode stays `undefined` until loaded), `useBusinessMode()`
  (`{ mode, isLoading, setMode }`; `setMode` is `PUT /settings/business-mode`, then updates the
  status cache and invalidates order, product, recipient and dashboard roots without refetching),
  `useModeSync()` (mounted once in the sidebar; another tab's switch is announced through
  `localStorage`) and `useProfileMatchesSession()` (a token for another account reloads the page).
- **Catalog helper:** `components/products/useCatalogMode.ts` (`useCatalogMode`,
  `useCatalogModeState`) reads the mode for the catalog/orders/onboarding components through
  `useOnboardingStatus()` (same query and cache, so one switch updates every reader). Unlike the
  hook's `mode`, a failed first load stays unresolved here (`failed` + `retry`, message
  `services.modeLoadFailed`), never goods; it reads the hook's raw `status` and `isError`.
- **Navigation (service mode):** `layout/Sidebar.tsx` renders no items until the mode is known,
  labels `/products` **Services** (`navigation.services`) and `/recipients` **Clients**
  (`navigation.clients`), and hides Suppliers. Analytics stays. `/dashboard` sends service-mode
  users to Orders (`DashboardHomePage`); shop widgets and their queries mount only in goods mode.
  Goods mode looks exactly as before.
- **Settings:** Settings → Advanced shows `settings/BusinessModeSetting.tsx` (Goods / Services
  radio; `settings.businessMode.*`). Switching converts no products. It reads the mode through
  `useCatalogModeState`: while the first status load is pending or failed both radios are
  unchecked and disabled; a failure shows `settings.businessMode.loadFailed` (`role="alert"`)
  with a `common.retry` button that refetches the status. It sits in the same bordered neutral
  panel as `SettingsLoadError` (auto-receipt, same tab).
- **Services catalog:** `/products` in service mode (`pages/ProductsPage.tsx`) lists
  `GET /products?kind=service` (goods mode lists the mixed catalog; the list's storage prefix and
  cache keys include the mode). Purchase price, margin and quantity columns are hidden; the
  plan usage bar is labelled `services.title`.
  `ProductForm` creates new items with the mode's kind; a service form has no stock, purchase cost
  or supplier fields and does not send them; kind cannot change on edit.
- **Onboarding path:** the wizard's first step asks «Послуги / Товари» (`services.choose`). Goods
  continues with the unchanged four-step wizard below. Services opens
  `onboarding/ServiceWizard.tsx`: seller details (name, tax ID, IBAN, bank, optional SWIFT;
  `ServiceFields.tsx`), client, one service (name and price, quantity 1, UAH), then a saved draft
  and a review step with one button — `services.issueBoth` («Підтвердити й створити рахунок та
  акт»), or `services.issueInvoice` when the plan locks the act (Free shows the act locked with
  an upgrade/trial action; issuance waits for resolved entitlements). It confirms the existing
  draft once and issues the invoice, then the act (`issueDocuments`), reconciling server state
  after an ambiguous answer and retrying only missing or failed documents (`ServiceDocuments.tsx`).
  Completion (`setup-session.ts::completeSetup` → `POST /settings/onboarding-complete
  {businessMode}`) is retried on its own. The wizard state survives a reload in `sessionStorage`.
  Before confirming it re-reads the draft, client and seller; a change made outside the wizard
  refreshes the review and needs a new click (`services.changedOutside`,
  `services.draftEditedElsewhere`). An unanswered create older than `REPLAY_WINDOW_MS` (20 h,
  below the server's 24 h key life) is never replayed: `StaleCreateNotice` sends the person to
  check Orders / Recipients / Products. In service mode it names the sections as the sidebar does:
  Services (`services.staleCreate.service`) and Clients (`services.staleCreate.client`, link
  `navigation.clients`). It also offers an explicit "Start new".
  The wizard form is `noValidate`: on submit, empty required fields (and a malformed client email
  or price) get an inline translated error under the field (`Input` `error` → `aria-invalid` +
  `aria-describedby`; `errors.requiredFieldMissing`, `errors.invalidEmail`,
  `products.salePriceMustBePositive` / `products.priceTooHigh`) and focus moves to the first one;
  nothing is saved. Format problems (tax ID, IBAN, VAT ID, act details) keep the step notice.
  **Step focus:** a save disables the fieldset and the loading Next button. While it runs, the
  wizard holds focus on its content wrapper (`tabIndex=-1` and `aria-busy` while busy), so focus
  never falls to `<body>`. When the step changes, `useFocusFirstField` moves focus to the new
  step's first field once the save has settled and no error or stale notice holds focus. As in
  the goods wizard, this is skipped on touch screens.
- **Specs:** `e2e/service-documents.spec.mjs` (wizard, Free lock, retries, double click, reload,
  service form, repeat, inline wizard errors, no goods request on a failed mode load, the order
  form's mode alert + Retry for goods and service accounts, wizard step focus) and
  `e2e/service-navigation.spec.mjs` (sidebar, redirect, settings switch, settings load failure).

### UI Primitives: `components/ui/`

Reusable, framework-agnostic components. `Button`, `Card`, `Input`, `Modal`, `Skeleton` and `Tabs` wrap the unstyled primitives in `components/ui/primitives/` (vendored from the former `@klukvas/flux-b2c-ui` package, with `cn()` = `clsx` + `tailwind-merge`). Edit those files directly — there is no external UI package or private registry, so `yarn install` needs no token.
- `Button.tsx` — primary, secondary, danger variants; loading state; icon support
- `Modal.tsx` — centered overlay modal (built on the vendored `Dialog`, which already moves focus in, traps Tab and restores focus; when dialogs stack, only the topmost handles Escape and Tab; it renders through a portal under `<body>`, so a dialog opened from a table cell does not inherit that cell's `text-align` or other styles)
- `ConfirmModal.tsx` — yes/no dialog (X, Escape, backdrop and Back are ignored while `isLoading`, as in `common/DeleteConfirmation`); `itemName` shows what is being deleted, `dismissLabel` renames the dismiss button
- `Drawer.tsx` — side drawer (focus trap, Escape and Back via `hooks/useFocusTrap.ts`, page scroll locked by `hooks/useBodyScrollLock.ts`, a shared counter so stacked overlays can close in any order, used by every overlay including `CreateOrderModal`, `TemplateCarouselModal` and the landing mobile menu, never `document.body.style.overflow` directly; labelled close button; `title` shows a heading, `ariaLabel` only names the dialog). The mobile sidebar (`layout/Sidebar.tsx`) is the same kind of modal below `lg` and `inert` while closed
- `DataTable.tsx` — table with sorting, selection, pagination (uses `useServerPagination`). Loading shows `itemsPerPage` skeleton rows (card skeletons on `< lg`) after 200 ms (`useDelayedFlag`; the boxes are reserved from the start so nothing jumps), and a refetch overlay after 200 ms. On `< lg`, `selectable` hands `renderCard(item, selection)` a `CardSelection`; the card draws `CardSelectCheckbox` (44 px tap box, negative margins so the card keeps its width) in its header — orders put it where the lock icon was, products before the name — and "Select all on this page" becomes a checkbox in place of the visible "Sort by" label (a full row only when there is no sort row). `ColumnDef.align: "right"` right-aligns numbers with `tabular-nums`; `isCompact` tightens cell padding; `rowLabel` names the checkboxes; `isOffline` (from `useServerPagination`, else the browser's online state) shows a `role="status"` notice with Retry. A zero-result search offers "Clear search"; an error with no rows shows only the alert card (a raw "status code" message becomes a friendly fallback). A failed load renders an alert with an optional Retry (`onRetry`, pages pass `pagination.queryResult.refetch`) and hides the "no data" empty state. While a query is in flight with no rows yet, the spinner shows instead of the "no data" empty state (so clearing a search does not flash "No suppliers yet"). `emptyAction` renders a call-to-action under the empty message (not while a search is active); `onRowClick` ignores clicks on buttons, links and inputs inside the row
- **Back closes dialogs:** `hooks/useBackClosesDialog.ts` gives every open dialog one marker history entry (a copy of `history.state`, so react-router's `idx` and the settings unsaved-draft guard see no navigation), so the browser Back button / phone back gesture closes only the topmost dialog instead of leaving the page. A normal close (X, Esc, overlay, submit) removes its own marker with `history.go(-n)`; pushes wait while such a pop is in flight. It is applied in `primitives/dialog.tsx` (so `Modal`/`ConfirmModal`), `Drawer`, `useFocusTrap` (so `ProductForm`, `SupplierForm`, `RecipientForm`, `CreateOrderModal`), `OrderDetails`, `EditOrderForm` and `TemplateCarouselModal`. A new hand-rolled overlay must call it too. Known limit: if the router navigates (e.g. a link inside a dialog) while a dialog is open, its marker is buried and one later Back is a no-op. Spec: `e2e/back-closes-modal.spec.mjs`.
- Overlays that are not built on `Dialog` (`CreateOrderModal`, `SupplierForm`, `RecipientForm`, `ProductForm`, `Drawer`) use `useFocusTrap(active, onEscape?)`: focus moves inside on open, Tab stays inside, Escape closes unless a child already handled it, focus returns to the opener. `Combobox` only swallows Escape while its list is open
- `Tabs.tsx` — tab navigation
- `Card.tsx` — card container with shadow
- `PortalDropdown.tsx` — menus. It follows the menu pattern: trigger `aria-haspopup="menu"` + `aria-expanded`, `role="menu"` / `role="menuitem"`, Arrow Up/Down, Home/End, Escape closes and returns focus to the trigger; real focus moves into the menu on open (roving over `DropdownItem`s)
- `Pagination.tsx` — page controls
- `Combobox.tsx` — searchable select
- `ThemeToggle.tsx` — dark/light switcher

### Feature Components

**Example: OrdersPage** (`pages/OrdersPage.tsx` + `components/orders/`):
- Page component handles routing + page-level state
- Calls `useOrders()` hook for business logic
- Calls `useServerPagination()` for table
- Renders sub-components:
  - `<OrdersPageHeader />` — title + action buttons
  - `<OrdersFilterBar />` — filters (status, date range, amount)
  - `<DataTable />` — results (uses column defs + sorting)
  - `<OrderRowActions />` — action menu per row (confirm, cancel, generate receipt, etc.)
  - `<CreateOrderModal />` — form to create new order
  - `<ConfirmModal />` — yes/no dialogs
  - `<ShareReceiptModal />` — modal to share receipt link

**Composition pattern:**
- Leaf components are dumb (just render props, call callbacks)
- Parent page orchestrates state + logic
- Hooks abstract away React Query + service calls

## Adding a New Page/Feature

### Recipe

1. **Create the page** at `src/pages/MyFeaturePage.tsx`:
   ```typescript
   import { useTranslation } from '../hooks/useTranslation'
   import { useMyFeature } from '../hooks/useMyFeature'
   
   export const MyFeaturePage = () => {
     const { t } = useTranslation()
     const { data, isLoading, handleAction } = useMyFeature()
     
     return (
       <div className="space-y-6">
         <h1>{t('myfeature.title')}</h1>
         {/* Render UI */}
       </div>
     )
   }
   ```

2. **Add the route** in `App.tsx`:
   ```typescript
   const MyFeaturePage = React.lazy(() =>
     import('./pages/MyFeaturePage').then((m) => ({ default: m.MyFeaturePage }))
   )
   
   <Route path="/my-feature" element={<ProtectedRoute><Layout><MyFeaturePage /></Layout></ProtectedRoute>} />
   ```

3. **Create a hook** (`hooks/useMyFeature.ts`) if you have business logic:
   ```typescript
   export const useMyFeature = () => {
     const queryClient = useQueryClient()
     
     const query = useQuery({
       queryKey: ['myfeature'],
       queryFn: () => api.getMyFeature(),
     })
     
     const mutation = useMutation({
       mutationFn: (data) => api.createMyFeature(data),
       onSuccess: () => queryClient.invalidateQueries({ queryKey: ['myfeature'] })
     })
     
     return {
       data: query.data,
       isLoading: query.isLoading,
       handleAction: (data) => mutation.mutate(data),
     }
   }
   ```

4. **Create service methods** in `services/MyFeatureService.ts` if logic is complex:
   ```typescript
   export class MyFeatureService {
     async create(data) { /* call API, handle errors, notify */ }
     async update(id, data) { /* ... */ }
   }
   export const myFeatureService = new MyFeatureService()
   ```

5. **Add UI components** in `components/myfeature/`:
   - `MyFeatureForm.tsx` — form to create/edit
   - `MyFeatureTable.tsx` — list view
   - `MyFeatureCard.tsx` — card display
   - etc.

6. **Add translations** to `locales/{en,ru,uk}/translation.json`:
   ```json
   {
     "myfeature": {
       "title": "My Feature",
       "create": "Create",
       "delete": "Delete"
     }
   }
   ```

7. **Add to navigation** (Sidebar.tsx or menu component):
   ```typescript
   { label: t('myfeature.title'), href: '/my-feature', icon: MyIcon }
   ```

### Checklist
- [ ] Page imports hook
- [ ] Hook calls service or API
- [ ] Service parses errors + notifies
- [ ] Query key invalidated on mutation
- [ ] Page + hook + service in right files
- [ ] Translations added for all user-facing strings
- [ ] Route in `App.tsx` (lazy-loaded)
- [ ] Protected route if authenticated-only
- [ ] TypeScript strict (no `any`)
- [ ] No hardcoded values (use constants, env vars, i18n)

## Key Files Summary

| File | Purpose |
|------|---------|
| `src/main.tsx` | App entry, loads i18n, mounts the error boundary |
| `src/components/common/AppErrorBoundary.tsx` | Chunk-load recovery and render-failure fallback |
| `src/App.tsx` | Providers, routing, React Query config |
| `src/lib/api.ts` | Axios instance, request/response interceptors, all API methods |
| `src/lib/api-errors.ts` | Error parsing, error code enum, friendly messages |
| `src/contexts/AuthContext.tsx` | Login/logout, token storage, user profile |
| `src/contexts/ThemeContext.tsx` | Dark/light mode toggle + persistence |
| `src/providers/BillingProvider.tsx` | Billing capability flag (`useBilling`) |
| `src/hooks/useOrders.ts` | Orders CRUD + mutations + UI state example |
| `src/hooks/useServerPagination.ts` | Table pagination, sorting, filtering |
| `src/hooks/useSimilarProducts.ts` | Debounced server search behind the product form's similar-name hint |
| `src/hooks/useCheckout.ts` | Creem checkout and portal redirects |
| `src/hooks/useSubscriptionActions.ts` | In-app plan change, cancellation and resume of a live subscription |
| `src/hooks/useSubscription.ts` | Current plan + usage limits |
| `src/hooks/useReceiptSocket.ts` | WebSocket connection for receipt progress |
| `src/services/OrderService.ts` | Business logic, error handling, notifications |
| `src/lib/i18n.ts` | i18next config + language detection |
| `src/prerender/routes.tsx` | Routes that are also built as static HTML (landing, legal, blog and tool pages) |
| `prerender.mjs` + `src/prerender/render.tsx` | Build step that writes those pages into `dist/` |
| `src/prerender/document.ts` | Composition of a prerendered HTML file from the built index.html |
| `src/components/layout/Layout.tsx` | Sidebar, header, receipt progress panel |
| `src/components/auth/ProtectedRoute.tsx` | Auth guard for routes |
| `src/pages/OrdersPage.tsx` | Example CRUD page (fetch, filter, create, edit, delete) |

## Testing Strategy

**Unit tests** (Vitest):
- Service methods (`OrderService.confirmOrder()` mocks API)
- Utility functions (`formatCurrency()`, `parseApiError()`)

**Component tests** (React Testing Library):
- Forms (rendering, validation, submit)
- Tables (sorting, pagination, selection)
- Modals (open/close, form submission)

**E2E tests** (Playwright):
- Login → create order → confirm → generate receipt
- Upgrade subscription → checkout
- See `e2e/` folder or the `e2e-runner` agent

Don't test framework wiring (React Router, hooks internals) — test behavior.

## Common Gotchas

1. **Token refresh logic** — already baked into Axios interceptor. Don't add your own refresh logic, and don't clear `auth_token`/`refresh_token` on an API error elsewhere — another tab may have just rotated them.
2. **Query key consistency** — always invalidate the same key after mutations (e.g., `['orders']` after `deleteOrder`).
3. **Image/asset paths** — public assets in `frontend/public/` (referenced as `/logo-icon.svg`).
4. **Env vars** — prefix public client settings with `VITE_` for Vite to expose them. Check `frontend/env.example`; never put backend secrets in Vite settings.
5. **localStorage keys** — `auth_token`, `refresh_token`, `theme`, and per-table settings (e.g., `orders_itemsPerPage`).
6. **i18n key fallback** — if key not in translation, falls back to English. Make sure all strings are in `en/translation.json` first.
7. **Lazy loading** — pages imported with `React.lazy()` to reduce bundle. Don't use dynamic imports for components not at route level.
8. **No console.log in production** — hook flags it; use proper logger or remove before committing.

## Related Documentation

- [`docs/context/backend-patterns.md`](../backend-patterns.md) — API patterns, auth, error codes
- [`docs/context/business-logic.md`](../business-logic.md) — Order lifecycle, receipts, billing
- [`docs/context/api-reference.md`](../api-reference.md) — Endpoint specs, request/response shapes

## Stack Versions

```json
{
  "react": "^19.1.1",
  "react-router-dom": "^7.8.2",
  "@tanstack/react-query": "^5.86.0",
  "axios": "^1.11.0",
  "i18next": "^25.6.0",
  "tailwindcss": "^4.1.12",
  "socket.io-client": "^4.8.3",
  "lucide-react": "^0.542.0",
  "typescript": "~5.8.3"
}
```

---

**Remember:** The frontend is a thin client. Business logic lives in services + backend. Hooks orchestrate React Query. Contexts hold session state. Components render. Start with the services/hooks layer, not the UI.

## Document configuration and shared draft

`useDocumentDraft` reads `GET /settings/document-config` through Axios/React Query and owns the complete unsaved configuration, base revision, staged logo, and preview request version. `SettingsPage` has one **Documents** tab (plus Subscription and Advanced), rendered by `DocumentsTab` as three sub-tabs; the old `?tab=company|receipt|language` links map to its Company details and Design sub-tabs (`LEGACY_TAB_ALIASES`). Company details shows the editor's business group, with `CompanyRequisitesCard` passed in as `companyRequisites` and rendered between the business and customer cards, then `SignoffSettings` (its "design does not add the signature" warning links to Design); Design shows the other editor groups; Numbering holds `DocumentNumberingSettings`, whose rows save on their own. One Save bar (`useDocumentsSave` → `DocumentEditor`'s `saveTarget`) saves the design draft (`PUT /settings/document-config`) and then the requisites (`POST /settings/company-info`); the requisites are validated first, and a refused requisite switches to Company details so its error is in view. Discard resets both. On Numbering the editor is not rendered; `PendingSectionsBar` names the sub-tabs with unsaved edits (`document.unsavedOnOtherSections`), links to them and offers a secondary (outline) Save, so it does not compete with the rows' own Save buttons. On the settings page the saved-sets group notes that a set also carries the company and customer fields (`document.presetsIncludeCompany`). The page stays mounted across tab switches so the draft survives. All tab lists (settings tabs, documents sub-tabs, `ui/primitives/tabs`) move with `lib/tab-keys.ts::tabAfterKey`. The Advanced tab renders `AutoReceiptSetting`: a switch backed by `useAutoReceiptSetting` / `useUpdateAutoReceiptSetting` (query key `['settings', 'auto-receipt']`, `GET`/`POST /settings/auto-receipt`). When on, the backend queues a receipt on single and bulk order confirmation, so `useOrders` invalidates `['receipts']` as well as `['orders']` after confirm and batch-approve. Before confirming with the flag on, `useOrders` asks `GET /receipts/retention` and shows the eviction notice (`orders.receiptLimitNotice`) with the backend's `limit` when `count + newReceipts > limit`; the cap number is not duplicated on the client. `DocumentEditor` uses the existing semantic colors, typography, cards and template carousel. While the configuration loads, the page shows `DocumentEditorSkeleton` after 200 ms (only the current sub-tab's groups; the design groups are sized between a sparse and a filled-in account, the business card with its bank details folded, so nothing above the fold jumps when it lands; spec `e2e/document-form.spec.mjs`); the per-document dialog keeps a plain "Loading" line. Subscription and interface language remain independent of the saved document configuration.

**One page, plain sections.** `DocumentEditor` stacks cards, each with one line on what it changes on the PDF: `DocumentCompanySection` (Your business: fields with a per-field *Show on document* switch, tax and bank details folded; Customer details: three switches), `DocumentTemplateSection` (template select plus a button for the visual previews, automatic/custom title) and `DocumentBrandSection` (accent colour, logo with thumbnail, logo size and position folded, *Reset the look*; both in `DocumentLookSections.tsx`), `DocumentTextSection` (closing lines; payment and delivery terms, folded into a closed group when the template prints none), `DocumentFormatSection` (document language buttons, one **Region** that sets number and date style (each option is named by a sample such as "1 234,56 грн · 25.10.2026, 15:30", not by a country; the *Number format* fine-tune options are named by their sample too, while *Date language* keeps language names because it picks the month names), a live example, the individual fields under *Fine-tune*; the time zone is a text field with a datalist), `DocumentPresets` ("Saved sets of settings", a closed `Disclosure`). Shared pieces: `ui/Disclosure` (native `<details>`) and `settings/document-ui.tsx` (`DocumentSection`, `LabelledField`, `CheckField`, `FieldHint`). Copy avoids draft/retained/slot/IANA wording; every string lives under `document.*` in en/ru/uk. `CustomizeDocumentModal` renders the same editor with `documentOnly`, which switches `DocumentLayoutContext` to `"dialog"`: the groups become accordions in the order that matters for one order (template and title, language and formats, texts, colour and logo, business and customer details, saved sets), all closed at first with only the PDF preview open (`DocumentPreviewPanel defaultOpen`, on a phone too), under a line naming the order and a sentence that only this document changes; the replace and rebuild-an-older-document cases are plain-language warnings. The action bar stacks on a phone.

One **Save changes / Discard changes** bar covers all document fields and logo replacement/removal. Changes do not upload logos until an explicit save/generation/preset action. *Reset the look* only changes the draft (title, colour, closing lines, logo layout, what is shown); company values, asset reference, template and logo file stay.

The server owns template capabilities, returned by `/settings/templates`. When the chosen template cannot show a field, the card says so ("The “X” template does not show this. What you enter is kept."). Accent applies only to templates that support it; terms only to Proforma. Logo alignment stays inside the real template slot.

**Preview.** `DocumentPreviewPanel` posts the complete unsaved multipart draft to `/receipts/preview` and displays actual PDF bytes. `useAutoPreview` re-renders it shortly after the last change (2 s quiet, at least 4 s between runs, never two at once, skipped while a custom title is empty or after a failed render until the next edit), because a render is a real PDF on the server and the API allows 30 a minute; a 429 sets `previewPaused` with a message and **Update now**. Preview problems are `previewError` in the panel, not the page-wide `error`. On a phone the panel comes first and collapsed, and renders only once opened. On `SettingsPage` the editor stays mounted behind the Subscription and Advanced tabs, so it gets `isVisible={activeTab === "documents"}` and renders nothing while hidden. Draft changes mark it stale. AbortController, request sequence and draft version guard late responses; old blob URLs are revoked. Navigation links, indexed browser Back/Forward and browser unload warn about unsaved changes; cancelling Back/Forward restores the current route and draft. The guard is `hooks/useUnsavedChangesGuard.ts` (`useUnsavedChangesGuard(isDirty, confirmKey)`, translated question): the design draft (`document.discardConfirm`), the requisites draft (`useRequisitesDraft`) and every `NumberingRow` use it; one set of listeners serves all dirty forms, so leaving asks once (`common.discardUnsavedChanges` when several kinds are unsaved). Opening the PDF in a new tab keeps the draft. Headless Chrome may show a dark native PDF iframe; verification uses valid PDF bytes/text and the *Open the preview in a new tab* link, and does not treat that screenshot as proof of native viewer rendering.

Named presets have explicit Use preset, Save as preset, Update preset and Delete actions. Selecting a preset alone changes neither draft nor defaults. Using one copies it into the draft; only Save changes applies account defaults. The number of presets depends on the plan (`limits.maxPresets`: 0, 3 or 20); names and revisions are validated by the server.

The Orders action menu opens `CustomizeDocumentModal`, using the same editor with **This document only** scope. Generation sends a complete config and optional staged logo without saving defaults. Existing generated documents use explicit `replace`, expected active revision and a share-link replacement warning. Legacy reconstruction requires confirmation. Replacement status is separate from the active generated receipt; order polling recognizes it.

`PublicReceiptPage` uses the frozen visible projection and formatting preferences. Its labels come from the `publicReceipt.*` keys and read in the seller's `documentLanguage` (`i18n.getFixedT`), not the visitor's interface language; `<html lang>` follows it while the page is open. The not-found state uses the visitor's language. Delivery omits money. Without stored formatting it formats with `lib/public-receipt-format.ts::defaultFormattingFor(language)` (the language's locale, currency symbol, medium date, Europe/Kyiv), so no raw ISO date or bare number appears; a number starting with a letter (a prefix) is shown without "#"; the title is the server's `title` when sent, else the account's custom title for a waybill, else the type's name (`receipt.document_type`). Legacy documents without metadata offer their existing PDF without inventing historical company/recipient values.

Current verification: `frontend/e2e/template-features.cjs` drives the real SettingsPage and order action/editor, Axios and Query against `backend/test/serve-template-features.ts`. It uses production Nest services/HTML/Chrome with explicitly synthetic DB/storage, and runs in CI as `browser-documents`; the other browser specs (`node frontend/e2e/run.mjs`) run as `browser-regression`. See `frontend/e2e/README.md`. The earlier settings-regressions fixture/suite retains its pre-unified-save contract; it no longer matches the current SettingsPage and is not run in CI.

Closing Orders customization through Escape, Close or successful generation/retry restores focus to the surviving More actions button. Cancelling unsaved-draft confirmation leaves focus trapped inside the open editor.

## Seller and buyer requisites

`CompanyRequisitesCard` («Tax, bank and signatory», Settings > Documents > Company details, right under the editor's business card; not in the per-document modal) edits tax-number kind, legal form, bank, VAT payer (tri-state), VAT number (ІПН, 10/12 digits), signatory name and position and the default payment term (1–365 days). Its draft is `hooks/useRequisitesDraft.ts` and it has no button of its own: the page's Save bar sends `POST /settings/company-info` with only those keys (`updateFromForm` in `lib/company-requisites-form.ts`), so it never collides with the design draft's revision. The request body is typed by hand (`CompanyInfoUpdate` in `lib/api.ts`; the OpenAPI document does not describe it). Server validation errors are pinned to the field through `validationField`. The company IBAN / tax-id inputs live in the draft form (the tax id is labelled «ЄДРПОУ / РНОКПП», `settings.companyTaxId`; the VAT number ІПН is the separate requisites field); `CompanyFieldNote` warns (never blocks) when the IBAN is not a Ukrainian one or the tax id is not 8/10 digits. The tax-number kind is checked against the tax id as typed in the draft, not the saved one. Saving the draft invalidates `['companyInfo']`.

**Act completion text:** the act form (`ActDetailsFields`, `ActForm.completionText`) has a textarea «Completion statement» (≤300, `MAX_ACT_COMPLETION_TEXT_LENGTH` mirrors the backend constant) with a trimmed-length counter. Its placeholder and its hint (visible text, `documents.completionTextStandardHint` / `CustomHint` with `{{text}}`, so the phrase does not vanish on the first keystroke) give the standard sentence in the *document* language (`useReceiptDesignSettings().templateLanguage`, key `documents.actCompletionStandard`, mirror of the backend `labels.actStatement`); empty or blank means the field is not sent (`details.completionText` omitted), and a «Use the standard text» button clears it. A server 400 on `details.completionText` is shown under the field. Spec: `e2e/documents-orders.spec.mjs`.

**Check digit hint:** `lib/tax-id-checksum.ts` (`taxIdChecksumStatus(value, pickedKind?)`: `true` / `false` / `null` when there is nothing to judge) verifies the ЄДРПОУ check digit (weights 1..7, 7,1..6 for codes in 30 000 000..60 000 000 exclusive, repeated with every weight +2 when the remainder is 10, `0` if it is 10 again) and the РНОКПП one (weights -1,5,7,9,4,6,10,5,7, mod 11 mod 10). It is separate from `lib/ua-requisites.ts`, which is a verbatim copy of the backend util and must stay so. `components/settings/TaxIdChecksumHint.tsx` renders `settings.requisites.taxIdChecksumNote` as a non-blocking `role="status"` line; it is wired into `CompanyFieldNote` (`companyTaxId`, only when the format is already fine) and under the tax-id input of `RecipientRequisitesFields` (not shown while the blocking format error is). The older free-text `companyTaxId` input of `CompanyInfoCustomizer` has no hint. Spec: `e2e/tax-id-checksum.spec.mjs`.

**Style names:** the backend sends each template's `name`; `lib/template-name.ts::templateDisplayName(t, template)` replaces it by an i18n string for `delivery` (`settings.templateNames.delivery`: «Доставка» / «Доставка» / "Shipping note", matching its PDF title) and `corporate` (`settings.templateNames.corporate`: "Corporate" in every language, since the style also carries acts, packing lists, quotations and return notes, not only invoices). It is applied in the template selector and carousel, onboarding template step, the document editor and `CreateDocumentModal` design pickers and the signoff style warning. The identifier and API values are unchanged. `TemplateSelector`'s `AUTOMATIC_TITLES` (the printed title it puts in the cache after a style change, when the account has no custom title) mirrors the backend's `translations/defaults.ts`: standard «Видаткова накладна» / «Расходная накладная» / "Delivery note", delivery «Накладна на відвантаження» / «Отгрузочная накладная» / "Shipping note", proforma unchanged.

`RecipientForm` has a collapsible "Requisites for documents" block (`RecipientRequisitesFields`): legal name, tax id + kind, IBAN, bank, legal address. Validation uses `lib/ua-requisites.ts` (copy of the backend util); an IBAN of the right shape (UA + 27 digits) whose check digits fail shows `recipients.requisites.errors.ibanChecksum` ("check it for a typo"), any other bad IBAN `errors.iban`; create sends filled fields, update only changed ones (`lib/recipient-requisites.ts`), `null` clears. The tax-id kind always follows the number's length on the server (and the DB check requires both or neither), so the kind select is only a consistency check; the form starts on "by length" and there is nothing to reset. `ReceiptService` toasts and the printer prompt use `receipts.*` keys.


## Audit regression safeguards

`NumberingRow` disables its complete fieldset while a save is pending, so the response cannot erase a newer edit. The Save button remains outside that fieldset. Success applies the server response; refusal preserves the draft and enables editing again. Keyboard submission returns focus to the original field after success, or to the refused field after an error; clicking Save keeps focus on the button. The browser regression covers delayed success/refusal and subsequent saves.

`HomePage` passes the current interface language to `SEO`, including after a language change, so the HTML language and Open Graph locale match the page. `LandingShell` ignores malformed URL fragments instead of throwing during anchor navigation, and its brand link has an explicit accessible name on mobile.

`public-report-regressions` and `dashboard-profile-regressions` in the browser runner protect these public-page fixes, long-word and identity-card wrapping, and the latest product/order currency labels. Latest dashboard amounts pass the record currency to `formatCurrency`; no currency conversion is performed. The current backend accepts only UAH: USD/EUR regression rows are defensive mock fixtures, not evidence of supported backend currencies.

Linked `StatCard` counters use a local inline-size container query: the decorative icon and its gap appear only when the card content is at least 10rem wide. This preserves the 102px counter/skeleton height in narrow four-column layouts with a sidebar as well as on phones; wider cards retain their icons. Cards without a link (the financial summary and its skeleton) follow the viewport instead: below 360px the icon sits above the label.

`EntityStatCardSkeleton` uses the same 10rem card-content container threshold as the loaded linked counters. On narrow cards it omits the decorative icon and gap and bounds the placeholder widths to the available space. Held-list browser checks assert both loading and loaded width containment and unchanged 102px card heights at 320/375/1024/1280/1440px in en/ru/uk.


The follow-up design audit fixes are covered by `e2e/design-audit-fixes.spec.mjs` at 320/375/1440px. Create-order line items stack product information above quantity controls on phones; Edit Order retains its separate wrapping form. Long entity identities can shrink inside drawers and mobile recipient/supplier cards, keeping their action menus reachable. Public document titles wrap even without word breaks and reserve space for Download PDF. Profile edit/password actions stack on phones; a failed subscription status shows the shared localized error and Retry, reusing `useSubscription`'s `isError`/`refetch`. Order selection/bulk confirmation and product deletion counts use i18next plural forms in en/ru/uk; the numbering prefix hint describes the automatic hyphen while retaining the separate trailing-space explanation. The browser checks use synthetic API responses only.
