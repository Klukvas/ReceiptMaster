import { isEmail } from "class-validator";

// validator.js accepts quoted local parts that may hold spaces, commas or line breaks; one
// plain mailbox per field is all a provider request or a header should ever carry.
const SINGLE_PLAIN_MAILBOX = /^[^\s@,<>"]+@[^\s@,<>"]+$/;

/**
 * `isEmail` (the rule behind the DTOs' `@IsEmail()`, including its 254-character limit) plus a
 * check that the value is exactly one plain mailbox. Deliberately stricter than registration
 * for quoted local parts: `"john doe"@example.com` can sign up but is never mailed.
 */
export function isDeliverableAddress(value: unknown): value is string {
  return (
    typeof value === "string" &&
    SINGLE_PLAIN_MAILBOX.test(value) &&
    isEmail(value)
  );
}
