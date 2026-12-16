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
