import { z } from "zod";
import { isDeliverableAddress } from "./email-address";
import { EmailMessageInvalidError } from "./email.errors";
import { EMAIL_KINDS, EMAIL_LOCALES, type EmailMessage } from "./email.types";

export const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9:._-]{1,128}$/;
const MAX_SUBJECT_LENGTH = 200;
const hasNoLineBreak = (value: string) => !/[\r\n]/.test(value);
// Goes into a header between angle brackets, so anything that could end it or start another is refused.
const HEADER_SAFE_URL = /^[^\s<>,"]+$/;

const isHeaderSafeHttpUrl = (value: string): boolean => {
  if (!HEADER_SAFE_URL.test(value) || !URL.canParse(value)) return false;
  const { protocol } = new URL(value);
  return protocol === "https:" || protocol === "http:";
};

const emailMessageSchema = z.object({
  kind: z.enum(EMAIL_KINDS),
  locale: z.enum(EMAIL_LOCALES),
  to: z.object({
    // The registration DTOs' rule, so every address an account can hold can be mailed.
    email: z.string().refine(isDeliverableAddress, "must be one address"),
    userId: z.string().nullable(),
  }),
  // Checked as given, not trimmed: the subject is sent exactly as the caller built it.
  subject: z
    .string()
    .max(MAX_SUBJECT_LENGTH)
    .refine((value) => value.trim().length > 0, "must not be blank")
    .refine(hasNoLineBreak, "must be one line"),
  html: z.string().min(1),
  text: z.string().min(1),
  idempotencyKey: z.string().regex(IDEMPOTENCY_KEY_PATTERN),
  listUnsubscribeUrl: z
    .string()
    .max(2048)
    .refine(isHeaderSafeHttpUrl, "must be an absolute http(s) URL")
    .optional(),
});

/** Throws EmailMessageInvalidError naming the bad fields, never their values. */
export function assertValidEmailMessage(message: EmailMessage): void {
  const result = emailMessageSchema.safeParse(message);
  if (result.success) return;
  const fields = [
    ...new Set(result.error.issues.map(({ path }) => path.join("."))),
  ];
  throw new EmailMessageInvalidError(
    `Email message is invalid: ${fields.join(", ")}`,
  );
}
