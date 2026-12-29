import { isService, type ItemKind } from "./item-kind";
import { createItem } from "./create-item";
import { useState, useEffect, useMemo, useRef } from "react";
import { useMutation, useQueryClient, useQuery } from "@tanstack/react-query";
import { X, Search, Package, AlertCircle } from "lucide-react";
import toast from "react-hot-toast";
import {
  dateLocale,
  formatCurrency,
  productsApi,
  suppliersApi,
  type Product,
  type UpdateProductRequest,
} from "../../lib/api";
import {
  exceedsMaxPrice,
  MAX_PRICE_CENTS,
  MAX_QUANTITY,
} from "../../lib/product-metrics";
import { ErrorCode, httpStatusOf, parseApiError } from "../../lib/api-errors";
import { planRefusalOf, type PlanRefusal } from "../../lib/plan-refusal";
import { usePlan } from "../../hooks/usePlan";
import { PlanLockHint } from "../subscription/PlanLock";
import { PlanRefusalNotice } from "../subscription/PlanRefusalNotice";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { Card } from "../ui/Card";
import { Combobox } from "../ui/Combobox";
import { useFocusTrap } from "../../hooks/useFocusTrap";
import { useSimilarProducts } from "../../hooks/useSimilarProducts";
import { useTranslation } from "../../hooks/useTranslation";
import { useIdempotencyKey } from "../../hooks/useIdempotencyKey";
import {
  buildProductUpdate,
  createProductFields,
  type ProductFormValues,
} from "./product-update";

interface ProductFormProps {
  defaultKind?: ItemKind;
  product?: Product | null;
  onClose: () => void;
}

type QuantityConflict = { readonly server: number; readonly mine: number };

// In form order, so the first problem is the one that gets focus.
const FIELD_IDS = {
  name: "product-name",
  purchase_price_cents: "product-purchase-price",
  sale_price_cents: "product-sale-price",
  quantity: "product-quantity",
} as const;

