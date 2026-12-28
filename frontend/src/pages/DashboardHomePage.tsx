import { useState, useEffect } from "react";
import { invalidateOrderDependentQueries } from "../lib/order-queries";
import { formatOrderNumber } from "../lib/order-number";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Package,
  Users,
  ShoppingCart,
  Receipt,
  TrendingUp,
  DollarSign,
} from "lucide-react";
import { Link, useNavigate } from "react-router-dom";
import {
  productsApi,
  recipientsApi,
  ordersApi,
  receiptsApi,
  dashboardApi,
  formatCurrency,
  formatDateOnly,
} from "../lib/api";
import { Card } from "../components/ui/Card";
import { Skeleton } from "../components/ui/Skeleton";
import { useDelayedFlag } from "../hooks/useDelayedFlag";
import { Button } from "../components/ui/Button";
import {
  EntityStatCardSkeleton,
  FinancialStatCardSkeleton,
} from "../components/dashboard/DashboardSkeletons";
import {
  LatestListCard,
  LatestRow,
} from "../components/dashboard/LatestListCard";
import { useHasFailedQuery } from "../components/dashboard/useHasFailedQuery";
import { StatCard } from "../components/dashboard/StatCard";
import { RevenueSparkline } from "../components/dashboard/RevenueSparkline";
import { ProfitStatus } from "../components/dashboard/ProfitStatus";
import { formatProfit } from "../lib/profit";
import { OrderStatusSummary } from "../components/dashboard/OrderStatusSummary";
import { LowStockWidget } from "../components/dashboard/LowStockWidget";
import { FirstStepsChecklist } from "../components/dashboard/FirstStepsChecklist";
import { RepeatLastMonthButton } from "../components/orders/RepeatLastMonthButton";
import { OnboardingModal } from "../components/onboarding/OnboardingModal";
import { useTranslation } from "../hooks/useTranslation";
import { announceModeChange, useOnboardingStatus } from "../hooks/useBusinessMode";
import { useAuth } from "../hooks/useAuth";
import { usePlan } from "../hooks/usePlan";
import { PlanLockTile } from "../components/subscription/PlanLock";

const WIDGET_QUERY_ROOTS = ["lowStockProducts", "orderStatusSummary", "dailyRevenue"] as const;

const UNKNOWN_VALUE = "—";
const LATEST_GOODS = { limit: 5, kind: "goods" } as const;

// Dialog cleanup pops its history marker asynchronously. Replacing the marker
// before that pop lands would take the user straight back to /dashboard.
function ServiceRedirect({ draftOrderId }: { draftOrderId?: string }) {
  const navigate = useNavigate();
  useEffect(() => {
    const destination = draftOrderId ? "/orders?view=" + draftOrderId : "/orders";
    const redirect = () => navigate(destination, { replace: true });
    if (!window.history.state?.backClosesDialog) {
      redirect();
      return;
    }
    const timer = window.setTimeout(redirect, 500);
    const afterPop = () => {
      window.clearTimeout(timer);
      redirect();
    };
    window.addEventListener("popstate", afterPop, { once: true });
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("popstate", afterPop);
    };
  }, [draftOrderId, navigate]);
  return null;
}

