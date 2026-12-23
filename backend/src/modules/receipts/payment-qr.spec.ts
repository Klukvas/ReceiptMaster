import * as iconv from "iconv-lite";
import jsQR from "jsqr";
import sharp = require("sharp");
import {
  HRYVNIA_SIGN_PATH,
  NBU_QR_LINK_PREFIX,
  NBU_QR_MAX_ENCODED_LENGTH,
  NBU_QR_MAX_LINK_LENGTH,
  PAYMENT_QR_BOX_MM,
  PaymentQrInput,
  buildPaymentQr,
  buildPaymentQrPayload,
  encodeNbuPayload,
  encodeWin1251,
  formatNbuAmount,
  hryvniaCircleModules,
  renderPaymentQrSvg,
} from "./payment-qr";

const VALID_IBAN = "UA213223130000026007233566001";

const input = (overrides: Partial<PaymentQrInput> = {}): PaymentQrInput => ({
  recipient: "ТОВ Продавець",
  iban: VALID_IBAN,
  currency: "UAH",
  amountKopecks: 205050,
  recipientCode: "12345678",
  purpose:
    "Оплата згідно рахунку № 2026-000007 від 15.10.2026, ПДВ 20% — 341,75 грн",
  ...overrides,
});

const payloadOf = (overrides: Partial<PaymentQrInput> = {}) => {
  const payload = buildPaymentQrPayload(input(overrides));
  if (!("link" in payload)) throw new Error(`omitted: ${payload.reason}`);
  return payload;
};

const svgOf = (link: string) => {
  const image = renderPaymentQrSvg(link);
  if (!("svg" in image)) throw new Error(`omitted: ${image.reason}`);
  return image;
};

/** Hex as printed in the annex tables, spaces and line breaks ignored. */
const hex = (text: string) => Buffer.from(text.replace(/\s+/g, ""), "hex");

