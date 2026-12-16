import { useState } from "react";
import { Link } from "react-router-dom";
import { ToolLayout } from "../../components/tools/ToolLayout";
import { amountInWords } from "../../lib/amount-in-words";
import { calculateVatBreakdown } from "../../lib/vat";
import {
  formatHryvnia,
  parseHryvniaInput,
  MAX_CENTS,
} from "../../lib/tools/money-input";
import { vat, invoice } from "../../lib/tools/tool-registry";
import content from "./content/kalkulyator-pdv.uk";

const rates = [20, 14, 7];
export default function VatCalculatorToolPage() {
  const [input, setInput] = useState("1200,00");
  const [mode, setMode] = useState<"included" | "added">("included");
  const [rate, setRate] = useState(20);
  const [notice, setNotice] = useState("");
  const cents = parseHryvniaInput(input);
  const result =
    cents === null ? null : calculateVatBreakdown(cents, { mode, rate });
  const summary = result
    ? [
        "Без ПДВ: " + formatHryvnia(result.net) + " грн",
        "ПДВ (" + rate + "%): " + formatHryvnia(result.vat) + " грн",
        "З ПДВ: " + formatHryvnia(result.gross) + " грн",
        "ПДВ прописом: " + amountInWords(result.vat, "UAH", "uk"),
      ].join("\n")
    : "";
  async function copy() {
    try {
      await navigator.clipboard.writeText(summary);
      setNotice("Скопійовано.");
    } catch {
      setNotice("Виділіть результат і скопіюйте його вручну.");
    }
  }
  return (
    <ToolLayout tool={vat} content={content}>
      <section className="tool-card" onChange={() => setNotice("")}>
        <div className="tool-grid">
          <label>
            Розрахунок
            <select
              value={mode}
              onChange={(e) =>
                setMode(e.target.value === "added" ? "added" : "included")
              }
            >
              <option value="included">Виділити з суми</option>
              <option value="added">Нарахувати зверху</option>
            </select>
          </label>
          <label>
            {mode === "included" ? "Сума з ПДВ, грн" : "Сума без ПДВ, грн"}
            <input
              inputMode="decimal"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              aria-invalid={!result}
            />
          </label>
          <label>
            Ставка ПДВ
            <select
              value={rate}
              onChange={(e) => setRate(Number(e.target.value))}
            >
              {rates.map((r) => (
                <option key={r} value={r}>
                  {r}%
                </option>
              ))}
            </select>
          </label>
        </div>
        <output className="vat-result" aria-live="polite">
          {summary ||
            "Введіть суму до мільярда гривень із точністю до копійок."}
        </output>
        <button className="tool-action" disabled={!result} onClick={copy}>
          Копіювати
        </button>
        <span role="status"> {notice}</span>
        {result &&
          rate === 20 &&
          result.gross > 0 &&
          result.gross <= MAX_CENTS && (
            <p>
              <Link to={invoice.path + "?amount=" + result.gross + "&vat=1"}>
                Рахунок на цю суму
              </Link>
            </p>
          )}
      </section>
      <h2>Нарахування ПДВ на 1 000 грн</h2>
      <table>
        <thead>
          <tr>
            <th>Ставка</th>
            <th>ПДВ, грн</th>
            <th>З ПДВ, грн</th>
          </tr>
        </thead>
        <tbody>
          {rates.map((exampleRate) => {
            const example = calculateVatBreakdown(100000, {
              rate: exampleRate,
              mode: "added",
            });
            return (
              <tr key={exampleRate}>
                <td>{exampleRate + "%"}</td>
                <td>{formatHryvnia(example.vat)}</td>
                <td>{formatHryvnia(example.gross)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </ToolLayout>
  );
}
