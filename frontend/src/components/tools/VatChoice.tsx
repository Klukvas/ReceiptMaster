import type { RenderField } from "./PartyFields";
export function VatChoice({
  vatPayer,
  setVat,
  input,
}: {
  vatPayer: boolean;
  setVat: (enabled: boolean) => void;
  input: RenderField;
}) {
  return (
    <>
      {" "}
      <label className="my-3">
        <span>
          <input
            type="checkbox"
            checked={vatPayer}
            onChange={(e) => setVat(e.target.checked)}
          />{" "}
          Платник ПДВ
        </span>
      </label>
      {vatPayer && (
        <>
          {input("seller.vatId", "ІПН платника ПДВ", {
            required: true,
            max: 12,
            mode: "numeric",
          })}
          <p>Ціни вказані з ПДВ</p>
        </>
      )}
    </>
  );
}
