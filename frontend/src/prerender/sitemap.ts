import { blogPosts, isIndexablePost } from "../../content/blog";
import { SITE_URL } from "../components/seo/constants";
import { LANDING_PATHS } from "../lib/landing-locale";
import { BLOG_LIST_PATH, IT_FOP_PATH, LEGAL_PATHS } from "./routes";
import { hub, tools } from "../lib/tools/tool-registry";

export function buildSitemap(): string {
  const entry = (path: string, date?: string) =>
    `  <url><loc>${SITE_URL}${path}</loc>${date ? `<lastmod>${date}</lastmod>` : ""}</url>`;
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...LANDING_PATHS.map((path) => entry(path)),
    entry(IT_FOP_PATH),
    ...[hub, ...tools].map(tool => entry(tool.path, tool.updated)),
    entry(BLOG_LIST_PATH),
    ...blogPosts.filter(isIndexablePost).map(({ slug, date }) => entry(`${BLOG_LIST_PATH}/${slug}`, date)),
    ...LEGAL_PATHS.map((path) => entry(path)),
    "</urlset>",
    "",
  ].join("\n");
}
