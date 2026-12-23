import { ApiProperty } from "@nestjs/swagger";
import { IsBoolean } from "class-validator";
import { Order } from "../entities/order.entity";

export class RepeatOrderDto {
  @ApiProperty({
    description: "Confirm the copy in the same transaction (DRAFT → CONFIRMED)",
    example: true,
  })
  @IsBoolean()
  confirm: boolean;

  @ApiProperty({
    description:
      "Add exactly the missing units to product stock before the copy subtracts them; without it a shortfall answers the usual 400 VALIDATION_ERROR (quantity)",
    example: true,
  })
  @IsBoolean()
  topUpShortfall: boolean;
}

export class ActPeriodDto {
  @ApiProperty({ example: "2026-11-01" })
  from: string;

  @ApiProperty({ example: "2026-11-30" })
  to: string;
}

export class RepeatOrderResponse {
  @ApiProperty({
    type: () => Order,
    description: "The new order with recipient, items and (no) receipts",
  })
  order: Order;

  @ApiProperty({
    required: false,
    nullable: true,
    description:
      "contractRef of the source order's live (not void) act, to prefill the new act",
  })
  contractRef: string | null;

  @ApiProperty({
    type: ActPeriodDto,
    description:
      "Suggested act period: the previous calendar month in the account's document time zone",
  })
  actPeriod: ActPeriodDto;
}
