import { useCatalogMode } from "../products/useCatalogMode";
import { isServiceOrder } from "../products/item-kind";
import { useState } from"react";
import {
 Copy,
 Check,
 Mail,
 Phone,
 MapPin,
 User,
 Edit,
 CheckCircle,
 FileText,
 XCircle,
 Repeat,
} from"lucide-react";
import { formatCurrency, formatDate, type Order } from"../../lib/api";
import { Button } from"../ui/Button";
import { Modal } from"../ui/Modal";
import { OrderStatusBadge } from"./OrderStatusBadge";
import { useTranslation } from"../../hooks/useTranslation";
import { formatOrderNumber } from"../../lib/order-number";
import { canCreate } from"../../lib/document-types";
import { OrderDocuments } from"./OrderDocuments";
import { RepeatOrderDialog } from"./RepeatOrderDialog";

interface OrderDetailsProps {
 highlightNext?: boolean;
 confirming?: boolean;
 order: Order;
 onClose: () => void;
 onEdit?: (order: Order) => void;
 onConfirm?: (id: string) => void;
 onCancel?: (order: Order) => void;
 onGenerateReceipt?: (orderId: string) => void;
 onDownloadReceipt?: (receiptId: string) => void;
 onPrintReceipt?: (receiptId: string) => void;
 onShareReceipt?: (receiptId: string) => void;
}

/** The order's visible "More actions" button: where focus returns after a row click or the menu's View. */
const orderActionsButton = (orderId: string) =>
 Array.from(
 document.querySelectorAll<HTMLElement>(`[data-order-actions="${CSS.escape(orderId)}"]`),
 ).find((element) => element.offsetParent !== null);