export function DashboardHomePage() {
  const { user } = useAuth();
  const { mode, completed, isFetching, refetch } = useOnboardingStatus(true);
  const { t } = useTranslation();
  // A tab may enter the dashboard during a refresh triggered by another tab.
  // Wait on entry only. Later focus refreshes must leave an open wizard intact.
  const [entering, setEntering] = useState(isFetching);
  if (entering && !isFetching) setEntering(false);
  const [draftId, setDraftId] = useState<string>();
  const [wizard, setWizard] = useState<"waiting" | "open" | "closed">("waiting");
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  // Latch the wizard for this visit. A status refresh can report completion
  // while issuance, retries or the result screen still need the same instance.
  const shouldOpen = !entering && wizard === "waiting" && completed === false;
  if (shouldOpen) setWizard("open");

  useEffect(() => {
    if (wizard !== "open") return;
    // Escape, Back, X and failed Skip dismiss the portal privately, without
    // calling onComplete. Watch actual removal, never an attempted close.
    const selector = 'body > div > [role="dialog"][aria-modal="true"]';
    if (!document.querySelector(selector)) return;
    const observer = new MutationObserver(() => {
      if (!document.querySelector(selector)) setWizard("closed");
    });
    observer.observe(document.body, { childList: true });
    return () => observer.disconnect();
  }, [wizard]);

  const handleOnboardingComplete = ({ draftOrderId }: { draftOrderId?: string }) => {
    setWizard("closed");
    if (user) announceModeChange(user.id);
    for (const queryKey of [
      ["onboarding-status"],
      ["companyInfo"],
      ["products"],
      ["recipients"],
      ["subscription", "status"],
      ["settings"],
    ]) {
      void queryClient.invalidateQueries({ queryKey });
    }
    if (draftOrderId) {
      void invalidateOrderDependentQueries(queryClient);
      if (mode === "service") setDraftId(draftOrderId);
      else navigate("/orders?view=" + draftOrderId);
    }
  };

  const showWizard = wizard === "open" || shouldOpen;
  const missingCompletion =
    mode === "service" && typeof completed !== "boolean" && !showWizard;
  const waiting = entering || !mode || (missingCompletion && isFetching);
  const showPlaceholder = useDelayedFlag(waiting, 200);
  if (waiting) {
    if (!showPlaceholder) return null;
    return (
      <Card role="status" className="space-y-4">
        <p className="text-sm text-content-secondary">{t("common.loading")}</p>
        <Skeleton className="h-8 w-40 motion-reduce:animate-none" />
        <Skeleton className="h-32 w-full motion-reduce:animate-none" />
      </Card>
    );
  }
  if (missingCompletion) {
    return (
      <div role="alert" className="flex items-center gap-3">
        {t("common.loadError")}
        <Button variant="outline" onClick={() => void refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }
  if (mode === "service" && !showWizard)
    return <ServiceRedirect draftOrderId={draftId} />;

  return (
    <>
      {mode === "goods" && <ShopDashboard />}
      <OnboardingModal open={showWizard} onComplete={handleOnboardingComplete} />
    </>
  );
}

const ShopDashboard = () => {
  const { t } = useTranslation();
  const { user } = useAuth();
  const queryClient = useQueryClient();
  // Without analytics the plan shows this month's turnover and the order summary only; the
  // other dashboard endpoints answer 402, so they are not asked (nor before the plan is known).
  const plan = usePlan();
  const hasAnalytics = plan.allows("analytics");
  const hasProfit = hasAnalytics && plan.allows("profit");
  const hasStockInsights = hasAnalytics && plan.allows("stockInsights");

  const { data: productsData, isLoading: productsLoading, isError: productsDataFailed, refetch: refetchProducts } = useQuery({
    queryKey: ["products", "dashboard", "goods"],
    queryFn: () => productsApi.getAll(LATEST_GOODS),
  });

  const { data: recipientsData, isLoading: recipientsLoading, isError: recipientsDataFailed, refetch: refetchRecipients } = useQuery({
    queryKey: ["recipients"],
    queryFn: () => recipientsApi.getAll({ limit: 5 }),
  });

  const { data: ordersData, isLoading: ordersLoading, isError: ordersDataFailed, refetch: refetchOrders } = useQuery({
    queryKey: ["orders"],
    queryFn: () => ordersApi.getAll({ limit: 5 }),
  });

  const { data: receiptsData, isLoading: receiptsLoading, isError: receiptsDataFailed } = useQuery({
    queryKey: ["receipts", "dashboard"],
    queryFn: () => receiptsApi.getAll({ limit: 5 }),
  });

  const { data: totalRevenue, isLoading: revenueLoading, isError: totalRevenueFailed } = useQuery({
    queryKey: ["totalRevenue"],
    queryFn: () => dashboardApi.getTotalRevenue(),
    enabled: plan.isSettled && hasProfit,
  });

  const { data: totalTurnover, isLoading: turnoverLoading, isError: totalTurnoverFailed } = useQuery({
    queryKey: ["totalTurnover"],
    queryFn: () => dashboardApi.getTotalTurnover(),
  });

  // The widgets own their queries; the banner still has to cover them.
  const hasWidgetFailed = useHasFailedQuery(WIDGET_QUERY_ROOTS);

  const hasLoadError =
    hasWidgetFailed ||
    productsDataFailed ||
    recipientsDataFailed ||
    ordersDataFailed ||
    receiptsDataFailed ||
    totalRevenueFailed ||
    totalTurnoverFailed;

  const retryFailedQueries = () =>
    queryClient.refetchQueries({
      predicate: (query) => query.state.status === "error",
    });

  const statsLoading =
    productsLoading || recipientsLoading || ordersLoading || receiptsLoading;

  const stats = [
    {
      name: t("navigation.products"),
      value: productsDataFailed ? UNKNOWN_VALUE : productsData?.data?.total || 0,
      icon: Package,
      href: "/products",
      color: "text-accent-base",
      bgColor: "bg-[var(--color-accent-light)]",
    },
    {
      name: t("navigation.recipients"),
      value: recipientsDataFailed ? UNKNOWN_VALUE : recipientsData?.data?.total || 0,
      icon: Users,
      href: "/recipients",
      color: "text-success-base",
      bgColor: "bg-[var(--color-success-light)]",
    },
    {
      name: t("navigation.orders"),
      value: ordersDataFailed ? UNKNOWN_VALUE : ordersData?.data?.total || 0,
      icon: ShoppingCart,
      href: "/orders",
      color: "text-purple-600 dark:text-purple-400",
      bgColor: "bg-purple-100 dark:bg-purple-900/30",
    },
    {
      name: t("home.receipts"),
      value: receiptsDataFailed ? UNKNOWN_VALUE : receiptsData?.data?.total || 0,
      icon: Receipt,
      href: "/orders",
      color: "text-warning-base",
      bgColor: "bg-[var(--color-warning-light)]",
    },
  ];

  return (
    <div className="space-y-8">
      {/* Welcome banner */}
      <div className="bg-gradient-to-r from-accent-base to-indigo-400 dark:to-indigo-300 rounded-lg p-6 text-white">
        <h1 className="text-2xl sm:text-3xl font-bold tracking-tight mb-2">
          {t("home.welcome")}, {user?.email?.split("@")[0]}!
        </h1>
        <p className="text-white/80 text-lg">{t("home.subtitle")}</p>
      </div>

      {user && <FirstStepsChecklist key={user.id} userId={user.id} orders={ordersData?.data.total} />}
      {hasLoadError && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-danger-base bg-[var(--color-danger-light)] px-4 py-3 text-sm text-danger-base"
        >
          <span>{t("home.loadError")}</span>
          <button
            type="button"
            onClick={retryFailedQueries}
            className="font-medium underline hover:no-underline text-left pointer-coarse:min-h-11 pointer-coarse:min-w-11"
          >
            {t("common.retry")}
          </button>
        </div>
      )}

      {/* Entity count cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-6">
        {statsLoading
          ? Array.from({ length: 4 }).map((_, i) => (
              <EntityStatCardSkeleton key={i} />
            ))
          : stats.map((stat) => <StatCard key={stat.name} {...stat} />)}
      </div>

      {/* Financial summary */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {revenueLoading || turnoverLoading ? (
          <>
            <FinancialStatCardSkeleton />
            <FinancialStatCardSkeleton />
          </>
        ) : (
          <>
            {!hasProfit ? (
              <PlanLockTile
                reason="profit"
                testId="home-profit-lock"
                icon={<DollarSign aria-hidden className="h-4 w-4 text-success-base" />}
                title={t("home.totalRevenue")}
                description={t("home.locked.profit")}
              />
            ) : (
            <StatCard
              name={t("home.totalRevenue")}
              value={
                totalRevenueFailed
                  ? UNKNOWN_VALUE
                  : totalRevenue?.data
                    ? formatProfit(
                        totalRevenue.data.total_revenue_cents,
                        totalRevenue.data.currency,
                      )
                    : formatCurrency(0)
              }
              description={t("home.revenueDescription")}
              footer={
                totalRevenue?.data && (
                  <ProfitStatus
                    profit={totalRevenue.data.total_revenue_cents}
                    completeness={totalRevenue.data}
                    currency={totalRevenue.data.currency}
                  />
                )
              }
              icon={DollarSign}
              color="text-success-base"
              bgColor="bg-[var(--color-success-light)]"
            />
            )}
            <StatCard
              name={t(hasAnalytics ? "home.totalTurnover" : "home.turnoverThisMonth")}
              value={
                totalTurnoverFailed
                  ? UNKNOWN_VALUE
                  : formatCurrency(
                      totalTurnover?.data?.total_turnover_cents || 0,
                      totalTurnover?.data?.currency,
                    )
              }
              description={t(
                hasAnalytics
                  ? "home.turnoverDescription"
                  : "home.turnoverThisMonthDescription",
              )}
              icon={TrendingUp}
              color="text-accent-base"
              bgColor="bg-[var(--color-accent-light)]"
            />
          </>
        )}
      </div>

      {/* Charts row: sparkline + order status donut */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2">
          {!hasAnalytics ? (
            <PlanLockTile
              reason="analytics"
              testId="home-sparkline-lock"
              className="h-full"
              icon={<TrendingUp aria-hidden className="h-4 w-4 text-accent-base" />}
              title={t("home.locked.sparklineTitle")}
              description={t("home.locked.sparkline")}
            />
          ) : (
            plan.isSettled && (
              <RevenueSparkline
                currency={
                  totalRevenue?.data?.currency ?? totalTurnover?.data?.currency
                }
              />
            )
          )}
        </div>
        <OrderStatusSummary />
      </div>

      {/* Low stock widget */}
      {!hasStockInsights ? (
        <PlanLockTile
          reason={hasAnalytics ? "stockInsights" : "analytics"}
          testId="home-low-stock-lock"
          icon={<Package aria-hidden className="h-4 w-4 text-warning-base" />}
          title={t("home.locked.lowStockTitle")}
          description={t("home.locked.lowStock")}
        />
      ) : (
        plan.isSettled && <LowStockWidget />
      )}

      {/* Latest data */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <LatestListCard
          title={t("home.latestProducts")}
          isLoading={productsLoading}
          isError={productsDataFailed}
          onRetry={() => void refetchProducts()}
          rows={(productsData?.data?.data ?? []).map((product) => (
            <LatestRow key={product.id}>
              <div className="min-w-0">
                <p className="font-medium text-content">{product.name}</p>
                <p className="text-sm text-content-tertiary tabular-nums">
                  {formatCurrency(product.sale_price_cents, product.currency)}
                </p>
              </div>
              <div className="shrink-0 whitespace-nowrap text-sm text-content-tertiary tabular-nums">
                {product.quantity} {t("orders.pieces", "pcs")}
              </div>
            </LatestRow>
          ))}
          emptyIcon={Package}
          emptyMessage={t("home.noProducts", "No products yet")}
          emptyAction={{ label: t("home.addFirstProduct"), to: "/products" }}
          viewAll={{ label: t("home.viewAllProducts"), to: "/products" }}
        />

        <LatestListCard
          title={t("home.latestRecipients")}
          isLoading={recipientsLoading}
          isError={recipientsDataFailed}
          onRetry={() => void refetchRecipients()}
          rows={(recipientsData?.data?.data ?? []).map((recipient) => (
            <LatestRow key={recipient.id}>
              <div className="min-w-0">
                <p className="font-medium text-content">{recipient.name}</p>
                <p className="text-sm text-content-tertiary">{recipient.email}</p>
              </div>
              <div className="shrink-0 whitespace-nowrap text-sm text-content-tertiary tabular-nums">
                {recipient.phone}
              </div>
            </LatestRow>
          ))}
          emptyIcon={Users}
          emptyMessage={t("home.noRecipients", "No recipients yet")}
          emptyAction={{ label: t("home.addFirstRecipient"), to: "/recipients" }}
          viewAll={{ label: t("home.viewAllRecipients"), to: "/recipients" }}
        />
      </div>

      <LatestListCard
        title={t("home.latestOrders")}
        isLoading={ordersLoading}
        isError={ordersDataFailed}
        onRetry={() => void refetchOrders()}
        rows={(ordersData?.data?.data ?? []).map((order) => (
          <LatestRow key={order.id}>
            <div className="min-w-0">
              <p className="font-medium text-content">
                {t("home.order", "Order")} {formatOrderNumber(order)}
              </p>
              <p className="text-sm text-content-tertiary tabular-nums">
                {formatDateOnly(order.created_at)}
              </p>
            </div>
            <div className="shrink-0 text-right">
              <p className="font-medium text-content tabular-nums">
                {formatCurrency(order.total_cents, order.currency)}
              </p>
              <p className="text-sm text-content-tertiary">
                {t(`orders.${order.status}`, order.status)}
              </p>
            </div>
          </LatestRow>
        ))}
        emptyIcon={ShoppingCart}
        emptyMessage={t("home.noOrders", "No orders yet")}
        emptyAction={{ label: t("home.createFirstOrder"), to: "/orders" }}
        viewAll={{ label: t("home.viewAllOrders"), to: "/orders" }}
      />

      {/* Quick actions */}
      <Card title={t("home.quickActions")}>
        {/* Five columns on desktop only while the repeat tile is in the grid, so it joins the
            row instead of sitting alone in a fifth one; the row height does not change. */}
        <div className="grid grid-cols-2 lg:grid-cols-4 lg:has-[[data-testid=repeat-last-month]]:grid-cols-5 gap-3 sm:gap-4">
          <Link to="/products?create=1">
            <Button
              variant="outline"
              className="w-full h-20 flex flex-col items-center justify-center"
            >
              <Package className="h-6 w-6 mb-2" />
              {t("home.addProduct")}
            </Button>
          </Link>
          <Link to="/recipients?create=1">
            <Button
              variant="outline"
              className="w-full h-20 flex flex-col items-center justify-center"
            >
              <Users className="h-6 w-6 mb-2" />
              {t("home.addRecipient")}
            </Button>
          </Link>
          <Link to="/orders?create=1">
            <Button
              variant="outline"
              className="w-full h-20 flex flex-col items-center justify-center"
            >
              <ShoppingCart className="h-6 w-6 mb-2" />
              {t("home.createOrder")}
            </Button>
          </Link>
          <Link to="/analytics">
            <Button
              variant="outline"
              className="w-full h-20 flex flex-col items-center justify-center"
            >
              <TrendingUp className="h-6 w-6 mb-2" />
              {t("navigation.analytics")}
            </Button>
          </Link>
          {/* Shown once there is an order to copy: last month's, else the newest. Last in the
              grid, so its late arrival moves no tile above it. */}
          <RepeatLastMonthButton
            appearance="tile"
            className="w-full h-20 flex flex-col items-center justify-center"
          />
        </div>
      </Card>
    </div>
  );
};
