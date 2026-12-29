import {
  Check,
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
} from "typeorm";

import type { DocumentConfig } from "../document-config";
import type { TaxIdKind } from "../../../common/utils/ua-requisites.util";

export type BusinessMode = "goods" | "service";

@Entity("user_settings")
@Check(
  "CHK_user_settings_business_mode",
  `"business_mode" IN ('goods', 'service')`,
)
export class UserSettings {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ unique: true })
  userId: string;

  @Column({ default: "standard" })
  templateId: string;

  @Column({ nullable: true })
  companyName: string;

  @Column({ nullable: true })
  companyAddress: string;

  @Column({ nullable: true })
  companyEmail: string;

  @Column({ nullable: true })
  companyPhone: string;

  @Column({ nullable: true })
  companyTaxId: string;

  @Column({ nullable: true })
  companyIban: string;

  @Column({ nullable: true })
  companySwift: string;

  @Column({ nullable: true })
  companyWebsite: string;

  @Column({ nullable: true })
  companyTagline: string;

  // Counterparty requisites. They live in columns only, never in document_config, so
  // frozen snapshots and their hashes do not depend on them.
  @Column({ type: "varchar", length: 10, nullable: true })
  companyTaxIdKind: TaxIdKind | null;

  @Column({ type: "varchar", length: 64, nullable: true })
  companyLegalForm: string | null;

  @Column({ type: "varchar", length: 200, nullable: true })
  companyBankName: string | null;

  @Column({ type: "boolean", nullable: true })
  companyVatPayer: boolean | null;

  @Column({ type: "varchar", length: 12, nullable: true })
  companyVatId: string | null;

  @Column({ type: "varchar", length: 255, nullable: true })
  companySignatoryName: string | null;

  @Column({ type: "varchar", length: 255, nullable: true })
  companySignatoryPosition: string | null;

  @Column({ type: "integer", nullable: true })
  defaultPaymentTermDays: number | null;

  @Column({ nullable: true })
  receiptTitle: string | null;

  @Column({ default: "en" })
  templateLanguage: string;

  @Column({ nullable: true })
  footerText: string;

  @Column({ nullable: true })
  subFooterText: string;

  @Column({ nullable: true })
  headerText: string;

  @Column({ type: "varchar", length: 7, nullable: true })
  primaryColor: string;

  @Column({ type: "varchar", length: 500, nullable: true })
  paymentTerms: string;

  @Column({ type: "varchar", length: 500, nullable: true })
  deliveryTerms: string;

  @Column({ default: false })
  onboardingCompleted: boolean;

  @Column({ name: "business_mode", type: "text", default: "goods" })
  businessMode: BusinessMode;

  @Column({ default: false })
  autoGenerateReceipt: boolean;

  @Column({ type: "jsonb", nullable: true })
  document_config: DocumentConfig | null;

  @Column({ type: "integer", default: 0 })
  document_config_revision: number;

  @Column({ type: "uuid", nullable: true })
  logo_asset_id: string | null;

  /** Account-level signature and stamp images (document_assets of that kind). */
  @Column({ type: "uuid", nullable: true, select: false })
  signature_asset_id: string | null;

  @Column({ type: "uuid", nullable: true, select: false })
  stamp_asset_id: string | null;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
