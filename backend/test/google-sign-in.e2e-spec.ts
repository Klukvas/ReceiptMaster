import "reflect-metadata";
import { randomUUID } from "crypto";
import { User } from "../src/modules/users/entities/user.entity";
import { GoogleAccountLinker } from "../src/modules/users/google/google-account-linker";
import type { GoogleIdentity } from "../src/modules/users/google/google-id-token";
import { UsersService } from "../src/modules/users/users.service";
import {
  AUDIT_CLUSTER,
  describeIsolatedPostgres,
} from "./helpers/isolated-postgres";
import {
  RestrictedAppDatabase,
  openRestrictedAppDatabase,
} from "./helpers/restricted-app-database";
import { usersServiceOn } from "./helpers/refresh-token-fixtures";

/**
 * The Google linking rule on PostgreSQL as the restricted runtime role: a new Google account
 * gets an account with an unknowable password, the partial unique index keeps one account per
 * Google account, and an existing password account is never linked by email.
 */
describeIsolatedPostgres(
  "Google sign-in on PostgreSQL",
  AUDIT_CLUSTER,
  (connection) => {
    let db: RestrictedAppDatabase;
    let users: UsersService;
    let linker: GoogleAccountLinker;

    beforeAll(async () => {
      db = await openRestrictedAppDatabase(connection, "audit_google");
      users = usersServiceOn(db);
      linker = new GoogleAccountLinker(db.app.getRepository(User), users);
    }, 30000);

    afterAll(async () => {
      await db?.close();
    });

    const identityFor = (
      email = `${randomUUID()}@google.invalid`,
    ): GoogleIdentity => ({
      sub: `sub-${randomUUID()}`,
      email,
      emailVerified: true,
    });

    const stored = (id: string) =>
      db.admin.getRepository(User).findOne({
        where: { id },
        select: {
          id: true,
          email: true,
          password: true,
          password_set: true,
          google_sub: true,
          token_version: true,
        },
      });

    it("creates a Google-only account that password sign-in can never open", async () => {
      const identity = identityFor();

      const { session, created } = await linker.signIn(identity, {
        locale: "uk",
      });

      expect(created).toBe(true);
      const account = await stored(session.user.id);
      expect(account).toMatchObject({
        email: identity.email,
        password_set: false,
        google_sub: identity.sub,
        token_version: 0,
      });
      expect(account?.password).toMatch(/^\$2[aby]\$10\$/);
      await expect(
        users.login({
          email: identity.email,
          password: account?.password ?? "",
        }),
      ).rejects.toMatchObject({ errorCode: "INVALID_CREDENTIALS" });
      await expect(
        users.changePassword(session.user.id, {
          currentPassword: "anything",
          newPassword: "new-password-1",
          confirmPassword: "new-password-1",
        }),
      ).rejects.toMatchObject({ errorCode: "PASSWORD_NOT_SET" });
      await expect(users.signInMethodsOf(session.user.id)).resolves.toEqual({
        googleLinked: true,
        hasPassword: false,
      });

      const again = await linker.signIn(identity, { locale: null });
      expect(again.created).toBe(false);
      expect(again.session.user.id).toBe(session.user.id);
    });

    it("keeps one account per Google account in the database itself", async () => {
      const identity = identityFor();
      await linker.signIn(identity, { locale: null });

      await expect(
        db.app.getRepository(User).insert({
          email: `${randomUUID()}@google.invalid`,
          password: "fixture",
          google_sub: identity.sub,
        }),
      ).rejects.toThrow(/UQ_users_google_sub/);
    });

    it("answers 409 for a password account with the email and leaves it untouched", async () => {
      const email = `${randomUUID()}@google.invalid`;
      const owner = await db.admin
        .getRepository(User)
        .save({ email, password: "owner-hash" });
      const before = await stored(owner.id);

      await expect(
        linker.signIn(identityFor(email.toUpperCase()), { locale: null }),
      ).rejects.toMatchObject({
        statusCode: 409,
        errorCode: "GOOGLE_ACCOUNT_EXISTS",
      });

      expect(await stored(owner.id)).toEqual(before);
      expect(before).toMatchObject({ google_sub: null, password_set: true });
      const [{ n }] = await db.admin.query(
        `SELECT count(*)::int AS n FROM users WHERE LOWER(email) = $1`,
        [email],
      );
      expect(n).toBe(1);
    });

    it("links Google to a password account from Profile, after which Google signs it in", async () => {
      const email = `${randomUUID()}@google.invalid`;
      const owner = await db.admin
        .getRepository(User)
        .save({ email, password: "owner-hash" });
      const identity = identityFor(email);

      await linker.link(owner.id, identity);

      expect(await stored(owner.id)).toMatchObject({
        google_sub: identity.sub,
        password_set: true,
        password: "owner-hash",
      });
      const { session, created } = await linker.signIn(identity, {
        locale: null,
      });
      expect(created).toBe(false);
      expect(session.user.id).toBe(owner.id);
    });

    it("refuses to link a Google account that already belongs to another account", async () => {
      const identity = identityFor();
      await linker.signIn(identity, { locale: null });
      const other = await db.admin
        .getRepository(User)
        .save({ email: identity.email.replace("@", "+other@"), password: "x" });

      await expect(
        linker.link(other.id, { ...identity, email: other.email }),
      ).rejects.toMatchObject({ errorCode: "GOOGLE_LINK_CONFLICT" });
      expect((await stored(other.id))?.google_sub).toBeNull();
    });
  },
);