describe("NBU payment QR payload (resolution №97, annex 3)", () => {
  describe("examples of annex 3", () => {
    // Example 1, table 3: every element with its hex, element 13 (display) being a lone 0A.
    const EXAMPLE_1_TABLE_3 = hex(`
      42 43 44 0A  30 30 32 0A  32 0A  55 43 54 0A  0A
      D2 CE C2 20 93 D1 F2 EE EC E0 F2 EE EB EE E3 B3 FF 94 0A
      55 41 37 38 33 32 32 36 36 39 30 30 30 30 30 32 36 30 30 35 30 31 32 31 30 37 33 35 38 0A
      55 41 48 31 30 33 34 2E 32 38 0A
      34 30 37 32 33 38 32 34 0A
      0A  0A
      D1 F2 EE EC E0 F2 EE EB EE E3 B3 F7 ED B3 20 EF EE F1 EB F3 E3 E8 0A
      0A`);
    // Example 1, table 4: the encoded string; it stops after the purpose's line end, which is
    // the layout we emit (plan B2-D4).
    const EXAMPLE_1_TABLE_4 =
      "QkNECjAwMgoyClVDVAoK0s7CIJPR8u7s4PLu6-7js_-UClVBNzgzMjI2NjkwMDAwMDI2MDA1MDEyMTA3MzU4ClVBSDEwMzQuMjgKNDA3MjM4MjQKCgrR8u7s4PLu6-7js_ftsyDv7vHr8-PoCg";
    // Example 2, table 6: the encoded string, ending with the display element's line end.
    const EXAMPLE_2_TABLE_6 =
      "QkNECjAwMgoyClVDVAoKz_DA0iDAyiCTwu7k7u_u8fLg9-Dt7f-UClVBNzgzMjI2NjkwMDAwMDI2MDA1MDEyMTA3MTMyClVBSDU3Ni40NQo0MDcyMzgyNQoKCs7v6-Dy4CDn4CD35fDi5e38IDIwMTksIOLz6y4g0eLu4e7k6CAxLCDq4i4gMjQsIM_l8vDl7eruINEuILIuIM_u6uDn4O3t_yDrs_fo6_zt6OrgIDIzNTc4LDMKCg";

    const example1 = () =>
      encodeNbuPayload({
        recipient: "ТОВ “Стоматологія”",
        iban: "UA783226690000026005012107358",
        amount: formatNbuAmount(103428) ?? "",
        code: "40723824",
        purpose: "Стоматологічні послуги",
      });

    it("matches example 1's encoded string exactly (table 4)", () => {
      const ours = example1();
      expect(ours?.toString("base64url")).toBe(EXAMPLE_1_TABLE_4);
      expect(ours?.equals(Buffer.from(EXAMPLE_1_TABLE_4, "base64url"))).toBe(
        true,
      );
    });

    it("differs from example 1's table 3 only by the display element's trailing line end", () => {
      const ours = example1();
      expect(ours && Buffer.concat([ours, Buffer.from("\n")])).toEqual(
        EXAMPLE_1_TABLE_3,
      );
    });

    it("differs from example 2's encoded string (table 6) only by its trailing line end", () => {
      const bytes = encodeNbuPayload({
        recipient: "ПрАТ АК “Водопостачання”",
        iban: "UA783226690000026005012107132",
        amount: formatNbuAmount(57645) ?? "",
        code: "40723825",
        purpose:
          "Оплата за червень 2019, вул. Свободи 1, кв. 24, Петренко С. І. Показання лічильника 23578,3",
      });
      const printed = Buffer.from(EXAMPLE_2_TABLE_6, "base64url");
      expect(bytes && Buffer.concat([bytes, Buffer.from("\n")])).toEqual(
        printed,
      );
    });
  });

  describe("link", () => {
    it("is the NBU prefix plus unpadded Base64URL of Windows-1251 lines", () => {
      const payload = payloadOf();
      expect(payload.link).toBe(`${NBU_QR_LINK_PREFIX}${payload.encoded}`);
      expect(payload.encoded).toMatch(/^[A-Za-z0-9_-]+$/);
      expect(payload.encoded).toBe(payload.bytes.toString("base64url"));
      expect(iconv.decode(payload.bytes, "win1251").split("\n")).toEqual([
        "BCD",
        "002",
        "2",
        "UCT",
        "",
        "ТОВ Продавець",
        VALID_IBAN,
        "UAH2050.50",
        "12345678",
        "",
        "",
        input().purpose,
        "",
      ]);
    });

    it("encodes a grouped IBAN without its spaces", () => {
      const payload = payloadOf({
        iban: "UA21 3223 1300 0002 6007 2335 6600 1",
      });
      expect(iconv.decode(payload.bytes, "win1251")).toContain(
        `\n${VALID_IBAN}\n`,
      );
    });

    it("keeps the Base64URL part to 475 characters and the link to 507 bytes", () => {
      // Measured on the emitted layout, so the bound follows the trailing line-end choice.
      const fixed = payloadOf({ purpose: "Я" }).bytes.length - 1;
      // 356 bytes is the most that encodes to 475 Base64URL characters.
      const fits = payloadOf({ purpose: "Я".repeat(356 - fixed) });
      expect(fits.encoded).toHaveLength(NBU_QR_MAX_ENCODED_LENGTH);
      expect(fits.link.length).toBeLessThanOrEqual(NBU_QR_MAX_LINK_LENGTH);
      expect(
        NBU_QR_LINK_PREFIX.length + NBU_QR_MAX_ENCODED_LENGTH,
      ).toBeLessThanOrEqual(NBU_QR_MAX_LINK_LENGTH);
      expect(
        buildPaymentQrPayload(input({ purpose: "Я".repeat(357 - fixed) })),
      ).toEqual({ ok: false, reason: "size" });
    });
  });

  describe("amount (annex 3 rule 4.8)", () => {
    it.each([
      [300, "UAH3"],
      [100, "UAH1"],
      [5, "UAH0.05"],
      [50, "UAH0.50"],
      [103428, "UAH1034.28"],
      [123450, "UAH1234.50"],
      [100000000, "UAH1000000"],
      [99_999_999_999, "UAH999999999.99"],
    ])("%i kopecks → %s", (kopecks, expected) => {
      expect(formatNbuAmount(kopecks)).toBe(expected);
    });

    it.each([0, -100, 12.5, Number.NaN, 100_000_000_000])(
      "refuses %p kopecks",
      (kopecks) => {
        expect(formatNbuAmount(kopecks)).toBeNull();
        expect(
          buildPaymentQrPayload(input({ amountKopecks: kopecks })),
        ).toEqual({
          ok: false,
          reason: "amount",
        });
      },
    );
  });

  describe("character set (annex 1 rule 4)", () => {
    it.each([
      "Ґанок і Їжак, Єва — «лапки» ’апостроф’ № 5",
      "ТОВ “Стоматологія”",
      "O'Brien & Co. (USD) 100% #1",
    ])("accepts %s", (text) => {
      expect(encodeWin1251(text)).not.toBeNull();
      expect(buildPaymentQrPayload(input({ recipient: text })).ok).toBe(true);
    });

    it.each([
      ["the modifier-letter apostrophe", "Мар\u02BCяна"],
      ["an accented Latin letter", "Café"],
      ["an emoji", "Кава ☕"],
      ["a no-break space", "ТОВ\u00A0Ромашка"],
      ["a line break", "ТОВ\nРомашка"],
      ["a tab", "ТОВ\tРомашка"],
      ["DEL", "ТОВ\u007FРомашка"],
    ])("omits the QR for %s, never substituting", (_name, text) => {
      expect(encodeWin1251(text)).toBeNull();
      expect(buildPaymentQrPayload(input({ recipient: text }))).toEqual({
        ok: false,
        reason: "charset",
      });
      expect(buildPaymentQrPayload(input({ purpose: text }))).toEqual({
        ok: false,
        reason: "charset",
      });
    });
  });

  describe("omission", () => {
    it.each(["USD", "EUR", "uah", ""])("omits a %p invoice", (currency) => {
      expect(buildPaymentQrPayload(input({ currency }))).toEqual({
        ok: false,
        reason: "currency",
      });
    });

    it.each([
      "UA213223130000026007233566002",
      "UA21322313000002600723356600",
      "DE89370400440532013000",
      "",
    ])("omits an invalid IBAN %p", (iban) => {
      expect(buildPaymentQrPayload(input({ iban }))).toEqual({
        ok: false,
        reason: "iban",
      });
    });

    it("carries the recipient code only when the invoice prints one", () => {
      expect(
        iconv.decode(
          payloadOf({ recipientCode: "1234567890" }).bytes,
          "win1251",
        ),
      ).toContain("\nUAH2050.50\n1234567890\n\n\n");
      // Element 9 is mandatory, so an invoice without a printed code gets no QR at all.
      for (const recipientCode of [null, "", "12-34", "12345678901"])
        expect(buildPaymentQrPayload(input({ recipientCode }))).toEqual({
          ok: false,
          reason: "code",
        });
    });

    it("omits a recipient over 140 characters and a purpose over 420", () => {
      expect(
        buildPaymentQrPayload(input({ recipient: "A".repeat(140) })).ok,
      ).toBe(true);
      expect(
        buildPaymentQrPayload(input({ recipient: "A".repeat(141) })),
      ).toEqual({
        ok: false,
        reason: "length",
      });
      expect(
        buildPaymentQrPayload(input({ purpose: "A".repeat(421) })),
      ).toEqual({
        ok: false,
        reason: "length",
      });
      expect(buildPaymentQrPayload(input({ recipient: "  " }))).toEqual({
        ok: false,
        reason: "length",
      });
    });

    it("returns only a reason, nothing of the contents", () => {
      const omitted = buildPaymentQr(input({ purpose: "Мар\u02BCяна" }));
      expect(omitted).toEqual({ ok: false, reason: "charset" });
    });
  });
});

