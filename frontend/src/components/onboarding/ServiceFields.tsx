import { useTranslation } from "../../hooks/useTranslation";
import { Input } from "../ui/Input";
import { MAX_RAW_IBAN_LENGTH, normalizeIban } from "../../lib/ua-requisites";
import { serviceFields } from "../products/product-update";
import { MAX_PRICE_CENTS } from "../../lib/product-metrics";
import { MAX_CONTRACT_REF_LENGTH } from "../../lib/document-details";
import { formatCurrency } from "../../lib/api";
import { LockedRow } from "../orders/RepeatDocumentRows";
import type { ServiceSetup, UpdateSetup } from "./service-setup";

/** Translated inline problems by input id; the wizard's form is noValidate. */
export type FieldErrors = Record<string, string>;

/** Input ids of the fields outside the seller step, which use the setting names. */
export const SERVICE_FIELD_IDS = {
  clientName: "service-client-name",
  clientEmail: "service-client-email",
  name: "service-name",
  price: "service-price",
  signatoryName: "service-signatory-name",
  signatoryPosition: "service-signatory-position",
} as const;

type Props = { data: ServiceSetup; set: UpdateSetup; errors?: FieldErrors };

function SellerFields({ data: { seller }, set, errors = {} }: Props) {
  const { t } = useTranslation();
  const field = (
    name: Exclude<keyof typeof seller, "companyVatPayer">,
    label: string,
    maxLength: number,
  ) => (
    <Input
      id={name}
      label={t(label)}
      required={name !== "companySwift"}
      error={errors[name]}
      maxLength={maxLength}
      value={seller[name]}
      onChange={(event) =>
        set({ seller: { ...seller, [name]: event.target.value } })
      }
    />
  );
  return (
    <div className="space-y-3">
      {field("companyName", "settings.companyName", 200)}
      {field("companyTaxId", "settings.companyTaxId", 10)}
      {field("companyIban", "settings.companyIban", MAX_RAW_IBAN_LENGTH)}
      <div className="grid gap-3 sm:grid-cols-2">
        {field("companyBankName", "settings.requisites.bankName", 200)}
        {field("companySwift", "settings.companySwift", 100)}
      </div>
      <label className="flex min-h-11 items-center gap-2 text-sm text-content">
        <input
          type="checkbox"
          checked={seller.companyVatPayer}
          onChange={(event) =>
            set({
              seller: { ...seller, companyVatPayer: event.target.checked },
            })
          }
        />
        {t("settings.requisites.vatPayer")}
      </label>
      {seller.companyVatPayer &&
        field("companyVatId", "settings.requisites.vatId", 12)}
    </div>
  );
}

export function ServiceFields({ data, set, errors = {} }: Props) {
  const { t } = useTranslation();
  if (data.step === 0)
    return <SellerFields data={data} set={set} errors={errors} />;
  if (data.step === 1) {
    // The goods wizard's recipient fields, with ids for inline errors and focus.
    const { client } = data;
    return (
      <div className="space-y-4">
        <Input
          id={SERVICE_FIELD_IDS.clientName}
          label={t("recipients.name")}
          placeholder={t("recipients.recipientName")}
          required
          error={errors[SERVICE_FIELD_IDS.clientName]}
          value={client.name}
          onChange={(event) =>
            set({ client: { ...client, name: event.target.value } })
          }
        />
        <Input
          id={SERVICE_FIELD_IDS.clientEmail}
          label={t("recipients.email")}
          placeholder="email@example.com"
          type="email"
          autoComplete="email"
          error={errors[SERVICE_FIELD_IDS.clientEmail]}
          value={client.email}
          onChange={(event) =>
            set({ client: { ...client, email: event.target.value } })
          }
        />
        <Input
          label={t("recipients.phone")}
          placeholder="+380..."
          type="tel"
          autoComplete="tel"
          value={client.phone}
          onChange={(event) =>
            set({ client: { ...client, phone: event.target.value } })
          }
        />
      </div>
    );
  }
  return (
    <div className="space-y-4">
      <Input
        id={SERVICE_FIELD_IDS.name}
        label={t("services.name", { defaultValue: "Service name" })}
        required
        error={errors[SERVICE_FIELD_IDS.name]}
        maxLength={255}
        value={data.name}
        onChange={(event) => set({ name: event.target.value })}
      />
      <Input
        id={SERVICE_FIELD_IDS.price}
        label={t("products.salePrice") + " (UAH)"}
        required
        error={errors[SERVICE_FIELD_IDS.price]}
        type="number"
        step="0.01"
        min={0}
        max={MAX_PRICE_CENTS / 100}
        inputMode="decimal"
        value={data.price}
        onChange={(event) => set({ price: event.target.value })}
      />
    </div>
  );
}

