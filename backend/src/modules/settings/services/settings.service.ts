import { Optional } from "@nestjs/common";
import { DocumentConfigService } from "./document-config.service";
import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import { BusinessMode, UserSettings } from "../entities/user-settings.entity";
import { CacheService } from "../../../common/services/cache.service";
import { assertPlanFeature } from "../../subscription/plan-access";
import {
  DEFAULT_PRIMARY_COLOR,
  resolveReceiptTitle,
} from "../../receipts/templates/translations/defaults";

const SETTINGS_CACHE_TTL = 3600; // 1 hour

// Account flags that are not part of the versioned document configuration,
// so they bypass the legacy document-config patch path.
const NON_DOCUMENT_KEYS: ReadonlySet<string> = new Set([
  "onboardingCompleted",
  "businessMode",
  "autoGenerateReceipt",
]);

// Counterparty requisites are plain columns outside the versioned document configuration:
// snapshots and their hashes must not depend on them, and document_config is parsed strictly.
export const REQUISITE_KEYS = [
  "companyTaxIdKind",
  "companyLegalForm",
  "companyBankName",
  "companyVatPayer",
  "companyVatId",
  "companySignatoryName",
  "companySignatoryPosition",
  "defaultPaymentTermDays",
] as const satisfies readonly (keyof UserSettings)[];

@Injectable()
export class SettingsService {
  constructor(
    @InjectRepository(UserSettings)
    private userSettingsRepository: Repository<UserSettings>,
    private cacheService: CacheService,
    @Optional() private readonly documents?: DocumentConfigService,
  ) {}

  private settingsCacheKey(userId: string): string {
    return `settings:${userId}`;
  }

  private async invalidateCache(userId: string): Promise<void> {
    await this.cacheService.del(this.settingsCacheKey(userId));
  }

  private async getCachedSettings(
    userId: string,
  ): Promise<UserSettings | null> {
    const cached = await this.cacheService.get<UserSettings>(
      this.settingsCacheKey(userId),
    );
    if (cached) return cached;

    const settings = await this.userSettingsRepository.findOne({
      where: { userId },
    });
    if (settings) {
      await this.cacheService.set(
        this.settingsCacheKey(userId),
        settings,
        SETTINGS_CACHE_TTL,
      );
    }
    return settings;
  }

  // PostgreSQL ON CONFLICT updates only the supplied columns. Independent settings
  // saves cannot write an older SELECT snapshot over another setting.
  // `requisites` ride along with a document patch inside its transaction and lock, but
  // never enter the document configuration.
  private async patchSettings(
    userId: string,
    updates: Partial<UserSettings>,
    requisites: Partial<UserSettings> = {},
  ): Promise<void> {
    if (
      this.documents &&
      !Object.keys(updates).every((key) => NON_DOCUMENT_KEYS.has(key))
    ) {
      await this.documents.patchLegacy(userId, updates, requisites);
    } else if (
      updates.businessMode !== undefined ||
      updates.onboardingCompleted !== undefined
    ) {
      // Share DocumentConfigService.lock's transaction lock so a first mode
      // save cannot insert between its settings lookup and company save.
      await this.userSettingsRepository.manager.transaction(async (manager) => {
        await manager.query(
          "SELECT pg_advisory_xact_lock(hashtextextended($1, 1))",
          [userId],
        );
        await manager.getRepository(UserSettings).upsert(
          { ...updates, ...requisites, userId },
          ["userId"],
        );
      });
    } else {
      await this.userSettingsRepository.upsert(
        { ...updates, ...requisites, userId },
        ["userId"],
      );
    }
    await this.invalidateCache(userId);
  }

  async setFooter(
    userId: string,
    footerTitle: string,
    footerSubtitle: string,
  ): Promise<void> {
    await this.patchSettings(userId, {
      footerText: footerTitle,
      subFooterText: footerSubtitle,
    });
  }

  async getUserTemplate(userId: string): Promise<string> {
    const settings = await this.getCachedSettings(userId);
    return settings?.templateId || "standard";
  }

  async setUserTemplate(userId: string, templateId: string): Promise<void> {
    await this.patchSettings(userId, { templateId });
  }

  async getUserSettings(userId: string): Promise<UserSettings | null> {
    return this.getCachedSettings(userId);
  }

  async updateUserSettings(
    userId: string,
    updates: Partial<UserSettings>,
  ): Promise<UserSettings> {
    await this.patchSettings(userId, updates);
    return this.userSettingsRepository.findOneOrFail({ where: { userId } });
  }

  async getReceiptTitle(userId: string): Promise<string> {
    const settings = await this.getCachedSettings(userId);
    const lang = settings?.templateLanguage || "en";
    return resolveReceiptTitle(
      settings?.receiptTitle,
      settings?.templateId,
      lang,
    );
  }