describe("NBU payment QR image (annex 1 rules 5–18)", () => {
  it.each([
    [10, 17],
    [11, 19],
    [12, 19],
    [13, 21],
    [14, 23],
    [15, 23],
    [16, 25],
    [17, 25],
  ])("version %i gets a %i-module white circle", (version, diameter) => {
    expect(hryvniaCircleModules(version)).toBe(diameter);
  });

  it.each([
    ["a short purpose", 1, 10, "Q"],
    ["a mid purpose", 150, 17, "Q"],
    ["a purpose too long for version 17 at Q", 200, 15, "M"],
    ["the longest purpose the link allows", 273, 17, "M"],
  ])(
    "%s (%i characters) gets version %i, level %s",
    (_name, length, version, level) => {
      const image = svgOf(payloadOf({ purpose: "Я".repeat(length) }).link);
      expect(image.version).toBe(version);
      expect(image.level).toBe(level);
    },
  );

  it("never goes below version 10 or above 17, and omits what does not fit", () => {
    expect(svgOf(`${NBU_QR_LINK_PREFIX}A`).version).toBe(10);
    expect(
      renderPaymentQrSvg(`${NBU_QR_LINK_PREFIX}${"Ab_".repeat(200)}`),
    ).toEqual({
      ok: false,
      reason: "size",
    });
  });

  it("draws the hryvnia sign as a path in a white circle, sized in mm, deterministically", () => {
    const { link } = payloadOf();
    const image = svgOf(link);
    const size = image.version * 4 + 17 + 8;
    expect(image.svg).toContain(`viewBox="0 0 ${size} ${size}"`);
    expect(image.svg).toContain(`width="${PAYMENT_QR_BOX_MM}mm"`);
    expect(image.svg).toContain(`height="${PAYMENT_QR_BOX_MM}mm"`);
    const radius = hryvniaCircleModules(image.version) / 2;
    expect(image.svg).toContain(
      `<circle cx="${size / 2}" cy="${size / 2}" r="${radius}" fill="#fff"/>`,
    );
    expect(image.svg).toContain(`d="${HRYVNIA_SIGN_PATH}"`);
    expect(image.svg).not.toMatch(/<text|font/i);
    expect(svgOf(link).svg).toBe(image.svg);
  });

  it("keeps the module at 0.5 mm or more for every allowed version", () => {
    expect(PAYMENT_QR_BOX_MM / (17 * 4 + 17 + 8)).toBeGreaterThanOrEqual(0.5);
  });

  it("embeds the SVG as a base64 data URI", () => {
    const qr = buildPaymentQr(input());
    if (!("dataUri" in qr)) throw new Error(qr.reason);
    const [head, body] = qr.dataUri.split(",");
    expect(head).toBe("data:image/svg+xml;base64");
    expect(Buffer.from(body, "base64").toString("utf8")).toBe(
      svgOf(payloadOf().link).svg,
    );
  });
});

