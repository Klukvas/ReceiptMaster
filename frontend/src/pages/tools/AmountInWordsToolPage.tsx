import { useState } from "react";
import { Link } from "react-router-dom";
import { amountInWords } from "../../lib/amount-in-words";
import { parseHryvniaInput } from "../../lib/tools/money-input";
import { suma, invoice } from "../../lib/tools/tool-registry";
import { ToolLayout } from "../../components/tools/ToolLayout";
import content from "./content/suma-propysom.uk";

export default function AmountInWordsToolPage() {
  const [input, setInput] = useState("1 250,50");
  const [notice, setNotice] = useState("");
  const cents = parseHryvniaInput(input);
  const words = cents === null ? "" : amountInWords(cents, "UAH", "uk");
  async function copy() {
    try {
      await navigator.clipboard.writeText(words);
      setNotice("Скопійовано.");
    } catch {
      setNotice("Виділіть результат і скопіюйте його вручну.");
    }
  }
  return (
    <ToolLayout tool={suma} content={content}>
      <section className="tool-card">
        <label>
          Сума у гривнях
          <input
            inputMode="decimal"
            value={input}
            onChange={(e) => {
              setInput(e.target.value);
              setNotice("");
            }}
          />
        </label>
        <output aria-live="polite">
          {words || "Введіть суму з точністю до двох знаків після коми."}
        </output>
        <button className="tool-action" disabled={!words} onClick={copy}>
          Копіювати
        </button>
        <span role="status"> {notice}</span>
        {cents !== null && cents > 0 && (
          <p>
            <Link to={invoice.path + "?amount=" + cents}>
              Рахунок на цю суму
            </Link>
          </p>
        )}
      </section>
      <h2>Приклади запису</h2>
      <table>
        <thead>
          <tr>
            <th>Сума, грн</th>
            <th>Запис словами</th>
          </tr>
        </thead>
        <tbody>
          {["1,01", "2,05", "1 250,50"].map((s) => (
            <tr key={s}>
              <td>{s}</td>
              <td>{amountInWords(parseHryvniaInput(s)!, "UAH", "uk")}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </ToolLayout>
  );
}
