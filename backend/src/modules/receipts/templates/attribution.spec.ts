import { PLAN_LIMITS } from "../../subscription/config/plans.config";
import { planBranding, withAttribution } from "./attribution";

describe("document attribution line", () => {
  const page = "<html><body><div class='container'>doc</div></body></html>";

  it.each([
    ["rakhunok-na-oplatu", "tool_rakhunok"],
    ["akt-vykonanykh-robit", "tool_akt"],
  ] as const)("preserves the full %s markup", (slug, campaign) => {
    expect(withAttribution(page, "uk", slug)).toBe(
      `<html><body><div class='container'>doc</div><div class="rm-attribution" style="margin:12px 0 0;text-align:center;font:9px/1.4 Arial,Helvetica,sans-serif;color:#8a8a8a;break-inside:avoid;page-break-inside:avoid">Сформовано безкоштовним генератором ReceiptMaster. ReceiptMaster не перевіряє особу продавця та реквізити.<br><a href="https://receiptmaster.org/tools/${slug}?utm_source=receiptmaster&amp;utm_medium=pdf&amp;utm_campaign=${campaign}" style="color:inherit;text-decoration:none">Створено в ReceiptMaster · receiptmaster.org</a></div></body></html>`,
    );
  });

  it.each([
    [
      "en",
      `<html><body><div class='container'>doc</div><div class="rm-attribution" style="margin:12px 0 0;text-align:center;font:9px/1.4 Arial,Helvetica,sans-serif;color:#8a8a8a;break-inside:avoid;page-break-inside:avoid"><a href="https://receiptmaster.org/?utm_source=receiptmaster&amp;utm_medium=pdf&amp;utm_campaign=made_with" style="color:inherit;text-decoration:none">Made with ReceiptMaster · receiptmaster.org</a></div></body></html>`,
    ],
    [
      "uk",
      `<html><body><div class='container'>doc</div><div class="rm-attribution" style="margin:12px 0 0;text-align:center;font:9px/1.4 Arial,Helvetica,sans-serif;color:#8a8a8a;break-inside:avoid;page-break-inside:avoid"><a href="https://receiptmaster.org/uk?utm_source=receiptmaster&amp;utm_medium=pdf&amp;utm_campaign=made_with" style="color:inherit;text-decoration:none">Створено в ReceiptMaster · receiptmaster.org</a></div></body></html>`,
    ],
    [
      "ru",
      `<html><body><div class='container'>doc</div><div class="rm-attribution" style="margin:12px 0 0;text-align:center;font:9px/1.4 Arial,Helvetica,sans-serif;color:#8a8a8a;break-inside:avoid;page-break-inside:avoid"><a href="https://receiptmaster.org/ru?utm_source=receiptmaster&amp;utm_medium=pdf&amp;utm_campaign=made_with" style="color:inherit;text-decoration:none">Создано в ReceiptMaster · receiptmaster.org</a></div></body></html>`,
    ],
  ])("preserves the full %s markup", (language, expected) => {
    expect(withAttribution(page, language)).toBe(expected);
  });

  it.each([
    ["rakhunok-na-oplatu", "tool_rakhunok"],
    ["akt-vykonanykh-robit", "tool_akt"],
  ] as const)("prints the disclaimer and link for %s", (slug, campaign) => {
    const html = withAttribution(page, "uk", slug);
    expect(html).toContain(
      "Сформовано безкоштовним генератором ReceiptMaster. ReceiptMaster не перевіряє особу продавця та реквізити.",
    );
    expect(html).toContain(
      `href="https://receiptmaster.org/tools/${slug}?utm_source=receiptmaster&amp;utm_medium=pdf&amp;utm_campaign=${campaign}"`,
    );
  });

  it("goes last in the body, after the template's own content", () => {
    const html = withAttribution(page, "en");

    expect(html).toMatch(
      /doc<\/div><div class="rm-attribution"[^>]*><a [^>]+>Made with ReceiptMaster · receiptmaster\.org<\/a><\/div><\/body><\/html>$/,
    );
  });

  it.each([
    ["en", "Made with ReceiptMaster"],
    ["uk", "Створено в ReceiptMaster"],
    ["ru", "Создано в ReceiptMaster"],
    ["de", "Made with ReceiptMaster"],
  ])("uses the document language (%s)", (language, text) => {
    const html = withAttribution(page, language);
    expect(html).toContain(text);
    expect(html).toContain(
      `href="https://receiptmaster.org/${language === "uk" || language === "ru" ? language : ""}?utm_source=receiptmaster&amp;utm_medium=pdf&amp;utm_campaign=made_with"`,
    );
    expect(html).not.toContain("src=");
  });

  it("is appended when the markup has no closing body tag", () => {
    expect(withAttribution("<p>doc</p>", "en")).toMatch(
      /^<p>doc<\/p><div class="rm-attribution"/,
    );
  });

  it("uses only the last closing body tag", () => {
    const html = withAttribution("<pre></body></pre><p>x</p></body>", "en");

    expect(html.indexOf("rm-attribution")).toBeGreaterThan(
      html.indexOf("<p>x"),
    );
  });
});

describe("plan branding", () => {
  it("free: no logo, no signature, with the service line", () => {
    expect(planBranding(PLAN_LIMITS.free)).toEqual({
      allowsLogo: false,
      allowsSignoff: false,
      hasAttribution: true,
    });
  });

  it.each(["pro", "business"] as const)(
    "%s: own branding and no service line",
    (plan) => {
      expect(planBranding(PLAN_LIMITS[plan])).toEqual({
        allowsLogo: true,
        allowsSignoff: true,
        hasAttribution: false,
      });
    },
  );
});

it.each([
  ["tovarnyi-chek", "tool_chek"],
  ["komertsiyna-propozytsiya", "tool_kp"],
  ["invoice-fop", "tool_invoice_fop"],
] as const)(
  "uses the catalogue language and campaign for %s",
  (tool, campaign) => {
    const english = tool === "invoice-fop";
    const html = withAttribution("<body></body>", english ? "uk" : "en", tool);
    expect(html).toContain(
      `/tools/${tool}?utm_source=receiptmaster&amp;utm_medium=pdf&amp;utm_campaign=${campaign}`,
    );
    expect(
      html.includes("Generated with the free ReceiptMaster generator."),
    ).toBe(english);
    expect(html.includes("Сформовано безкоштовним генератором")).toBe(!english);
  },
);
