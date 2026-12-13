import { PLAN_CATALOG } from "../../lib/plan-catalog";

export const SITE_URL = "https://receiptmaster.org";
export const DEFAULT_TITLE =
  "ReceiptMaster — Orders, Documents & Analytics";
export const DEFAULT_DESCRIPTION =
  "The complete back-office for modern merchants. Manage products, customers, and orders \u2014 generate PDF waybills, quotes, invoices and acts in seconds.";
export const DEFAULT_IMAGE = `${SITE_URL}/og-image.png`;

export const LOCALE_MAP: Record<string, string> = {
  en: "en_US",
  ru: "ru_RU",
  uk: "uk_UA",
};

export const PLAN_PRICES_USD = {
  free: PLAN_CATALOG.free.monthlyPriceUsd,
  pro: PLAN_CATALOG.pro.monthlyPriceUsd,
  business: PLAN_CATALOG.business.monthlyPriceUsd,
} as const;
