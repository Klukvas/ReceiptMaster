import { createHash } from "crypto";
import { HttpStatus } from "@nestjs/common";
import { EntityManager } from "typeorm";
import { ApiErrors } from "../../common/errors/ApiError";
import {
  assertValidIdempotencyKey,
  payloadFingerprint,
} from "../../common/idempotency/idempotent-create";
import { IdempotencyKey } from "./entities/idempotency-key.entity";

const REPEAT_IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

export type RepeatIdempotencyRequest = Readonly<{
  key: string;
  userId: string;
  /** Source order id and body: a reused key with another source or body is refused with 422. */
  payload: unknown;
}>;

export type RepeatIdempotencyResult<T> =
  | { readonly replayed: false; readonly data: T }
  | { readonly replayed: true; readonly data: Record<string, unknown> };

/**
 * The stored key of a repeat: the same `order-repeat:<sha256>` shape as the scoped keys of
 * `createIdempotently`, so it never equals a raw order-create key or another scope's key.
 */
export function repeatIdempotencyKey(key: string): string {
  return `order-repeat:${createHash("sha256").update(key).digest("hex")}`;
}

/**
 * `createIdempotently` semantics (common/idempotency) for a repeat, inside the caller's
 * transaction and before any other lock: same-key requests queue on the key's advisory lock,
 * a stored response within 24 h is replayed, a different payload under the key answers 422,
 * and a failed repeat stores nothing. Kept here because the common helper's scopes are closed.
 */
export async function repeatIdempotently<T extends object>(
  manager: EntityManager,
  request: RepeatIdempotencyRequest,
  run: () => Promise<T>,
): Promise<RepeatIdempotencyResult<T>> {
  assertValidIdempotencyKey(request.key);
  const key = repeatIdempotencyKey(request.key);
  const fingerprint = payloadFingerprint(request.payload);
  await manager.query("SELECT pg_advisory_xact_lock(hashtext($1))", [key]);

  const stored = await manager.findOne(IdempotencyKey, {
    where: { key, user_id: request.userId },
  });
  if (stored && stored.expires_at > new Date()) {
    if (stored.payload_hash !== fingerprint) {
      throw ApiErrors.IDEMPOTENCY_KEY_REUSED();
    }
    return { replayed: true, data: stored.response };
  }
  if (stored) {
    await manager.delete(IdempotencyKey, { id: stored.id });
  }

  const created = await run();
  await manager.insert(IdempotencyKey, {
    key,
    user_id: request.userId,
    // order_id stays NULL: a repeat key does not replay through the order-create path.
    response: JSON.parse(JSON.stringify(created)),
    payload_hash: fingerprint,
    status_code: HttpStatus.CREATED,
    expires_at: new Date(Date.now() + REPEAT_IDEMPOTENCY_TTL_MS),
  });
  return { replayed: false, data: created };
}
