import { DocumentType } from "../entities/receipt.entity";

export const PUBLIC_TOOLS = {
  "rakhunok-na-oplatu": {
    type: DocumentType.INVOICE,
    foreign: false,
    language: "uk",
    filePrefix: "rakhunok",
  },
  "akt-vykonanykh-robit": {
    type: DocumentType.ACT,
    foreign: false,
    language: "uk",
    filePrefix: "akt",
  },
  "vydatkova-nakladna": {
    type: DocumentType.WAYBILL,
    foreign: false,
    language: "uk",
    filePrefix: "nakladna",
  },
  "tovarnyi-chek": {
    type: DocumentType.SALES_RECEIPT,
    foreign: false,
    language: "uk",
    filePrefix: "chek",
  },
  "komertsiyna-propozytsiya": {
    type: DocumentType.QUOTE,
    foreign: false,
    language: "uk",
    filePrefix: "kp",
  },
  "invoice-fop": {
    type: DocumentType.INVOICE,
    foreign: true,
    language: "en",
    filePrefix: "invoice",
  },
} as const;

export type ToolDocument = keyof typeof PUBLIC_TOOLS;
