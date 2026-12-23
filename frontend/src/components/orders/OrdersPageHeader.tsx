import { Plus } from "lucide-react";
import { Button } from "../ui/Button";
import { useTranslation } from "../../hooks/useTranslation";
import { RepeatLastMonthButton } from "./RepeatLastMonthButton";

interface OrdersPageHeaderProps {
  onCreateOrder: () => void;
}

export const OrdersPageHeader = ({ onCreateOrder }: OrdersPageHeaderProps) => {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
      <div>
        <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-content">
          {t("orders.title")}
        </h1>
        <p className="mt-0.5 text-sm text-content-tertiary">
          {t("orders.subtitle")}
        </p>
      </div>
      {/* Create comes first in the source so the repeat button, which appears only after its
          lookup, lands below it on mobile instead of pushing it down; desktop puts it left. */}
      <div className="flex flex-col sm:flex-row gap-2">
        <Button
          onClick={onCreateOrder}
          className="w-full sm:w-auto border border-accent-base"
        >
          <Plus className="w-4 h-4 mr-1.5" />
          {t("orders.createOrder")}
        </Button>
        <RepeatLastMonthButton className="w-full sm:w-auto sm:order-first" />
      </div>
    </div>
  );
};
