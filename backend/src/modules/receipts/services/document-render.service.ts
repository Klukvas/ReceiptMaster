import { HttpException, Injectable, Optional } from "@nestjs/common";
import { createHash } from "crypto";
import { DocumentType } from "../entities/receipt.entity";
import { Order, OrderStatus } from "../../orders/entities/order.entity";
import { DocumentConfig, DocumentDraft } from "../../settings/document-config";
import { DocumentAssetsService } from "../../settings/services/document-assets.service";
import { TemplateService, ReceiptTemplate } from "./template.service";
import {
  SignoffImages,
  buildDocumentRenderData,
  languageOf,
} from "./document-view";
import { SignoffSource } from "../../../common/services/signoff-image";
import { DocumentSignoffService } from "../../settings/services/document-signoff.service";
import { DOCUMENT_LABELS } from "../templates/translations/document-labels";
import {
  FULL_BRANDING,
  PlanBranding,
  withAttribution,
} from "../templates/attribution";
import {
  PlaywrightPdfGenerator,
  PdfOptions,
} from "./playwright-pdf-generator.service";
import {
  getTemplateCapabilities,
  getTemplateMetadata,
} from "../templates/metadata";
import {
  formatDocumentDate,
  formatDocumentMoney,
} from "../../../common/utils/document-formatting.util";
import { resolveReceiptTitle } from "../templates/translations/defaults";
import {
  buildFrozenDocument,
  DocumentContext,
  FrozenDocument,
} from "../frozen-document";
import { assertTemplateSupportsDocument } from "../document-template-support";

type OrderLineKind = { kind?: "goods" | "service" };

export type FrozenOrder = {
  id: string;
  currency: string;
  subtotal_cents: number;
  total_cents: number;
  created_at: string;
  recipient: { name: string; address?: string; email?: string; phone?: string };
  items: Array<
    OrderLineKind & {
      product_name: string;
      qty: number;
      unit_price_cents: number;
      line_total_cents: number;
    }
  >;
};
export type PublicProjection = {
  order: Omit<FrozenOrder, "subtotal_cents" | "total_cents" | "items"> & {
    subtotal_cents?: number;
    total_cents?: number;
    items: Array<{
      product_name: string;
      qty: number;
      unit_price_cents?: number;
      line_total_cents?: number;
    }>;
  };
  companyInfo: Record<string, string>;
  formatting: DocumentConfig["formatting"];
  documentLanguage: string;
  money: boolean;
};
export type RenderSnapshot = {
  config: DocumentConfig;
  order: FrozenOrder;
  capturedAt: string;
  templateRevision: number;
  options: PdfOptions;
  htmlHash: string;
  publicProjection: PublicProjection;
  sourceRevision: number;
  sourcePreset?: { id: string; revision: number };
  reconstructed?: boolean;
  /** Every typed document; a standard waybill snapshot has no such key. Never public. */
  document?: FrozenDocument;
  /**
   * Which signature/stamp images are embedded in the HTML. Ids and hashes only, never the
   * bytes; present only when the style prints them and at least one is set, so a document
   * without images keeps the snapshot it always had.
   */
  signoff?: SnapshotSignoff;
};
export type SnapshotSignoff = {
  signatureAssetId: string | null;
  stampAssetId: string | null;
  signatureSha256?: string;
  stampSha256?: string;
};

const sha256 = (bytes: Buffer) =>
  createHash("sha256").update(bytes).digest("hex");
const pngDataUri = (bytes: Buffer) =>
  `data:image/png;base64,${bytes.toString("base64")}`;

/** What the snapshot records about the images in `source`, if any. */
function snapshotSignoff(source: SignoffSource): SnapshotSignoff | undefined {
  const { signature, stamp } = source;
  if (!signature && !stamp) return undefined;
  return {
    signatureAssetId: signature?.assetId ?? null,
    stampAssetId: stamp?.assetId ?? null,
    ...(signature ? { signatureSha256: sha256(signature.bytes) } : {}),
    ...(stamp ? { stampSha256: sha256(stamp.bytes) } : {}),
  };
}

