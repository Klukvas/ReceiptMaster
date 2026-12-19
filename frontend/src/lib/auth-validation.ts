import { EMAIL_SHAPE } from "./field-patterns";
import { MIN_PASSWORD_LENGTH, exceedsPasswordBytes } from "./password-policy";

export type AuthField = "email" | "password" | "confirmPassword";
export type AuthFieldProblem =
  | "required"
  | "invalidEmail"
  | "emailTaken"
  | "passwordTooShort"
  | "passwordTooLong"
  | "passwordsDoNotMatch";
export type AuthFieldErrors = Partial<Record<AuthField, AuthFieldProblem>>;

// Same order as the form, so the first problem is the one to focus.
const FIELD_ORDER: readonly AuthField[] = [
  "email",
  "password",
  "confirmPassword",
];

export const PROBLEM_MESSAGE_KEYS: Record<AuthFieldProblem, string> = {
  required: "errors.requiredFieldMissing",
  invalidEmail: "errors.invalidEmail",
  emailTaken: "errors.userAlreadyExists",
  passwordTooShort: "errors.passwordTooShort",
  passwordTooLong: "errors.passwordTooLong",
  passwordsDoNotMatch: "errors.passwordsDoNotMatch",
};

const emailProblem = (email: string): AuthFieldProblem | undefined => {
  if (!email.trim()) return "required";
  return EMAIL_SHAPE.test(email.trim()) ? undefined : "invalidEmail";
};

export const validateLogin = (values: {
  email: string;
  password: string;
}): AuthFieldErrors => ({
  ...(emailProblem(values.email) && { email: emailProblem(values.email) }),
  ...(!values.password && { password: "required" as const }),
});

const newPasswordProblem = (password: string): AuthFieldErrors => {
  if (!password.trim()) return { password: "required" };
  if (password.length < MIN_PASSWORD_LENGTH)
    return { password: "passwordTooShort" };
  if (exceedsPasswordBytes(password)) return { password: "passwordTooLong" };
  return {};
};

const confirmationProblem = (values: {
  password: string;
  confirmPassword: string;
}): AuthFieldErrors =>
  values.password !== values.confirmPassword
    ? { confirmPassword: "passwordsDoNotMatch" }
    : {};

export const validateRegister = (values: {
  email: string;
  password: string;
  confirmPassword: string;
}): AuthFieldErrors => ({
  ...(emailProblem(values.email) && { email: emailProblem(values.email) }),
  ...newPasswordProblem(values.password),
  ...confirmationProblem(values),
});

export const validateEmailOnly = (email: string): AuthFieldErrors => {
  const problem = emailProblem(email);
  return problem ? { email: problem } : {};
};

export const validateNewPassword = (values: {
  password: string;
  confirmPassword: string;
}): AuthFieldErrors => ({
  ...newPasswordProblem(values.password),
  ...confirmationProblem(values),
});

export const firstInvalidField = (
  errors: AuthFieldErrors,
): AuthField | undefined => FIELD_ORDER.find((field) => errors[field]);
