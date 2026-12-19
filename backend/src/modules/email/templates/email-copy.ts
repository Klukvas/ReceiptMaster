import type { EmailLocale } from "../email.types";

/** Wording shared by every email. Key parity across languages is a compile-time check. */
export type CommonCopy = {
  readonly linkHint: string;
  readonly footer: string;
};

export type PasswordResetCopy = {
  readonly subject: string;
  readonly heading: string;
  readonly intro: string;
  readonly action: string;
  readonly expiry: (minutes: number) => string;
  readonly ignore: string;
};

export type WelcomeCopy = {
  readonly subject: string;
  readonly heading: string;
  readonly intro: string;
  readonly action: string;
  readonly ignore: string;
};

const englishMinutes = (minutes: number): string =>
  minutes === 1 ? "1 minute" : `${minutes} minutes`;

export const COMMON_COPY: Readonly<Record<EmailLocale, CommonCopy>> = {
  uk: {
    linkHint: "Якщо кнопка не відкривається, скопіюйте це посилання в браузер:",
    footer: "Це автоматичний службовий лист від ReceiptMaster.",
  },
  ru: {
    linkHint: "Если кнопка не открывается, скопируйте эту ссылку в браузер:",
    footer: "Это автоматическое служебное письмо от ReceiptMaster.",
  },
  en: {
    linkHint: "If the button doesn't open, copy this link into your browser:",
    footer: "This is an automated service email from ReceiptMaster.",
  },
};

// Minutes are written as "хв" / "мин" so the copy needs no plural forms.
export const PASSWORD_RESET_COPY: Readonly<
  Record<EmailLocale, PasswordResetCopy>
> = {
  uk: {
    subject: "Скидання пароля в ReceiptMaster",
    heading: "Скидання пароля",
    intro:
      "Ми отримали запит на скидання пароля до вашого акаунта в ReceiptMaster.",
    action: "Встановити новий пароль",
    expiry: (minutes) =>
      `Посилання діє ${minutes} хв, і скористатися ним можна лише один раз.`,
    ignore:
      "Якщо ви цього не робили, просто не зважайте на лист: ваш пароль лишиться без змін.",
  },
  ru: {
    subject: "Сброс пароля в ReceiptMaster",
    heading: "Сброс пароля",
    intro:
      "Мы получили запрос на сброс пароля для вашего аккаунта в ReceiptMaster.",
    action: "Задать новый пароль",
    expiry: (minutes) =>
      `Ссылка действует ${minutes} мин, и воспользоваться ею можно только один раз.`,
    ignore:
      "Если это были не вы, просто проигнорируйте письмо: пароль останется прежним.",
  },
  en: {
    subject: "Reset your ReceiptMaster password",
    heading: "Reset your password",
    intro:
      "We received a request to reset the password for your ReceiptMaster account.",
    action: "Set a new password",
    expiry: (minutes) =>
      `The link works for ${englishMinutes(minutes)} and can be used only once.`,
    ignore:
      "If you didn't ask for this, you can ignore this email. Your password stays the same.",
  },
};

export const WELCOME_COPY: Readonly<Record<EmailLocale, WelcomeCopy>> = {
  uk: {
    subject: "Вітаємо в ReceiptMaster",
    heading: "Вітаємо в ReceiptMaster!",
    intro:
      "Акаунт готовий. Додайте перше замовлення, і ReceiptMaster сформує за ним PDF-документ.",
    action: "Відкрити ReceiptMaster",
    ignore:
      "Якщо ви не реєструвалися в ReceiptMaster, просто не зважайте на цей лист.",
  },
  ru: {
    subject: "Добро пожаловать в ReceiptMaster",
    heading: "Добро пожаловать в ReceiptMaster!",
    intro:
      "Аккаунт готов. Добавьте первый заказ, и ReceiptMaster подготовит по нему документ в PDF.",
    action: "Открыть ReceiptMaster",
    ignore:
      "Если вы не регистрировались в ReceiptMaster, просто проигнорируйте это письмо.",
  },
  en: {
    subject: "Welcome to ReceiptMaster",
    heading: "Welcome to ReceiptMaster!",
    intro:
      "Your account is ready. Add your first order and ReceiptMaster will turn it into a PDF document.",
    action: "Open ReceiptMaster",
    ignore:
      "If you didn't sign up for ReceiptMaster, you can ignore this email.",
  },
};
