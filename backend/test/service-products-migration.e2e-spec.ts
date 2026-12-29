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

const directory = join(__dirname, "../src/config/migrations");
const file = "1794700000000-AddServiceProducts.ts";
const migration = "AddServiceProducts1794700000000";

describeIsolatedPostgres(
  "AddServiceProducts on PostgreSQL",
  AUDIT_CLUSTER,
  (connection) => {
    const database = `audit_service_migration_${process.pid}_${Date.now()}`;
    const tenant = randomUUID();
    const recipient = randomUUID();
    const product = randomUUID();
    const order = randomUUID();
    const line = randomUUID();
    const settings = randomUUID();
    const columns = [
      ["products", "kind", product],
      ["order_items", "kind", line],
      ["user_settings", "business_mode", settings],
    ];
    let root: Client;
    let db: DataSource;

    const connect = (files: string[]) =>
      new DataSource({
        type: "postgres",
        ...typeormCredentials(connection),
        database,
        entities: [join(__dirname, "../src/**/*.entity.ts")],
        migrations: files.map((name) => join(directory, name)),
        synchronize: false,
      }).initialize();

    const addedColumns = () =>
      db.query(`SELECT table_name, column_name, is_nullable, column_default
                  FROM information_schema.columns WHERE table_schema = 'public'
                   AND (table_name, column_name) IN
                       (('products', 'kind'), ('order_items', 'kind'),
                        ('user_settings', 'business_mode'))`);

    beforeAll(async () => {
      root = await connectIsolatedAdmin(connection);
      await root.query(`CREATE DATABASE "${database}"`);
      const previous = readdirSync(directory)
        .filter((name) => name.endsWith(".ts") && name < file)
        .sort();
      const old = await connect(previous);
      try {
        await old.runMigrations({ transaction: "all" });
        await old.query(
          "INSERT INTO users (id, email, password) VALUES ($1, $2, 'fixture')",
          [tenant, `${tenant}@migration.invalid`],
        );
        await old.query(
          'INSERT INTO user_settings (id, "userId") VALUES ($1, $2)',
          [settings, tenant],
        );
        await old.query(
          "INSERT INTO recipients (id, name, user_id) VALUES ($1, 'Client', $2)",
          [recipient, tenant],
        );
        // Zero stock and cost must never cause historical service inference.
        await old.query(
          `INSERT INTO products
             (id, name, purchase_price_cents, sale_price_cents, quantity, currency, user_id, deleted_at)
           VALUES ($1, 'Consulting', 0, 500, 0, 'UAH', $2, now())`,
          [product, tenant],
        );
        await old.query(
          `INSERT INTO orders
             (id, recipient_id, status, subtotal_cents, total_cents, currency, user_id, deleted_at)
           VALUES ($1, $2, 'confirmed', 500, 500, 'UAH', $3, now())`,
          [order, recipient, tenant],
        );
        await old.query(
          `INSERT INTO order_items
             (id, order_id, product_id, product_name, unit_price_cents, qty, line_total_cents, user_id)
           VALUES ($1, $2, $3, 'Consulting', 500, 1, 500, $4)`,
          [line, order, product, tenant],
        );
      } finally {
        await old.destroy();
      }
      db = await connect([...previous, file]);
    }, 60000);

    afterAll(() =>
      teardownIsolatedPostgres({
        dataSources: [db],
        admin: root,
        databases: [database],
      }),
    );

    it("defaults all historical records to goods, enforces constraints and round trips", async () => {
      const applied = await db.runMigrations({ transaction: "all" });
      expect(applied.map((entry) => entry.name)).toEqual([migration]);
      const metadata = await addedColumns();
      expect(metadata).toHaveLength(3);
      for (const [table, column, id] of columns) {
        expect(metadata).toContainEqual({
          table_name: table,
          column_name: column,
          is_nullable: "NO",
          column_default: "'goods'::text",
        });
        expect(
          await db.query(`SELECT "${column}" FROM "${table}" WHERE id = $1`, [
            id,
          ]),
        ).toEqual([{ [column]: "goods" }]);
        await expect(
          db.query(
            `UPDATE "${table}" SET "${column}" = 'invalid' WHERE id = $1`,
            [id],
          ),
        ).rejects.toMatchObject({
          code: "23514",
          constraint: `CHK_${table}_${column}`,
        });
      }
      await db.undoLastMigration({ transaction: "all" });
      expect(await addedColumns()).toEqual([]);
      const reapplied = await db.runMigrations({ transaction: "all" });
      expect(reapplied.map((entry) => entry.name)).toEqual([migration]);
    });

    it.each(columns)(
      "refuses to forget service data in %s.%s, including deleted history",
      async (table, column, id) => {
        await db.runMigrations({ transaction: "all" });
        const set = (kind: string) =>
          db.query(`UPDATE "${table}" SET "${column}" = $1 WHERE id = $2`, [
            kind,
            id,
          ]);
        await set("service");
        try {
          await expect(
            db.undoLastMigration({ transaction: "all" }),
          ).rejects.toThrow(`${table}.${column} contains service data`);
          expect(await addedColumns()).toHaveLength(3);
          expect(await db.showMigrations()).toBe(false);
        } finally {
          await set("goods");
        }
      },
    );
  },
);
