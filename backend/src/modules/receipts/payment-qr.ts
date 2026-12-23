import * as iconv from "iconv-lite";
import * as QRCode from "qrcode";
import {
  isValidUaIban,
  normalizeIban,
} from "../../common/utils/ua-requisites.util";

/**
 * Payment QR for an invoice per NBU resolution №97 of 19.08.2025, data format version 002
 * (annex 3) with the graphic rules of annex 1. Pure: no Nest, no I/O, same input → same bytes.
 *
 * Every field must equal what the invoice prints (annex 1 rule 16), so nothing is ever
 * shortened or transliterated: input the code cannot carry exactly leaves the QR out, and the
 * caller logs only the returned reason.
 */

export const NBU_QR_LINK_PREFIX = "https://bank.gov.ua/qr/";
/** Annex 3 table 1: the Base64URL part. */
export const NBU_QR_MAX_ENCODED_LENGTH = 475;
/** Annex 3 rule 11: everything the QR encodes, the link prefix included. */
export const NBU_QR_MAX_LINK_LENGTH = 507;

const LINE_END = "\n";
/** Annex 1 rule 3: the encoding with the smallest data. "2" is Windows-1251. */
const ENCODING_WIN1251 = "2";
const HEADER = ["BCD", "002", ENCODING_WIN1251, "UCT"] as const;
const MAX_RECIPIENT_CHARS = 140;
const MAX_PURPOSE_CHARS = 420;
const MAX_CODE_BYTES = 10;
/** Annex 3 rule 4.8: 999999999.99 UAH. */
const MAX_AMOUNT_KOPECKS = 99_999_999_999;

/** Annex 1 rule 5 and annex 3 rule 12. */
const MIN_QR_VERSION = 10;
const MAX_QR_VERSION = 17;
/** Annex 1 rule 13: the hryvnia sign rules out level L; Q is tried first for its margin. */
const ERROR_CORRECTION_LEVELS = ["Q", "M"] as const;
/** ISO/IEC 18004 quiet zone, in modules on each side. */
const QUIET_ZONE_MODULES = 4;
/** Annex 1 rule 18: X-size of at least 0.5 mm. */
const MIN_MODULE_MM = 0.5;
/**
 * Annex 1 rule 17: the printed box is sized for the largest code (version 17 plus its quiet
 * zone at 0.5 mm per module), so the layout never depends on the content. A smaller version
 * gets larger modules inside the same box.
 */
export const PAYMENT_QR_BOX_MM =
  (MAX_QR_VERSION * 4 + 17 + 2 * QUIET_ZONE_MODULES) * MIN_MODULE_MM;

export type PaymentQrOmission =
  | "currency"
  | "iban"
  | "amount"
  | "code"
  | "charset"
  | "length"
  | "size";

export type PaymentQrInput = {
  /** The printed recipient: the seller's name with its legal form. */
  recipient: string;
  /** Stored IBAN; printed grouped, encoded without spaces. */
  iban: string;
  currency: string;
  /** Grand total in kopecks. */
  amountKopecks: number;
  /** ЄДРПОУ / РНОКПП as printed; `null` when the invoice prints none. */
  recipientCode: string | null;
  /** The printed payment purpose. */
  purpose: string;
};

type Omitted = { ok: false; reason: PaymentQrOmission };

export type PaymentQrPayload =
  | { ok: true; reason?: never; bytes: Buffer; encoded: string; link: string }
  | Omitted;

export type PaymentQrImage =
  | {
      ok: true;
      reason?: never;
      svg: string;
      version: number;
      level: (typeof ERROR_CORRECTION_LEVELS)[number];
    }
  | Omitted;

export type PaymentQr = { ok: true; reason?: never; dataUri: string } | Omitted;

const omit = (reason: PaymentQrOmission): Omitted => ({ ok: false, reason });

/** Annex 1 rule 4: Windows-1251 codes 32–255 except 127, 152 and 160. */
const isAllowedByte = (byte: number) =>
  byte >= 0x20 && byte !== 0x7f && byte !== 0x98 && byte !== 0xa0;

