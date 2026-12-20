# ReceiptMaster — Project Instructions

Multi-tenant SaaS for order management, invoice/receipt PDF generation, and billing.
NestJS 10 backend + React 19 frontend, Yarn workspaces monorepo. See the root
[`README.md`](./README.md) and [`PROJECT.md`](./PROJECT.md) for stack and infra detail.

## Start here: agent context docs

Before working in this codebase, read the relevant doc(s) in [`docs/context/`](./docs/context/):

- [`docs/context/README.md`](./docs/context/README.md) — index + routing table ("working on X → read Y")
- `backend-patterns.md` — NestJS conventions, `common/` layer, auth, multi-tenancy (RLS), jobs
- `business-logic.md` — domain model and core flows (orders, receipts, billing, notifications)
- `api-reference.md` — all HTTP endpoints, request/response shapes, webhooks
- `frontend.md` — routing, data layer, hooks, contexts, checkout, i18n

## Keep the context docs in sync (required)

**When a change affects what a `docs/context/` doc describes, update that doc in the same
change** — the docs are the onboarding contract and are only trustworthy if they match the code.
Concretely:

| If you change… | Update |
|---|---|
| A controller route, its DTO, request/response shape, or a webhook | `api-reference.md` |
| A domain flow or business rule (order lifecycle, receipt gen, billing, entitlements) | `business-logic.md` |
| A backend convention — module structure, guards/interceptors/filters, tenancy, jobs, env | `backend-patterns.md` |
| Frontend routing, the API client, a hook/context pattern, checkout, or i18n setup | `frontend.md` |
| A new module/page, or anything that shifts the repo map or the "which doc" routing | `docs/context/README.md` |

Bump the `Last Updated:` date at the top of any doc you edit. If a change makes a doc's
statement false and you can't fix it now, note the drift rather than leaving it silently wrong.

## Transactional email — waiting on the owner's keys (delete this section when done)

As of 2026-12-20 the email code (Resend first, Brevo as fallback; password reset and welcome
email) is shipped **dormant**: production has no provider keys, so nothing is sent. The
"Forgot password?" pages are visible and `POST /auth/password-reset/request` answers 202, but
no link is emailed. Any session that touches email, auth, onboarding or growth work must
remind the owner that these steps are still open:

1. **Keys (owner only):** create the Resend and Brevo accounts, verify the sender domain
   (DNS records), issue the API keys. Sessions never create accounts, keys or DNS records.
2. **Deploy plumbing: done.** The release override maps the seven email settings to the
   backend. Remaining for the owner: put `EMAIL_FROM` and `RESEND_API_KEY` and/or
   `BREVO_API_KEY` (plus the optional `EMAIL_REPLY_TO`, `EMAIL_PRIMARY_PROVIDER`,
   `EMAIL_RESEND_DAILY_CAP`, `EMAIL_BREVO_DAILY_CAP`) into the server env file and run a
   normal release. No `$` in the values; changing or removing an active value needs the
   rotation procedure. See the production email runbook in `docs/context/backend-patterns.md`.
3. **Brevo:** before its key goes live, check with a real send that click/open tracking is off
   and the reset link arrives unrewritten.
4. **Legal copy:** the privacy and cookie pages must name Resend and Brevo as processors
   before the first real send.

Details: `docs/context/backend-patterns.md` (email module) and `docs/growth/first-100-paying.md`.

## Deploy

- **Deploy:** merging to `main` (push) runs `.github/workflows/ci.yml` → `build-and-deploy`
  (images `receiptmaster-{frontend,backend}:<sha>` on Docker Hub) → `deploy-production`
  (`scripts/deploy-production.sh deploy` over SSH: backup, migrate, swap the image pair,
  health-check). Merge only with the owner's OK; record the rollback target first.
- **Rollback:** the deploy script rolls back by itself if post-deploy health fails. Manual:
  `gh run rerun <run-id of the previous green main CI run>` (redeploys that sha's images) or
  `git revert -m 1 <merge-sha> && git push origin main`. If the release carried a migration,
  read the deploy script's rollback notes first — old images may not tolerate new schema.
- **Smoke check** after the `deploy-production` job is green:
  - `curl -s https://receiptmaster.org/api/v1/health` → 200
  - `curl -s -o /dev/null -w '%{http_code}' https://receiptmaster.org/` → 200, page has an `<h1>`
  - `curl -s https://receiptmaster.org/uk | grep -c 'lang="uk"'` → ≥1
  - `curl -s -o /dev/null -w '%{http_code}' https://receiptmaster.org/blog/does-not-exist` → 404
