import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { Results } from "./support/runner.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const origin = "https://receiptmaster.org";
const landings = { "/": "en", "/uk": "uk", "/ru": "ru" };
const keywords = { en: "Invoice", uk: "ФОП", ru: "Счёт" };
const toolPaths = [
  "/tools",
  "/tools/suma-propysom",
  "/tools/rakhunok-na-oplatu",
  "/tools/akt-vykonanykh-robit",
  "/tools/vydatkova-nakladna",
  "/tools/tovarnyi-chek",
  "/tools/komertsiyna-propozytsiya",
  "/tools/kalkulyator-pdv",
  "/tools/invoice-fop",
];
const legal = ["/terms", "/privacy", "/refund-policy", "/cookie-policy"];
const itFop = "/uk/it-fop";
const trialLabel = "Збережіть реквізити — 14 днів Start безкоштовно";
const trialConditions = [
  "Пробний період триває 14 днів.",
  "Платіжна картка не потрібна.",
  "Один пробний період на одну особу й один обліковий запис.",
  "Після 14 днів обліковий запис автоматично повертається на тариф Free.",
  "Автоматичного списання коштів немає.",
];

const excluded = new Set([
  "multi-language-receipts",
  "inventory-tracking-guide",
  "revenue-analytics",
  "customer-management-crm",
  "order-management-tips",
  "automate-business-finances",
  "digital-invoicing-eu",
  "pdf-receipt-templates",
  "sha256-receipt-verification",
].flatMap((slug) => [slug, slug + "-uk"]));

const sameMembers = (actual, expected) =>
  actual.length === expected.length &&
  new Set(actual).size === actual.length &&
  expected.every((value) => actual.includes(value));

