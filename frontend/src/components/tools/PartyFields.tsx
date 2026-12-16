import type { ReactNode } from "react";
import type { FormProfile } from "../../lib/tools/tool-form-profiles";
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
  profile,
  input,
  vatPayer,
  setVat,
}: {
  busy: boolean;
  profile: FormProfile;
  input: RenderField;
  vatPayer: boolean;
  setVat: (enabled: boolean) => void;
}) {
  return (
    <>
      {" "}
      <fieldset disabled={busy}>
        <legend>{profile.legends[0]}</legend>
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
          {input("seller.address", "Адреса", {
            max: 300,
            required: profile.isForeign,
          })}
          {profile.showsBankDetails && (
            <>
              {input("seller.iban", "IBAN", {
                required: profile.needsIban,
                max: 64,
              })}
              {input("seller.bankName", "Назва банку", {
                max: profile.isForeign ? 120 : 200,
                required: profile.isForeign,
              })}
              {profile.isForeign &&
                input("seller.swift", "SWIFT/BIC", { max: 11, required: true })}
            </>
          )}
          {profile.needsSignatory && (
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
        {!profile.isForeign && (
          <VatChoice vatPayer={vatPayer} setVat={setVat} input={input} />
        )}
      </fieldset>
      <fieldset disabled={busy}>
        <legend>{profile.legends[1]}</legend>
        <div className="tool-grid">
          {input("buyer.name", "Назва або повне ім’я", {
            required: true,
            max: 200,
          })}
          {!profile.isForeign &&
            input("buyer.taxId", "ЄДРПОУ або РНОКПП", {
              mode: "numeric",
              max: 10,
            })}
          {input("buyer.address", "Адреса", {
            max: 300,
            required: profile.isForeign,
          })}
        </div>
      </fieldset>
    </>
  );
}
