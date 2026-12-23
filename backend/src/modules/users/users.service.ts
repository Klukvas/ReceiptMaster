import { Injectable, Logger } from "@nestjs/common";
import { ApiErrors } from "../../common/errors/ApiError";
import { InjectRepository } from "@nestjs/typeorm";
import { EntityManager, Repository } from "typeorm";
import { JwtService } from "@nestjs/jwt";
import { ConfigService } from "@nestjs/config";
import * as bcrypt from "bcrypt";
import { User } from "./entities/user.entity";
import { RefreshToken } from "./entities/refresh-token.entity";
import { sanitizeAttribution } from "./dto/attribution.dto";
import { RegisterDto } from "./dto/register.dto";
import { LoginDto } from "./dto/login.dto";
import { UpdateProfileDto } from "./dto/update-profile.dto";
import { ChangePasswordDto } from "./dto/change-password.dto";
import { AuthResponseDto } from "./dto/auth-response.dto";
import { emailEquals, isSameEmail } from "./user-email";

import { isUniqueViolationOnColumn } from "../../common/utils/unique-violation.util";
import { REFRESH_TOKEN_PATTERN } from "./dto/refresh-token.dto";
import {
  INITIAL_TOKEN_VERSION,
  accessTokenClaims,
  bumpTokenVersion,
} from "./access-token";
import {
  familyOf,
  findPresentedToken,
  isReplay,
  issueRefreshToken,
  redeemRefreshToken,
  revokePresentedToken,
  revokeRefreshTokenFamily,
} from "./refresh-tokens";

/** Decided inside the rotation transaction; the 401 is thrown only after it commits. */
type RefreshOutcome =
  | { readonly kind: "rotated"; readonly response: AuthResponseDto }
  | { readonly kind: "rejected" }
  | {
      readonly kind: "replayed";
      readonly userId: string;
      readonly familyId: string;
      readonly revokedCount: number;
    };

const REJECTED: RefreshOutcome = { kind: "rejected" };

/** What a password or email change reads of the account. */
const PASSWORD_CHECK_COLUMNS = {
  id: true,
  email: true,
  password: true,
  password_set: true,
} as const;

/** How the account can sign in, as the profile shows it; never the Google subject itself. */
export interface SignInMethods {
  readonly googleLinked: boolean;
  readonly hasPassword: boolean;
}

@Injectable()
export class UsersService {
  private readonly logger = new Logger(UsersService.name);

  constructor(
    @InjectRepository(User)
    private userRepository: Repository<User>,
    @InjectRepository(RefreshToken)
    private refreshTokenRepository: Repository<RefreshToken>,
    private jwtService: JwtService,
    private configService: ConfigService,
  ) {}

  private createRefreshToken(userId: string): Promise<string> {
    return issueRefreshToken(this.refreshTokenRepository.manager, userId);
  }

  async register(registerDto: RegisterDto): Promise<AuthResponseDto> {
    const { email, password } = registerDto;

    const existingUser = await this.userRepository.findOne({
      where: { email: emailEquals(email) },
    });

    if (existingUser) {
      throw ApiErrors.USER_ALREADY_EXISTS(registerDto.email);
    }

    const saltRounds = 10;
    const _hashedPassword = await bcrypt.hash(password, saltRounds);

    const user = this.userRepository.create({
      email,
      password: _hashedPassword,
      // The sign-up language (validated by RegisterDto); later lifecycle emails are written in it.
      email_locale: registerDto.locale ?? null,
      ...this.signupAttributionColumns(registerDto.attribution),
    });

    let savedUser: User;
    try {
      savedUser = await this.userRepository.save(user);
    } catch (error) {
      // Two registrations can both pass the pre-check above; the unique email
      // index settles the race and the loser gets the same 409.
      if (isUniqueViolationOnColumn(error, "email")) {
        throw ApiErrors.USER_ALREADY_EXISTS(registerDto.email);
      }
      throw error;
    }

    // A new row starts at the column default.
    return this.issueSession(savedUser, INITIAL_TOKEN_VERSION);
  }

