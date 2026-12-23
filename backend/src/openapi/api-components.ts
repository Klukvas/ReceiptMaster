import { z } from "zod";
import type { SchemaObject } from "@nestjs/swagger/dist/interfaces/open-api-spec.interface";
import {
  documentConfigSchema,
  draftSchema,
  presetCreateSchema,
  presetUpdateSchema,
  revisionSchema,
  saveSchema,
  selectionSchema,
} from "../modules/settings/document-config";
import { settingsInput } from "../modules/settings/dto/settings-input";
import {
  documentGenerationSchema,
  previewSchema,
  regenerationSchema,
} from "../modules/receipts/document-schemas";
import {
  DocumentType,
  ReceiptStatus,
} from "../modules/receipts/entities/receipt.entity";
import { publicToolWireSchema } from "../modules/receipts/public-tools/tool-request.schema";
import { TEMPLATE_METADATA } from "../modules/receipts/templates/metadata";
import type { PlanFeature } from "../modules/subscription/config/plans.config";
import type { SharedSchemaName } from "./api-docs.decorators";
import { OpenApiSchema, zodComponents } from "./zod-openapi";

/**
 * Shared OpenAPI components. Request schemas are the exact Zod schemas the routes
 * validate with; response schemas describe what the controllers return.
 */
const data = <T extends z.ZodTypeAny>(schema: T) => z.object({ data: schema });

const configVersion = z.object({
  config: documentConfigSchema,
  revision: z.number().int().min(0),
});
const presetSummary = z.object({
  id: z.string().uuid(),
  name: z.string(),
  revision: z.number().int().min(1),
  updated_at: z.string().datetime(),
});
const preset = z.object({
  id: z.string().uuid(),
  name: z.string(),
  revision: z.number().int().min(1),
  config: documentConfigSchema,
});

/** Mirrors `receiptProjection()`; a unit test keeps the two in step. */
export const receiptProjectionSchema = z.object({
  id: z.string().uuid(),
  order_id: z.string().uuid(),
  document_type: z.nativeEnum(DocumentType),
  number: z.string(),
  pdf_url: z.string().nullable(),
  hash: z.string().nullable(),
  status: z.nativeEnum(ReceiptStatus),
  template_id: z.string().nullable(),
  template_version: z.number().int().nullable(),
  progress: z.number().int(),
  error_message: z.string().nullable(),
  created_at: z.string().datetime(),
  voided_at: z.string().datetime().nullable(),
  void_reason: z.string().nullable(),
  public_token: z.string().nullable(),
  active_revision: z.number().int(),
  replacement_status: z.enum(["processing", "failed"]).nullable(),
  replacement_error: z.string().nullable(),
  purged: z.boolean(),
});

/** Mirrors `issuedDocument()`: the projection plus the optional issue-time warnings. */
export const receiptIssueResultSchema = receiptProjectionSchema.extend({
  warnings: z
    .array(
      z.object({
        code: z.literal("SIGNOFF_UNAVAILABLE"),
        kinds: z.array(z.enum(["signature", "stamp"])).min(1),
        message: z.string(),
      }),
    )
    .optional()
    .describe(
      "Present only when something is missing from the issued document: SIGNOFF_UNAVAILABLE means the signature or stamp image set on the account could not be read, so the document was issued without it",
    ),
});

/** Mirrors `documentListItem()`: the projection plus the order the document belongs to. */
export const documentListItemSchema = receiptProjectionSchema.extend({
  order: z
    .object({
      id: z.string().uuid(),
      order_number: z.number().int(),
      status: z.enum(["draft", "confirmed", "cancelled"]),
      recipient_name: z.string().nullable(),
    })
    .nullable(),
});

export const numberingSettingSchema = z.object({
  documentType: z.nativeEnum(DocumentType),
  prefix: z.string().max(16),
  padding: z.number().int().min(1).max(9),
  includeYear: z.boolean(),
  resetEveryYear: z
    .boolean()
    .describe(
      "The counter restarts every calendar year; nextValue and minStart then describe the current year",
    ),
  nextValue: z.number().int().min(1),
  minStart: z.number().int().min(1),
  nextNumber: z.string(),
});