export function captureOrder(order: Order): FrozenOrder {
  return {
    id: order.id,
    currency: order.currency,
    subtotal_cents: order.subtotal_cents,
    total_cents: order.total_cents,
    created_at: new Date(order.created_at).toISOString(),
    recipient: {
      name: order.recipient.name,
      email: order.recipient.email || undefined,
      phone: order.recipient.phone || undefined,
      address: order.recipient.address || undefined,
    },
    items: order.items.map(
      (item: Order["items"][number] & OrderLineKind) => ({
        kind: item.kind ?? "goods",
        product_name: item.product_name,
        qty: item.qty,
        unit_price_cents: item.unit_price_cents,
        line_total_cents: item.line_total_cents,
      }),
    ),
  };
}
/**
 * What a prepared document printed from the order: lines, totals, recipient (all through
 * `captureOrder`) and the status that allows the type. Bookkeeping columns stay out:
 * `updated_at` and `is_locked` move when another document of the order is promoted (it
 * locks the order), which changes nothing printed and must not fail this generation.
 */
export function orderFingerprint(order: Order): string {
  const captured = captureOrder(order);
  return createHash("sha256")
    .update(
      JSON.stringify({
        ...captured,
        items: captured.items.map((item) => JSON.stringify(item)).sort(),
        status: order.status,
      }),
    )
    .digest("hex");
}
export const completePdfOptions = (templateId: string): PdfOptions => ({
  format: "A4",
  margin: { top: "20mm", bottom: "20mm", left: "15mm", right: "15mm" },
  printBackground: true,
  preferCSSPageSize: false,
  displayHeaderFooter: false,
  ...getTemplateMetadata(templateId)?.pdfOptions,
});
export function sampleOrder(userId: string): Order {
  return {
    id: "00000000-0000-4000-8000-000000000001",
    user_id: userId,
    status: OrderStatus.CONFIRMED,
    currency: "UAH",
    subtotal_cents: 205050,
    total_cents: 205050,
    created_at: new Date("2026-10-15T12:00:00Z"),
    recipient: {
      name: "Alex Morgan",
      email: "alex@example.com",
      phone: "+380501234567",
      address: "Kyiv, 01001",
    },
    items: [
      {
        product_name: "Website development",
        qty: 1,
        unit_price_cents: 150050,
        line_total_cents: 150050,
      },
      {
        product_name: "Design consultation",
        qty: 2,
        unit_price_cents: 27500,
        line_total_cents: 55000,
      },
    ],
  } as Order;
}
/** Previews rendering at once in this process; each holds a Chrome page. */
export const PREVIEW_GLOBAL_LIMIT = 2;
/**
 * One preview in flight per account, so a single tenant clicking fast cannot hold every
 * global slot and starve the others.
 */
export const PREVIEW_PER_USER_LIMIT = 1;

