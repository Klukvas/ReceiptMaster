import type { ReactNode } from "react";
import { VatChoice } from "./VatChoice";
export type FieldOptions = {
  required?: boolean;
  type?: string;
  max?: number;
  value?: string;
  onChange?: (value: string) => void;
  mode?: "numeric" | "decimal";
};
export type RenderField = (
  key: string,
  label: string,
  options?: FieldOptions,
) => ReactNode;
export function PartyFields({
  busy,
  isInvoice,
  input,
  vatPayer,
  setVat,
}: {
  busy: boolean;
  isInvoice: boolean;
  input: RenderField;
  vatPayer: boolean;
  setVat: (enabled: boolean) => void;
}) {
  return (
    <>
      {" "}
      <fieldset disabled={busy}>
        <legend>{isInvoice ? "Продавець" : "Виконавець"}</legend>
        <div className="tool-grid">
          {input("seller.name", "Назва або повне ім’я", {
            required: true,
            max: 200,
          })}
          {input("seller.taxId", "ЄДРПОУ або РНОКПП", {
            required: true,
            mode: "numeric",
            max: 10,
          })}
          {input("seller.address", "Адреса", { max: 300 })}
          {input("seller.iban", "IBAN", { required: isInvoice, max: 64 })}
          {input("seller.bankName", "Назва банку", { max: 200 })}
          {!isInvoice && (
            <>
              {input("seller.signatoryName", "Ім’я підписанта", {
                required: true,
                max: 100,
              })}
              {input("seller.signatoryPosition", "Посада підписанта", {
                required: true,
                max: 100,
              })}
            </>
          )}
        </div>
        <VatChoice vatPayer={vatPayer} setVat={setVat} input={input} />
      </fieldset>
      <fieldset disabled={busy}>
        <legend>{isInvoice ? "Покупець" : "Замовник"}</legend>
        <div className="tool-grid">
          {input("buyer.name", "Назва або повне ім’я", {
            required: true,
            max: 200,
          })}
          {input("buyer.taxId", "ЄДРПОУ або РНОКПП", {
            mode: "numeric",
            max: 10,
          })}
          {input("buyer.address", "Адреса", { max: 300 })}
        </div>
      </fieldset>
    </>
  );
}
