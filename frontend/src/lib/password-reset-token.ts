// The server issues 32 random bytes as base64url without padding: 43 characters.
const TOKEN_FRAGMENT = /^#token=([A-Za-z0-9_-]{43})$/;

/** The reset token from a URL fragment such as "#token=...", or null when it is missing or malformed. */
export function readResetToken(hash: string): string | null {
  return TOKEN_FRAGMENT.exec(hash)?.[1] ?? null;
}

/** Drops the fragment from the address bar (keeping the router's history state) so the token is not left in history, screenshots or referrers. */
export function removeFragmentFromAddressBar(): void {
  const { pathname, search } = window.location;
  window.history.replaceState(window.history.state, "", pathname + search);
}
