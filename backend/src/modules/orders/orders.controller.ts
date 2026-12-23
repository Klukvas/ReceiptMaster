import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  ParseUUIDPipe,
  Delete,
  UseGuards,
  Headers,
  Query,
  Request,
  Res,
} from "@nestjs/common";
import { Response } from "express";
import { Throttle } from "@nestjs/throttler";
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiHeader,
  ApiQuery,
  ApiBearerAuth,
} from "@nestjs/swagger";
import { OrdersService, IdempotencyResponse } from "./orders.service";
import { OrdersDashboardService } from "./orders-dashboard.service";
import { OrderRepeatService } from "./order-repeat.service";
import { PaginatedResponse } from "../../common/interfaces/paginated-response.interface";
import { PaginatedOrderResponse } from "../../common/dto/paginated-response.dto";
import { CreateOrderDto } from "./dto/create-order.dto";
import { UpdateOrderDto } from "./dto/update-order.dto";
import { BatchOrderIdsDto } from "./dto/batch-orders.dto";
import { RepeatOrderDto, RepeatOrderResponse } from "./dto/repeat-order.dto";
import { parseOrderListFilters } from "./order-list-filters";
import { parseDailyDays } from "./dashboard-plan-window";
import { OrderIdsResponse } from "./dto/order-ids-response.dto";
import {
  DailyRevenueDto,
  OrderStatusSummaryDto,
  RevenueByProductDto,
  RevenueByRecipientDto,
  TotalRevenueDto,
  TurnoverByProductDto,
  TurnoverByRecipientDto,
  TotalTurnoverDto,
} from "./dto/dashboard-response.dto";
import { JwtAuthGuard } from "../../modules/users/guards/jwt-auth.guard";
import { UserThrottlerGuard } from "../../common/guards/user-throttler.guard";
import { ApiErrors } from "../../common/errors/ApiError";
import { PaginationDto } from "../../common/dto/pagination.dto";
import { DateRangeDto } from "../../common/dto/date-range.dto";
import { Order } from "./entities/order.entity";
import { User } from "../users/entities/user.entity";

/** A repeat writes an order (and maybe stock) per call; a person clicking cannot reach this. */
export const REPEAT_THROTTLE = { default: { ttl: 60_000, limit: 10 } } as const;

@ApiTags("orders")
@ApiBearerAuth("bearer")
@Controller("orders")
@UseGuards(JwtAuthGuard)
export class OrdersController {
  constructor(
    private readonly ordersService: OrdersService,
    private readonly dashboardService: OrdersDashboardService,
    private readonly repeatService: OrderRepeatService,
  ) {}

  @Post()
  @ApiOperation({ summary: "Create order" })
  @ApiResponse({
    status: 201,
    description:
      "Order successfully created, or the stored 201 response replayed for a repeated Idempotency-Key (with X-Idempotency-Replayed: true)",
    type: Order,
  })
  @ApiResponse({ status: 404, description: "Recipient or product not found" })
  @ApiHeader({
    name: "Idempotency-Key",
    description:
      "Idempotency key to prevent order duplication (valid for 24 hours)",
    required: false,
  })
  async create(
    @Body() createOrderDto: CreateOrderDto,
    @Request() req: { user: User },
    @Headers("idempotency-key") idempotencyKey: string | undefined,
    @Res() res: Response,
  ): Promise<Response> {
    const result: IdempotencyResponse = await this.ordersService.create(
      createOrderDto,
      req.user,
      idempotencyKey,
    );

    // Set header to indicate if response was from cache
    if (result.isFromCache) {
      res.setHeader("X-Idempotency-Replayed", "true");
    }

    return res.status(result.statusCode).json(result.data);
  }

  @Post("batch-approve")
  @ApiOperation({ summary: "Batch approve orders" })
  @ApiResponse({ status: 201, description: "Orders approved" })
  @ApiResponse({ status: 400, description: "Some orders cannot be approved" })
  async batchApprove(
    @Body() dto: BatchOrderIdsDto,
    @Request() req: { user: User },
  ): Promise<{ approved: number }> {
    return this.ordersService.approveBatch(dto.orderIds, req.user);
  }

