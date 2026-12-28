import { useQuery } from "@tanstack/react-query";
import { AlertTriangle } from "lucide-react";
import { Link } from "react-router-dom";
import { productsApi } from "../../lib/api";
import {
  LOW_STOCK_THRESHOLD,
  VERY_LOW_STOCK_THRESHOLD,
} from "../../lib/product-metrics";
import { Card } from "../ui/Card";
import { LowStockSkeleton } from "./DashboardSkeletons";
import { QueryErrorState } from "./QueryErrorState";
import { useTranslation } from "../../hooks/useTranslation";

const GOODS_COUNT = { limit: 1, kind: "goods" } as const;

const stockBadge = (qty: number) => {
  if (qty === 0) return "bg-[var(--color-danger-light)] text-danger-base";
  if (qty < VERY_LOW_STOCK_THRESHOLD) return "bg-[var(--color-warning-light)] text-warning-base";
  return "bg-[var(--color-warning-light)] text-warning-base";
};

export const LowStockWidget = () => {
  const { t } = useTranslation();

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["lowStockProducts"],
    // Same rule as the product badges: fewer units than the threshold.
    queryFn: () => productsApi.getLowStock(LOW_STOCK_THRESHOLD),
  });

  // "All well-stocked" is only true when there are products; a new account has none.
  const { data: countData, isLoading: countLoading } = useQuery({
    queryKey: ["products", "count", "goods"],
    queryFn: () => productsApi.getAll(GOODS_COUNT),
  });

  if (isLoading || countLoading) return <LowStockSkeleton />;

  const products = data?.data || [];
  const hasNoProducts = (countData?.data?.total ?? 1) === 0;

  return (
    <Card>
      <div className="flex items-center gap-2 mb-4">
        <AlertTriangle className="h-4 w-4 text-warning-base" />
        <h2 className="text-sm font-medium text-content-secondary">
          {t("dashboard.lowStock", "Low Stock")}
        </h2>
      </div>
      {isError ? (
        <QueryErrorState
          message={t("dashboard.widgetLoadError", "Could not load this section")}
          onRetry={() => void refetch()}
        />
      ) : products.length === 0 ? (
        <div className="text-center py-6 text-sm text-content-tertiary">
          {hasNoProducts ? (
            <>
              {t("dashboard.noProductsYet")}{" "}
              <Link
                to="/products?create=1"
                className="text-accent-base hover:underline"
              >
                {t("home.addProduct")}
              </Link>
            </>
          ) : (
            t("dashboard.allStocked", "All products are well-stocked")
          )}
        </div>
      ) : (
        <div className="space-y-2">
          {products.slice(0, 5).map((p) => (
            <div
              key={p.id}
              className="flex items-center justify-between py-2 px-3 rounded-lg bg-surface-alt"
            >
              <span className="text-sm font-medium text-content truncate mr-2">
                {p.name}
              </span>
              <span
                className={`text-xs font-semibold px-2 py-0.5 rounded-full whitespace-nowrap tabular-nums ${stockBadge(p.quantity)}`}
              >
                {p.quantity} {t("dashboard.pcs", "pcs")}
              </span>
            </div>
          ))}
          {products.length > 5 && (
            <Link
              to="/products"
              className="block text-center text-xs text-accent-base hover:underline pt-1 pointer-coarse:flex pointer-coarse:min-h-11 pointer-coarse:items-center pointer-coarse:justify-center pointer-coarse:pt-0"
            >
              {t("dashboard.viewAll", "View all")} ({products.length})
            </Link>
          )}
        </div>
      )}
    </Card>
  );
};
