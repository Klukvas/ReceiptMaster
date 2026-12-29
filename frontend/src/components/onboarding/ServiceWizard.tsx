import { useLayoutEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useCreateDocument } from "../../hooks/useCreateDocument";
import { useFocusFirstField } from "../../hooks/useFocusFirstField";
import { useIssuePlan } from "../orders/useIssuePlan";
import { useTranslation } from "../../hooks/useTranslation";
import { formatCurrency, ordersApi, settingsApi } from "../../lib/api";
import { parseApiError } from "../../lib/api-errors";
import { buildActDetails } from "../../lib/document-details";
import { EMAIL_SHAPE } from "../../lib/field-patterns";
import { exceedsMaxPrice, MAX_PRICE_CENTS } from "../../lib/product-metrics";
import {
  inferTaxIdKind,
  isValidUaIban,
  normalizeIban,
  isValidVatId,
} from "../../lib/ua-requisites";
import { issueDocuments } from "../orders/issue-documents";
import { useIssueTemplates } from "../orders/useIssueTemplates";
import type { RepeatDocument } from "../orders/useRepeatPreview";
import { Button } from "../ui/Button";
import { Modal } from "../ui/Modal";
import {
  EMPTY_STEP,
  isUnconfirmedFailure,
  StaleCreate,
  storeDraftOrderAttempt,
  type StaleTarget,
} from "./onboarding-entities";
import { StaleCreateNotice } from "./StaleCreateNotice";
import {
  ServiceFields,
  ReviewFields,
  SERVICE_FIELD_IDS as IDS,
  type FieldErrors,
} from "./ServiceFields";
import { ServiceDocuments } from "./ServiceDocuments";
import {
  initialService,
  readOrder,
  saveClient,
  saveSeller,
  saveService,
  SetupConflict,
  verifyDraft,
  type ServiceSetup,
  type UpdateSetup,
} from "./service-setup";
import { completeSetup, readSession, saveSession } from "./setup-session";

type Props = {
  session: string | null;
  onDismiss: () => void;
  onChoose: () => void;
  onComplete: (result: { draftOrderId?: string }) => void;
};

type Translate = ReturnType<typeof useTranslation>["t"];

/**
 * The current step's inline problems, in form order so the first one gets focus. The form is
 * noValidate: these replace the browser's own tooltips, which ignore the page language.
 */
function fieldErrors(
  data: ServiceSetup,
  withAct: boolean,
  t: Translate,
): FieldErrors {
  const { seller, step, client, signatory } = data;
  const errors: FieldErrors = {};
  const require = (id: string, value: string) => {
    if (!value.trim()) errors[id] = t("errors.requiredFieldMissing");
  };
  if (step === 0) {
    require("companyName", seller.companyName);
    require("companyTaxId", seller.companyTaxId);
    require("companyIban", seller.companyIban);
    require("companyBankName", seller.companyBankName);
    if (seller.companyVatPayer) require("companyVatId", seller.companyVatId);
  }
  if (step === 1) {
    require(IDS.clientName, client.name);
    const email = client.email.trim();
    if (email && !EMAIL_SHAPE.test(email))
      errors[IDS.clientEmail] = t("errors.invalidEmail");
  }
  if (step === 2) {
    require(IDS.name, data.name);
    const price = Number(data.price);
    if (!data.price.trim()) require(IDS.price, data.price);
    else if (!Number.isFinite(price) || price < 0)
      errors[IDS.price] = t("products.salePriceMustBePositive");
    else if (exceedsMaxPrice(price))
      errors[IDS.price] = t("products.priceTooHigh", {
        max: formatCurrency(MAX_PRICE_CENTS, "UAH"),
      });
  }
  if (step === 3 && withAct) {
    require(IDS.signatoryName, signatory.companySignatoryName);
    require(IDS.signatoryPosition, signatory.companySignatoryPosition);
  }
  return errors;
}

