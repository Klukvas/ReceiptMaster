import { Test, TestingModule } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import { SettingsService } from "./settings.service";
import { UserSettings } from "../entities/user-settings.entity";
import { CacheService } from "../../../common/services/cache.service";

describe("SettingsService", () => {
  let service: SettingsService;
  let settingsRepo: any;
  let settingsTx: { query: jest.Mock; upsert: jest.Mock };
  // The subscription row the plan check reads; null is an account without one (free).
  let subscription: { plan: string } | null;

  const mockSettings: Partial<UserSettings> = {
    id: "settings-1",
    userId: "user-1",
    templateId: "modern",
    receiptTitle: null,
    templateLanguage: "en",
    footerText: "Thank you",
    subFooterText: "Visit again",
    companyName: "ACME Corp",
    companyAddress: "123 Main St",
    companyEmail: "info@acme.com",
    companyPhone: "+1234567890",
    companyTaxId: "TAX123",
    companyIban: "UA12345678",
    companySwift: "SWIFT123",
    companyWebsite: "https://acme.com",
    companyTagline: "Quality products",
  };

  beforeEach(async () => {
    subscription = { plan: "business" };
    settingsTx = { query: jest.fn(), upsert: jest.fn() };
    settingsRepo = {
      manager: {
        findOne: jest.fn(() => Promise.resolve(subscription)),
        transaction: jest.fn((work) =>
          work({
            query: settingsTx.query,
            getRepository: (entity) => {
              expect(entity).toBe(UserSettings);
              return settingsTx;
            },
          }),
        ),
      },
      findOne: jest.fn(),
      findOneOrFail: jest.fn().mockResolvedValue(mockSettings),
      upsert: jest.fn().mockResolvedValue({}),
      create: jest.fn((data) => ({ ...data })),
      save: jest.fn((data) => Promise.resolve({ id: "settings-1", ...data })),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SettingsService,
        { provide: getRepositoryToken(UserSettings), useValue: settingsRepo },
        {
          provide: CacheService,
          useValue: {
            get: jest.fn().mockResolvedValue(null),
            set: jest.fn(),
            del: jest.fn(),
          },
        },
      ],
    }).compile();

    service = module.get<SettingsService>(SettingsService);
  });

  describe("getUserTemplate", () => {
    it("should return template when settings exist", async () => {
      settingsRepo.findOne.mockResolvedValue(mockSettings);

      const result = await service.getUserTemplate("user-1");

      expect(result).toBe("modern");
    });

    it('should return "standard" when no settings', async () => {
      settingsRepo.findOne.mockResolvedValue(null);

      const result = await service.getUserTemplate("user-1");

      expect(result).toBe("standard");
    });
  });

  describe("setUserTemplate", () => {
    it("should update existing settings", async () => {
      settingsRepo.findOne.mockResolvedValue({ ...mockSettings });

      await service.setUserTemplate("user-1", "elegant");

      expect(settingsRepo.upsert).toHaveBeenCalledWith(
        expect.objectContaining({ templateId: "elegant" }),
        ["userId"],
      );
    });

    it("should create new settings if none exist", async () => {
      settingsRepo.findOne.mockResolvedValue(null);

      await service.setUserTemplate("user-1", "compact");

      expect(settingsRepo.upsert).toHaveBeenCalledWith(
        { userId: "user-1", templateId: "compact" },
        ["userId"],
      );
    });
  });

  describe("getUserSettings", () => {
    it("should return settings or null", async () => {
      settingsRepo.findOne.mockResolvedValue(mockSettings);

      const result = await service.getUserSettings("user-1");

      expect(result).toEqual(mockSettings);
    });

    it("should return null when no settings", async () => {
      settingsRepo.findOne.mockResolvedValue(null);

      const result = await service.getUserSettings("user-1");

      expect(result).toBeNull();
    });
  });

  describe("updateUserSettings", () => {
    it("should merge updates into existing settings", async () => {
      settingsRepo.findOne.mockResolvedValue({ ...mockSettings });

      await service.updateUserSettings("user-1", {
        receiptTitle: "Receipt",
      });

      expect(settingsRepo.upsert).toHaveBeenCalledWith(
        expect.objectContaining({ receiptTitle: "Receipt" }),
        ["userId"],
      );
    });
  });

  describe("getReceiptTitle / setReceiptTitle", () => {
    it("should return custom receipt title when set", async () => {
      settingsRepo.findOne.mockResolvedValue({
        ...mockSettings,
        receiptTitle: "Custom Title",
      });

      expect(await service.getReceiptTitle("user-1")).toBe("Custom Title");
    });

    it('should default to "Delivery note" when no settings exist', async () => {
      settingsRepo.findOne.mockResolvedValue(null);

      expect(await service.getReceiptTitle("user-1")).toBe("Delivery note");
    });

    it('should default to "Delivery note" when receiptTitle is null and language is en', async () => {
      settingsRepo.findOne.mockResolvedValue({
        ...mockSettings,
        receiptTitle: null,
        templateLanguage: "en",
      });

      expect(await service.getReceiptTitle("user-1")).toBe("Delivery note");
    });

    it('should default to "Видаткова накладна" when receiptTitle is null and language is uk', async () => {
      settingsRepo.findOne.mockResolvedValue({
        ...mockSettings,
        receiptTitle: null,
        templateLanguage: "uk",
      });

      expect(await service.getReceiptTitle("user-1")).toBe(
        "Видаткова накладна",
      );
    });

    it('should default to "Расходная накладная" when receiptTitle is null and language is ru', async () => {
      settingsRepo.findOne.mockResolvedValue({
        ...mockSettings,
        receiptTitle: null,
        templateLanguage: "ru",
      });

      expect(await service.getReceiptTitle("user-1")).toBe(
        "Расходная накладная",
      );
    });

    it("should fallback to English default for unknown language", async () => {
      settingsRepo.findOne.mockResolvedValue({
        ...mockSettings,
        receiptTitle: null,
        templateLanguage: "fr",
      });

      expect(await service.getReceiptTitle("user-1")).toBe("Delivery note");
    });

    it("should set receipt title", async () => {
      settingsRepo.findOne.mockResolvedValue({ ...mockSettings });

      await service.setReceiptTitle("user-1", "Накладна");

      expect(settingsRepo.upsert).toHaveBeenCalledWith(
        expect.objectContaining({ receiptTitle: "Накладна" }),
        ["userId"],
      );
    });
  });

  describe("getTemplateLanguage / setTemplateLanguage", () => {
    it("should return template language", async () => {
      settingsRepo.findOne.mockResolvedValue(mockSettings);

      expect(await service.getTemplateLanguage("user-1")).toBe("en");
    });

    it('should default to "en"', async () => {
      settingsRepo.findOne.mockResolvedValue(null);

      expect(await service.getTemplateLanguage("user-1")).toBe("en");
    });

    it("should set template language", async () => {
      settingsRepo.findOne.mockResolvedValue({ ...mockSettings });

      await service.setTemplateLanguage("user-1", "uk");

      expect(settingsRepo.upsert).toHaveBeenCalledWith(
        expect.objectContaining({ templateLanguage: "uk" }),
        ["userId"],
      );
    });
  });

  describe("getFooterTitle / setFooterTitle", () => {
    it("should return footer title", async () => {
      settingsRepo.findOne.mockResolvedValue(mockSettings);

      expect(await service.getFooterTitle("user-1")).toBe("Thank you");
    });

    it("should return undefined when no settings", async () => {
      settingsRepo.findOne.mockResolvedValue(null);

      expect(await service.getFooterTitle("user-1")).toBeUndefined();
    });
  });

  describe("getFooterSubtitle / setFooterSubtitle", () => {
    it("should return footer subtitle", async () => {
      settingsRepo.findOne.mockResolvedValue(mockSettings);

      expect(await service.getFooterSubtitle("user-1")).toBe("Visit again");
    });

    it("should return undefined when no settings", async () => {
      settingsRepo.findOne.mockResolvedValue(null);

      expect(await service.getFooterSubtitle("user-1")).toBeUndefined();
    });
  });

  describe("getCompanyInfo", () => {
    it("should return company info from settings", async () => {
      settingsRepo.findOne.mockResolvedValue(mockSettings);

      const result = await service.getCompanyInfo("user-1");

      expect(result.companyName).toBe("ACME Corp");
      expect(result.companyAddress).toBe("123 Main St");
      expect(result.companyEmail).toBe("info@acme.com");
    });

    it("should return empty strings when no settings", async () => {
      settingsRepo.findOne.mockResolvedValue(null);

      const result = await service.getCompanyInfo("user-1");

      expect(result.companyName).toBe("");
      expect(result.companyAddress).toBe("");
    });
  });

  describe("updateCompanyInfo", () => {
    it("should update company info fields", async () => {
      settingsRepo.findOne.mockResolvedValue({ ...mockSettings });

      await service.updateCompanyInfo("user-1", {
        companyName: "New Corp",
        companyPhone: "+9999",
      });

      expect(settingsRepo.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          companyName: "New Corp",
          companyPhone: "+9999",
        }),
        ["userId"],
      );
    });

    it("should only update provided fields", async () => {
      const settings = { ...mockSettings };
      settingsRepo.findOne.mockResolvedValue(settings);

      await service.updateCompanyInfo("user-1", {
        companyName: "Updated",
      });

      expect(settingsRepo.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          companyName: "Updated",
          // Only provided fields are written; untouched columns stay in the database.
        }),
        ["userId"],
      );
    });
  });

  describe("setFooterTitle", () => {
    it("should save footerText and invalidate cache", async () => {
      settingsRepo.findOne.mockResolvedValue({ ...mockSettings });

      await service.setFooterTitle("user-1", "Thanks for shopping");

      expect(settingsRepo.upsert).toHaveBeenCalledWith(
        expect.objectContaining({ footerText: "Thanks for shopping" }),
        ["userId"],
      );
    });

    it("should invalidate cache after saving", async () => {
      const cacheService = (service as any).cacheService;
      settingsRepo.findOne.mockResolvedValue({ ...mockSettings });

      await service.setFooterTitle("user-1", "Footer text");

      expect(cacheService.del).toHaveBeenCalledWith("settings:user-1");
    });
  });

  describe("setFooterSubtitle", () => {
    it("should save subFooterText and invalidate cache", async () => {
      settingsRepo.findOne.mockResolvedValue({ ...mockSettings });

      await service.setFooterSubtitle("user-1", "Come back soon");

      expect(settingsRepo.upsert).toHaveBeenCalledWith(
        expect.objectContaining({ subFooterText: "Come back soon" }),
        ["userId"],
      );
    });

    it("should invalidate cache after saving", async () => {
      const cacheService = (service as any).cacheService;
      settingsRepo.findOne.mockResolvedValue({ ...mockSettings });

      await service.setFooterSubtitle("user-1", "Subtitle text");

      expect(cacheService.del).toHaveBeenCalledWith("settings:user-1");
    });
  });

  describe("updateCompanyInfo — all fields", () => {
    it("should update all company fields when all are provided", async () => {
      settingsRepo.findOne.mockResolvedValue({ ...mockSettings });

      await service.updateCompanyInfo("user-1", {
        companyAddress: "456 Oak Ave",
        companyEmail: "new@corp.com",
        companyPhone: "+0987654321",
        companyTaxId: "TAX999",
        companyIban: "UA99887766",
        companySwift: "NEWSWIFT",
        companyWebsite: "https://newcorp.com",
        companyTagline: "Better every day",
      });

      expect(settingsRepo.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          companyAddress: "456 Oak Ave",
          companyEmail: "new@corp.com",
          companyPhone: "+0987654321",
          companyTaxId: "TAX999",
          companyIban: "UA99887766",
          companySwift: "NEWSWIFT",
          companyWebsite: "https://newcorp.com",
          companyTagline: "Better every day",
        }),
        ["userId"],
      );
    });

    it("should invalidate cache after updating company info", async () => {
      const cacheService = (service as any).cacheService;
      settingsRepo.findOne.mockResolvedValue({ ...mockSettings });

      await service.updateCompanyInfo("user-1", {
        companyAddress: "789 Elm St",
      });

      expect(cacheService.del).toHaveBeenCalledWith("settings:user-1");
    });
  });

  describe("getOnboardingStatus", () => {
    it("should return completed: true when onboarding is done", async () => {
      settingsRepo.findOne.mockResolvedValue({
        ...mockSettings,
        onboardingCompleted: true,
        businessMode: "service",
      });

      const result = await service.getOnboardingStatus("user-1");

      expect(result).toEqual({ completed: true, businessMode: "service" });
    });

    it("should return completed: false when onboarding is not done", async () => {
      settingsRepo.findOne.mockResolvedValue({
        ...mockSettings,
        onboardingCompleted: false,
      });

      const result = await service.getOnboardingStatus("user-1");

      expect(result).toEqual({ completed: false, businessMode: "goods" });
    });
  });

  it("switches mode without touching onboarding or document settings", async () => {
    const documents = { patchLegacy: jest.fn() };
    const cache = { del: jest.fn() };
    const account = new SettingsService(
      settingsRepo,
      cache as any,
      documents as any,
    );
    await account.setBusinessMode("user-1", "service");
    expect(settingsTx.upsert).toHaveBeenCalledWith(
      { userId: "user-1", businessMode: "service" },
      ["userId"],
    );
    expect(documents.patchLegacy).not.toHaveBeenCalled();
    expect(cache.del).toHaveBeenCalledWith("settings:user-1");
  });

  it("locks the tenant before every mode upsert on the transaction connection", async () => {
    await service.setBusinessMode("user-1", "service");
    await service.completeOnboarding("user-2", "goods");
    await service.updateUserSettings("user-3", { businessMode: "service" });

    expect(settingsRepo.upsert).not.toHaveBeenCalled();
    expect(settingsRepo.manager.transaction).toHaveBeenCalledTimes(3);
    expect(settingsTx.upsert).toHaveBeenCalledTimes(3);
    for (const [index, userId] of ["user-1", "user-2", "user-3"].entries()) {
      expect(settingsTx.query).toHaveBeenNthCalledWith(
        index + 1,
        "SELECT pg_advisory_xact_lock(hashtextextended($1, 1))",
        [userId],
      );
      expect(settingsTx.query.mock.invocationCallOrder[index]).toBeLessThan(
        settingsTx.upsert.mock.invocationCallOrder[index],
      );
    }
  });

  describe("completeOnboarding", () => {
    it("writes the preference with completion and omits it on legacy retries", async () => {
      await service.completeOnboarding("user-1", "service");
      await service.completeOnboarding("user-1");
      expect(settingsTx.upsert.mock.calls).toEqual([
        [
          {
            userId: "user-1",
            onboardingCompleted: true,
            businessMode: "service",
          },
          ["userId"],
        ],
        [{ userId: "user-1", onboardingCompleted: true }, ["userId"]],
      ]);
    });

    it("should save onboardingCompleted as true", async () => {
      settingsRepo.findOne.mockResolvedValue({ ...mockSettings });

      await service.completeOnboarding("user-1");

      expect(settingsTx.upsert).toHaveBeenCalledWith(
        expect.objectContaining({ onboardingCompleted: true }),
        ["userId"],
      );
    });

    it("should invalidate cache after completing onboarding", async () => {
      const cacheService = (service as any).cacheService;
      settingsRepo.findOne.mockResolvedValue({ ...mockSettings });

      await service.completeOnboarding("user-1");

      expect(cacheService.del).toHaveBeenCalledWith("settings:user-1");
    });
  });

  describe("company requisites", () => {
    const makeWithDocuments = () => {
      const documents = { patchLegacy: jest.fn() };
      const cache = { del: jest.fn() };
      return {
        documents,
        service: new SettingsService(
          settingsRepo,
          cache as any,
          documents as any,
        ),
      };
    };

    it("hands requisites to patchLegacy as passthrough next to document fields", async () => {
      const { documents, service: withDocuments } = makeWithDocuments();

      await withDocuments.updateCompanyInfo("user-1", {
        companyName: "New",
        companyVatId: "1234567890",
        defaultPaymentTermDays: 10,
      });

      expect(documents.patchLegacy).toHaveBeenCalledWith(
        "user-1",
        { companyName: "New" },
        { companyVatId: "1234567890", defaultPaymentTermDays: 10 },
      );
    });

    it("upserts requisite-only saves without touching the document config", async () => {
      const { documents, service: withDocuments } = makeWithDocuments();

      await withDocuments.updateCompanyInfo("user-1", {
        companyTaxIdKind: "edrpou",
        companyVatPayer: null,
      });

      expect(documents.patchLegacy).not.toHaveBeenCalled();
      expect(settingsRepo.upsert).toHaveBeenCalledWith(
        { companyTaxIdKind: "edrpou", companyVatPayer: null, userId: "user-1" },
        ["userId"],
      );
    });

    it("returns null for requisites that were never filled", async () => {
      settingsRepo.findOne.mockResolvedValue({ ...mockSettings });

      await expect(service.getCompanyInfo("user-1")).resolves.toMatchObject({
        companyTaxIdKind: null,
        companyLegalForm: null,
        companyBankName: null,
        companyVatPayer: null,
        companyVatId: null,
        companySignatoryName: null,
        companySignatoryPosition: null,
        defaultPaymentTermDays: null,
      });
    });
  });

  describe("autoGenerateReceipt", () => {
    it("defaults to false when the user has no settings row", async () => {
      settingsRepo.findOne.mockResolvedValue(null);

      await expect(service.getAutoGenerateReceipt("user-1")).resolves.toBe(
        false,
      );
    });

    it("saves the flag directly, bypassing the document-config path", async () => {
      const documents = { patchLegacy: jest.fn() };
      const cache = { del: jest.fn() };
      const withDocuments = new SettingsService(
        settingsRepo,
        cache as any,
        documents as any,
      );

      await withDocuments.setAutoGenerateReceipt("user-1", true);

      expect(documents.patchLegacy).not.toHaveBeenCalled();
      expect(settingsRepo.upsert).toHaveBeenCalledWith(
        { autoGenerateReceipt: true, userId: "user-1" },
        ["userId"],
      );
      expect(cache.del).toHaveBeenCalledWith("settings:user-1");
    });

    it.each([
      ["the free plan", { plan: "free" }],
      ["an account without a subscription row", null],
    ])("refuses enabling on %s", async (_name, row) => {
      subscription = row;

      await expect(
        service.setAutoGenerateReceipt("user-1", true),
      ).rejects.toMatchObject({
        statusCode: 402,
        errorCode: "PLAN_FEATURE_RESTRICTED",
        details: { feature: "autoReceipt" },
      });
      expect(settingsRepo.upsert).not.toHaveBeenCalled();
    });

    it("lets an account without the feature switch it off", async () => {
      subscription = { plan: "free" };

      await service.setAutoGenerateReceipt("user-1", false);

      expect(settingsRepo.upsert).toHaveBeenCalledWith(
        { autoGenerateReceipt: false, userId: "user-1" },
        ["userId"],
      );
    });
  });

  describe("getAllPdfSettings", () => {
    it.each([
      ["en", "Delivery note"],
      ["ru", "Расходная накладная"],
      ["uk", "Видаткова накладна"],
    ])(
      "preserves stored title provenance for %s even when it equals the default",
      async (language, title) => {
        settingsRepo.findOne.mockResolvedValue({
          ...mockSettings,
          receiptTitle: title,
          templateLanguage: language,
        });
        const settings = await service.getAllPdfSettings("user-1");
        expect(settings).toMatchObject({
          receiptTitle: title,
          hasCustomReceiptTitle: true,
        });
      },
    );

    it("should return all PDF-related settings with custom title", async () => {
      settingsRepo.findOne.mockResolvedValue({
        ...mockSettings,
        receiptTitle: "My Invoice",
      });

      const result = await service.getAllPdfSettings("user-1");

      expect(result.templateId).toBe("modern");
      expect(result.receiptTitle).toBe("My Invoice");
      expect(result.templateLanguage).toBe("en");
      expect(result.footerTitle).toBe("Thank you");
      expect(result.companyInfo.companyName).toBe("ACME Corp");
    });

    it("should return defaults when no settings", async () => {
      settingsRepo.findOne.mockResolvedValue(null);

      const result = await service.getAllPdfSettings("user-1");

      expect(result.templateId).toBe("standard");
      expect(result.receiptTitle).toBe("Delivery note");
      expect(result.templateLanguage).toBe("en");
      expect(result.companyInfo.companyName).toBe("");
    });

    it("should return Ukrainian default title when language is uk and no custom title", async () => {
      settingsRepo.findOne.mockResolvedValue({
        ...mockSettings,
        receiptTitle: null,
        templateLanguage: "uk",
      });

      const result = await service.getAllPdfSettings("user-1");

      expect(result.receiptTitle).toBe("Видаткова накладна");
      expect(result.templateLanguage).toBe("uk");
    });

    it("should return Russian default title when language is ru and no custom title", async () => {
      settingsRepo.findOne.mockResolvedValue({
        ...mockSettings,
        receiptTitle: null,
        templateLanguage: "ru",
      });

      const result = await service.getAllPdfSettings("user-1");

      expect(result.receiptTitle).toBe("Расходная накладная");
      expect(result.templateLanguage).toBe("ru");
    });
  });
});
