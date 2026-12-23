import { Link } from"react-router-dom";
import { clsx } from"clsx";
import { Crown } from"lucide-react";
import { useSubscription } from"../../hooks/useSubscription";
import { useTranslation } from "../../hooks/useTranslation";
import { planDisplayName } from "../../lib/plan-catalog";
import { isTrialActive, type PlanName } from "../../lib/subscriptionApi";

const PLAN_STYLES: Record<PlanName, { className: string }> = {
 free: {
 className:"bg-surface-alt text-content-secondary",
 },
 pro: {
 className:
"bg-[var(--color-accent-light)] text-accent-base",
 },
 business: {
 className:
"bg-purple-100 text-purple-700 dark:bg-purple-900/30 dark:text-purple-300",
 },
};

interface SidebarUserProps {
 email: string | undefined;
 isCollapsed: boolean;
 onClick?: () => void;
}

export const SidebarUser = ({
 email,
 isCollapsed,
 onClick,
}: SidebarUserProps) => {
 const initials = email?.[0]?.toUpperCase() ||"U";
 const { status } = useSubscription();
 const { t } = useTranslation();
 // While the status is unknown (loading or failed) no plan badge is shown: "Free" would be a guess.
 const plan = status?.plan;
 const planStyle = plan ? (PLAN_STYLES[plan] ?? PLAN_STYLES.free) : undefined;

 return (
 <div className={clsx("px-3 py-3", isCollapsed ?"px-2" :"")}>
 <Link
 to="/profile"
 onClick={onClick}
 className={clsx(
"flex items-center rounded-xl transition-all duration-150",
"bg-surface-alt hover:bg-surface-alt",
 isCollapsed ?"justify-center p-2" :"gap-3 p-2.5",
 )}
 >
 <div className="w-8 h-8 rounded-lg bg-primary-500/10 flex items-center justify-center text-sm font-semibold text-accent-base flex-shrink-0">
 {initials}
 </div>

 {!isCollapsed && (
 <div className="min-w-0 flex-1">
 <p
 className="text-sm font-medium text-content truncate"
 title={email}
 >
 {email}
 </p>
 <div className="flex items-center gap-1 mt-0.5">
 {plan && plan !=="free" && (
 <Crown className="h-3 w-3 flex-shrink-0 text-warning-base" />
 )}
 {planStyle && (
 <span
  className={clsx(
"text-[10px] font-medium px-1.5 py-0.5 rounded-md",
  planStyle.className,
  )}
  >
  {plan && planDisplayName(t, plan)}
  {isTrialActive(status) && ` · ${t("trial.badge")}`}
  </span>
 )}
 </div>
 </div>
 )}
 </Link>
 </div>
 );
};