/** Documentation twin of `UpdateNumberingDto`; a unit test keeps the limits in step. */
export const numberingUpdateRequestSchema = z.object({
  prefix: z
    .string()
    .max(16)
    .describe(
      'Letters, digits and . _ - space; may not end with a digit or contain / \\ "',
    ),
  padding: z.number().int().min(1).max(9),
  includeYear: z.boolean(),
  resetEveryYear: z
    .boolean()
    .optional()
    .describe(
      "Restart the counter every calendar year (in the document time zone); requires includeYear. Omitted keeps the saved value (default false). A new year starts at the saved start number, or after the numbers already issued that year",
    ),
  startNumber: z
    .number()
    .int()
    .min(1)
    .max(2_000_000_000)
    .optional()
    .describe(
      "Raises the counter so the next number is this one; never lowers it",
    ),
});

export const signoffImageSchema = z.object({
  assetId: z.string().uuid(),
  width: z.number().int(),
  height: z.number().int(),
  bytes: z.number().int(),
  updatedAt: z.string().datetime(),
});

export const signoffStateSchema = z.object({
  signature: signoffImageSchema.nullable(),
  stamp: signoffImageSchema.nullable(),
});

const planName = z.enum(["free", "pro", "business"]);
const planFeatureNames = [
  "analytics",
  "profit",
  "csvExport",
  "logo",
  "signoff",
  "customNumbering",
  "autoReceipt",
  "suppliers",
  "stockInsights",
] as const satisfies readonly PlanFeature[];

/** Mirrors `PlanLimits`; a unit test parses every plan's limits with it. */
export const planLimitsSchema = z.object({
  maxProducts: z.number().int().nullable(),
  maxOrdersPerMonth: z.number().int().nullable(),
  maxRecipients: z.number().int().nullable(),
  allowedTemplateIds: z.array(z.string()).nullable(),
  allowedDocumentTypes: z
    .array(
      z.enum([
        "waybill",
        "invoice",
        "quote",
        "act",
        "sales_receipt",
        "packing_list",
        "return_note",
      ]),
    )
    .nullable(),
  documentsRetainedPerType: z.number().int().nullable(),
  maxPresets: z.number().int(),
  analyticsHistoryDays: z.number().int().nullable(),
  hasAttribution: z.boolean(),
  features: z.object(
    Object.fromEntries(
      planFeatureNames.map((name) => [name, z.boolean()]),
    ) as Record<(typeof planFeatureNames)[number], z.ZodBoolean>,
  ),
});

/** Mirrors `TrialStatus` in `subscription/trial/trial-state.ts`. */
export const trialStatusSchema = z
  .discriminatedUnion("status", [
    z.object({
      status: z.literal("active"),
      endsAt: z
        .string()
        .datetime()
        .describe("When the trial ends; the account is back on Free then"),
    }),
    z.object({ status: z.literal("available") }),
    z.object({ status: z.literal("unavailable") }),
  ])
  .nullable()
  .describe(
    "active: the own Start trial runs on this free account. available: never trialled and never paid, POST /subscription/trial would start it. unavailable: never trialled and never paid, but trials are switched off or the daily or this client's IP limit refuses a grant now. null: nothing to offer (paid plan, trial already used, or a paid subscription now or before)",
  );

/** Mirrors `SubscriptionStatus` in `subscription.service.ts`. */
export const subscriptionStatusSchema = z.object({
  plan: planName.describe(
    "The effective plan every check enforces: pro (Start) during the own trial",
  ),
  paidPlan: planName.describe(
    "The stored plan billing works from; free during the own trial",
  ),
  trial: trialStatusSchema,
  usage: z.object({
    productsCount: z.number().int(),
    ordersThisMonth: z.number().int(),
    recipientsCount: z.number().int(),
  }),
  limits: planLimitsSchema.describe("The effective plan's limits and features"),
  billingStatus: z
    .enum([
      "active",
      "trialing",
      "past_due",
      "scheduled_cancel",
      "paused",
      "canceled",
    ])
    .nullable(),
  currentPeriodEnd: z.string().datetime().nullable(),
  hasBillingSubscription: z.boolean(),
});

/** Documentation twin of `CheckoutDto`. */
export const checkoutRequestSchema = z.object({
  plan: z.enum(["pro", "business"]),
  discountCode: z
    .string()
    .regex(/^[A-Za-z0-9_.-]{1,64}$/)
    .optional()
    .describe(
      "Creem promo code; a code Creem refuses never blocks the checkout (see discountApplied)",
    ),
});

/** Components registered beside the named ones; their routes reference them by name. */
const BILLING_SCHEMAS = {
  SubscriptionStatus: subscriptionStatusSchema,
  CheckoutRequest: checkoutRequestSchema,
  CheckoutResponse: z.object({
    checkoutUrl: z.string().describe("https URL of the Creem-hosted checkout"),
    discountApplied: z
      .boolean()
      .describe(
        "true when Creem accepted discountCode; false when none was sent or Creem refused it and the checkout was created without it",
      ),
  }),
};