  /**
   * The sign-up attribution columns of a new account (empty when attribution is off or the
   * input holds nothing valid). Applied only when an account is created, never on sign-in.
   */
  signupAttributionColumns(raw: unknown): Partial<User> {
    const attribution = sanitizeAttribution(raw);
    if (!attribution) return {};
    const enabled = this.configService.get<unknown>("ATTRIBUTION_ENABLED");
    if (enabled !== true && enabled !== "true") return {};
    return {
      signup_utm_source: attribution.utmSource,
      signup_utm_medium: attribution.utmMedium,
      signup_utm_campaign: attribution.utmCampaign,
      signup_utm_content: attribution.utmContent,
      signup_utm_term: attribution.utmTerm,
      signup_ref: attribution.ref,
      signup_referrer_origin: attribution.referrerOrigin,
      signup_landing_path: attribution.landingPath,
    };
  }

  /** A new session in a new rotation family, as a login issues it. */
  async issueSession(
    user: Pick<User, "id" | "email">,
    tokenVersion: number,
  ): Promise<AuthResponseDto> {
    return {
      access_token: this.signAccessToken(user, tokenVersion),
      refresh_token: await this.createRefreshToken(user.id),
      user: {
        id: user.id,
        email: user.email,
      },
    };
  }

  async login(loginDto: LoginDto): Promise<AuthResponseDto> {
    const { email, password } = loginDto;

    const user = await this.userRepository.findOne({
      where: { email: emailEquals(email) },
      select: {
        id: true,
        email: true,
        password: true,
        isActive: true,
        token_version: true,
      },
    });

    if (!user || !user.isActive) {
      throw ApiErrors.INVALID_CREDENTIALS();
    }

    // A Google-only account stores a hash of random bytes nobody knows: it never matches.
    const isPasswordValid = await bcrypt.compare(password, user.password);
    if (!isPasswordValid) {
      throw ApiErrors.INVALID_CREDENTIALS();
    }

    return this.issueSession(user, user.token_version);
  }

  /**
   * Single-use rotation: redeeming the old token and inserting its successor
   * commit together. Of concurrent refreshes with one token only the first
   * conditional UPDATE matches; the rest re-check after it commits and get 401.
   * A failed successor insert rolls the redemption back, so the token still works.
   * A spent token presented after the replay grace window revokes its whole
   * family; that revocation commits before the 401 is thrown.
   */
  async refreshToken(token: string): Promise<AuthResponseDto> {
    this.assertRefreshToken(token);
    const outcome = await this.refreshTokenRepository.manager.transaction(
      (manager) => this.rotateRefreshToken(manager, token),
    );
    if (outcome.kind === "rotated") {
      return outcome.response;
    }
    if (outcome.kind === "replayed") {
      this.logger.warn(
        `Refresh token replay: revoked ${outcome.revokedCount} live token(s) of family ${outcome.familyId} (user ${outcome.userId})`,
      );
    }
    throw ApiErrors.UNAUTHORIZED();
  }

  private async rotateRefreshToken(
    manager: EntityManager,
    token: string,
  ): Promise<RefreshOutcome> {
    const presented = await findPresentedToken(manager, token);
    if (!presented) {
      return REJECTED;
    }
    // Lock order users → refresh_tokens, as in changePassword. FOR NO KEY UPDATE
    // serializes every rotation and password change of one user, so a family
    // or password revocation always runs after (and sees) any successor a
    // concurrent rotation inserted, or before it (and that redemption fails).
    // Unlike FOR UPDATE it leaves the FK checks of inserts referencing the user free.
    const user = await manager.findOne(User, {
      where: { id: presented.user_id },
      select: { id: true, email: true, isActive: true, token_version: true },
      lock: { mode: "for_no_key_update" },
    });
    if (!user?.isActive) {
      return REJECTED;
    }

    const now = new Date();
    if (await redeemRefreshToken(manager, presented.id, now)) {
      return {
        kind: "rotated",
        response: await this.issueSuccessor(manager, user, familyOf(presented)),
      };
    }

    // Expired, revoked, or redeemed — possibly by a rotation that committed while
    // this one waited. This later statement sees that commit and its redeemed_at.
    const current = await findPresentedToken(manager, token);
    if (!current || !isReplay(current, now)) {
      return REJECTED;
    }
    const familyId = familyOf(current);
    const revokedCount = await revokeRefreshTokenFamily(manager, familyId);
    return { kind: "replayed", userId: user.id, familyId, revokedCount };
  }

