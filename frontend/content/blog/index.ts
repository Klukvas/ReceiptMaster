// English
import gettingStarted from './getting-started.md?raw';
import pdfReceiptTemplates from './pdf-receipt-templates.md?raw';
import automateBusinessFinances from './automate-business-finances.md?raw';
import sha256ReceiptVerification from './sha256-receipt-verification.md?raw';
import orderManagementTips from './order-management-tips.md?raw';
import multiLanguageReceipts from './multi-language-receipts.md?raw';
import inventoryTrackingGuide from './inventory-tracking-guide.md?raw';
import revenueAnalytics from './revenue-analytics.md?raw';
import digitalInvoicingEu from './digital-invoicing-eu.md?raw';
import customerManagementCrm from './customer-management-crm.md?raw';
import actOfCompletedWork from './act-of-completed-work.md?raw';
import invoiceNumberingRules from './invoice-numbering-rules.md?raw';
import howToFillInAWaybill from './how-to-fill-in-a-waybill.md?raw';
import markupVsMargin from './markup-vs-margin.md?raw';
import amountInWordsInvoice from './amount-in-words-invoice.md?raw';
import howToWriteAQuotation from './how-to-write-a-quotation.md?raw';
import packingListWhatToInclude from './packing-list-what-to-include.md?raw';
import rakhunokFakturaInvoiceDifference from './rakhunok-faktura-invoice-difference.md?raw';
import monthlyInvoiceActFop from './monthly-invoice-act-fop.md?raw';
import salesReceiptWithoutCashRegister from './sales-receipt-without-cash-register.md?raw';
import bestInvoicingSoftwareUkraine2027 from './best-invoicing-software-ukraine-2027.md?raw';
import invoiceForeignClientFop from './invoice-foreign-client-fop.md?raw';

// Ukrainian
import gettingStartedUk from './getting-started-uk.md?raw';
import pdfReceiptTemplatesUk from './pdf-receipt-templates-uk.md?raw';
import automateBusinessFinancesUk from './automate-business-finances-uk.md?raw';
import sha256ReceiptVerificationUk from './sha256-receipt-verification-uk.md?raw';
import orderManagementTipsUk from './order-management-tips-uk.md?raw';
import multiLanguageReceiptsUk from './multi-language-receipts-uk.md?raw';
import inventoryTrackingGuideUk from './inventory-tracking-guide-uk.md?raw';
import revenueAnalyticsUk from './revenue-analytics-uk.md?raw';
import digitalInvoicingEuUk from './digital-invoicing-eu-uk.md?raw';
import customerManagementCrmUk from './customer-management-crm-uk.md?raw';
import actOfCompletedWorkUk from './act-of-completed-work-uk.md?raw';
import invoiceNumberingRulesUk from './invoice-numbering-rules-uk.md?raw';
import howToFillInAWaybillUk from './how-to-fill-in-a-waybill-uk.md?raw';
import markupVsMarginUk from './markup-vs-margin-uk.md?raw';
import amountInWordsInvoiceUk from './amount-in-words-invoice-uk.md?raw';
import howToWriteAQuotationUk from './how-to-write-a-quotation-uk.md?raw';
import packingListWhatToIncludeUk from './packing-list-what-to-include-uk.md?raw';
import rakhunokFakturaInvoiceDifferenceUk from './rakhunok-faktura-invoice-difference-uk.md?raw';
import monthlyInvoiceActFopUk from './monthly-invoice-act-fop-uk.md?raw';
import salesReceiptWithoutCashRegisterUk from './sales-receipt-without-cash-register-uk.md?raw';
import bestInvoicingSoftwareUkraine2027Uk from './best-invoicing-software-ukraine-2027-uk.md?raw';
import invoiceForeignClientFopUk from './invoice-foreign-client-fop-uk.md?raw';

export interface BlogPost {
  slug: string;
  title: string;
  date: string;
  category: string;
  description: string;
  content: string;
  lang: 'en' | 'uk';
}

function parseFrontmatter(raw: string): BlogPost {
  const match = raw.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!match) return { slug: '', title: '', date: '', category: '', description: '', content: raw, lang: 'en' };

  const meta: Record<string, string> = {};
  for (const line of match[1].split('\n')) {
    const sep = line.indexOf(':');
    if (sep === -1) continue;
    const key = line.slice(0, sep).trim();
    const val = line.slice(sep + 1).trim().replace(/^["']|["']$/g, '');
    meta[key] = val;
  }

  const slug = meta.slug ?? '';

  return {
    slug,
    title: meta.title ?? '',
    date: meta.date ?? '',
    category: meta.category ?? '',
    description: meta.description ?? '',
    content: match[2].trim(),
    lang: slug.endsWith('-uk') ? 'uk' : 'en',
  };
}

const ALL_POSTS: string[] = [
  gettingStarted, pdfReceiptTemplates, automateBusinessFinances,
  sha256ReceiptVerification, orderManagementTips, multiLanguageReceipts,
  inventoryTrackingGuide, revenueAnalytics, digitalInvoicingEu, customerManagementCrm,
  actOfCompletedWork, invoiceNumberingRules, howToFillInAWaybill, markupVsMargin, amountInWordsInvoice,
  howToWriteAQuotation, packingListWhatToInclude, rakhunokFakturaInvoiceDifference,
  monthlyInvoiceActFop, salesReceiptWithoutCashRegister, bestInvoicingSoftwareUkraine2027,
  invoiceForeignClientFop,
  gettingStartedUk, pdfReceiptTemplatesUk, automateBusinessFinancesUk,
  sha256ReceiptVerificationUk, orderManagementTipsUk, multiLanguageReceiptsUk,
  inventoryTrackingGuideUk, revenueAnalyticsUk, digitalInvoicingEuUk, customerManagementCrmUk,
  actOfCompletedWorkUk, invoiceNumberingRulesUk, howToFillInAWaybillUk, markupVsMarginUk, amountInWordsInvoiceUk,
  howToWriteAQuotationUk, packingListWhatToIncludeUk, rakhunokFakturaInvoiceDifferenceUk,
  monthlyInvoiceActFopUk, salesReceiptWithoutCashRegisterUk, bestInvoicingSoftwareUkraine2027Uk,
  invoiceForeignClientFopUk,
];

export const blogPosts: BlogPost[] = ALL_POSTS
  .map(parseFrontmatter)
  .sort((a, b) => b.date.localeCompare(a.date));

export const getPostBySlug = (slug: string): BlogPost | undefined =>
  blogPosts.find((p) => p.slug === slug);

export const EXCLUDED_BASE_SLUGS: readonly string[] = [
  'multi-language-receipts',
  'inventory-tracking-guide',
  'revenue-analytics',
  'customer-management-crm',
  'order-management-tips',
  'automate-business-finances',
  'digital-invoicing-eu',
  'pdf-receipt-templates',
  'sha256-receipt-verification',
];

export const isIndexablePost = (post: BlogPost): boolean =>
  !EXCLUDED_BASE_SLUGS.includes(post.slug.replace(/-uk$/, ''));

export const getPostsByLang = (lang: string): BlogPost[] =>
  blogPosts.filter((p) => p.lang === lang && isIndexablePost(p));
