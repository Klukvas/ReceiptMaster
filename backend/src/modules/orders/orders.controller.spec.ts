import { OrdersController } from "./orders.controller";
import { OrdersService } from "./orders.service";
import { OrdersDashboardService } from "./orders-dashboard.service";
import { OrderRepeatService } from "./order-repeat.service";
import { User } from "../users/entities/user.entity";
import { HttpStatus } from "@nestjs/common";
import { ApiErrors } from "../../common/errors/ApiError";
import { DateRangeDto } from "../../common/dto/date-range.dto";

describe("OrdersController", () => {
  let controller: OrdersController;
  let ordersService: jest.Mocked<OrdersService>;
  let dashboardService: jest.Mocked<OrdersDashboardService>;
  let repeatService: jest.Mocked<OrderRepeatService>;
  const mockUser = { id: "user-1" } as User;
  const mockReq = { user: mockUser };

  const mockOrder = {
    id: "order-1",
    recipient_id: "rec-1",
    status: "draft",
    total_cents: 5000,
    user_id: "user-1",
  };

  beforeEach(() => {
    ordersService = {
      create: jest.fn(),
      findAll: jest.fn().mockResolvedValue({
        data: [mockOrder],
        total: 1,
        offset: 0,
        limit: 10,
      }),
      findMatchingIds: jest.fn(),
      findOne: jest.fn().mockResolvedValue(mockOrder),
      confirm: jest
        .fn()
        .mockResolvedValue({ ...mockOrder, status: "confirmed" }),
      cancel: jest
        .fn()
        .mockResolvedValue({ ...mockOrder, status: "cancelled" }),
      update: jest.fn().mockResolvedValue(mockOrder),
      remove: jest.fn().mockResolvedValue(undefined),
      approveBatch: jest.fn().mockResolvedValue({ approved: 2 }),
      deleteBatch: jest.fn().mockResolvedValue({ deleted: 2 }),
    } as any;

    dashboardService = {
      getDailyRevenue: jest.fn().mockResolvedValue([]),
      getOrderStatusSummary: jest
        .fn()
        .mockResolvedValue({ draft: 5, confirmed: 10, cancelled: 2 }),
      getRevenueByProducts: jest.fn().mockResolvedValue([]),
      getRevenueByRecipients: jest.fn().mockResolvedValue([]),
      getTotalRevenue: jest.fn().mockResolvedValue({
        total_revenue_cents: 0,
        total_orders: 0,
        currency: "UAH",
      }),
      getTurnoverByProducts: jest.fn().mockResolvedValue([]),
      getTurnoverByRecipients: jest.fn().mockResolvedValue([]),
      getTotalTurnover: jest.fn().mockResolvedValue({
        total_turnover_cents: 0,
        total_orders: 0,
        currency: "UAH",
      }),
    } as any;

    repeatService = { repeat: jest.fn() } as any;

    controller = new OrdersController(
      ordersService,
      dashboardService,
      repeatService,
    );
  });

  describe("create", () => {
    it("should create an order and return with status code", async () => {
      ordersService.create.mockResolvedValue({
        statusCode: HttpStatus.CREATED,
        data: mockOrder,
        isFromCache: false,
      });

      const mockRes = {
        status: jest.fn().mockReturnThis(),
        json: jest.fn().mockReturnThis(),
        setHeader: jest.fn(),
      } as any;

      await controller.create(
        { recipientId: "rec-1", items: [] } as any,
        mockReq,
        undefined,
        mockRes,
      );

      expect(mockRes.status).toHaveBeenCalledWith(HttpStatus.CREATED);
      expect(mockRes.json).toHaveBeenCalledWith(mockOrder);
    });

    it("should set idempotency header when cached", async () => {
      ordersService.create.mockResolvedValue({
        statusCode: HttpStatus.OK,
        data: mockOrder,
        isFromCache: true,
      });

      const mockRes = {
        status: jest.fn().mockReturnThis(),
        json: jest.fn().mockReturnThis(),
        setHeader: jest.fn(),
      } as any;

      await controller.create(
        { recipientId: "rec-1", items: [] } as any,
        mockReq,
        "idem-key-123",
        mockRes,
      );

      expect(mockRes.setHeader).toHaveBeenCalledWith(
        "X-Idempotency-Replayed",
        "true",
      );
    });
  });

  describe("repeat", () => {
    const repeatResponse = {
      order: { ...mockOrder, id: "order-2" },
      contractRef: null,
      actPeriod: { from: "2026-11-01", to: "2026-11-30" },
    };
    const body = { confirm: true, topUpShortfall: true };
    const response = () =>
      ({ status: jest.fn().mockReturnThis(), setHeader: jest.fn() }) as any;

    it("answers 201 with the new order and the act prefill", async () => {
      repeatService.repeat.mockResolvedValue({
        response: repeatResponse as any,
        replayed: false,
      });
      const res = response();

      const result = await controller.repeat(
        "order-1",
        body,
        mockReq,
        "key-1",
        res,
      );

      expect(repeatService.repeat).toHaveBeenCalledWith(
        "order-1",
        body,
        mockUser,
        "key-1",
      );
      expect(result).toBe(repeatResponse);
      expect(res.status).toHaveBeenCalledWith(HttpStatus.CREATED);
      expect(res.setHeader).not.toHaveBeenCalled();
    });

    it("marks a replay with X-Idempotency-Replayed", async () => {
      repeatService.repeat.mockResolvedValue({
        response: repeatResponse as any,
        replayed: true,
      });
      const res = response();

      await controller.repeat("order-1", body, mockReq, "key-1", res);

      expect(res.setHeader).toHaveBeenCalledWith(
        "X-Idempotency-Replayed",
        "true",
      );
    });

    it("requires an Idempotency-Key", async () => {
      await expect(
        controller.repeat("order-1", body, mockReq, undefined, response()),
      ).rejects.toMatchObject({
        statusCode: 400,
        errorCode: "VALIDATION_ERROR",
      });
      expect(repeatService.repeat).not.toHaveBeenCalled();
    });
  });

  describe("batchApprove", () => {
    it("should approve multiple orders", async () => {
      const result = await controller.batchApprove(
        { orderIds: ["o1", "o2"] },
        mockReq,
      );

      expect(ordersService.approveBatch).toHaveBeenCalledWith(
        ["o1", "o2"],
        mockUser,
      );
      expect(result).toEqual({ approved: 2 });
    });
  });

  describe("batchDelete", () => {
    it("should delete multiple orders", async () => {
      const result = await controller.batchDelete(
        { orderIds: ["o1", "o2"] },
        mockReq,
      );

      expect(ordersService.deleteBatch).toHaveBeenCalledWith(
        ["o1", "o2"],
        mockUser,
      );
      expect(result).toEqual({ deleted: 2 });
    });
  });

  describe("findAll", () => {
    it("should return paginated orders", async () => {
      const pagination = { limit: 10, offset: 0 };
      const dateRange = {
        startDateParsed: undefined,
        endDateParsed: undefined,
      } as any;

      const result = await controller.findAll(
        pagination as any,
        dateRange,
        mockReq,
      );

      expect(ordersService.findAll).toHaveBeenCalled();
      expect(result.data).toHaveLength(1);
    });

    it("should pass filters to service", async () => {
      const pagination = { limit: 10, offset: 0 };
      const dateRange = {
        startDateParsed: new Date("2025-01-01"),
        endDateParsed: new Date("2025-12-31"),
      } as any;

      await controller.findAll(
        pagination as any,
        dateRange,
        mockReq,
        "confirmed" as any,
        "1000",
        "5000",
      );

      expect(ordersService.findAll).toHaveBeenCalledWith(
        pagination,
        mockUser,
        "confirmed",
        expect.objectContaining({
          startDate: expect.any(Date),
          endDate: expect.any(Date),
          minAmount: 1000,
          maxAmount: 5000,
        }),
      );
    });
  });

  describe("malformed list filters", () => {
    const dateRange = {} as any;

    it.each([
      ["findAll", (c: OrdersController) => c.findAll],
      ["findMatchingIds", (c: OrdersController) => c.findMatchingIds],
    ])(
      "%s answers 400 before the query, not a database error",
      (name, pick) => {
        const call = pick(controller).bind(controller) as any;

        expect(() =>
          call({ limit: 10, offset: 0 }, dateRange, mockReq, undefined, "abc"),
        ).toThrow(expect.objectContaining({ statusCode: 400 }));
        expect(() =>
          call(
            { limit: 10, offset: 0 },
            dateRange,
            mockReq,
            undefined,
            undefined,
            undefined,
            "not-a-uuid",
          ),
        ).toThrow(expect.objectContaining({ statusCode: 400 }));
        // `?status=foo` used to reach the enum column and fail there with a 500.
        expect(() =>
          call({ limit: 10, offset: 0 }, dateRange, mockReq, "foo"),
        ).toThrow(expect.objectContaining({ statusCode: 400 }));
        expect(ordersService[name]).not.toHaveBeenCalled();
      },
    );
  });

  describe("findOne", () => {
    it("should find an order by id", () => {
      controller.findOne("order-1", mockReq);

      expect(ordersService.findOne).toHaveBeenCalledWith("order-1", mockUser);
    });
  });

  describe("confirm", () => {
    it("should confirm an order", () => {
      controller.confirm("order-1", mockReq);

      expect(ordersService.confirm).toHaveBeenCalledWith("order-1", mockUser);
    });
  });

  describe("cancel", () => {
    it("should cancel an order", () => {
      controller.cancel("order-1", mockReq);

      expect(ordersService.cancel).toHaveBeenCalledWith("order-1", mockUser);
    });
  });

  describe("update", () => {
    it("should update an order", () => {
      const dto = { recipientId: "rec-2" } as any;

      controller.update("order-1", dto, mockReq);

      expect(ordersService.update).toHaveBeenCalledWith(
        "order-1",
        dto,
        mockUser,
      );
    });
  });

  describe("remove", () => {
    it("should remove an order", () => {
      controller.remove("order-1", mockReq);

      expect(ordersService.remove).toHaveBeenCalledWith("order-1", mockUser);
    });
  });

  describe("dashboard endpoints", () => {
    it("getDailyRevenue should pass days param", () => {
      controller.getDailyRevenue(mockReq, "14");

      expect(dashboardService.getDailyRevenue).toHaveBeenCalledWith(
        mockUser,
        14,
      );
    });

    it("getDailyRevenue should default to 7 days", () => {
      controller.getDailyRevenue(mockReq, undefined);

      expect(dashboardService.getDailyRevenue).toHaveBeenCalledWith(
        mockUser,
        7,
      );
    });

    it.each(["abc", "0", "-3", "1.5", ""])(
      "getDailyRevenue falls back to 7 days for days=%p",
      (raw) => {
        controller.getDailyRevenue(mockReq, raw);

        expect(dashboardService.getDailyRevenue).toHaveBeenCalledWith(
          mockUser,
          7,
        );
      },
    );

    it("getDailyRevenue never asks for more than a year", () => {
      controller.getDailyRevenue(mockReq, "100000");

      expect(dashboardService.getDailyRevenue).toHaveBeenCalledWith(
        mockUser,
        365,
      );
    });

    it("a plan refusal from the dashboard service reaches the client unchanged", async () => {
      const refusal = ApiErrors.PLAN_FEATURE_RESTRICTED("analytics");
      const dateRange = new DateRangeDto();
      const refusedRoutes: Array<
        [keyof OrdersDashboardService, () => unknown]
      > = [
        ["getDailyRevenue", () => controller.getDailyRevenue(mockReq, "7")],
        [
          "getRevenueByProducts",
          () => controller.getRevenueByProducts(mockReq, dateRange),
        ],
        [
          "getRevenueByRecipients",
          () => controller.getRevenueByRecipients(mockReq, dateRange),
        ],
        [
          "getTotalRevenue",
          () => controller.getTotalRevenue(mockReq, dateRange),
        ],
        [
          "getTurnoverByProducts",
          () => controller.getTurnoverByProducts(mockReq, dateRange),
        ],
        [
          "getTurnoverByRecipients",
          () => controller.getTurnoverByRecipients(mockReq, dateRange),
        ],
      ];

      for (const [method, callRoute] of refusedRoutes) {
        dashboardService[method].mockRejectedValue(refusal);
        await expect(callRoute()).rejects.toBe(refusal);
      }
    });

    it("getOrderStatusSummary should work", () => {
      controller.getOrderStatusSummary(mockReq);

      expect(dashboardService.getOrderStatusSummary).toHaveBeenCalledWith(
        mockUser,
      );
    });

    it("getRevenueByProducts should pass date range", () => {
      const dateRange = {
        startDateParsed: new Date("2025-01-01"),
        endDateParsed: new Date("2025-12-31"),
      } as any;

      controller.getRevenueByProducts(mockReq, dateRange);

      expect(dashboardService.getRevenueByProducts).toHaveBeenCalledWith(
        mockUser,
        dateRange.startDateParsed,
        dateRange.endDateParsed,
      );
    });

    it("getTotalRevenue should work", () => {
      const dateRange = {
        startDateParsed: undefined,
        endDateParsed: undefined,
      } as any;

      controller.getTotalRevenue(mockReq, dateRange);

      expect(dashboardService.getTotalRevenue).toHaveBeenCalledWith(
        mockUser,
        undefined,
        undefined,
      );
    });

    it("getTotalTurnover should work", () => {
      const dateRange = {
        startDateParsed: undefined,
        endDateParsed: undefined,
      } as any;

      controller.getTotalTurnover(mockReq, dateRange);

      expect(dashboardService.getTotalTurnover).toHaveBeenCalledWith(
        mockUser,
        undefined,
        undefined,
      );
    });
  });
});
