import { createItem } from "../products/create-item";
import { ServiceWizard } from "./ServiceWizard";
import { readSession, saveSession, completeSetup } from "./setup-session";
import { StaleCreateNotice } from "./StaleCreateNotice";
import { findDraftOrder } from "./find-draft-order";
import type { ItemKind } from "../products/item-kind";
import { useRef, useState } from "react";
import { Building2, Palette, Package, Users } from "lucide-react";
import toast from "react-hot-toast";
import { useAuth } from "../../hooks/useAuth";
import { Modal } from "../ui/Modal";
import { Button } from "../ui/Button";
import { useFocusFirstField } from "../../hooks/useFocusFirstField";
import { useTranslation } from "../../hooks/useTranslation";
import {
  settingsApi,
  productsApi,
  ordersApi,
  recipientsApi,
  type Product,
  type Recipient,
  type UpdateProductRequest,
} from "../../lib/api";
import { ErrorCode, parseApiError } from "../../lib/api-errors";
import { CompanyInfoStep, type CompanyData } from "./steps/CompanyInfoStep";
import { TemplateStep, type TemplateData } from "./steps/TemplateStep";
import { FirstProductStep, type ProductData } from "./steps/FirstProductStep";
import {
  FirstRecipientStep,
  type RecipientData,
} from "./steps/FirstRecipientStep";
import {
  EMPTY_STEP,
  hasChanges,
  companyStepUpdate,
  sentRequisitesFor,
  type SentRequisites,
  ensureDraftOrder,
  orderCreateBody,
  type DraftOrderAttempt,
  storeDraftOrderAttempt,
  isBlank,
  isUnconfirmedFailure,
  productCreateBody,
  productUpdate,
  recipientCreateBody,
  recipientUpdate,
  saveEntityStep,
  StaleCreate,
  type EntityStep,
  type ProductCreateBody,
  type RecipientCreateBody,
  type StaleTarget,
  type StepStore,
} from "./onboarding-entities";

const TOTAL_STEPS = 4;

const STEP_ICONS = [Building2, Palette, Package, Users];

const STEP_TITLE_KEYS = [
  "onboarding.step1",
  "onboarding.step2",
  "onboarding.step3",
  "onboarding.step4",
] as const;

type Entities = {
  readonly product: EntityStep<Product, ProductCreateBody>;
  readonly recipient: EntityStep<Recipient, RecipientCreateBody>;
};

type Completion = { draftOrderId?: string };

type Notice =
  | { readonly kind: "error"; readonly message: string }
  | { readonly kind: "unconfirmed" }
  | { readonly kind: "stale"; readonly target: StaleTarget }
  | { readonly kind: "finishFailed" };

/** Stock moved since the step saved the product; nothing in the PATCH applied. */
class StockConflict extends Error {
  readonly server: number;
  readonly mine: number;

  constructor(server: number, mine: number) {
    super("Product stock changed since it was saved");
    this.server = server;
    this.mine = mine;
  }
}

interface OnboardingModalProps {
  open: boolean;
  onComplete: (result: { draftOrderId?: string }) => void;
}

