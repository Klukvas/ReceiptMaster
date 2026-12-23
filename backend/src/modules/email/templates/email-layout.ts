import { EmailMessageInvalidError } from "../email.errors";
import type { EmailLocale } from "../email.types";

export interface RenderedEmail {
  readonly subject: string;
  readonly html: string;
  readonly text: string;
}

/** Everything one email says, in reading order. Every string is plain text, escaped here. */
export interface EmailBody {
  readonly locale: EmailLocale;
  readonly heading: string;
  readonly intro: readonly string[];
  readonly action: { readonly label: string; readonly url: string };
  readonly outro: readonly string[];
  readonly linkHint: string;
  readonly footer: string;
  /** A sentence and a link that switch this kind of email off; only on emails that may be refused. */
  readonly unsubscribe?: {
    readonly text: string;
    readonly label: string;
    readonly url: string;
  };
}

const HTML_ESCAPES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => HTML_ESCAPES[char]);
}

/** Links come from our own config; anything but an absolute http(s) URL is a caller bug. */
export function assertLinkUrl(url: string): void {
  const protocol = URL.canParse(url) ? new URL(url).protocol : null;
  if (protocol !== "https:" && protocol !== "http:")
    throw new EmailMessageInvalidError(
      "Email link must be an absolute http(s) URL",
    );
}

const FONT =
  "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif";
const TEXT_STYLE = `margin:0 0 16px;font-family:${FONT};font-size:16px;line-height:24px;color:#1f2937`;
const SMALL_STYLE = `margin:0 0 8px;font-family:${FONT};font-size:13px;line-height:20px;color:#6b7280`;
// Small text outside the white card sits on #f3f4f6; #6b7280 there falls below WCAG AA 4.5:1.
const OUTER_SMALL_STYLE = SMALL_STYLE.replace("color:#6b7280", "color:#4b5563");
const BUTTON_STYLE = `display:inline-block;padding:12px 24px;border-radius:8px;background:#111827;color:#ffffff;font-family:${FONT};font-size:16px;font-weight:600;text-decoration:none`;

const paragraph = (text: string, style = TEXT_STYLE): string =>
  `<p style="${style}">${escapeHtml(text)}</p>`;

function unsubscribeHtml({ unsubscribe }: EmailBody): string[] {
  if (!unsubscribe) return [];
  const href = escapeHtml(unsubscribe.url);
  return [
    `<p style="${OUTER_SMALL_STYLE};margin-top:16px">${escapeHtml(unsubscribe.text)} <a href="${href}" style="color:#2563eb">${escapeHtml(unsubscribe.label)}</a></p>`,
  ];
}

export function renderHtml(body: EmailBody): string {
  const href = escapeHtml(body.action.url);
  return [
    "<!DOCTYPE html>",
    `<html lang="${body.locale}">`,
    '<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
    `<title>${escapeHtml(body.heading)}</title></head>`,
    '<body style="margin:0;padding:0;background:#f3f4f6">',
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f4f6"><tr><td align="center" style="padding:32px 16px">',
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:12px"><tr><td style="padding:32px">',
    `<h1 style="margin:0 0 24px;font-family:${FONT};font-size:22px;line-height:30px;color:#111827">${escapeHtml(body.heading)}</h1>`,
    ...body.intro.map((text) => paragraph(text)),
    `<p style="margin:8px 0 24px"><a href="${href}" style="${BUTTON_STYLE}">${escapeHtml(body.action.label)}</a></p>`,
    ...body.outro.map((text) => paragraph(text)),
    paragraph(body.linkHint, SMALL_STYLE),
    `<p style="${SMALL_STYLE};word-break:break-all"><a href="${href}" style="color:#2563eb">${href}</a></p>`,
    "</td></tr></table>",
    ...unsubscribeHtml(body),
    paragraph(body.footer, `${OUTER_SMALL_STYLE};margin-top:16px`),
    "</td></tr></table>",
    "</body></html>",
  ].join("\n");
}

export function renderText(body: EmailBody): string {
  return [
    body.heading,
    ...body.intro,
    `${body.action.label}: ${body.action.url}`,
    ...body.outro,
    "--",
    ...(body.unsubscribe
      ? [
          `${body.unsubscribe.text} ${body.unsubscribe.label}: ${body.unsubscribe.url}`,
        ]
      : []),
    body.footer,
  ].join("\n\n");
}