  /** `familyId` omitted starts a new rotation family, as a login does. */
  private async issueSuccessor(
    manager: EntityManager,
    user: Pick<User, "id" | "email" | "token_version">,
    familyId?: string,
  ): Promise<AuthResponseDto> {
    return {
      access_token: this.signAccessToken(user, user.token_version),
      refresh_token: await issueRefreshToken(manager, user.id, familyId),
      user: {
        id: user.id,
        email: user.email,
      },
    };
  }

  private signAccessToken(
    user: Pick<User, "id" | "email">,
    tokenVersion: number,
  ): string {
    return this.jwtService.sign(accessTokenClaims(user, tokenVersion));
  }

  /**
   * Logout: ends every access token of `userId` (other devices refresh silently, their
   * refresh tokens stay valid) and revokes the presented refresh token if it is
   * `userId`'s own; any other token is a silent no-op.
   */
  async revokeRefreshToken(token: string, userId: string): Promise<void> {
    this.assertRefreshToken(token);
    // Users row first: the lock order rotation and changePassword use.
    await this.refreshTokenRepository.manager.transaction(async (manager) => {
      await bumpTokenVersion(manager, userId);
      await revokePresentedToken(manager, token, userId);
    });
  }

  private assertRefreshToken(token: unknown): asserts token is string {
    if (typeof token !== "string" || !REFRESH_TOKEN_PATTERN.test(token)) {
      throw ApiErrors.UNAUTHORIZED();
    }
  }

  /** Pass a transaction's manager to revoke within it. */
  async revokeAllUserTokens(
    userId: string,
    manager?: EntityManager,
  ): Promise<void> {
    const repository =
      manager?.getRepository(RefreshToken) ?? this.refreshTokenRepository;
    await repository.update(
      { user_id: userId, revoked: false },
      { revoked: true },
    );
  }

  async findById(id: string): Promise<User | null> {
    return this.userRepository.findOne({
      where: { id },
    });
  }

  async findByEmail(email: string): Promise<User | null> {
    return this.userRepository.findOne({
      where: { email: emailEquals(email) },
    });
  }

  /** Read for the profile; `google_sub` and `password_set` are not selected by default. */
  async signInMethodsOf(userId: string): Promise<SignInMethods> {
    const account = await this.userRepository.findOne({
      where: { id: userId },
      select: { id: true, google_sub: true, password_set: true },
    });
    return {
      googleLinked: Boolean(account?.google_sub),
      hasPassword: account?.password_set !== false,
    };
  }

  /**
   * Re-checks the signed-in user's password before a sensitive change that is not itself a
   * password or email change (connecting Google): a stolen access token alone is not enough.
   */
  async verifyCurrentPassword(
    userId: string,
    candidate: string,
  ): Promise<void> {
    const user = await this.userRepository.findOne({
      where: { id: userId },
      select: PASSWORD_CHECK_COLUMNS,
    });
    if (!user) {
      throw ApiErrors.USER_NOT_FOUND(userId);
    }
    await this.assertCurrentPassword(candidate, user);
  }