export const OrderDetails = ({
 order,
 onClose,
 onEdit,
 highlightNext,
 confirming,
 onConfirm,
 onCancel,
 onGenerateReceipt,
 onDownloadReceipt,
 onPrintReceipt,
 onShareReceipt,
}: OrderDetailsProps) => {
 const { t } = useTranslation();
 const [idCopied, setIdCopied] = useState(false);
 const canRepeat = useCatalogMode() === "goods" || isServiceOrder(order);
 const [isRepeating, setIsRepeating] = useState(false);

 const copyOrderId = async () => {
 await navigator.clipboard.writeText(order.id);
 setIdCopied(true);
 setTimeout(() => setIdCopied(false), 2000);
 };

 // A voided waybill is final in the backend, so only "none" or "failed" may be generated.
 const canGenerateWaybill = !isServiceOrder(order) && canCreate(order,"waybill");

 // Initials for avatar
 const initials = order.recipient?.name
 ? order.recipient.name
 .split(/\s+/)
 .filter(Boolean)
 .map((w) => w[0])
 .slice(0, 2)
 .join("")
 .toUpperCase()
 :"?";

 return (
 <Modal
 isOpen
 onClose={onClose}
 title={`${t("orders.orderDetails")} ${formatOrderNumber(order)}`}
 size="xl"
 returnFocus={() => orderActionsButton(order.id)}
 >
 {/* ─── Header ─── */}
 <div className="flex flex-wrap items-center gap-x-3 gap-y-2 pb-4 mb-5 border-b border-[var(--color-border-light)]">
 <OrderStatusBadge order={order} />
 <div className="flex items-center gap-2 min-w-0">
 <span className="text-xs font-mono text-content-tertiary truncate">
 {order.id}
 </span>
 <button
 type="button"
 onClick={copyOrderId}
 className="p-0.5 rounded hover:bg-surface-alt transition-colors text-content-tertiary hover:text-content-secondary pointer-coarse:p-3"
 title={t("orders.copyId")}
 aria-label={t("orders.copyId")}
 >
 {idCopied ? (
 <Check className="w-3.5 h-3.5 text-success-base" />
 ) : (
 <Copy className="w-3.5 h-3.5" />
 )}
 </button>
 {idCopied && (
 <span role="status" className="text-xs text-success-base">
 {t("orders.idCopied")}
 </span>
 )}
 </div>
 </div>

 {/* ─── Body ─── */}
 <div>
 <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
 {/* ─── Left Column ─── */}
 <div className="space-y-6">
 {/* Order Information */}
 <section>
 <h3 className="text-[11px] font-semibold uppercase tracking-wider text-content-tertiary mb-3">
 {t("orders.orderInformation")}
 </h3>
 <div className="bg-surface-alt rounded-xl p-4 space-y-3">
 <div className="flex justify-between items-center">
 <span className="text-sm text-content-tertiary">
 {t("orders.date")}
 </span>
 <span className="text-sm font-medium text-content">
 {formatDate(order.created_at)}
 </span>
 </div>
 <div className="border-t border-[var(--color-border)]" />
 <div className="flex justify-between items-center">
 <span className="text-sm text-content-tertiary">
 {t("products.currency")}
 </span>
 <span className="text-sm font-medium font-mono text-content">
 {order.currency}
 </span>
 </div>
 </div>
 </section>

 {/* Customer */}
 <section>
 <h3 className="text-[11px] font-semibold uppercase tracking-wider text-content-tertiary mb-3">
 {t("orders.customer")}
 </h3>
 <div className="bg-surface-alt rounded-xl p-4">
 <div className="flex items-center gap-3 mb-3">
 <div className="w-10 h-10 rounded-full bg-primary-100 flex items-center justify-center flex-shrink-0">
 <span className="text-sm font-semibold text-primary-700">
 {initials}
 </span>
 </div>
 <div className="min-w-0">
 <div className="text-sm font-semibold text-content truncate">
 {order.recipient?.name ||"-"}
 </div>
 </div>
 </div>
 <div className="space-y-2 pl-[52px]">
 {order.recipient?.email && (
 <div className="flex items-center gap-2 text-sm text-content-tertiary">
 <Mail className="w-3.5 h-3.5 flex-shrink-0" />
 <span className="truncate">
 {order.recipient.email}
 </span>
 </div>
 )}
 {order.recipient?.phone && (
 <div className="flex items-center gap-2 text-sm text-content-tertiary">
 <Phone className="w-3.5 h-3.5 flex-shrink-0" />
 <span>{order.recipient.phone}</span>
 </div>
 )}
 {order.recipient?.address && (
 <div className="flex items-center gap-2 text-sm text-content-tertiary">
 <MapPin className="w-3.5 h-3.5 flex-shrink-0" />
 <span>{order.recipient.address}</span>
 </div>
 )}
 {!order.recipient?.email &&
 !order.recipient?.phone &&
 !order.recipient?.address && (
 <div className="flex items-center gap-2 text-sm text-content-tertiary">
 <User className="w-3.5 h-3.5 flex-shrink-0" />
 <span className="italic">{t("home.noContacts")}</span>
 </div>
 )}
 </div>
 </div>
 </section>
 </div>

 {/* ─── Right Column ─── */}
 <div className="space-y-6">
 {/* Items */}
 <section>
 <h3 className="text-[11px] font-semibold uppercase tracking-wider text-content-tertiary mb-3">
 {t("orders.items")} ({order.items.length})
 </h3>
 <div className="bg-surface-alt rounded-xl divide-y divide-[var(--color-border)]/60">
 {order.items.map((item) => (
 <div
 key={item.id}
 className="flex items-center justify-between px-4 py-3"
 >
 <div className="min-w-0 flex-1 mr-4">
 <div className="text-sm font-medium text-content truncate">
 {item.product_name}
 </div>
 <div className="text-xs tabular-nums text-content-tertiary mt-0.5">
 {formatCurrency(
 item.unit_price_cents,
 order.currency,
 )}
 {" × "}
 {item.qty}
 </div>
 </div>
 <span className="text-sm font-semibold tabular-nums text-content whitespace-nowrap">
 {formatCurrency(item.line_total_cents, order.currency)}
 </span>
 </div>
 ))}
 </div>
 </section>

 {/* Summary */}
 <section>
 <h3 className="text-[11px] font-semibold uppercase tracking-wider text-content-tertiary mb-3">
 {t("orders.summary")}
 </h3>
 <div className="bg-surface-alt rounded-xl p-4 space-y-3">
 <div className="flex justify-between items-center">
 <span className="text-sm text-content-tertiary">
 {t("orders.subtotal")}
 </span>
 <span className="text-sm tabular-nums text-content-secondary">
 {formatCurrency(order.subtotal_cents, order.currency)}
 </span>
 </div>
 <div className="border-t-2 border-[var(--color-border)]" />
 <div className="flex justify-between items-center">
 <span className="text-base font-semibold text-content">
 {t("orders.total")}
 </span>
 <span className="text-xl font-bold tabular-nums text-content">
 {formatCurrency(order.total_cents, order.currency)}
 </span>
 </div>
 </div>
 </section>
 </div>
 </div>
 {onDownloadReceipt && onPrintReceipt && onShareReceipt && (
 <OrderDocuments
 order={order}
 onDownload={onDownloadReceipt}
 onPrint={onPrintReceipt}
 onShare={onShareReceipt}
 />
 )}
 </div>

 {/* ─── Action Footer ─── */}
 <div className="-mx-6 -mb-4 mt-5 px-6 py-4 border-t border-[var(--color-border-light)] bg-surface-alt rounded-b-xl">
 <div className="flex items-center justify-end gap-2 flex-wrap">
 {/* Draft actions */}
 {order.status ==="draft" && !order.is_locked && (
 <>
 {onEdit && (
 <Button
 size="sm"
 variant="outline"
 onClick={() => {
 onClose();
 onEdit(order);
 }}
 >
 <Edit className="w-3.5 h-3.5 mr-1.5" />
 {t("orders.editOrder")}
 </Button>
 )}
 {onConfirm && (
 <Button
 size="sm"
 variant="success"
 disabled={confirming}
 className={highlightNext ? "ring-2 ring-accent-base ring-offset-2" : undefined}
 onClick={() => {
 // Keep the onboarding order open so Generate is reachable after confirmation.
 if (!highlightNext) onClose();
 onConfirm(order.id);
 }}
 >
 <CheckCircle className="w-3.5 h-3.5 mr-1.5" />
 {t("orders.confirmOrder")}
 </Button>
 )}
 </>
 )}

 {/* Confirmed — no receipt */}
 {order.status ==="confirmed" &&
 canGenerateWaybill &&
 onGenerateReceipt && (
 <Button
 size="sm"
 variant="primary"
 className={highlightNext ? "ring-2 ring-accent-base ring-offset-2" : undefined}
 onClick={() => {
 onClose();
 onGenerateReceipt(order.id);
 }}
 >
 <FileText className="w-3.5 h-3.5 mr-1.5" />
 {t("orders.generateReceipt")}
 </Button>
 )}

 {/* Confirmed — cancel action */}
 {order.status ==="confirmed" && onCancel && (
 <Button
 size="sm"
 variant="outline"
 onClick={() => {
 onClose();
 onCancel(order);
 }}
 className="text-warning-base border-[var(--color-warning-light)] hover:bg-[var(--color-warning-light)]"
 >
 <XCircle className="w-3.5 h-3.5 mr-1.5" />
 {t("orders.cancel")}
 </Button>
 )}

 {canRepeat && <Button size="sm" variant="outline" onClick={() => setIsRepeating(true)}>
 <Repeat className="w-3.5 h-3.5 mr-1.5" />
 {t("repeatOrder.menuItem")}
 </Button>}

 {/* Always show close */}
 <Button size="sm" variant="secondary" onClick={onClose}>
 {t("common.close")}
 </Button>
 </div>
 </div>
 {isRepeating && (
 <RepeatOrderDialog order={order} isOpen onClose={() => setIsRepeating(false)} />
 )}
 </Modal>
 );
};
