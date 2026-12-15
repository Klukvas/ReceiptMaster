import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { settingsApi, receiptsApi } from "../lib/api";

export function useFirstSteps(userId: string, orders: number | undefined) {
  const key = "rm.firstSteps.dismissed." + userId;
  const [dismissed, setDismissed] = useState(() => {
    try {
      return localStorage.getItem(key) === "1";
    } catch {
      return false;
    }
  });
  const company = useQuery({
    queryKey: ["companyInfo"],
    queryFn: async () => (await settingsApi.getCompanyInfo()).data.data,
    enabled: !dismissed,
  });
  const pdf = useQuery({
    queryKey: ["receipts", "generated", userId],
    queryFn: async () =>
      (await receiptsApi.getAll({ status: "generated", limit: 1 })).data.total,
    enabled: !dismissed,
  });
  const shared = useQuery({
    queryKey: ["receipts", "shared", userId],
    queryFn: async () =>
      (await receiptsApi.getAll({ shared: true, limit: 1 })).data.total,
    enabled: !dismissed,
  });
  const done = {
    company: !!company.data?.companyName?.trim(),
    order: !!orders,
    pdf: !!pdf.data,
    link: !!shared.data,
  };
  const hidden =
    dismissed ||
    !company.isSuccess ||
    !pdf.isSuccess ||
    !shared.isSuccess ||
    orders === undefined ||
    Object.values(done).every(Boolean);
  return {
    done,
    hidden,
    company: company.data,
    dismiss: () => {
      setDismissed(true);
      try {
        localStorage.setItem(key, "1");
      } catch {
        /* Dismiss for this visit. */
      }
    },
  };
}