  async updateProfile(
    userId: string,
    updateProfileDto: UpdateProfileDto,
  ): Promise<Omit<User, "password">> {
    const { email, currentPassword } = updateProfileDto;

    const user = await this.userRepository.findOne({
      where: { id: userId },
      select: PASSWORD_CHECK_COLUMNS,
    });
    if (!user) {
      throw ApiErrors.USER_NOT_FOUND(userId);
    }

    // A stolen access token alone must not move the account to another mailbox, where a
    // password reset would make the takeover permanent. Checked before the duplicate check
    // so that check cannot be used to probe addresses without the password.
    if (!isSameEmail(user.email, email)) {
      if (user.password_set === false) {
        throw ApiErrors.PASSWORD_NOT_SET();
      }
      if (!currentPassword) {
        throw ApiErrors.VALIDATION_ERROR(
          "currentPassword",
          "Current password is required to change the email",
        );
      }
      await this.assertCurrentPassword(currentPassword, user);
    }

    const existingUser = await this.userRepository.findOne({
      where: { email: emailEquals(email) },
    });

    if (existingUser && existingUser.id !== userId) {
      throw ApiErrors.USER_ALREADY_EXISTS(email);
    }

    await this.userRepository.update(userId, { email });

    const updatedUser = await this.userRepository.findOne({
      where: { id: userId },
    });

    if (!updatedUser) {
      throw ApiErrors.USER_NOT_FOUND(userId);
    }

    const { password: _password, ...userWithoutPassword } = updatedUser;
    return userWithoutPassword;
  }

  /**
   * Ends every session of the account (access tokens through the version bump, refresh
   * tokens by revocation) and returns a fresh pair, in a new rotation family, for the
   * session that asked, so it stays signed in.
   */
  async changePassword(
    userId: string,
    changePasswordDto: ChangePasswordDto,
  ): Promise<AuthResponseDto> {
    const { currentPassword, newPassword, confirmPassword } = changePasswordDto;

    if (newPassword !== confirmPassword) {
      throw ApiErrors.VALIDATION_ERROR(
        "password",
        "New password and confirmation do not match",
      );
    }

    const user = await this.userRepository.findOne({
      where: { id: userId },
      select: PASSWORD_CHECK_COLUMNS,
    });

    if (!user) {
      throw ApiErrors.USER_NOT_FOUND(userId);
    }

    await this.assertCurrentPassword(currentPassword, user);

    const isSamePassword = await bcrypt.compare(newPassword, user.password);
    if (isSamePassword) {
      throw ApiErrors.VALIDATION_ERROR(
        "newPassword",
        "New password must be different from the current one",
      );
    }

    const saltRounds = 10;
    const hashedPassword = await bcrypt.hash(newPassword, saltRounds);

    // One transaction, users row first (the lock order rotation uses): an
    // in-flight rotation holds that row FOR NO KEY UPDATE, so this UPDATE waits
    // for its successor to commit and the revocation, a later statement, sees it.
    // The caller's new refresh token is inserted after the revocation, so it survives.
    return this.userRepository.manager.transaction(async (manager) => {
      await manager.update(User, userId, { password: hashedPassword });
      const tokenVersion = await bumpTokenVersion(manager, userId);
      // The account was read above; gone now means deleted mid-request.
      if (tokenVersion === null) throw ApiErrors.USER_NOT_FOUND(userId);
      await this.revokeAllUserTokens(userId, manager);
      return this.issueSuccessor(manager, {
        id: user.id,
        email: user.email,
        token_version: tokenVersion,
      });
    });
  }

  /**
   * The frontend maps this exact text for both a password change and an email change. An
   * account without a password of its own (created through Google) gets PASSWORD_NOT_SET:
   * its stored hash is of random bytes, so no answer could ever be right.
   */
  private async assertCurrentPassword(
    candidate: string,
    account: Pick<User, "password" | "password_set">,
  ): Promise<void> {
    if (account.password_set === false) {
      throw ApiErrors.PASSWORD_NOT_SET();
    }
    if (!(await bcrypt.compare(candidate, account.password))) {
      throw ApiErrors.VALIDATION_ERROR(
        "currentPassword",
        "Current password is incorrect",
      );
    }
  }
}