describe("NBU payment QR decode round-trip", () => {
  const decode = async (svg: string): Promise<string | undefined> => {
    const { data, info } = await sharp(Buffer.from(svg), { density: 300 })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const pixels = new Uint8ClampedArray(
      data.buffer,
      data.byteOffset,
      data.length,
    );
    return jsQR(pixels, info.width, info.height)?.data;
  };

  it.each([
    ["a short purpose", 1],
    ["a mid purpose", 150],
    ["a purpose near the size limit", 265],
  ])("%s reads back as the printed fields", async (_name, length) => {
    const fields = input({
      recipient: "ТОВ “Ромашка” і Ко",
      purpose: `${"Оплата за товар № 7, ПДВ — 20%; ".repeat(10)}`.slice(
        0,
        length,
      ),
    });
    const payload = payloadOf(fields);
    const image = svgOf(payload.link);
    expect(image.version).toBeGreaterThanOrEqual(10);
    const link = await decode(image.svg);
    expect(link).toBe(payload.link);
    const encoded = (link ?? "").slice(NBU_QR_LINK_PREFIX.length);
    const lines = iconv
      .decode(Buffer.from(encoded, "base64url"), "win1251")
      .split("\n");
    expect(lines[5]).toBe(fields.recipient);
    expect(lines[6]).toBe(VALID_IBAN);
    expect(lines[7]).toBe("UAH2050.50");
    expect(lines[8]).toBe(fields.recipientCode);
    expect(lines[11]).toBe(fields.purpose);
  });
});
