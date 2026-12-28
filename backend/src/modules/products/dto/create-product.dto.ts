import {
  ApiHideProperty,
  ApiProperty,
  ApiPropertyOptional,
} from "@nestjs/swagger";
import { Transform } from "class-transformer";
import {
  Equals,
  IsString,
  IsNotEmpty,
  IsInt,
  IsEnum,
  IsIn,
  ValidateIf,
  IsOptional,
  IsUUID,
  Min,
  Max,
  MaxLength,
} from "class-validator";
import { MAX_INT4, Trimmed } from "../../../common/dto/trimmed-string";
import { PRODUCT_KINDS, ProductKind } from "../product-kind";
import { Currency } from "../entities/product.entity";

export class CreateProductDto {
  @ApiPropertyOptional({ enum: [...PRODUCT_KINDS], default: "goods" })
  @ValidateIf((_, value) => value !== undefined)
  @IsIn(PRODUCT_KINDS)
  kind?: ProductKind;

  // Ignore the unknown spelling for goods, including in idempotency fingerprints.
  @ApiHideProperty()
  @Transform(({ obj, value }) => (obj.kind === "service" ? value : undefined))
  @Equals(undefined, { message: "supplierId is not supported" })
  supplierId?: never;

  @ApiProperty({ description: "Название товара", example: "iPhone 15" })
  @Trimmed()
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  name: string;

  @ApiPropertyOptional({
    description: "Цена покупки в копейках (только для товаров)",
    example: 80000,
  })
  @ValidateIf((dto: CreateProductDto) => dto.kind !== "service")
  @IsInt()
  @Min(0)
  @Max(MAX_INT4)
  purchase_price_cents?: number;

  @ApiProperty({ description: "Цена продажи в копейках", example: 99900 })
  @IsInt()
  @Min(0)
  @Max(MAX_INT4)
  sale_price_cents: number;

  @ApiPropertyOptional({
    description: "Количество товара на складе (только для товаров)",
    example: 50,
  })
  @ValidateIf((dto: CreateProductDto) => dto.kind !== "service")
  @IsInt()
  @Min(0)
  @Max(MAX_INT4)
  quantity?: number;

  @ApiProperty({ description: "Валюта", enum: Currency, example: Currency.UAH })
  @IsEnum(Currency)
  currency: Currency;

  @ApiPropertyOptional({
    description: "ID поставщика (null снимает поставщика)",
    example: "uuid",
    nullable: true,
  })
  @IsOptional()
  @IsUUID()
  supplier_id?: string | null;
}