export const SHARED_SCHEMAS = {
  ...BILLING_SCHEMAS,
  ApiErrorResponse: z.object({
    error: z.union([z.string(), z.array(z.string())]),
    errorCode: z.string(),
    // DOCUMENT_REQUISITES_MISSING: what blocks generation, and what is only advisory.
    fields: z.array(z.string()).optional(),
    warnings: z.array(z.string()).optional(),
    // NUMBERING_START_TOO_LOW: the lowest start number that is still allowed.
    minStart: z.number().int().optional(),
    retryAfterSeconds: z.number().int().min(1).optional(),
    // INVOICE_DUE_DATE_BEFORE_ISSUE_DATE: the request key at fault and both dates (YYYY-MM-DD).
    field: z.string().optional(),
    dueDate: z.string().optional(),
    issueDate: z.string().optional(),
  }),
  MessageResponse: z.object({ message: z.string() }),
  DocumentConfig: documentConfigSchema,
  DocumentConfigOverrides: selectionSchema.innerType().shape.overrides.unwrap(),
  DocumentDraft: draftSchema,
  DocumentConfigSaveRequest: saveSchema,
  DocumentPresetCreateRequest: presetCreateSchema,
  DocumentPresetUpdateRequest: presetUpdateSchema,
  DocumentRevisionRequest: revisionSchema,
  DocumentSelectionRequest: selectionSchema,
  DocumentGenerationRequest: documentGenerationSchema,
  ReceiptRegenerationRequest: regenerationSchema,
  PublicToolDocumentRequest: publicToolWireSchema,
  DocumentPreviewRequest: previewSchema,
  DocumentConfigVersion: configVersion,
  DocumentConfigVersionResponse: data(configVersion),
  DocumentPresetSummary: presetSummary,
  DocumentPresetListResponse: data(z.array(presetSummary)),
  DocumentPreset: preset,
  DocumentPresetResponse: data(preset),
  DocumentPresetDeletedResponse: data(z.object({ deleted: z.literal(true) })),
  ReceiptProjection: receiptProjectionSchema,
  ReceiptIssueResult: receiptIssueResultSchema,
  DocumentListItem: documentListItemSchema,
  NumberingSetting: numberingSettingSchema,
  NumberingSettingsResponse: z.object({
    types: z.array(numberingSettingSchema),
  }),
  NumberingUpdateRequest: numberingUpdateRequestSchema,
  SignoffImage: signoffImageSchema,
  SignoffState: signoffStateSchema,
  ReceiptListResponse: z.object({
    data: z.array(documentListItemSchema),
    total: z.number().int(),
    offset: z.number().int(),
    limit: z.number().int(),
  }),
  // Documentation only: the handler reads `reason` without validating it, an omitted
  // reason leaves void_reason empty, and the column holds at most 500 characters.
  ReceiptVoidRequest: z.object({ reason: z.string().max(500).optional() }),
  ReceiptShareResponse: z.object({ token: z.string(), url: z.string() }),
  AutoReceiptRequest: settingsInput.autoReceipt,
  AutoReceiptResponse: data(z.object({ enabled: z.boolean() })),
  FooterUpdateRequest: settingsInput.footer,
  BillingConfigResponse: z.object({ billingEnabled: z.boolean() }),
  LogoUploadResponse: z.object({
    message: z.string(),
    filename: z.string(),
    originalName: z.string(),
    size: z.number().int(),
    url: z.string(),
    userId: z.string().uuid(),
  }),
} satisfies Record<SharedSchemaName, z.ZodTypeAny>;

/**
 * Checks the converter cannot derive: `templateId` is a lookup refine (documented as
 * the lookup's keys) and `primaryColor` is a case-insensitive regex (OpenAPI patterns
 * have no flags, so both cases are spelled out).
 */
export const PRIMARY_COLOR_PATTERN = "^#[0-9a-fA-F]{6}$";
export const SCHEMA_OVERRIDES: ReadonlyMap<z.ZodTypeAny, SchemaObject> =
  new Map<z.ZodTypeAny, SchemaObject>([
    [
      documentConfigSchema.shape.templateId,
      { type: "string", enum: Object.keys(TEMPLATE_METADATA) },
    ],
    [
      documentConfigSchema.shape.primaryColor,
      { type: "string", pattern: PRIMARY_COLOR_PATTERN },
    ],
  ]);

export function sharedComponents(): Record<string, OpenApiSchema> {
  return zodComponents(SHARED_SCHEMAS, SCHEMA_OVERRIDES);
}
