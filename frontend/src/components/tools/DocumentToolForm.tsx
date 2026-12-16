import { useEffect, useReducer, useRef, useState, type FormEvent } from "react";
import { amountInWords } from "../../lib/amount-in-words";
import { documentToday } from "../../lib/document-clock";
import { downloadPdf } from "../../lib/pdf-utils";
import {
  formatHryvnia,
  MAX_CENTS,
  priceFromQuery,
} from "../../lib/tools/money-input";
import {
  emptyRow,
  buildToolDocumentRequest,
  lineCents,
  serverFormField,
  type FieldErrors,
} from "../../lib/tools/tool-document-form";
import { renderDocument } from "../../lib/tools/tool-api";
import { profiles, currencies } from "../../lib/tools/tool-form-profiles";
import { invoice, type DocumentToolInfo } from "../../lib/tools/tool-registry";
import { PartyFields, type FieldOptions } from "./PartyFields";
import { LineItemsEditor } from "./LineItemsEditor";
import { PdfResultPanel } from "./PdfResultPanel";

export function DocumentToolForm({ tool }: { tool: DocumentToolInfo }) {
  const profile = profiles[tool.slug];
  const [fields, setFields] = useReducer(
    (state: Record<string, string>, patch: Record<string, string>) => ({
      ...state,
      ...patch,
    }),
    { "buyer.name": profile.defaultBuyer, currency: currencies[0] },
  );
  const currency = profile.isForeign ? fields.currency : "UAH";
  const [items, setItems] = useState([emptyRow]);

  const [vatPayer, setVat] = useState(false);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [filename, setFilename] = useState("");
  const lock = useRef(false);

  useEffect(() => {
    setFields({ issueDate: documentToday(undefined) });
    if (tool.slug !== invoice.slug) return;
    const query = new URLSearchParams(window.location.search);
    const price = priceFromQuery(query.get("amount"));
    if (price) setItems([{ ...emptyRow, price }]);
    if (query.get("vat") === "1") setVat(true);
  }, [tool.slug]);

  const amounts = items.map(lineCents);
  const total = amounts.includes(null)
    ? null
    : amounts.reduce<number>((sum, n) => sum + (n ?? 0), 0);
  function input(key: string, label: string, options: FieldOptions = {}) {
    return (
      <label>
        {label}
        {options.required && " *"}
        <input
          name={key}
          type={options.type ?? "text"}
          inputMode={options.mode}
          required={options.required}
          maxLength={options.max}
          aria-invalid={Boolean(errors[key])}
          aria-describedby={errors[key] ? key + "-error" : undefined}
          value={options.value ?? fields[key] ?? ""}
          onChange={(event) => {
            const value = event.target.value;
            if (options.onChange) options.onChange(value);
            else setFields({ [key]: value });
          }}
        />
        {errors[key] && <small id={key + "-error"}>{errors[key]}</small>}
      </label>
    );
  }
  function clearFeedback() {
    setErrors({});
    setFilename("");
    setNotice("");
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (lock.current) return;
    const form = event.currentTarget;
    const result = buildToolDocumentRequest(
      tool.slug,
      { fields, items, vatPayer },
      documentToday(undefined),
    );
    setErrors(result.errors);
    setNotice("");
    setFilename("");
    const focus = (key: string) => {
      const field = form.elements.namedItem(key);
      if (field instanceof HTMLElement) field.focus();
    };
    if (Object.keys(result.errors).length) {
      focus(Object.keys(result.errors)[0]);
      setNotice("Перевірте позначені поля.");
      return;
    }
    lock.current = true;
    setBusy(true);
    try {
      const response = await renderDocument(result.request);
      if (response.blob) {
        downloadPdf(response.blob, response.filename);
        setFilename(response.filename);
      } else {
        setNotice(response.message);
        if (response.field) {
          const key = serverFormField(response.field);
          setErrors({ [key]: response.message });
          focus(key);
        }
      }
    } catch {
      setNotice(
        "Не вдалося завантажити PDF. Перевірте з’єднання і спробуйте ще раз.",
      );
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return (
    <form noValidate onSubmit={submit} onChange={clearFeedback}>
      <fieldset disabled={busy}>
        <legend>Документ</legend>
        <div className="tool-grid">
          {input("number", "Номер документа", { max: 30 })}
          {input("issueDate", "Дата складання", { type: "date" })}
          {profile.isForeign && (
            <label>
              Валюта *
              <select
                required
                name="currency"
                value={currency}
                onChange={(e) => setFields({ currency: e.target.value })}
                aria-invalid={Boolean(errors.currency)}
                aria-describedby={
                  errors.currency ? "currency-error" : undefined
                }
              >
                {currencies.map((code) => (
                  <option key={code}>{code}</option>
                ))}
              </select>
              {errors.currency && (
                <small id="currency-error">{errors.currency}</small>
              )}
            </label>
          )}
          {profile.hasInvoiceTerms &&
            input("invoice.paymentTermDays", "Строк оплати, днів", {
              mode: "numeric",
            })}
          {profile.hasQuote && (
            <>
              {input("quote.validUntil", "Пропозиція дійсна до", {
                type: "date",
              })}
              {input("quote.paymentTerms", "Умови оплати", { max: 300 })}
              {input("quote.deliveryTerms", "Умови доставки", { max: 300 })}
            </>
          )}
          {profile.hasActDetails && (
            <>
              {input("act.contractRef", "Договір", { max: 200 })}
              {input("act.periodFrom", "Початок періоду", { type: "date" })}
              {input("act.periodTo", "Кінець періоду", { type: "date" })}
            </>
          )}
        </div>
      </fieldset>
      <PartyFields
        busy={busy}
        profile={profile}
        input={input}
        vatPayer={vatPayer}
        setVat={setVat}
      />
      <LineItemsEditor
        busy={busy}
        profile={profile}
        currency={currency}
        items={items}
        setItems={setItems}
        input={input}
        error={errors.items}
        clearFeedback={clearFeedback}
      />
      <output aria-live="polite">
        {total !== null && total <= MAX_CENTS
          ? "Разом: " +
            formatHryvnia(total) +
            (profile.isForeign ? " " + currency + ". " : " грн. ") +
            amountInWords(total, currency, profile.isForeign ? "en" : "uk")
          : "Заповніть кількість і ціну для розрахунку підсумку."}
      </output>
      {profile.hasActDetails && (
        <p>
          Текст акта: «Роботи виконано в повному обсязі, сторони претензій одна
          до одної не мають.» Акт потребує підписів обох сторін.
        </p>
      )}
      <label hidden style={{ display: "none" }}>
        Вебсайт
        <input
          name="website"
          tabIndex={-1}
          autoComplete="off"
          value={fields.website ?? ""}
          onChange={(e) => setFields({ website: e.target.value })}
        />
      </label>
      <p>
        Документ сформовано користувачем. Перевірте реквізити. Дані не
        зберігаються на сервері.
      </p>
      <button className="tool-action" disabled={busy}>
        {busy ? "Готуємо PDF…" : "Завантажити PDF"}
      </button>
      {notice && <p role="alert">{notice}</p>}
      {filename && <PdfResultPanel filename={filename} tool={tool} />}
    </form>
  );
}
