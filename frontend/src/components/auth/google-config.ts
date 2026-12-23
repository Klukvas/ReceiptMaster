import { useEffect, useState } from "react";

/** The two public-config switches the Google sign-in UI depends on. */
export interface GoogleSignInFlags {
  /** `googleSignIn`: the server has Google OAuth configured (otherwise its routes answer 404). */
  readonly googleSignIn: boolean;
  /** `emailLive`: transactional email is sent, so a password-reset link can actually arrive. */
  readonly emailLive: boolean;
}

const DORMANT: GoogleSignInFlags = { googleSignIn: false, emailLive: false };
const TIMEOUT_MS = 3000;

const flagOf = (config: Record<string, unknown>, key: string): boolean =>
  config[key] === true;

async function load(): Promise<GoogleSignInFlags> {
  const base = import.meta.env.VITE_API_URL || "http://localhost:3000/api/v1";
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(base.replace(/\/$/, "") + "/public-config", {
      credentials: "omit",
      referrerPolicy: "no-referrer",
      redirect: "error",
      signal: controller.signal,
    });
    if (response.status !== 200) return DORMANT;
    const value: unknown = await response.json();
    if (!value || typeof value !== "object" || Array.isArray(value))
      return DORMANT;
    const config = value as Record<string, unknown>;
    return {
      googleSignIn: flagOf(config, "googleSignIn"),
      emailLive: flagOf(config, "emailLive"),
    };
  } catch {
    // Any failure keeps the feature dormant: a hidden button is never a broken one.
    return DORMANT;
  } finally {
    clearTimeout(timer);
  }
}

let pending: Promise<GoogleSignInFlags> | undefined;

/**
 * Reads the flags with its own request instead of `getPublicConfig`, whose exact-shape check
 * would reject a config carrying these new fields. One request per document.
 */
export function getGoogleSignInFlags(): Promise<GoogleSignInFlags> {
  if (typeof window === "undefined") return Promise.resolve(DORMANT);
  return (pending ??= load());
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
