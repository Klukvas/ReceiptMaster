import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import * as bcrypt from "bcrypt";
import { randomBytes } from "crypto";
import { IsNull, Repository } from "typeorm";
import { ApiErrors } from "../../../common/errors/ApiError";
import {
  isUniqueViolationOf,
  isUniqueViolationOnColumn,
} from "../../../common/utils/unique-violation.util";
import type { EmailLocale } from "../../email/email.types";
import { INITIAL_TOKEN_VERSION } from "../access-token";
import { AuthResponseDto } from "../dto/auth-response.dto";
import { User } from "../entities/user.entity";
import { emailEquals, isSameEmail, normalizedEmailOf } from "../user-email";
import { UsersService } from "../users.service";
import type { GoogleIdentity } from "./google-id-token";

const BCRYPT_ROUNDS = 10;
const UNKNOWN_PASSWORD_BYTES = 32;
export const GOOGLE_SUB_INDEX = "UQ_users_google_sub";

/** What signing in needs of an account: `token_version` is not selected by default. */
const SESSION_COLUMNS = {
  id: true,
  email: true,
  isActive: true,
  token_version: true,
} as const;

export interface GoogleSignInResult {
  readonly session: AuthResponseDto;
  /** True when this sign-in created the account: the caller then welcomes it like a sign-up. */
  readonly created: boolean;
}

export interface NewAccountDetails {
  readonly attribution?: unknown;
  readonly locale: EmailLocale | null;
}

type SessionAccount = Pick<User, "id" | "email" | "isActive" | "token_version">;

/**
 * Who a Google identity is in this app. Accounts are matched on the Google `sub` only. An
 * email match never links silently: emails are not verified at sign-up, so whoever
 * pre-registered an address would keep password access to the victim's account. The owner of
 * a password account connects Google from Profile instead (`link`), after a password check.
 */
@Injectable()
export class GoogleAccountLinker {
  constructor(
    @InjectRepository(User) private readonly users: Repository<User>,
    private readonly usersService: UsersService,
  ) {}

  async signIn(
    identity: GoogleIdentity,
    details: NewAccountDetails,
  ): Promise<GoogleSignInResult> {
    const linked = await this.users.findOne({
      where: { google_sub: identity.sub },
      select: SESSION_COLUMNS,
    });
    if (linked)
      return { session: await this.sessionFor(linked), created: false };
    if (!identity.emailVerified) throw ApiErrors.GOOGLE_EMAIL_UNVERIFIED();
    const sameEmail = await this.users.findOne({
      where: { email: emailEquals(identity.email) },
      select: { id: true },
    });
    if (sameEmail) throw ApiErrors.GOOGLE_ACCOUNT_EXISTS(identity.email);
    return {
      session: await this.createAccount(identity, details),
      created: true,
    };
  }

  async link(
    userId: string,
    identity: GoogleIdentity,
  ): Promise<GoogleSignInResult> {
    const account = await this.users.findOne({
      where: { id: userId },
      select: { ...SESSION_COLUMNS, google_sub: true },
    });
    if (!account?.isActive) throw ApiErrors.GOOGLE_SIGN_IN_FAILED();
    if (!identity.emailVerified) throw ApiErrors.GOOGLE_EMAIL_UNVERIFIED();
    if (!isSameEmail(account.email, identity.email))
      throw ApiErrors.GOOGLE_EMAIL_MISMATCH();
    if (account.google_sub === identity.sub)
      return { session: await this.sessionFor(account), created: false };
    if (account.google_sub) throw ApiErrors.GOOGLE_LINK_CONFLICT();
    const owner = await this.users.findOne({
      where: { google_sub: identity.sub },
      select: { id: true },
    });
    if (owner) throw ApiErrors.GOOGLE_LINK_CONFLICT();
    await this.attachSub(account.id, identity.sub);
    return { session: await this.sessionFor(account), created: false };
  }

  private async sessionFor(account: SessionAccount): Promise<AuthResponseDto> {
    if (!account.isActive) throw ApiErrors.GOOGLE_SIGN_IN_FAILED();
    return this.usersService.issueSession(account, account.token_version);
  }

  /** Only while the account has none: a concurrent link of another Google account loses. */
  private async attachSub(userId: string, sub: string): Promise<void> {
    let affected: number | undefined;
    try {
      ({ affected } = await this.users.update(
        { id: userId, google_sub: IsNull() },
        { google_sub: sub },
      ));
    } catch (error) {
      if (isUniqueViolationOf(error, GOOGLE_SUB_INDEX))
        throw ApiErrors.GOOGLE_LINK_CONFLICT();
      throw error;
    }
    if (!affected) throw ApiErrors.GOOGLE_LINK_CONFLICT();
  }

  /**
   * `password` stays NOT NULL: the account gets a bcrypt hash of random bytes that are
   * thrown away at once, so password sign-in simply never matches until a reset sets one.
   */
  private async createAccount(
    identity: GoogleIdentity,
    details: NewAccountDetails,
  ): Promise<AuthResponseDto> {
    const unknownPassword = await bcrypt.hash(
      randomBytes(UNKNOWN_PASSWORD_BYTES).toString("base64url"),
      BCRYPT_ROUNDS,
    );
    const account = this.users.create({
      email: normalizedEmailOf(identity.email),
      password: unknownPassword,
      password_set: false,
      google_sub: identity.sub,
      email_locale: details.locale,
      ...this.usersService.signupAttributionColumns(details.attribution),
    });
    let saved: User;
    try {
      saved = await this.users.save(account);
    } catch (error) {
      // A sign-up with the same address won the race: still never a silent link.
      if (isUniqueViolationOnColumn(error, "email"))
        throw ApiErrors.GOOGLE_ACCOUNT_EXISTS(identity.email);
      // The same Google account finished a parallel sign-in first; a retry signs in.
      if (isUniqueViolationOf(error, GOOGLE_SUB_INDEX))
        throw ApiErrors.GOOGLE_SIGN_IN_FAILED();
      throw error;
    }
    return this.usersService.issueSession(saved, INITIAL_TOKEN_VERSION);
  }
}
