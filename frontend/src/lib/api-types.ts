/**
 * Bridge types: maps OpenAPI-generated schema types to frontend type names.
 * Generated types come from `yarn openapi:generate` (api-types.generated.ts).
 * Manual types below cover generics, auth, and computed fields that
 * the OpenAPI spec cannot represent.
 */
import type { components } from "./api-types.generated";

// ─── Entity types (from OpenAPI spec) ────────────────────────────────
export type Product = components["schemas"]["Product"] & {
  supplier_id?: string | null;
};
export type OrderItem = components["schemas"]["OrderItem"];
// Receipts nested under orders are entity rows whose private columns are
// select:false; they carry every projected field, so they share the wire type.
export type Order = Omit<components["schemas"]["Order"], "receipts"> & {
  receipts: Receipt[];
};
export type Receipt = components["schemas"]["ReceiptProjection"] & {
  /** The plan's retention limit removed the file: the record stays, with no PDF or public link. */
  purged?: boolean;
};

// Recipient & Supplier have server-computed fields not in the entity schema
export type Recipient = components["schemas"]["Recipient"] & {
  total_spent_cents?: number;
  order_count?: number;
};

export type Supplier = components["schemas"]["Supplier"] & {
  product_count?: number;
};

// ─── Dashboard types (from OpenAPI spec) ─────────────────────────────
export type DailyRevenue = components["schemas"]["DailyRevenueDto"];
export type OrderStatusSummary = components["schemas"]["OrderStatusSummaryDto"];
export type RevenueByProduct = components["schemas"]["RevenueByProductDto"];
export type RevenueByRecipient = components["schemas"]["RevenueByRecipientDto"];
export type TotalRevenue = components["schemas"]["TotalRevenueDto"];
export type TurnoverByProduct = components["schemas"]["TurnoverByProductDto"];
export type TurnoverByRecipient =
  components["schemas"]["TurnoverByRecipientDto"];
export type TotalTurnover = components["schemas"]["TotalTurnoverDto"];

// ─── Manual types (not in OpenAPI or use generics) ───────────────────
export interface PaginatedResponse<T> {
  data: T[];
  total: number;
  offset: number;
  limit: number;
}

export interface PaginationParams {
  limit?: number;
  offset?: number;
  search?: string;
  sortBy?: string;
  sortOrder?: "ASC" | "DESC";
}

/** Goods track stock; services never do. Frozen on each order line at creation. */
export type ProductKind = components["schemas"]["Product"]["kind"];

/** UI preference only (navigation, new-item defaults); converts no products. */
export type BusinessMode = ProductKind;

/** GET /products: `kind` filters server-side; omit it for the mixed catalog. */
export interface ProductListParams extends PaginationParams {
  kind?: ProductKind;
}

/** Aggregate worth of everything in stock — from GET /products/stock-value. */
export type InventoryValue = components["schemas"]["InventoryValueDto"];

export interface LoginRequest {
  email: string;
  password: string;
}

export interface PublicConfig {
  sentryDsn: string | null;
  cfBeaconToken: string | null;
  release: string | null;
  attributionEnabled: boolean;
}

export interface SignupAttribution {
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  utmContent?: string;
  utmTerm?: string;
  ref?: string;
  referrerOrigin?: string;
  landingPath?: string;
}

export interface RegisterRequest {
  attribution?: SignupAttribution;
  email: string;
  password: string;
  /** Language of the welcome email. */
  locale?: ApiLocale;
}

export type ApiLocale = "uk" | "ru" | "en";

export interface PasswordResetRequest {
  email: string;
  locale: ApiLocale;
}

export interface PasswordResetConfirmRequest {
  token: string;
  password: string;
}

export interface AuthResponse {
  access_token: string;
  refresh_token: string;
  user: {
    id: string;
    email: string;
  };
}

export interface ChangePasswordRequest {
  currentPassword: string;
  newPassword: string;
  confirmPassword: string;
}

/** Every other session is signed out; this pair keeps the calling one signed in. */
export interface ChangePasswordResponse extends AuthResponse {
  message: string;
}

export interface User {
  id: string;
  email: string;
}