  @Post("batch-delete")
  @ApiOperation({ summary: "Batch delete orders" })
  @ApiResponse({ status: 201, description: "Orders deleted" })
  @ApiResponse({ status: 400, description: "Some orders cannot be deleted" })
  async batchDelete(
    @Body() dto: BatchOrderIdsDto,
    @Request() req: { user: User },
  ): Promise<{ deleted: number }> {
    return this.ordersService.deleteBatch(dto.orderIds, req.user);
  }

  @Get()
  @ApiOperation({ summary: "Get orders list" })
  @ApiResponse({
    status: 200,
    description: "Orders list retrieved",
    type: PaginatedOrderResponse,
  })
  @ApiQuery({
    name: "status",
    required: false,
    description: "Filter by order status",
  })
  @ApiQuery({
    name: "minAmount",
    required: false,
    description: "Minimum order total in cents",
  })
  @ApiQuery({
    name: "maxAmount",
    required: false,
    description: "Maximum order total in cents",
  })
  @ApiQuery({
    name: "productId",
    required: false,
    description: "Only orders containing this product",
  })
  @ApiResponse({
    status: 400,
    description:
      "status is not an order status, minAmount or maxAmount is not a whole number of cents from 0 to 2147483647, or productId is not a UUID",
  })
  findAll(
    @Query() paginationDto: PaginationDto,
    @Query() dateRange: DateRangeDto,
    @Request() req: { user: User },
    @Query("status") status?: string,
    @Query("minAmount") minAmount?: string,
    @Query("maxAmount") maxAmount?: string,
    @Query("productId") productId?: string,
  ): Promise<PaginatedResponse<Order>> {
    const filters = parseOrderListFilters(dateRange, {
      status,
      minAmount,
      maxAmount,
      productId,
    });
    return this.ordersService.findAll(
      paginationDto,
      req.user,
      filters.status,
      filters,
    );
  }

  @Get("ids")
  @ApiOperation({
    summary: "Ids of every order matching the list filters",
    description:
      'For "select all N": the same filters as the list, newest first, at most one batch of ids; `total` is the full match count.',
  })
  @ApiResponse({
    status: 200,
    description: "Matching order ids",
    type: OrderIdsResponse,
  })
  @ApiQuery({ name: "status", required: false })
  @ApiQuery({ name: "minAmount", required: false })
  @ApiQuery({ name: "maxAmount", required: false })
  @ApiQuery({ name: "productId", required: false })
  @ApiResponse({
    status: 400,
    description:
      "status is not an order status, minAmount or maxAmount is not a whole number of cents from 0 to 2147483647, or productId is not a UUID",
  })
  findMatchingIds(
    @Query() paginationDto: PaginationDto,
    @Query() dateRange: DateRangeDto,
    @Request() req: { user: User },
    @Query("status") status?: string,
    @Query("minAmount") minAmount?: string,
    @Query("maxAmount") maxAmount?: string,
    @Query("productId") productId?: string,
  ): Promise<OrderIdsResponse> {
    const filters = parseOrderListFilters(dateRange, {
      status,
      minAmount,
      maxAmount,
      productId,
    });
    return this.ordersService.findMatchingIds(
      paginationDto,
      req.user,
      filters.status,
      filters,
    );
  }

  @Get(":id")
  @ApiOperation({ summary: "Get order by ID" })
  @ApiResponse({ status: 200, description: "Order found", type: Order })
  @ApiResponse({ status: 404, description: "Order not found" })
  findOne(
    @Param("id", ParseUUIDPipe) id: string,
    @Request() req: { user: User },
  ) {
    return this.ordersService.findOne(id, req.user);
  }

