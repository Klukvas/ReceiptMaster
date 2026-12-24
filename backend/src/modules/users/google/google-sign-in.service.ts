import { Injectable, Logger } from "@nestjs/common";
import { ApiErrors } from "../../../common/errors/ApiError";
import { isEmailLocale } from "../../email/email-locale";
import type { EmailLocale } from "../../email/email.types";
import { MAX_LOCALE_LENGTH } from "./google-auth.dto";
import { bindingMatches } from "./google-binding-cookie";
import type { GoogleOAuthConfig } from "./google-config";
import { identityFromIdToken } from "./google-id-token";
import {
  RANDOM_VALUE_PATTERN,
  exchangeGoogleCode,
  googleAuthorizationUrl,
  newRandomValue,
  sha256Hex,
} from "./google-oauth-client";
import {
  GoogleAccountLinker,
  type GoogleSignInResult,
} from "./google-account-linker";
import {
  GoogleSignInStore,
  type GoogleCodeRecord,
  type GoogleStateRecord,
} from "./google-sign-in-store";

/** Google does not document a length; real codes are about 70 characters. */
const MAX_GOOGLE_CODE_LENGTH = 512;
const PRINTABLE_ASCII = /^[\x21-\x7e]+$/;

/** The only errors the done page is ever told; provider text is never passed on. */
export type GoogleDoneError =
  | "access_denied"
  | "invalid_state"
  | "google_failed";

export type FlowStart =
  | { readonly intent: "login"; readonly locale: EmailLocale | null }
  | { readonly intent: "link"; readonly userId: string };

export interface StartedFlow {
  readonly url: string;
  /** The binding cookie value for the browser that started the flow. */
  readonly binding: string;
}

export interface CallbackParams {
  readonly state: unknown;
  readonly code: unknown;
  readonly error: unknown;
}

export type CallbackOutcome =
  | { readonly kind: "code"; readonly code: string; readonly binding: string }
  | { readonly kind: "error"; readonly error: GoogleDoneError };

export interface RedeemInput {
  readonly code: string;
  readonly attribution?: unknown;
  readonly locale?: unknown;
}

export interface RedeemResult extends GoogleSignInResult {
  readonly locale: EmailLocale | null;
}

/** "uk", "uk-UA", "RU_ru" → the language; anything else (or over 8 characters) → null. */
export function sanitizeLocale(value: unknown): EmailLocale | null {
  if (typeof value !== "string" || value.length > MAX_LOCALE_LENGTH)
    return null;
  const [language] = value.trim().toLowerCase().split(/[-_]/);
  return isEmailLocale(language) ? language : null;
}

const isGoogleCode = (value: unknown): value is string =>
  typeof value === "string" &&
  value.length <= MAX_GOOGLE_CODE_LENGTH &&
  PRINTABLE_ASCII.test(value);

const errorName = (error: unknown): string =>
  error instanceof Error ? error.name : typeof error;

const refusal = (error: GoogleDoneError): CallbackOutcome => ({
  kind: "error",
  error,
});

/**
 * The Google sign-in flow: start → Google → callback → one-time code → exchange. Logs carry
 * the phase and an error class name only: never a code, state, token, email or `sub`.
 */
@Injectable()
export class GoogleSignInService {
  private readonly logger = new Logger(GoogleSignInService.name);

  constructor(
    private readonly store: GoogleSignInStore,
    private readonly linker: GoogleAccountLinker,
  ) {}

  /** Throws GoogleSignInStoreError when Redis is unreachable; nothing is set then. */
  async start(oauth: GoogleOAuthConfig, flow: FlowStart): Promise<StartedFlow> {
    const state = newRandomValue();
    const binding = newRandomValue();
    const record: GoogleStateRecord = {
      bindingHash: sha256Hex(binding),
      intent: flow.intent,
      userId: flow.intent === "link" ? flow.userId : null,
      locale: flow.intent === "login" ? flow.locale : null,
      codeVerifier: newRandomValue(),
      nonce: newRandomValue(),
    };
    await this.store.saveState(state, record);
    const url = googleAuthorizationUrl(oauth, {
      state,
      nonce: record.nonce,
      codeVerifier: record.codeVerifier,
    });
    return { url, binding };
  }

  /** Never throws: every failure becomes one of the fixed done-page errors. */
  async callback(
    oauth: GoogleOAuthConfig,
    params: CallbackParams,
    presentedBinding: string | null,
  ): Promise<CallbackOutcome> {
    try {
      return await this.completeCallback(oauth, params, presentedBinding);
    } catch (error) {
      this.logger.warn(`google_sign_in.callback.failed ${errorName(error)}`);
      return refusal("google_failed");
    }
  }

  private async completeCallback(
    oauth: GoogleOAuthConfig,
    { state, code, error }: CallbackParams,
    presentedBinding: string | null,
  ): Promise<CallbackOutcome> {
    if (typeof state !== "string" || !RANDOM_VALUE_PATTERN.test(state))
      return refusal("invalid_state");
    // Consumed before any other check, so a refused state can never be tried again.
    const record = await this.store.takeState(state);
    if (!record || !bindingMatches(record.bindingHash, presentedBinding)) {
      this.logger.warn("google_sign_in.callback.refused phase=state");
      return refusal("invalid_state");
    }
    if (error !== undefined)
      return refusal(
        error === "access_denied" ? "access_denied" : "google_failed",
      );
    if (!isGoogleCode(code)) return refusal("google_failed");
    const idToken = await exchangeGoogleCode(oauth, code, record.codeVerifier);
    const identity = identityFromIdToken(idToken, {
      clientId: oauth.clientId,
      nonce: record.nonce,
      nowSeconds: Math.floor(Date.now() / 1000),
    });
    const oneTimeCode = newRandomValue();
    // A fresh binding value for the last step: the one the state checked is spent with it.
    const binding = newRandomValue();
    await this.store.saveCode(oneTimeCode, {
      bindingHash: sha256Hex(binding),
      intent: record.intent,
      userId: record.userId,
      locale: record.locale,
      sub: identity.sub,
      email: identity.email,
      emailVerified: identity.emailVerified,
    });
    return { kind: "code", code: oneTimeCode, binding };
  }

  /** Redeems the one-time code once, whatever the outcome, and signs in or links. */
  async redeem(
    input: RedeemInput,
    presentedBinding: string | null,
  ): Promise<RedeemResult> {
    const record = await this.takeCode(input.code);
    if (!record || !bindingMatches(record.bindingHash, presentedBinding)) {
      this.logger.warn("google_sign_in.exchange.refused phase=code");
      throw ApiErrors.GOOGLE_SIGN_IN_FAILED();
    }
    const identity = {
      sub: record.sub,
      email: record.email,
      emailVerified: record.emailVerified,
    };
    const locale = record.locale ?? sanitizeLocale(input.locale);
    if (record.intent === "link") {
      if (!record.userId) throw ApiErrors.GOOGLE_SIGN_IN_FAILED();
      return { ...(await this.linker.link(record.userId, identity)), locale };
    }
    const result = await this.linker.signIn(identity, {
      attribution: input.attribution,
      locale,
    });
    return { ...result, locale };
  }

  private async takeCode(code: unknown): Promise<GoogleCodeRecord | null> {
    if (typeof code !== "string" || !RANDOM_VALUE_PATTERN.test(code))
      return null;
    try {
      return await this.store.takeCode(code);
    } catch (error) {
      this.logger.error(
        `google_sign_in.exchange.store_unavailable ${errorName(error)}`,
      );
      throw ApiErrors.GOOGLE_SIGN_IN_UNAVAILABLE();
    }
  }
}
