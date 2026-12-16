import { Link } from "react-router-dom";
import i18n from "../../lib/i18n";
import { landingPathFor } from "../../lib/landing-locale";
import type { LanguageCode } from "../../lib/languages";
import { relatedToolFor } from "../../lib/tools/tool-registry";

export function BlogPostCta({ lang, slug }: { lang: LanguageCode; slug: string }) {
  const tool = relatedToolFor(slug);
  const t = i18n.getFixedT(lang);
  return (
    <aside lang={lang} className="mt-10 border-t border-[var(--color-border)] pt-6">
      {tool && <Link className="block mb-3 underline" to={tool.path}>{tool.h1}</Link>}
      <p className="mb-3">{t("blog.cta.prompt")}</p>
      <Link className="landing-btn-primary" to={`${landingPathFor(lang)}?auth=register`}>
        {t("blog.cta.register")}
      </Link>
    </aside>
  );
}
