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
const MIGRATION_FILE = "1794600000000-AddGoogleSignIn.ts";
const MIGRATION = "AddGoogleSignIn1794600000000";
const PREVIOUS_MIGRATION = "AddEmailPreferences1794500000000";
const ENTITIES = [join(__dirname, "../src/**/*.entity.ts")];

/**
 * AddGoogleSignIn on a database built by the previous release: existing accounts keep a
 * password (password_set true) and no Google link, one Google account links at most one
 * account while any number have none, the runtime role can write both columns with the
 * production grants, and down/up work.
 */
describeIsolatedPostgres(
  "Google sign-in migration on PostgreSQL",
  AUDIT_CLUSTER,
  (connection) => {
    const database = `audit_google_signin_${process.pid}_${Date.now()}`;
    const runtimeRole = `audit_google_signin_app_${process.pid}`;
    const existing = randomUUID();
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

    const insertUser = (id: string, googleSub: string | null = null) =>
      current.query(
        `INSERT INTO users (id, email, password, google_sub) VALUES ($1, $2, 'fixture', $3)`,
        [id, `${id}@migration.invalid`, googleSub],
      );

    /** Runs `work` as the restricted runtime role; the transaction is rolled back. */
    const asRuntimeRole = async <T>(
      work: (
        run: (sql: string, params?: unknown[]) => Promise<any>,
      ) => Promise<T>,
    ): Promise<T> => {
      const runner = current.createQueryRunner();
      await runner.startTransaction();
      try {
        await runner.query(`SET LOCAL ROLE "${runtimeRole}"`);
        return await work((sql, params) => runner.query(sql, params));
      } finally {
        await runner.rollbackTransaction();
        await runner.release();
      }
    };

    const googleColumns = async () =>
      current.query(
        `SELECT column_name, data_type, is_nullable, column_default, character_maximum_length
           FROM information_schema.columns
          WHERE table_name = 'users' AND column_name IN ('google_sub', 'password_set')
          ORDER BY column_name`,
      );

    const indexDefinition = async () =>
      (
        await current.query(
          `SELECT indexdef FROM pg_indexes WHERE indexname = 'UQ_users_google_sub'`,
        )
      )[0]?.indexdef ?? null;

    beforeAll(async () => {
      root = await connectIsolatedAdmin(connection);
      await root.query(`CREATE DATABASE "${database}"`);
      previous = await source(files.filter((file) => file !== MIGRATION_FILE));
      await previous.runMigrations({ transaction: "all" });
      await previous.query(
        `INSERT INTO users (id, email, password) VALUES ($1, $2, 'fixture')`,
        [existing, `${existing}@migration.invalid`],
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

    it("is the only pending migration and adds both columns and the partial unique index", async () => {
      const applied = await current.runMigrations({ transaction: "all" });
      expect(applied.map((migration) => migration.name)).toEqual([MIGRATION]);
      const history = (
        await current.query(`SELECT name FROM migrations ORDER BY timestamp`)
      ).map(({ name }: { name: string }) => name);
      expect(history.slice(-2)).toEqual([PREVIOUS_MIGRATION, MIGRATION]);

      expect(await googleColumns()).toEqual([
        {
          column_name: "google_sub",
          data_type: "character varying",
          is_nullable: "YES",
          column_default: null,
          character_maximum_length: 255,
        },
        {
          column_name: "password_set",
          data_type: "boolean",
          is_nullable: "NO",
          column_default: "true",
          character_maximum_length: null,
        },
      ]);
      expect(await indexDefinition()).toMatch(
        /CREATE UNIQUE INDEX "UQ_users_google_sub" ON public\.users USING btree \(google_sub\) WHERE \(google_sub IS NOT NULL\)/,
      );
      const [row] = await current.query(
        `SELECT google_sub, password_set, password FROM users WHERE id = $1`,
        [existing],
      );
      expect(row).toEqual({
        google_sub: null,
        password_set: true,
        password: "fixture",
      });

      // db/roles/03-grants.sql gives rm_app the same table-level rights.
      await current.query(`GRANT USAGE ON SCHEMA public TO "${runtimeRole}"`);
      await current.query(
        `GRANT SELECT, INSERT, UPDATE, DELETE ON users TO "${runtimeRole}"`,
      );
    });

    it("links one Google account to at most one account; any number have none", async () => {
      const first = randomUUID();
      await insertUser(first, "google-sub-unique");
      await insertUser(randomUUID());
      await insertUser(randomUUID());

      await expect(
        insertUser(randomUUID(), "google-sub-unique"),
      ).rejects.toThrow(/UQ_users_google_sub/);
    });

    it("lets the runtime role create a Google-only account and link an existing one", async () => {
      const created = randomUUID();
      await asRuntimeRole(async (run) => {
        await run(
          `INSERT INTO users (id, email, password, password_set, google_sub)
           VALUES ($1, $2, 'random-hash', false, 'google-sub-runtime')`,
          [created, `${created}@migration.invalid`],
        );
        await run(
          `UPDATE users SET google_sub = 'google-sub-linked', password_set = true WHERE id = $1`,
          [existing],
        );
        const rows = await run(
          `SELECT id, google_sub, password_set FROM users WHERE id = ANY($1) ORDER BY google_sub`,
          [[created, existing]],
        );
        expect(rows).toEqual([
          { id: existing, google_sub: "google-sub-linked", password_set: true },
          {
            id: created,
            google_sub: "google-sub-runtime",
            password_set: false,
          },
        ]);
      });
    });

    it("keeps password NOT NULL", async () => {
      await expect(
        current.query(
          `INSERT INTO users (id, email, password, google_sub) VALUES ($1, $2, NULL, 'x')`,
          [randomUUID(), `${randomUUID()}@migration.invalid`],
        ),
      ).rejects.toThrow(/null value in column "password"/);
    });

    it("reverts and applies again", async () => {
      await current.undoLastMigration({ transaction: "all" });
      expect(await googleColumns()).toEqual([]);
      expect(await indexDefinition()).toBeNull();

      await current.runMigrations({ transaction: "all" });
      expect(await googleColumns()).toHaveLength(2);
      expect(await indexDefinition()).not.toBeNull();
    });
  },
);
