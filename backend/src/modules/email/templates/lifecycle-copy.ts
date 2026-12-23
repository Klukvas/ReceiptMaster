import type { EmailLocale } from "../email.types";

/**
 * Service reminders: account facts only (a date, what changes, what stays). No client names,
 * amounts, document links or sales wording; `render-email.spec.ts` enforces the last rule.
 */
export type TrialEndingCopy = {
  readonly subject: (date: string) => string;
  readonly heading: string;
  readonly intro: (date: string) => string;
  readonly afterTrial: string;
  readonly dataStays: string;
  readonly action: string;
  readonly unsubscribeText: string;
  readonly unsubscribeLabel: string;
};

export type PaymentFailedCopy = {
  readonly subject: string;
  readonly heading: string;
  readonly intro: string;
  readonly whatToDo: string;
  readonly deadline: (date: string) => string;
  readonly dataStays: string;
  readonly action: string;
  readonly ignore: string;
};

/** Dates are written for Ukraine, where the service runs, whatever the reader's language. */
const EMAIL_DATE_TIME_ZONE = "Europe/Kyiv";
const DATE_LOCALE_TAG: Readonly<Record<EmailLocale, string>> = {
  uk: "uk-UA",
  ru: "ru-RU",
  en: "en-GB",
};

/** "5 січня 2027 р." / "5 января 2027 г." / "5 January 2027". */
export function formatEmailDate(date: Date, locale: EmailLocale): string {
  return new Intl.DateTimeFormat(DATE_LOCALE_TAG[locale], {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: EMAIL_DATE_TIME_ZONE,
  }).format(date);
}

/** uk/ru dates already end in "р."/"г.", so a sentence ending on a date must not add a second dot. */
const endSentence = (text: string): string =>
  text.endsWith(".") ? text : `${text}.`;

export const TRIAL_ENDING_COPY: Readonly<Record<EmailLocale, TrialEndingCopy>> =
  {
    uk: {
      subject: (date) => `Пробний період у ReceiptMaster закінчується ${date}`,
      heading: "Пробний період закінчується",
      intro: (date) =>
        endSentence(
          `Пробний період у вашому акаунті ReceiptMaster закінчується ${date}`,
        ),
      afterTrial:
        "Після цього акаунт повернеться до лімітів безкоштовного плану Free. Автоматичної оплати не буде.",
      dataStays:
        "Ваші замовлення, клієнти й документи лишаються в акаунті. На плані Free, коли документів одного типу більше, ніж план зберігає, кожен новий документ цього типу видаляє найстаріший або прибирає його PDF.",
      action: "Відкрити профіль",
      unsubscribeText:
        "Нагадування про пробний період можна вимкнути. Листи про оплату й безпеку акаунта надходитимуть і далі.",
      unsubscribeLabel: "Вимкнути нагадування",
    },
    ru: {
      subject: (date) => `Пробный период в ReceiptMaster заканчивается ${date}`,
      heading: "Пробный период заканчивается",
      intro: (date) =>
        endSentence(
          `Пробный период в вашем аккаунте ReceiptMaster заканчивается ${date}`,
        ),
      afterTrial:
        "После этого аккаунт вернётся к лимитам бесплатного плана Free. Автоматической оплаты не будет.",
      dataStays:
        "Ваши заказы, клиенты и документы остаются в аккаунте. На плане Free, когда документов одного типа больше, чем хранит план, каждый новый документ этого типа удаляет самый старый или убирает его PDF.",
      action: "Открыть профиль",
      unsubscribeText:
        "Напоминания о пробном периоде можно отключить. Письма об оплате и безопасности аккаунта будут приходить и дальше.",
      unsubscribeLabel: "Отключить напоминания",
    },
    en: {
      subject: (date) => `Your ReceiptMaster trial ends on ${date}`,
      heading: "Your trial is ending",
      intro: (date) =>
        endSentence(`The trial on your ReceiptMaster account ends on ${date}`),
      afterTrial:
        "After that the account goes back to the Free plan's limits. Nothing is charged automatically.",
      dataStays:
        "Your orders, clients and documents stay in the account. On the Free plan, once you have more documents of one type than the plan keeps, each new document of that type removes the oldest one or its PDF.",
      action: "Open your profile",
      unsubscribeText:
        "You can turn off trial reminders. Emails about payments and account security will still arrive.",
      unsubscribeLabel: "Turn off reminders",
    },
  };

export const PAYMENT_FAILED_COPY: Readonly<
  Record<EmailLocale, PaymentFailedCopy>
> = {
  uk: {
    subject: "Оплата підписки ReceiptMaster не пройшла",
    heading: "Оплата не пройшла",
    intro: "Останній платіж за вашу підписку ReceiptMaster не пройшов.",
    whatToDo:
      "Відкрийте профіль, перейдіть на сторінку оплати й оновіть спосіб оплати.",
    deadline: (date) =>
      `Якщо оплата не пройде до ${date}, акаунт повернеться до лімітів безкоштовного плану Free.`,
    dataStays: "Ваші замовлення, клієнти й документи лишаються в акаунті.",
    action: "Відкрити профіль",
    ignore: "Якщо ви вже оновили спосіб оплати, не зважайте на цей лист.",
  },
  ru: {
    subject: "Оплата подписки ReceiptMaster не прошла",
    heading: "Оплата не прошла",
    intro: "Последний платёж за вашу подписку ReceiptMaster не прошёл.",
    whatToDo:
      "Откройте профиль, перейдите на страницу оплаты и обновите способ оплаты.",
    deadline: (date) =>
      `Если оплата не пройдёт до ${date}, аккаунт вернётся к лимитам бесплатного плана Free.`,
    dataStays: "Ваши заказы, клиенты и документы остаются в аккаунте.",
    action: "Открыть профиль",
    ignore: "Если вы уже обновили способ оплаты, просто проигнорируйте письмо.",
  },
  en: {
    subject: "Your ReceiptMaster payment did not go through",
    heading: "Your payment did not go through",
    intro:
      "The last payment for your ReceiptMaster subscription did not go through.",
    whatToDo:
      "Open your profile, go to the billing page and update your payment method.",
    deadline: (date) =>
      `If no payment goes through by ${date}, the account goes back to the Free plan's limits.`,
    dataStays: "Your orders, clients and documents stay in the account.",
    action: "Open your profile",
    ignore:
      "If you have already updated your payment method, you can ignore this email.",
  },
};
