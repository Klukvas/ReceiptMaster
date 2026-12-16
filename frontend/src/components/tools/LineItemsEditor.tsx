import { useRef, type Dispatch, type SetStateAction } from "react";
import {
  emptyRow,
  type Row,
  type LineInput,
} from "../../lib/tools/tool-document-form";
import type { RenderField } from "./PartyFields";
export function LineItemsEditor({
  busy,
  isInvoice,
  input,
  items,
  setItems,
  error,
  clearFeedback,
}: {
  busy: boolean;
  isInvoice: boolean;
  input: RenderField;
  items: Row[];
  setItems: Dispatch<SetStateAction<Row[]>>;
  error?: string;
  clearFeedback: () => void;
}) {
  const nextId = useRef(1);
  return (
    <fieldset disabled={busy}>
      <legend>{isInvoice ? "Товари та послуги" : "Виконані роботи"}</legend>
      <p>Кількість — ціле число</p>
      {items.map((row, i) => {
        const edit = (key: keyof LineInput, value: string) =>
          setItems((list) =>
            list.map((r) => (r.id === row.id ? { ...r, [key]: value } : r)),
          );
        return (
          <div key={row.id} className="tool-row">
            <div className="tool-grid">
              {input("items." + i + ".name", "Назва позиції", {
                required: true,
                max: 200,
                value: row.name,
                onChange: (v) => edit("name", v),
              })}
              {input("items." + i + ".qty", "Кількість", {
                required: true,
                mode: "numeric",
                value: row.qty,
                onChange: (v) => edit("qty", v),
              })}
              {input("items." + i + ".price", "Ціна, грн", {
                required: true,
                mode: "decimal",
                value: row.price,
                onChange: (v) => edit("price", v),
              })}
            </div>
            {items.length > 1 && (
              <button
                type="button"
                onClick={() => {
                  setItems((list) => list.filter((r) => r.id !== row.id));
                  clearFeedback();
                }}
              >
                Видалити позицію {i + 1}
              </button>
            )}
          </div>
        );
      })}
      {items.length < 30 && (
        <button
          type="button"
          onClick={() => {
            const row = { ...emptyRow, id: nextId.current++ };
            setItems((list) => [...list, row]);
            clearFeedback();
          }}
        >
          Додати позицію
        </button>
      )}
      {error && <p role="alert">{error}</p>}
    </fieldset>
  );
}