export function ReviewFields({
  data,
  set,
  withAct,
  errors = {},
}: Props & { withAct: boolean }) {
  const { t } = useTranslation();
  const { signatory, act } = data;
  return (
    <div className="space-y-4">
      {/* Everything the documents copy from the server, so a refreshed value is visible. */}
      <div className="space-y-1 break-words rounded-xl bg-surface-alt p-4 text-sm text-content">
        <p>
          {data.seller.companyName} → {data.client.name}
        </p>
        <p className="text-content-secondary">
          {[
            data.seller.companyTaxId.trim(),
            normalizeIban(data.seller.companyIban),
            data.seller.companyBankName.trim(),
            data.seller.companySwift.trim().toUpperCase(),
            data.seller.companyVatPayer && data.seller.companyVatId.trim(),
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
        {(data.client.email.trim() || data.client.phone.trim()) && (
          <p className="text-content-secondary">
            {[data.client.email.trim(), data.client.phone.trim()]
              .filter(Boolean)
              .join(" · ")}
          </p>
        )}
        <p className="font-semibold tabular-nums">
          {data.name.trim()} · 1 ×{" "}
          {formatCurrency(
            serviceFields(data.name, data.price).sale_price_cents,
            "UAH",
          )}
        </p>
      </div>
      <p className="text-sm font-medium text-content">
        {t("documentTypes.invoice")}
      </p>
      {withAct ? (
        <fieldset className="space-y-3">
          <legend className="text-sm font-medium text-content">
            {t("documentTypes.act")}
          </legend>
          <div className="grid gap-3 sm:grid-cols-2">
            <Input
              id={SERVICE_FIELD_IDS.signatoryName}
              required
              error={errors[SERVICE_FIELD_IDS.signatoryName]}
              label={t("settings.requisites.signatoryName")}
              maxLength={255}
              value={signatory.companySignatoryName}
              onChange={(event) =>
                set({
                  signatory: {
                    ...signatory,
                    companySignatoryName: event.target.value,
                  },
                })
              }
            />
            <Input
              id={SERVICE_FIELD_IDS.signatoryPosition}
              required
              error={errors[SERVICE_FIELD_IDS.signatoryPosition]}
              label={t("settings.requisites.signatoryPosition")}
              maxLength={255}
              value={signatory.companySignatoryPosition}
              onChange={(event) =>
                set({
                  signatory: {
                    ...signatory,
                    companySignatoryPosition: event.target.value,
                  },
                })
              }
            />
            <Input
              type="date"
              label={t("documents.periodFrom")}
              max={act.to || undefined}
              value={act.from}
              onChange={(event) =>
                set({ act: { ...act, from: event.target.value } })
              }
            />
            <Input
              type="date"
              label={t("documents.periodTo")}
              min={act.from || undefined}
              value={act.to}
              onChange={(event) =>
                set({ act: { ...act, to: event.target.value } })
              }
            />
          </div>
          <Input
            label={t("documents.contractRef")}
            maxLength={MAX_CONTRACT_REF_LENGTH}
            value={act.contractRef}
            onChange={(event) =>
              set({ act: { ...act, contractRef: event.target.value } })
            }
          />
        </fieldset>
      ) : (
        <ul>
          <LockedRow type="act" resumeSetup />
        </ul>
      )}
    </div>
  );
}
