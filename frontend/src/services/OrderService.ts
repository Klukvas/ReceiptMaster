import { api, ordersApi, type Order } from "../lib/api";

/** An act period as the act details take it: calendar dates, both ends included. */
export type ActPeriod = { from: string; to: string };

/** POST /orders/:id/repeat body. */
export type RepeatOrderBody = { confirm: boolean; topUpShortfall: boolean };

/** The new order and what its act should be prefilled with. */
export type RepeatOrderResult = {
  order: Order;
  /** The source order's live act contract, if any. */
  contractRef: string | null;
  /** The previous calendar month in the account's document time zone. */
  actPeriod: ActPeriod;
};

export interface OrderState {
  orders: Order[];
  isLoading: boolean;
  error: Error | null;
  editingOrder: Order | null;
  selectedOrder: Order | null;
  deleteConfirmation: {
    isOpen: boolean;
    order: Order | null;
  };
}

// Failures propagate to the caller (the mutations in useOrders), which shows exactly one
// toast per failure; this service must not notify on its own.
export class OrderService {
  async getAllOrders(limit: number = 50): Promise<Order[]> {
    const response = await ordersApi.getAll({ limit });
    return response.data.data || [];
  }

  async confirmOrder(orderId: string): Promise<Order> {
    return (await ordersApi.confirm(orderId)).data;
  }

  async cancelOrder(orderId: string): Promise<void> {
    await ordersApi.cancel(orderId);
  }

  async deleteOrder(orderId: string): Promise<void> {
    await ordersApi.delete(orderId);
  }

  async batchApproveOrders(orderIds: string[]): Promise<{ approved: number }> {
    const response = await ordersApi.batchApprove(orderIds);
    return response.data;
  }

  /**
   * A fresh copy of `orderId` (same recipient, products, quantities and line prices), made in
   * one server transaction. Retrying with the same key replays the first copy instead of making
   * a second one.
   */
  async repeatOrder(
    orderId: string,
    body: RepeatOrderBody,
    idempotencyKey: string,
  ): Promise<RepeatOrderResult> {
    const response = await api.post<RepeatOrderResult>(
      `/orders/${orderId}/repeat`,
      body,
      { headers: { "Idempotency-Key": idempotencyKey } },
    );
    return response.data;
  }

  async batchDeleteOrders(orderIds: string[]): Promise<{ deleted: number }> {
    const response = await ordersApi.batchDelete(orderIds);
    return response.data;
  }
}

// Singleton instance
export const orderService = new OrderService();
