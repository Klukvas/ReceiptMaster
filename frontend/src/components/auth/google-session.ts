import { authApi } from "../../lib/api";
import { currentApiLocale } from "../../lib/api-locale";
import { clearAttribution, registrationAttribution } from "../../lib/attribution";
import { storeSession } from "../../lib/auth-session";
import { navigateOutOfDialogs } from "../../hooks/useBackClosesDialog";

// The server issues 32 random bytes as base64url (43 characters); the bounds leave room
// without accepting anything that could not be a code.
const CODE_FRAGMENT = /^[A-Za-z0-9_-]{16,128}$/;

const FRAGMENT_ERRORS = ["access_denied", "invalid_state", "google_failed"] as const;
export type GoogleFragmentError = (typeof FRAGMENT_ERRORS)[number] | "missing";

export type GoogleDoneFragment =
  | { readonly kind: "code"; readonly code: string }
  | { readonly kind: "error"; readonly error: GoogleFragmentError };

/** What the callback put in `/auth/google/done#…`; anything unexpected reads as "missing". */
export function readGoogleDoneFragment(hash: string): GoogleDoneFragment {
  const params = new URLSearchParams(hash.replace(/^#/, ""));
  const code = params.get("code");
  if (code !== null && CODE_FRAGMENT.test(code)) return { kind: "code", code };
  const error = params.get("error");
  const known = FRAGMENT_ERRORS.find((value) => value === error);
  return { kind: "error", error: known ?? "missing" };
}

/**
 * Redeems the code and starts the session exactly as a sign-up does: tokens stored, the
 * first-touch record spent, then a full load of the dashboard that the AuthProvider boots from.
 */
async function signInWithCode(code: string): Promise<void> {
  const attribution = await registrationAttribution();
  const response = await authApi.googleExchange({
    code,
    locale: currentApiLocale(),
    ...(attribution && { attribution }),
  });
  clearAttribution();
  const { access_token, refresh_token } = response.data;
  storeSession({ accessToken: access_token, refreshToken: refresh_token });
  navigateOutOfDialogs("/dashboard");
}

let redeeming: { readonly code: string; readonly promise: Promise<void> } | undefined;

/**
 * One request per code even when StrictMode runs the page's effect twice: the code works once,
 * so a second request would only turn a success into GOOGLE_SIGN_IN_FAILED.
 */
export function completeGoogleSignIn(code: string): Promise<void> {
  if (redeeming?.code !== code)
    redeeming = { code, promise: signInWithCode(code) };
  return redeeming.promise;
}
