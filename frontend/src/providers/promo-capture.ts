import { useEffect } from "react";
import { useLocation } from "react-router-dom";
import { savePromoCodeFromSearch } from "../lib/plan-intent";
import { isBillingAllowedOn } from "./billing-route";

/**
 * Keeps `?promo=CODE` from whatever page a visitor lands on (landing, blog, a tool, the app)
 * until the checkout sends it. The public share page is skipped like every billing concern.
 */
export const usePromoCapture = () => {
  const { pathname, search } = useLocation();
  useEffect(() => {
    if (isBillingAllowedOn(pathname)) savePromoCodeFromSearch(search);
  }, [pathname, search]);
};
