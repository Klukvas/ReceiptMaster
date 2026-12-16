// Shared browser + network harness for the e2e regression suite.
//
// The app is driven through its real routes; only the HTTP API and the receipt
// WebSocket are mocked, so the components, hooks and services under test are the
// production ones.

import { chromium, webkit } from "playwright";
import { Server as SocketIOServer } from "socket.io";
import { createServer } from "node:http";
import { COMPLETE_COMPANY, NUMBERING_TYPES, numberingSetting } from "./document-mocks.mjs";
import {
  PRODUCTS,
  RECIPIENTS,
  SUBSCRIPTION_STATUS,
  USER,
  paginated,
} from "./fixtures.mjs";

export const BASE_URL = process.env.E2E_BASE_URL || "http://127.0.0.1:5231";
export const WS_PORT = Number(process.env.E2E_WS_PORT || 4599);

const json = (route, body, status = 200) =>
  route.fulfill({
    status,
    contentType: "application/json",
    body: JSON.stringify(body),
  });

/**
 * Installs API mocks. `state.orders` is read on every request so a test can
 * change what the backend "returns" mid-run (e.g. after a receipt completes).
 */
export const installApiMocks = async (page, state, { signedIn = true } = {}) => {
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace("/api/v1", "");
    const method = route.request().method();

    state.requests.push(`${method} ${path}`);

    // A spec's own handlers go first; one that returns true has answered the request.
    for (const handler of state.handlers ?? []) {
      const request = { path, method, search: url.search, body: route.request().postData() ?? "" };
      if (await handler(route, request, json)) return;
    }

    if (path === "/auth/profile") return json(route, USER);
    if (path === "/subscription/status") return json(route, SUBSCRIPTION_STATUS);
    if (path === "/products") return json(route, paginated(PRODUCTS));
    if (path === "/recipients") return json(route, paginated(RECIPIENTS));
    if (path === "/orders") return json(route, paginated(state.orders));
    if (path === "/receipts") return json(route, paginated([]));
    if (path.startsWith("/receipts/orders/") && method === "POST") {
      state.generateRequests.push(path);
      return json(route, { id: "receipt-new", status: "processing" }, 202);
    }
    if (path.startsWith("/receipts/") && method === "GET") {
      const receiptId = path.slice("/receipts/".length);
      const receipt = state.receipts[receiptId];
      return receipt ? json(route, receipt) : json(route, {}, 404);
    }
    // The Documents tab also shows requisites, numbering and signature/stamp; a spec that does
    // not mock them gets a filled-in account rather than a load error.
    if (path === "/settings/company-info" && method === "GET")
      return json(route, { data: COMPLETE_COMPANY });
    if (path === "/settings/document-numbering" && method === "GET")
      return json(route, { types: NUMBERING_TYPES.map((type) => numberingSetting(type)) });
    if (path === "/settings/signoff" && method === "GET")
      return json(route, { signature: null, stamp: null });
    if (path.startsWith("/settings/")) return json(route, {});

    return json(route, {}, 404);
  });

  // The app boots i18n from localStorage; pin it so assertions are language-stable.
  await page.addInitScript((seedSession) => {
    if (seedSession) {
      localStorage.setItem("auth_token", "e2e-token");
      localStorage.setItem("refresh_token", "e2e-refresh");
    }
    localStorage.setItem("i18nextLng", "en");
  }, signedIn);
};

/** Real socket.io server on the namespace `useReceiptSocket` connects to. */
export const startReceiptSocketServer = async () => {
  const httpServer = createServer();
  const io = new SocketIOServer(httpServer, { cors: { origin: "*" } });
  const namespace = io.of("/receipts");
  const connections = [];
  namespace.on("connection", (socket) => connections.push(socket));

  await new Promise((resolve) => httpServer.listen(WS_PORT, "127.0.0.1", resolve));

  return {
    emit: (event, payload) => namespace.emit(event, payload),
    /** The token each connection handshake carried, oldest first. */
    handshakeTokens: () => connections.map((socket) => socket.handshake.auth?.token),
    /** Ends every live socket from the server side, as the API does for a revoked token. */
    disconnectAll: () => {
      for (const socket of namespace.sockets.values()) socket.disconnect(true);
    },
    waitForClient: async (timeoutMs = 10000) => {
      const deadline = Date.now() + timeoutMs;
      while (connections.length === 0) {
        if (Date.now() > deadline) throw new Error("No socket client connected");
        await new Promise((r) => setTimeout(r, 50));
      }
    },
    close: async () => {
      await io.close();
      await new Promise((resolve) => httpServer.close(resolve));
    },
  };
};

// E2E_BROWSER=webkit runs the suite in Safari's engine (`playwright install webkit` first).
const BROWSER_TYPES = { chromium, webkit };
const browserType = BROWSER_TYPES[process.env.E2E_BROWSER || "chromium"];
if (!browserType) {
  throw new Error(`E2E_BROWSER must be one of ${Object.keys(BROWSER_TYPES).join(", ")}`);
}

export const launchBrowser = () => browserType.launch(
  process.env.E2E_CHROME_PATH && browserType === chromium
    ? { executablePath: process.env.E2E_CHROME_PATH }
    : {},
);

export const withPage = async ({ viewport }, run) => {
  const browser = await launchBrowser();
  const context = await browser.newContext({
    viewport,
    deviceScaleFactor: 2,
    isMobile: viewport.width < 640,
    hasTouch: viewport.width < 640,
  });
  const page = await context.newPage();
  try {
    return await run(page);
  } finally {
    await context.close();
    await browser.close();
  }
};

export const createState = (orders = []) => ({
  orders,
  receipts: {},
  requests: [],
  generateRequests: [],
  handlers: [],
});

export const enableBilling = (page) =>
  page.route("**/src/providers/billing-enabled.ts*", (route) =>
    route.fulfill({
      contentType: "application/javascript",
      body: "export function resolveBillingEnabled() { return true; }",
    }),
  );
