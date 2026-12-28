import {
  ApiHideProperty,
  ApiPropertyOptional,
  OmitType,
  PartialType,
} from "@nestjs/swagger";
import { Allow, Equals, IsInt, IsOptional, Min } from "class-validator";
import { CreateProductDto } from "./create-product.dto";

/**
 * Only the fields present in the body are written. Stock is a precondition
 * write: `quantity` and `expectedQuantity` must be sent together, and the update
 * applies only while the stored quantity still equals `expectedQuantity`.
 */
export class UpdateProductDto extends PartialType(
  OmitType(CreateProductDto, ["kind", "supplierId"] as const),
) {
  // The global whitelist would silently discard a forbidden kind without a validator.
  @ApiHideProperty()
  @Equals(undefined, { message: "Product kind is immutable" })
  kind?: never;

  // Keep these through validation only until the stored kind is known.
  @ApiHideProperty()
  @Allow()
  supplierId?: unknown;

  @ApiHideProperty()
  @Allow()
  purchasePrice?: unknown;

  @ApiPropertyOptional({
    type: "integer",
    description:
      "Stock the client last saw. Required with quantity (and only with it); " +
      "a mismatch returns 409 PRODUCT_QUANTITY_CONFLICT",
    example: 50,
    minimum: 0,
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  expectedQuantity?: number;
}