async function markdownSlugs() {
  const dir = new URL("../content/blog/", import.meta.url);
  const files = (await readdir(dir)).filter((name) => name.endsWith(".md"));
  return Promise.all(files.map(async (file) => {
    const raw = await readFile(new URL(file, dir), "utf8");
    const frontmatter = raw.match(/^---\n([\s\S]*?)\n---\n/)?.[1];
    const slug = frontmatter?.match(/^slug:[ \t]*["']?([a-z0-9-]+)["']?[ \t]*$/m)?.[1];
    if (!slug || file !== slug + ".md") throw new Error("Invalid blog slug in " + file);
    return slug;
  }));
}

export async function run() {
  const results = new Results("site prerender");
  const inventory = await markdownSlugs();
  const listed = inventory.filter((slug) => !excluded.has(slug));
  results.check(
    "all nine excluded pairs exist in Markdown",
    [...excluded].every((slug) => inventory.includes(slug)),
  );
  const template = await readFile(
    new URL("../index.html", import.meta.url),
    "utf8",
  );
  for (const enabled of [true, false]) {
    const vite = await createServer({
      root,
      define: {
        "import.meta.env.VITE_BILLING_ENABLED": JSON.stringify(String(enabled)),
      },
      server: { middlewareMode: true, hmr: false, ws: false, watch: null },
      ssr: { noExternal: ["react-helmet-async"] },
    });
    try {
      const { prerenderTargets, renderToDocument, buildSitemap } =
        await vite.ssrLoadModule("/src/prerender/render.tsx");
      const { blogPosts } = await vite.ssrLoadModule("/content/blog/index.ts");
      const { PLAN_PRICES_USD } = await vite.ssrLoadModule(
        "/src/components/seo/constants.ts",
      );
      const { UAH_PER_USD_APPROX } = await vite.ssrLoadModule(
        "/src/lib/plan-catalog.ts",
      );
      const registered = blogPosts.map((p) => p.slug);
      results.check(
        "registered slugs match the Markdown inventory exactly",
        sameMembers(registered, inventory),
        JSON.stringify(registered),
      );
      const common = [
        ...Object.keys(landings),
        itFop,
        ...legal,
        ...toolPaths,
        "/blog",
      ];
      const targets = prerenderTargets.map((t) => t.path);
      results.check(
        "every public path including excluded articles has exactly one target",
        sameMembers(targets, [...common, ...inventory.map((slug) => "/blog/" + slug)]),
        JSON.stringify(targets),
      );
      const sitemap = buildSitemap();
      const locations = [...sitemap.matchAll(/<loc>(.*?)<\/loc>/g)].map(
        (m) => m[1],
      );
      results.check(
        "sitemap contains exactly the public paths minus excluded articles",
        sameMembers(locations, [
          ...common.map((path) => origin + path),
          ...listed.map((slug) => origin + "/blog/" + slug),
        ]),
        JSON.stringify(locations),
      );
      results.check(
        "each listed post carries its publication date in the sitemap",
        blogPosts.filter((p) => !excluded.has(p.slug)).every((p) =>
          sitemap.includes(
            `<loc>${origin}/blog/${p.slug}</loc><lastmod>${p.date}</lastmod>`,
          ),
        ),
        "missing or incorrect lastmod",
      );

      for (const lang of ["en", "uk", "ru"]) {
        const html = await renderToDocument(template, { path: "/blog", lang });
        const links = [...html.matchAll(/href="\/blog\/([^"]+)"/g)].map((m) => m[1]);
        results.check(
          lang + ": blog list contains only eligible articles in the expected language",
          sameMembers(links, listed.filter((slug) => slug.endsWith("-uk") === (lang === "uk"))),
          JSON.stringify(links),
        );
      }

      for (const target of prerenderTargets) {
        const { path, lang } = target;
        if (!enabled && !landings[path] && !toolPaths.includes(path) && path !== itFop) continue;
        const html = await renderToDocument(template, target);
        const title = html.match(/<title[^>]*>(.*?)<\/title>/)?.[1];
        const hidden = path.startsWith("/blog/") && excluded.has(path.slice("/blog/".length));
        const robots = html.match(/<meta\b[^>]*name="robots"[^>]*>/gi) ?? [];
        const correctIndexing = hidden
          ? robots.length === 1 && robots[0].includes('content="noindex, follow"') &&
            !/rel="(?:canonical|alternate)"/i.test(html)
          : html.includes(`rel="canonical" href="${origin}${path}"`) &&
            !robots.some((tag) => /noindex/i.test(tag));
        results.check(
          `${path}: title, language, indexing and heading`,
          title?.endsWith(" — ReceiptMaster") &&
            html.includes(`<html lang="${lang}">`) &&
            correctIndexing &&
            html.includes("<h1"),
          JSON.stringify({ lang, title }),
        );

        if (!legal.includes(path))
          results.check(
            path + ": footer links to tools",
            /<footer[\s\S]*?href="\/tools"/.test(html),
          );
        if (toolPaths.includes(path)) {
          const schema = [
            ...html.matchAll(
              /<script type="application\/ld\+json">(.*?)<\/script>/gs,
            ),
          ].map((m) => JSON.parse(m[1]));
          const hasType = (type) => schema.some((s) => s["@type"] === type);
          const alternates = [
            ...html.matchAll(
              /rel="alternate" hreflang="([^"]+)" href="([^"]+)"/gi,
            ),
          ];
          results.check(
            path + ": Ukrainian metadata and breadcrumbs",
            lang === "uk" &&
              alternates.length === 2 &&
              ["uk", "x-default"].every((code) =>
                alternates.some((m) => m[1] === code && m[2] === origin + path),
              ) &&
              (html.match(/<h1\b/g) ?? []).length === 1 &&
              hasType("BreadcrumbList") &&
              hasType(path === "/tools" ? "CollectionPage" : "WebApplication"),
          );
          if (path !== "/tools") {
            if (
              !path.endsWith("/suma-propysom") &&
              !path.endsWith("/kalkulyator-pdv")
            ) {
              results.check(
                path + ": date and price start empty in prerendered form",
                html.includes('name="issueDate" value=""') &&
                  html.includes('name="items.0.price" value=""'),
              );
            }
            const faq =
              schema.find((s) => s["@type"] === "FAQPage")?.mainEntity ?? [];
            const visible = [
              ...html.matchAll(
                /<details><summary>(.*?)<\/summary><p>(.*?)<\/p><\/details>/gs,
              ),
            ];
            results.check(
              path + ": visible FAQ matches schema",
              faq.length > 0 &&
                faq.length === visible.length &&
                faq.every(
                  (q, i) =>
                    q.name === visible[i][1] &&
                    q.acceptedAnswer.text === visible[i][2],
                ),
            );
            if (path.endsWith("/invoice-fop"))
              results.check(
                path + ": FAQ covers payment acceptance and intermediary banks",
                visible.some(([, , answer]) =>
                  answer.includes("Payment constitutes acceptance"),
                ) &&
                  visible.some(([, question]) =>
                    /банк-посередник.*\?/i.test(question),
                  ),
              );
          }
          if (path.endsWith("/suma-propysom"))
            results.check(
              "static worked example",
              html.includes(
                "<td>Одна тисяча двісті п’ятдесят гривень 50 копійок</td>",
              ),
            );
          if (path.endsWith("/kalkulyator-pdv")) {
            const paragraphs = [...html.matchAll(/<p>([^<]*)<\/p>/g)].map(
              (match) => match[1],
            );
            results.check(
              path + ": visible text explains zero-rated exports and VAT rates",
              paragraphs.some((text) =>
                /експорт[^.!?]*\b0%|\b0%[^.!?]*експорт/i.test(text),
              ) &&
                ["20%", "14%", "7%"].every((rate) =>
                  paragraphs.some((text) => text.includes(rate)),
                ),
            );
            results.check(
              "static VAT example",
              html.includes(
                "<tr><td>14%</td><td>140,00</td><td>1140,00</td></tr>",
              ),
            );
          }
          const registerLabel = {
            "/tools/vydatkova-nakladna":
              "Видаткові накладні із замовлень з автонумерацією — безкоштовно",
          }[path];
          if (registerLabel)
            results.check(
              path + " registration CTA with billing " + enabled,
              enabled
                ? html.includes(`href="${path}?auth=register&amp;plan=start"`) &&
                    html.includes(trialLabel) &&
                    !html.includes(registerLabel)
                : html.includes(`href="${path}?auth=register"`) &&
                    html.includes(registerLabel) &&
                    !html.includes(`${path}?auth=register&amp;plan=start`) &&
                    !html.includes(trialLabel),
            );
          const startLabel = {
            "/tools/akt-vykonanykh-robit": "Рахунок + акт щомісяця в 1 клік",
            "/tools/invoice-fop": "Інвойс + акт щомісяця в 1 клік",
            "/tools/komertsiyna-propozytsiya":
              "Комерційні пропозиції й рахунки в 1 клік",
          }[path];
          if (startLabel)
            results.check(
              path + " CTA follows billing " + enabled,
              html.includes(
                enabled ? trialLabel : startLabel + " — зареєструйтеся",
              ) &&
                html.includes(
                  'href="' +
                    path +
                    "?auth=register" +
                    (enabled ? "&amp;plan=start" : "") +
                    '"',
                ),
            );
        }
        if (toolPaths.includes(path))
          results.check(
            path + ": links to the IT-FOP landing only from the invoice-fop tool",
            html.includes(`href="${itFop}"`) === path.endsWith("/invoice-fop"),
          );
        if (path === itFop) {
          results.check(
            itFop + ": document details claim with billing " + enabled,
            html.includes(
              "Збережіть реквізити ФОП один раз. IBAN, банк і SWIFT можна додати до рахунку, а дані підписанта — до акта.",
            ),
          );
          const title = html.match(/<title[^>]*>(.*?)<\/title>/)?.[1];
          results.check(
            itFop + ": Ukrainian, self-canonical, no hreflang, own title and h1",
            lang === "uk" &&
              html.includes('<html lang="uk">') &&
              html.includes(`rel="canonical" href="${origin}${itFop}"`) &&
              !/rel="alternate"/i.test(html) &&
              title === "Інвойс і акт щомісяця для IT-ФОП — ReceiptMaster" &&
              /<h1[^>]*>Інвойс і акт щомісяця для IT-ФОП<\/h1>/.test(html) &&
              (html.match(/<h1\b/g) ?? []).length === 1,
            title,
          );
          results.check(
            itFop + ": prerendering keeps the self-hosted font preload",
            html.includes(
              '<link rel="preload" href="/src/assets/fonts/manrope-cyrillic-wght-normal.woff2" as="font" type="font/woff2" crossorigin',
            ),
          );
          results.check(
            itFop + ": links to the invoice-fop tool without UTM",
            html.includes('href="/tools/invoice-fop"') && !/href="[^"]*utm_/.test(html),
          );
          results.check(
            itFop + ": CTA and trial conditions follow billing " + enabled,
            enabled
              ? html.includes(`href="${itFop}?auth=register&amp;plan=start"`) &&
                  html.includes("14 днів тарифу Start безкоштовно") &&
                  trialConditions.every((condition) => html.includes(condition))
              : html.includes(`href="${itFop}?auth=register"`) &&
                  !html.includes("plan=start") &&
                  !html.includes("14 днів"),
          );
        }
        if (path.startsWith("/blog/")) {
          const landing = lang === "en" ? "/" : "/" + lang;
          results.check(
            `${path}: registration link follows the article language`,
            html.includes(`href="${landing}?auth=register"`),
            "missing CTA",
          );
        }
        if (!landings[path]) continue;
        const locale = JSON.parse(
          await readFile(
            `${root}/src/locales/${lang}/translation.json`,
            "utf8",
          ),
        );
        const docs = [
          ...html.matchAll(
            /<script type="application\/ld\+json">(.*?)<\/script>/gs,
          ),
        ].map((m) => JSON.parse(m[1]));
        const offers = docs.find(
          (doc) => doc["@type"] === "SoftwareApplication",
        )?.offers;
        const alternates = [
          ...html.matchAll(
            /rel="alternate" hreflang="([^"]*)" href="([^"]*)"/gi,
          ),
        ];
        results.check(
          `${path}: keyword title and four reciprocal alternates`,
          lang === landings[path] &&
            title.includes(keywords[lang]) &&
            alternates.length === 4 &&
            [...Object.entries(landings), ["/", "x-default"]].every(
              ([url, language]) =>
                alternates.some(
                  ([, code, href]) =>
                    code === language && href === origin + url,
                ),
            ),
          title,
        );
        const faq = locale.landing.faq;
        results.check(
          `${path}: localized FAQ and pricing, billing=${enabled}`,
          html.includes(faq.title) &&
            Object.entries(faq)
              .filter(([key]) => key !== "title")
              .every(
                ([key, item]) =>
                  html.includes(item.question) === (key !== "paid" || enabled),
              ) &&
            (html.match(/<summary\b/g) ?? []).length === (enabled ? 7 : 6) &&
            html.includes('class="landing-pricing-grid"') === enabled,
          "FAQ or pricing mismatch",
        );
        results.check(
          `${path}: UAH estimates follow billing and locale`,
          html.includes("≈ 375 ₴") === (enabled && path !== "/") &&
            html.includes("≈ 790 ₴") === (enabled && path !== "/") &&
            (path !== "/" || !/≈ [\d ]+ ₴/.test(html)),
        );
        if (enabled && path !== "/") {
          const note = locale.pricing.uahNote.replace(
            "{{rate}}",
            String(UAH_PER_USD_APPROX),
          );
          const estimates = (html.match(/≈ [\d ]+ ₴/g) ?? []).length;
          const notes = html.split(note).length - 1;
          results.check(
            `${path}: every UAH estimate carries the USD-charge note`,
            estimates > 0 && estimates <= notes,
            JSON.stringify({ estimates, notes }),
          );
        }
        const plans = enabled ? ["free", "pro", "business"] : ["free"];
        results.check(
          `${path}: offers and visible prices, billing=${enabled}`,
          offers?.length === plans.length &&
            plans.every((plan, i) => {
              const offer = offers[i];
              return (
                offer["@type"] === "Offer" &&
                offer.name === ["Free", "Start", "Pro"][i] &&
                offer.price === PLAN_PRICES_USD[plan] &&
                offer.priceCurrency === "USD" &&
                locale.landing.pricing[plan].price === "$" + offer.price &&
                (plan === "free" ||
                  offer.priceSpecification?.billingDuration === "P1M")
              );
            }),
          JSON.stringify(offers),
        );
      }
    } finally {
      await vite.close();
    }
  }
  return results;
}
