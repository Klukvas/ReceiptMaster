import { spawnSync } from "child_process";
import { randomBytes, randomUUID } from "crypto";
import { readFileSync } from "fs";
import { join } from "path";
import { Client } from "pg";
import { DataSource } from "typeorm";
import { roleScript } from "./helpers/db-roles";
import {
  AUDIT_CLUSTER,
  connectIsolatedAdmin,
  describeIsolatedPostgres,
  pgClientConfig,
  teardownIsolatedPostgres,
  typeormCredentials,
} from "./helpers/isolated-postgres";

describeIsolatedPostgres(
  "growth funnel and reporting privileges",
  AUDIT_CLUSTER,
  (connection) => {
    const suffix = `${process.pid}_${Date.now()}`;
    const database = `funnel_${suffix}`;
    const names = {
      owner: `funnel_owner_${suffix}`,
      app: `funnel_app_${suffix}`,
      backup: `funnel_backup_${suffix}`,
    };
    const reader = `funnel_reader_${suffix}`;
    const readerPassword = randomBytes(24).toString("hex");
    const appPassword = randomBytes(24).toString("hex");
    let admin: Client;
    let db: DataSource;
    let reporting: Client;

    // As in roleScript, keep cluster-wide names private to this suite. The
    // reporting schema shares the role's name. Let psql handle all variables.
    const script = (file: string) =>
      readFileSync(join(__dirname, "../../ops/reports", file), "utf8")
        .replace(/\brm_owner\b/g, names.owner)
        .replace(/\brm_app\b/g, names.app)
        .replace(/\breporting\b/g, reader);
    const provision = script("provision-reporting-role.psql");
    const funnel = script("growth-funnel.psql");
    const view = `${reader}.growth_funnel`;
    const psql = (
      input: string,
      user: string,
      password: string | undefined,
      variables: string[] = [],
    ) => {
      const result = spawnSync(
        "psql",
        [
          "-X",
          "-w",
          "-qAt",
          "-h",
          connection.host,
          "-p",
          String(connection.port),
          "-U",
          user,
          "-d",
          database,
          "-v",
          "ON_ERROR_STOP=1",
          ...variables.flatMap((value) => ["-v", value]),
        ],
        {
          input,
          encoding: "utf8",
          timeout: 15000,
          env: {
            ...process.env,
            PGPASSWORD: password,
            PGTZ: "Pacific/Honolulu",
          },
        },
      );
      if (result.error) throw result.error;
      return result;
    };
    const runReport = (...variables: string[]) =>
      psql(funnel, reader, readerPassword, variables);
    const runProvision = () => {
      const result = psql(provision, connection.user, connection.password);
      if (result.status !== 0) throw new Error(result.stderr);
    };

    const seed = async () => {
      const active = randomUUID();
      const scheduled = randomUUID();
      const trial = randomUUID();
      const manual = randomUUID();
      const expired = randomUUID();
      // Keep the migration's default administrator outside the fixture range.
      await db.query(`UPDATE users SET "createdAt" = '2000-01-01'`);
      await db.query(
        `INSERT INTO users (id, email, password, "createdAt", signup_utm_source,
                            signup_utm_medium, signup_landing_path, signup_ref)
         VALUES ($1, 'a@example.test', 'fixture', '2025-01-04 00:00', 'PDF', 'link', '/', NULL),
                ($2, 'b@example.test', 'fixture', '2025-01-05 23:59', 'pdf', 'link', '/', NULL),
                ($3, 'c@example.test', 'fixture', '2025-01-06 00:00', NULL, NULL, '/', NULL),
                ($4, 'd@example.test', 'fixture', '2025-01-07 02:00', NULL, NULL, NULL, NULL),
                ($5, 'e@example.test', 'fixture', '2025-01-08 02:00', NULL, NULL, NULL, 'private-ref')`,
        [active, scheduled, trial, manual, expired],
      );
      await db.query(
        `INSERT INTO user_subscriptions
           (user_id, plan, creem_subscription_id, creem_status, current_period_end)
         VALUES ($1, 'pro', 'sub_a', 'active', NULL),
                ($2, 'business', 'sub_b', 'scheduled_cancel', now() + interval '1 day'),
                ($3, 'business', 'sub_c', 'trialing', now() + interval '1 day'),
                ($4, 'business', NULL, NULL, NULL),
                ($5, 'pro', 'sub_e', 'scheduled_cancel', now() - interval '1 day')`,
        [active, scheduled, trial, manual, expired],
      );
      await db.query(
        `INSERT INTO audit_logs (user_id, action, entity_type, new_values)
         VALUES ($1, 'CHECKOUT_STARTED', 'subscription', NULL),
                ($1, 'CHECKOUT_STARTED', 'subscription', NULL),
                ($2, 'CREATE', 'subscription', '{"plan":"business"}')`,
        [active, scheduled],
      );
      const documents: Record<string, [string, number][]> = {
        [active]: [
          ["generated", 1],
          ["generated", 2],
        ],
        [scheduled]: [["void", 1]],
        [trial]: [
          ["failed", 0],
          ["void", 0],
          ["processing", 0],
        ],
      };
      for (const [user, receipts] of Object.entries(documents)) {
        const recipient = randomUUID();
        const order = randomUUID();
        await db.query(
          "INSERT INTO recipients (id, user_id, name) VALUES ($1, $2, 'Fixture')",
          [recipient, user],
        );
        await db.query(
          `INSERT INTO orders (id, user_id, recipient_id, status, subtotal_cents, total_cents, currency)
           VALUES ($1, $2, $3, 'confirmed', 100, 100, 'UAH')`,
          [order, user, recipient],
        );
        for (const [status, revision] of receipts) {
          await db.query(
            `INSERT INTO receipts (id, user_id, order_id, number, document_type, status, active_revision)
             VALUES ($1, $2, $3, $4, 'return_note', $5, $6)`,
            [randomUUID(), user, order, randomUUID(), status, revision],
          );
        }
      }
    };

    beforeAll(async () => {
      admin = await connectIsolatedAdmin(connection);
      await admin.query(`CREATE DATABASE "${database}"`);
      db = await new DataSource({
        type: "postgres",
        ...typeormCredentials(connection),
        database,
        entities: [join(__dirname, "../src/**/*.entity.ts")],
        migrations: [join(__dirname, "../src/config/migrations/*.ts")],
        synchronize: false,
      }).initialize();
      await db.runMigrations({ transaction: "all" });
      await admin.query(roleScript("01-roles.sql", names));
      await admin.query(`ALTER ROLE "${names.app}" PASSWORD '${appPassword}'`);
      await db.query(roleScript("02-ownership.sql", names));
      await db.query(roleScript("03-grants.sql", names));
      await seed();
      runProvision();
      const initial = await admin.query(
        "SELECT rolcanlogin FROM pg_roles WHERE rolname = $1",
        [reader],
      );
      expect(initial.rows).toEqual([{ rolcanlogin: false }]);
      await admin.query(
        `ALTER ROLE "${reader}" LOGIN PASSWORD '${readerPassword}'`,
      );
      runProvision();
      reporting = new Client({
        ...pgClientConfig(connection, database),
        user: reader,
        password: readerPassword,
      });
      await reporting.connect();
    }, 120000);

    afterAll(async () => {
      await reporting?.end();
      await teardownIsolatedPostgres({
        admin,
        databases: [database],
        dataSources: [db],
        roles: [...Object.values(names), reader],
      });
    });

    it("counts each tenant once, including issued voids and unexpired cancellations", () => {
      const result = runReport("from=2024-12-30", "to=2025-01-13");
      expect(result.stderr).toContain("Snapshot:");
      expect(result.status).toBe(0);
      expect(result.stdout.trim().split("\n")).toEqual([
        "2024-12-30|pdf|link|2|2|1|2|28",
        "2025-01-06|direct|(none)|1|0|0|0|0",
        "2025-01-06|referral|(none)|1|0|0|0|0",
        "2025-01-06|unknown|(none)|1|0|0|0|0",
      ]);
    });

    it("filters UTC week starts without splitting cohorts and accepts bounded defaults", () => {
      const start = runReport("to=2025-01-05");
      expect(start.status).toBe(0);
      expect(start.stdout.trim()).toBe("2024-12-30|pdf|link|2|2|1|2|28");
      const noMonday = runReport("from=2025-01-05", "to=2025-01-06");
      expect(noMonday.status).toBe(0);
      expect(noMonday.stdout).toBe("");
      expect(runReport().status).toBe(0);
    });

    it.each([
      ["2025-01-05", "2025-01-05"],
      ["2025-01-07", "2025-01-06"],
      ["2025-01-01", "2026-01-03"],
      ["2025-02-29", "2025-03-01"],
      ["yesterday", "2025-01-09"],
      ["2025-01-05", "2025-01-06' OR true --"],
    ])("rejects invalid bounds %s to %s", (from, to) => {
      const result = runReport(`from=${from}`, `to=${to}`);
      expect(result.status).not.toBe(0);
      expect(result.stdout).toBe("");
    });

    it("exposes only weekly bucket totals through the owner-controlled view", async () => {
      const [viewInfo] = await db.query(
        `SELECT pg_get_userbyid(relowner) AS owner, reloptions
           FROM pg_class WHERE oid = $1::regclass`,
        [view],
      );
      expect(viewInfo.owner).toBe(names.owner);
      expect(viewInfo.reloptions).toContain("security_barrier=true");
      const result = await reporting.query(`SELECT * FROM ${view}`);
      expect(result.fields.map((field) => field.name)).toEqual([
        "week_utc",
        "source",
        "medium",
        "signups",
        "activated",
        "checkout_creators",
        "current_paying",
        "estimated_mrr_usd",
      ]);
      // Four fixture buckets plus the migration's default administrator.
      expect(result.rows).toHaveLength(5);
      expect(result.rows.filter((row) => row.source === "pdf")).toEqual([
        {
          week_utc: expect.any(Date),
          source: "pdf",
          medium: "link",
          signups: "2",
          activated: "2",
          checkout_creators: "1",
          current_paying: "2",
          estimated_mrr_usd: "28",
        },
      ]);
    });

    it("denies provisioning, schema access and the report to the runtime role", () => {
      const asApp = (sql: string) => psql(sql, names.app, appPassword);
      expect(asApp(provision).stderr).toContain("bootstrap superuser");
      const select = asApp(`SELECT * FROM ${view};`);
      expect(select.status).not.toBe(0);
      expect(select.stderr).toContain("permission denied for schema");
      const report = asApp(funnel);
      expect(report.status).not.toBe(0);
      expect(report.stderr).toContain("Run the growth funnel");
    });

    it("fails closed when the reader loses SELECT", async () => {
      await db.query(`REVOKE SELECT ON ${view} FROM "${reader}"`);
      try {
        const result = runReport();
        expect(result.status).not.toBe(0);
        expect(result.stderr).toContain("permission denied");
        expect(result.stdout).toBe("");
      } finally {
        await db.query(`GRANT SELECT ON ${view} TO "${reader}"`);
      }
    });

    it("denies raw data and writes even if the reader changes session defaults", async () => {
      const flags = await reporting.query(
        `SELECT rolsuper, rolcreatedb, rolcreaterole, rolbypassrls,
                current_setting('default_transaction_read_only') AS read_only,
                current_setting('statement_timeout') AS timeout
           FROM pg_roles WHERE rolname = current_user`,
      );
      expect(flags.rows).toEqual([
        {
          rolsuper: false,
          rolcreatedb: false,
          rolcreaterole: false,
          rolbypassrls: false,
          read_only: "on",
          timeout: "30s",
        },
      ]);
      await reporting.query("SET default_transaction_read_only = off");
      try {
        for (const statement of [
          "SELECT * FROM public.users",
          "SELECT * FROM public.receipts",
          "SELECT * FROM public.user_subscriptions",
          "SELECT * FROM public.audit_logs",
          "SELECT * FROM public.orders",
          "INSERT INTO public.users DEFAULT VALUES",
          "UPDATE public.users SET email = email",
          "DELETE FROM public.audit_logs",
          `CREATE TABLE ${reader}.forbidden (id int)`,
          "CREATE SCHEMA forbidden",
          "CREATE TEMP TABLE forbidden (id int)",
        ]) {
          await expect(reporting.query(statement)).rejects.toMatchObject({
            code: "42501",
          });
        }
        for (const statement of [
          `INSERT INTO ${view} DEFAULT VALUES`,
          `UPDATE ${view} SET estimated_mrr_usd = 1`,
          `DELETE FROM ${view}`,
        ]) {
          await expect(reporting.query(statement)).rejects.toThrow();
        }
      } finally {
        await reporting.query("RESET default_transaction_read_only");
      }
    });
  },
);