export const ProductForm = ({
  product,
  defaultKind = "goods",
  onClose,
}: ProductFormProps) => {
  const [kind, setKind] = useState(defaultKind);
  const [kindLocked, setKindLocked] = useState(false);
  const service = product ? isService(product) : kind === "service";
  const [formData, setFormData] = useState<ProductFormValues>({
    name: "",
    purchase_price_cents: "",
    sale_price_cents: "",
    quantity: "",
    currency: "UAH",
    supplier_id: "",
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [backendError, setBackendError] = useState<string>("");
  // A 402 is explained in the form itself, so nothing typed is lost.
  const [planRefusal, setPlanRefusal] = useState<PlanRefusal | null>(null);
  // The stock a quantity edit replaces: the loaded value, or the server's after
  // a conflict, so saving again is an informed overwrite.
  const [quantityBaseline, setQuantityBaseline] = useState<number | null>(null);
  const [quantityConflict, setQuantityConflict] =
    useState<QuantityConflict | null>(null);

  const queryClient = useQueryClient();
  const { t } = useTranslation();
  const dialogRef = useFocusTrap<HTMLDivElement>(true, onClose);
  const keyFor = useIdempotencyKey();
  // A fast double click fires twice before the button re-renders as disabled.
  const isCreatingRef = useRef(false);
  const retryFields = useRef<readonly string[]>([]);

  const purchasePrice = parseFloat(formData.purchase_price_cents);
  const salePrice = parseFloat(formData.sale_price_cents);
  // A warning, not an error: selling below cost is sometimes intentional.
  const isBelowCost =
    Number.isFinite(purchasePrice) &&
    Number.isFinite(salePrice) &&
    salePrice < purchasePrice;

  const similarProducts = useSimilarProducts(
    formData.name,
    !product && !service,
  );

  const {
    data: suppliersData,
    isError: isSuppliersError,
    refetch: refetchSuppliers,
  } = useQuery({
    queryKey: ["suppliers"],
    enabled: !service,
    queryFn: () => suppliersApi.getAll({ limit: 100 }),
  });

  const canPickSupplier = usePlan().allows("suppliers");

  const supplierOptions = useMemo(() => {
    const suppliers = suppliersData?.data?.data;
    if (!suppliers) return [];
    return suppliers.map((s) => ({
      value: s.id,
      label: s.name,
      subtitle: s.contact_person || s.email || undefined,
    }));
  }, [suppliersData?.data?.data]);

  useEffect(() => {
    if (product) {
      setFormData({
        name: product.name,
        purchase_price_cents: (product.purchase_price_cents / 100).toFixed(2),
        sale_price_cents: (product.sale_price_cents / 100).toFixed(2),
        quantity: product.quantity.toString(),
        currency: product.currency,
        supplier_id: product.supplier_id ?? "",
      });
      setQuantityBaseline(product.quantity);
    }
  }, [product]);

  const showQuantityConflict = async (productId: string, mine: number) => {
    queryClient.invalidateQueries({ queryKey: ["products"] });
    try {
      const { data: current } = await productsApi.getById(productId);
      setQuantityBaseline(current.quantity);
      setQuantityConflict({ server: current.quantity, mine });
    } catch (reloadError) {
      setBackendError(parseApiError(reloadError).message);
    }
  };

  // A 402 that slipped past the page's pre-check (the cached plan status was stale).
  const reportPlanRefusal = (error: unknown): boolean => {
    const refusal = planRefusalOf(error);
    if (!refusal) return false;
    queryClient.invalidateQueries({ queryKey: ["subscription", "status"] });
    setPlanRefusal(refusal);
    return true;
  };

  const createMutation = useMutation({
    mutationFn: (data: ReturnType<typeof createProductFields>) =>
      createItem(data, keyFor(data)),
    onSettled: () => {
      isCreatingRef.current = false;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["products"] });
      // The header counter ("3/10") comes from the plan usage, not from the product list.
      queryClient.invalidateQueries({ queryKey: ["subscription", "status"] });
      toast.success(
        service
          ? t("services.saved", { defaultValue: "Service saved" })
          : t("products.productCreated"),
      );
      onClose();
    },
    onError: (error: unknown) => {
      const status = httpStatusOf(error);
      if (!status || status === 408 || status >= 500) setKindLocked(true);
      if (reportPlanRefusal(error)) return;
      const { code, message } = parseApiError(error);
      // A taken name is a problem with that field, not with the form.
      if (code === ErrorCode.PRODUCT_ALREADY_EXISTS) {
        setErrors({ name: message });
        document.getElementById(FIELD_IDS.name)?.focus();
        return;
      }
      setBackendError(
        message || t("products.createError", "Error creating product"),
      );
    },
  });

  const updateMutation = useMutation({
    mutationFn: ({ id, data }: { id: string; data: UpdateProductRequest }) =>
      productsApi.update(id, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["products"] });
      toast.success(
        service
          ? t("services.saved", { defaultValue: "Service saved" })
          : t("products.productUpdated"),
      );
      onClose();
    },
    onError: (error: unknown, { id, data }) => {
      const status = httpStatusOf(error);
      if (!status || status === 408 || status >= 500)
        retryFields.current = Object.keys(data);
      if (reportPlanRefusal(error)) return;
      const { code, message } = parseApiError(error);
      // Nothing was saved; the form keeps every typed value for a second try.
      if (
        code === ErrorCode.PRODUCT_QUANTITY_CONFLICT &&
        data.quantity !== undefined
      ) {
        void showQuantityConflict(id, data.quantity);
        return;
      }
      setBackendError(
        message || t("products.updateError", "Error updating product"),
      );
    },
  });

  const validateForm = () => {
    const newErrors: Record<string, string> = {};
    if (!formData.name.trim()) {
      newErrors.name = service
        ? t("errors.requiredFieldMissing")
        : t("products.productNameRequired");
    }
    const purchasePrice = parseFloat(formData.purchase_price_cents);
    // The server's limit, said in words instead of its raw "must not be greater than" message.
    const priceTooHigh = t("products.priceTooHigh", {
      max: formatCurrency(MAX_PRICE_CENTS, formData.currency),
    });
    if (!service && (isNaN(purchasePrice) || purchasePrice < 0)) {
      newErrors.purchase_price_cents = t(
        "products.purchasePriceMustBePositive",
      );
    } else if (!service && exceedsMaxPrice(purchasePrice)) {
      newErrors.purchase_price_cents = priceTooHigh;
    }
    const salePrice = parseFloat(formData.sale_price_cents);
    if (isNaN(salePrice) || salePrice < 0) {
      newErrors.sale_price_cents = t("products.salePriceMustBePositive");
    } else if (exceedsMaxPrice(salePrice)) {
      newErrors.sale_price_cents = priceTooHigh;
    }
    // parseInt("1.5") is 1: reject fractions instead of silently storing a different number.
    if (!service && !/^\d+$/.test(formData.quantity.trim())) {
      newErrors.quantity = t("products.quantityMustBeWhole");
    } else if (!service && Number(formData.quantity.trim()) > MAX_QUANTITY) {
      newErrors.quantity = t("products.quantityTooHigh", {
        max: MAX_QUANTITY.toLocaleString(dateLocale()),
      });
    }
    setErrors(newErrors);
    const firstInvalid = (
      Object.keys(FIELD_IDS) as (keyof typeof FIELD_IDS)[]
    ).find((field) => newErrors[field]);
    if (firstInvalid) document.getElementById(FIELD_IDS[firstInvalid])?.focus();
    return !firstInvalid;
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setErrors({});
    setBackendError("");
    setPlanRefusal(null);
    setQuantityConflict(null);
    if (!validateForm()) return;

    if (!product) {
      if (isCreatingRef.current) return;
      isCreatingRef.current = true;
      createMutation.mutate(createProductFields(formData, kind));
      return;
    }
    const changes = buildProductUpdate(
      product,
      formData,
      quantityBaseline ?? product.quantity,
      retryFields.current,
    );
    if (Object.keys(changes).length === 0) {
      onClose();
      return;
    }
    updateMutation.mutate({ id: product.id, data: changes });
  };

  const isLoading = createMutation.isPending || updateMutation.isPending;
  const title = service
    ? product
      ? t("services.edit", { defaultValue: "Edit service" })
      : t("services.create", { defaultValue: "Create service" })
    : product
      ? t("products.editProduct")
      : t("products.createProduct");

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label={title}
      tabIndex={-1}
      className="fixed inset-0 backdrop-blur-sm bg-[var(--color-overlay)] flex items-center justify-center z-50 outline-none"
    >
      <Card className="w-full max-w-md mx-4 max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-lg font-semibold text-content">{title}</h2>
          <Button
            variant="secondary"
            size="sm"
            onClick={onClose}
            aria-label={t("common.close")}
          >
            <X className="w-4 h-4" aria-hidden />
          </Button>
        </div>

        <form
          onSubmit={handleSubmit}
          noValidate
          className="space-y-4 [&_input]:min-h-11 [&_button]:min-h-11"
        >
          {!product && (
            <div className="flex gap-2">
              {(["service", "goods"] as const).map((value) => (
                <Button
                  key={value}
                  type="button"
                  className="min-h-11 flex-1"
                  variant={kind === value ? "primary" : "outline"}
                  aria-pressed={kind === value}
                  disabled={isLoading || kindLocked}
                  onClick={() => {
                    setKind(value);
                    setErrors({});
                    setBackendError("");
                  }}
                >
                  {value === "service"
                    ? t("services.title", { defaultValue: "Services" })
                    : t("services.goods", { defaultValue: "Goods" })}
                </Button>
              ))}
            </div>
          )}
          {planRefusal && <PlanRefusalNotice refusal={planRefusal} />}
          {backendError && (
            <div className="p-3 bg-[var(--color-danger-light)] border border-[var(--color-danger-light)] rounded-lg">
              <div className="flex items-center">
                <AlertCircle className="w-4 h-4 text-danger-base mr-2" />
                <span className="text-sm text-danger-base">{backendError}</span>
              </div>
            </div>
          )}

          <div>
            <Input
              id={FIELD_IDS.name}
              label={
                service
                  ? t("services.name", { defaultValue: "Service name" })
                  : t("products.productName")
              }
              value={formData.name}
              onChange={(e) => {
                setFormData({ ...formData, name: e.target.value });
                if (errors.name) setErrors({ ...errors, name: "" });
              }}
              required
              error={errors.name}
            />

            {!product && similarProducts.length > 0 && (
              <div className="mt-2 p-3 bg-[var(--color-accent-light)] rounded-lg border border-[var(--color-accent-light)]">
                <div className="flex items-center gap-2 mb-2">
                  <Search className="w-4 h-4 text-accent-base" />
                  <span className="text-sm font-medium text-accent-base">
                    {t("products.similarProducts", "Similar products:")}
                  </span>
                </div>
                <div className="space-y-1 max-h-32 overflow-y-auto">
                  {similarProducts.map((sp) => (
                    <div
                      key={sp.id}
                      className="flex items-center justify-between p-2 bg-elevated rounded border border-[var(--color-border)] text-sm"
                    >
                      <div className="flex items-center gap-2">
                        <Package className="w-3 h-3 text-content-tertiary" />
                        <span className="font-medium text-content">
                          {sp.name}
                        </span>
                      </div>
                      <div className="text-content-tertiary">
                        {!isService(sp) && (
                          <>
                            {sp.quantity} {t("products.pcs", "pcs")}
                          </>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          <div className={service ? "" : "grid grid-cols-2 gap-4"}>
            {!service && (
              <Input
                id={FIELD_IDS.purchase_price_cents}
                label={t("products.purchasePrice")}
                type="number"
                step="0.01"
                min="0"
                inputMode="decimal"
                placeholder="0.00"
                value={formData.purchase_price_cents}
                onChange={(e) => {
                  setFormData({
                    ...formData,
                    purchase_price_cents: e.target.value,
                  });
                  if (errors.purchase_price_cents)
                    setErrors({ ...errors, purchase_price_cents: "" });
                }}
                required
                error={errors.purchase_price_cents}
              />
            )}
            <Input
              id={FIELD_IDS.sale_price_cents}
              label={t("products.salePrice")}
              type="number"
              step="0.01"
              min="0"
              inputMode="decimal"
              placeholder="0.00"
              value={formData.sale_price_cents}
              onChange={(e) => {
                setFormData({ ...formData, sale_price_cents: e.target.value });
                if (errors.sale_price_cents)
                  setErrors({ ...errors, sale_price_cents: "" });
              }}
              required
              error={errors.sale_price_cents}
            />
          </div>
          {!service && isBelowCost && (
            <p role="status" className="-mt-2 text-xs text-warning-base">
              {t("products.belowCostWarning")}
            </p>
          )}

          {!service && (
            <div>
              <Input
                id={FIELD_IDS.quantity}
                label={t("products.quantity")}
                type="number"
                min="0"
                step="1"
                placeholder="0"
                value={formData.quantity}
                onChange={(e) => {
                  setFormData({ ...formData, quantity: e.target.value });
                  if (errors.quantity) setErrors({ ...errors, quantity: "" });
                }}
                required
                error={errors.quantity}
              />
              {quantityConflict && (
                <p
                  role="alert"
                  data-testid="quantity-conflict"
                  className="mt-1 text-sm text-warning-base"
                >
                  {t("products.quantityConflict", quantityConflict)}
                </p>
              )}
            </div>
          )}

          <div>
            <label
              htmlFor="product-currency"
              className="block text-sm font-medium text-content-secondary mb-1"
            >
              {t("products.currency")}
            </label>
            <select
              id="product-currency"
              className="w-full px-3 py-2 border border-[var(--color-border)] rounded-lg bg-elevated text-content focus:outline-none focus:ring-2 focus:ring-[var(--color-ring)] focus:border-transparent transition-colors duration-200"
              value={formData.currency}
              onChange={(e) =>
                setFormData({ ...formData, currency: e.target.value })
              }
            >
              <option value="UAH">UAH</option>
            </select>
          </div>

          {/* Supplier (optional) */}
          {!service && (
            <div>
              <label className="block text-sm font-medium text-content-secondary mb-1">
                {t("products.supplier", "Supplier")}
                <span className="text-content-tertiary font-normal ml-1">
                  ({t("common.optional", "optional")})
                </span>
              </label>
              {canPickSupplier ? (
                <Combobox
                  options={supplierOptions}
                  value={formData.supplier_id}
                  onChange={(value) =>
                    setFormData({ ...formData, supplier_id: value })
                  }
                  onClear={() => setFormData({ ...formData, supplier_id: "" })}
                  placeholder={t("products.selectSupplier", "Select supplier")}
                  searchPlaceholder={t("common.search", "Search...")}
                  noResultsText={t("common.noResults", "Nothing found")}
                  ariaLabel={t("products.supplier", "Supplier")}
                />
              ) : (
                <div
                  data-testid="supplier-locked"
                  className="flex flex-wrap items-center gap-2"
                >
                  {formData.supplier_id && (
                    <>
                      <span className="text-sm text-content">
                        {supplierOptions.find(
                          (option) => option.value === formData.supplier_id,
                        )?.label ?? t("products.supplierAssigned")}
                      </span>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          setFormData({ ...formData, supplier_id: "" })
                        }
                      >
                        {t("products.removeSupplier")}
                      </Button>
                    </>
                  )}
                  <PlanLockHint reason="suppliers" />
                </div>
              )}
              {isSuppliersError && (
                <p
                  role="alert"
                  className="mt-1 flex items-center gap-2 text-xs text-danger-base"
                >
                  {t("products.suppliersLoadError")}
                  <button
                    type="button"
                    onClick={() => void refetchSuppliers()}
                    className="font-medium underline pointer-coarse:min-h-11 pointer-coarse:px-2"
                  >
                    {t("common.retry")}
                  </button>
                </p>
              )}
            </div>
          )}

          <div className="flex space-x-3 pt-4">
            <Button type="submit" disabled={isLoading} className="flex-1">
              {isLoading
                ? t("common.loading")
                : product
                  ? t("common.save")
                  : t("common.create")}
            </Button>
            <Button type="button" variant="secondary" onClick={onClose}>
              {t("common.cancel")}
            </Button>
          </div>
        </form>
      </Card>
    </div>
  );
};
