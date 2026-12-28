import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  ManyToOne,
  JoinColumn,
  Index,
  Check,
} from "typeorm";
import { PRODUCT_KINDS, ProductKind } from "../../products/product-kind";
import { ApiHideProperty, ApiProperty } from "@nestjs/swagger";
import { Order } from "./order.entity";
import { Product } from "../../products/entities/product.entity";
import { User } from "../../users/entities/user.entity";

@Entity("order_items")
@Check("CHK_order_items_kind", `"kind" IN ('goods', 'service')`)
@Check(
  "CHK_order_items_unit_cost_non_negative",
  `"unit_cost_cents" IS NULL OR "unit_cost_cents" >= 0`,
)
@Check(
  "CHK_order_items_returned_qty_range",
  `"returned_qty" >= 0 AND "returned_qty" <= "qty"`,
)
@Index(["order_id"])
@Index(["product_id"])
export class OrderItem {
  @ApiProperty()
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @ApiProperty({ enum: [...PRODUCT_KINDS] })
  @Column({ type: "text", default: "goods", update: false })
  kind: ProductKind;

  @ApiProperty()
  @Column({ type: "uuid" })
  order_id: string;

  @ApiProperty()
  @Column({ type: "uuid" })
  product_id: string;

  @ApiProperty()
  @Column({ type: "varchar", length: 255 })
  product_name: string;

  @ApiProperty()
  @Column({ type: "integer" })
  unit_price_cents: number;

  @ApiProperty()
  @Column({ type: "integer" })
  qty: number;

  @ApiProperty()
  @Column({ type: "integer" })
  line_total_cents: number;

  @ApiProperty({
    description:
      "Quantity already taken back by issued goods return notes (never above qty); a voided return note gives its quantity back",
  })
  @Column({ type: "integer", default: 0 })
  returned_qty: number;

  @ApiProperty({
    type: Number,
    nullable: true,
    description:
      "Purchase cost per unit frozen on the line: captured when the draft line was written, or the product's cost at backfill time for lines that predate cost snapshots; null when no valid cost could be assigned",
  })
  @Column({ type: "integer", nullable: true })
  unit_cost_cents: number | null;

  /**
   * True when `unit_cost_cents` was backfilled from the product's price instead
   * of captured with the line. Provenance for the migration only: not selected,
   * so it never reaches API responses, documents or the public projection.
   */
  @ApiHideProperty()
  @Column({ type: "boolean", default: false, select: false })
  unit_cost_estimated: boolean;

  @ApiHideProperty()
  @Column({ type: "uuid" })
  user_id: string;

  @ApiHideProperty()
  @ManyToOne(() => User, (user) => user.orderItems)
  @JoinColumn({ name: "user_id" })
  user: User;

  @ApiHideProperty()
  @ManyToOne(() => Order, (order) => order.items, { onDelete: "CASCADE" })
  @JoinColumn({ name: "order_id" })
  order: Order;

  @ApiHideProperty()
  @ManyToOne(() => Product, (product) => product.order_items, {
    onDelete: "RESTRICT",
  })
  @JoinColumn({ name: "product_id" })
  product: Product;
}
