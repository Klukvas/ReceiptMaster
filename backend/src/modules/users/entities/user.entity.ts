import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  OneToMany,
  Index,
} from "typeorm";
import { ApiHideProperty } from "@nestjs/swagger";
import { Product } from "../../products/entities/product.entity";
import { Recipient } from "../../recipients/entities/recipient.entity";
import { Order } from "../../orders/entities/order.entity";
import { OrderItem } from "../../orders/entities/order-item.entity";
import { Receipt } from "../../receipts/entities/receipt.entity";
import type { EmailLocale } from "../../email/email.types";

@Entity("users")
export class User {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ unique: true })
  email: string;

  @ApiHideProperty()
  @Column()
  password: string;

  @Column({ default: true })
  isActive: boolean;

  /**
   * The linked Google account's subject id: the only thing Google sign-in matches on. Not
   * selected by default, so it never reaches a profile response (that shows `googleLinked`).
   */
  @ApiHideProperty()
  @Index("UQ_users_google_sub", {
    unique: true,
    where: `"google_sub" IS NOT NULL`,
  })
  @Column({ type: "varchar", length: 255, nullable: true, select: false })
  google_sub?: string | null;

  /**
   * False for an account created through Google: its `password` is a hash of random bytes
   * nobody knows, and a password or email change answers PASSWORD_NOT_SET until a password
   * reset sets a real one. Not selected by default; profile responses show `hasPassword`.
   */
  @ApiHideProperty()
  @Column({ type: "boolean", default: true, select: false })
  password_set?: boolean;

  /**
   * Last waybill number handed out to this account. Superseded by `document_counters`;
   * still kept in step by receipt-number.ts for one release.
   */
  @ApiHideProperty()
  @Column({ type: "integer", default: 0, select: false })
  receipt_counter: number;

  /**
   * Generation of this account's access tokens: each one carries it as the `tv` claim
   * and stops working once the value moves on (logout, password change). See
   * `access-token.ts`. Not selected by default, so it never reaches profile responses.
   */
  @ApiHideProperty()
  @Column({ type: "integer", default: 0, select: false })
  token_version: number;

  @ApiHideProperty()
  @Column({ type: "varchar", length: 128, nullable: true, select: false })
  signup_utm_source?: string | null;

  @ApiHideProperty()
  @Column({ type: "varchar", length: 128, nullable: true, select: false })
  signup_utm_medium?: string | null;

  @ApiHideProperty()
  @Column({ type: "varchar", length: 128, nullable: true, select: false })
  signup_utm_campaign?: string | null;

  @ApiHideProperty()
  @Column({ type: "varchar", length: 128, nullable: true, select: false })
  signup_utm_content?: string | null;

  @ApiHideProperty()
  @Column({ type: "varchar", length: 128, nullable: true, select: false })
  signup_utm_term?: string | null;

  @ApiHideProperty()
  @Column({ type: "varchar", length: 128, nullable: true, select: false })
  signup_ref?: string | null;

  @ApiHideProperty()
  @Column({ type: "varchar", length: 255, nullable: true, select: false })
  signup_referrer_origin?: string | null;

  @ApiHideProperty()
  @Column({ type: "varchar", length: 512, nullable: true, select: false })
  signup_landing_path?: string | null;

  /**
   * When the account switched trial reminders off (unsubscribe link or Profile toggle).
   * Failed-payment emails ignore it. Read and written through `/email/preferences`.
   */
  @ApiHideProperty()
  @Column({ type: "timestamptz", nullable: true, select: false })
  lifecycle_email_opt_out_at?: Date | null;

  /** Language of account emails ('uk' | 'ru' | 'en', CHECK in the migration); null = mailer default. */
  @ApiHideProperty()
  @Column({ type: "varchar", length: 2, nullable: true, select: false })
  email_locale?: EmailLocale | null;

  @ApiHideProperty()
  @OneToMany(() => Product, (product) => product.user)
  products: Product[];

  @ApiHideProperty()
  @OneToMany(() => Recipient, (recipient) => recipient.user)
  recipients: Recipient[];

  @ApiHideProperty()
  @OneToMany(() => Order, (order) => order.user)
  orders: Order[];

  @ApiHideProperty()
  @OneToMany(() => OrderItem, (orderItem) => orderItem.user)
  orderItems: OrderItem[];

  @ApiHideProperty()
  @OneToMany(() => Receipt, (receipt) => receipt.user)
  receipts: Receipt[];

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
