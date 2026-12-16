import { FaqPageJsonLd } from "../seo/JsonLd";
export function ToolFaq({ faq }: { faq: string[][] }) {
  return (
    <>
      <h2>Поширені запитання</h2>
      <FaqPageJsonLd faq={faq} />
      {faq.map(([q, a]) => (
        <details key={q}>
          <summary>{q}</summary>
          <p>{a}</p>
        </details>
      ))}
    </>
  );
}
