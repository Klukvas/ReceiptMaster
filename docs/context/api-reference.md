# API Reference

**Last Updated:** 2026-12-30

**Total Endpoints:** 126 HTTP operations across 22 controllers; 125 operations on 96 paths are in the OpenAPI contract (the signed Creem webhook is excluded from Swagger). This reference covers all controllers exhaustively.

ReceiptMaster API follows REST conventions. All endpoints require JWT authentication (Bearer token) unless noted otherwise. The document generator at `POST /public/tools/documents` accepts anonymous requests.

**Revoked access tokens.** Every access token carries a `tv` claim, the account's
`users.token_version` when it was signed. Logout and a password change add 1 to it, so every
access token signed before stops working at once, not when it expires. Such a token gets the
same `401 { error: "Unauthorized access", errorCode: "UNAUTHORIZED" }` as an invalid or expired
one, and the client refreshes as it would on expiry. Tokens without the claim (signed before
this release) count as version 0. The receipts WebSocket (`/receipts` namespace) applies the
same check when a client connects and disconnects a revoked token.

**Base URL:** `http://localhost:3000/api/v1` (in development; configure via `API_PREFIX` env var)

**API Docs:** `{BASE_URL}/docs` (interactive Swagger UI)

**Contract:** `backend/openapi.json` is generated from the controllers (`yarn openapi:export` in `backend/`; paths there have no `API_PREFIX`). CI's `contract-test` job fails when the committed file differs from the code or a routed handler is undocumented, then generates the frontend types from it and type-checks the frontend. Zod-validated bodies, the JSON/multipart document draft envelope, success bodies and `{ error, errorCode }` failures are documented for the document-config, preset, preview and receipt create/regenerate routes; receipt list/get/void/share/revoke document their projected bodies. POST handlers without `@HttpCode` answer 201 (Nest's default) and are documented that way; the Telegram and Creem webhooks and the public document generator set 200 explicitly. These 13 routes were missing from the contract until 2026-10-29: `GET /products/stock-value`, `GET`/`POST /settings/auto-receipt`, `POST /settings/footer`, `GET`/`PUT /settings/document-config`, `GET`/`POST /settings/document-presets`, `GET`/`PUT`/`DELETE /settings/document-presets/:id`, `POST /receipts/preview`, `GET /billing/config`. The Telegram webhook (`tg/webhook`) stays documented as a regular operation.

---

## Authentication

### Register User

**POST** `/auth/register` (no auth required)

Creates a new user account.

| Field | Type | Required | Notes |
|-------|------|----------|-------|
| email | string | yes | Must be unique. Trimmed and lowercased before validation, so `A@x.com` and `a@x.com` are one account; login accepts any casing (also for older accounts stored with capitals). The same applies to `POST /auth/login` and profile email updates |
| password | string | yes | Min 8 characters (`MIN_PASSWORD_LENGTH`, `users/dto/password-policy.ts`), at most 72 bytes in UTF-8 (`MAX_PASSWORD_BYTES`, `@MaxPasswordBytes()`: bcrypt hashes only the first 72 bytes; a Cyrillic letter is 2 bytes, so 36 Cyrillic letters fit and 37 do not). Login still accepts shorter input so accounts created under the old minimum of 6 can sign in; changing a password requires 8+ for the new one only |
| locale | `"uk"` \| `"ru"` \| `"en"` | no | Language of the welcome email; English when absent. Any other value is a 400 |
| attribution | object | no | Internal first-touch metadata, intentionally hidden from public Swagger/OpenAPI docs. Dormant by default. The server ignores it unless `ATTRIBUTION_ENABLED=true`. |

All fields inside `attribution` are optional strings.

| Fields | Maximum length | Format |
|--------|----------------|--------|
| `utmSource`, `utmMedium`, `utmCampaign`, `utmContent`, `utmTerm`, `ref` | 128 each | Campaign tags or referral code |
| `referrerOrigin` | 255 | Canonical HTTP(S) origin only, e.g. `https://example.org`. No credentials, trailing slash, path, query or fragment |
| `landingPath` | 512 | Path starting with a single `/`, without a backslash, query or fragment |

The server drops invalid or unknown attribution fields individually, including blank,
overlong and non-string values and strings containing control characters. It ignores
a malformed or empty attribution object. Bad attribution alone never rejects a signup.
Attribution is masked in audit bodies and omitted from account responses.

**Response** (201):
```typescript
{
  user: { id, email, createdAt },
  access_token: string,
  refresh_token: string,
  expires_in: number
}
```

After the account is committed, registration grants the own 14-day Start trial (see
*Start Trial*): the response waits for the grant, so the first `GET /subscription/status`
already shows `trial.status = "active"`. A refusal (kill switch, daily cap, 3 trials from this IP
in 24 h, a grant lock busy for over 2 s) or a failure is logged with the user id only and the
account starts on Free; the response is the same 201 either way. With Redis down the
registration grant skips the per-IP cap (logged); only the daily cap applies.

**Errors:**
- 409 `USER_ALREADY_EXISTS` — Email already registered; also the answer when two registrations race and the unique email index rejects the loser's insert (never a 500)
- 400 `VALIDATION_ERROR` — Invalid input
- 429 `RATE_LIMITED` — more than 5 registrations in 60 s from this client IP (with `retryAfterSeconds`)

After the account is committed, a welcome email is queued without being awaited: the 201 never waits for it and never fails with it. While email is dormant (no provider key) nothing is sent. See `business-logic.md` → Transactional email.

---

### Login

**POST** `/auth/login` (no auth required)

Authenticates user and returns tokens. Rate-limited to 5 attempts per 60 seconds.

| Field | Type | Required |
|-------|------|----------|
| email | string | yes |
| password | string | yes |

**Response** (201):
```typescript
{
  user: { id, email, createdAt },
  access_token: string,
  refresh_token: string,
  expires_in: number
}
```

**Errors:**
- 401 `INVALID_CREDENTIALS` — Wrong email or password
- 429 `RATE_LIMITED` — more than 5 attempts in 60 s from this client IP; `{ error, errorCode: "RATE_LIMITED", retryAfterSeconds }` plus `Retry-After`

---

### Refresh Token

**POST** `/auth/refresh` (no auth required)

Issues a new access token using a valid stored opaque refresh token. `refresh_token` must be a
string of exactly 128 lowercase hexadecimal characters; malformed bodies return 400 before token
lookup, and invalid/expired tokens return 401. Logout uses the same validated request body.

A refresh token is **single use**. Redeeming it and storing its successor commit together: of
concurrent requests with the same token exactly one gets 201 and the others get the same 401
`UNAUTHORIZED` body as an unknown token; if storing the successor fails, nothing is redeemed and
the old token still works. An expired token is rejected and left as it is, and so is the token of
a deactivated user (`isActive = false`).

**Reuse detection.** Every successor belongs to the rotation family its login started. A redeemed
token presented again within 30 s of its redemption is treated as a lost race between tabs (or a
retry) and only gets the 401; presented later, the 401 also revokes every live token of that family
(the session that kept rotating has to log in again; other logins of the user are unaffected).

Throttled to 20 requests per 60 s per client IP (429). Tokens issued from this release on are
stored as SHA-256 only; tokens issued earlier keep their stored plaintext until they expire (30 days).

**Request Body:**
```typescript
{ refresh_token: string }
```

**Response** (201):
```typescript
{
  access_token: string,
  refresh_token: string,
  user: { id: string; email: string }
}
```

**Errors:**
- 400 — Malformed/missing refresh token
- 401 `UNAUTHORIZED` — Unknown, expired, already redeemed or replayed refresh token, or inactive user
- 429 `RATE_LIMITED` — More than 20 refreshes in 60 s from this client IP (with `retryAfterSeconds`)

---

### Logout

**POST** `/auth/logout` (requires auth)

Revokes the refresh token. A logged-out token presented later gets a plain 401; only a token that
a refresh already redeemed counts as a replay. Only a token of the signed-in user is revoked: a
token of another account (or an unknown one) gets the same 201 and is left untouched, so the
answer reveals nothing about whose token it is.

Also bumps the user's token version (in the same transaction, users row first), so every access
token of the user stops working, on every device. Other devices keep their refresh tokens: their
next request gets a 401, they refresh and continue without signing in again.

**Response** (201):
```typescript
{ message: "Logged out successfully" }
```

---

### Get Current User Profile

**GET** `/auth/profile` (requires auth)

Returns authenticated user profile without password field.

**Response** (200):
```typescript
{
  id: string,
  email: string,
  isActive: boolean,
  createdAt: Date,
  updatedAt: Date,
  googleLinked: boolean,  // a Google account is connected (the Google subject id itself is never returned)
  hasPassword: boolean    // false for an account created through Google until a password reset sets one
  // password field excluded
}
```

**Errors:**
- 401 `UNAUTHORIZED` — Missing, invalid or expired JWT, or one revoked by a logout or a password change (stale `tv`)

---

### Update User Profile

**PATCH** `/auth/profile` (requires auth)

Updates the account email.

**Request Body:**
```typescript
{
  email: string,            // trimmed and lowercased before validation
  currentPassword?: string  // required when email names another mailbox than the current one
}
```

Changing the email to another mailbox requires `currentPassword`; keeping it (in any casing) does not, and then `currentPassword` is ignored. The password is checked before the duplicate-email check, so that check cannot be used to probe addresses without the password.

**Response** (200): User object (without password)

**Errors:**
- 400 `VALIDATION_ERROR` — `currentPassword` missing for an email change (field `currentPassword`, "Current password is required to change the email"), or wrong ("Current password is incorrect", the same text as in change-password); or a malformed email
- 400 `PASSWORD_NOT_SET` — an email change on an account without a password of its own (created through Google, `hasPassword: false`); checked before `currentPassword`
- 401 `UNAUTHORIZED` — Invalid JWT
- 409 `USER_ALREADY_EXISTS` — another account uses this email

---

### Change Password

**POST** `/auth/change-password` (requires auth)

Changes authenticated user's password and, in the same transaction, bumps the token version (every
access token issued before stops working, the caller's too) and revokes all of the user's refresh
tokens — including the successor of a refresh that is committing at the same moment. It then
issues a new pair for the calling session (a new rotation family, stored after the revocation)
and returns it, so the caller stays signed in while every other session is signed out. The
client must store the returned pair the way it stores a login's.

**Request Body:**
```typescript
{
  currentPassword: string,
  newPassword: string,       // at least 8 characters, at most 72 bytes in UTF-8 (bcrypt hashes only the first 72 bytes)
  confirmPassword: string
}
```

**Response** (201) — `ChangePasswordResponseDto`, the login shape plus `message`:
```typescript
{
  message: "Password changed successfully",
  access_token: string,   // signed with the new token version
  refresh_token: string,  // 128 hex characters, single use like any refresh token
  user: { id: string; email: string }
}
```

**Errors:**
- 400 `VALIDATION_ERROR` — with an English detail: "New password and confirmation do not match", "Current password is incorrect" (field `currentPassword`) or "New password must be different from the current one"
- 400 `PASSWORD_NOT_SET` — "This account has no password yet. Set one with a password reset first." The account was created through Google (`hasPassword: false`)
- 400 (global validation pipe) — `newPassword` shorter than 8 characters, or longer than 72 bytes in UTF-8 ("Password must be at most 72 bytes in UTF-8 (…)"; the same rule and message apply to `password` at registration)
- 401 `UNAUTHORIZED` — Invalid JWT

---

### Request Password Reset

**POST** `/auth/password-reset/request` (no auth required)

Emails a reset link to the address if it has an active account. Controller: `users/password-reset.controller.ts`. The body must be sent as `application/json` (see Errors).

| Field  | Type                       | Required | Notes                                                         |
| ------ | -------------------------- | -------- | ------------------------------------------------------------- |
| email  | string                     | yes      | Trimmed and lowercased; valid address, at most 254 characters |
| locale | `"uk"` \| `"ru"` \| `"en"` | no       | Language of the email; English when absent                    |

**Response** (202), always the same body — whether or not the address has an active account, email is configured, or a request limit below is reached:

```typescript
{
  message: "If an account with this email exists, we have sent it a link to reset the password.";
}
```

The link is `{FRONTEND_URL}/reset-password#token=<token>`, valid for 30 minutes, works once; several links can be valid at the same time. While email is dormant no link is stored and nothing is sent. Storing the link, rendering and sending the email all happen after the response, so a known and an unknown address take the same time to answer. Throttled to 5 requests per 60 s per client IP (429). Beyond that, three daily-budget limits make a request a silent no-op with the same 202: 3 per address per hour, 5 per address per 24 hours, 20 per client IP per 24 hours (the IP is `req.ip` behind the trusted proxy, as the throttler sees it, else the socket peer; an IPv4-mapped IPv6 address counts as its IPv4 address and any other IPv6 address by its /64 prefix; a request with no address at all is held only to the per-address limits). Every request counts against all of them, refused ones included, and a refused request still looks the account up, so it answers in the same time.

**Errors:**

- 400 (global validation pipe) — email missing, invalid or longer than 254 characters, or `locale` not one of `uk`, `ru`, `en`
- 415 `UNSUPPORTED_MEDIA_TYPE` — "Content-Type must be application/json"
- 429 `RATE_LIMITED` — more than 5 requests in 60 s from this client IP (with `retryAfterSeconds`)

---

### Confirm Password Reset

**POST** `/auth/password-reset/confirm` (no auth required)

Consumes the link, sets the new password and ends every session of the account: the token version is bumped (every access token stops working) and all refresh tokens are revoked, in one transaction. Issues no tokens; the user signs in with the new password. Writes an audit row `PASSWORD_RESET` with the user id.

| Field    | Type   | Required | Notes                                                                        |
| -------- | ------ | -------- | ---------------------------------------------------------------------------- |
| token    | string | yes      | From the `#token=` fragment of the link: 43 base64url characters             |
| password | string | yes      | At least 8 characters, at most 72 bytes in UTF-8 (same rule as registration) |

**Response** (200):

```typescript
{
  message: "Your password has been changed. Sign in with the new password.";
}
```

Throttled to 10 attempts per 60 s per client IP.

**Errors:**

- 400 `PASSWORD_RESET_TOKEN_INVALID` — "This password reset link is invalid or has expired. Request a new one." One answer for an expired, used, unknown or forged link, a link superseded because the password or email changed since it was issued, and an inactive account. A malformed body (token not 43 base64url characters, password too short or over 72 bytes) is a global-validation-pipe 400 instead
- 415 `UNSUPPORTED_MEDIA_TYPE` — "Content-Type must be application/json"
- 429 `RATE_LIMITED` — more than 10 attempts in 60 s from this client IP (with `retryAfterSeconds`)
- 503 `PASSWORD_RESET_UNAVAILABLE` — "Password reset is temporarily unavailable. Try again in a few minutes." The link store (Redis) is unreachable; nothing was changed and the link was not consumed

Both reset routes answer 400 and not 401 for a bad link on purpose: the client's refresh interceptor must not run.

---

### Sign in with Google

Controller: `users/google/google-auth.controller.ts`. Authorization code flow with PKCE,
`prompt=select_account`. **Dormant:** every route below answers 404, like an unknown route,
until `GOOGLE_OAUTH_CLIENT_ID` and `GOOGLE_OAUTH_CLIENT_SECRET` are both set (`GET /public-config`
then reports `googleSignIn: true`). That guard runs before the per-IP throttle. The redirect URI
is `{FRONTEND_URL}/api/v1/auth/google/callback`, built from configuration, never from request
headers.

**Binding cookie.** `/start` and `/link` set an HttpOnly, Secure, SameSite=Lax cookie scoped to
`/api/v1/auth/google` holding a random value; the sign-in state in Redis (10 minutes) stores only
its hash with the PKCE verifier, nonce, intent and, for a link, the user id. `/callback` checks it
and replaces it with a new value bound to the one-time code; `/exchange` checks that one and clears
it. State and one-time code are single use and spent by any attempt, refused ones included.
Redirects that carry a code or state send `Cache-Control: no-store` and `Referrer-Policy: no-referrer`.
The audit log masks `code` and `state`, and never logs the ID token, the Google email or the subject id.

| Route | Auth | Throttle (per client IP) | Does |
|---|---|---|---|
| **GET** `/auth/google/start?locale=` | none | 20 / 60 s | Sets the binding cookie, 302 to Google's consent screen. Store down: 302 to `/auth/google/done#error=google_failed` |
| **POST** `/auth/google/link` | JWT | 5 / 60 s | Body `{ currentPassword: string }` (JSON). Checks the password, sets the binding cookie, 200 `{ url: string }`: the consent URL to navigate to |
| **GET** `/auth/google/callback` | binding cookie | 20 / 60 s | Google's redirect back. 302 to `/auth/google/done#code=<one-time code>` or `#error=access_denied\|invalid_state\|google_failed` |
| **POST** `/auth/google/exchange` | binding cookie | 10 / 60 s | Body `{ code: string (≤128), locale?: string (≤8), attribution?: object }` (JSON). Redeems the one-time code (valid 60 s), 200 with the login response shape |

