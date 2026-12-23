import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { getPostBySlug } from "../../../content/blog";
import { fop, hub, tools, type Tool } from "../../lib/tools/tool-registry";
import { IT_FOP_PATH } from "../../prerender/routes";
import { LandingShell } from "../landing/LandingShell";
import { SEO } from "../seo/SEO";
import { SITE_URL } from "../seo/constants";
import {
  BreadcrumbJsonLd,
  WebApplicationJsonLd,
  CollectionPageJsonLd,
} from "../seo/JsonLd";
import { ToolFaq } from "./ToolFaq";
import { ToolCta } from "./ToolCta";

interface Content {
  heading: string;
  paragraphs: string[];
  faq: string[][];
}
export function ToolLayout({
  tool,
  content,
  children,
}: {
  tool: Tool | typeof hub;
  content?: Content;
  children?: ReactNode;
}) {
  const crumbs = [
    { name: "Головна", path: "/uk" },
    { name: "Інструменти", path: hub.path },
  ];
  if (tool.slug) crumbs.push({ name: tool.h1, path: tool.path });
  return (
    <LandingShell>
      <main lang="uk" className="public-tool">
        <SEO
          lang="uk"
          fullTitle={tool.title}
          description={tool.description}
          path={tool.path}
          alternates={["uk", "x-default"].map((hreflang) => ({
            hreflang,
            href: SITE_URL + tool.path,
          }))}
        />
        <BreadcrumbJsonLd
          items={crumbs.map((c) => ({ name: c.name, url: SITE_URL + c.path }))}
        />
        {tool.slug ? (
          <WebApplicationJsonLd name={tool.h1} path={tool.path} />
        ) : (
          <CollectionPageJsonLd name={tool.h1} path={hub.path} />
        )}
        <nav aria-label="Навігаційний шлях">
          {crumbs.map((c, i) => (
            <span key={c.path}>
              {i > 0 && " / "}
              {i === crumbs.length - 1 ? (
                c.name
              ) : (
                <Link to={c.path}>{c.name}</Link>
              )}
            </span>
          ))}
        </nav>
        <h1>{tool.h1}</h1>
        {children}
        {content && (
          <article>
            <h2>{content.heading}</h2>
            {content.paragraphs.map((p) => (
              <p key={p}>{p}</p>
            ))}
            <ToolFaq faq={content.faq} />
          </article>
        )}
        {tool.slug && (
          <p>
            <ToolCta tool={tool} />
          </p>
        )}
        {tool.slug === fop.slug && (
          <p>
            <Link to={IT_FOP_PATH}>Інвойс і акт щомісяця для IT-ФОП</Link>
          </p>
        )}
        <section>
          <h2>{tool.slug ? "Інші інструменти" : "Оберіть інструмент"}</h2>
          <div className="tool-links">
            {tools
              .filter((other) => other.slug !== tool.slug)
              .map((other) => (
                <Link key={other.slug} to={other.path}>
                  {other.h1}
                </Link>
              ))}
          </div>
        </section>
        <section>
          <h2>Статті за темою</h2>
          <ul>
            {tool.relatedPosts.map((slug) => (
              <li key={slug}>
                <Link to={"/blog/" + slug}>{getPostBySlug(slug)?.title}</Link>
              </li>
            ))}
          </ul>
        </section>
      </main>
    </LandingShell>
  );
}
