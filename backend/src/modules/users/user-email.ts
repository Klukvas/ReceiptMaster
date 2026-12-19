import { Raw } from "typeorm";
import { normalizeEmail } from "../../common/dto/normalized-email";

/** The one spelling an address is compared and fingerprinted in. */
export const normalizedEmailOf = (email: string): string =>
  String(normalizeEmail(email));

// Accounts created before emails were normalised may still be stored with capitals.
export const emailEquals = (email: string) =>
  Raw((alias) => `LOWER(${alias}) = :email`, {
    email: normalizedEmailOf(email),
  });

/** True when both addresses name the same mailbox under the project's normalisation. */
export const isSameEmail = (stored: string, requested: string): boolean =>
  normalizedEmailOf(stored) === normalizedEmailOf(requested);
