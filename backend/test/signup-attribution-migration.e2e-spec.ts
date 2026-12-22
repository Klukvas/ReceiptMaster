import "reflect-metadata";
import { Client } from "pg";
import { DataSource } from "typeorm";
import { AddSignupAttribution1794300000000 } from "../src/config/migrations/1794300000000-AddSignupAttribution";
import {
  AUDIT_CLUSTER,
  connectIsolatedAdmin,
  describeIsolatedPostgres,
  teardownIsolatedPostgres,
  typeormCredentials,
} from "./helpers/isolated-postgres";

describeIsolatedPostgres(
  "signup attribution migration on PostgreSQL",
  AUDIT_CLUSTER,
  (connection) => {
    const database = `audit_signup_${process.pid}_${Date.now()}`;
    let admin: Client;
    let source: DataSource;

    beforeAll(async () => {
      admin = await connectIsolatedAdmin(connection);
      await admin.query(`CREATE DATABASE "${database}"`);
      source = await new DataSource({
        type: "postgres",
        ...typeormCredentials(connection),
        database,
        migrations: [AddSignupAttribution1794300000000],
        synchronize: false,
      }).initialize();
      await source.query("CREATE TABLE users (id integer PRIMARY KEY)");
      await source.query("INSERT INTO users (id) VALUES (1)");
    });

    afterAll(() =>
      teardownIsolatedPostgres({
        admin,
        databases: [database],
        dataSources: [source],
      }),
    );

    const columns = () =>
      source.query(
        `SELECT column_name, character_maximum_length, is_nullable
         FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'users'
           AND column_name LIKE 'signup%'
         ORDER BY ordinal_position`,
      );

    it("adds nullable bounded fields without backfill, reverts and reapplies", async () => {
      await source.runMigrations();
      const lengths = {
        signup_utm_source: 128,
        signup_utm_medium: 128,
        signup_utm_campaign: 128,
        signup_utm_content: 128,
        signup_utm_term: 128,
        signup_ref: 128,
        signup_referrer_origin: 255,
        signup_landing_path: 512,
      };
      const expected = Object.entries(lengths).map(([name, length]) => ({
        column_name: name,
        character_maximum_length: length,
        is_nullable: "YES",
      }));
      expect(await columns()).toEqual(expected);
      expect(await source.query("SELECT * FROM users")).toEqual([
        {
          id: 1,
          ...Object.fromEntries(Object.keys(lengths).map((key) => [key, null])),
        },
      ]);
      await source.undoLastMigration();
      expect(await columns()).toEqual([]);
      expect(await source.query("SELECT * FROM users")).toEqual([{ id: 1 }]);
      await source.runMigrations();
      expect(await columns()).toEqual(expected);

      await source.query("CREATE SCHEMA reporting");
      await source.query(
        `CREATE VIEW reporting.growth_funnel AS
         SELECT signup_utm_source, signup_utm_medium FROM public.users`,
      );
      await source.undoLastMigration();
      expect(
        await source.query(
          "SELECT to_regclass('reporting.growth_funnel') AS funnel",
        ),
      ).toEqual([{ funnel: null }]);
      expect(await columns()).toEqual([]);
      await source.runMigrations();
      expect(await columns()).toEqual(expected);
    });
  },
);
