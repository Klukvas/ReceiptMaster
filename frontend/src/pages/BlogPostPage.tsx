import React from "react";
import { useParams, Link } from "react-router-dom";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { ArrowLeft } from "lucide-react";
import { BlogPostCta } from "../components/blog/BlogPostCta";
import { BlogLayout } from "../components/blog/BlogLayout";
import { formatPostDate } from "../components/blog/format-post-date";
import { getPostBySlug, isIndexablePost } from "../../content/blog";
import { useTranslation } from "../hooks/useTranslation";
import { SEO } from "../components/seo/SEO";
import { BlogPostingJsonLd, BreadcrumbJsonLd } from "../components/seo/JsonLd";
import { SITE_URL } from "../components/seo/constants";

function getBlogAlternates(slug: string, isUk: boolean) {
  const base = isUk ? slug.replace(/-uk$/, "") : slug;
  const ukSlug = `${base}-uk`;
  return [
    { hreflang: "x-default", href: `${SITE_URL}/blog/${base}` },
    { hreflang: "en", href: `${SITE_URL}/blog/${base}` },
    { hreflang: "uk", href: `${SITE_URL}/blog/${ukSlug}` },
  ];
}

export const BlogPostPage: React.FC = () => {
  const { slug } = useParams<{ slug: string }>();
  const { t } = useTranslation();
  const post = slug ? getPostBySlug(slug) : undefined;

  if (!post) {
    return (
      <BlogLayout>
        <SEO
          title={t("blog.notFoundTitle")}
          noindex
        />
        <div className="text-center py-20">
          <h1 className="text-2xl font-bold text-content mb-4">
            {t("blog.notFoundHeading")}
          </h1>
          <Link
            to="/blog"
            className="text-accent-base hover:underline inline-flex items-center gap-2"
          >
            <ArrowLeft className="h-4 w-4" />
            {t("blog.backToBlog")}
          </Link>
        </div>
      </BlogLayout>
    );
  }

  const indexable = isIndexablePost(post);
  return (
    <BlogLayout>
      <SEO
        title={post.title}
        description={post.description}
        path={`/blog/${post.slug}`}
        type="article"
        publishedTime={post.date}
        lang={post.lang}
        noindex={indexable ? false : "follow"}
        alternates={indexable ? getBlogAlternates(post.slug, post.lang === "uk") : undefined}
      />
      <BlogPostingJsonLd
        title={post.title}
        description={post.description}
        slug={post.slug}
        datePublished={post.date}
        lang={post.lang}
      />
      <BreadcrumbJsonLd
        items={[
          { name: t("blog.home"), url: `${SITE_URL}/` },
          { name: t("blog.title"), url: `${SITE_URL}/blog` },
          {
            name: post.title,
            url: `${SITE_URL}/blog/${post.slug}`,
          },
        ]}
      />
      <article>
        <div className="mb-8">
          <div className="flex items-center gap-3 mb-4">
            <Link
              to="/blog"
              className="text-sm text-content-tertiary hover:text-content transition-colors inline-flex items-center gap-1"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              {t("blog.allArticles")}
            </Link>
          </div>
          <time className="text-sm text-content-tertiary" dateTime={post.date}>
            {formatPostDate(post.date, post.lang)}
          </time>
        </div>

        <div className="prose prose-gray dark:prose-invert max-w-none prose-headings:font-semibold prose-headings:tracking-tight prose-a:text-accent-base prose-a:no-underline hover:prose-a:underline prose-code:before:content-none prose-code:after:content-none prose-code:bg-surface-alt prose-code:px-1.5 prose-code:py-0.5 prose-code:rounded prose-code:text-sm">
          <ReactMarkdown remarkPlugins={[remarkGfm]}>
            {post.content}
          </ReactMarkdown>
        </div>
      </article>
      <BlogPostCta lang={post.lang} slug={post.slug} />
    </BlogLayout>
  );
};
