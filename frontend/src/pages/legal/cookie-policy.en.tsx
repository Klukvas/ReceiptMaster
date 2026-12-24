import { CookieSettingsButton } from "../../components/consent/CookieSettingsButton";
import type { LegalContent } from "./types";

export const cookiePolicyEn: LegalContent = {
  title: "Cookie Policy",
  seoDescription:
    "Cookie Policy for ReceiptMaster — how we use cookies and local storage on our platform.",
  body: (
    <>
      <h2>1. What Are Cookies</h2>
      <p>
        Cookies are small text files placed on your device when you visit a
        website. They are widely used to make websites work efficiently and to
        provide information to website operators.
      </p>
      <p>
        This Cookie Policy explains how ReceiptMaster (
        <a href="https://receiptmaster.org">receiptmaster.org</a>), operated by
        FOP Pavlenko Andrii Volodymyrovych, uses cookies and similar
        technologies.
      </p>

      <h2>2. Cookies We Use</h2>
      <p>
        Our own code sets <strong>no</strong> cookies, except one strictly
        necessary cookie used only while you sign in with or connect Google,
        once that feature is activated (section 2.1). Staying signed in and
        remembering your preferences rely on your browser's local storage
        instead (see section 3). Other cookies may come only from our payment
        provider, described below, and, once activated and only after you click
        Accept, from the advertising tags described in section 5.
      </p>

      <h3>2.1 Strictly necessary cookie — disabled until we announce activation</h3>
      <p>
        Sign in with Google is disabled until we announce activation; until
        then this cookie is never set. Once activated, we set it only when you
        choose to sign in with or connect Google. It binds the sign-in to the
        browser that started it, so nobody else can complete it in your name.
        It is strictly necessary for that security check, so it needs no
        consent and is not covered by the cookie banner.
      </p>
      <div className="overflow-x-auto">
        <table>
          <thead>
            <tr>
              <th>Name</th>
              <th>Provider</th>
              <th>Purpose</th>
              <th>Lifetime</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>rm_google_binding</td>
              <td>ReceiptMaster (first party)</td>
              <td>Binds a Google sign-in or account connection to the browser that started it (security)</td>
              <td>About 10 minutes; deleted when sign-in completes</td>
            </tr>
          </tbody>
        </table>
      </div>

      <h3>2.2 Third-Party Cookies</h3>
      <p>
        When billing is enabled and you pay, you are taken to the checkout page
        hosted by Creem on its own site, where Creem may set cookies for payment processing and fraud prevention.
        These cookies are governed by{" "}
        <a
          href="https://www.creem.io/privacy"
          target="_blank"
          rel="noopener noreferrer"
        >
          Creem's Privacy Notice
        </a>
        .
      </p>

      <h3>2.3 Third-Party Resources</h3>
      <p>
        Our pages load their fonts from our own server. No font requests go to
        Google or any other third party.
      </p>

      <h2>3. Browser Storage</h2>
      <p>
        We use your browser's local storage and session storage, which work
        like cookies but are not sent to our servers with every request. They
        hold:
      </p>
      <ul>
        <li>
          Sign-in tokens (an access token and a refresh token) — keep you
          signed in to your account
        </li>
        <li>Your theme (light/dark) and language choices</li>
        <li>Table settings, such as rows per page and visible columns</li>
        <li>
          The signup attribution record described in section 4
        </li>
        <li>
          Your cookie choice (<code>rm.consent.v1</code>): whether you accepted or rejected advertising cookies, the version of the choice and when you made it. It is not a cookie and stays until you change your choice or clear your browser's site data
        </li>
        <li>
          Short-lived session storage flags, for example a notice that your
          session expired, and a guard that stops the page from reloading
          repeatedly after an update; these disappear when you close the tab
        </li>
      </ul>
      <p>
        Local storage data remains on your device until you sign out (which
        removes the sign-in tokens) or clear your browser's site data.
      </p>

      <h2>4. Measurement and reliability</h2>
      <p>
        When enabled, Cloudflare Web Analytics measures visits and load times
        without cookies. We count the initial load of public pages such as the
        home page, tools and blog. We exclude shared documents, password resets
        and the dashboard. Advertising pixels load only if you accept them (see section 5).
      </p>
      <p>
        Signup attribution is disabled until we announce activation and the notice
        period ends. While disabled, we neither read nor write this record. Once
        enabled, we will remember the first public visit, including direct visits,
        in our own localStorage without a cookie. The record contains the landing
        path without query or fragment, campaign tags (UTM and ref) and the
        external referring site’s origin only. It expires after 90 days. You can
        clear it in your browser. On successful signup we remove the local copy
        and keep the source on your account until account deletion. While
        advertising cookies are active, we store this record only after you
        accept them and never if you reject them.
      </p>
      <p>
        We use our own account, document, checkout and subscription records to
        count how many people register, create a first document, start checkout
        and become paying customers. These aggregate reports help us improve
        signup and evaluate campaigns. We mask signup attribution in security
        logs.
      </p>
      <p>
        Our legitimate interests under GDPR Article 6(1)(f) are improving the
        service, measuring campaign results and detecting outages and errors. You
        may object at any time on grounds relating to your situation by emailing
        us below. Where device storage requires consent, we must obtain it before
        use.
      </p>
      <p>
        Providers and processors, including optional services when enabled.
      </p>
      <div className="overflow-x-auto">
        <table>
          <thead>
            <tr>
              <th>Provider</th>
              <th>Purpose</th>
              <th>Data</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Cloudflare Web Analytics</td>
              <td>Public page statistics</td>
              <td>Page path, referrer, browser and performance metrics</td>
            </tr>
            <tr>
              <td>Sentry (EU)</td>
              <td>Diagnose application errors</td>
              <td>Error reports scrubbed of personal details and tokens before sending. No session replay or tracing.</td>
            </tr>
            <tr>
              <td>External uptime monitor</td>
              <td>Detect outages</td>
              <td>Public health check status and response time</td>
            </tr>
            <tr>
              <td>Telegram</td>
              <td>
                Operator-only alerts when webhook processing, receipt or PDF
                generation, or rendering in anonymous tools fails
              </td>
              <td>Failure category, internal identifier and plan. No customer data.</td>
            </tr>
            <tr>
              <td>Resend / Brevo</td>
              <td>Transactional email processors (activation pending)</td>
              <td>Recipient email and message content once enabled</td>
            </tr>
            <tr>
              <td>Meta Platforms Ireland Ltd (Meta Pixel)</td>
              <td>Ad measurement and retargeting as joint controller, only after you accept (activation pending)</td>
              <td>Page address, IP address, browser data and the _fbp cookie ID</td>
            </tr>
            <tr>
              <td>Google Ireland Ltd (Google tag, Google Ads)</td>
              <td>Visit and conversion measurement as independent controller, only after you accept (activation pending)</td>
              <td>Page address, IP address, browser data and the _ga and _gcl_au cookie IDs</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p>
        Cloudflare makes reports available for six months. We limit error events,
        availability checks and alerts to the time needed to investigate
        incidents, subject to provider retention settings. Reports use the records
        still available when we run them.
      </p>
      <p>
        Our servers are in Germany. Providers including Creem and its partners,
        Cloudflare, Telegram and, once activated, Meta and Google may process data outside Ukraine or the
        EEA, including in the US. For restricted transfers we require an
        applicable adequacy decision or safeguards such as standard contractual
        clauses; Meta and Google rely on the EU-US Data Privacy Framework or standard contractual clauses. Contact us for details.
      </p>

      <h2>5. Advertising and measurement cookies — disabled until we announce activation</h2>
      <p>
        These features are disabled until we announce activation; until then none of the data described here is collected, no consent banner is shown and none of these cookies are set.
      </p>
      <p>
        Once we activate them, a banner asks every visitor first, with equally prominent Accept and Reject buttons. Only after you click Accept do we load Meta Pixel (Meta Platforms Ireland Ltd) and the Google tag (Google Ireland Ltd), which may then set the cookies below. Without a choice, or after Reject, nothing loads. The tags run only on public pages such as the home page, tools, blog and these policies, never inside your account area, on shared document links or on password reset pages. They never receive your account details, documents or signup attribution.
      </p>
      <div className="overflow-x-auto">
        <table>
          <thead>
            <tr>
              <th>Name</th>
              <th>Provider</th>
              <th>Purpose</th>
              <th>Lifetime</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>_fbp</td>
              <td>Meta Platforms Ireland Ltd</td>
              <td>Recognises your browser to measure and retarget Meta ads</td>
              <td>About 90 days</td>
            </tr>
            <tr>
              <td>_ga, _ga_&lt;id&gt;</td>
              <td>Google Ireland Ltd</td>
              <td>Distinguishes visitors and visits for measurement</td>
              <td>Up to 2 years</td>
            </tr>
            <tr>
              <td>_gcl_au</td>
              <td>Google Ireland Ltd</td>
              <td>Links ad clicks to visits and signups (conversions)</td>
              <td>About 90 days</td>
            </tr>
            <tr>
              <td>rm.consent.v1 (localStorage, not a cookie)</td>
              <td>ReceiptMaster (first party)</td>
              <td>Remembers whether you accepted or rejected</td>
              <td>Until you change your choice or clear your browser's site data</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p>
        Legal basis: your consent (GDPR Article 6(1)(a) and the ePrivacy rules on storing information on your device). Meta is joint controller with us for the pixel data and Google is an independent controller; our Privacy Policy explains both.
      </p>
      <p>
        To withdraw your consent, open &quot;Cookie settings&quot; in the footer of our site or on the Cookie Policy page and choose Reject. We then delete these cookies (best effort, as a site cannot see every cookie a browser keeps) and reload the page without the tags. You can also delete them in your browser settings (section 6).
      </p>
      <CookieSettingsButton label="Open cookie settings" />

      <h2>6. Managing Cookies</h2>
      <p>
        You can control and delete cookies through your browser settings. Most
        browsers allow you to:
      </p>
      <ul>
        <li>View and delete existing cookies</li>
        <li>Block all cookies or third-party cookies</li>
        <li>Set preferences for specific websites</li>
      </ul>
      <p>
        With all cookies blocked, the Service works except Sign in with Google
        (once activated), which needs the strictly necessary cookie in section
        2.1; blocking also keeps the advertising tags from storing cookies, although
        blocking Creem's cookies may prevent the checkout from working. Clearing your browser's site data for receiptmaster.org
        signs you out and resets your saved preferences.
      </p>
      <p>For instructions on managing cookies in your browser:</p>
      <ul>
        <li>
          <a
            href="https://support.google.com/chrome/answer/95647"
            target="_blank"
            rel="noopener noreferrer"
          >
            Google Chrome
          </a>
        </li>
        <li>
          <a
            href="https://support.mozilla.org/en-US/kb/cookies-information-websites-store-on-your-computer"
            target="_blank"
            rel="noopener noreferrer"
          >
            Mozilla Firefox
          </a>
        </li>
        <li>
          <a
            href="https://support.apple.com/en-us/HT201265"
            target="_blank"
            rel="noopener noreferrer"
          >
            Safari
          </a>
        </li>
        <li>
          <a
            href="https://support.microsoft.com/en-us/microsoft-edge/delete-cookies-in-microsoft-edge-63947406-40ac-c3b8-57b9-2a946a29ae09"
            target="_blank"
            rel="noopener noreferrer"
          >
            Microsoft Edge
          </a>
        </li>
      </ul>

      <h2>7. Changes to This Policy</h2>
      <p>
        We will post material changes here and, where possible, notify you by
        email at least 30 days before they take effect. We update the date above
        when we revise this policy.
      </p>

      <h2>8. Contact</h2>
      <p>If you have questions about our use of cookies, please contact us:</p>
      <ul>
        <li>
          <strong>Email:</strong>
          {" "}
          <a href="mailto:receiptmaster-support@flux-lab.dev">receiptmaster-support@flux-lab.dev</a>
        </li>
        <li>
          <strong>Operator:</strong> FOP Pavlenko Andrii Volodymyrovych
        </li>
        <li>
          <strong>Location:</strong> Brovary, Kyiv Oblast, Ukraine
        </li>
      </ul>
    
    </>
  ),
};
