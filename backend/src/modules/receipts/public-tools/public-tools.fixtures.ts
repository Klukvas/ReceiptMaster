export const invoiceBody = {
  tool: "rakhunok-na-oplatu" as const,
  seller: {
    name: "Продавець",
    taxId: "12345678",
    iban: "UA21 3223 1300 0002 6007 2335 6600 1",
    vatPayer: false,
  },
  buyer: { name: "Покупець", taxId: "1234567890", address: "Вулиця покупця" },
  items: [{ name: "Робота", qty: 2, unitPriceCents: 62525 }],
};
export const actBody = {
  ...invoiceBody,
  tool: "akt-vykonanykh-robit" as const,
  seller: {
    ...invoiceBody.seller,
    iban: undefined,
    signatoryName: "Петренко",
    signatoryPosition: "Директор",
  },
};

export const chekBody = {
  ...invoiceBody,
  tool: "tovarnyi-chek" as const,
  seller: { name: "Крамниця", taxId: "12345678", vatPayer: false },
};
export const nakladnaBody = {
  ...chekBody,
  tool: "vydatkova-nakladna" as const,
  items: [{ name: "Товар", qty: 2, unitPriceCents: 62525 }],
};
export const kpBody = {
  ...chekBody,
  tool: "komertsiyna-propozytsiya" as const,
  quote: { paymentTerms: "Передоплата", deliveryTerms: "Самовивіз" },
};

export const fopBody = {
  tool: "invoice-fop" as const,
  currency: "USD" as const,
  seller: {
    ...invoiceBody.seller,
    name: "FOP Ivan Petrenko",
    address: "Kyiv, Ukraine",
    bankName: "PrivatBank",
    swift: "PBANUA2X",
  },
  buyer: { name: "Example Ltd", address: "London, UK" },
  items: [{ name: "Consulting", qty: 1, unitPriceCents: 125050 }],
};
