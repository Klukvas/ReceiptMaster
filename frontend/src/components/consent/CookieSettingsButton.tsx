import { openConsentSettings, useAdPixelsConfigured } from "../../lib/consent";
import "./consent.css";

/**
 * Re-opens the consent banner from inside a legal text. The label comes from the page so it
 * matches the document's language. Renders nothing while the pixels are dormant.
 */
export function CookieSettingsButton({ label }: { readonly label: string }) {
  const configured = useAdPixelsConfigured();
  if (!configured) return null;
  // The paragraph is rendered here too, so a dormant page keeps no empty block.
  return (
    <p>
      <button type="button" className="consent-inline-button" onClick={openConsentSettings}>
        {label}
      </button>
    </p>
  );
}
