import { Injectable, Logger } from "@nestjs/common";
import * as fs from "fs/promises";
import * as path from "path";
import Handlebars from "handlebars";
import { Order } from "../../orders/entities/order.entity";
import { MoneyUtil } from "../../../common/utils/money.util";
import { DEFAULT_RECEIPT_TITLE } from "../templates/translations/defaults";
import {
  DEFAULT_DOCUMENT_FORMATTING,
  formatDocumentDate,
} from "../../../common/utils/document-formatting.util";
import type { Formatting } from "../../settings/document-config";
import { PRINT_LAYOUT_CSS } from "../templates/print-layout";
import {
  DOCUMENT_PARTIALS,
  SIGNOFF_PARTIALS,
} from "../templates/document-blocks";
import type { DocumentView } from "./document-view";

export interface TemplateData {
  // Company info
  companyName: string;
  companyAddress?: string;
  companyEmail?: string;
  companyPhone?: string;
  companyTaxId?: string;
  companyIban?: string;
  companySwift?: string;
  companyWebsite?: string;
  companyTagline?: string;
  hasCustomLogo: boolean;
  logoPath?: string;
  logoStyle?: string;
  logoSlotStyle?: string;

  // Present for invoices and acts only; waybills render without it.
  document?: DocumentView;
  /** Fixed heading of a typed document; wins over every title rule below. */
  documentTitle?: string;

  // Receipt info
  receiptTitle: string;
  language: string;
  hasCustomReceiptTitle?: boolean;
  receiptNumber: string;
  orderDate: string;
  generatedAt: string;

  // Recipient info
  recipientName: string;
  recipientEmail?: string;
  recipientPhone?: string;
  recipientAddress?: string;

  // Items
  items: Array<{
    productName: string;
    itemUnit?: string;
    qty: number;
    unitPrice: string;
    lineTotal: string;
  }>;

  // Totals
  subtotal: string;
  total: string;

  // Fonts
  fontRegular: string;
  fontBold: string;

  // Translations
  translations: Record<string, string>;

  // Footer customization
  footerTitle?: string;
  footerSubtitle?: string;
  /** Typed documents only: true when nothing would fill the footer. Absent means shown. */
  footerHidden?: boolean;

  // Branded template
  primaryColor?: string;

  // Proforma invoice
  paymentTerms?: string;
  deliveryTerms?: string;
}

export enum ReceiptTemplate {
  STANDARD = "standard",
  COMPACT = "compact",
  CLASSIC = "classic",
  MODERN = "modern",
  ELEGANT = "elegant",
  VINTAGE = "vintage",
  TECH = "tech",
  WAVE = "wave",
  MINIMAL = "minimal",
  CORPORATE = "corporate",
  THERMAL = "thermal",
  DARK = "dark",
  BRANDED = "branded",
  DELIVERY = "delivery",
  PROFORMA = "proforma",
}

const BASE64 = /^[A-Za-z0-9+/_-]*={0,2}$/;

/**
 * A font for `url('data:font/ttf;base64,{{{fontRegular}}}')`. The templates insert it
 * unescaped: `{{…}}` turned the "=" padding into "&#x3D;", which `<style>` never decodes, so
 * NotoSans-Regular (whose base64 ends in "=") was an invalid data URL. Chromium logged
 * ERR_INVALID_URL and printed the regular text in a system font. Only plain base64, which cannot
 * leave the CSS string, gets through; anything else is dropped.
 */
function base64Font(value: string): string {
  return BASE64.test(value) ? value : "";
}

@Injectable()
export class TemplateService {
  private readonly logger = new Logger(TemplateService.name);
  private readonly handlebars = Handlebars.create();
  private templates: Map<string, HandlebarsTemplateDelegate> = new Map();
  private fonts: Map<string, string> = new Map();
  private translations: Map<string, Record<string, string>> = new Map();
  readonly ready: Promise<void>;

  constructor() {
    this.registerHelpers();
    this.handlebars.registerPartial("printLayout", PRINT_LAYOUT_CSS);
    for (const [name, partial] of Object.entries({
      ...DOCUMENT_PARTIALS,
      ...SIGNOFF_PARTIALS,
    }))
      this.handlebars.registerPartial(name, partial);
    this.ready = Promise.all([this.loadFonts(), this.loadTranslations()]).then(
      () => undefined,
    );
  }

  private registerHelpers() {
    this.handlebars.registerHelper(
      "formatCurrency",
      (cents: number, currency: string) => {
        return MoneyUtil.formatCentsToCurrency(cents, currency);
      },
    );

    this.handlebars.registerHelper("add", (a: number, b: number) => {
      return a + b;
    });

    this.handlebars.registerHelper(
      "hexToRgba",
      (hex: string, alpha: number) => {
        if (!hex || typeof hex !== "string") return `rgba(59,130,246,${alpha})`;
        const clean = hex.replace("#", "");
        const r = parseInt(clean.substring(0, 2), 16) || 0;
        const g = parseInt(clean.substring(2, 4), 16) || 0;
        const b = parseInt(clean.substring(4, 6), 16) || 0;
        return `rgba(${r},${g},${b},${alpha})`;
      },
    );
  }

