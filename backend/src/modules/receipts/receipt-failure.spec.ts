import { Logger } from "@nestjs/common";
import { DataSource } from "typeorm";
import {
  DocumentType,
  Receipt,
  ReceiptStatus,
} from "./entities/receipt.entity";
import {
  registerReceiptAlerts,
  updateReceiptOnFailure,
} from "./receipt-failure";
import { ReceiptOutboxService } from "./receipt-outbox.service";

jest.mock("playwright", () => ({ chromium: {} }));
jest.mock("@react-pdf/renderer", () => ({
  Font: { register: jest.fn() },
  StyleSheet: { create: (value: unknown) => value },
}));

const receipt = {
  id: "receipt-1",
  order_id: "order-1",
  generation_id: "generation-1",
  document_type: DocumentType.INVOICE,
  status: ReceiptStatus.PROCESSING,
};
const where = {
  id: receipt.id,
  user_id: "11111111-1111-4111-8111-111111111111",
  generation_id: receipt.generation_id,
  status: ReceiptStatus.PROCESSING,
};
const change = { status: ReceiptStatus.FAILED };
const logger = new Logger("receipt-failure");

function setup(affected = 1) {
  const update = jest.fn().mockResolvedValue({ affected });
  const alerts = { notify: jest.fn() };
  const entry = { ...where, id: "intent-1", receipt_id: receipt.id };
  const transaction = jest.fn();
  const db = {
    manager: { update },
    transaction,
    getRepository: (entity: unknown) =>
      entity === Receipt
        ? { findOne: async () => receipt }
        : { find: async () => [entry] },
  } as unknown as DataSource;
  registerReceiptAlerts(db, alerts as never);
  return { db, alerts, update, transaction };
}

describe("terminal receipt alerts", () => {
  it.each([0, 1])(
    "alerts only after the update wins (%i affected)",
    async (affected) => {
      const { db, alerts, update } = setup(affected);
      const result = updateReceiptOnFailure(db, logger, receipt, where, change);
      expect(alerts.notify).not.toHaveBeenCalled();
      await expect(result).resolves.toBe(Boolean(affected));
      expect(update).toHaveBeenCalledWith(Receipt, where, change);
      expect(alerts.notify).toHaveBeenCalledTimes(affected);
      if (affected)
        expect(alerts.notify).toHaveBeenCalledWith({
          category: "pdf_failed",
          id: receipt.id,
        });
    },
  );

  it("preserves update errors without announcing a failed transition", async () => {
    const { db, alerts, update } = setup();
    update.mockRejectedValueOnce(new Error("db offline"));
    await expect(
      updateReceiptOnFailure(db, logger, receipt, where, change),
    ).rejects.toThrow("db offline");
    expect(alerts.notify).not.toHaveBeenCalled();
  });

  it("keeps a successful replacement failure update if alerts throw", async () => {
    const { db, alerts } = setup();
    alerts.notify.mockImplementationOnce(() => {
      throw new Error("alert unavailable");
    });
    await expect(
      updateReceiptOnFailure(
        db,
        logger,
        receipt,
        {
          ...where,
          status: ReceiptStatus.GENERATED,
          replacement_status: "processing",
        },
        { replacement_status: "failed" },
      ),
    ).resolves.toBe(true);
    expect(alerts.notify.mock.calls).toEqual([
      [{ category: "pdf_failed", id: receipt.id }],
    ]);
  });

  it("does not announce a nonterminal update", async () => {
    const { db, alerts } = setup();
    await expect(
      updateReceiptOnFailure(db, logger, receipt, where, {
        status: ReceiptStatus.PROCESSING,
      }),
    ).resolves.toBe(true);
    expect(alerts.notify).not.toHaveBeenCalled();
  });

  it("waits for the return-note ledger transaction to commit", async () => {
    const { db, alerts, transaction, update } = setup();
    const builder = {
      addSelect: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      getOne: async () => null,
    };
    transaction.mockImplementation(async (run) => {
      await run({
        update,
        getRepository: () => ({ createQueryBuilder: () => builder }),
      });
      throw new Error("rollback");
    });
    await expect(
      updateReceiptOnFailure(
        db,
        logger,
        { ...receipt, document_type: DocumentType.RETURN_NOTE },
        where,
        change,
      ),
    ).rejects.toThrow("rollback");
    expect(update).toHaveBeenCalled();
    expect(alerts.notify).not.toHaveBeenCalled();
  });

  it.each([0, 1])(
    "reconciles an exhausted outbox job (%i affected)",
    async (affected) => {
      const { db, alerts, update } = setup(affected);
      const publisher = {
        queue: { getJob: async () => ({ getState: async () => "failed" }) },
        close: jest.fn(),
      };
      const outbox = new ReceiptOutboxService(db, () => publisher as never);
      await outbox.dispatch();
      expect(update).toHaveBeenCalledWith(
        Receipt,
        where,
        expect.objectContaining(change),
      );
      expect(alerts.notify).toHaveBeenCalledTimes(affected);
      if (affected)
        expect(alerts.notify).toHaveBeenCalledWith({
          category: "pdf_failed",
          id: receipt.id,
        });
      expect(publisher.close).not.toHaveBeenCalled();
    },
  );

  it("leaves an outbox retry in progress without alerting", async () => {
    const { db, alerts, update } = setup();
    const publisher = {
      queue: { getJob: async () => ({ getState: async () => "delayed" }) },
      close: jest.fn(),
    };
    const outbox = new ReceiptOutboxService(db, () => publisher as never);
    await outbox.dispatch();
    expect(update).not.toHaveBeenCalled();
    expect(alerts.notify).not.toHaveBeenCalled();
    expect(publisher.close).not.toHaveBeenCalled();
  });
});
