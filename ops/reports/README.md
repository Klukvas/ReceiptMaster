# Weekly growth funnel

Run these commands from the released checkout. Replace `SSH_HOST`, `DB_CONTAINER`,
`DB_NAME` and the password-file path with operator-managed values. Use PostgreSQL 15
and `psql` 15 or later. No application endpoint or scheduled job runs this report.

## Provision once

After the signup migration and the [production role setup](../../backend/db/roles/README.md),
the owner runs the following over the database container's administrative socket.

```sh
ssh SSH_HOST 'docker exec -i DB_CONTAINER psql -X -v ON_ERROR_STOP=1 -U postgres -d DB_NAME' \
  < ops/reports/provision-reporting-role.psql
```

The bootstrap superuser creates the cluster role because `rm_owner` has
`NOCREATEROLE`. The transaction switches to `rm_owner` to create the schema and
security-barrier view. It checks database and table ownership and rejects unexpected
RLS filtering. The receipt policy in `1761500000006-AddRLSPolicies.ts` enables RLS
without forcing it on the table owner. The view therefore sees all tenants without
granting `BYPASSRLS` to the reader. It never uses the FORCE-protected document tables.
The grants in `backend/db/roles/03-grants.sql` cover only the public schema and revoke
the database's default PUBLIC privileges. Provisioning grants the reader database
`CONNECT`, schema `USAGE` and view `SELECT`. Neither PUBLIC nor `rm_app` gets access
to the reporting schema.

A new reader starts with `NOLOGIN`. Open an interactive administrative session.

```sh
ssh -t SSH_HOST 'docker exec -it DB_CONTAINER psql -X -U postgres -d DB_NAME'
```

Use `\password reporting` at the prompt. After it succeeds, run
`ALTER ROLE reporting LOGIN;` and exit with `\q`. Keep the password out of command
lines, shell history and the checkout. For streamed reports, provide a matching
libpq password file inside the container, readable only by the invoking OS user
(mode 0600). Use the reporting login exclusively for this task.

Reapply the provisioning file after restoring the database and production grants
or releasing a view change. It preserves a password-protected login and refuses
an unrelated role of the same name or unexpected memberships. The role defaults
to read-only transactions and a 30-second statement timeout. Access restrictions
also apply if a session changes those defaults.

## Rolling back the migration

The signup attribution migration's `down()` drops `reporting.growth_funnel` before
removing the signup columns. After reapplying the migration, rerun
`ops/reports/provision-reporting-role.psql` to restore the view and its grants.

## Run over SSH

```sh
ssh SSH_HOST 'docker exec -i -e PGPASSFILE=/path/to/reader.pgpass DB_CONTAINER psql -X -w -q -v ON_ERROR_STOP=1 -h 127.0.0.1 -U reporting -d DB_NAME -v from=2026-01-01 -v to=2027-01-01' \
  < ops/reports/growth-funnel.psql
```

Both variables are optional UTC calendar dates in `YYYY-MM-DD` form. They select
weeks by their Monday start date. `from` is inclusive and defaults to 28 days
before `to`. `to` is exclusive and defaults to tomorrow UTC, so the default covers
the current week and the previous three. The script stops on invalid dates,
empty or reversed ranges, spans over 366 days, a different role or missing access.
Check the SSH exit status before using the output. The snapshot notice goes to
stderr. The report runs in a read-only transaction.

## Read the output

Each row describes signups in one Monday-starting UTC week and source/medium
bucket. The view groups signups before the report filters weeks. A midweek
`from` excludes that week, and a midweek `to` includes the whole week if its
Monday falls within the range. The application stores `users."createdAt"` as a
UTC timestamp without a time zone (see `backend/src/config/database-session.ts`).

- **Source and medium** use trimmed, lowercased UTM tags. Tags may start with a
  letter or digit and contain ASCII letters, digits, dots, underscores or hyphens.
  Other values become `other`. An absent medium appears as `(none)`. Without a
  source, a referral code or referrer origin becomes `referral`, other captured
  metadata such as a landing path becomes `direct`, and all eight fields absent
  means `unknown` (including older registrations and capture disabled). Literal
  source tags matching these three reserved names get a `utm:` prefix.
- **Signups** count accounts. **Activated** counts accounts with at least one
  retained successful document. The earliest qualifying receipt uses its creation
  time as an approximation of generation time. A `generated` row qualifies. A
  `void` row needs evidence of issuance from a promoted revision, PDF path or URL,
  hash, or content purge marker. Failed, processing and never-issued voids do not
  qualify. Retention can erase entire rows and thus evidence of activation.
- **Checkout creators** count each user with a retained `CHECKOUT_STARTED` event
  once. Older `CREATE` events also covered plan changes and are excluded.
- **Current paying** counts paid plans with a linked Creem subscription whose
  status is `active`, or `scheduled_cancel` with a future `current_period_end`.
  Trials and manual grants contribute zero. **Estimated MRR** sums monthly list
  prices in USD, $9 for `pro` (Start) and $19 for `business` (Pro). It excludes
  discounts, tax and refunds from the calculation.

The dates select signup weeks only. Later events and current billing state can change
a past cohort's results. This snapshot cannot reconstruct historical revenue or
prove the steps happened in sequence.

## Privacy

The owner-controlled view exposes only the UTC week start, source and medium
buckets, counts and estimated MRR totals. It omits account identifiers, signup
days, individual event flags, raw referral values, paths and audit bodies.
A bucket with one signup can still reveal that account's activity and billing
status. Treat tags as user input and keep report outputs private. Never use
application, owner or backup credentials to run the report.