The result rides in the URL fragment of the fixed done page, which never reaches a server; the
done page clears it with `history.replaceState` before redeeming the code.

`/exchange` signs in the account linked to that Google subject; or creates an account (random
password hash, `hasPassword: false`; it gets the welcome email and the Start trial like a sign-up,
and `attribution` is sanitized as at registration); or finishes a link started from Profile. See
`business-logic.md` → Google sign-in for the matching rule. The response has no flag saying an
account was created.

**Errors** (all `{ error, errorCode }`; 400 rather than 401 so the refresh interceptor never runs):

- 400 `GOOGLE_SIGN_IN_FAILED` — unknown, used, expired or foreign one-time code, or an inactive account
- 400 `GOOGLE_EMAIL_UNVERIFIED` — Google has not verified the email of that Google account (new account or email match)
- 400 `GOOGLE_EMAIL_MISMATCH` — link: the Google account's email differs from the account's email
- 400 `PASSWORD_NOT_SET` — link from an account without a password; `VALIDATION_ERROR` "Current password is incorrect" for a wrong one
- 409 `GOOGLE_ACCOUNT_EXISTS` — an account with this email exists and is not linked; it is never linked silently. Body `{ error, errorCode: "GOOGLE_ACCOUNT_EXISTS", email }`, where `email` is the verified Google address (the login form is prefilled with it; it never goes into a URL)
- 409 `GOOGLE_LINK_CONFLICT` — the Google account is linked to another account, or this account already has a different one
- 415 `UNSUPPORTED_MEDIA_TYPE` — `/link` or `/exchange` without `application/json`
- 429 `RATE_LIMITED` — over the throttle above (with `retryAfterSeconds`)
- 503 `GOOGLE_SIGN_IN_UNAVAILABLE` — the sign-in store (Redis) is unreachable; nothing was changed

---

## Email preferences

Controller: `email/lifecycle/email-preferences.controller.ts` (`LifecycleEmailModule`). Covers the trial-ending reminder only; the failed-payment email and account-security emails cannot be switched off.

### Get Email Preferences

**GET** `/email/preferences` (JWT required)

**Response** (200): `{ lifecycleOptOut: boolean }` — `true` when trial reminders are off (`users.lifecycle_email_opt_out_at` is set).

### Update Email Preferences

**PATCH** `/email/preferences` (JWT required)

| Field           | Type    | Required | Notes                                                 |
| --------------- | ------- | -------- | ----------------------------------------------------- |
| lifecycleOptOut | boolean | yes      | `true` switches trial reminders off, `false` back on |

Switching off keeps the first opt-out time; switching on clears it. **Response** (200): `{ lifecycleOptOut: boolean }` as stored. **Errors:** 400 for a missing or non-boolean field, 401 without a valid token.

### Unsubscribe From Trial Reminders

**POST** `/email/unsubscribe` (no auth required)

Target of the trial-ending email's unsubscribe link and of its RFC 8058 `List-Unsubscribe` header. Takes the token from either place:

- `application/json` `{ token }` — posted by the frontend `/unsubscribe` page, which reads the token from the `#t=` fragment of the link;
- `application/x-www-form-urlencoded` `List-Unsubscribe=One-Click` with the token in the `?t=` query parameter — posted by a mail client's one-click button to the URL in the header (`{FRONTEND_URL}/{API_PREFIX}/email/unsubscribe?t=<token>`).

A token is `1.<user uuid>.<base64url HMAC-SHA256>` (see `backend-patterns.md`, Transactional email). A genuine one sets `users.lifecycle_email_opt_out_at = now()` if it is not set yet; it can only switch reminders off and returns no account data.

**Response** (202), the same for a valid, invalid, repeated, malformed or missing token:

```typescript
{
  message: "If the link was valid, reminders about the trial are now switched off.";
}
```

Throttled to 10 requests per 60 s per client IP (`ThrottlerGuard`); over it 429 `RATE_LIMITED` with `retryAfterSeconds`. A body that fails the global unsafe-input check (NUL characters, excessive nesting) is a 400.

---

## Public configuration

**GET** `/public-config` (no auth). Controller: `public-config/public-config.controller.ts`.
`Cache-Control: public, max-age=300`, default throttle. Returns no credentials. Details:
`backend-patterns.md` → Public runtime configuration.

```typescript
{
  sentryDsn: string | null,
  cfBeaconToken: string | null,
  release: string | null,
  attributionEnabled: boolean,
  googleSignIn: boolean,              // GOOGLE_OAUTH_CLIENT_ID and _SECRET both set
  emailLive: boolean,                 // the email module is enabled (a provider key and a valid EMAIL_FROM)
  metaPixelId: string | null,         // META_PIXEL_ID
  googleTagId: string | null,         // GOOGLE_TAG_ID
  googleAdsSignupLabel: string | null // GOOGLE_ADS_SIGNUP_LABEL
}
```

---

## Products

All endpoints require JWT auth. Scoped to authenticated user.

File: `backend/src/modules/products/products.controller.ts` (8 endpoints)

### Create Product

**POST** `/products` (requires auth)

Creates goods (default) or a service in the user's catalog. Supports idempotency via `Idempotency-Key`.

**Kind (since 2026-12-28, migration `AddServiceProducts1794700000000`):** `kind: "goods" | "service"`,
default `goods`. Goods still require `quantity` and `purchase_price_cents`. For a service both are
optional, ignored and stored as `0`, and `supplier_id` is refused with 400 `VALIDATION_ERROR` (a
service never holds stock, cost or supplier). Services are meant to be UAH (the UI offers only
UAH); the API does not enforce it. A create replayed from a key stored before the migration
answers `kind: "goods"`.

**Headers:**

| Header | Type | Optional | Notes |
|--------|------|----------|-------|
| Idempotency-Key | string | yes | 1–255 visible ASCII characters (400 `VALIDATION_ERROR` otherwise); valid for 24 hours |

**Idempotency (since 2026-10-29):** within 24 hours a repeated key from the same user creates
nothing and answers 201 with the first response's body plus `X-Idempotency-Replayed: true`, also
when two requests with the key arrive at once (they are serialized on the key) and also once the
plan's product limit has been reached (the key is checked before the quota). Only successful creates
are stored: a refused or failed create is run again on retry. A repeated key with a *different* body
is refused: see *Payload fingerprint* below. Without the header the route behaves as before. The key is stored as `product:` + SHA-256 of the key in `idempotency_keys`,
so it never collides with an order or recipient key of the same value.

**Payload fingerprint (since 2026-11-02):** the stored key row also holds a SHA-256 of the request
body (`idempotency_keys.payload_hash`, object keys sorted so key order does not matter). Within the
24 hours a repeated key with the **same** body replays as above; with a **different** body it answers
422 `IDEMPOTENCY_KEY_REUSED` and creates nothing (the stored response is kept). Rows written before
the fingerprint existed have `payload_hash` NULL and keep replaying whatever the body. The same
applies to `POST /recipients` and `POST /suppliers`; order keys carry no fingerprint. The web forms
derive the key from the payload (`useIdempotencyKey`), so an edited form gets a new key and never
hits this error.

**Errors:**
- 400 `VALIDATION_ERROR` — Invalid `Idempotency-Key`
- 422 `IDEMPOTENCY_KEY_REUSED` — The key was already used with a different body (see below)
- 402 `PRODUCT_LIMIT_EXCEEDED` — Plan product limit reached (free: 10, pro: 100). The count excludes
  soft-deleted products and is taken in the insert's transaction under a per-tenant lock, so two
  creates racing for the last slot get one 201 and one 402; a rolled-back create frees its slot.
- 409 `PRODUCT_ALREADY_EXISTS` — Another live (not soft-deleted) product of this user has exactly
  this name. The partial unique index decides, so of two racing creates one gets 201 and the other
  409; a refused create stores no `Idempotency-Key` response, so a retry is checked again
- 404 `SUPPLIER_NOT_FOUND` — `supplier_id` is not one of this user's suppliers (another tenant's or
  unknown); nothing is created. `suppliers` has no RLS, so this check is the only tenant fence
- 400 `HTTP_EXCEPTION` — a fractional price or quantity (`@IsInt`; it used to reach the database as a 500)
- 400 `VALIDATION_ERROR` (`supplier_id`) — `supplier_id` sent with `kind: "service"`

**Request Body:**
```typescript
{
  kind?: "goods" | "service",    // default "goods"
  name: string,                  // trimmed, non-empty, max 255
  purchase_price_cents: number,  // integer cents, 0 to 2147483647; goods only (optional, ignored for a service)
  sale_price_cents: number,      // integer cents, 0 to 2147483647
  quantity: number,              // integer, 0 to 2147483647 (Postgres integer); goods only (optional, ignored for a service)
  currency: string,              // enum, e.g. "UAH"
  supplier_id?: string | null,   // UUID of one of the user's own suppliers; goods only
}
```

**Response** (201):
```typescript
{
  id: string,
  kind: "goods" | "service",
  user_id: string,
  name: string,
  purchase_price_cents: number,
  sale_price_cents: number,
  quantity: number,
  currency: string,
  supplier_id: string | null,
  created_at: Date,
  updated_at: Date
}
```

---

### List Products

**GET** `/products`

Paginated list of user's products.

**Query Params:**

| Param | Type | Default | Notes |
|-------|------|---------|-------|
| limit | number | 10 | Max 1000 |
| offset | number | 0 | For pagination |
| sortBy | string | `created_at` | Sortable: `name`, `purchase_price_cents`, `sale_price_cents`, `quantity`, `created_at` |
| sortOrder | enum | DESC | ASC or DESC |
| kind | enum | — | `goods` or `service`: server-side filter. Omitted = the mixed catalog. The web app sends it from the business mode |

**Response** (200):
```typescript
{
  data: Product[],
  meta: { total: number, page: number, limit: number }
}
```

---

### Get Product by ID

**GET** `/products/:id`

Returns single product.

**Errors:**
- 400 — `:id` is not a UUID (same on `PATCH` and `DELETE`; it was a database error, 500)
- 404 `PRODUCT_NOT_FOUND`

**Response** (200): `Product`

---

### Update Product

**PATCH** `/products/:id`

Updates only the fields present in the body (`UpdateProductDto`): `name`, `purchase_price_cents`,
`sale_price_cents`, `currency`, `supplier_id` (`null` clears it), and stock as a precondition write.
Absent fields are left untouched, so a rename never overwrites stock that orders changed meanwhile.
`kind` is immutable (also through `PartialType`): a body carrying it is 400. On a service, `quantity`,
`purchase_price_cents` and `supplier_id` are refused with 400 `VALIDATION_ERROR`; name, sale price
and currency can change.

**Stock contract:** `quantity` must be sent together with `expectedQuantity` (integer ≥ 0, the stock
the client last saw) and vice versa. The update is one conditional statement that applies only while
the stored quantity still equals `expectedQuantity`; a request parked behind an order's row lock
re-checks after that order commits. Nothing in the body is saved on a mismatch.

```typescript
{ name: "Renamed" }                          // rename only, stock untouched
{ quantity: 15, expectedQuantity: 8 }        // set stock to 15 if it is still 8
```

**Response** (200): the re-read `Product`; an empty body changes nothing and returns it.

**Errors:**
- 400 `VALIDATION_ERROR` — `quantity` without `expectedQuantity` or vice versa (class-validator
  errors such as a negative or fractional `expectedQuantity` return 400 `HTTP_EXCEPTION`); `kind`
  sent; stock, cost or supplier sent for a service
- 404 `PRODUCT_NOT_FOUND` — Missing, soft-deleted or another tenant's product
- 404 `SUPPLIER_NOT_FOUND` — `supplier_id` is not one of this user's suppliers; nothing is saved
  (`supplier_id: null` still unlinks)
- 409 `PRODUCT_QUANTITY_CONFLICT` — Stock no longer equals `expectedQuantity`; reload with
  `GET /products/:id` and resend against the current value. **Compatibility change (2026-10-29):**
  a client sending `quantity` alone now gets 400 instead of a blind overwrite.
- 409 `PRODUCT_ALREADY_EXISTS` — The new `name` belongs to another live product; nothing is saved

---

### Delete Product

**DELETE** `/products/:id`

Soft-deletes product.

**Response** (200):
```typescript
{ ok: true }
```

**Errors:**
- 404 `PRODUCT_NOT_FOUND`
- 400 — Product cannot be deleted

---

### Bulk Delete Products

**DELETE** `/products/bulk`

Soft-deletes multiple products in one call.

**Request Body:**
```typescript
{ ids: string[] }  // Array of product UUIDs
```

**Response** (200):
```typescript
{ deleted: number }
```

---

### Get Low Stock Products

**GET** `/products/low-stock`

Returns goods whose `quantity` is strictly below `threshold` (`quantity < threshold`; it was
`<=` until 2026-11-10). Services are never listed. The dashboard's Low Stock widget calls it with `threshold=10`.

**Query Params:**

| Param | Type | Default | Notes |
|-------|------|---------|-------|
| threshold | number | 10 | A quantity strictly below this is "low" |
| limit | number | 50 | Max 100 results |

**Response** (200):
```typescript
Product[]
```

---

**GET** `/products/stock-value`

Aggregate worth of everything currently in stock for the authenticated user, at
both cost and retail price. Soft-deleted products and services are excluded. All products share
one currency (UAH), so a single total is returned. Each product is widened to `bigint` before
`quantity × price` (both `integer` columns), so large stock no longer overflows into a 500; the
sums are plain JSON numbers, exact up to 2^53 cents.

**Response** (200):
```typescript
{
  currency: "UAH";
  purchaseValueCents: number; // Σ quantity × purchase_price_cents
  saleValueCents: number;     // Σ quantity × sale_price_cents
  totalUnits: number;         // Σ quantity
  productCount: number;       // non-deleted products
}
```

---

## Suppliers

All endpoints require JWT auth. Scoped to authenticated user.

File: `backend/src/modules/suppliers/suppliers.controller.ts` (5 endpoints)

**Supplier ↔ product link.** A product has at most one supplier, stored in `products.supplier_id` (set via `POST/PATCH /products` with `supplier_id`). `Supplier.products` and `product_count` are that link read from the supplier's side; there is no `productIds` on the supplier endpoints (it is ignored if sent). The old `supplier_products` join table is no longer mapped; migration `BackfillProductSupplierFromJoinTable1792500000000` copied its rows into `supplier_id` (oldest supplier wins for a product linked to several) and left the table in place for a later cleanup migration.

### Create Supplier

**POST** `/suppliers`

Creates a new supplier. Supports idempotency via `Idempotency-Key` with the same semantics as
**Create Product** (optional header, 1–255 visible ASCII else 400 `VALIDATION_ERROR`; 24-hour replay
with `X-Idempotency-Replayed: true`; concurrent repeats create one supplier; only successful creates
are stored; stored key `supplier:` + SHA-256; 422 `IDEMPOTENCY_KEY_REUSED` for a different body).
Without the header the route behaves as before.

**Request Body:**
```typescript
{
  name: string,               // trimmed, non-empty, max 255
  email?: string,             // lowercased, max 255
  phone?: string,             // digits, spaces and + ( ) . - only, max 50
  address?: string,
  contactPerson?: string,     // max 255
  notes?: string,
}
```

**Response** (201): `Supplier`

---

### List Suppliers

**GET** `/suppliers`

Paginated list of user's suppliers.

**Query Params:** Same as Products (limit, offset, sort, sortOrder)

**Response** (200):
```typescript
{
  data: Supplier[],
  meta: { total: number, page: number, limit: number }
}
```

---

### Get Supplier by ID

**GET** `/suppliers/:id`

**Path Params:**
- `id` (string, UUID)

**Response** (200): `Supplier`

**Errors:**
- 404 `SUPPLIER_NOT_FOUND`

---

### Update Supplier

**PATCH** `/suppliers/:id`

Updates supplier details.

**Request Body:** Same fields as Create (all optional). See `backend/src/modules/suppliers/dto/update-supplier.dto.ts`

**Response** (200): `Supplier`

**Errors:**
- 404 `SUPPLIER_NOT_FOUND`

---

### Delete Supplier

**DELETE** `/suppliers/:id`

Deletes the supplier row for good (suppliers have no soft delete). Its products stay and lose the
link (`products.supplier_id` is `ON DELETE SET NULL`).

**Response** (200): empty body.

**Errors:**
- 404 `SUPPLIER_NOT_FOUND`

---

## Recipients

All endpoints require JWT auth. Scoped to authenticated user.

File: `backend/src/modules/recipients/recipients.controller.ts` (5 endpoints)

