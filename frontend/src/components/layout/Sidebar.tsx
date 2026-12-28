import { useLocation } from "react-router-dom";
import {
  Package,
  Users,
  ShoppingCart,
  Home,
  Settings,
  BarChart3,
  ChevronLeft,
  ChevronRight,
  X,
  Truck,
  FileText,
  type LucideIcon,
} from "lucide-react";
import { clsx } from "clsx";
import { useModeSync, useOnboardingStatus } from "../../hooks/useBusinessMode";
import { useAuth } from "../../hooks/useAuth";
import { useBodyScrollLock } from "../../hooks/useBodyScrollLock";
import { useDelayedFlag } from "../../hooks/useDelayedFlag";
import { Skeleton } from "../ui/Skeleton";
import { useFocusTrap } from "../../hooks/useFocusTrap";
import { useIsDesktop } from "../../hooks/useIsDesktop";
import { useTranslation } from "../../hooks/useTranslation";
import { SidebarGroup } from "./SidebarGroup";
import { SidebarItem } from "./SidebarItem";
import { SidebarUser } from "./SidebarUser";
import { SidebarFooter } from "./SidebarFooter";
import { usePlan } from "../../hooks/usePlan";
import { usePlanLockHint } from "../../hooks/usePlanLock";
import type { PlanFeature } from "../../lib/subscriptionApi";

interface SidebarProps {
  isOpen: boolean;
  isCollapsed: boolean;
  onToggle: () => void;
  onClose: () => void;
}

interface NavigationItem {
  nameKey: string;
  href: string;
  icon: LucideIcon;
  /** The page needs this plan feature; without it the item shows a lock. */
  feature?: PlanFeature;
}

const navigationGroups: { labelKey: string; items: NavigationItem[] }[] = [
  {
    labelKey: "navigation.groupMain",
    items: [
      { nameKey: "navigation.dashboard", href: "/dashboard", icon: Home },
      { nameKey: "navigation.orders", href: "/orders", icon: ShoppingCart },
      { nameKey: "navigation.documents", href: "/documents", icon: FileText },
      { nameKey: "navigation.recipients", href: "/recipients", icon: Users },
      { nameKey: "navigation.products", href: "/products", icon: Package },
      { nameKey: "navigation.suppliers", href: "/suppliers", icon: Truck },
    ],
  },
  {
    labelKey: "navigation.groupInsights",
    items: [
      {
        nameKey: "navigation.analytics",
        href: "/analytics",
        icon: BarChart3,
        feature: "analytics",
      },
    ],
  },
  {
    labelKey: "navigation.groupSystem",
    items: [
      { nameKey: "navigation.settings", href: "/settings", icon: Settings },
    ],
  },
];