  @Post(":id/repeat")
  @UseGuards(UserThrottlerGuard)
  @Throttle(REPEAT_THROTTLE)
  @ApiOperation({
    summary: "Repeat an order as a fresh copy (optionally confirmed)",
    description:
      "Copies the recipient, products, quantities and line prices into a new order with its own number, dates and costs, in one transaction: optional stock top-up of exactly the shortfall (audited as STOCK_TOP_UP), create, and confirm. The source is unchanged; a cancelled source may be repeated. Issues no documents: the response carries the source act's contractRef and the suggested act period for POST /receipts/orders/{newId}/documents.",
  })
  @ApiHeader({
    name: "Idempotency-Key",
    description:
      "Required, 1–255 visible ASCII characters. Within 24 hours a repeated key creates nothing and replays the first response with X-Idempotency-Replayed: true; the same key with another source or body answers 422 IDEMPOTENCY_KEY_REUSED.",
    required: true,
  })
  @ApiResponse({
    status: 201,
    description:
      "The new order, the source act's contractRef and the suggested act period",
    type: RepeatOrderResponse,
  })
  @ApiResponse({
    status: 400,
    description:
      "Missing or invalid Idempotency-Key, invalid body, :id not a UUID, or not enough stock without topUpShortfall",
  })
  @ApiResponse({
    status: 402,
    description: "Monthly order limit reached (ORDER_MONTHLY_LIMIT_EXCEEDED)",
  })
  @ApiResponse({
    status: 404,
    description: "Source order, its recipient or one of its products not found",
  })
  @ApiResponse({
    status: 422,
    description:
      "Idempotency-Key reused with another request (IDEMPOTENCY_KEY_REUSED)",
  })
  @ApiResponse({
    status: 429,
    description: "More requests than allowed per minute (RATE_LIMITED)",
  })
  async repeat(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: RepeatOrderDto,
    @Request() req: { user: User },
    @Headers("idempotency-key") idempotencyKey: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<RepeatOrderResponse> {
    if (!idempotencyKey) {
      throw ApiErrors.VALIDATION_ERROR("Idempotency-Key", "is required");
    }
    const { response, replayed } = await this.repeatService.repeat(
      id,
      dto,
      req.user,
      idempotencyKey,
    );
    if (replayed) {
      res.setHeader("X-Idempotency-Replayed", "true");
    }
    res.status(201);
    return response;
  }

  @Patch(":id/confirm")
  @ApiOperation({ summary: "Confirm order" })
  @ApiResponse({
    status: 200,
    description: "Order successfully confirmed",
    type: Order,
  })
  @ApiResponse({ status: 400, description: "Cannot confirm order" })
  @ApiResponse({ status: 404, description: "Order not found" })
  confirm(
    @Param("id", ParseUUIDPipe) id: string,
    @Request() req: { user: User },
  ) {
    return this.ordersService.confirm(id, req.user);
  }

  @Patch(":id")
  @ApiOperation({ summary: "Update order" })
  @ApiResponse({
    status: 200,
    description: "Order successfully updated",
    type: Order,
  })
  @ApiResponse({ status: 400, description: "Cannot update order" })
  @ApiResponse({ status: 404, description: "Order not found" })
  update(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() updateOrderDto: UpdateOrderDto,
    @Request() req: { user: User },
  ) {
    return this.ordersService.update(id, updateOrderDto, req.user);
  }

  @Patch(":id/cancel")
  @ApiOperation({ summary: "Cancel order" })
  @ApiResponse({
    status: 200,
    description: "Order successfully cancelled",
    type: Order,
  })
  @ApiResponse({ status: 400, description: "Cannot cancel order" })
  @ApiResponse({ status: 404, description: "Order not found" })
  cancel(
    @Param("id", ParseUUIDPipe) id: string,
    @Request() req: { user: User },
  ) {
    return this.ordersService.cancel(id, req.user);
  }

  @Delete(":id")
  @ApiOperation({ summary: "Delete order" })
  @ApiResponse({ status: 200, description: "Order successfully deleted" })
  @ApiResponse({ status: 400, description: "Cannot delete order" })
  @ApiResponse({ status: 404, description: "Order not found" })
  remove(
    @Param("id", ParseUUIDPipe) id: string,
    @Request() req: { user: User },
  ) {
    return this.ordersService.remove(id, req.user);
  }

  @Get("dashboard/daily-revenue")
  @ApiOperation({ summary: "Get daily revenue/turnover for sparkline" })
  @ApiResponse({
    status: 200,
    description: "Daily revenue data retrieved",
    type: [DailyRevenueDto],
  })
  @ApiQuery({
    name: "days",
    required: false,
    description:
      "Number of days (default 7, at most 365 and the plan's history)",
  })
  getDailyRevenue(
    @Request() req: { user: User },
    @Query("days") days?: string,
  ) {
    return this.dashboardService.getDailyRevenue(
      req.user,
      parseDailyDays(days),
    );
  }

  @Get("dashboard/status-summary")
  @ApiOperation({
    summary: "Get order status summary (draft/confirmed/cancelled counts)",
  })
  @ApiResponse({
    status: 200,
    description: "Order status summary retrieved",
    type: OrderStatusSummaryDto,
  })
  getOrderStatusSummary(@Request() req: { user: User }) {
    return this.dashboardService.getOrderStatusSummary(req.user);
  }

  @Get("dashboard/revenue-by-products")
  @ApiOperation({ summary: "Get revenue by products" })
  @ApiResponse({
    status: 200,
    description: "Revenue by products retrieved",
    type: [RevenueByProductDto],
  })
  getRevenueByProducts(
    @Request() req: { user: User },
    @Query() dateRange: DateRangeDto,
  ) {
    return this.dashboardService.getRevenueByProducts(
      req.user,
      dateRange.startDateParsed,
      dateRange.endDateParsed,
    );
  }

  @Get("dashboard/revenue-by-recipients")
  @ApiOperation({ summary: "Get revenue by recipients" })
  @ApiResponse({
    status: 200,
    description: "Revenue by recipients retrieved",
    type: [RevenueByRecipientDto],
  })
  getRevenueByRecipients(
    @Request() req: { user: User },
    @Query() dateRange: DateRangeDto,
  ) {
    return this.dashboardService.getRevenueByRecipients(
      req.user,
      dateRange.startDateParsed,
      dateRange.endDateParsed,
    );
  }

  @Get("dashboard/total-revenue")
  @ApiOperation({ summary: "Get total revenue" })
  @ApiResponse({
    status: 200,
    description: "Total revenue retrieved",
    type: TotalRevenueDto,
  })
  getTotalRevenue(
    @Request() req: { user: User },
    @Query() dateRange: DateRangeDto,
  ) {
    return this.dashboardService.getTotalRevenue(
      req.user,
      dateRange.startDateParsed,
      dateRange.endDateParsed,
    );
  }

  @Get("dashboard/turnover-by-products")
  @ApiOperation({ summary: "Get turnover by products" })
  @ApiResponse({
    status: 200,
    description: "Turnover by products retrieved",
    type: [TurnoverByProductDto],
  })
  getTurnoverByProducts(
    @Request() req: { user: User },
    @Query() dateRange: DateRangeDto,
  ) {
    return this.dashboardService.getTurnoverByProducts(
      req.user,
      dateRange.startDateParsed,
      dateRange.endDateParsed,
    );
  }

  @Get("dashboard/turnover-by-recipients")
  @ApiOperation({ summary: "Get turnover by recipients" })
  @ApiResponse({
    status: 200,
    description: "Turnover by recipients retrieved",
    type: [TurnoverByRecipientDto],
  })
  getTurnoverByRecipients(
    @Request() req: { user: User },
    @Query() dateRange: DateRangeDto,
  ) {
    return this.dashboardService.getTurnoverByRecipients(
      req.user,
      dateRange.startDateParsed,
      dateRange.endDateParsed,
    );
  }

  @Get("dashboard/total-turnover")
  @ApiOperation({ summary: "Get total turnover" })
  @ApiResponse({
    status: 200,
    description: "Total turnover retrieved",
    type: TotalTurnoverDto,
  })
  getTotalTurnover(
    @Request() req: { user: User },
    @Query() dateRange: DateRangeDto,
  ) {
    return this.dashboardService.getTotalTurnover(
      req.user,
      dateRange.startDateParsed,
      dateRange.endDateParsed,
    );
  }
}
