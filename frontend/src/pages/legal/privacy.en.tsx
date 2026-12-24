import { Link } from "react-router-dom";
import type { LegalContent } from "./types";

export const privacyEn: LegalContent = {
  title: "Privacy Policy",
  seoDescription:
    "Privacy Policy for ReceiptMaster — how we collect, use, and protect your personal data.",
  body: (
    <>
      <h2>1. Introduction</h2>
      <p>
        This Privacy Policy describes how FOP Pavlenko Andrii Volodymyrovych
        ("we","us","our"), operating as ReceiptMaster, collects, uses, and
        protects your personal data when you use our service at{" "}
        <a href="https://receiptmaster.org">receiptmaster.org</a> ("Service").
      </p>
      <p>
        We aim to protect your privacy and to handle personal data in line with
        the General Data Protection Regulation (GDPR) and applicable Ukrainian
        data protection laws.
      </p>

      <h2>2. Data Controller</h2>
      <p>The data controller responsible for your personal data is:</p>
      <ul>
        <li>
          <strong>Name:</strong> FOP Pavlenko Andrii Volodymyrovych
        </li>
        <li>
          <strong>Location:</strong> Brovary, Kyiv Oblast, Ukraine
        </li>
        <li>
          <strong>Email:</strong>
          {" "}
          <a href="mailto:receiptmaster-support@flux-lab.dev">receiptmaster-support@flux-lab.dev</a>
        </li>
      </ul>

      <h2>3. Data We Collect</h2>

      <h3>3.1 Account Data</h3>
      <p>When you register for an account, we collect:</p>
      <ul>
        <li>Email address</li>
        <li>Password (stored in hashed form, never in plain text)</li>
      </ul>

      <h3>3.2 Business Data</h3>
      <p>When you use the Service, you may provide:</p>
      <ul>
        <li>Company name and contact information</li>
        <li>Company logo</li>
        <li>Product catalog data (names, prices, descriptions)</li>
        <li>Order and transaction records</li>
        <li>Recipient/customer information</li>
        <li>
          Telegram details of customers who order through a Telegram bot (ID,
          username and name), if you use that feature
        </li>
        <li>Supplier information</li>
        <li>
          Your company's details used in documents (tax ID, legal form,
          bank name, IBAN/SWIFT, VAT number, name and position of the person
          who signs, default payment term)
        </li>
        <li>
          Details of your customers and counterparties that you enter (legal
          name, tax ID, IBAN, bank name, legal address)
        </li>
        <li>
          Documents you generate — delivery notes, quotes, payment invoices, acts of
          completed work, sales receipts, packing lists and return notes (stored as PDF files that contain the details of both
          parties as they were when the document was generated), including a
          public link to a document if you choose to share one. The reason for a
          return that you type into a return note is stored with the document
          and printed in its PDF
        </li>
        <li>
          Images of your signature and stamp, if you upload them (PNG or JPEG,
          up to 2 MB). We use them only to print them on the documents you
          generate, and we keep them in private object storage that is not
          publicly accessible. Image metadata (EXIF) is removed on upload
        </li>
      </ul>
      <p>
        <strong>Data of your customers and counterparties.</strong> You enter
        this data yourself. For it you act as the controller, and we process it
        on your behalf to provide the Service and keep it secure (including
        the security log described in section 3.3). You are responsible for
        having a legal basis for entering it and for informing the people
        concerned.
      </p>
      <p>
        <strong>Public links.</strong> A link works for anyone who has it until
        you revoke it, the document is voided, its order is cancelled, or the
        document is removed under the storage limit. We do not set an expiry
        date. The PDF opened through the link may contain details of both
        parties, such as tax numbers, the seller's bank account number (IBAN)
        and addresses. We ask search engines not to index these pages, but
        anyone who has the link can still open it.
      </p>

      <p>
        <strong>Signature and stamp images.</strong> An image you upload is
        used only to place your signature or stamp on your documents. A copy is
        embedded in each document generated afterwards, so it also appears in
        the PDF opened through that document's public link. If you delete the
        image in the Service, the stored file is erased within about 24 hours
        and the image is no longer added to new documents; the copy already
        embedded in issued documents does not change. Make sure you have the
        right to use the image you upload.
      </p>

      <h3>3.3 Usage Data</h3>
      <p>
        When you create, change or delete data in the Service, we record the
        request in a security log:
      </p>
      <ul>
        <li>IP address</li>
        <li>Browser type and version (user agent)</li>
        <li>Date and time of the request</li>
        <li>
          The data submitted with the request, except passwords, tokens and
          counterparty and bank details (tax numbers, IBAN, bank names,
          legal names, addresses), which are masked before saving
        </li>
      </ul>
      <p>
        When enabled, Cloudflare Web Analytics measures visits and load times
        without cookies. We count the initial load of public pages such as the
        home page, tools and blog. We exclude shared documents, password resets
        and the dashboard. Advertising pixels load only with your consent (section 3.7).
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

      <h3>3.4 Payment Data</h3>
      <p>
        We do <strong>not</strong> directly collect or store payment card
        information. All payment processing is handled by our payment provider,
        Creem (Armitage Labs OÜ, Estonia), which acts as the Merchant of Record.
        When you purchase a subscription, Creem collects and processes your
        payment information according to its own{" "}
        <a
          href="https://www.creem.io/privacy"
          target="_blank"
          rel="noopener noreferrer"
        >
          Privacy Policy
        </a>
        .
      </p>
      <p>
        From Creem, we receive only: your Creem customer ID, subscription
        ID, subscription status, and billing period dates. We never see your credit card number
        or bank details.
      </p>

      <h3>3.5 Service Emails and Trial Protection</h3>
      <p>
        Once service email is enabled, we send two kinds of service email about
        your account: a reminder a few days before a free trial ends, and a
        notice when a subscription payment fails. We send them to perform our
        contract with you (GDPR Article 6(1)(b)) and in our legitimate interest
        in telling you about changes to your plan (Article 6(1)(f)). You can
        switch off the trial-ending reminder with the unsubscribe link in that
        email. Failed-payment notices cannot be switched off while you have a
        paid subscription.
      </p>
      <p>
        To avoid sending the same email twice, we keep an email delivery log
        (email_deliveries). It records which kind of service email was sent to
        which account and for which period, and nothing else from the message.
        The log is kept while your account exists and is deleted with it.
      </p>
      <p>
        To prevent abuse of free trials, when a trial is requested we compute a
        keyed hash (HMAC) of your IP address and count it in a temporary store
        for 24 hours, to limit how many trials can start from one network. We
        do not store the IP address itself for this purpose and use the hash
        for nothing else.
      </p>

      <h3>3.6 Sign in with Google — disabled until we announce activation</h3>
      <p>
        Sign in with Google is disabled until we announce activation; until then none of the data described here is collected. Once enabled, you can choose to register or sign in with your Google account. Google acts as the identity provider: it confirms who you are, and we store only the email address Google reports and Google's stable account identifier (the &quot;sub&quot; value). We never request or store your contacts, profile photo or any other Google data. You can also sign in with a password, and you can ask us to disconnect Google from your account. Google processes the sign-in under its own privacy policy.
      </p>

      <h3>3.7 Advertising pixels — disabled until we announce activation</h3>
      <p>
        Advertising pixels are disabled until we announce activation; until then none of the data described here is collected. Once activated, they load only after you click Accept in our cookie banner and only on public pages such as the home page, tools, blog and legal pages, never inside your account area, on shared document links or on password reset pages.
      </p>
      <p>
        <strong>Meta Pixel.</strong> Meta Platforms Ireland Ltd and we are joint controllers (GDPR Article 26) for collecting and transmitting the pixel data: the page address (URL path), your IP address, browser and device data and the _fbp cookie ID. Meta processes the data afterwards as its own controller under its privacy policy. We send no name, email address, phone number or other account data (no advanced matching).
      </p>
      <p>
        <strong>Google tag (Google Ads).</strong> Google Ireland Ltd, together with Google LLC, receives the page address, your IP address, browser data and the _ga and _gcl_au cookie IDs as an independent controller under Google's controller terms. When you register after accepting, we report a single signup conversion without any personal details.
      </p>
      <p>
        The legal basis is your consent (GDPR Article 6(1)(a) and the ePrivacy rules on device storage). You can withdraw it at any time under &quot;Cookie settings&quot; in the footer of our site or on the Cookie Policy page; we then delete these cookies (best effort) and stop loading the tags. Meta and Google may transfer data to the US under the EU-US Data Privacy Framework or standard contractual clauses. While the pixels are active, the signup attribution record (section 3.3) is also stored only after you accept. Details are in our Cookie Policy.
      </p>

      <h2>4. How We Use Your Data</h2>
      <p>We use your personal data to:</p>
      <ul>
        <li>Provide, maintain, and improve the Service</li>
        <li>Authenticate your identity and manage your account</li>
        <li>Process subscriptions and manage billing through Creem</li>
        <li>Provide customer support and answer the emails you send us</li>
        <li>Detect and prevent fraud or abuse</li>
        <li>Comply with legal obligations</li>
      </ul>
      <p>
        We do <strong>not</strong> sell your personal data to third parties. Apart
        from the consent-based ad measurement in section 3.7, we do{" "}
        <strong>not</strong> use your data for advertising or profiling
        purposes.
      </p>

      <h2>5. Legal Basis for Processing</h2>
      <p>Under GDPR, we process your data based on:</p>
      <ul>
        <li>
          <strong>Contract performance</strong> (Art. 6(1)(b)): Processing
          necessary to provide the Service you have subscribed to
        </li>
        <li>
          <strong>Legitimate interest</strong> (Art. 6(1)(f)): Service
          improvement, security, and fraud prevention
        </li>
        <li>
          <strong>Legal obligation</strong> (Art. 6(1)(c)): Compliance with
          applicable laws and regulations
        </li>
        <li>
          <strong>Consent</strong> (Art. 6(1)(a)): advertising pixels and their cookies (section 3.7), once activated; you can withdraw it at any time
        </li>
      </ul>

      <h2>6. Third-Party Services</h2>
      <p>
        Providers and processors, including optional services when enabled.
      </p>
      <div className="overflow-x-auto">
        <table>
          <thead>
            <tr>
              <th>Service</th>
              <th>Purpose</th>
              <th>Data Shared</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Creem</td>
              <td>Payment processing (Merchant of Record)</td>
              <td>
                User ID, account email and chosen plan (you enter your payment
                details directly at Creem's checkout)
              </td>
            </tr>
            <tr>
              <td>Hetzner (hosting and object storage, Germany)</td>
              <td>Infrastructure, database, and storage of files</td>
              <td>
                All service data, including logos, signature and stamp images and generated documents
              </td>
            </tr>
            <tr>
              <td>Telegram</td>
              <td>Order and shop messages, only if you use the Telegram bot</td>
              <td>The messages the bot sends and receives</td>
            </tr>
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
              <td>Google Ireland Ltd (Sign in with Google)</td>
              <td>Identity provider when you choose to sign in with Google (activation pending)</td>
              <td>Your email address and Google account identifier</td>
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
        Each third-party service processes data according to its own privacy
        policy and is bound by applicable data protection regulations.
      </p>

      <h2>7. Data Retention</h2>
      <p>
        Cloudflare makes reports available for six months. We limit error events,
        availability checks and alerts to the time needed to investigate
        incidents, subject to provider retention settings. Reports use the records
        still available when we run them.
      </p>
      <p>We retain your data as follows:</p>
      <ul>
        <li>
          <strong>Account data:</strong> Retained for the duration of your
          account. You can ask us to delete your account by email; we delete it
          from our live systems within 30 days of the request. Backup copies
          are removed when the backups expire.
        </li>
        <li>
          <strong>Business data:</strong> Retained for the duration of your
          account and deleted together with it. Products and orders you delete
          are only hidden from you until then.
        </li>
        <li>
          <strong>Documents:</strong> We keep a limited number of the most recent generated documents of each type;
          the number depends on your plan and is shown in Settings &rarr;
          Subscription. Generating a new document over that limit affects the
          oldest one of the same type. A delivery note, quote, sales receipt or
          packing list is permanently removed together with its PDF file and
          public link. A payment invoice, act of completed work or return note
          keeps its record and number, but its PDF file and public link are
          removed. Voided and failed documents are not affected by the limit.
          Removed PDF files are deleted from storage shortly afterwards. We are not an
          archive, so save copies of the documents you are required to keep.
        </li>
        <li>
          <strong>Signature and stamp images:</strong> Kept until you delete
          them or delete your account. After you delete one, the file is erased
          from storage within about 24 hours. The copy embedded in documents
          already generated remains in those documents and in their public
          links until the document is deleted or removed under your plan&apos;s
          document limit. A failed document whose content was already
          prepared may keep the earlier signature or stamp if you retry it.
          Backup copies are removed when the backups expire.
        </li>
        <li>
          <strong>Email delivery log:</strong> Kept while your account exists
          and deleted with it. The trial-protection counter is deleted
          automatically after 24 hours.
        </li>
        <li>
          <strong>Security logs:</strong> Kept while your account exists and
          deleted together with your data.
        </li>
        <li>
          <strong>Billing records:</strong> Creem, as Merchant of Record,
          keeps these as required by applicable tax and accounting laws
          (7 years for accounting records under Estonian law). We keep only your Creem customer and
          subscription IDs and the subscription status.
        </li>
      </ul>

      <h2>8. Your Rights</h2>
      <p>Under GDPR, you have the following rights:</p>
      <ul>
        <li>
          <strong>Right of access:</strong> Request a copy of the personal data
          we hold about you
        </li>
        <li>
          <strong>Right to rectification:</strong> Request correction of
          inaccurate personal data
        </li>
        <li>
          <strong>Right to erasure:</strong> Request deletion of your personal
          data ("right to be forgotten")
        </li>
        <li>
          <strong>Right to restriction:</strong> Request restriction of
          processing of your personal data
        </li>
        <li>
          <strong>Right to data portability:</strong> Request your data in a
          structured, commonly used, machine-readable format
        </li>
        <li>
          <strong>Right to object:</strong> Object to processing of your
          personal data based on legitimate interests
        </li>
        <li>
          <strong>Right to withdraw consent:</strong> Where processing is based
          on consent, you may withdraw it at any time
        </li>
      </ul>
      <p>
        To exercise any of these rights, contact us at{" "}
        <a href="mailto:receiptmaster-support@flux-lab.dev">receiptmaster-support@flux-lab.dev</a>. We will
        respond to your request within 30 days.
      </p>

      <h2>9. Cookies</h2>
      <p>
        We use browser storage. Our own code sets no cookies except one strictly necessary cookie, rm_google_binding, used only while you sign in with or connect Google once that feature is activated (section 3.6). Creem may set cookies at checkout. Once activated, and only after you accept, Meta Pixel and the Google tag may set advertising cookies (section 3.7). See our{" "}
        <Link to="/cookie-policy">Cookie Policy</Link>.
      </p>

      <h2>10. Data Security</h2>
      <p>
        We implement appropriate technical and organizational measures to
        protect your data, including:
      </p>
      <ul>
        <li>Encryption of data in transit (TLS/HTTPS)</li>
        <li>Secure password hashing (bcrypt)</li>
        <li>Regular security updates</li>
        <li>Access controls and authentication mechanisms</li>
        <li>Row-level security in the database</li>
      </ul>
      <p>
        While we strive to protect your data, no method of transmission over the
        Internet or electronic storage is 100% secure. We cannot guarantee
        absolute security.
      </p>

      <h2>11. International Data Transfers</h2>
      <p>
        Our servers are in Germany. Providers including Creem and its partners,
        Cloudflare, Telegram and, once activated, Meta and Google may process data outside Ukraine or the
        EEA, including in the US. For restricted transfers we require an
        applicable adequacy decision or safeguards such as standard contractual
        clauses; Meta and Google rely on the EU-US Data Privacy Framework or standard contractual clauses. Contact us for details.
      </p>

      <h2>12. Children's Privacy</h2>
      <p>
        The Service is not intended for children under 18 years of age. We do
        not knowingly collect personal data from children. If you believe a
        child has provided us with personal data, please contact us and we will
        delete it.
      </p>

      <h2>13. Changes to This Policy</h2>
      <p>
        We may update this Privacy Policy from time to time. We will notify you
        of material changes by posting them on this page and, where possible, by
        email at least 30 days before they take effect. The "Last updated" date at the top of this page
        indicates when this policy was last revised.
      </p>

      <h2>14. Contact Us</h2>
      <p>
        If you have any questions about this Privacy Policy or our data
        practices, please contact us:
      </p>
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
      <p>
        If you are unsatisfied with our response, you have the right to lodge a
        complaint with a supervisory authority, including the Ukrainian
        Parliament Commissioner for Human Rights (Ombudsman).
      </p>
    
    </>
  ),
};