  private async loadFonts() {
    try {
      const possiblePaths = [
        // Production path (dist)
        path.join(__dirname, "../../assets/fonts"),
        // Alternative production path
        path.join(process.cwd(), "dist/modules/assets/fonts"),
        // Development path (src)
        path.join(__dirname, "../../../assets/fonts"),
        // Alternative development path
        path.join(process.cwd(), "src/assets/fonts"),
      ];

      let fontsPath: string | null = null;

      for (const testPath of possiblePaths) {
        try {
          await fs.access(testPath);
          fontsPath = testPath;
          break;
        } catch {
          // Continue to next path
        }
      }

      if (!fontsPath) {
        this.logger.error("Fonts directory not found in any expected location");
        return;
      }

      this.logger.log(`Loading fonts from: ${fontsPath}`);

      // Load regular font
      const regularFontPath = path.join(fontsPath, "NotoSans-Regular.ttf");
      const regularFontBuffer = await fs.readFile(regularFontPath);
      this.fonts.set("regular", regularFontBuffer.toString("base64"));

      // Load bold font
      const boldFontPath = path.join(fontsPath, "NotoSans_Condensed-Bold.ttf");
      const boldFontBuffer = await fs.readFile(boldFontPath);
      this.fonts.set("bold", boldFontBuffer.toString("base64"));

      this.logger.log("Fonts loaded successfully");
    } catch (error) {
      this.logger.error("Failed to load fonts:", error);
      // Continue without fonts - will fallback to system fonts
    }
  }

  private async loadTranslations() {
    try {
      const possiblePaths = [
        // Production path (dist)
        path.join(__dirname, "../templates/translations"),
        // Alternative production path
        path.join(
          process.cwd(),
          "dist/modules/receipts/templates/translations",
        ),
        // Development path (src)
        path.join(process.cwd(), "src/modules/receipts/templates/translations"),
      ];

      let translationsPath: string | null = null;

      for (const testPath of possiblePaths) {
        try {
          await fs.access(testPath);
          translationsPath = testPath;
          break;
        } catch {
          // Continue to next path
        }
      }

      if (!translationsPath) {
        this.logger.error(
          "Translations directory not found in any expected location",
        );
        return;
      }

      this.logger.log(`Loading translations from: ${translationsPath}`);

      const languages = ["en", "ru", "uk"];

      for (const lang of languages) {
        const translationPath = path.join(translationsPath, `${lang}.json`);
        const translationContent = await fs.readFile(translationPath, "utf-8");
        const translationData = JSON.parse(translationContent);
        this.translations.set(lang, translationData);
      }

      this.logger.log("Translations loaded successfully");
    } catch (error) {
      this.logger.error("Failed to load translations:", error);
      // Continue without translations - will use fallback
    }
  }

  async loadTemplate(
    templateName: ReceiptTemplate,
  ): Promise<HandlebarsTemplateDelegate> {
    const isDevelopment =
      __dirname.includes("/src/") || process.env.NODE_ENV !== "production";
    if (!isDevelopment && this.templates.has(templateName)) {
      return this.templates.get(templateName)!;
    }

    try {
      // Try multiple possible paths for template files
      const possiblePaths = [
        // Production path (dist)
        path.join(__dirname, `../templates/html/${templateName}-receipt.html`),
        // Development path (src)
        path.join(
          __dirname,
          `../../src/modules/receipts/templates/html/${templateName}-receipt.html`,
        ),
        // Alternative production path
        path.join(
          process.cwd(),
          `dist/modules/receipts/templates/html/${templateName}-receipt.html`,
        ),
        // Alternative development path
        path.join(
          process.cwd(),
          `src/modules/receipts/templates/html/${templateName}-receipt.html`,
        ),
      ];

      let templatePath: string | null = null;

      // Try each path until we find the template
      for (const testPath of possiblePaths) {
        try {
          await fs.access(testPath);
          templatePath = testPath;
          break;
        } catch {
          // Continue to next path
        }
      }

      if (!templatePath) {
        throw new Error(
          `Template file not found in any of the expected locations`,
        );
      }

      this.logger.log(`Loading template from: ${templatePath}`);
      const templateContent = await fs.readFile(templatePath, "utf-8");
      const compiledTemplate = this.handlebars.compile(templateContent);

      if (!isDevelopment) {
        this.templates.set(templateName, compiledTemplate);
        this.logger.log(`Template ${templateName} loaded and cached`);
      } else {
        this.logger.log(`Template ${templateName} loaded (dev mode, no cache)`);
      }

      return compiledTemplate;
    } catch (error) {
      this.logger.error(`Failed to load template ${templateName}:`, error);
      throw new Error(`Template ${templateName} not found`);
    }
  }