export const OnboardingModal = ({ open, onComplete }: OnboardingModalProps) => {
  const { t } = useTranslation();
  const { user } = useAuth();
  const orderSession = user?.id ? "rm.onboarding.order." + user.id : null;
  const serviceSession = user?.id ? "rm.onboarding.service." + user.id : null;
  const goodsSession = user?.id ? "rm.onboarding.goods." + user.id : null;
  const [resume] = useState(() =>
    readSession<{
      entities: Entities;
      productData: ProductData;
      recipientData: RecipientData;
      companyData: CompanyData;
      sentRequisites?: SentRequisites;
      templateData: TemplateData;
      currentStep: number;
      completion?: Completion;
    }>(goodsSession),
  );
  const [path, choosePath] = useState<ItemKind | null>(() =>
    readSession(serviceSession)
      ? "service"
      : resume || readSession(orderSession)
        ? "goods"
        : null,
  );
  const sentRequisites = useRef(
    resume?.sentRequisites ?? sentRequisitesFor(resume?.companyData),
  );
  const orderAttempt = useRef<DraftOrderAttempt | null>(null);
  const [currentStep, setCurrentStep] = useState(resume?.currentStep ?? 0);
  const [saving, setSaving] = useState(false);
  const completion = useRef(resume?.completion);
  const [notice, setNotice] = useState<Notice | null>(
    resume?.completion ? { kind: "finishFailed" } : null,
  );
  // Hidden for this visit without completing (failed skip, or X / Escape / backdrop / Back);
  // offered again on the next visit.
  const [isDismissed, setIsDismissed] = useState(false);
  // Single flight: every action that talks to the server, and closing, waits for it.
  const inFlight = useRef(false);
  // A ref, not state: a click right after a save must see the saved id.
  const entities = useRef<Entities>(
    resume?.entities ?? {
      product: EMPTY_STEP,
      recipient: EMPTY_STEP,
    },
  );

  const [companyData, setCompanyData] = useState<CompanyData>(
    resume?.companyData ?? {
      companyName: "",
      companyEmail: "",
      companyPhone: "",
      companyAddress: "",
      companyTaxId: "",
      companyIban: "",
    },
  );

  const [templateData, setTemplateData] = useState<TemplateData>(
    resume?.templateData ?? {
      templateId: "standard",
      templateLanguage: "en",
    },
  );

  const [productData, setProductData] = useState<ProductData>(
    resume?.productData ?? {
      name: "",
      purchase_price: "",
      sale_price: "",
      quantity: "",
    },
  );

  const [recipientData, setRecipientData] = useState<RecipientData>(
    resume?.recipientData ?? {
      name: "",
      email: "",
      phone: "",
    },
  );

  const remember = (step = currentStep) => {
    saveSession(goodsSession, {
      entities: entities.current,
      productData,
      recipientData,
      companyData,
      sentRequisites: sentRequisites.current,
      templateData,
      currentStep: step,
      completion: completion.current,
    });
  };

  const productStore: StepStore<Product, ProductCreateBody> = {
    get: () => entities.current.product,
    set: (product) => {
      entities.current = { ...entities.current, product };
      remember();
    },
  };

  const recipientStore: StepStore<Recipient, RecipientCreateBody> = {
    get: () => entities.current.recipient,
    set: (recipient) => {
      entities.current = { ...entities.current, recipient };
      remember();
    },
  };

  const runExclusive = async (work: () => Promise<void>) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setSaving(true);
    try {
      await work();
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  };

  const sendProductUpdate = async (
    id: string,
    update: UpdateProductRequest,
  ): Promise<Product> => {
    try {
      return (await productsApi.update(id, update)).data;
    } catch (error) {
      if (parseApiError(error).code !== ErrorCode.PRODUCT_QUANTITY_CONFLICT) {
        throw error;
      }
      // The server's stock becomes the baseline; saving again overwrites it knowingly.
      const { data: fresh } = await productsApi.getById(id);
      productStore.set({ id, saved: fresh, status: "saved" });
      if (!hasChanges(productUpdate(fresh, productData))) return fresh;
      throw new StockConflict(
        fresh.quantity,
        update.quantity ?? fresh.quantity,
      );
    }
  };

  const saveStep = async (step: number): Promise<void> => {
    if (step === 0) {
      const update = companyStepUpdate(companyData, sentRequisites.current);
      if (!hasChanges(update)) return;
      // Remember even an unanswered write: the server may have applied it.
      sentRequisites.current = sentRequisitesFor(update, sentRequisites.current);
      if (sentRequisites.current.taxId || sentRequisites.current.iban) remember();
      await settingsApi.updateCompanyInfo(update);
    }

    if (step === 1) {
      await settingsApi.updateTemplateSettings(templateData.templateId);
      await settingsApi.updateTemplateLanguage(templateData.templateLanguage);
    }

    if (step === 2) {
      await saveEntityStep(productStore, {
        target: "product",
        isSkipped: isBlank(productData.name),
        body: () => productCreateBody(productData),
        update: (saved, fields) => productUpdate(saved, productData, fields),
        sendCreate: async ({ body, key }) => (await createItem(body, key)).data,
        sendUpdate: sendProductUpdate,
      });
    }

    if (step === 3) {
      await saveEntityStep(recipientStore, {
        target: "recipient",
        isSkipped: isBlank(recipientData.name),
        body: () => recipientCreateBody(recipientData),
        update: (saved, fields) => recipientUpdate(saved, recipientData, fields),
        sendCreate: async ({ body, key }) =>
          (await recipientsApi.create(body, { idempotencyKey: key })).data,
        sendUpdate: async (id, update) =>
          (await recipientsApi.update(id, update)).data,
      });
    }
  };

  const noticeFor = (error: unknown): Notice => {
    if (error instanceof StockConflict) {
      return {
        kind: "error",
        message: t("products.quantityConflict", {
          server: error.server,
          mine: error.mine,
        }),
      };
    }
    if (error instanceof StaleCreate)
      return { kind: "stale", target: error.target };
    if (isUnconfirmedFailure(error)) return { kind: "unconfirmed" };
    return { kind: "error", message: parseApiError(error).message };
  };

  const finishGoods = async (result: Completion) => {
    try {
      await completeSetup("goods");
    } catch (error) {
      console.warn("Completing onboarding failed", error);
      setNotice({ kind: "finishFailed" });
      return;
    }
    saveSession(goodsSession, null);
    if (orderSession) storeDraftOrderAttempt(orderSession, null);
    onComplete(result);
  };

  const handleNext = () =>
    runExclusive(async () => {
      setNotice(null);
      if (completion.current) return finishGoods(completion.current);
      try {
        await saveStep(currentStep);
      } catch (error) {
        // The step and every typed value stay; only the notice changes.
        setNotice(noticeFor(error));
        return;
      }

      if (currentStep < TOTAL_STEPS - 1) {
        if (
          entities.current.product.id ||
          sentRequisites.current.taxId ||
          sentRequisites.current.iban
        )
          remember(currentStep + 1);
        setCurrentStep(currentStep + 1);
        return;
      }

      const body = orderCreateBody(
        productData.name.trim() ? productStore.get().saved : undefined,
        recipientData.name.trim() ? recipientStore.get().saved : undefined,
      );
      const attempt = await ensureDraftOrder(
        orderSession,
        orderAttempt.current,
        body,
        async ({ body, key }) =>
          (await ordersApi.create(body, { idempotencyKey: key })).data.id,
        () => toast.error(t("onboarding.draftOrderFailed")),
        undefined,
        undefined,
        findDraftOrder,
      );
      orderAttempt.current = attempt;
      if (attempt?.stale) {
        setNotice({ kind: "stale", target: "order" });
        return;
      }
      if (attempt && !attempt.id && !attempt.refused) {
        setNotice({ kind: "unconfirmed" });
        return;
      }
      completion.current = { draftOrderId: attempt?.id };
      remember();
      await finishGoods(completion.current);
    });

  // Only after the person checked: the next save sends a new create with a new key.
  const startNew = (target: StaleTarget) => {
    if (inFlight.current) return;
    if (target === "product") productStore.set(EMPTY_STEP);
    if (target === "recipient") recipientStore.set(EMPTY_STEP);
    if (target === "order") {
      orderAttempt.current = null;
      if (orderSession) storeDraftOrderAttempt(orderSession, null);
    }
    setNotice(null);
  };

  const handleBack = () => {
    if (inFlight.current || currentStep === 0) return;
    completion.current = undefined;
    setNotice(null);
    setCurrentStep(currentStep - 1);
  };

  const handleSkip = () =>
    runExclusive(async () => {
      try {
        await completeSetup("goods");
      } catch (error) {
        console.warn("Skipping onboarding failed", error);
        setIsDismissed(true);
        toast.error(t("onboarding.skipFailed"));
        return;
      }
      saveSession(goodsSession, null);
      if (orderSession) storeDraftOrderAttempt(orderSession, null);
      onComplete({});
    });

  // Closing is not a decision: only the explicit "Skip for now" writes the completion.
  const handleDismiss = () => {
    if (inFlight.current) return;
    setIsDismissed(true);
  };

  const isLastStep = currentStep === TOTAL_STEPS - 1;

  const renderStep = () => {
    switch (currentStep) {
      case 0:
        return <CompanyInfoStep data={companyData} onChange={setCompanyData} />;
      case 1:
        return <TemplateStep data={templateData} onChange={setTemplateData} />;
      case 2:
        return (
          <FirstProductStep data={productData} onChange={setProductData} />
        );
      case 3:
        return (
          <FirstRecipientStep
            data={recipientData}
            onChange={(next) => {
              completion.current = undefined;
              setRecipientData(next);
            }}
          />
        );
      default:
        return null;
    }
  };

  const noticeText = (current: Notice) => {
    switch (current.kind) {
      case "error":
        return current.message;
      case "unconfirmed":
      case "stale":
        return t("onboarding.saveUnconfirmed");
      case "finishFailed":
        return t("onboarding.finishFailed");
    }
  };

  const isVisible = open && !isDismissed;
  const stepRef = useFocusFirstField<HTMLDivElement>(
    isVisible && path === "goods",
    currentStep,
  );
  if (path === "service")
    return isVisible ? (
      <ServiceWizard
        session={serviceSession}
        onDismiss={handleDismiss}
        onChoose={() => {
          saveSession(serviceSession, null);
          choosePath(null);
        }}
        onComplete={onComplete}
      />
    ) : null;
  if (!path)
    return (
      <Modal
        isOpen={isVisible}
        onClose={handleDismiss}
        title={t("services.choose", { defaultValue: "What do you sell?" })}
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Button className="min-h-11" onClick={() => choosePath("service")}>
            {t("services.title", { defaultValue: "Services" })}
          </Button>
          <Button
            className="min-h-11"
            variant="outline"
            onClick={() => choosePath("goods")}
          >
            {t("services.goods", { defaultValue: "Goods" })}
          </Button>
        </div>
      </Modal>
    );
  const stepTitle = t(`${STEP_TITLE_KEYS[currentStep]}.title`);
  const stepSubtitle = t(`${STEP_TITLE_KEYS[currentStep]}.subtitle`);

  return (
    <Modal
      isOpen={isVisible}
      onClose={handleDismiss}
      title={stepTitle}
      size="lg"
      showCloseButton={true}
    >
      {/* Step indicator */}
      <div className="mb-6">
        <div className="flex items-center justify-between mb-4">
          <p className="text-sm text-content-tertiary">{stepSubtitle}</p>
          <span className="text-xs font-medium text-content-tertiary">
            {t("onboarding.stepOf", {
              current: currentStep + 1,
              total: TOTAL_STEPS,
            })}
          </span>
        </div>

        {/* Step dots */}
        <div className="flex items-center gap-2">
          {STEP_ICONS.map((Icon, i) => {
            const isActive = i === currentStep;
            const isCompleted = i < currentStep;

            return (
              <div
                key={STEP_TITLE_KEYS[i]}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium transition-colors ${
                  isActive
                    ? "bg-[var(--color-accent-light)] text-accent-base"
                    : isCompleted
                      ? "bg-[var(--color-success-light)] text-success-base"
                      : "bg-surface-alt text-content-tertiary"
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">{i + 1}</span>
              </div>
            );
          })}
        </div>
      </div>

      {/* Step content */}
      <div ref={stepRef} className="min-h-[280px]">
        {renderStep()}
      </div>

      {notice?.kind === "stale" && (
        <StaleCreateNotice
          target={notice.target}
          disabled={saving}
          onStartNew={() => startNew(notice.target)}
        />
      )}

      {notice && notice.kind !== "stale" && (
        <div
          role="alert"
          data-testid="onboarding-notice"
          className="mt-4 flex items-center justify-between gap-3 rounded-lg bg-[var(--color-danger-light)] p-3 text-sm text-danger-base"
        >
          <span>{noticeText(notice)}</span>
          {notice.kind !== "error" && (
            <Button
              variant="outline"
              size="sm"
              onClick={handleNext}
              disabled={saving}
            >
              {t("common.retry")}
            </Button>
          )}
        </div>
      )}

      {/* Footer: sticks to the bottom of the scrolling dialog so Skip/Next stay reachable in a short window. */}
      <div className="sticky bottom-0 z-10 -mx-6 -mb-4 mt-6 flex items-center justify-between border-t border-[var(--color-border)] bg-[var(--color-elevated)] px-6 pb-4 pt-4">
        <button
          type="button"
          onClick={handleSkip}
          disabled={saving}
          className="-ml-2 px-2 py-2 text-sm text-content-tertiary hover:text-content-secondary transition-colors disabled:opacity-50 disabled:cursor-not-allowed pointer-coarse:min-h-11"
        >
          {t("onboarding.skip")}
        </button>

        <div className="flex gap-2">
          {currentStep > 0 && (
            <Button
              variant="outline"
              size="sm"
              onClick={handleBack}
              disabled={saving}
            >
              {t("onboarding.back")}
            </Button>
          )}
          <Button size="sm" onClick={handleNext} disabled={saving}>
            {saving
              ? t("common.saving")
              : isLastStep
                ? t("onboarding.finish")
                : t("onboarding.next")}
          </Button>
        </div>
      </div>
    </Modal>
  );
};
