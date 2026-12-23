import { Link } from "react-router-dom";
import { LandingShell } from "../components/landing/LandingShell";
import { SEO } from "../components/seo/SEO";
import { ToolFaq } from "../components/tools/ToolFaq";
import { useBilling } from "../providers/BillingProvider";
import {
  IT_FOP_PATH,
  faq,
  features,
  hero,
  planNote,
  registerCta,
  seo,
  steps,
  toolLink,
} from "./landing-it-fop/content";
import { TrialOffer } from "./landing-it-fop/TrialOffer";

/**
 * Paid-traffic landing for IT sole proprietors (/uk/it-fop). Ukrainian only, so it has no
 * hreflang alternates; it reuses the public tool page styles (tools.css).
 */
export default function ItFopLandingPage() {
  const { billingEnabled } = useBilling();
  return (
    <LandingShell>
      <main lang="uk" className="public-tool">
        <SEO
          lang="uk"
          fullTitle={seo.title}
          description={seo.description}
          path={IT_FOP_PATH}
        />
        <h1>{hero.h1}</h1>
        <p>{hero.lead}</p>
        {billingEnabled ? (
          <TrialOffer />
        ) : (
          <p>
            <Link className="tool-action inline-block" to="?auth=register">
              {registerCta}
            </Link>
          </p>
        )}

        <section aria-labelledby="it-fop-features">
          <h2 id="it-fop-features">Що є в ReceiptMaster</h2>
          <div className="tool-grid">
            {features.map(({ title, text }) => (
              <div key={title} className="tool-card">
                <h3 className="mb-2 text-lg font-semibold">{title}</h3>
                <p>{text}</p>
              </div>
            ))}
          </div>
          {billingEnabled && <p>{planNote}</p>}
        </section>

        <section aria-labelledby="it-fop-steps">
          <h2 id="it-fop-steps">Як це працює</h2>
          <ol className="list-decimal space-y-2 pl-5">
            {steps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
        </section>

        <p>
          <Link to={toolLink.path}>{toolLink.text}</Link>
        </p>

        <ToolFaq faq={faq} />
      </main>
    </LandingShell>
  );
}