### Create Recipient

**POST** `/recipients`

Adds new customer to user's recipient list. Supports idempotency via `Idempotency-Key`.

**Headers:**

| Header | Type | Optional | Notes |
|--------|------|----------|-------|
| Idempotency-Key | string | yes | 1–255 visible ASCII characters (400 `VALIDATION_ERROR` otherwise); valid for 24 hours |

Same replay semantics as **Create Product** (24 hours, 201 + `X-Idempotency-Replayed: true`,
concurrent repeats create one recipient, only successful creates are stored; stored key
`recipient:` + SHA-256), and the same 422 `IDEMPOTENCY_KEY_REUSED` for a repeated key with a
different body. Without the header the route behaves as before.

**Request Body:**
```typescript
{
  name: string,               // trimmed, non-empty, max 255
  email?: string,             // normalised to lowercase, max 255, unique per user (case-insensitive)
  phone?: string,             // digits, spaces and + ( ) . - only, max 50
  address?: string,           // max 1000
  legal_name?: string,        // max 255; counterparty requisites below are all optional
  tax_id?: string,            // 8 digits (ЄДРПОУ) or 10 digits (РНОКПП); checksum not verified
  tax_id_kind?: "edrpou" | "rnokpp", // derived from the tax_id length when omitted
  iban?: string,              // UA + 27 digits, mod-97 checked; spaces/NBSP/case normalised, stored compact
  bank_name?: string,         // max 200
  legal_address?: string,     // max 1000
  city?: string,
  postal_code?: string,
  country?: string,
}
```

**Response** (201): `Recipient`