  async setReceiptTitle(userId: string, title: string): Promise<void> {
    await this.patchSettings(userId, {
      receiptTitle: title,
    });
  }

  async getTemplateLanguage(userId: string): Promise<string> {
    const settings = await this.getCachedSettings(userId);
    return settings?.templateLanguage || "en";
  }

  async setTemplateLanguage(userId: string, language: string): Promise<void> {
    await this.patchSettings(userId, {
      templateLanguage: language,
    });
  }

  async getFooterTitle(userId: string): Promise<string | undefined> {
    const settings = await this.getCachedSettings(userId);
    return settings?.footerText || undefined;
  }

  async setFooterTitle(userId: string, footerTitle: string): Promise<void> {
    await this.patchSettings(userId, {
      footerText: footerTitle,
    });
  }

  async getFooterSubtitle(userId: string): Promise<string | undefined> {
    const settings = await this.getCachedSettings(userId);
    return settings?.subFooterText || undefined;
  }

  async setFooterSubtitle(
    userId: string,
    footerSubtitle: string,
  ): Promise<void> {
    await this.patchSettings(userId, {
      subFooterText: footerSubtitle,
    });
  }

  async getCompanyInfo(userId: string): Promise<Partial<UserSettings>> {
    const settings = await this.getCachedSettings(userId);

    return {
      companyName: settings?.companyName || "",
      companyAddress: settings?.companyAddress || "",
      companyEmail: settings?.companyEmail || "",
      companyPhone: settings?.companyPhone || "",
      companyTaxId: settings?.companyTaxId || "",
      companyIban: settings?.companyIban || "",
      companySwift: settings?.companySwift || "",
      companyWebsite: settings?.companyWebsite || "",
      companyTagline: settings?.companyTagline || "",
      companyTaxIdKind: settings?.companyTaxIdKind ?? null,
      companyLegalForm: settings?.companyLegalForm ?? null,
      companyBankName: settings?.companyBankName ?? null,
      companyVatPayer: settings?.companyVatPayer ?? null,
      companyVatId: settings?.companyVatId ?? null,
      companySignatoryName: settings?.companySignatoryName ?? null,
      companySignatoryPosition: settings?.companySignatoryPosition ?? null,
      defaultPaymentTermDays: settings?.defaultPaymentTermDays ?? null,
    };
  }

  async updateCompanyInfo(
    userId: string,
    companyInfo: Partial<UserSettings>,
  ): Promise<void> {
    const companyFields: Record<string, unknown> = {};
    if (companyInfo.companyName !== undefined)
      companyFields.companyName = companyInfo.companyName;
    if (companyInfo.companyAddress !== undefined)
      companyFields.companyAddress = companyInfo.companyAddress;
    if (companyInfo.companyEmail !== undefined)
      companyFields.companyEmail = companyInfo.companyEmail;
    if (companyInfo.companyPhone !== undefined)
      companyFields.companyPhone = companyInfo.companyPhone;
    if (companyInfo.companyTaxId !== undefined)
      companyFields.companyTaxId = companyInfo.companyTaxId;
    if (companyInfo.companyIban !== undefined)
      companyFields.companyIban = companyInfo.companyIban;
    if (companyInfo.companySwift !== undefined)
      companyFields.companySwift = companyInfo.companySwift;
    if (companyInfo.companyWebsite !== undefined)
      companyFields.companyWebsite = companyInfo.companyWebsite;
    if (companyInfo.companyTagline !== undefined)
      companyFields.companyTagline = companyInfo.companyTagline;

    const requisites = Object.fromEntries(
      REQUISITE_KEYS.filter((key) => companyInfo[key] !== undefined).map(
        (key) => [key, companyInfo[key]],
      ),
    );

    await this.patchSettings(userId, companyFields, requisites);
  }

  async getOnboardingStatus(
    userId: string,
  ): Promise<{ completed: boolean; businessMode: BusinessMode }> {
    const settings = await this.userSettingsRepository.findOne({
      where: { userId },
      select: { onboardingCompleted: true, businessMode: true },
    });
    return {
      completed: settings?.onboardingCompleted ?? false,
      businessMode: settings?.businessMode ?? "goods",
    };
  }

  async completeOnboarding(
    userId: string,
    businessMode?: BusinessMode,
  ): Promise<void> {
    await this.patchSettings(userId, {
      onboardingCompleted: true,
      ...(businessMode !== undefined && { businessMode }),
    });
  }

  async setBusinessMode(
    userId: string,
    businessMode: BusinessMode,
  ): Promise<void> {
    await this.patchSettings(userId, { businessMode });
  }

