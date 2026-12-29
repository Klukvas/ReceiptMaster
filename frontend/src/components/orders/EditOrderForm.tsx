import { useCatalogMode } from "../products/useCatalogMode";
import { useState } from "react";
import toast from "react-hot-toast";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { ordersApi, formatCurrency, type Order } from "../../lib/api";
import { invalidateOrderDependentQueries } from "../../lib/order-queries";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { Modal } from "../ui/Modal";
import { OrderRecipientSelect, OrderProductSelect } from "./OrderEntitySelect";
import { useOrderProducts } from "../../hooks/useOrderOptions";
import { httpStatusOf, parseApiError } from "../../lib/api-errors";
import { useTranslation } from "../../hooks/useTranslation";
import { issuedQuoteOf } from "../../lib/document-types";
import { CatalogModeAlert } from "./OrderLineItem";

interface EditOrderFormProps {
  order: Order;
  onClose: () => void;
}

interface OrderItem {
  productId: string;
  qty: number;
  unitPriceCents?: number;
}

export const EditOrderForm = ({ order, onClose }: EditOrderFormProps) => {
  const services = useCatalogMode() === "service";
  const { t } = useTranslation();
  const [recipientId, setRecipientId] = useState(order.recipient_id);
  const [retryRecipient, setRetryRecipient] = useState(false);
  const [items, setItems] = useState<OrderItem[]>(
    order.items.map((item) => ({
      productId: item.product_id,
      qty: item.qty,
      unitPriceCents: item.unit_price_cents,
    })),
  );
  const [priceInputs, setPriceInputs] = useState<Record<number, string>>({});
  const queryClient = useQueryClient();
  const [backendError, setBackendError] = useState("");
  // The quote is a frozen copy: nothing here reaches it, so say so before and after saving.
  const issuedQuote = issuedQuoteOf(order);

  const productOptions = useOrderProducts(items.map((item) => item.productId));
  const products = productOptions.records;
  const currencies = [
    ...new Set(
      items.flatMap((item) => {
        const product = products.find((p) => p.id === item.productId);
        return product ? [product.currency] : [];
      }),
    ),
  ];
  const hasMixedCurrencies = currencies.length > 1;

  const updateMutation = useMutation({
    mutationFn: ({
      id,
      data,
    }: {
      id: string;
      data: {
        recipientId?: string;
        items?: OrderItem[];
      };
    }) => ordersApi.update(id, data),
    onSuccess: () => {
      void invalidateOrderDependentQueries(queryClient);
      if (issuedQuote)
        toast(t("orders.staleQuoteSaved", { number: issuedQuote.number }), {
          duration: 8000,
        });
      onClose();
    },
    onError: (error: unknown, { data }) => {
      const status = httpStatusOf(error);
      if (data.recipientId && (!status || status === 408 || status >= 500))
        setRetryRecipient(true);
      setBackendError(parseApiError(error).message);
    },
  });

  const addItem = () => {
    setItems([...items, { productId: "", qty: 1 }]);
  };

  const removeItem = (index: number) => {
    if (items.length > 1) {
      setItems(items.filter((_, i) => i !== index));
      setPriceInputs({});
    }
  };

  const updateItem = (
    index: number,
    field: keyof OrderItem,
    value: string | number | undefined,
  ) => {
    setItems((previous) =>
      previous.map((item, itemIndex) =>
        itemIndex === index ? { ...item, [field]: value } : item,
      ),
    );
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setBackendError("");
    if (
      hasMixedCurrencies ||
      productOptions.isHydrating ||
      productOptions.error
    )
      return;

    const validItems = items.filter((item) => item.productId && item.qty > 0);
    if (validItems.length === 0) {
      setBackendError(services ? t("services.add", { defaultValue: "Add service" }) : t("orders.addAtLeastOneProduct"));
      return;
    }

    updateMutation.mutate({
      id: order.id,
      data: {
        recipientId:
          retryRecipient || recipientId !== order.recipient_id
            ? recipientId
            : undefined,
        items: validItems,
      },
    });
  };

  const getProduct = (productId: string) => {
    return products.find((p) => p.id === productId);
  };

  const calculateItemTotal = (item: OrderItem) => {
    const product = getProduct(item.productId);
    const unitPrice = item.unitPriceCents ?? product?.sale_price_cents ?? 0;
    return unitPrice * item.qty;
  };

  const calculateTotal = () => {
    return items.reduce((total, item) => total + calculateItemTotal(item), 0);
  };

  return (
    <Modal isOpen onClose={onClose} title={t("orders.editOrder")} size="lg">
        <form onSubmit={handleSubmit} className="space-y-6">
          {issuedQuote && (
            <p
              role="alert"
              data-testid="stale-quote-warning"
              className="p-3 rounded-lg border border-[var(--color-warning)] bg-[var(--color-warning-light)] text-sm font-medium text-content"
            >
              {t("orders.staleQuoteWarning", { number: issuedQuote.number })}
            </p>
          )}
          {backendError && (
            <p
              role="alert"
              className="p-3 rounded-lg bg-[var(--color-danger-light)] text-sm text-danger-base"
            >
              {backendError}
            </p>
          )}
          {hasMixedCurrencies && (
            <p role="alert" className="text-sm text-danger-base">
              {t("orders.mixedCurrencies")}
            </p>
          )}
          {productOptions.error && (
            <p role="alert" className="text-sm text-danger-base">
              {parseApiError(productOptions.error).message}
            </p>
          )}
          <div>
            <label className="block text-sm font-medium text-content-secondary mb-1">
              {t("orders.recipient")}
            </label>
            <OrderRecipientSelect
              value={recipientId}
              onChange={setRecipientId}
            />
          </div>

          <div>
            <div className="flex items-center justify-between mb-2">
              <label className="block text-sm font-medium text-content-secondary">
                {productOptions.mode === "service"
                  ? t("services.title", { defaultValue: "Services" })
                  : productOptions.mode === "goods"
                    ? t("orders.products")
                    : t("orders.items")}
              </label>
              <Button type="button" size="sm" onClick={addItem}>
                {t("common.add")}
              </Button>
            </div>

            {productOptions.modeFailed && (
              <CatalogModeAlert
                onRetry={productOptions.retryMode}
                retrying={productOptions.modeRetrying}
              />
            )}

            <div className="space-y-3">
              {items.map((item, index) => (
                <div
                  key={index}
                  className="p-3 border border-[var(--color-border)] rounded-lg bg-elevated space-y-3"
                >
                  <div className="flex items-center gap-2">
                    <div className="flex-1 min-w-0">
                      <OrderProductSelect
                        value={item.productId}
                        onChange={(value) => {
                          updateItem(index, "productId", value);
                          updateItem(index, "unitPriceCents", undefined);
                          setPriceInputs({});
                        }}
                      />
                    </div>
                    {items.length > 1 && (
                      <Button
                        type="button"
                        size="sm"
                        variant="danger"
                        onClick={() => removeItem(index)}
                        aria-label={t("orders.removeItem")}
                      >
                        <Trash2 className="w-3 h-3" aria-hidden />
                      </Button>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="flex-1 min-w-[4.5rem] max-w-[7rem]">
                      <Input
                        type="number"
                        min="1"
                        value={item.qty}
                        onChange={(e) =>
                          updateItem(index, "qty", parseInt(e.target.value))
                        }
                        required
                        placeholder={t("orders.quantity")}
                        aria-label={t("orders.quantity")}
                      />
                    </div>
                    {(() => {
                      const product = getProduct(item.productId);
                      if (!product) return null;
                      return (
                        <div className="flex-1 min-w-[5.5rem] max-w-[9rem]">
                          <Input
                            type="text"
                            inputMode="decimal"
                            aria-label={t("orders.unitPrice")}
                            value={
                              priceInputs[index] !== undefined
                                ? priceInputs[index]
                                : item.unitPriceCents !== undefined
                                  ? String(item.unitPriceCents / 100)
                                  : ""
                            }
                            onChange={(e) => {
                              const value = e.target.value
                                .replace(/[^\d.,]/g, "")
                                .replace(",", ".");
                              setPriceInputs((prev) => ({
                                ...prev,
                                [index]: value,
                              }));
                              if (value === "" || value === ".") {
                                updateItem(index, "unitPriceCents", undefined);
                              } else {
                                const numValue = parseFloat(value);
                                if (
                                  Number.isFinite(numValue) &&
                                  numValue >= 0
                                ) {
                                  const cents = Math.round(numValue * 100);
                                  updateItem(index, "unitPriceCents", cents);
                                }
                              }
                            }}
                            onBlur={(e) => {
                              const value = e.target.value
                                .replace(/[^\d.,]/g, "")
                                .replace(",", ".");
                              if (
                                value &&
                                Number.isFinite(parseFloat(value)) &&
                                parseFloat(value) >= 0
                              ) {
                                const numValue = parseFloat(value);
                                const cents = Math.round(numValue * 100);
                                updateItem(index, "unitPriceCents", cents);
                                setPriceInputs((prev) => {
                                  const newState = { ...prev };
                                  delete newState[index];
                                  return newState;
                                });
                              } else if (!value || value === ".") {
                                updateItem(index, "unitPriceCents", undefined);
                                setPriceInputs((prev) => {
                                  const newState = { ...prev };
                                  delete newState[index];
                                  return newState;
                                });
                              }
                            }}
                            onFocus={() => {
                              const currentValue =
                                item.unitPriceCents !== undefined
                                  ? String(item.unitPriceCents / 100)
                                  : "";
                              if (priceInputs[index] === undefined) {
                                setPriceInputs((prev) => ({
                                  ...prev,
                                  [index]: currentValue,
                                }));
                              }
                            }}
                            placeholder={formatCurrency(
                              product.sale_price_cents,
                              product.currency,
                            ).replace(/[^\d.,]/g, "")}
                            title={`${t("orders.customPriceTooltip")}. ${t("orders.customPriceDefault")}: ${formatCurrency(product.sale_price_cents, product.currency)}`}
                            className="[appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                          />
                        </div>
                      );
                    })()}
                    <div className="ml-auto text-sm font-medium text-content tabular-nums">
                      {formatCurrency(
                        calculateItemTotal(item),
                        getProduct(item.productId)?.currency ?? order.currency,
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="border-t border-[var(--color-border)] pt-4">
            <div className="flex justify-between items-center text-lg font-semibold text-content tabular-nums">
              <span>{t("orders.total")}:</span>
              <span>
                {hasMixedCurrencies
                  ? currencies.map((currency) => (
                      <span key={currency} className="block">
                        {formatCurrency(
                          items
                            .filter(
                              (item) =>
                                getProduct(item.productId)?.currency ===
                                currency,
                            )
                            .reduce(
                              (total, item) => total + calculateItemTotal(item),
                              0,
                            ),
                          currency,
                        )}
                      </span>
                    ))
                  : formatCurrency(
                      calculateTotal(),
                      currencies[0] ?? order.currency,
                    )}
              </span>
            </div>
          </div>

          <div className="flex space-x-3 pt-4">
            <Button
              type="submit"
              disabled={
                updateMutation.isPending ||
                hasMixedCurrencies ||
                productOptions.isHydrating ||
                !!productOptions.error
              }
              className="flex-1"
            >
              {updateMutation.isPending
                ? t("common.loading")
                : t("common.save")}
            </Button>
            <Button type="button" variant="secondary" onClick={onClose}>
              {t("common.cancel")}
            </Button>
          </div>
        </form>
    </Modal>
  );
};
