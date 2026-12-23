/** How the account can sign in, as `GET /auth/profile` reports it. */
export interface SignInMethods {
  readonly googleLinked: boolean;
  readonly hasPassword: boolean;
}

/**
 * Reads the two booleans off the profile. A server that predates them sends neither: that is
 * a password account without Google, so the password forms stay as they always were.
 */
export function signInMethodsOf(profile: unknown): SignInMethods {
  const fields =
    profile && typeof profile === "object"
      ? (profile as Record<string, unknown>)
      : {};
  return {
    googleLinked: fields.googleLinked === true,
    hasPassword: fields.hasPassword !== false,
  };
}