  async getAutoGenerateReceipt(userId: string): Promise<boolean> {
    const settings = await this.getCachedSettings(userId);
    return settings?.autoGenerateReceipt ?? false;
  }

  async setAutoGenerateReceipt(
    userId: string,
    enabled: boolean,
  ): Promise<void> {
    // Only switching it on is gated: a downgraded account must be able to switch it off.
    if (enabled) {
      await assertPlanFeature(
        this.userSettingsRepository.manager,
        userId,
        "autoReceipt",
      );
    }
    await this.patchSettings(userId, { autoGenerateReceipt: enabled });
  }

  async getPrimaryColor(userId: string): Promise<string | undefined> {
    const settings = await this.getCachedSettings(userId);
    return settings?.primaryColor || DEFAULT_PRIMARY_COLOR;
  }

  async setPrimaryColor(userId: string, color: string): Promise<void> {
    if (color && !/^#[0-9A-Fa-f]{6}$/.test(color)) {
      throw new Error("Invalid hex color value. Must match #RRGGBB format.");
    }
    await this.patchSettings(userId, {
      primaryColor: color,
    });
  }

  async getPaymentTerms(userId: string): Promise<string | undefined> {
    const settings = await this.getCachedSettings(userId);
    return settings?.paymentTerms || undefined;
  }

  async setPaymentTerms(userId: string, terms: string): Promise<void> {
    await this.patchSettings(userId, {
      paymentTerms: terms,
    });
  }

  async getDeliveryTerms(userId: string): Promise<string | undefined> {
    const settings = await this.getCachedSettings(userId);
    return settings?.deliveryTerms || undefined;
  }

  async setDeliveryTerms(userId: string, terms: string): Promise<void> {
    await this.patchSettings(userId, {
      deliveryTerms: terms,
    });
  }

  async getReceiptDesignSettings(userId: string): Promise<{
    receiptTitle: string;
    hasCustomReceiptTitle: boolean;
    templateId: string;
    templateLanguage: string;
    footerTitle: string;
    footerSubtitle: string;
    primaryColor: string;
    paymentTerms: string;
    deliveryTerms: string;
  }> {
    const settings = await this.getCachedSettings(userId);
    const lang = settings?.templateLanguage || "en";
    return {
      receiptTitle: resolveReceiptTitle(
        settings?.receiptTitle,
        settings?.templateId,
        lang,
      ),
      hasCustomReceiptTitle: Boolean(settings?.receiptTitle?.trim()),
      templateId: settings?.templateId || "standard",
      templateLanguage: lang,
      footerTitle: settings?.footerText || "",
      footerSubtitle: settings?.subFooterText || "",
      primaryColor: settings?.primaryColor || DEFAULT_PRIMARY_COLOR,
      paymentTerms: settings?.paymentTerms || "",
      deliveryTerms: settings?.deliveryTerms || "",
    };
  }

  /**
   * Get all PDF-related settings in a single call (cached).
   * This optimizes the N+1 query problem when generating receipts.
   */
  async getAllPdfSettings(userId: string): Promise<{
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
    };
    templateId: string;
    receiptTitle: string;
    hasCustomReceiptTitle: boolean;
    templateLanguage: string;
    footerTitle?: string;
    footerSubtitle?: string;
    primaryColor?: string;
    paymentTerms?: string;
    deliveryTerms?: string;
  }> {
    const settings = await this.getCachedSettings(userId);
    const lang = settings?.templateLanguage || "en";

    return {
      companyInfo: {
        companyName: settings?.companyName || "",
        companyAddress: settings?.companyAddress || undefined,
        companyEmail: settings?.companyEmail || undefined,
        companyPhone: settings?.companyPhone || undefined,
        companyTaxId: settings?.companyTaxId || undefined,
        companyIban: settings?.companyIban || undefined,
        companySwift: settings?.companySwift || undefined,
        companyWebsite: settings?.companyWebsite || undefined,
        companyTagline: settings?.companyTagline || undefined,
      },
      templateId: settings?.templateId || "standard",
      receiptTitle: resolveReceiptTitle(
        settings?.receiptTitle,
        settings?.templateId,
        lang,
      ),
      hasCustomReceiptTitle: Boolean(settings?.receiptTitle?.trim()),
      templateLanguage: lang,
      footerTitle: settings?.footerText || undefined,
      footerSubtitle: settings?.subFooterText || undefined,
      primaryColor: settings?.primaryColor || undefined,
      paymentTerms: settings?.paymentTerms || undefined,
      deliveryTerms: settings?.deliveryTerms || undefined,
    };
  }
}
