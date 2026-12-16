import {
  DocumentType,
  Receipt,
  ReceiptStatus,
} from "./entities/receipt.entity";
import { resolveGenerationForm } from "./waybill-form";

describe("waybill form", () => {
  const context = {
    orderId: "order",
    userId: "user",
    type: DocumentType.WAYBILL as const,
    snapshots: { internal: jest.fn() },
  };
  const failed = Object.assign(new Receipt(), {
    id: "receipt",
    status: ReceiptStatus.FAILED,
  });

  it("requests standard when generic details are omitted", async () => {
    const form = resolveGenerationForm(context);
    expect(form.request()).toBeUndefined();
    context.snapshots.internal.mockResolvedValueOnce({
      ...failed,
      pending_snapshot: { document: {} },
    });
    await expect(form.checkPrior(failed)).rejects.toMatchObject({
      errorCode: "WAYBILL_FORM_CONFLICT",
    });
  });

  it("keeps the primary selector out of the request details", async () => {
    const form = resolveGenerationForm({
      ...context,
      details: { form: "primary" },
    });
    expect(form.request()).toEqual({ type: DocumentType.WAYBILL, details: {} });
    context.snapshots.internal.mockResolvedValueOnce(failed);
    await expect(form.checkPrior(failed)).rejects.toMatchObject({
      errorCode: "WAYBILL_FORM_CONFLICT",
    });
  });

  it("honors a void between the slot lookup and the snapshot read", async () => {
    context.snapshots.internal.mockResolvedValueOnce({
      ...failed,
      status: ReceiptStatus.VOID,
      active_snapshot: { document: {} },
    });
    await expect(
      resolveGenerationForm(context).checkPrior(failed),
    ).rejects.toMatchObject({
      errorCode: "RECEIPT_ALREADY_EXISTS",
    });
  });

  it("creates standard on the legacy route and follows a frozen primary on retry", () => {
    const form = resolveGenerationForm({ ...context, source: "legacy" });
    expect(form.request()).toBeUndefined();
    const document = {
      buyer: { name: "Original buyer" },
      issueDate: "2025-11-12",
    };
    const previous = Object.assign(new Receipt(), {
      pending_snapshot: { document },
    });
    expect(form.request(previous)).toEqual({
      type: DocumentType.WAYBILL,
      details: {},
      carryOver: document,
    });
  });

  it("passes document details through for other types", () => {
    const details = { paymentTermDays: 7 };
    const form = resolveGenerationForm({
      ...context,
      type: DocumentType.INVOICE,
      details,
    });
    expect(form.request()).toEqual({ type: DocumentType.INVOICE, details });
  });
});
