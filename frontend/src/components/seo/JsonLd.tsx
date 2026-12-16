import React from "react";
import { Helmet } from "react-helmet-async";
import { SITE_URL, DEFAULT_DESCRIPTION, PLAN_PRICES_USD } from "./constants";
import { useBilling } from "../../providers/BillingProvider";
import { SUPPORT_EMAIL } from "../../lib/support";

interface JsonLdProps {
  readonly data: Record<string, unknown>;
}

function safeJsonLd(data: Record<string, unknown>): string {
  return JSON.stringify(data)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026");
}

const JsonLd: React.FC<JsonLdProps> = ({ data }) => (
  <Helmet>
    <script type="application/ld+json">{safeJsonLd(data)}</script>
  </Helmet>
);

export const OrganizationJsonLd: React.FC = () => (
  <JsonLd
    data={{
      "@context": "https://schema.org",
      "@type": "Organization",
      name: "ReceiptMaster",
      url: SITE_URL,
      logo: `${SITE_URL}/logo-icon.svg`,
      contactPoint: {
        "@type": "ContactPoint",
        email: SUPPORT_EMAIL,
        contactType: "customer support",
      },
    }}
  />
);

export const WebSiteJsonLd: React.FC = () => (
  <JsonLd
    data={{
      "@context": "https://schema.org",
      "@type": "WebSite",
      name: "ReceiptMaster",
      url: SITE_URL,
      description: DEFAULT_DESCRIPTION,
      inLanguage: ["en", "uk", "ru"],
    }}
  />
);

export const SoftwareAppJsonLd: React.FC = () => {
  const { billingEnabled } = useBilling();
  const offers = [
    {
      "@type": "Offer",
      name: "Free",
      price: PLAN_PRICES_USD.free,
      priceCurrency: "USD",
    },
  ];
  const monthlyOffer = (name: string, price: number) => ({
    "@type": "Offer",
    name,
    price,
    priceCurrency: "USD",
    priceSpecification: {
      "@type": "UnitPriceSpecification",
      price,
      priceCurrency: "USD",
      billingDuration: "P1M",
    },
  });
  return (
    <JsonLd
      data={{
        "@context": "https://schema.org",
        "@type": "SoftwareApplication",
        name: "ReceiptMaster",
        applicationCategory: "BusinessApplication",
        operatingSystem: "Web",
        url: SITE_URL,
        offers: billingEnabled
          ? [
              ...offers,
              monthlyOffer("Start", PLAN_PRICES_USD.pro),
              monthlyOffer("Pro", PLAN_PRICES_USD.business),
            ]
          : offers,
        description:
          "Cloud-based platform for creating, managing and sharing PDF business documents: waybills, quotes, invoices, acts of completed work, sales receipts, packing lists and return notes.",
      }}
    />
  );
};

interface BlogPostingJsonLdProps {
  readonly title: string;
  readonly description: string;
  readonly slug: string;
  readonly datePublished: string;
  readonly lang: string;
}

export const BlogPostingJsonLd: React.FC<BlogPostingJsonLdProps> = ({
  title,
  description,
  slug,
  datePublished,
  lang,
}) => (
  <JsonLd
    data={{
      "@context": "https://schema.org",
      "@type": "BlogPosting",
      headline: title,
      description,
      url: `${SITE_URL}/blog/${slug}`,
      datePublished,
      inLanguage: lang,
      publisher: {
        "@type": "Organization",
        name: "ReceiptMaster",
        url: SITE_URL,
        logo: {
          "@type": "ImageObject",
          url: `${SITE_URL}/logo-icon.svg`,
        },
      },
      mainEntityOfPage: {
        "@type": "WebPage",
        "@id": `${SITE_URL}/blog/${slug}`,
      },
    }}
  />
);

interface BreadcrumbJsonLdProps {
  readonly items: ReadonlyArray<{
    readonly name: string;
    readonly url: string;
  }>;
}

export const BreadcrumbJsonLd: React.FC<BreadcrumbJsonLdProps> = ({
  items,
}) => (
  <JsonLd
    data={{
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: items.map((item, index) => ({
        "@type": "ListItem",
        position: index + 1,
        name: item.name,
        item: item.url,
      })),
    }}
  />
);

export function WebApplicationJsonLd({
  name,
  path,
}: {
  name: string;
  path: string;
}) {
  return (
    <JsonLd
      data={{
        "@context": "https://schema.org",
        "@type": "WebApplication",
        name,
        url: SITE_URL + path,
        applicationCategory: "BusinessApplication",
        operatingSystem: "Web",
        inLanguage: "uk",
        isAccessibleForFree: true,
        offers: { "@type": "Offer", price: 0, priceCurrency: "UAH" },
      }}
    />
  );
}

export function FaqPageJsonLd({ faq }: { faq: readonly string[][] }) {
  return (
    <JsonLd
      data={{
        "@context": "https://schema.org",
        "@type": "FAQPage",
        mainEntity: faq.map(([name, text]) => ({
          "@type": "Question",
          name,
          acceptedAnswer: { "@type": "Answer", text },
        })),
      }}
    />
  );
}

export function CollectionPageJsonLd({
  name,
  path,
}: {
  name: string;
  path: string;
}) {
  return (
    <JsonLd
      data={{
        "@context": "https://schema.org",
        "@type": "CollectionPage",
        name,
        url: SITE_URL + path,
        inLanguage: "uk",
      }}
    />
  );
}
