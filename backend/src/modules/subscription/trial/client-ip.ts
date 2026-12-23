/** The request parts the client address is read from. */
export interface ClientAddressSource {
  readonly ip?: string;
  readonly socket?: { readonly remoteAddress?: string };
}

/**
 * The value the stock throttler tracks (`req.ip` behind the trusted proxy), else the socket
 * peer. Null rather than a placeholder, which would put every such request on one counter.
 */
export const clientIpOf = (request: ClientAddressSource): string | null =>
  request.ip || request.socket?.remoteAddress || null;