function invalidField(data: ServiceSetup, withAct: boolean) {
  const { seller, step, client, signatory } = data;
  if (step === 0) {
    if (!seller.companyName.trim() || !seller.companyBankName.trim())
      return "errors.requiredFieldMissing";
    if (!inferTaxIdKind(seller.companyTaxId.trim()))
      return "settings.requisites.taxIdNote";
    if (!isValidUaIban(normalizeIban(seller.companyIban)))
      return "settings.requisites.ibanNote";
    if (seller.companyVatPayer && !isValidVatId(seller.companyVatId.trim()))
      return "settings.requisites.errors.vatId";
  }
  if ((step === 1 && !client.name.trim()) || (step === 2 && !data.name.trim()))
    return "errors.requiredFieldMissing";
  if (step === 3 && withAct) {
    if (
      !signatory.companySignatoryName.trim() ||
      !signatory.companySignatoryPosition.trim()
    )
      return "errors.requiredFieldMissing";
    const built = buildActDetails(data.act);
    if (!built.ok) return Object.values(built.errors)[0];
  }
}

export function ServiceWizard({
  session,
  onDismiss,
  onChoose,
  onComplete,
}: Props) {
  const { t } = useTranslation();
  const [data, render] = useState(
    () => readSession<ServiceSetup>(session) ?? initialService,
  );
  const current = useRef(data);
  const set: UpdateSetup = (patch) => {
    current.current = { ...current.current, ...patch };
    saveSession(session, current.current);
    render(current.current);
  };
  const draftSession = session && session + ".order";
  const [error, setError] = useState("");
  // Set by a submit with empty or malformed fields; the inline errors then follow typing.
  const [checked, setChecked] = useState(false);
  const [stale, setStale] = useState<StaleTarget | null>(null);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const cache = useQueryClient();
  const create = useCreateDocument();
  const plan = useIssuePlan({
    enabled: data.step === 3 && !data.finishing,
    refresh: true,
  });
  const { templates, loading } = useIssueTemplates(true);
  const { invoice: invoiceAllowed, act: actAllowed } = plan.allowed;
  const withAct = data.issuing?.withAct ?? actAllowed;
  const documents: RepeatDocument[] = withAct
    ? ["invoice", "act"]
    : ["invoice"];
  const { step, issuing, finishing } = data;
  const review = step === 3;
  // The step changes while the save is still busy (fieldset disabled, Next button
  // loading), so focusing then lands on <body>. Wait for the save to settle; a notice
  // (error or stale create) keeps its own focus.
  const fields = useFocusFirstField<HTMLDivElement>(
    !issuing && (review ? invoiceAllowed : !busy && !error && !stale),
    step,
  );
  const titles = [
    t("onboarding.step1.title"),
    t("services.addClient", { defaultValue: "Add client" }),
    t("services.add", { defaultValue: "Add service" }),
    t("services.review", { defaultValue: "Review documents" }),
  ];
  const title = issuing ? t("documents.sectionTitle") : titles[step];
  const reviewRegion = useRef<HTMLDivElement>(null);
  const submit = useRef<HTMLButtonElement>(null);
  const notice = useRef<HTMLParagraphElement>(null);
  const freeReview = review && !issuing && !withAct && invoiceAllowed && !loading;
  const errors = checked ? fieldErrors(data, withAct, t) : {};

  // The form disappears during issuance. Keep focus on a named region that
  // survives polling, including when a retry temporarily removes its button.
  const wasBusy = useRef(false);
  useLayoutEffect(() => {
    const endedSave = wasBusy.current && !busy;
    wasBusy.current = busy;
    if (error && !busy) notice.current?.focus();
    else if (freeReview && !busy) submit.current?.focus();
    else if (review) reviewRegion.current?.focus();
    // A save disables the fieldset and the loading Next button, which drops focus to
    // <body> (Chrome blurs a disabled element after this commit); hold it on the
    // dialog's content until the next step takes it.
    else if (busy) {
      const focused = document.activeElement;
      if (
        !reviewRegion.current?.contains(focused) ||
        focused?.matches(":disabled")
      )
        reviewRegion.current?.focus();
    }
    // The save is over. The content held focus and lost its tabIndex in this commit, so
    // Chrome has already dropped focus to <body>; useFocusFirstField would only take it a
    // frame later, a gap a slow device makes visible. Hand focus to the step's first field
    // in this commit. Touch devices keep the hook's rule: no field focus, no keyboard.
    else if (
      endedSave &&
      !issuing &&
      !stale &&
      (!document.activeElement ||
        document.activeElement === document.body ||
        document.activeElement === reviewRegion.current) &&
      !window.matchMedia?.("(pointer: coarse)").matches
    )
      fields.current
        ?.querySelector<HTMLElement>("input:not([disabled]):not([type=hidden])")
        ?.focus();
  }, [review, freeReview, issuing, busy, error, stale, fields]);

  const run = async (work: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    setStale(null);
    try {
      await work();
    } catch (error) {
      if (error instanceof StaleCreate) {
        setStale(error.target);
        return;
      }
      if (error instanceof SetupConflict) {
        setError(t(error.message, { defaultValue: error.fallback }));
        return;
      }
      const message = parseApiError(error).message;
      setError(
        isUnconfirmedFailure(error)
          ? t("onboarding.saveUnconfirmed")
          : message.startsWith("errors.")
            ? t(message)
            : message,
      );
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };

  const issue = async (types: readonly RepeatDocument[]) => {
    const id = data.attempt?.id;
    if (
      !id ||
      !invoiceAllowed ||
      !plan.isCurrent() ||
      loading ||
      (types.includes("act") && !actAllowed)
    )
      return;
    if (!issuing) {
      if (withAct) {
        await settingsApi.updateCompanyInfo({
          companySignatoryName: data.signatory.companySignatoryName.trim(),
          companySignatoryPosition:
            data.signatory.companySignatoryPosition.trim(),
        });
        void cache.invalidateQueries({
          queryKey: ["settings", "document-config"],
        });
      }
      set({ issuing: { withAct } });
    }
    const result = await issueDocuments({
      runWithPlan: plan.runWithPlan,
      source: {
        // Throws after showing the server's values when something changed outside setup.
        readDraft: () => verifyDraft(id, () => current.current, set),
        confirm: async (id) => (await ordersApi.confirm(id)).data,
        act: data.act,
      },
      read: readOrder,
      create: (orderId, body) => create.mutateAsync({ orderId, body }),
      documents: types,
      templates,
    });
    if (result?.failure) {
      setError(parseApiError(result.failure.error).message);
      plan.retry();
    }
    await cache.invalidateQueries({ queryKey: ["onboarding-documents", id] });
  };

  const next = () => {
    if (lock.current) return;
    const first = Object.keys(fieldErrors(data, withAct, t))[0];
    if (first) {
      setError("");
      setStale(null);
      setChecked(true);
      // After the layout effect that focuses the notice or the review region.
      requestAnimationFrame(() => document.getElementById(first)?.focus());
      return;
    }
    setChecked(false);
    return run(async () => {
      const problem = invalidField(data, withAct);
      if (problem) {
        setError(t(problem));
        return;
      }
      if (review) return issue(documents);
      if (step === 0) {
        await saveSeller(data);
        void cache.invalidateQueries({
          queryKey: ["settings", "document-config"],
        });
      }
      if (step === 1) await saveClient(() => current.current, set);
      if (step === 2) {
        const draft = await saveService(
          () => current.current,
          set,
          draftSession,
        );
        if (draft?.stale) {
          setStale("order");
          return;
        }
        if (!draft?.id) {
          setError(
            draft?.refused
              ? t("orders.failedToCreateOrder")
              : t("onboarding.saveUnconfirmed"),
          );
          return;
        }
      }
      set({ step: step + 1 });
    });
  };

  const finish = () =>
    run(async () => {
      set({ finishing: true });
      try {
        await completeSetup("service");
      } catch {
        setError(t("onboarding.finishFailed"));
        return;
      }
      saveSession(session, null);
      if (draftSession) storeDraftOrderAttempt(draftSession, null);
      onComplete({ draftOrderId: data.attempt?.id });
    });

  // Only after the person checked the list page: the next save sends a new create and key.
  const startNew = (target: StaleTarget) => {
    if (lock.current) return;
    setStale(null);
    setError("");
    if (target === "recipient") set({ recipient: EMPTY_STEP });
    if (target === "product") set({ product: EMPTY_STEP });
    if (target === "order") {
      set({ attempt: null, draftSeen: null });
      if (draftSession) storeDraftOrderAttempt(draftSession, null);
    }
  };

  const back = () => {
    if (lock.current || issuing) return;
    setError("");
    setStale(null);
    setChecked(false);
    if (step) set({ step: step - 1 });
    else onChoose();
  };
  const canChoose =
    !data.product.id &&
    !data.product.pending &&
    !data.recipient.pending &&
    !data.recipient.id;
  const label = withAct
    ? t("services.issueBoth", {
        defaultValue: "Confirm and create invoice and act",
      })
    : t("services.issueInvoice", {
        defaultValue: "Confirm and create invoice",
      });

  return (
    <Modal
      isOpen
      title={title}
      size="lg"
      onClose={() => {
        if (!lock.current) onDismiss();
      }}
    >
      <div
        ref={reviewRegion}
        role={review ? "region" : undefined}
        aria-label={review ? title : undefined}
        tabIndex={review || busy ? -1 : undefined}
        aria-busy={busy || undefined}
        className="space-y-4 focus:outline-none [&_input:not([type=checkbox])]:min-h-11 [&_button]:min-h-11"
      >
        {!issuing && (
          <p className="text-sm text-content-tertiary">
            {t("onboarding.stepOf", {
              current: step + 1,
              total: titles.length,
            })}
          </p>
        )}
        {error && (
          <p
            ref={notice}
            tabIndex={-1}
            role="alert"
            data-testid="onboarding-notice"
            className="text-sm text-danger-base"
          >
            {error}
          </p>
        )}
        {stale && (
          <StaleCreateNotice
            target={stale}
            disabled={busy}
            onStartNew={() => startNew(stale)}
          />
        )}
        {finishing ? (
          <Button onClick={finish} loading={busy}>
            {t("common.retry")}
          </Button>
        ) : review && !invoiceAllowed ? (
          plan.isLoading ? (
            <p role="status">{t("common.loading")}</p>
          ) : (
            <div role="alert">
              {t("subscription.loadFailed")}
              <Button onClick={plan.retry}>{t("common.retry")}</Button>
            </div>
          )
        ) : issuing && data.attempt?.id ? (
          <ServiceDocuments
            id={data.attempt.id}
            busy={busy || loading}
            documents={documents}
            actAllowed={actAllowed}
            issue={(types) => void run(() => issue(types))}
            finish={finish}
            review={() => {
              setError("");
              set({ issuing: null });
            }}
          />
        ) : (
          <form
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              void next();
            }}
          >
            <fieldset disabled={busy} inert={busy}>
              <div ref={fields}>
                {review ? (
                  <ReviewFields
                    data={data}
                    set={set}
                    withAct={withAct}
                    errors={errors}
                  />
                ) : (
                  <ServiceFields data={data} set={set} errors={errors} />
                )}
              </div>
            </fieldset>
            <div className="sticky bottom-0 -mx-6 -mb-4 mt-5 flex flex-wrap items-center justify-end gap-2 border-t border-[var(--color-border)] bg-elevated px-6 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))]">
              {(step > 0 || canChoose) && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={back}
                >
                  {t("onboarding.back")}
                </Button>
              )}
              <Button
                ref={submit}
                type="submit"
                className="h-auto whitespace-normal"
                loading={busy}
                disabled={review && (loading || !invoiceAllowed)}
              >
                {review ? label : t("onboarding.next")}
              </Button>
            </div>
          </form>
        )}
      </div>
    </Modal>
  );
}
