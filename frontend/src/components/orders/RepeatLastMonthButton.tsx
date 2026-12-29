import { useCatalogMode } from "../products/useCatalogMode";
import { isServiceOrder, type ItemKind } from "../products/item-kind";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Repeat } from "lucide-react";
import { ordersApi, type Order } from "../../lib/api";
import { documentToday } from "../../lib/document-clock";
import { useTranslation } from "../../hooks/useTranslation";
import { Button } from "../ui/Button";
import { RepeatOrderDialog } from "./RepeatOrderDialog";
import { newestRepeatable, previousMonthOf } from "./repeat-order";

/** Enough recent orders to find one that is not cancelled. */
const CANDIDATE_LIMIT = 20;

async function newestCandidate(
  mode: ItemKind,
  range?: { startDate: string; endDate: string },
) {
  // A page full of goods must not hide an older service order.
  let offset = 0;
  for (;;) {
    const { data } = await ordersApi.getAll({
      limit: CANDIDATE_LIMIT,
      sortBy: "created_at",
      sortOrder: "DESC",
      ...(offset && { offset }),
      ...range,
    });
    const orders = data.data ?? [];
    if (mode === "goods") return newestRepeatable(orders);
    const candidate = newestRepeatable(orders.filter(isServiceOrder));
    offset += orders.length;
    if (candidate || !orders.length || !(offset < data.total)) return candidate;
  }
}

/** The order to repeat: the newest one of last month, else the newest one at all. */
async function findRepeatSource(
  today: string,
  mode: ItemKind,
): Promise<Order | null> {
  const { from, to } = previousMonthOf(today);
  const lastMonth = await newestCandidate(mode, {
    startDate: from,
    endDate: to,
  });
  return lastMonth ?? (await newestCandidate(mode)) ?? null;
}

type RepeatLastMonthButtonProps = {
  className?: string;
  /** "tile" matches the dashboard's quick-action tiles: icon above the label. */
  appearance?: "inline" | "tile";
};

const ICON_CLASS = {
  inline: "mr-1.5 h-4 w-4",
  tile: "mb-1 h-6 w-6 shrink-0",
} as const;

/** The tile label is longer than its neighbours', so it wraps to two lines on phones and the
 * tighter gaps keep both lines inside the h-20 tile. */
const APPEARANCE_CLASS = {
  inline: "",
  tile: "gap-1 px-2 py-1 whitespace-normal text-center leading-tight",
} as const;

/**
 * "Repeat last month" on the Orders list and the dashboard: picks the order to copy and opens
 * the repeat dialog for it. Hidden until there is an order to repeat.
 */
export function RepeatLastMonthButton({
  className,
  appearance = "inline",
}: RepeatLastMonthButtonProps) {
  const { t } = useTranslation();
  const [isOpen, setIsOpen] = useState(false);
  // The default document zone is close enough to pick the order; the dialog then dates the
  // act period in the account's own zone.
  const today = documentToday(undefined);
  const mode = useCatalogMode();
  const source = useQuery({
    enabled: !!mode,
    queryKey: ["orders", "repeat-source", today, mode],
    queryFn: () => findRepeatSource(today, mode ?? "goods"),
    staleTime: 60_000,
  });

  if (!source.data) return null;
  return (
    <>
      <Button
        variant="outline"
        className={[className, APPEARANCE_CLASS[appearance]]
          .filter(Boolean)
          .join(" ")}
        onClick={() => setIsOpen(true)}
        data-testid="repeat-last-month"
      >
        <Repeat aria-hidden className={ICON_CLASS[appearance]} />
        {t("repeatOrder.lastMonthButton")}
      </Button>
      {isOpen && (
        <RepeatOrderDialog
          order={source.data}
          isOpen
          onClose={() => setIsOpen(false)}
        />
      )}
    </>
  );
}
