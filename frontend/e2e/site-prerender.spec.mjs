import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { Results } from "./support/runner.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const origin = "https://receiptmaster.org";
const landings = { "/": "en", "/uk": "uk", "/ru": "ru" };
const keywords = { en: "Invoice", uk: "ФОП", ru: "Счёт" };
const toolPaths = ["/tools", "/tools/suma-propysom", "/tools/rakhunok-na-oplatu", "/tools/akt-vykonanykh-robit"];
const legal = ["/terms", "/privacy", "/refund-policy", "/cookie-policy"];

export async function run() {
  const results = new Results("site prerender");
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
      const expected = [
        ...Object.keys(landings),
        ...legal, ...toolPaths,
        "/blog",
        ...blogPosts.map((p) => "/blog/" + p.slug),
      ];
      const sitemap = buildSitemap();
      const locations = [...sitemap.matchAll(/<loc>(.*?)<\/loc>/g)].map(
        (m) => m[1],
      );
      results.check(
        "every public page has a target and one sitemap URL",
        expected.length === prerenderTargets.length &&
          expected.length === locations.length &&
          expected.every(
            (p) =>
              locations.includes(origin + p) &&
              prerenderTargets.some((t) => t.path === p),
          ),
        JSON.stringify(locations),
      );
      results.check(
        "each post carries its publication date in the sitemap",
        blogPosts.every((p) =>
          sitemap.includes(
            `<loc>${origin}/blog/${p.slug}</loc><lastmod>${p.date}</lastmod>`,
          ),
        ),
        "missing or incorrect lastmod",
      );

      for (const target of prerenderTargets) {
        const { path, lang } = target;
        if (!enabled && !landings[path] && !toolPaths.includes(path)) continue;
        const html = await renderToDocument(template, target);
        const title = html.match(/<title[^>]*>(.*?)<\/title>/)?.[1];
        results.check(
          `${path}: title, language, canonical and heading`,
          title?.endsWith(" — ReceiptMaster") &&
            html.includes(`<html lang="${lang}">`) &&
            html.includes(`rel="canonical" href="${origin}${path}"`) &&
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
            const article = html.match(/<article>(.*?)<\/article>/s)?.[1] ?? "";
            const words = article.replace(/<script[^>]*>.*?<\/script>/gs, "").replace(/<[^>]+>/g, " ").trim().split(/\s+/).length;
            results.check(path + ": Ukrainian guide and FAQ length", words >= 400 && words <= 700, String(words));
            if (!path.endsWith("/suma-propysom")) {
              results.check(path + ": date and price start empty in prerendered form",
                html.includes('name="issueDate" value=""') && html.includes('name="items.0.price" value=""'));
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
              faq.length >= 4 &&
                faq.length <= 6 &&
                faq.length === visible.length &&
                faq.every(
                  (q, i) =>
                    q.name === visible[i][1] &&
                    q.acceptedAnswer.text === visible[i][2],
                ),
            );
          }
          if (path.endsWith("/suma-propysom"))
            results.check(
              "static worked example",
              html.includes("<td>Одна тисяча двісті п’ятдесят гривень 50 копійок</td>"),
            );
          if (path.endsWith("/akt-vykonanykh-robit"))
            results.check(
              "act CTA follows billing " + enabled,
              html.includes(
                "Рахунок + акт щомісяця в 1 клік — " +
                  (enabled ? "Start" : "зареєструйтеся"),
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
        results.check(`${path}: UAH estimates follow billing and locale`,
          html.includes("≈ 375 ₴") === (enabled && path !== "/") &&
          html.includes("≈ 790 ₴") === (enabled && path !== "/") &&
          (path !== "/" || !/≈ [\d ]+ ₴/.test(html)));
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