/** Exact Windows-1251 bytes, or null when any character has no allowed byte of its own. */
export function encodeWin1251(text: string): Buffer | null {
  const bytes = iconv.encode(text, "win1251");
  // iconv substitutes "?" for what the code page lacks; a round trip catches it.
  if (iconv.decode(bytes, "win1251") !== text) return null;
  return bytes.every(isAllowedByte) ? bytes : null;
}

/**
 * Annex 3 rule 4.8: the shortest form, "UAH3" rather than "UAH3.00", no leading zeros and
 * exactly two digits once there are kopecks. Integer arithmetic only.
 */
export function formatNbuAmount(kopecks: number): string | null {
  if (
    !Number.isSafeInteger(kopecks) ||
    kopecks <= 0 ||
    kopecks > MAX_AMOUNT_KOPECKS
  )
    return null;
  const hryvnias = Math.floor(kopecks / 100);
  const rest = kopecks % 100;
  return rest === 0
    ? `UAH${hryvnias}`
    : `UAH${hryvnias}.${String(rest).padStart(2, "0")}`;
}

const charLength = (text: string) => Array.from(text).length;

/** Element values exactly as they go into the code (annex 3 table 2, rows 6–9 and 12). */
export type NbuPaymentFields = {
  recipient: string;
  iban: string;
  amount: string;
  code: string;
  purpose: string;
};

/**
 * Whether the empty display element (13) gets a line end of its own. NBU disagrees with
 * itself here: table 3 and the encoded strings of examples 2 and 3 carry it, the encoded
 * string of example 1 (table 4) stops right after the purpose's LF. The plan (B2-D4) follows
 * example 1's encoded string, so the payload ends with the purpose.
 */
const ENDS_WITH_DISPLAY_LINE_END = false;

/**
 * Elements 1–12 of annex 3 table 2 in Windows-1251, each closed by LF, then the empty display
 * element per ENDS_WITH_DISPLAY_LINE_END. The reserved elements (BIC, purpose code,
 * reference) are empty: an empty element is its line end alone (annex 3 rule 6.3). Null when
 * a character falls outside annex 1 rule 4.
 */
export function encodeNbuPayload(fields: NbuPaymentFields): Buffer | null {
  const lines = [
    ...HEADER,
    "",
    fields.recipient,
    fields.iban,
    fields.amount,
    fields.code,
    "",
    "",
    fields.purpose,
    ...(ENDS_WITH_DISPLAY_LINE_END ? [""] : []),
  ];
  const encoded = lines.map(encodeWin1251);
  if (encoded.some((line) => line === null)) return null;
  const lineEnd = Buffer.from(LINE_END, "ascii");
  return Buffer.concat(encoded.flatMap((line) => [line, lineEnd]));
}

export function buildPaymentQrPayload(input: PaymentQrInput): PaymentQrPayload {
  if (input.currency !== "UAH") return omit("currency");
  const iban = normalizeIban(input.iban);
  if (typeof iban !== "string" || !isValidUaIban(iban)) return omit("iban");
  const amount = formatNbuAmount(input.amountKopecks);
  if (!amount) return omit("amount");
  // Element 9 is mandatory: an invoice that prints no code cannot carry a QR (rule 16).
  const code = input.recipientCode ?? "";
  if (!/^\d+$/.test(code) || code.length > MAX_CODE_BYTES) return omit("code");
  if (!input.recipient.trim() || !input.purpose.trim()) return omit("length");
  if (
    charLength(input.recipient) > MAX_RECIPIENT_CHARS ||
    charLength(input.purpose) > MAX_PURPOSE_CHARS
  )
    return omit("length");

  const bytes = encodeNbuPayload({
    recipient: input.recipient,
    iban,
    amount,
    code,
    purpose: input.purpose,
  });
  if (!bytes) return omit("charset");
  const encoded = bytes.toString("base64url");
  const link = NBU_QR_LINK_PREFIX + encoded;
  if (
    encoded.length > NBU_QR_MAX_ENCODED_LENGTH ||
    link.length > NBU_QR_MAX_LINK_LENGTH
  )
    return omit("size");
  return { ok: true, bytes, encoded, link };
}

