import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  ParseUUIDPipe,
  Delete,
  Query,
  UseGuards,
  Request,
  Res,
} from "@nestjs/common";
import { Request as HttpRequest, Response } from "express";
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiQuery,
  ApiBearerAuth,
  ApiHeader,
} from "@nestjs/swagger";
import { ProductsService } from "./products.service";
import { CreateProductDto } from "./dto/create-product.dto";
import { UpdateProductDto } from "./dto/update-product.dto";
import { ProductListDto } from "./dto/product-list.dto";
import { PaginatedProductResponse } from "../../common/dto/paginated-response.dto";
import { JwtAuthGuard } from "../../modules/users/guards/jwt-auth.guard";
import { User } from "../users/entities/user.entity";
import { Product } from "./entities/product.entity";
import { InventoryValueDto } from "./dto/inventory-value.dto";
import { ApiFailureResponses } from "../../openapi/api-docs.decorators";
import {
  IDEMPOTENCY_KEY_API_HEADER,
  IDEMPOTENCY_REPLAYED_HEADER,
  idempotencyKeyOf,
} from "../../common/idempotency/idempotent-create";

@ApiTags("products")
@ApiBearerAuth("bearer")
@Controller("products")
@UseGuards(JwtAuthGuard)
export class ProductsController {
  constructor(private readonly productsService: ProductsService) {}

  @Post()
  @ApiOperation({
    summary: "Create goods or a service",
    description:
      "Defaults to goods, which require quantity and purchase_price_cents. Services use UAH, ignore both stock fields and reject supplier_id.",
  })
  @ApiResponse({
    status: 201,
    description:
      "Товар успешно создан, or the stored 201 response replayed for a repeated Idempotency-Key (with X-Idempotency-Replayed: true)",
    type: Product,
  })
  @ApiFailureResponses({
    400: "Invalid body (HTTP_EXCEPTION) or Idempotency-Key (VALIDATION_ERROR)",
    422: "The Idempotency-Key was already used with a different body (IDEMPOTENCY_KEY_REUSED)",
    402: "Product limit of the current plan reached (PRODUCT_LIMIT_EXCEEDED), or supplier_id set on a plan without suppliers (PLAN_FEATURE_RESTRICTED, `feature: suppliers`)",
    404: "supplier_id is not one of the user's suppliers (SUPPLIER_NOT_FOUND)",
    409: "Another live product already has this name (PRODUCT_ALREADY_EXISTS)",
  })
  @ApiHeader(IDEMPOTENCY_KEY_API_HEADER)
  async create(
    @Body() createProductDto: CreateProductDto,
    @Request() req: Pick<HttpRequest, "headers"> & { user: User },
    @Res({ passthrough: true }) res: Response,
  ): Promise<Product | Readonly<Record<string, unknown>>> {
    const idempotencyKey = idempotencyKeyOf(req.headers);
    if (idempotencyKey === undefined) {
      return this.productsService.create(createProductDto, req.user);
    }
    const result = await this.productsService.createWithIdempotencyKey(
      createProductDto,
      req.user,
      idempotencyKey,
    );
    if (result.replayed) res.setHeader(IDEMPOTENCY_REPLAYED_HEADER, "true");
    return result.data;
  }

  @Get()
  @ApiOperation({ summary: "Получить список товаров" })
  @ApiResponse({
    status: 200,
    description: "Список товаров получен",
    type: PaginatedProductResponse,
  })
  findAll(@Query() pagination: ProductListDto, @Request() req: { user: User }) {
    return this.productsService.findAll(pagination, req.user);
  }

  @Get("low-stock")
  @ApiOperation({ summary: "Get products with low stock" })
  @ApiResponse({
    status: 200,
    description: "Low stock products retrieved",
    type: [Product],
  })
  @ApiQuery({
    name: "threshold",
    required: false,
    description:
      "Products with quantity strictly below this are low (default 10)",
  })
  @ApiQuery({
    name: "limit",
    required: false,
    description: "Max results (default 50, max 100)",
  })
  @ApiFailureResponses({
    402: "The plan has no stock insights (PLAN_FEATURE_RESTRICTED, `feature: stockInsights`)",
  })
  getLowStock(
    @Request() req: { user: User },
    @Query("threshold") threshold?: string,
    @Query("limit") limit?: string,
  ) {
    const parsedThreshold = threshold ? parseInt(threshold, 10) : NaN;
    const parsedLimit = limit ? parseInt(limit, 10) : NaN;
    return this.productsService.getLowStockProducts(
      req.user,
      Number.isFinite(parsedThreshold) && parsedThreshold >= 0
        ? parsedThreshold
        : 10,
      Number.isFinite(parsedLimit) && parsedLimit > 0 ? parsedLimit : 50,
    );
  }

  @Get("stock-value")
  @ApiOperation({ summary: "Get total inventory value (cost & retail)" })
  @ApiResponse({
    status: 200,
    description: "Aggregate stock value",
    type: InventoryValueDto,
  })
  @ApiFailureResponses({
    402: "The plan has no stock insights (PLAN_FEATURE_RESTRICTED, `feature: stockInsights`)",
  })
  getStockValue(@Request() req: { user: User }) {
    return this.productsService.getInventoryValue(req.user);
  }

  @Get(":id")
  @ApiOperation({ summary: "Получить товар по ID" })
  @ApiResponse({ status: 200, description: "Товар найден", type: Product })
  @ApiResponse({ status: 404, description: "Товар не найден" })
  findOne(
    @Param("id", ParseUUIDPipe) id: string,
    @Request() req: { user: User },
  ) {
    return this.productsService.findOne(id, req.user);
  }

  @Patch(":id")
  @ApiOperation({ summary: "Обновить товар" })
  @ApiResponse({
    status: 200,
    description: "Товар успешно обновлен",
    type: Product,
  })
  @ApiFailureResponses({
    402: "supplier_id changed to another supplier on a plan without suppliers (PLAN_FEATURE_RESTRICTED, `feature: suppliers`); the unchanged id and null are accepted",
    400: "Immutable kind, stock/cost/supplier fields on a service, missing quantity precondition or invalid body",
    404: "Товар не найден (PRODUCT_NOT_FOUND), or supplier_id is not one of the user's suppliers (SUPPLIER_NOT_FOUND); supplier_id null unlinks",
    409: "Stock no longer equals expectedQuantity; nothing was saved (PRODUCT_QUANTITY_CONFLICT), or another live product already has the new name (PRODUCT_ALREADY_EXISTS)",
  })
  update(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() updateProductDto: UpdateProductDto,
    @Request() req: { user: User },
  ) {
    return this.productsService.update(id, updateProductDto, req.user);
  }

  @Delete("bulk")
  @ApiOperation({ summary: "Bulk delete products" })
  @ApiResponse({ status: 200, description: "Products deleted" })
  removeBulk(@Body() body: { ids: string[] }, @Request() req: { user: User }) {
    return this.productsService.removeBulk(body.ids, req.user);
  }

  @Delete(":id")
  @ApiOperation({ summary: "Удалить товар" })
  @ApiResponse({ status: 200, description: "Товар успешно удален" })
  @ApiResponse({ status: 400, description: "Невозможно удалить товар" })
  @ApiResponse({ status: 404, description: "Товар не найден" })
  remove(
    @Param("id", ParseUUIDPipe) id: string,
    @Request() req: { user: User },
  ) {
    return this.productsService.remove(id, req.user);
  }
}
