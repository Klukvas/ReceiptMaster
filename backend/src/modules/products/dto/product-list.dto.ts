import { ApiPropertyOptional } from "@nestjs/swagger";
import { IsIn, IsOptional } from "class-validator";
import { PaginationDto } from "../../../common/dto/pagination.dto";
import { PRODUCT_KINDS, ProductKind } from "../product-kind";

export class ProductListDto extends PaginationDto {
  @ApiPropertyOptional({ enum: [...PRODUCT_KINDS] })
  @IsOptional()
  @IsIn(PRODUCT_KINDS)
  kind?: ProductKind;
}
