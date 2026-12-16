// DOCUMENT_TYPE_META (frontend) mirrors DOCUMENT_TYPE_SPECS (backend). The
// facts the UI relies on — which orders may get the document, which seller
// requisites block it, which only warn — must not drift apart.

import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Results } from "./support/runner.mjs";
import { loadTsModule } from "./support/transpile.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const BACKEND = resolve(ROOT, "backend/src/modules/receipts/document-types.ts");
const FRONTEND = resolve(ROOT, "frontend/src/lib/document-types.ts");
const BACKEND_RETENTION = resolve(ROOT, "backend/src/modules/receipts/document-retention.ts");

// The backend file imports two enums at runtime; their values are all it needs.
const BACKEND_STUBS = {
  "../orders/entities/order.entity": { OrderStatus: { DRAFT: "draft", CONFIRMED: "confirmed" } },
  "./entities/receipt.entity": {
    DocumentType: {
      WAYBILL: "waybill",
      INVOICE: "invoice",
      ACT: "act",
      SALES_RECEIPT: "sales_receipt",
      PACKING_LIST: "packing_list",
      QUOTE: "quote",
      RETURN_NOTE: "return_note",
    },
  },
};
// The frontend file only uses lucide icons at runtime; any placeholder will do.
const FRONTEND_STUBS = {
  "lucide-react": {
    FileText: "i",
    Receipt: "i",
    ClipboardCheck: "i",
    ShoppingBag: "i",
    Package: "i",
    Handshake: "i",
    Undo2: "i",
  },
};

const sorted = (list) => JSON.stringify([...list].sort());

export const run = async () => {
  const results = new Results("document types parity");
  const backend = loadTsModule(BACKEND, BACKEND_STUBS);
  const specs = backend.DOCUMENT_TYPE_SPECS;
  const frontend = loadTsModule(FRONTEND, FRONTEND_STUBS);
  const meta = frontend.DOCUMENT_TYPE_META;
  const backendReissuable = backend.REISSUABLE_DOCUMENT_TYPES;
  results.check(
    "same set of reissuable types (voided, then issued again under a new number)",
    sorted(backendReissuable) === sorted(frontend.REISSUABLE_DOCUMENT_TYPES) &&
      backendReissuable.every((type) => type in specs),
    `${backendReissuable} vs ${frontend.REISSUABLE_DOCUMENT_TYPES}`,
  );

  // The create dialog falls back to a generic "may replace the oldest" warning when the retention
  // lookup fails; it must not warn for a type the backend never deletes.
  const { retentionAction } = loadTsModule(BACKEND_RETENTION, BACKEND_STUBS);
  const backendExempt = Object.keys(specs).filter((type) => retentionAction(type) === "purge");
  results.check(
    "same set of retention-exempt types (the cap removes only their file, never the record)",
    sorted(backendExempt) === sorted(frontend.RETENTION_EXEMPT_DOCUMENT_TYPES),
    `${backendExempt} vs ${frontend.RETENTION_EXEMPT_DOCUMENT_TYPES}`,
  );

  results.check(
    "same set of generatable types",
    sorted(Object.keys(specs)) === sorted(Object.keys(meta)),
    `${Object.keys(specs)} vs ${Object.keys(meta)}`,
  );

  const forms = { ...specs, waybill_primary: backend.PRIMARY_WAYBILL_SPEC };
  const entries = { ...meta, waybill_primary: frontend.PRIMARY_WAYBILL_META };
  for (const [type, spec] of Object.entries(forms)) {
    const entry = entries[type];
    results.check(`${type}: spec and frontend metadata exist`, Boolean(spec && entry));
    if (!spec || !entry) continue;
    results.check(
      `${type}: allowed order statuses`,
      sorted(spec.allowedOrderStatuses) === sorted(entry.allowedOrderStatuses),
      `${spec.allowedOrderStatuses} vs ${entry.allowedOrderStatuses}`,
    );
    results.check(
      `${type}: required seller requisites`,
      sorted(spec.requiredSeller) === sorted(entry.requiredSeller),
      `${spec.requiredSeller} vs ${entry.requiredSeller}`,
    );
    results.check(
      `${type}: VAT number required from a VAT payer`,
      spec.requiresVatIdForPayer === entry.requiresVatIdForPayer,
      `${spec.requiresVatIdForPayer} vs ${entry.requiresVatIdForPayer}`,
    );
    results.check(
      `${type}: soft warnings`,
      sorted(spec.warnings) === sorted(entry.warnings),
      `${spec.warnings} vs ${entry.warnings}`,
    );
    results.check(
      `${type}: several live documents per order`,
      (spec.multiplePerOrder ?? false) === (entry.multiplePerOrder ?? false),
      `${spec.multiplePerOrder} vs ${entry.multiplePerOrder}`,
    );
    results.check(
      `${type}: label key follows documentTypes.<type>`,
      entry.labelKey === `documentTypes.${type}`,
      entry.labelKey,
    );
  }

  return results;
};