export const Sidebar = ({
  isOpen,
  isCollapsed,
  onToggle,
  onClose,
}: SidebarProps) => {
  const location = useLocation();
  const { user, logout } = useAuth();
  const { t } = useTranslation();
  useModeSync();
  const { mode } = useOnboardingStatus(true);
  const showPlaceholder = useDelayedFlag(!mode, 200);
  const labelFor = (item: NavigationItem) => {
    if (mode === "service") {
      if (item.href === "/products")
        return t("navigation.services", "Services");
      if (item.href === "/recipients")
        return t("navigation.clients", "Clients");
    }
    return t(item.nameKey);
  };
  const isDesktop = useIsDesktop();
  const plan = usePlan();
  const analyticsLockHint = usePlanLockHint("analytics");
  // Below `lg` the sidebar is an off-canvas modal: out of the Tab order while closed,
  // focus-trapped with Escape/Back and a locked page while open.
  const isModalOpen = !isDesktop && isOpen;
  const isOffCanvas = !isDesktop && !isOpen;
  const sidebarRef = useFocusTrap<HTMLElement>(isModalOpen, onClose);
  useBodyScrollLock(isModalOpen);

  return (
    <>
      {/* Mobile overlay */}
      {isOpen && (
        <div
          className="lg:hidden fixed inset-0 z-40 backdrop-blur-sm bg-[var(--color-overlay)] transition-opacity duration-300 motion-reduce:transition-none"
          onClick={onClose}
          aria-hidden="true"
        />
      )}

      {/* Sidebar */}
      <aside
        ref={sidebarRef}
        id="app-sidebar"
        role={isModalOpen ? "dialog" : undefined}
        aria-modal={isModalOpen ? true : undefined}
        inert={isOffCanvas}
        tabIndex={isModalOpen ? -1 : undefined}
        className={clsx(
          "fixed top-0 bottom-0 left-0 z-50 h-dvh flex flex-col outline-none",
          "bg-elevated/80 backdrop-blur-xl",
          "border-r border-[var(--color-border)]",
          "transform transition-all duration-300 ease-in-out motion-reduce:transition-none",
          // Mobile slide
          isOpen ? "translate-x-0" : "-translate-x-full",
          "lg:translate-x-0",
          // Width
          isCollapsed ? "lg:w-[68px]" : "lg:w-[260px]",
          // Mobile always expanded
          "w-[280px]",
        )}
        aria-label={t("common.sidebar")}
      >
        {/* Header / Brand */}
        <div
          className={clsx(
            "flex-shrink-0 border-b border-[var(--color-border-light)]",
            "pt-[max(1rem,env(safe-area-inset-top))] pb-4",
            isCollapsed ? "px-3" : "px-4",
          )}
        >
          {isCollapsed ? (
            <div className="flex flex-col items-center gap-3">
              <span className="text-lg font-bold text-content tracking-tight">
                R
              </span>
              <button
                onClick={onToggle}
                className="hidden lg:flex p-1.5 rounded-md text-content-tertiary hover:text-content-secondary hover:bg-surface-alt transition-colors duration-150"
                title={t("common.expandSidebar")}
                aria-label={t("common.expandSidebar")}
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
          ) : (
            <div className="flex items-center justify-between">
              <div className="flex flex-col">
                <span className="text-lg font-semibold text-content tracking-tight">
                  receiptmaster
                </span>
                <span className="text-[11px] text-content-tertiary -mt-0.5">
                  receiptmaster.org
                </span>
              </div>
              <div className="flex items-center gap-1">
                <button
                  onClick={onToggle}
                  className="hidden lg:flex p-1.5 rounded-md text-content-tertiary hover:text-content-secondary hover:bg-surface-alt transition-colors duration-150"
                  title={t("common.collapseSidebar")}
                  aria-label={t("common.collapseSidebar")}
                >
                  <ChevronLeft className="h-4 w-4" />
                </button>
                <button
                  onClick={onClose}
                  className="lg:hidden p-1.5 pointer-coarse:p-3.5 rounded-md text-content-tertiary hover:text-content-secondary hover:bg-surface-alt transition-colors duration-150"
                  aria-label={t("common.closeSidebar")}
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
          )}
        </div>

        {/* User profile */}
        <SidebarUser
          email={user?.email}
          isCollapsed={isCollapsed}
          onClick={onClose}
        />

        {/* Navigation groups */}
        <nav
          aria-label={t("navigation.mainNavigation")}
          className={clsx(
            "flex-1 min-h-0 py-2",
            isCollapsed ? "" : "overflow-y-auto",
          )}
        >
          {showPlaceholder && (
            <div role="status" className="px-5 pt-6">
              <span className="sr-only">{t("common.loading")}</span>
              {Array.from({ length: 5 }, (_, index) => (
                <div key={index} className="flex h-10 items-center gap-3">
                  <Skeleton className="h-5 w-5 shrink-0 motion-reduce:animate-none" />
                  {!isCollapsed && (
                    <Skeleton className="h-4 w-2/3 motion-reduce:animate-none" />
                  )}
                </div>
              ))}
            </div>
          )}
          {mode &&
            navigationGroups.map((group) => (
              <SidebarGroup
                key={group.labelKey}
                label={t(group.labelKey)}
                isCollapsed={isCollapsed}
              >
                {group.items
                  .filter(
                    (item) => item.href !== "/suppliers" || mode === "goods",
                  )
                  .map((item) => (
                    <SidebarItem
                      key={item.href}
                      href={item.href}
                      icon={item.icon}
                      label={labelFor(item)}
                      isActive={location.pathname === item.href}
                      isCollapsed={isCollapsed}
                      onClick={onClose}
                      lockedHint={
                        item.feature && !plan.allows(item.feature)
                          ? analyticsLockHint
                          : undefined
                      }
                    />
                  ))}
              </SidebarGroup>
            ))}
        </nav>

        {/* Footer */}
        <SidebarFooter
          isCollapsed={isCollapsed}
          logoutLabel={t("auth.logout")}
          onLogout={logout}
        />
      </aside>
    </>
  );
};
