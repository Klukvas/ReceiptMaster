import { useEffect, useState } from "react";
import { getFeatureFlags } from "../../lib/public-config";

/** The two public-config switches the Google sign-in UI depends on. */
export interface GoogleSignInFlags {
  /** `googleSignIn`: the server has Google OAuth configured (otherwise its routes answer 404). */
  readonly googleSignIn: boolean;
  /** `emailLive`: transactional email is sent, so a password-reset link can actually arrive. */
  readonly emailLive: boolean;
}

const DORMANT: GoogleSignInFlags = { googleSignIn: false, emailLive: false };

/** Read from the shared public config; any failure there keeps the feature dormant. */
export function getGoogleSignInFlags(): Promise<GoogleSignInFlags> {
  return getFeatureFlags().then(
    ({ googleSignIn, emailLive }) => ({ googleSignIn, emailLive }),
    // A hidden button is never a broken one.
    () => DORMANT,
  );
}

/** The flags, `false` until they load (and for good on any failure). */
export function useGoogleSignInFlags(): GoogleSignInFlags & {
  readonly loaded: boolean;
} {
  const [state, setState] = useState({ ...DORMANT, loaded: false });
  useEffect(() => {
    let active = true;
    void getGoogleSignInFlags().then((flags) => {
      if (active) setState({ ...flags, loaded: true });
    });
    return () => {
      active = false;
    };
  }, []);
  return state;
}