/** Annex 1 rule 11: diameter of the white circle in modules, by QR version. */
export function hryvniaCircleModules(version: number): number {
  if (version <= 10) return 17;
  if (version <= 12) return 19;
  if (version === 13) return 21;
  if (version <= 15) return 23;
  return 25;
}

/**
 * The hryvnia sign in a 100 × 100 box centred on (50, 50): the mirrored-S stroke and its two
 * bars, all inside a circle of radius 50 so that scaling the box to the inner circle (annex 1
 * rule 12: 4 modules less than the white circle) keeps the sign inscribed. Drawn as a path,
 * never as a font glyph, so it prints the same on every machine.
 */
export const HRYVNIA_SIGN_PATH =
  "M33 24C36 9 64 8 67 22C70 35 57 43 50 50C43 57 30 65 33 78C36 92 64 91 67 76" +
  "M26 43H74M26 57H74";
const HRYVNIA_STROKE_WIDTH = 7;
const SIGN_BOX = 100;

/** Fixed decimals so the SVG text never depends on float printing. */
const num = (value: number) => Number(value.toFixed(4)).toString();

function qrFor(link: string) {
  for (const level of ERROR_CORRECTION_LEVELS) {
    const smallest = QRCode.create(link, { errorCorrectionLevel: level });
    if (smallest.version > MAX_QR_VERSION) continue;
    const version = Math.max(MIN_QR_VERSION, smallest.version);
    const qr = QRCode.create(link, { errorCorrectionLevel: level, version });
    return { qr, level };
  }
  return null;
}

/** Dark modules as one path, a run of dark modules in a row becoming one rectangle. */
function modulesPath(matrix: QRCode.BitMatrix, offset: number): string {
  const parts: string[] = [];
  for (let row = 0; row < matrix.size; row += 1) {
    let col = 0;
    while (col < matrix.size) {
      if (!matrix.get(row, col)) {
        col += 1;
        continue;
      }
      const start = col;
      while (col < matrix.size && matrix.get(row, col)) col += 1;
      parts.push(
        `M${start + offset} ${row + offset}h${col - start}v1h-${col - start}z`,
      );
    }
  }
  return parts.join("");
}

function hryvniaMark(center: number, version: number): string {
  const circle = hryvniaCircleModules(version);
  const signDiameter = circle - 4;
  const scale = signDiameter / SIGN_BOX;
  const origin = center - signDiameter / 2;
  return (
    `<circle cx="${num(center)}" cy="${num(center)}" r="${num(circle / 2)}" fill="#fff"/>` +
    `<path transform="translate(${num(origin)} ${num(origin)}) scale(${num(scale)})" ` +
    `d="${HRYVNIA_SIGN_PATH}" fill="none" stroke="#000" stroke-width="${HRYVNIA_STROKE_WIDTH}" ` +
    `stroke-linecap="round" stroke-linejoin="round"/>`
  );
}

export function renderPaymentQrSvg(link: string): PaymentQrImage {
  const found = qrFor(link);
  if (!found) return omit("size");
  const { qr, level } = found;
  const size = qr.modules.size;
  const box = size + 2 * QUIET_ZONE_MODULES;
  const center = box / 2;
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${num(PAYMENT_QR_BOX_MM)}mm" ` +
    `height="${num(PAYMENT_QR_BOX_MM)}mm" viewBox="0 0 ${box} ${box}">` +
    `<rect width="${box}" height="${box}" fill="#fff"/>` +
    `<path d="${modulesPath(qr.modules, QUIET_ZONE_MODULES)}" fill="#000" shape-rendering="crispEdges"/>` +
    hryvniaMark(center, qr.version) +
    `</svg>`;
  return { ok: true, svg, version: qr.version, level };
}

/** The payload and its image as a data URI for an `<img>`, or why there is none. */
export function buildPaymentQr(input: PaymentQrInput): PaymentQr {
  const payload = buildPaymentQrPayload(input);
  if (!("link" in payload)) return payload;
  const image = renderPaymentQrSvg(payload.link);
  if (!("svg" in image)) return image;
  const base64 = Buffer.from(image.svg, "utf8").toString("base64");
  return { ok: true, dataUri: `data:image/svg+xml;base64,${base64}` };
}
