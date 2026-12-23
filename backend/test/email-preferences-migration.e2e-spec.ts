import "reflect-metadata";
import { randomUUID } from "crypto";
import { readdirSync } from "fs";
import { join } from "path";
import { Client } from "pg";
import { DataSource } from "typeorm";
import {
  AUDIT_CLUSTER,
  connectIsolatedAdmin,
  describeIsolatedPostgres,
  teardownIsolatedPostgres,
  typeormCredentials,
} from "./helpers/isolated-postgres";

const MIGRATIONS_DIR = join(__dirname, "../src/config/migrations");
const MIGRATION_FILE = "1794500000000-AddEmailPreferences.ts";
const MIGRATION = "AddEmailPreferences1794500000000";
const TRIAL_MIGRATION = "AddStartTrial1794400000000";
const ENTITIES = [join(__dirname, "../src/**/*.entity.ts")];

/**
 * AddEmailPreferences on a database built by the previous release: the two user columns and
 * the delivery log arrive, the locale CHECK and the per-period uniqueness hold, a deleted
 * account takes its rows along, and the runtime role can claim a delivery only inside that
 * account's tenant context (FORCE row security). down/up work.
 */
describeIsolatedPostgres(
  "email preferences migration on PostgreSQL",
  AUDIT_CLUSTER,
  (connection) => {
    const database = `audit_email_prefs_${process.pid}_${Date.now()}`;
    const runtimeRole = `audit_email_prefs_app_${process.pid}`;
    const owner = randomUUID();
    const neighbour = randomUUID();
    let root: Client;
    let previous: DataSource;
    let current: DataSource;

    const files = readdirSync(MIGRATIONS_DIR)
      .filter((file) => file.endsWith(".ts") && file <= MIGRATION_FILE)
      .sort();

    const source = (list: string[]) =>
      new DataSource({
        type: "postgres",
        ...typeormCredentials(connection),
        database,
        entities: ENTITIES,
        migrations: list.map((file) => join(MIGRATIONS_DIR, file)),
        synchronize: false,
      }).initialize();

    const insertUser = (id: string) =>
      current.query(
        `INSERT INTO users (id, email, password) VALUES ($1, $2, 'fixture')`,
        [id, `${id}@migration.invalid`],
      );

    const claim = (run: Runner, userId: string, key = "2027-01-05") =>
      run(
        `INSERT INTO email_deliveries (user_id, kind, dedupe_key)
         VALUES ($1, 'trial_ending', $2)
         ON CONFLICT (user_id, kind, dedupe_key) DO NOTHING RETURNING id`,
        [userId, key],
      );

    type Runner = (sql: string, params?: unknown[]) => Promise<unknown>;

    /** Runs `work` as the restricted runtime role, inside `tenant` unless it is null. */
    const asRuntimeRole = async <T>(
      tenant: string | null,
      work: (run: Runner) => Promise<T>,
    ): Promise<T> => {
      const runner = current.createQueryRunner();
      await runner.startTransaction();
      try {
        await runner.query(`SET LOCAL ROLE "${runtimeRole}"`);
        if (tenant !== null)
          await runner.query(
            `SELECT set_config('app.current_user_id', $1, true)`,
            [tenant],
          );
        return await work((sql, params) => runner.query(sql, params));
      } finally {
        await runner.rollbackTransaction();
        await runner.release();
      }
    };

    const tableExists = async () =>
      (
        await current.query(
          `SELECT to_regclass('public.email_deliveries') AS t`,
        )
      )[0].t !== null;

    const userColumns = async () =>
      (
        await current.query(
          `SELECT column_name FROM information_schema.columns
            WHERE table_name = 'users'
              AND column_name IN ('lifecycle_email_opt_out_at', 'email_locale')
            ORDER BY column_name`,
        )
      ).map(({ column_name }: { column_name: string }) => column_name);

    beforeAll(async () => {
      root = await connectIsolatedAdmin(connection);
      await root.query(`CREATE DATABASE "${database}"`);
      previous = await source(files.filter((file) => file !== MIGRATION_FILE));
      await previous.runMigrations({ transaction: "all" });
      await previous.query(
        `INSERT INTO users (id, email, password) VALUES ($1, $2, 'fixture')`,
        [owner, `${owner}@migration.invalid`],
      );
      await root.query(`CREATE ROLE "${runtimeRole}" NOLOGIN`);
      current = await source(files);
    }, 60000);

    afterAll(() =>
      teardownIsolatedPostgres({
        dataSources: [current, previous],
        admin: root,
        databases: [database],
        roles: [runtimeRole],
      }),
    );

    it("is the only pending migration and adds the columns and the RLS-forced table", async () => {
      const applied = await current.runMigrations({ transaction: "all" });
      expect(applied.map((migration) => migration.name)).toEqual([MIGRATION]);
      // The trial migration ships in the same release and must already be in place before it.
      const history = (
        await current.query(`SELECT name FROM migrations ORDER BY timestamp`)
      ).map(({ name }: { name: string }) => name);
      expect(history.slice(-2)).toEqual([TRIAL_MIGRATION, MIGRATION]);

      expect(await userColumns()).toEqual([
        "email_locale",
        "lifecycle_email_opt_out_at",
      ]);
      const [existing] = await current.query(
        `SELECT email_locale, lifecycle_email_opt_out_at FROM users WHERE id = $1`,
        [owner],
      );
      expect(existing).toEqual({
        email_locale: null,
        lifecycle_email_opt_out_at: null,
      });
      const [security] = await current.query(
        `SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = 'email_deliveries'`,
      );
      expect(security).toEqual({
        relrowsecurity: true,
        relforcerowsecurity: true,
      });

      await insertUser(neighbour);
      // db/roles/03-grants.sql gives rm_app the same rights.
      await current.query(`GRANT USAGE ON SCHEMA public TO "${runtimeRole}"`);
      await current.query(
        `GRANT SELECT, INSERT, UPDATE, DELETE ON users, email_deliveries TO "${runtimeRole}"`,
      );
    });

    it("accepts only uk, ru and en as the email locale", async () => {
      for (const locale of ["uk", "ru", "en", null])
        await current.query(
          `UPDATE users SET email_locale = $2 WHERE id = $1`,
          [owner, locale],
        );
      await expect(
        current.query(`UPDATE users SET email_locale = 'de' WHERE id = $1`, [
          owner,
        ]),
      ).rejects.toThrow(/CHK_users_email_locale/);
    });

    it("keeps one delivery per account, kind and period", async () => {
      const run: Runner = (sql, params) => current.query(sql, params);
      expect(await claim(run, owner, "2027-02-01")).toHaveLength(1);
      expect(await claim(run, owner, "2027-02-01")).toEqual([]);
      expect(await claim(run, owner, "2027-02-02")).toHaveLength(1);
      await expect(
        current.query(
          `INSERT INTO email_deliveries (user_id, kind, dedupe_key) VALUES ($1, 'trial_ending', '2027-02-01')`,
          [owner],
        ),
      ).rejects.toThrow(/UQ_email_deliveries_user_kind_key/);
    });

    it("lets the runtime role claim only inside the account's own tenant context", async () => {
      await expect(
        asRuntimeRole(null, (run) => claim(run, owner)),
      ).rejects.toThrow(/row-level security/);
      await expect(
        asRuntimeRole(neighbour, (run) => claim(run, owner)),
      ).rejects.toThrow(/row-level security/);
      await expect(
        asRuntimeRole(owner, (run) => claim(run, owner)),
      ).resolves.toHaveLength(1);
      // Outside a tenant context the runtime role sees no deliveries at all.
      await expect(
        asRuntimeRole(null, (run) => run(`SELECT id FROM email_deliveries`)),
      ).resolves.toEqual([]);
    });

    it("deletes an account's deliveries with the account", async () => {
      const gone = randomUUID();
      await insertUser(gone);
      await claim((sql, params) => current.query(sql, params), gone);

      await current.query(`DELETE FROM users WHERE id = $1`, [gone]);

      const [{ n }] = await current.query(
        `SELECT count(*)::int AS n FROM email_deliveries WHERE user_id = $1`,
        [gone],
      );
      expect(n).toBe(0);
    });

    it("reverts and applies again", async () => {
      await current.undoLastMigration({ transaction: "all" });
      expect(await tableExists()).toBe(false);
      expect(await userColumns()).toEqual([]);

      await current.runMigrations({ transaction: "all" });
      expect(await tableExists()).toBe(true);
      expect(await userColumns()).toHaveLength(2);
    });
  },
);
