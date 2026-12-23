import type { UnsubscribeTokens } from "./unsubscribe-token";

const trimSlashes = (value: string): string => value.replace(/^\/+|\/+$/g, "");

/**
 * Links inside lifecycle emails. The origin is FRONTEND_URL (never a request header); the API is
 * served under the same origin at `/<API_PREFIX>`, as in production behind nginx.
 */
export class LifecycleLinks {
  private readonly apiPrefix: string;

  constructor(
    private readonly frontendOrigin: string,
    apiPrefix: string,
    private readonly tokens: UnsubscribeTokens,
  ) {
    this.apiPrefix = trimSlashes(apiPrefix);
  }

  profile(): string {
    return `${this.frontendOrigin}/profile`;
  }

  /** The page reads the token from the fragment, so it never reaches a server log or a Referer. */
  unsubscribePage(userId: string): string {
    return `${this.frontendOrigin}/unsubscribe#t=${this.tokens.sign(userId)}`;
  }

  /** The RFC 8058 target a mail client POSTs `List-Unsubscribe=One-Click` to. */
  oneClickUnsubscribe(userId: string): string {
    const token = encodeURIComponent(this.tokens.sign(userId));
    return `${this.frontendOrigin}/${this.apiPrefix}/email/unsubscribe?t=${token}`;
  }
}