@Injectable()
export class DocumentRenderService {
  private previewCount = 0;
  private readonly previewsByUser = new Map<string, number>();
  constructor(
    private readonly templates: TemplateService,
    private readonly renderer: PlaywrightPdfGenerator,
    private readonly assets: DocumentAssetsService,
    @Optional() private readonly signoffs?: DocumentSignoffService,
  ) {}
  async prepare(
    userId: string,
    config: DocumentConfig,
    order: FrozenOrder,
    number: string,
    logo?: Buffer,
    document?: DocumentContext,
    signoffSource: SignoffSource = {},
    now: Date = new Date(),
    branding: PlanBranding = FULL_BRANDING,
  ) {
    await this.templates.ready;
    const caps = getTemplateCapabilities(config.templateId);
    // A style without a signature block ignores the account's images entirely, and so
    // does a plan without them: the stored images stay, they are just not printed.
    const signoff: SignoffSource =
      caps.signoff && branding.allowsSignoff ? signoffSource : {};
    const printedLogo = branding.allowsLogo ? logo : undefined;
    if (document)
      assertTemplateSupportsDocument(document.request, config.templateId);
    const visibleCompany = Object.fromEntries(
      Object.entries(config.company).map(([key, value]) => [
        key,
        caps.companyFields.includes(key) && config.visibility[key] !== false
          ? value
          : "",
      ]),
    ) as DocumentConfig["company"];
    const recipient: FrozenOrder["recipient"] = {
      name: order.recipient.name,
      ...Object.fromEntries(
        ["address", "email", "phone"].map((key) => [
          key,
          caps.recipientFields.includes(
            `recipient${key[0].toUpperCase()}${key.slice(1)}`,
          ) &&
          config.visibility[
            `recipient${key[0].toUpperCase()}${key.slice(1)}`
          ] !== false
            ? order.recipient[key]
            : undefined,
        ]),
      ),
    };
    const capturedAt = now.toISOString();
    const frozenDocument = document
      ? buildFrozenDocument(document, config, now)
      : undefined;
    // A typed document has a fixed heading; the user's custom title only applies to standard waybills.
    const title =
      frozenDocument?.title ||
      resolveReceiptTitle(
        config.title.mode === "custom" ? config.title.text : null,
        config.templateId,
        config.documentLanguage,
      );
    const money = (cents: number) =>
      formatDocumentMoney(cents, order.currency, config.formatting);
    const documentData = frozenDocument
      ? buildDocumentRenderData(frozenDocument, order, number, config, {
          ...(signoff.signature
            ? { signature: pngDataUri(signoff.signature.bytes) }
            : {}),
          ...(signoff.stamp ? { stamp: pngDataUri(signoff.stamp.bytes) } : {}),
        } satisfies SignoffImages)
      : undefined;
    const waybillSignoff =
      !frozenDocument && (signoff.signature || signoff.stamp)
        ? {
            ...(signoff.signature
              ? { signatureImage: pngDataUri(signoff.signature.bytes) }
              : {}),
            ...(signoff.stamp
              ? { stampImage: pngDataUri(signoff.stamp.bytes) }
              : {}),
            labels: {
              signature: DOCUMENT_LABELS[languageOf(config)].signature,
              stamp: DOCUMENT_LABELS[languageOf(config)].stamp,
            },
          }
        : undefined;
    const hidesPrices = documentData?.view.hidesItemPrices === true;
    const showsMoney = caps.money && !hidesPrices;
    const data = this.templates.prepareTemplateData(
      {
        ...order,
        created_at: new Date(order.created_at),
        recipient,
      } as unknown as Order,
      number,
      // The document blocks print the tax id, IBAN and SWIFT themselves.
      { ...visibleCompany, ...documentData?.headerCompany },
      Boolean(config.logo.visible && printedLogo),
      config.logo.visible && printedLogo
        ? `data:image/png;base64,${printedLogo.toString("base64")}`
        : undefined,
      title,
      config.documentLanguage,
      config.footerTitle,
      config.footerSubtitle,
      caps.accent ? config.primaryColor : undefined,
      caps.terms ? config.paymentTerms : undefined,
      caps.terms ? config.deliveryTerms : undefined,
      Boolean(frozenDocument) || config.title.mode === "custom",
      config.formatting,
    );
    // Automatic mode keeps the original template/shared print CSS geometry.
    // Corporate's original inline cap outranks the shared 120px rule.
    const logoStyle =
      config.logo.size === "auto"
        ? config.templateId === "corporate"
          ? "max-height:80px !important;"
          : ""
        : `width:${Math.min(config.logo.size, caps.logo.maxWidth)}px !important;max-width:${caps.logo.maxWidth}px !important;max-height:${caps.logo.maxHeight}px !important;object-fit:contain;`;
    const logoSlotStyle =
      config.logo.alignment === "auto"
        ? "display:contents"
        : `display:flex;justify-content:${{ left: "flex-start", center: "center", right: "flex-end" }[config.logo.alignment]};width:${caps.logo.maxWidth}px;max-width:100%;flex:0 1 ${caps.logo.maxWidth}px`;
    const templateHtml = await this.templates.renderTemplate(
      config.templateId as ReceiptTemplate,
      {
        ...data,
        logoStyle,
        logoSlotStyle,
        ...(waybillSignoff ? { signoff: waybillSignoff } : {}),
        ...(frozenDocument && documentData
          ? {
              documentTitle: frozenDocument.title,
              document: documentData.view,
              translations: {
                ...data.translations,
                ...documentData.translationOverrides,
              },
            }
          : {}),
        // Minimal's footer is only a rule when nothing fills it; on a typed document that
        // rule can fall alone onto an otherwise blank last page.
        footerHidden:
          Boolean(frozenDocument) &&
          ![
            data.footerTitle,
            data.footerSubtitle,
            data.companyIban,
            data.companyEmail,
            data.companyPhone,
            data.companyWebsite,
          ].some(Boolean),
        recipientEmail: recipient.email,
        recipientPhone: recipient.phone,
        recipientAddress: recipient.address,
        orderDate:
          documentData?.orderDate ??
          formatDocumentDate(
            order.created_at,
            config.documentLanguage,
            config.formatting,
          ),
        generatedAt: formatDocumentDate(
          capturedAt,
          config.documentLanguage,
          config.formatting,
        ),
        // A document without money never formats a price, so none can reach its HTML.
        items: order.items.map((item) => ({
          productName: item.product_name,
          itemUnit:
            frozenDocument?.type === DocumentType.INVOICE &&
            item.kind === "service"
              ? documentData?.view.labels.unitService
              : documentData?.view.itemUnit,
          qty: item.qty,
          unitPrice: hidesPrices ? "" : money(item.unit_price_cents),
          lineTotal: hidesPrices ? "" : money(item.line_total_cents),
        })),
        subtotal: hidesPrices ? "" : money(order.subtotal_cents),
        total: hidesPrices ? "" : money(order.total_cents),
      },
    );
    // Part of the frozen HTML and its hash: the document keeps the line it was issued with.
    const html = branding.hasAttribution
      ? withAttribution(
          templateHtml,
          config.documentLanguage,
          branding.toolDocument,
        )
      : templateHtml;
    const publicProjection: PublicProjection = {
      companyInfo: { ...visibleCompany, receiptTitle: title },
      order: {
        ...order,
        recipient,
        subtotal_cents: showsMoney ? order.subtotal_cents : undefined,
        total_cents: showsMoney ? order.total_cents : undefined,
        items: order.items.map((item) =>
          showsMoney
            ? {
                product_name: item.product_name,
                qty: item.qty,
                unit_price_cents: item.unit_price_cents,
                line_total_cents: item.line_total_cents,
              }
            : { product_name: item.product_name, qty: item.qty },
        ),
      },
      formatting: config.formatting,
      documentLanguage: config.documentLanguage,
      money: showsMoney,
    };
    const snapshot: RenderSnapshot = {
      config,
      order,
      capturedAt,
      templateRevision: caps.revision,
      options: completePdfOptions(config.templateId),
      htmlHash: createHash("sha256").update(html).digest("hex"),
      publicProjection,
      sourceRevision: 0,
      ...(frozenDocument ? { document: frozenDocument } : {}),
      ...(snapshotSignoff(signoff)
        ? { signoff: snapshotSignoff(signoff) }
        : {}),
    };
    return { html, snapshot };
  }
  async preview(
    userId: string,
    draft: DocumentDraft,
    order: Order,
    file?: Express.Multer.File,
    branding: PlanBranding = FULL_BRANDING,
  ): Promise<Buffer> {
    const userPreviews = this.previewsByUser.get(userId) ?? 0;
    if (
      this.previewCount >= PREVIEW_GLOBAL_LIMIT ||
      userPreviews >= PREVIEW_PER_USER_LIMIT
    )
      throw new HttpException("Preview busy; retry shortly", 429);
    this.previewCount++;
    this.previewsByUser.set(userId, userPreviews + 1);
    try {
      const logo = await this.assets.preview(userId, draft, file);
      const { html, snapshot } = await this.prepare(
        userId,
        draft.config,
        captureOrder(order),
        "PREVIEW-0001",
        logo,
        undefined,
        // The preview shows the stored images; a styles without a signature block drops them.
        getTemplateCapabilities(draft.config.templateId).signoff
          ? (await this.signoffs?.load(userId))?.source
          : undefined,
        undefined,
        branding,
      );
      return await this.renderer.generatePdf(html, snapshot.options);
    } finally {
      this.previewCount--;
      const remaining = (this.previewsByUser.get(userId) ?? 1) - 1;
      if (remaining > 0) this.previewsByUser.set(userId, remaining);
      else this.previewsByUser.delete(userId);
    }
  }
  async render(html: string, snapshot: RenderSnapshot): Promise<Buffer> {
    if (createHash("sha256").update(html).digest("hex") !== snapshot.htmlHash)
      throw new Error("Frozen HTML integrity check failed");
    return this.renderer.generatePdf(html, snapshot.options);
  }
}
