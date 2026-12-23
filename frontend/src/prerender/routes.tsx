import { LANDING_PATHS } from "../lib/landing-locale";
import { matchPath, Route } from "react-router-dom";
import { preloadablePage, type PreloadablePage } from "../lib/preloadable-page";
import { PrerenderedRoutePage } from "./PrerenderedRoutePage";
import {
  hub,
  suma,
  invoice,
  act,
  waybill,
  fop,
  receipt,
  quote,
  vat,
  tools,
} from "../lib/tools/tool-registry";

export const TOOL_PATHS = [hub.path, ...tools.map((tool) => tool.path)];

/** Ukrainian-only paid-traffic landing: its own canonical, no hreflang alternates. */
export const IT_FOP_PATH = "/uk/it-fop";

export const BLOG_LIST_PATH = "/blog";
export const BLOG_POST_PATH = "/blog/:slug";

interface PrerenderedRoute {
  readonly path: string;
  readonly page: PreloadablePage;
}

const home = preloadablePage(() =>
  import("../pages/HomePage").then((m) => ({ default: m.HomePage })),
);

const legalRoutes = [
  {
    path: "/terms",
    page: preloadablePage(() =>
      import("../pages/TermsPage").then((m) => ({ default: m.TermsPage })),
    ),
  },
  {
    path: "/privacy",
    page: preloadablePage(() =>
      import("../pages/PrivacyPage").then((m) => ({ default: m.PrivacyPage })),
    ),
  },
  {
    path: "/refund-policy",
    page: preloadablePage(() =>
      import("../pages/RefundPolicyPage").then((m) => ({
        default: m.RefundPolicyPage,
      })),
    ),
  },
  {
    path: "/cookie-policy",
    page: preloadablePage(() =>
      import("../pages/CookiePolicyPage").then((m) => ({
        default: m.CookiePolicyPage,
      })),
    ),
  },
] as const;
export const LEGAL_PATHS = legalRoutes.map(({ path }) => path);

/**
 * Routes the build also writes out as static HTML (`frontend/prerender.mjs`), so crawlers and
 * link previews that run no JavaScript still get the content.
 */
const prerenderedRoutes: readonly PrerenderedRoute[] = [
  ...LANDING_PATHS.map((path) => ({ path, page: home })),
  ...legalRoutes,
  {
    path: IT_FOP_PATH,
    page: preloadablePage(() => import("../pages/ItFopLandingPage")),
  },
  {
    path: hub.path,
    page: preloadablePage(() => import("../pages/tools/ToolsHubPage")),
  },
  {
    path: suma.path,
    page: preloadablePage(() => import("../pages/tools/AmountInWordsToolPage")),
  },
  {
    path: invoice.path,
    page: preloadablePage(() => import("../pages/tools/InvoiceToolPage")),
  },
  {
    path: act.path,
    page: preloadablePage(() => import("../pages/tools/ActToolPage")),
  },

  {
    path: waybill.path,
    page: preloadablePage(() => import("../pages/tools/WaybillToolPage")),
  },
  {
    path: fop.path,
    page: preloadablePage(() => import("../pages/tools/InvoiceFopToolPage")),
  },
  {
    path: receipt.path,
    page: preloadablePage(() => import("../pages/tools/SalesReceiptToolPage")),
  },
  {
    path: quote.path,
    page: preloadablePage(() => import("../pages/tools/QuoteToolPage")),
  },
  {
    path: vat.path,
    page: preloadablePage(() => import("../pages/tools/VatCalculatorToolPage")),
  },
  {
    path: BLOG_LIST_PATH,
    page: preloadablePage(() =>
      import("../pages/BlogListPage").then((m) => ({
        default: m.BlogListPage,
      })),
    ),
  },
  {
    path: BLOG_POST_PATH,
    page: preloadablePage(() =>
      import("../pages/BlogPostPage").then((m) => ({
        default: m.BlogPostPage,
      })),
    ),
  },
];

/** For `<Routes>`. The app and the build renderer mount the same elements, so they cannot drift. */
export const prerenderedRouteElements = prerenderedRoutes.map(
  ({ path, page }) => (
    <Route
      key={path}
      path={path}
      element={<PrerenderedRoutePage page={page} />}
    />
  ),
);

export const findPrerenderedRoute = (
  pathname: string,
): PrerenderedRoute | undefined =>
  prerenderedRoutes.find(({ path }) => matchPath(path, pathname) !== null);