  async renderTemplate(
    templateName: ReceiptTemplate,
    data: TemplateData,
  ): Promise<string> {
    await this.ready;
    const template = await this.loadTemplate(templateName);
    const language = this.translations.has(data.language)
      ? data.language
      : "en";
    const translations = {
      ...this.translations.get(language),
      ...data.translations,
    };
    const defaultTitle = DEFAULT_RECEIPT_TITLE[language];
    // Existing settings resolve an unset title to the language's default. Carry
    // that provenance explicitly so specialised styles can retain their names.
    const hasCustomReceiptTitle =
      data.hasCustomReceiptTitle ??
      Boolean(
        data.receiptTitle?.trim() && data.receiptTitle.trim() !== defaultTitle,
      );
    const specialisedTitle =
      templateName === ReceiptTemplate.DELIVERY
        ? translations.deliveryNote
        : templateName === ReceiptTemplate.PROFORMA
          ? translations.proformaInvoice
          : defaultTitle;
    return template({
      ...data,
      language,
      translations,
      fontRegular: base64Font(
        data.fontRegular || this.fonts.get("regular") || "",
      ),
      fontBold: base64Font(data.fontBold || this.fonts.get("bold") || ""),
      receiptTitle:
        data.documentTitle ??
        (hasCustomReceiptTitle ? data.receiptTitle : specialisedTitle),
    });
  }

  prepareTemplateData(
    order: Order,
    receiptNumber: string,
    companyInfo: {
      companyName: string;
      companyAddress?: string;
      companyEmail?: string;
      companyPhone?: string;
      companyTaxId?: string;
      companyIban?: string;
      companySwift?: string;
      companyWebsite?: string;
      companyTagline?: string;
    },
    hasCustomLogo: boolean = false,
    logoPath?: string,
    receiptTitle?: string,
    language: string = "en",
    footerTitle?: string,
    footerSubtitle?: string,
    primaryColor?: string,
    paymentTerms?: string,
    deliveryTerms?: string,
    hasCustomReceiptTitle?: boolean,
    formatting: Formatting = DEFAULT_DOCUMENT_FORMATTING,
  ): TemplateData {
    const formatCurrency = (cents: number) =>
      MoneyUtil.formatCentsToCurrency(cents, order.currency);

    // Get translations for the specified language, fallback to English
    const translations =
      this.translations.get(language) || this.translations.get("en") || {};

    return {
      companyName: companyInfo.companyName || "",
      companyAddress: companyInfo.companyAddress,
      companyEmail: companyInfo.companyEmail,
      companyPhone: companyInfo.companyPhone,
      companyTaxId: companyInfo.companyTaxId,
      companyIban: companyInfo.companyIban,
      companySwift: companyInfo.companySwift,
      companyWebsite: companyInfo.companyWebsite,
      companyTagline: companyInfo.companyTagline,
      hasCustomLogo,
      logoPath,
      receiptTitle:
        receiptTitle ||
        DEFAULT_RECEIPT_TITLE[language] ||
        DEFAULT_RECEIPT_TITLE.en,
      language: DEFAULT_RECEIPT_TITLE[language] ? language : "en",
      hasCustomReceiptTitle:
        hasCustomReceiptTitle ??
        Boolean(
          receiptTitle?.trim() &&
            receiptTitle.trim() !==
              (DEFAULT_RECEIPT_TITLE[language] || DEFAULT_RECEIPT_TITLE.en),
        ),
      receiptNumber,
      orderDate: formatDocumentDate(order.created_at, language, formatting),
      generatedAt: formatDocumentDate(new Date(), language, formatting),
      recipientName: order.recipient.name,
      recipientEmail: order.recipient.email || undefined,
      recipientPhone: order.recipient.phone || undefined,
      recipientAddress: order.recipient.address || undefined,
      items: order.items.map((item) => ({
        productName: item.product_name,
        qty: item.qty,
        unitPrice: formatCurrency(item.unit_price_cents),
        lineTotal: formatCurrency(item.line_total_cents),
      })),
      subtotal: formatCurrency(order.subtotal_cents),
      total: formatCurrency(order.total_cents),
      fontRegular: this.fonts.get("regular") || "",
      fontBold: this.fonts.get("bold") || "",
      translations,
      footerTitle,
      footerSubtitle,
      primaryColor,
      paymentTerms,
      deliveryTerms,
    };
  }

  static getLocaleForLanguage(language: string): string {
    const localeMap: Record<string, string> = {
      en: "en-US",
      ru: "ru-RU",
      uk: "uk-UA",
    };
    return localeMap[language] || "en-US";
  }
}