**Errors:**
- 400 `VALIDATION_ERROR` — Invalid `Idempotency-Key`
- 409 `RECIPIENT_ALREADY_EXISTS` — Email already registered for this user (case-insensitive), also with an `Idempotency-Key` (a replay of the key's own create still returns its stored 201) and when a concurrent create wins the race (unique index `IDX_recipients_user_email_unique`)
- 400 validation errors — blank name, over-long values, malformed phone or email, invalid IBAN or tax ID. An IBAN of the right shape (UA + 27 digits) whose mod-97 check digits fail gets its own message, `iban check digits do not match: check the IBAN for a typo`; any other bad IBAN gets `iban must be a valid Ukrainian IBAN (UA + 27 digits)`
- 400 `VALIDATION_ERROR` — `tax_id_kind` that disagrees with the `tax_id` length, or a kind without a `tax_id`

---

### List Recipients

**GET** `/recipients`

Paginated list of user's recipients.

**Query Params:** `limit`, `offset`, `search` (name, email or phone contains), `sortOrder`, and `sortBy`: `name`, `email`, `phone`, `created_at` (default), `order_count` or `total_spent_cents`. The last two sort by the aggregates every row carries (confirmed orders only). Ties fall back to newest first, then id, so paging is stable.

**Response** (200):
```typescript
{
  data: (Recipient & { order_count: number, total_spent_cents: number })[],
  total: number, offset: number, limit: number
}
```

---

### Get Recipient by ID

**GET** `/recipients/:id`

**Errors:**
- 400 — `:id` is not a UUID (same on `PATCH` and `DELETE`)
- 404 `RECIPIENT_NOT_FOUND`

**Response** (200): `Recipient`

---

### Update Recipient

**PATCH** `/recipients/:id`

Updates recipient details.

**Request Body:** Same fields as Create (all optional); `null` clears `email`, `phone`, `address` or any
requisite (`legal_name`, `tax_id`, `iban`, `bank_name`, `legal_address`); the onboarding wizard sends
only changed fields this way. A new `tax_id` without a kind recomputes the kind; `tax_id: null` clears
both. `tax_id_kind` alone is accepted only when it matches the stored `tax_id` (400 `VALIDATION_ERROR`
otherwise, and it cannot be cleared on its own).

**Response** (200): `Recipient`

**Errors:**
- 409 `RECIPIENT_ALREADY_EXISTS` — Email belongs to another recipient of this user (saving a recipient's own email is fine)
- 400 `VALIDATION_ERROR` — `name: null` (the name is required and cannot be cleared); nothing is
  saved. Other class-validator failures return 400 `HTTP_EXCEPTION`
- 404 `RECIPIENT_NOT_FOUND` — Missing or another tenant's recipient

---

### Delete Recipient

**DELETE** `/recipients/:id`

Permanently deletes a recipient that has no orders. Recipients have no soft delete.

**Response** (200): empty body

**Errors:**
- 404 `RECIPIENT_NOT_FOUND` — Missing or another tenant's recipient
- 409 `RECIPIENT_HAS_ORDERS` — The recipient has an order, live or soft-deleted; nothing is deleted

**Errors:**
- 409 `RECIPIENT_HAS_ORDERS` — The recipient still has orders and cannot be deleted

---

## Orders

All endpoints require JWT auth. Scoped to authenticated user.

File: `backend/src/modules/orders/orders.controller.ts` (18 endpoints)

### Create Order

**POST** `/orders` (requires auth)

Creates new order. Supports idempotency via `Idempotency-Key` header.

**Headers:**

| Header | Type | Optional | Notes |
|--------|------|----------|-------|
| Idempotency-Key | string | yes | Valid for 24 hours; prevents duplicates |

**Request Body:**
```typescript
{
  recipientId: string,       // UUID
  items: [
    {
      productId: string,     // UUID
      qty: number,       // min 1
      unitPriceCents?: number, // integer cents, zero allowed
    }
  ]
}
```

**Response** (201):
```typescript
{
  id: string,
  order_number: number,   // per account: 1, 2, 3, ... never reused (soft-deleted orders keep theirs)
  user_id: string,
  recipient_id: string,
  status: "draft",
  subtotal_cents: number,
  total_cents: number,
  currency: string,
  items: OrderItem[],
  created_at: Date,
  updated_at: Date
}
```

`OrderItem` carries `kind: "goods" | "service"` (the product's kind, frozen when the line was written; a service line takes no stock, has `unit_cost_cents: null` and cannot be returned), `returned_qty: number` (units already taken back by issued, non-void `return_note` documents; `0` until a note exists; `qty - returned_qty` is what can still be returned) and `unit_cost_cents: number | null` — the product's purchase cost frozen when the
draft line was written. Lines created before cost snapshots hold an estimate: the product's cost when
they were backfilled. Null = unknown, which now remains only for a negative product cost or a line
whose product belongs to another tenant. It appears only in the owner's order/receipt JSON; frozen documents, PDFs and the public share page never include
it. The internal `unit_cost_estimated` flag is never returned.

**Special Response Header:**
- `X-Idempotency-Replayed: true` — Returned from cache (original response status is reused)

Duplicate `productId` entries and products with different currencies are rejected on create/update
with 400 `VALIDATION_ERROR`. Supply items as `{ productId, qty, unitPriceCents? }`; an explicit
`unitPriceCents: 0` is valid. `qty` is an integer from 1 to 2147483647 and `unitPriceCents` an
integer from 0 to 2147483647 (both `integer` columns; a fractional value is 400 `HTTP_EXCEPTION`,
it used to be a 500). Idempotency replays run before monthly quota refusal; parallel creates
are serialized per user for the quota check.

**Errors:**
- 400 `VALIDATION_ERROR` — Duplicate product or mixed currencies
- 400 `VALIDATION_ERROR` (`items`) — the order total would exceed 2147483647 cents (21 474 836.47,
  the `integer` limit of `total_cents` / `line_total_cents`); refused before anything is written
  (also on `PATCH /orders/:id`)
- 404 `RECIPIENT_NOT_FOUND` — Recipient doesn't exist
- 404 `PRODUCT_NOT_FOUND` — Product doesn't exist or belongs to another tenant; the message names the
  first such id (`Product with id <uuid> not found`)
- 402 `ORDER_MONTHLY_LIMIT_EXCEEDED` — Free plan limit (20 orders/month)

---

### List Orders

**GET** `/orders`

Paginated list of user's orders.

**Query Params:**

| Param | Type | Default | Notes |
|-------|------|---------|-------|
| limit | number | 10 | |
| offset | number | 0 | |
| search | string | - | Recipient name contains the text; a bare number or `#17` also matches that `order_number` |
| sortBy | string | `created_at` | Sortable: `created_at`, `order_number`, `total_cents`, `status`, `recipient_name` |
| sortOrder | enum | DESC | ASC or DESC |
| status | enum | - | Filter: `draft`, `confirmed`, `cancelled` |
| minAmount | number | - | Min total in cents |
| maxAmount | number | - | Max total in cents |
| productId | string | - | Filter by product UUID |
| startDate | string | - | ISO date (e.g., 2026-01-01): from the start of that UTC day |
| endDate | string | - | ISO date (e.g., 2026-01-31): includes that whole UTC day. A full timestamp is an exact upper bound |

**Response** (200):
```typescript
{
  data: Order[],
  meta: { total: number, page: number, limit: number }
}
```

---

### Get Order by ID

**GET** `/orders/ids`

Ids of every order the list would show for the same filters (`search`, `status`, `minAmount`, `maxAmount`, `productId`, `startDate`, `endDate`), newest first, for "select all N" in the UI. Declared before `GET /orders/:id`.

`minAmount` / `maxAmount` (also on `GET /orders`) must be whole cents, digits only, `0..2147483647`; `productId` must be a UUID; `status` (also on `GET /orders`, empty means no filter) must be `draft`, `confirmed` or `cancelled`. Anything else is `400 VALIDATION_ERROR` naming the field (it was a database error, 500; `?status=foo` included). `offset` is capped at 1 000 000 on every paginated list (`PaginationDto`); a larger value is a 400.

**Response** (200):
```typescript
{
  ids: string[],   // at most 500 (one batch)
  total: number    // how many orders match in all; total > ids.length means ids is only the newest part
}
```

**GET** `/orders/:id`

**Errors:**
- 404 `ORDER_NOT_FOUND`

**Response** (200): `Order`

---

### Update Order (DRAFT only)

**PATCH** `/orders/:id`

Modifies draft order. Cannot update once confirmed.

**Request Body:**
```typescript
{
  recipientId?: string,
  items?: Array<{ productId: string; qty: number; unitPriceCents?: number }>
  // Only modifiable in DRAFT state
}
```

**Response** (200): `Order`

Replaced items restore removed products' stock and reserve the new items atomically. A line with the
same product and quantity as before keeps its `unit_cost_cents` (including null); any other line
captures the product's current purchase cost.

**Errors:**
- 400 `VALIDATION_ERROR` — Duplicate product IDs or mixed currencies, or (`items`) a total above
  2147483647 cents
- 400 `ORDER_CANNOT_BE_MODIFIED` — Order is not DRAFT
- 404 `PRODUCT_NOT_FOUND` — a product that is missing or another tenant's; the message names its id

---

### Confirm Order

**PATCH** `/orders/:id/confirm`

DRAFT → CONFIRMED under the order row lock; prevents further edits. Required before generating a
receipt. A cancel that committed first wins (the confirm then gets 400). Line costs are not re-read.

If the account's `autoGenerateReceipt` setting is on (see [Auto-generate receipt on confirm](#auto-generate-receipt-on-confirm)), the default receipt is queued right after the status change, exactly as an empty-body `POST /receipts/orders/:orderId/receipt`. A generation failure is logged and never fails the confirm; the order stays confirmed and can be generated manually.

**Response** (200): `Order` (status updated to `confirmed`)

**Errors:**
- 404 `ORDER_NOT_FOUND`
- 400 `ORDER_CANNOT_BE_MODIFIED` — Not DRAFT (already confirmed or cancelled)

---

### Repeat Order

**POST** `/orders/:id/repeat` (requires auth; `UserThrottlerGuard`, 10 per 60 s per user)

"Repeat for a month": a fresh copy of the order — same recipient, products, quantities and each
line's own `unit_price_cents` (not the product's current price) — made in **one** transaction:
optional stock top-up, the ordinary order create (quota, recipient/product checks, stock decrement,
new `order_number`, fresh dates and line costs, `is_locked = false`, `returned_qty = 0`, no receipts
or share links), then confirm. The source order is only read. A cancelled source may be repeated.
No document is issued here: the client then calls `POST /receipts/orders/:newId/documents` for the
invoice and the act, prefilling the act with `contractRef` and `actPeriod` from this response.
`:id` is validated with `ParseUUIDPipe` (400 for a non-UUID).

**Headers:**

| Header | Type | Optional | Notes |
|--------|------|----------|-------|
| Idempotency-Key | string | **no** | 1–255 visible ASCII characters; valid 24 h. Stored as `order-repeat:<sha256>` in `idempotency_keys` with a fingerprint of `{sourceOrderId, confirm, topUpShortfall}` |

**Request Body** (`RepeatOrderDto`):
```typescript
{
  confirm: boolean,         // true → the copy is CONFIRMED in the same transaction
  topUpShortfall: boolean,  // true → add exactly the missing units to stock first (see below)
}
```

**Response** (201, `RepeatOrderResponse`):
```typescript
{
  order: Order,               // the new order with recipient, items and (empty) receipts
  contractRef: string | null, // contractRef of the source order's live (non-void) act
  actPeriod: { from: string, to: string } // previous calendar month, YYYY-MM-DD, in the account's document time zone
}
```

With `topUpShortfall: true`, each product gets exactly `needed − available` units (summed over the
order's lines) added under its row lock before the create subtracts them, and each top-up is
written to `audit_logs` in the same transaction (`action: "STOCK_TOP_UP"`, `entity_type:
"products"`, `old_values.quantity`, `new_values: { quantity, added, reason: "order_repeat",
sourceOrderId }`). Without it a shortfall is the usual create error. A replay within 24 h answers
the first copy with `X-Idempotency-Replayed: true` (creating, confirming and topping up nothing);
`contractRef` and `actPeriod` are read again.

**Errors:**
- 400 `VALIDATION_ERROR` (`Idempotency-Key`) — header missing or not 1–255 visible ASCII
- 400 `VALIDATION_ERROR` (`quantity`) — not enough stock and `topUpShortfall` is false
- 400 `VALIDATION_ERROR` — body fields not booleans; mixed currencies; total above 2147483647 cents
- 402 `ORDER_MONTHLY_LIMIT_EXCEEDED` — counts against the monthly quota like any create
- 404 `ORDER_NOT_FOUND` — no such order for this account (another tenant's id included)
- 404 `RECIPIENT_NOT_FOUND` / `PRODUCT_NOT_FOUND` — the source's recipient or a product was deleted
- 422 `IDEMPOTENCY_KEY_REUSED` — the key was used for another source order or body
- 429 `RATE_LIMITED`

---

### Cancel Order

**PATCH** `/orders/:id/cancel`

Marks a DRAFT or CONFIRMED order `cancelled`. It is **not** a deletion: the order stays listed and
keeps its stock reservation — only `DELETE /orders/:id` returns stock (exactly once).

Cancelling a DRAFT or CONFIRMED order (a draft may carry a quotation), in the same transaction, voids every non-void receipt of the order
(`status: void`, `void_reason: "order_cancelled"`, `voided_at`), revokes its public share link and
drops any pending candidate/replacement, so a delayed worker can no longer promote it. The voided PDF
stays downloadable by the owner as history; a receipt already voided by hand keeps its own reason.
Afterwards generate/regenerate/share/void/repair on that receipt are rejected and the order can be
neither confirmed nor edited.

**Response** (200): `Order` (status `cancelled`, its receipts `void`)

**Errors:**
- 404 `ORDER_NOT_FOUND`
- 400 `ORDER_ALREADY_CANCELLED` — Already cancelled

---

### Delete Order

**DELETE** `/orders/:id`

Deletes an order (soft delete, stock returned). In the same transaction the share links (`public_token`) of every document the order carries are revoked (set to `null`, so `/r/:token` answers 404); statuses and files are not touched.

**Path Params:**
- `id` (string, UUID)

**Response** (200): empty body.

**Errors:**
- 404 `ORDER_NOT_FOUND`
- 400 — Order cannot be deleted

---

### Batch Approve Orders

**POST** `/orders/batch-approve`

Confirms multiple draft orders in one call. The orders are row-locked in id order and must all still
be DRAFT under the lock (a concurrent cancel wins). With `autoGenerateReceipt` on, a default receipt is queued for each approved order after the transaction commits (sequentially, failures logged per order and never fail the response).

**Request Body:**
```typescript
{
  orderIds: string[]  // Array of order UUIDs
}
```

**Response** (201):
```typescript
{ approved: number }
```

**Errors:**
- 400 `BATCH_ORDERS_NOT_ALL_DRAFT` — Some orders not in DRAFT state

---

### Batch Delete Orders

**POST** `/orders/batch-delete`

Soft-deletes multiple orders; like `DELETE /orders/:id` it revokes the share links of their documents in the same transaction.

**Request Body:**
```typescript
{
  orderIds: string[]
}
```

**Response** (201):
```typescript
{ deleted: number }
```

---

### Dashboard Metrics

File: `backend/src/modules/orders/orders.controller.ts` — dashboard routes (8 of 17 total), served by
`OrdersDashboardService` (`orders-dashboard.service.ts`)

"Revenue" in these routes is **profit**: Σ (unit price − `order_items.unit_cost_cents`) × qty over
confirmed, non-deleted orders. It never reads the product's current purchase price, so changing a
product's cost does not rewrite history. Lines from before cost snapshots count with their backfilled
estimate, so they are included and not reported as unknown. Lines whose cost is unknown (NULL, now only
a negative product cost or a line whose product belongs to another tenant) are left out of the sum and
reported instead — an unknown cost is never
counted as zero. Every profit payload carries:

```typescript
type ProfitCompleteness = {
  unknown_cost_lines: number,          // lines excluded for unknown cost
  unknown_cost_turnover_cents: number, // their line totals
  profit_complete: boolean,            // unknown_cost_lines === 0
}
```

The profit field is `number | null`: null when no line of the group has a known cost. Groups are
sorted by profit `DESC NULLS LAST`. Turnover routes are unchanged and count every line.

#### Daily Revenue (Sparkline Data)

**GET** `/orders/dashboard/daily-revenue`

Time-series profit and turnover for sparkline/chart (last N days).

**Query Params:**
- `days` (number, optional) — Number of days to retrieve. Default: 7.

**Response** (200):
```typescript
[
  {
    date: string,                // "2026-08-20": the day in UTC, so an order placed shortly after midnight in Kyiv counts toward the previous day
    revenue_cents: number | null, // 0 for a day without orders; null when every line that day has an unknown cost
    turnover_cents: number,
    ...ProfitCompleteness
  }
]
```

---

#### Order Status Summary

**GET** `/orders/dashboard/status-summary`

Count of orders in each status (draft/confirmed/cancelled).

**Response** (200):
```typescript
{
  draft: number,
  confirmed: number,
  cancelled: number
}
```

---

#### Revenue by Products

**GET** `/orders/dashboard/revenue-by-products`

Revenue breakdown by product across all orders.

**Query Params:**
- `startDate` (string, ISO date, optional)
- `endDate` (string, ISO date, optional; a date includes that whole UTC day, a full timestamp is an exact upper bound)

**Response** (200):
```typescript
[
  {
    product_id: string,
    product_name: string,
    total_revenue_cents: number | null,
    total_quantity: number,
    currency: string,
    ...ProfitCompleteness
  }
]
```

---

#### Revenue by Recipients

**GET** `/orders/dashboard/revenue-by-recipients`

Revenue breakdown by customer (recipient).

**Query Params:**
- `startDate` (string, ISO date, optional)
- `endDate` (string, ISO date, optional; a date includes that whole UTC day, a full timestamp is an exact upper bound)

**Response** (200):
```typescript
[
  {
    recipient_id: string,
    recipient_name: string,
    total_revenue_cents: number | null,
    total_orders: number,
    currency: string,
    ...ProfitCompleteness
  }
]
```

---

#### Total Revenue

**GET** `/orders/dashboard/total-revenue`

All-time or date-range total revenue.

**Query Params:**
- `startDate` (string, ISO date, optional)
- `endDate` (string, ISO date, optional; a date includes that whole UTC day, a full timestamp is an exact upper bound)

**Response** (200): See `backend/src/modules/orders/dto/dashboard-response.dto.ts` TotalRevenueDto
```typescript
{
  total_revenue_cents: number | null, // 0 (complete) when there are no confirmed lines
  total_orders: number,
  currency: string,
  ...ProfitCompleteness
}
```

---

#### Turnover by Products

**GET** `/orders/dashboard/turnover-by-products`

Product quantity/count breakdown (complement to revenue).

**Query Params:**
- `startDate` (string, ISO date, optional)
- `endDate` (string, ISO date, optional; a date includes that whole UTC day, a full timestamp is an exact upper bound)

**Response** (200): See `backend/src/modules/orders/dto/dashboard-response.dto.ts` TurnoverByProductDto[]

---

#### Turnover by Recipients

**GET** `/orders/dashboard/turnover-by-recipients`

Order count breakdown by customer.

**Query Params:**
- `startDate` (string, ISO date, optional)
- `endDate` (string, ISO date, optional; a date includes that whole UTC day, a full timestamp is an exact upper bound)

**Response** (200): See `backend/src/modules/orders/dto/dashboard-response.dto.ts` TurnoverByRecipientDto[]

---

#### Total Turnover

**GET** `/orders/dashboard/total-turnover`

Total order count (optionally date-filtered).

**Query Params:**
- `startDate` (string, ISO date, optional)
- `endDate` (string, ISO date, optional; a date includes that whole UTC day, a full timestamp is an exact upper bound)

**Response** (200): See `backend/src/modules/orders/dto/dashboard-response.dto.ts` TotalTurnoverDto

---

## Receipts

Primary receipt management. All endpoints require JWT auth unless noted. Scoped to authenticated user.

File: `backend/src/modules/receipts/receipts.controller.ts` (14 endpoints)

### Create Receipt (Default Template)

**POST** `/receipts/orders/:orderId/receipt`

Generates a frozen PDF receipt/invoice for a confirmed order. Optional config/preset/overrides and staged logo use the document draft envelope described below; empty body uses defaults. Generation is asynchronous and account defaults are unchanged.

**Path Params:**
- `orderId` (string, UUID) — Order to generate receipt for

**Response** (201): `ReceiptProjection`, e.g.
```typescript
{
  id: string,
  order_id: string,
  status: "processing",   // Durable intent committed; transitions to "generated" or "failed"
  pdf_url: null,          // Populated when generation completes
  progress: 0,            // 0-100
  created_at: string,
  active_revision: number,
  replacement_status: null
  // …plus number, hash, template_id/version, error_message, voided_at, void_reason, public_token, replacement_error
}
```

**Errors:**
- 404 `ORDER_NOT_FOUND` — Order doesn't exist or not confirmed
- 409 `RECEIPT_ALREADY_EXISTS` — Receipt already generated for this order; also 409 when the selected preset changed since `presetRevision`
- 402 `TEMPLATE_PLAN_RESTRICTED` — Template not allowed on user's plan
- 429 `RATE_LIMITED` — more than 20 issuing requests a minute from this user (also on `/receipt/compact` and `/receipt/standard`)

The 201 body is `ReceiptIssueResult`: the projection above plus the optional `warnings` (`SIGNOFF_UNAVAILABLE`, see *Create Document*).

Receipt creation commits a durable outbox entry with the receipt before publishing to Redis.
Queue outages retry automatically without blocking the HTTP response on Redis readiness. Repeated requests return an existing PROCESSING generation;
FAILED retries create a new generation. Existing active generations are not reset by receipt age.

**Note:** Monitor progress via WebSocket `/receipts/progress/:userId` or poll `/receipts/:id`.

---

### Create Compact Receipt

**POST** `/receipts/orders/:orderId/receipt/compact`

Forces compact template regardless of user's template setting.

**Path Params:**
- `orderId` (string, UUID)

**Response** (201): `ReceiptProjection` (same shape as Create Receipt)

**Errors:**
- 404 `ORDER_NOT_FOUND`
- 409 `RECEIPT_ALREADY_EXISTS`
- 402 `TEMPLATE_PLAN_RESTRICTED`

---

### Create Standard Receipt

**POST** `/receipts/orders/:orderId/receipt/standard`

Forces standard template regardless of user's template setting.

**Path Params:**
- `orderId` (string, UUID)

**Response** (201): `ReceiptProjection`

**Errors:**
- 404 `ORDER_NOT_FOUND`
- 409 `RECEIPT_ALREADY_EXISTS`
- 402 `TEMPLATE_PLAN_RESTRICTED`

---

### Create Document

**POST** `/receipts/orders/:orderId/documents`

Generic generation for the supported types. `/receipts/orders/:orderId/receipt*` create standard waybills and preserve the original form on retry. The body is the JSON/multipart draft envelope (`payload` field + optional `logo`), validated by `documentGenerationSchema`:

```typescript
{
  type: "waybill" | "invoice" | "act" | "sales_receipt" | "packing_list" | "quote" | "return_note",     // required
  // design fields, as in POST /receipts/orders/:orderId/receipt
  config?, presetId?, presetRevision?, overrides?, logoAction?: "keep" | "replace" | "remove",
  details?: WaybillDetails | InvoiceDetails | ActDetails | QuoteDetails | ReturnNoteDetails    // invoice, act, quote (default {}) and return_note (required)
}
WaybillDetails = { form: "primary" }  // omit details for standard
InvoiceDetails = { dueDate?: "YYYY-MM-DD", paymentTermDays?: 1..365 }  // at most one of the two
ActDetails     = { contractRef?: string (1..200, trimmed), completionText?: string (1..300, trimmed), period?: { from, to } }  // ISO dates, from <= to; completionText replaces the printed "work completed in full" sentence (default: the language's standard sentence), frozen into snapshot.document.details and kept by a replacement
QuoteDetails   = { validUntil?: "YYYY-MM-DD", paymentTerms?: string, deliveryTerms?: string }  // terms trimmed, 1..300 chars; strict (dueDate / paymentTermDays are a 400)
ReturnNoteDetails = { lines: { orderItemId: uuid, qty: int >= 1 }[] (1..200, each orderItemId once), reason?: string }  // reason trimmed, 1..300; strict; no default
```

For a confirmed order, `{"type":"waybill"}` requests the standard form. `{"type":"waybill","details":{"form":"primary"}}` requests the primary form on any plan. Empty details, extra keys and other form values return 400 `VALIDATION_ERROR`. Both forms share the order slot and number series. Primary waybills require a seller name, tax ID and, for VAT payers, VAT ID (422 `DOCUMENT_REQUISITES_MISSING`). They use a fixed heading and the four typed styles, including `standard` on Free.

`type` is read first: an unknown value is `400 VALIDATION_ERROR`. `sales_receipt` (товарний чек, **not a fiscal document**; shows the notice, items, totals, VAT, amount in words, seller signature) and `packing_list` (пакувальний лист; items and quantities only, **no prices, sums or VAT** in the PDF, the stored HTML or the public projection) take no `details` (a `details` key is `400 VALIDATION_ERROR`). The sales receipt's last total line is the neutral "Всього" / "Всего" / "Total" (not "Всього до сплати": the goods are paid at the sale). An invoice, act, sales receipt or packing list needs a CONFIRMED order (otherwise `400 ORDER_CANNOT_BE_MODIFIED`), on any plan.

`quote` (комерційна пропозиція; an offer, **not an invoice**: it prints the notice "Комерційна пропозиція не є рахунком. Для оплати буде виставлено рахунок.", items, totals and VAT like an invoice but no payment details, the last total line is "Загальна вартість", then the validity and the optional payment/delivery terms, one supplier signature with М.П.) takes a **DRAFT or CONFIRMED** order (a CANCELLED one is `400 ORDER_CANNOT_BE_MODIFIED`) and **does not lock** the order. `validUntil` defaults to the issue date + 14 days and must lie within `[issueDate, issueDate + 365 days]`, the issue date being the generation day in the document's time zone; otherwise `400 VALIDATION_ERROR` (`Validation error for details.validUntil: must not be earlier than the issue date` / `…: must be within 365 days of the issue date`), before a number is drawn. A voided quotation can be issued again under a new number; a repeat of a failed one is `{type:"quote",details:{}}`. Cancelling the order voids a live quotation with the other documents. Each type has its own number series, one document per type and order, and its own 10-document retention.

`return_note` (накладна на повернення товару; ru «накладная на возврат товара», en "Goods Return Note") records goods that come back under an order. It needs a CONFIRMED order (otherwise `400 ORDER_CANNOT_BE_MODIFIED`), is **informational**: it does **not** change stock, is **not a fiscal document** and **not a settlement/tax-invoice adjustment («розрахунок коригування»)**, and **does not lock** the order. `details.lines` is required (a missing `details` or an empty `lines` is `400 VALIDATION_ERROR`); every `orderItemId` must belong to the order. Unlike every other type, an order may carry **several live return notes** (partial returns): they are not limited by the one-document-per-type rule and do not conflict with each other (no `DOCUMENT_ALREADY_EXISTS`). The limit is the ledger: each `OrderItem` exposes `returned_qty` (units already taken back by earlier non-void return notes, `0 <= returned_qty <= qty`), so a request may return at most `qty - returned_qty` of a line. Asking for more is `422 RETURN_QUANTITY_EXCEEDED` with `items: [{ orderItemId, requested, remaining }]`, and no number is drawn. The ledger is read when the request arrives and checked again atomically at issue time, so two parallel notes cannot both take the last unit. A **voided** return note gives its quantities back (the ledger decreases). Return notes are never evicted by the retention cap. `details.lines` is mandatory (never defaulted), so there is no blind `{details:{}}` retry of a failed note; the UI offers no retry button for it and asks for a new note instead.

An invoice's due date is `issueDate` (the generation day in the document's time zone) plus `paymentTermDays`, else the settings' `defaultPaymentTermDays`, else 5 days; an explicit `dueDate` earlier than the issue date is `400 INVOICE_DUE_DATE_BEFORE_ISSUE_DATE` with the stable body `{ error, errorCode, field: "details.dueDate", dueDate, issueDate }` (both dates `YYYY-MM-DD`; the client localizes from `errorCode` and shows `field`); it is raised in preflight, so no number is burned. The heading is fixed per type and language (uk "Рахунок на оплату" / "Акт виконаних робіт (наданих послуг)", ru "Счёт на оплату" / "Акт выполненных работ (оказанных услуг)", en "Invoice" / "Act of Completed Work (Services Rendered)") and ignores a custom title. Requests with a non-empty `details` are explicit input and rebuild a FAILED candidate (which keeps the number, the buyer and the issue date of the first attempt); `{}` retries the frozen candidate.

**Response** (201): `ReceiptIssueResult` = `ReceiptProjection` plus the optional `warnings` (below) (`document_type` set; PDF is produced asynchronously, as for a waybill). The PDF file name is `invoice-<number>.pdf` / `act-<number>.pdf` / `sales_receipt-<number>.pdf` / `packing_list-<number>.pdf` / `quote-<number>.pdf` / `return_note-<number>.pdf`; a waybill stays `receipt-<number>.pdf`.

**`warnings` (non-blocking).** When the account has a signature and/or stamp, the chosen style prints them, but an image cannot be read when the document is prepared (object gone, checksum mismatch, asset no longer ready), the document is still issued (201) without it and the body carries `warnings: [{ code: "SIGNOFF_UNAVAILABLE", kinds: ("signature" | "stamp")[], message }]` (`kinds` lists only the failed ones). The key is absent when there is nothing to warn about, is not stored, and appears only in the response of the call that built the document (`POST /receipts/orders/:orderId/documents`, `/receipt`, `/receipt/compact`, `/receipt/standard`, `POST /receipts/:id/regenerate` with `mode: "replace"`), never in `GET` bodies. A style that does not print images never warns.

**Rate limit.** Per signed-in user, not per IP: 20 issues a minute **in total across** the five issuing routes above (`/receipt`, `/receipt/compact`, `/receipt/standard`, `/documents`, `/:id/regenerate` share one bucket, `ThrottleBucket("document-issue")`); the 21st is `429 RATE_LIMITED` with `{ error, errorCode: "RATE_LIMITED", retryAfterSeconds }` and a `Retry-After` header (seconds).

**Double submit of a return note.** A second `return_note` request for the same order with exactly the same `details.lines` (same items and quantities) and `reason` within 10 seconds of a live (processing or generated) one creates nothing and answers with the first note (same `id` and `number`, 201), before the quantity check, so a double click on the last pieces does not turn into `RETURN_QUANTITY_EXCEEDED`. That answer carries no `warnings` of the second call: it returns the first note as it is. Different lines, quantities or reason, or a voided/failed first note, make a new note as before.

**Errors:**
- 400 `DOCUMENT_TYPE_NOT_SUPPORTED`, `VALIDATION_ERROR`, `ORDER_CANNOT_BE_MODIFIED`
- 429 `RATE_LIMITED` — more than 20 issuing requests a minute from this user
- 400 `VALIDATION_ERROR` (`details.dueDate`) — an invoice `dueDate` more than 365 days after the issue date (the same ceiling as `paymentTermDays`) or before it (`INVOICE_DUE_DATE_BEFORE_ISSUE_DATE`)
- 400 `DOCUMENT_TEMPLATE_UNSUPPORTED` — the selected style is not in the type's `layout.allowedStyles` (primary waybill, invoice, act, sales receipt, packing list, return note and quote: `standard`, `classic`, `minimal`, `corporate`; every other style, including `delivery` which prints no amounts and `compact` which cannot show the IBAN, is refused). `GET /settings/templates` lists the types a style can carry in `capabilities.documentTypes`
- 402 `TEMPLATE_PLAN_RESTRICTED`
- 404 `ORDER_NOT_FOUND`
- 409 `WAYBILL_FORM_CONFLICT` — the requested form differs from the first attempt on a failed, processing or generated waybill. Checked before preflight. A voided waybill always returns 409 `RECEIPT_ALREADY_EXISTS`.
- 409 `DOCUMENT_ALREADY_EXISTS` (a live document of this type already exists, never for `return_note`; or a voided waybill/sales receipt/packing list: those types are not reissued; a voided invoice, act or quote is not a conflict and the next request issues a new one under a new number) — a waybill sent here keeps `RECEIPT_ALREADY_EXISTS`; also 409 when the order, defaults, preset or the buyer's requisites changed while preparing
- 409 `DOCUMENT_NUMBERS_EXHAUSTED` — the type's number counter has reached the largest possible number (2147483647); nothing is issued
- 422 `DOCUMENT_AMOUNT_INVALID` — the order total or currency cannot be printed (e.g. a lowercase or non-ISO currency code); checked in preflight, so no number is drawn.
- 422 `RETURN_QUANTITY_EXCEEDED` — a `return_note` asks for more of a line than is left to return (`qty - returned_qty`); `items` lists each short line with `requested` and `remaining`.
- 422 `DOCUMENT_REQUISITES_MISSING` — body `{ error, errorCode, fields: string[], warnings: string[] }`. `fields` blocks generation: primary waybill needs `seller.name`, `seller.taxId` and `seller.vatId` for a VAT payer. An invoice needs `seller.name`, `seller.taxId` (with a determinable ЄДРПОУ/РНОКПП kind), `seller.iban` (valid UA IBAN), and `seller.vatId` when `companyVatPayer` is true; act needs `seller.name`, `seller.taxId`, `seller.signatoryName`, `seller.signatoryPosition`, and `seller.vatId` when `companyVatPayer` is true (as an invoice does); sales receipt needs `seller.name` (and `seller.vatId` for a VAT payer); packing list needs `seller.name`; quote needs `seller.name` (and `seller.vatId` for a VAT payer). `warnings` lists absent soft fields (primary waybill: `seller.vatPayer`, `buyer.taxId`; invoice: `seller.bankName`, `seller.legalForm`, `seller.vatPayer`, `buyer.taxId`; act: `buyer.legalName`, `buyer.taxId`, `details.contractRef`; sales receipt: `seller.taxId`, `seller.vatPayer`; packing list: none; quote: `seller.taxId`, `seller.legalForm`, `seller.vatPayer`); they are also stored in the snapshot. Required seller fields are checked on the stored values and ignore the visibility switches. The document PDF honours the switches `companyAddress`, `companyTaxId` (seller address / tax code) and `recipientAddress` (delivery address of a packing list), except that primary waybill, invoice and act always print the seller's address and tax code. Corporate prints its "Original" mark on standard waybills, invoices, acts and packing lists. Primary waybills omit it.

The requisites, issue/due/validity dates, title and the VAT rate (`vatRatePercent`, 20 today, kept by a replacement) are frozen in `snapshot.document`, which is never part of the public projection. The public **JSON** (`GET /public/receipts/:token`) is unchanged: it shows the seller's IBAN and tax code only as the style's visibility settings allow, exactly as for a waybill, and never the buyer's IBAN/tax id, the seller's VAT id (ІПН), the signatory, VAT amounts or the amount in words. For a packing list the public JSON has `money: false`, no `subtotal_cents`/`total_cents`, and items with only `product_name` and `qty`. The **PDF** behind `GET /public/receipts/:token/pdf` is the document itself and carries every requisite the invoice or act prints (both parties' codes and addresses, the payment details, the ІПН, the signatory); anyone holding the link can download it, so revoke the share token to withdraw it.

---

### List Receipts

**GET** `/receipts`

Paginated list of the account's documents for the Documents page: filters, search, sorting, and the order each document belongs to. Documents of soft-deleted orders are not listed. Another account's documents are never visible (row-level security plus the `user_id` filter).

**Query Params** (`ListDocumentsQueryDto`; every key the client's `useServerPagination` sends is declared):

| Param | Type | Default | Notes |
|-------|------|---------|-------|
| offset | integer | 0 | 0 to 1,000,000 (anything else, including `1.5` or `1e30`, is `400`) |
| limit | integer | 20 | 1 to 100 |
| type | `DocumentType` | all | A cleared (empty) value means no filter; an unknown value is `400` |
| shared | boolean | all | `true` selects documents with an active public token. `false` selects documents without one. Only literal `true` and `false` are accepted. |
| status | `processing` \| `generated` \| `failed` \| `void` | all | Same rules as `type` |
| startDate, endDate | `YYYY-MM-DD` | none | Calendar days **in the account's document time zone** (`document_config.formatting.timeZone`, `Europe/Kyiv` by default; the same zone that dates the documents), both ends included: from the start of `startDate` to the end of `endDate` in that zone, independent of the server's own time zone and daylight saving. Must be real dates. 00:00 to 03:00 Kyiv time belongs to its own day, not to the previous UTC day |
| search | string, at most 100 after trimming | none | Matches the document number (`ILIKE`), the recipient's name and legal name (`ILIKE`; `%`, `_` and `\` are literal). A value of digits, with an optional leading `#` (up to 9 digits), also matches the order number exactly |
| sortBy | `created_at` \| `number` \| `document_type` \| `status` | `created_at` | Allowlist by own keys only (`__proto__`, `constructor` and the like are ignored, see `common/utils/sort-column.util.ts`; the same helper guards the orders, products, suppliers and recipients lists); any other value is ignored. `number` and `status` sort as stored (text / enum order) |
| sortOrder | `ASC` \| `DESC` | `DESC` | Ties break by document id in the same direction |

**Response** (200): `ReceiptListResponse`
```typescript
{
  data: DocumentListItem[],
  total: number,    // matches of the filters, not of the page
  offset: number,
  limit: number
}

// ReceiptProjection plus the order; nothing of ReceiptProjection changed.
type DocumentListItem = ReceiptProjection & {
  order: {
    id: string,
    order_number: number,
    status: "draft" | "confirmed" | "cancelled",
    recipient_name: string | null   // the recipient's current name, not the one frozen in the document
  } | null
}
```

---

### Receipt Retention

**GET** `/receipts/retention` (requires auth)

Reports the plan cap and the oldest candidate for retirement. Both waybill forms count together. A standard candidate is deleted. A primary candidate loses its PDF but keeps its row, number and order lock. Purged records no longer count. Declared before `GET /receipts/:id`.

**Query Params:**
- `type` (optional): one of `waybill`, `invoice`, `quote`, `act`, `sales_receipt`, `packing_list`, `return_note`. Defaults to `waybill`; any other value returns 400 `VALIDATION_ERROR`.

**Response** (200):
```typescript
{
  limit: number | null,        // null for unlimited retention
  count: number,               // generated documents with content
  action: "delete" | "purge",
  replaces: { id: string, number: string, order_id: string } | null  // oldest document of that type once count >= limit
}
```

---

### Get Receipt by ID

**GET** `/receipts/:id`

Retrieves receipt metadata and current status.

**Path Params:**
- `id` (string, UUID)

**Response** (200): `ReceiptProjection`

**Errors:**
- 404 `RECEIPT_NOT_FOUND`

---

### Get Receipt PDF

**GET** `/receipts/:id/pdf`

Downloads receipt as PDF file.

**Path Params:**
- `id` (string, UUID)

**Response** (200): Binary PDF file
- Content-Type: application/pdf
- Content-Disposition: `inline; filename="<ASCII fallback>"; filename*=UTF-8''<percent-encoded name>` (see *Download file names* below)

**Errors:**
- 404 `RECEIPT_NOT_FOUND`
- 400 — PDF file is not a valid PDF

**Download file names.** The name is `receipt-<number>.pdf` for a waybill and `<type>-<number>.pdf` for the others. Since a number may carry a prefix with non-Latin letters (`РФ-2026-000043`), `receipts/content-disposition.ts::pdfDisposition` writes an ASCII `filename` (every non-ASCII character, `"`, `\` and `%` becomes `_`) plus an RFC 5987 `filename*` with the exact name. Both PDF endpoints (`/receipts/:id/pdf` and `/public/receipts/:token/pdf`) use it; writing the raw name used to make Node throw on a non-Latin-1 header and answer 500.

**Printing uses this route.** There is no print endpoint: the web app opens this PDF in a new tab
and the user prints it from the browser's PDF viewer. `POST /receipts/:id/print` and
`GET /receipts/printers` (which ran `lp`/`lpr`/`lpstat` on the API host, where production has no
printers) and the error `RECEIPT_PRINT_FAILED` were removed on 2026-11-11.

---

### Void Receipt

**POST** `/receipts/:id/void`

Voids a receipt and unlocks its order for editing.

**Path Params:**
- `id` (string, UUID)

**Request Body** (optional, `ReceiptVoidRequest`):
```typescript
{ reason?: string }  // trimmed; at most 500 characters; omitted (or empty) leaves void_reason empty
```

**Response** (201): `ReceiptProjection` (status updated)

**Errors:**
- 404 `RECEIPT_NOT_FOUND`
- 400 `RECEIPT_IS_ALREADY_VOIDED`
- 409 `DOCUMENT_NOT_VOIDABLE` — a waybill, sales receipt or packing list that is still `processing` or `failed`: its void would close the order's slot for that type for good (those types are not reissued), so retry the generation instead. Invoices, acts, quotations and return notes are voided in any live status
- 400 (global validation pipe: `errorCode: "HTTP_EXCEPTION"`, `error` is a list of messages) — `reason` is not a string or is longer than 500 characters (`VoidReceiptDto`); it used to reach the database and answer 500

---

### Regenerate / replace Receipt PDF

**POST** `/receipts/:id/regenerate`

Empty body or `{ mode: "reproduce" }` queues reproduction from the frozen active snapshot (or retries a failed frozen candidate). **Compatibility change:** it no longer silently applies current account settings. Legacy trustworthy HTML uses known legacy PDF options; absent trustworthy content returns 409 `RECONSTRUCTION_REQUIRED` and preserves any active PDF.

Explicit replacement accepts `{ mode: "replace", expectedActiveRevision, config?, presetId?, presetRevision?, overrides?, logoAction?, confirmReconstruction? }` as JSON or the multipart draft envelope. Config and preset selection are mutually exclusive. Replacement of a legacy document without frozen transaction input requires `confirmReconstruction: true`; it does not assert historical fidelity. Reproduce rejects config/logo changes. A stale revision or running replacement returns 409.

**Response** (201): `ReceiptIssueResult` (`ReceiptProjection` plus the optional `warnings`, see *Create Document*; only `mode: "replace"` rebuilds the HTML and can warn). Limited to 20 a minute per user, counted together with the other issuing routes (`429 RATE_LIMITED`). Generated status/PDF remain active until a successful guarded promotion. Poll `replacement_status` (`processing`/`failed`/null) and `active_revision`; a successful replacement changes the PDF served by existing share links. Failure never deletes the old PDF or restores revoked tokens/void status.

**Errors:** 400 invalid body or reproduce with new configuration; 402 `TEMPLATE_PLAN_RESTRICTED`; 404 `RECEIPT_NOT_FOUND`; 409 stale revision/preset, running replacement or `RECONSTRUCTION_REQUIRED`; 413 request above 6 MiB or logo above 5 MiB.

---

### Generate Test Receipt Preview

**POST** `/receipts/test-preview`

Generates a test PDF using current user's settings (no order required).

**Response** (201): Binary PDF file
- Content-Type: application/pdf
- Inline preview of how receipts will look

**Errors:**
- 429 `RATE_LIMITED` — more than 10 previews a minute from this user
- 500 `PREVIEW_FAILED` `{ error: "Could not generate the preview", errorCode }` — the cause is only logged

---

### Generate Public Share Link

**POST** `/receipts/:id/share`

Creates a public token allowing unauthenticated access to receipt PDF. Concurrent creators receive
the same winning token; a concurrent void cannot be overwritten by a late share update.

**Path Params:**
- `id` (string, UUID)

A document of a deleted order is not found, and the token is written only while the order is still live (re-checked inside the UPDATE).

**Response** (201): `ReceiptShareResponse`
```typescript
{
  token: string,           // Share token
  url: string              // Full public URL (`<FRONTEND_URL>/r/<token>`)
}
```

**Errors:**
- 400 — the document is not `generated` (still processing, failed or void)
- 404 `RECEIPT_NOT_FOUND` — unknown id, another tenant's document, or its order was deleted

---

### Revoke Public Share Link

**POST** `/receipts/:id/share/revoke`

Persists SQL NULL for the share token. Public metadata and PDF requests using the revoked token
return 404. Voiding also clears the share token.

**Path Params:**
- `id` (string, UUID)

**Response** (201): `ReceiptProjection` with `public_token: null`

**Errors:**
- 404 `RECEIPT_NOT_FOUND`

---

## Subscription & Billing

`GET /api/v1/billing/config` is public and returns `{ billingEnabled: boolean }`.
`BILLING_ENABLED` defaults to false. When false, checkout, portal and signed webhook
POSTs return HTTP 503 with `errorCode: BILLING_DISABLED` and perform no payment or
subscription mutations. Subscription status/usage reads and existing plan limits remain
available. Direct webhook service entry points and scheduled canceled-plan downgrades
are also disabled. Enabling production billing requires all Creem settings (`CREEM_*`, see `backend-patterns.md`).


All endpoints require JWT auth.

File: `backend/src/modules/subscription/subscription.controller.ts` (7 endpoints)

### Get Subscription Status

**GET** `/subscription/status`

Returns current plan and usage metrics.

**Response** (200):
```typescript
{
  plan: "free" | "pro" | "business",     // effective plan: "pro" (Start) while the own trial runs
  paidPlan: "free" | "pro" | "business", // stored plan; billing (checkout, change-plan) works from it
  trial:
    | { status: "active", endsAt: string }  // free account inside its trial; ISO end
    | { status: "available" }               // never trialled, never paid: POST /subscription/trial starts it
    | { status: "unavailable" }             // never trialled, never paid, but a grant is refused now
    | null,                                 // nothing to offer: paid plan, trial used, or paid before
  usage: {
    productsCount: number,
    ordersThisMonth: number,   // orders created this UTC month, excluding cancelled and deleted ones
    recipientsCount: number
  },
  limits: {                             // the effective plan's row of PLAN_LIMITS, passed through
    maxProducts: number | null,         // null = unlimited
    maxOrdersPerMonth: number | null,
    maxRecipients: number | null,
    allowedTemplateIds: string[] | null,     // null = every template
    allowedDocumentTypes: string[] | null,   // null = every type
    documentsRetainedPerType: number | null, // null = all kept
    maxPresets: number,
    analyticsHistoryDays: number | null,     // null = whole history
    hasAttribution: boolean,                 // documents carry the "Made with ReceiptMaster" line
    features: {                              // analytics, profit, csvExport, logo, signoff,
      [feature: string]: boolean             // customNumbering, autoReceipt, suppliers, stockInsights
    }
  },
  billingStatus: string | null,       // "active", "trialing", "past_due", "scheduled_cancel", "paused", "canceled" (if subscribed)
  currentPeriodEnd: string | null,    // ISO date (if subscribed)
  hasBillingSubscription: boolean
}
```

`plan` and `paidPlan` are stored names: `pro` is sold as "Start" and `business` as "Pro".
Every plan check enforces `plan`; during the trial a paid card must go to checkout (never
`change-plan`), because `paidPlan` is still `free`.

`trial.status = "unavailable"` is derived, not stored: the account is free, has never had a trial
(`trial_ends_at` empty) and never paid (`creem_subscription_id` and `creem_event_at` empty), and a
grant would be refused right now because `TRIAL_ENABLED=false`, the daily cap is reached, this
client's IP subject already started 3 trials in 24 hours, or Redis cannot be read (the API then
refuses, see *Start Trial*). It turns back into `available` once
that changes. A refusal at registration therefore shows as `unavailable` on the status read that
follows it from the same client.

### Start Trial

**POST** `/subscription/trial` (200)

Starts the own 14-day Start trial for an account that has never had one and never paid. No card,
no charge; at the end the account is back on Free with its data kept. Same body as
`GET /subscription/status`, with `trial.status = "active"`. Throttled with `UserThrottlerGuard`:
5 requests a minute per account.

- 409 `TRIAL_NOT_ELIGIBLE`: already trialled (running or ended), on a paid plan, or has or had a
  paid subscription. Concurrent requests grant exactly one trial; the rest get this.
- 409 `TRIAL_UNAVAILABLE`: trials are switched off, the daily cap is reached, 3 trials already
  started from this IPv4 address or IPv6 /64 in 24 hours (parallel requests from one address
  start at most 3), Redis is unavailable so the address cannot be counted (fails closed, logged),
  or another grant held the grant lock for over 2 s. Nothing changes; status reports
  `trial.status = "unavailable"` (except for the short lock wait, which is not repeated).
- 429 `RATE_LIMITED` (with `retryAfterSeconds`).

New accounts get the trial at `POST /auth/register` under the same rules; a refusal or a failure
there never fails registration (the account starts on Free).

**Plan refusals (any endpoint).** A request the plan does not cover answers HTTP 402 with
`{ error, errorCode, ... }`:

| `errorCode` | Extra field | Raised by |
|---|---|---|
| `PRODUCT_LIMIT_EXCEEDED` | — | `POST /products` |
| `ORDER_MONTHLY_LIMIT_EXCEEDED` | — | `POST /orders`, Telegram order |
| `RECIPIENT_LIMIT_EXCEEDED` | `limit` | `POST /recipients`, Telegram order with a new buyer |
| `PRESET_LIMIT_EXCEEDED` | `limit` | creating a preset; generating from a preset on a plan with none |
| `TEMPLATE_PLAN_RESTRICTED` | — | choosing a template outside the plan |
| `DOCUMENT_TYPE_PLAN_RESTRICTED` | `documentType` | `POST /receipts/orders/:orderId/documents`, `replace` regeneration |
| `PLAN_FEATURE_RESTRICTED` | `feature` | logo or signature/stamp upload, numbering update, enabling auto-receipt, supplier create/update and linking, `GET /products/low-stock`, `GET /products/stock-value`, dashboard routes |

HTTP 410 `DOCUMENT_CONTENT_PURGED` (`id`) answers download, share and regeneration of a primary waybill, invoice,
act or return note whose file the plan's retention limit removed; such a document has
`purged: true` in every projection. `GET /receipts/retention` returns
`{ limit: number | null, count, action: "delete" | "purge", replaces }`.

Dashboard routes: without the `analytics` feature only `status-summary` and `total-turnover`
answer (the latter for the current UTC month); with `analyticsHistoryDays` the server clamps the
range. See `business-logic.md`, *Plans & Limits*.

---

### Create Checkout (Creem)

**POST** `/subscription/checkout`

Creates a Creem-hosted checkout for the plan's product and returns its URL. The user's id
goes to Creem as checkout `metadata.userId` (and `request_id`; `<userId>:nodiscount` for the
retry without a refused promo code). The account email prefills
the checkout. Only a successful call to this route records the `CHECKOUT_STARTED` audit
action. It indicates checkout creation, without confirming payment. Plan changes retain
their separate audit behavior.

Errors use `ApiErrors`:

- 400 `SUBSCRIPTION_ALREADY_EXISTS` while the user has a live subscription (any status but
  `canceled`), including a retained billing link after a full reversal. A free account inside
  the own trial has no subscription and checks out like any free account
- 400 validation error for an unknown plan or a `discountCode` outside the pattern below
- 429 `RATE_LIMITED`: more than 5 checkouts a minute for this account (`UserThrottlerGuard`)
- 502 `PAYMENT_PROVIDER_FAILED` on a Creem failure or an unexpected response
- 503 `BILLING_UNAVAILABLE` when billing is on but the API key or the plan's product id is
  missing (the gap is named in the log only)

**Request Body:**
```typescript
{
  plan: "pro" | "business",
  discountCode?: string   // ^[A-Za-z0-9_.-]{1,64}$, sent to Creem as discount_code
}
```

**Response** (201):
```typescript
{
  checkoutUrl: string,      // https URL on Creem; the frontend navigates the tab to it
  discountApplied: boolean  // false when no code was sent or Creem refused it
}
```

A refused code never blocks payment: when Creem answers 400 or 422 and the body mentions the
discount, the checkout is created once more without the code (under the distinct `request_id`
`<userId>:nodiscount`, so Creem cannot dedupe it against the refused attempt) and
`discountApplied` is `false`. Any other failure, with or without a code, is the usual 502. A
rejected code is logged only as `hmac:<16 hex>`, an HMAC-SHA256 under a key derived from
`JWT_SECRET` (context `promo-log:v1`).

---

### Get Customer Portal URL (Creem)

**POST** `/subscription/portal`

Returns a Creem customer portal link (payment method, invoices, cancel). 400
`SUBSCRIPTION_NOT_FOUND` when the user has no linked Creem customer and subscription; 502 and
503 as for checkout.

**Response** (201):
```typescript
{
  url: string             // Redirect user here
}
```

The app links to the portal only from the "payment failed" notice, where the card has to be
replaced. Plan changes and cancellation stay inside the app (below).

### Change Plan, Cancel, Resume (Creem)

All three act on the user's linked Creem subscription and answer **200** with the same body as
`GET /subscription/status`, read after the change. The row is updated from Creem's answer at
once (`creem_event_at` untouched), subject to the same payment reversal checks as webhooks.
After a full reversal, an account with continuing billing returns `hasBillingSubscription: true`
and a cancellable `billingStatus` such as `active`. Its `paidPlan` is `free` and
`currentPeriodEnd` is null. The user can cancel billing. Plan changes and resuming billing
require a paid plan. Scheduling cancellation leaves the plan free. Confirmed cancellation
clears both billing links and the status.

| Route | Body | Allowed `billingStatus` | What Creem is asked |
|---|---|---|---|
| **POST** `/subscription/change-plan` | `{ plan: "pro" \| "business" }` | `active`, `trialing` | `POST /v1/subscriptions/:id/upgrade`. A higher plan: `proration-charge-immediately` (the difference for the rest of the period is charged now). A lower plan: `proration-none` (no charge, no credit; the lower price from the next period) |
| **POST** `/subscription/cancel` | none | `active`, `trialing`, `past_due` | `POST /v1/subscriptions/:id/cancel` with `mode: "scheduled"`: the plan stays until the paid period ends |
| **POST** `/subscription/resume` | none | `scheduled_cancel` | `POST /v1/subscriptions/:id/resume` |

Errors:

- 400 `SUBSCRIPTION_NOT_FOUND`: no linked Creem subscription
- 400 `SUBSCRIPTION_PLAN_UNCHANGED`: `change-plan` to the plan the user is on
- 409 `SUBSCRIPTION_STATE_CONFLICT`: the status is not in the allowed column (e.g. a plan
  change while the cancellation is scheduled: resume first)
- 502 `PAYMENT_PROVIDER_FAILED`, 503 `BILLING_DISABLED` / `BILLING_UNAVAILABLE` as for checkout;
  nothing is stored when Creem fails

---

## Settings

All endpoints require JWT auth. Scoped to authenticated user.

File: `backend/src/modules/settings/settings.controller.ts` (30 endpoints)

### Receipt Design & Template

#### Get Receipt Design Settings

**GET** `/settings/receipt-design`

Returns current receipt customization settings, including `hasCustomReceiptTitle`. Blank/null stored titles are automatic: the receipt language and template determine their display title (Delivery/Proforma have specialized titles); an explicitly stored title such as `Invoice` remains custom. The unset Branded accent color resolves to `#3B82F6`.

**Response** (200): See `backend/src/modules/settings/dto/settings-response.dto.ts` ReceiptDesignResponseDto

---

#### Get Available Templates

**GET** `/settings/templates`

Lists all receipt templates available to user (filtered by plan).

**Response** (200):
```typescript
[
  {
    id: string,              // "standard", "compact", etc.
    name: string,
    description: string,
    category: string,
    features: string[],
    colors: string[],
    locked: boolean          // True if not allowed by current plan
  }
]
```

---

#### Get Template Setting

**GET** `/settings/template`

Returns user's currently selected template ID.

**Response** (200):
```typescript
{ data: { templateId: string } }
```

---

#### Set Template

**POST** `/settings/template`

Updates user's template selection. Validates the known nonempty template ID before checking the subscription plan (unknown IDs return 400 on every plan; locked known templates return 402).

**Request Body:**
```typescript
{ templateId: string }
```

**Response** (200):
```typescript
{ message: "Template setting updated successfully" }
```

**Errors:**
- 402 `TEMPLATE_PLAN_RESTRICTED` — Template not allowed on current plan

---

### Receipt Text & Display

#### Get Receipt Title

**GET** `/settings/receipt-title`

Returns current receipt title (e.g., a saved custom title, or the language default for a waybill without one: "Видаткова накладна" / "Расходная накладная" / "Delivery note"; the `delivery` style's default is "Накладна на відвантаження" / "Отгрузочная накладная" / "Shipping note").

**Response** (200):
```typescript
{ data: { title: string } }
```

---

#### Update Receipt Title

**POST** `/settings/receipt-title`

Sets custom receipt title (required string, at most 200 characters; blank/whitespace restores the automatic localized title).

**Request Body:**
```typescript
{ title: string }
```

**Response** (200):
```typescript
{ message: "Receipt title updated successfully" }
```

---

#### Get Template Language

**GET** `/settings/template-language`

Returns current receipt template language.

**Response** (200):
```typescript
{ data: { language: string } }  // e.g., "en", "ru", "uk"
```

---

#### Update Template Language

**POST** `/settings/template-language`

Sets template rendering language. Only `en`, `ru` and `uk` are accepted.

The language switch also moves the formatting that follows the language (`settings/document-config.ts::followDocumentLanguage`): the hour cycle (`h12` for English, `h23` otherwise) and the number locale (`en-US` / `ru-RU` / `uk-UA`) change with it unless the user chose them, i.e. unless the saved value differs from what the old language implies (the legacy number locale `ru-RU` counts as not chosen). Other formatting fields are kept.

**Request Body:**
```typescript
{ language: string }
```

**Response** (200):
```typescript
{ message: "Template language updated successfully" }
```

---

#### Update Footer Atomically

**POST** `/settings/footer`

Body: `{ footerTitle: string, footerSubtitle: string }` (both required, at most 500 characters each; blank strings clear the corresponding text). Validates both fields before one partial database upsert, so a failed request cannot save only one field. The existing individual footer routes remain compatible and update only their supplied column.

#### Get Footer Title

**GET** `/settings/footer-title`

Returns footer title text (appears at bottom of receipt).

**Response** (200):
```typescript
{ data: { footerTitle: string } }
```

---

#### Update Footer Title

**POST** `/settings/footer-title`

Sets footer title text.

**Request Body:**
```typescript
{ footerTitle: string }
```

**Response** (200):
```typescript
{ message: "Footer title updated successfully" }
```

---

#### Get Footer Subtitle

**GET** `/settings/footer-subtitle`

Returns footer subtitle/tagline.

**Response** (200):
```typescript
{ data: { footerSubtitle: string } }
```

---

#### Update Footer Subtitle

**POST** `/settings/footer-subtitle`

Sets footer subtitle.

**Request Body:**
```typescript
{ footerSubtitle: string }
```

**Response** (200):
```typescript
{ message: "Footer subtitle updated successfully" }
```

---

### Visual Customization

#### Get Primary Color

**GET** `/settings/primary-color`

Returns primary accent color used in receipt design.

**Response** (200):
```typescript
{ data: { primaryColor: string } }  // hex format, e.g., "#2563EB"
```

---

#### Update Primary Color

**POST** `/settings/primary-color`

Sets primary accent color for receipt.

**Request Body:**
```typescript
{ primaryColor: string }  // Must be valid hex: #RRGGBB
```

**Response** (200):
```typescript
{ message: "Primary color updated successfully" }
```

**Errors:**
- 400 `VALIDATION_ERROR` — Invalid hex color format

---

#### Upload Logo

**POST** `/settings/logo/upload`

Uploads company logo (replaces existing). File stored in Object Storage.

**Request:** Multipart form data
- `logo` (file) — Image file (JPG, PNG, GIF, SVG)
  - Max size: 5 MB
  - Exact MIME allowlist and real byte-format validation; mismatched MIME/bytes are rejected
  - PNG/JPEG/GIF/static SVG are normalized to PNG before storage (GIF first frame)
  - At most 4096 × 4096 input pixels per dimension, 16M decoded pixels; output fits within 2048 × 2048 (or 1024 × 1024 when needed to keep the normalized PNG under 5 MB)
  - SVG scripts, event handlers, foreign objects and external resources are rejected; local fragment references are supported
  - The stable `logos/logo-{userId}.png` key is overwritten after successful validation, without pre-deleting the existing object

**Response** (201):
```typescript
{
  message: string,
  filename: string,           // e.g., "logo-{userId}.png"
  originalName: string,
  size: number,               // bytes
  url: string,                // Object Storage URL
  userId: string
}
```

**Errors:**
- 400 — File format not supported (not image/*)
- 400 `REQUIRED_FIELD_MISSING` — the multipart body has no `logo` part
- 400 `HTTP_EXCEPTION` `"Too many fields"` — the body carries more than one text field (one stray text part up to 1 KiB is ignored, so a form with a text field and no file gets `REQUIRED_FIELD_MISSING`)
- 413 — File too large (> 5 MB)
- 500 `FILE_UPLOAD_FAILED` — Storage error

---

#### Get Logo

**GET** `/settings/logo`

Retrieves the selected immutable tenant logo as PNG, with legacy fixed-key reads normalized in memory until an authorized Save/generation copies them. GET never rewrites storage.

**Response** (200): Binary image file
- Content-Type: image/png
- Cache-Control: private, no-store

**Errors:**
- 404 — Logo not found

---

#### Check Logo Exists

**GET** `/settings/logo/exists`

Checks if user has an uploaded logo.

**Response** (200):
```typescript
{
  hasLogo: boolean,
  userId: string,
  message: string
}
```

---

#### Delete Logo

**POST** `/settings/logo/delete`

Removes user's logo.

**Response** (200):
```typescript
{
  message: "Logo deleted successfully",
  userId: string
}
```

**Errors:**
- 500 `FILE_DELETE_FAILED` — Storage error

---

### Business Information

#### Get Company Info

**GET** `/settings/company-info`

Returns all company/business information.

**Response** (200): See `backend/src/modules/settings/dto/settings-response.dto.ts` CompanyInfoResponseDto
- companyName, companyAddress, companyEmail, companyPhone
- companyTaxId, companyIban, companySwift, companyWebsite, companyTagline
- Requisites, `null` when not filled: companyTaxIdKind (`edrpou` | `rnokpp`), companyLegalForm,
  companyBankName, companyVatPayer, companyVatId, companySignatoryName, companySignatoryPosition,
  defaultPaymentTermDays

---

#### Update Company Info

**POST** `/settings/company-info`

Onboarding includes a nonblank tax ID with its inferred kind and normalizes a nonblank IBAN before saving. Clearing a previously entered value sends an empty string and clearing the tax ID also sends a null kind.

Updates only supplied company fields. At least one recognized field is required; optional blank strings clear values. Every supplied value must be a string. Name: 200 chars; address/tagline/website: 500; email: 254; phone/tax ID/IBAN/SWIFT: 100. Nonblank email and website receive format validation (HTTP(S), with or without explicit protocol).

**Request Body:**
```typescript
{
  companyName?: string,
  companyAddress?: string,
  companyEmail?: string,
  companyPhone?: string,
  companyTaxId?: string,
  companyIban?: string,
  companySwift?: string,
  companyWebsite?: string,
  companyTagline?: string,
  // Requisites: null (or "" for text) clears. Stored in columns, never in the document config.
  companyTaxIdKind?: "edrpou" | "rnokpp" | null,
  companyLegalForm?: string | null,          // trimmed, max 64
  companyBankName?: string | null,           // max 200
  companyVatPayer?: boolean | null,
  companyVatId?: string | null,              // 10 or 12 digits
  companySignatoryName?: string | null,      // max 255
  companySignatoryPosition?: string | null,  // max 255
  defaultPaymentTermDays?: number | null     // integer 1..365
}
```

When `companyTaxIdKind` and `companyTaxId` arrive in one request, the number must match the kind
(8 digits ЄДРПОУ, 10 РНОКПП; 400 otherwise). `companyTaxId` and `companyIban` stay free text.

**Response** (200):
```typescript
{ message: "Company information updated successfully" }
```

---

### Terms & Conditions

#### Get Payment Terms

**GET** `/settings/payment-terms`

Returns payment terms text (shown on receipts).

**Response** (200):
```typescript
{ data: { paymentTerms: string } }
```

---

#### Update Payment Terms

**POST** `/settings/payment-terms`

Sets payment terms (max 500 chars).

**Request Body:**
```typescript
{ paymentTerms: string }
```

**Response** (200):
```typescript
{ message: "Payment terms updated successfully" }
```

**Errors:**
- 400 `VALIDATION_ERROR` — Must be string, max 500 chars

---

#### Get Delivery Terms

**GET** `/settings/delivery-terms`

Returns delivery terms text.

**Response** (200):
```typescript
{ data: { deliveryTerms: string } }
```

---

#### Update Delivery Terms

**POST** `/settings/delivery-terms`

Sets delivery terms (max 500 chars).

**Request Body:**
```typescript
{ deliveryTerms: string }
```

**Response** (200):
```typescript
{ message: "Delivery terms updated successfully" }
```

**Errors:**
- 400 `VALIDATION_ERROR` — Must be string, max 500 chars

---

### Onboarding

#### Get Onboarding Status

**GET** `/settings/onboarding-status`

Returns whether user has completed initial onboarding, and the account's business mode.
Without a settings row it answers `{ completed: false, businessMode: "goods" }` and creates no row.
Clients should treat a missing `businessMode` (older server) as `goods`.

**Response** (200):
```typescript
{ data: { completed: boolean, businessMode: "goods" | "service" } }
```

---

#### Complete Onboarding

**POST** `/settings/onboarding-complete` (`UserThrottlerGuard`, 10 per 60 s per user)

Marks onboarding as complete. The optional body saves the business mode chosen in the wizard's first
step; an empty body (or none) keeps the stored mode.

**Request Body** (optional, strict):
```typescript
{ businessMode?: "goods" | "service" }
```

**Response** (201):
```typescript
{ data: { completed: true } }
```

**Errors:**
- 400 `VALIDATION_ERROR` — unknown `businessMode` or an extra field
- 429 `RATE_LIMITED` — over the throttle

---

#### Update Business Mode

**PUT** `/settings/business-mode` (requires auth; `UserThrottlerGuard`, 10 per 60 s per user)

Changes the account's UI preference (navigation labels, default kind of new items, repeat
candidates). It converts no products and the server enforces nothing with it. Tenant-scoped via
the user's own settings row (created if missing).

**Request Body** (strict):
```typescript
{ businessMode: "goods" | "service" }
```

**Response** (200):
```typescript
{ businessMode: "goods" | "service" }   // echoes the saved value; no `data` envelope
```

**Errors:**
- 400 `VALIDATION_ERROR` — missing or unknown `businessMode`, or an extra field
- 429 `RATE_LIMITED` — over the throttle

---

### Auto-generate receipt on confirm

Account flag (`user_settings.autoGenerateReceipt`, default `false`). When on, `PATCH /orders/:id/confirm` and `POST /orders/batch-approve` queue the default receipt for each newly confirmed order.

#### Get Auto-Receipt Flag

**GET** `/settings/auto-receipt`

**Response** (200):
```typescript
{ data: { enabled: boolean } }
```

---

#### Set Auto-Receipt Flag

**POST** `/settings/auto-receipt`

**Request Body:** `{ enabled: boolean }` (strict; other keys → 400 `VALIDATION_ERROR`)

**Response** (200):
```typescript
{ data: { enabled: boolean } }
```

### Document numbering

Per document type (`waybill`, `invoice`, `quote`, `act`, `sales_receipt`, `packing_list`, `return_note`) an account can choose how the next numbers look and where the counter starts. Business rules: [business-logic.md → Document numbers](./business-logic.md). The routes live in the receipts module (`receipts/document-numbering.controller.ts`).

#### Get Numbering Settings

**GET** `/settings/document-numbering`

**Response** (200) — all seven types, always, with the historical default for a type that was never configured:
```typescript
{ types: NumberingSetting[] }

type NumberingSetting = {
  documentType: DocumentType,
  prefix: string,        // 0 to 16 characters, default ""
  padding: number,       // 1 to 9, default 6
  includeYear: boolean,  // default true
  resetEveryYear: boolean, // default false: the counter restarts every calendar year (document time zone); nextValue/minStart then describe the current year
  nextValue: number,     // the counter value the next document gets (for a waybill: higher of document_counters and users.receipt_counter, plus 1)
  minStart: number,      // lowest startNumber that is still accepted; equals nextValue
  nextNumber: string     // preview, e.g. "РФ-2026-000043"
}
```

---

#### Set Numbering Format

**PUT** `/settings/document-numbering/:type`

**Request Body:**
```typescript
{
  prefix: string,        // trimmed; letters, digits, . _ - and space only; at most 16; MUST NOT end with a digit; no / \ " or control characters
  padding: number,       // integer 1..9
  includeYear: boolean,
  resetEveryYear?: boolean, // omitted: the saved value is kept (false for an account that never set it); true requires includeYear: true
  startNumber?: number   // integer 1..2_000_000_000; only raises the counter so that the next number is this one (with resetEveryYear: this year's counter, and every later year starts at it)
}
```
Format printed: `prefix + separator + (includeYear ? "<year>-" : "") + String(value).padStart(padding, "0")`, the year being the one in the document's time zone and `separator` a `"-"` inserted only when the trimmed prefix ends in a letter or digit (`"КП"` prints `КП-2026-000001`; `"РФ-"`, `"A."` are used as typed). Numbers already issued are never rewritten. With the defaults (`""`, 6, `true`) that is exactly the old `2026-000042`.

**Response** (200): `NumberingSetting` (the saved one).

**Errors:**
- 400 `VALIDATION_ERROR` — the message names the field (`prefix`, `padding`, `includeYear`, `resetEveryYear` (not a boolean, or true without `includeYear`) or `startNumber`) or `type` (unknown document type)
- 409 `NUMBERING_START_TOO_LOW` — `startNumber` would reuse a number already issued. Body: `{ error, errorCode, minStart }`; `minStart` is the lowest start that is accepted. Nothing is saved (not even the format)

The change applies to documents drawn after it; issued documents keep their number. A retry of a failed document keeps its number. A voided invoice, act or quotation issued again gets a number in the format that applies at that moment.

---

### Signature and stamp

Account-level images printed on documents whose style has a signature block (`capabilities.signoff` in `GET /settings/templates`: `standard`, `classic`, `minimal`, `corporate`). Business rules: [business-logic.md → Signature and stamp](./business-logic.md).

**SignoffImage** = `{ assetId: string, width: number, height: number, bytes: number, updatedAt: string }` (the stored, normalized PNG; a new upload is a new asset).

#### Get State

**GET** `/settings/signoff` → `{ signature: SignoffImage | null, stamp: SignoffImage | null }`

#### Get Image

**GET** `/settings/signoff/:kind/image` — `kind` is `signature` or `stamp` (anything else is `400`, on every `/settings/signoff/:kind` route).

**Response** (200): the stored PNG with `Content-Type: image/png`, `Cache-Control: private, no-store`, `X-Content-Type-Options: nosniff`. 404 when not set. 404 `FILE_NOT_FOUND` ("The stored signature image is missing") when the image is set but its object is gone from storage (it was a 500). Needs the bearer token, so a client fetches it as a blob rather than through an `<img src>`.

#### Replace

**PUT** `/settings/signoff/:kind` — `multipart/form-data` with exactly one part, the file field `file`. No other fields.

**Response** (200): `SignoffImage`.

**Errors:**
- 400 `VALIDATION_ERROR` (message names `signature` or `stamp`) — not a PNG or JPEG, the file's first bytes do not match its declared type, a side outside 32..4096 px, animated PNG, undecodable, or no `file` part (`REQUIRED_FIELD_MISSING`)
- 400 `HTTP_EXCEPTION` `"Too many fields"` — the body carries more than one text field (one stray text part up to 1 KiB is ignored; without a file that is `REQUIRED_FIELD_MISSING`)
- 413 — file above 2 MiB (refused while streaming, before decoding)
- 429 `RATE_LIMITED` — more than 10 uploads a minute from this user (counted per user, not per address)

The error text is `Validation error for <kind>: Use a PNG or JPEG image, 32 to 4096 px on each side, up to 2 MB`. The server decodes in memory, applies the EXIF orientation, drops all metadata (EXIF, GPS, ICC), fits the image inside 800 x 300 (signature) or 600 x 600 (stamp) without enlarging, and stores a PNG of at most 256 KiB.

#### Remove

**DELETE** `/settings/signoff/:kind` → 204, idempotent (also when nothing was set). Documents already issued keep their images; the stored object is deleted by scheduled cleanup after a 24-hour grace.

---

## Public Tools

`POST /public/tools/documents` accepts anonymous JSON and returns a PDF for one of six generators. Objects reject unknown keys. Strings are trimmed and reject control, format, private-use and unpaired surrogate characters.

| Field | Accepted value |
|---|---|
| `tool` | Required slug from the table below. |
| `number`, `issueDate` | Optional number of 1–30 letters, digits, spaces or `._/№-` (default `1`). Optional calendar date in `YYYY-MM-DD`, from 90 days before to 31 days after today in Europe/Kyiv (default today). |
| `seller` | Required `name` (1–200), `taxId` (8 or 10 digits) and boolean `vatPayer`. A payer supplies `vatId` (10 or 12 digits). Optional `address` (≤300), `bankName` (≤200) and Ukrainian `iban` (checksum validated, spaces allowed, ≤64 raw characters). Invoices require the IBAN. The renderer prints supplied `signatoryName` and `signatoryPosition` (≤100 each). Acts require both. |
| `buyer` | Required `name` (1–200), optional `taxId` (8 or 10 digits) and `address` (≤300). |
| `items` | 1–30 lines with `name` (1–200), integer `qty` (1–1,000,000) and integer `unitPriceCents` (0–100 billion). Each line and the grand total are capped at 100 billion cents. The grand total must be positive. |
| `invoice` | Optional for invoices only. `paymentTermDays` accepts integers 1–365 and defaults to the product's five-day term. |
| `act` | Optional for acts only. Optional `contractRef` (≤200). Supply both calendar dates `periodFrom` and `periodTo` or omit both. The end can equal or follow the start. |
| `quote` | Optional for quotes only. Optional `validUntil` from the issue date through 365 days later, inclusive (default +14 days). Optional `paymentTerms` and `deliveryTerms` each accept 1–300 characters. |
| `currency`, `seller.swift` | Required only for `invoice-fop`. Use `USD` or `EUR` and uppercase Ukrainian SWIFT/BIC matching `^[A-Z]{4}UA[A-Z0-9]{2}([A-Z0-9]{3})?$`. |
| `website` | Optional empty honeypot. |

| Tool | PDF and filename prefix | Additional requirements | Forbidden fields |
|---|---|---|---|
| `rakhunok-na-oplatu` | Ukrainian invoice, UAH, `rakhunok-` | `seller.iban` | `act`, `quote`, `currency`, `seller.swift` |
| `akt-vykonanykh-robit` | Ukrainian act, UAH, `akt-` | `seller.signatoryName`, `seller.signatoryPosition` | `invoice`, `quote`, `currency`, `seller.swift` |
| `vydatkova-nakladna` | Ukrainian primary waybill, UAH, `nakladna-` | Base fields only | `invoice`, `act`, `quote`, `currency`, `seller.swift`, `seller.iban`, `seller.bankName` |
| `tovarnyi-chek` | Ukrainian non-fiscal sales receipt, UAH, `chek-` | None | `invoice`, `act`, `quote`, `currency`, `seller.swift` |
| `komertsiyna-propozytsiya` | Ukrainian quote, UAH, `kp-` | None | `invoice`, `act`, `currency`, `seller.swift` |
| `invoice-fop` | English invoice, USD or EUR, `invoice-` | `currency`, `seller.iban`, `seller.bankName`, `seller.swift`, `seller.address`, `buyer.address`, `seller.vatPayer: false` | `act`, `quote`, `seller.vatId`, `buyer.taxId` |

For `invoice-fop` only, the bank name accepts 1–120 letters, numbers, spaces or punctuation from `.,&'"()/-`. After removing whitespace, dots and hyphens, the server rejects names containing six or more digits in total or IBAN-like tokens matching `/[A-Z]{2}\d{2}[A-Z0-9]{10,}/i`. It appends the validated SWIFT/BIC to the bank line.

A successful request returns 200 `application/pdf` with `Cache-Control: private, no-store`, `X-Robots-Tag: noindex` and an attachment filename using the listed prefix, sanitized number and `.pdf`. A 400 field validation error includes `error`, `errorCode: "VALIDATION_ERROR"` and the dotted `field` (for example `act.periodTo` or `items.2.qty`). A 429 includes `errorCode: "RATE_LIMITED"`, `retryAfterSeconds` and a matching `Retry-After` header.

## Public Receipts

No authentication required. Public access via share tokens.

File: `backend/src/modules/receipts/public-receipts.controller.ts` (2 endpoints)

### Get Public Receipt Data

**GET** `/public/receipts/:token`

Retrieves receipt data using a 64-character hexadecimal share token (no auth). Access is limited
to the generated receipt and its order/items/recipient; the token grants no writes or access to
other data from the owner. Malformed, revoked and void tokens return 404. Both public endpoints send
`X-Robots-Tag: noindex, nofollow` and `Cache-Control: private, no-store` (a shared cache must not keep a copy past a revocation), on error responses of the PDF endpoint too (set before the lookup). The share page `/r/:token` carries `<meta name="robots" content="noindex">`; `robots.txt` deliberately does not disallow `/r/` (a crawler blocked there never sees the noindex), only `/api/`.

**Path Params:**
- `token` (string) — Public share token from `/receipts/:id/share`

**Response** (200): Receipt metadata. The top-level boolean `hasAttribution` reflects the owner’s current plan at request time and controls the registration link on the share page. `receipt` carries `id`, `number`, `document_type` (since
2026-11-10; the share page names the downloaded PDF `<type>-<number>.pdf`, a waybill `receipt-<number>.pdf`,
as `GET /receipts/:id/pdf` does), `status`, `created_at` and the projected `order`.

**Errors:**
- 404 — Receipt not found or share link revoked
- Rate limited to 20 requests/min per IP

---

### Download Public Receipt PDF

**GET** `/public/receipts/:token/pdf`

Downloads receipt PDF using public share token (no auth).

**Path Params:**
- `token` (string)

**Response** (200): Binary PDF file
- Content-Type: application/pdf
- Cache-Control: `private, no-store`
- Content-Disposition: `inline; filename="<ASCII fallback>"; filename*=UTF-8''<name>` (same helper as the authenticated download)
- The PDF contains the signature and stamp images the document was issued with, when its style prints them (they are embedded in the frozen HTML; the JSON data of `GET /public/receipts/:token` never carries images)

**Errors:**
- 404 `NOT_FOUND` — Receipt not found or share link revoked
- 404 `FILE_NOT_FOUND` — its stored file is missing: the body is always the fixed `File not found: receipt PDF`; the storage path (bucket, key, account id) is only written to the server log
- 500 `INTERNAL_SERVER_ERROR` — anything unexpected (storage outage), with the generic message
- 429 `RATE_LIMITED` — more than 20 requests/min per IP

Every error is the standard `{ error, errorCode }` body (until 2026-11-10 this route answered
`{ error }` without a code) and keeps the `X-Robots-Tag` / `Cache-Control` headers.

---

## Test & Development Endpoints

**Template previews** — authenticated sample-data rendering without creating orders or receipts.

File: `backend/src/modules/receipts/controllers/pdf-test.controller.ts` (1 endpoint)

This JWT-guarded endpoint serves the settings/onboarding template gallery. It uses shared translations and fonts and does not persist sample data. The controller is registered unconditionally, so the route is reachable in production by any signed-in user; it renders HTML only (no Playwright) and is not limited.

The sample-data test PDF (`/pdf-test/generate-test-pdf`, GET and POST) is no longer routed (404 since 2026-11-11): no page used it, and it let any signed-in user start Playwright renders. `PdfTestController.generateTestPdf` stays as a plain method for `backend/test/verify-receipt-templates.ts`, which renders each template's production PDF options (including the content-sized 80 mm Thermal roll) through it. **Valid templates** for the preview: standard, compact, classic, modern, elegant, vintage, tech, wave, minimal, corporate, thermal, dark, branded, delivery, proforma; **valid languages:** en, ru, uk. Invalid values return HTTP 400.

---

### Preview Template (GET)

**GET** `/pdf-test/preview-template`

Renders the same prepared sample data as localised HTML, including selected-language `lang`, shared fonts, Delivery signature labels and Proforma labels/watermark. No PDF or stored receipt is created.

**Query Params:**
- `template` (string, optional)
- `logo` (boolean, optional)
- `language` (string, optional)

**Response** (200): HTML document
- Content-Type: text/html

---

## Webhooks

### Creem Billing Webhook

**POST** `/creem/webhook` (no API prefix; no auth required)

Inbound webhook from Creem. Signature-verified.

**Headers:**
- `creem-signature` (required) — hex HMAC-SHA256 of the raw request body
  - Secret: `CREEM_WEBHOOK_SECRET` env var

**Request Body:** Creem event envelope
- `id` — Event id (`evt_...`; automatic retries keep it)
- `eventType` — e.g. "subscription.paid", "subscription.canceled"
- `created_at` — event time in epoch milliseconds
- `object` — a subscription, checkout, refund or dispute

**Response** (200):
```typescript
{ ok: true }
```

**Failures:**
- 400 `WEBHOOK_SIGNATURE_INVALID` — missing/invalid signature or no raw body
- 400 `WEBHOOK_PAYLOAD_INVALID` — a signed body that is not a Creem event envelope
- 503 `BILLING_DISABLED` — billing is off
- 503 `BILLING_UNAVAILABLE` — `CREEM_WEBHOOK_SECRET` is missing (Creem retries after the fix)
- 500 — processing failed (e.g. the database); Creem retries (30 s, 5 min, 30 min, 6 h)

A signed event whose `object` has an unexpected shape is logged as an error and answered
200 because retrying would carry the same payload. The envelope time orders status updates.
For distinct payments, provider payment dates determine which payment is newer. Manual
resends have fresh envelope timestamps. A newer payment delivered after a later event of
its own subscription never changes the stored status or paid plan (a canceled subscription
stays canceled); one for another or no linked subscription applies only while its period
runs. Refunds and disputes are processed regardless of
event time and deduplicated by kind and provider object ID.

**Rate Limiting:**
- 60 requests/min per endpoint

**Events Handled:**

| Event | Effect |
|---|---|
| `checkout.completed` (with a subscription), `subscription.active`, `subscription.paid`, `subscription.trialing` | Link the subscription to the user and set the plan from the product id |
| `subscription.update` | Sync plan, status and period end |
| `subscription.scheduled_cancel` | Status `scheduled_cancel`; plan kept until the period ends |
| `subscription.canceled`, `subscription.paused` | Status `canceled` / `paused`; the hourly cron moves the user to free after `current_period_end` (a paused row already free after a refund keeps its link). Delivered before the payment that links the row, the status is stored on the free row of `metadata.userId`, without access |
| `subscription.past_due`, `subscription.unpaid` | Status `past_due`; plan kept |
| `refund.created` | Record successful refunds. Full reversal of the current payment immediately ends paid access. Partial refunds accumulate per transaction |
| `dispute.created` | Record the dispute, keep access and alert the owner once |
| anything else (including `subscription.expired`) | Logged only |

The payment comes from `order.transaction` at checkout and `last_transaction.id` on
`subscription.paid`. A reversed payment cannot grant access on replay or through a later
status or management response without a transaction ID. A distinct newer payment can.
An undated first payment grants silently. An undated payment blocked by an existing
payment or reversal triggers operator review. Before a payment ID is linked, grants
and reversals for the same subscription apply unless the transaction belongs to a
past period. A cancellation does not prevent a full refund or confirmed dispute loss
from ending paid access immediately. A full refund of a newer renewal ends
access even before the renewal webhook arrives. A later checkout or payment can still link uncanceled billing
without granting access. The own Start trial keeps its original end date.
A reversal keeps the provider status (`paused` stays `paused`). On such a retained link a
newer status event stores its status and event time without access (a resume restores
`active`, a cancellation unlinks), so an older payment delivered afterwards stays ending.
A payment sent before the row's last event, for a subscription the row is not linked to
(for example after a refund or the hourly cron unlinked it), grants only a period that is
still running, and only as `canceled`: the hourly cron ends it at `current_period_end`
unless a newer event restores `active`. Each such grant raises a `creem_payment_review`
alert.

Creem sends no dispute outcome event. For a confirmed loss, run
`node dist/modules/creem/creem-dispute-lost.cli.js <disp_id>` once in the built backend
using the recorded provider dispute ID. Repeats are safe. A win needs no action.
See [billing procedures](business-logic.md#3-subscription--billing-creem) for ongoing billing
and operator alerts.

**See Also:** `backend/src/modules/creem/creem.service.ts` for event handling, `creem.webhook.ts` for the signature and payload schemas.

---

### Telegram Bot Webhook

**POST** `/tg/webhook` (no API prefix; no auth required)

Inbound webhook from Telegram Bot API.

**Headers:**
- `x-telegram-bot-api-secret-token` (optional) — Webhook secret token
  - Secret: `TELEGRAM_WEBHOOK_SECRET` env var (optional)

**Request Body:** Telegram Update
```typescript
{
  update_id: number,
  message?: { /* Telegram Message object */ },
  // ... other update fields
}
```

**Response** (200):
```typescript
{ ok: true }
```

**Signature Verification Failure (if secret configured):**
- 403 `Forbidden` — Invalid or missing secret token

**Note:** The Telegram module is for bot integration and messaging; exact functionality depends on `TelegramService` implementation. See `backend/src/modules/telegram/telegram.service.ts`.

---

## Health & Utility

### Health Check

**GET** `/health`

No auth required. Returns API status.

**Response** (200):
```typescript
{
  status: "ok",
  timestamp: Date
}
```

---

## Error Response Format

All errors follow this shape (`ApiErrorResponse` in the OpenAPI contract):

```typescript
{
  error: string,      // User-friendly message (no SQL, stack traces, or internals)
  errorCode: string   // Machine-readable code (e.g., "ORDER_NOT_FOUND", "PRODUCT_LIMIT_EXCEEDED")
  // Some errors add machine-readable fields, e.g. DOCUMENT_REQUISITES_MISSING: fields[], warnings[]
}
```

`GlobalExceptionFilter` builds the default error body. Public tools customize routed 4xx errors. Plain Nest HTTP exceptions get `errorCode: "HTTP_EXCEPTION"` unless the exception object carries its own `errorCode` (e.g. `RECONSTRUCTION_REQUIRED`); other extra fields such as `revision` are dropped. An `ApiErrorResponse` with `details` (e.g. `DOCUMENT_REQUISITES_MISSING`) spreads them into the body. Class-validator DTO failures can put an array of messages in `error`. Any other error — a database `QueryFailedError`, a runtime exception — is answered `500 { error: "Internal server error", errorCode: "INTERNAL_SERVER_ERROR" }`; its original message and stack are only logged.

Input refused before any handler or validation runs, on every route:
- 413 `PAYLOAD_TOO_LARGE` (`"Request body is too large"`) — a JSON body above express's default limit (100 KB). Other body-parser client errors keep their own 4xx with `HTTP_EXCEPTION`; malformed JSON is 400 `HTTP_EXCEPTION`.
- 400 `VALIDATION_ERROR` — a NUL character (`\u0000`) in any string or key of a body, query or route parameter (`Validation error for search: must not contain the NUL character`), or a body nested deeper than 32 levels (`RejectUnsafeInputPipe`).
- 429 `RATE_LIMITED` — every throttled route answers `{ error, errorCode: "RATE_LIMITED", retryAfterSeconds }` with a `Retry-After` header (see *Rate Limiting*).
- 401 `UNAUTHORIZED` — a JWT whose signature is valid but whose `sub` is not a user id (uuid).

Common HTTP status codes:

| Code | Meaning |
|------|---------|
| 200 | Success |
| 201 | Resource created |
| 400 | Bad request (validation error, invalid state transition) |
| 401 | Unauthorized (invalid/missing JWT) |
| 402 | Payment required (plan limit exceeded, feature restricted) |
| 403 | Forbidden |
| 404 | Not found |
| 409 | Conflict (duplicate, state error) |
| 429 | Too many requests (rate limited) |
| 500 | Internal server error |

---

## Pagination

All list endpoints return paginated results:

```typescript
{
  data: T[],
  meta: {
    total: number,   // Total records matching filter
    page: number,    // For convenience (computed from offset/limit)
    limit: number    // Records per page
  }
}
```

**Defaults:** `limit: 10, offset: 0`

**Max limit:** `1000`

To fetch next page: `offset = current_offset + limit`

---

## Rate Limiting

There is **no global API throttle**: `ThrottlerModule.forRoot([{ ttl: 60000, limit: 30 }])` only
supplies defaults, and no `APP_GUARD` applies them, so a route is limited only when it carries a
throttler guard. Per-route limits:

- Per client (IPv4 / IPv6 /64) via `PublicToolsThrottlerGuard`: `POST /public/tools/documents` 6 per 60 s. Each process admits one tool request at a time and budgets 20 starts per rolling minute. Routed 4xx failures return their budget slot. Active PDF renders take priority.
- Per client IP (`ThrottlerGuard`): login and register 5 per 60 s each, `/auth/refresh` 20 per 60 s,
  `/public/receipts/*` 20 per 60 s, Creem webhook 60 per 60 s
- Per signed-in user (`UserThrottlerGuard`): document issuing 20 per 60 s in one bucket,
  `POST /receipts/test-preview` 10 per 60 s, `POST /receipts/preview` 30 per 60 s,
  `PUT /settings/signoff/:kind` 10 per 60 s, `POST /orders/:id/repeat` 10 per 60 s,
  `POST /subscription/trial` 5 per 60 s, `POST /subscription/checkout` 5 per 60 s

In front of the API, the production nginx (`frontend/nginx.conf`, `limit_req zone=api`) allows
each client 10 requests/s on `/api/` with a burst of 40 (`nodelay`); beyond that nginx answers
itself, before the request reaches the API, with `429 {"error", "errorCode": "RATE_LIMITED",
"retryAfterSeconds": 1}` and `Retry-After: 1`. Preflight `OPTIONS`, `/socket.io/` and
`/creem/webhook` are not limited. (Until 2026-11-11 this limit lived only in an unused
`nginx/nginx.conf`, so production had none.)

"Client" and "IP" mean the real client address. Production sits behind Cloudflare: nginx restores
the address from `CF-Connecting-IP`, but only when the TCP peer is in Cloudflare's published ranges
(`set_real_ip_from` in `frontend/nginx.conf`; a direct request to the origin keeps its own
address and cannot choose one). The API trusts exactly one proxy hop, that nginx, which appends
the restored address as the last `X-Forwarded-For` entry; entries a client writes itself are
ignored. Before 2026-11-11 nginx did not restore it, so every per-IP limit counted per Cloudflare
edge.

Every API throttle answers `429 { error, errorCode: "RATE_LIMITED", retryAfterSeconds }` with a
`Retry-After` header (seconds). The stock `ThrottlerGuard`'s `ThrottlerException` is turned into
that body by `GlobalExceptionFilter`; until 2026-11-10 it was
`{ error: "ThrottlerException: Too Many Requests", errorCode: "HTTP_EXCEPTION" }`.

---

## WebSocket (Receipt Generation Progress)

File: `backend/src/modules/receipts/receipts.gateway.ts`; client: `frontend/src/hooks/useReceiptSocket.ts`.

**Connection:** socket.io namespace `/receipts` (transport path `/socket.io/`, proxied by
`frontend/nginx.conf`), e.g. `io("https://receiptmaster.org/receipts", { auth: { token } })`.

**Auth:** the access JWT in `auth.token` of the handshake, or an `Authorization: Bearer <token>`
header. The connection is refused (server-side disconnect) without a token, with an invalid or
expired one, with one whose account is missing or inactive, or with one revoked by logout or a
password change (stale `tv` claim, see *Authentication*). A connected socket joins the room
`user:<userId>`; there are no client-to-server messages (no subscribe/join).

Before each event is sent, the user's sockets in this process are checked against the account's
current `token_version`; a socket that connected with an older version (its user logged out or
changed the password since) is disconnected instead of receiving it. A user's events keep their
order. With several backend replicas, a replica only reaches the sockets connected to it (there is
no shared socket.io adapter), so events from another replica are not delivered.

**Events** (server → client, only to the owner's sockets):

```typescript
// receipt.progress
{ receiptId: string, orderId: string, progress: number /* 0-100 */, stage: string }

// receipt.completed
{ receiptId: string, orderId: string, pdfUrl?: string, receiptNumber: string }

// receipt.failed
{ receiptId: string, orderId: string, error: string }
```

---

## See Also

- [backend-patterns.md](./backend-patterns.md) — How to extend the API
- [business-logic.md](./business-logic.md) — Domain rules and flows
- [frontend.md](./frontend.md) — Frontend client documentation (peer agent)

## Versioned document configuration and previews

All routes require JWT auth. New read routes reject unknown query parameters; UUID paths, complete configs, partial overrides and write bodies use strict Zod validation. Complete V1 config includes company fields, template ID, document language, automatic/custom title (custom text must contain non-whitespace characters; literal `Invoice` stays custom), footer/accent/terms, tenant logo reference/layout, per-contact visibility and bounded Intl formatting. Unsupported values are retained. Logo bytes/storage keys are never config fields.

- `GET /settings/document-config` → `{ data: { config, revision } }`, without creating a settings row.
- `PUT /settings/document-config` → committed `{ data: { config, revision } }`; requires `expectedRevision`. A stale save returns 409 with `errorCode: "DOCUMENT_REVISION_CONFLICT"` (the current revision is not included, so clients reload it with `GET`); the UI shows the reload/compare/discard block only for that code, while other errors (validation, limits) appear next to the Save button. Preset update/delete and receipt regeneration report stale revisions as a plain 409 (`HTTP_EXCEPTION`).
- `GET /settings/document-presets` → `{ data: [{ id, name, revision, updated_at }] }` summaries.
- `GET /settings/document-presets/:id` → editable `{ data: { id, name, revision, config } }`.
- `POST /settings/document-presets` → create with `name` and draft.
- `PUT /settings/document-presets/:id` → update with `name`, draft and `expectedRevision`.
- `DELETE /settings/document-presets/:id` → JSON `{ expectedRevision }`, returns `{ data: { deleted: true } }`.
- `POST /receipts/preview` → actual PDF bytes, `private, no-store`; complete unsaved draft plus optional authorized `orderId` (sample data otherwise). No persistence. At most two expensive previews concurrently per process and one per user (429 "Preview busy; retry shortly" while busy), and 30 previews a minute per user (`429 RATE_LIMITED`).

Draft writes/preview accept multipart `payload` containing JSON plus optional `logo` file: one file ≤5 MiB, payload ≤64 KiB, bounded fields/parts/headers. `logoAction` is `keep` (default), `replace` (requires file) or `remove` (forbids file). Unknown fields/parts, MIME/byte mismatch, unsafe SVG and out-of-range values are rejected. JSON bodies work when no file is supplied.

Formatting `dateStyle` is `numeric | short | medium | long`. Legacy defaults use `numeric` (four-digit year, original numeric date/time presentation), medium time, language-resolved hour cycle and the fixed default timezone `Europe/Kyiv` (`DEFAULT_DOCUMENT_TIME_ZONE`) for accounts without saved formatting. Stored explicit styles are not rewritten. Blank custom titles return friendly 400 validation; the old receipt-title endpoint still accepts blank as an automatic-title reset.

Account Save needs a complete config; preset create/update use complete copies. Generation/replacement can use `config` or `presetId`+`presetRevision`, followed by partial `overrides`. Effective template entitlement is enforced. Presets have 1–80 character trimmed names, maximum 20 per tenant and bounded revisions. Foreign-tenant preset/logo IDs are rejected. Saving/selecting presets does not change defaults.

`GET /settings/templates` includes typed `capabilities`: actual company/recipient bindings, money, accent (Branded only), terms (Proforma only), generated timestamp, A4/Thermal paper, `signoff` (boolean: the style prints the account's signature and stamp image; true only for standard/classic/minimal/corporate), `documentTypes` (the document types the style can carry: always `waybill`, plus `invoice`, `act`, `sales_receipt`, `packing_list`, `quote` and `return_note` for standard/classic/minimal/corporate), logo bounds/alignment and template revision. Requests with declared Content-Length above 6 MiB are rejected early. Multipart raw streams are capped at 6 MiB before Multer, including preamble, boundaries, headers and epilogue, even without Content-Length (chunked transport). The bounded envelope is replayed only after complete capture; aborts/oversize never reach the controller. Multer file/field/part/header limits still apply. Automatic sizing preserves the actual original CSS geometry for all 15 styles: Compact synthetic 100×400 tall logos display at 30×120 px and 800×180 wide logos at 200×45 px; Thermal retains its legacy automatic cap inside the 80 mm paper. Manual sizing clamps Thermal to 120×72 px and other styles to 200×120 px. Retained unsupported config is not rendered.

Receipt list/create/get/void/share-revoke responses use small allowlisted projections; internal HTML/config/pending assets are private. New public metadata uses frozen visible values and formatting, with Delivery money omitted. Legacy metadata is explicitly unavailable when historical projection cannot be trusted; existing PDF access is preserved.

Automatic Corporate logos preserve the original 80 px height cap and 10 px bottom margin; explicit sizing remains within declared bounds. A tenant with 25 live unexpired uploading PDF/logo leases receives a retryable 409 on new upload reservation. Expired uncertain PUT intent stays durable but does not block ordinary new uploads; existing ready assets and preview remain available.
