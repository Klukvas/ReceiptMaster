import type {
  DocumentLanguage,
  GeneratableDocumentType,
} from "../../document-types";

/** Wording of the invoice / act blocks. Key parity across languages is a compile-time check. */
export type DocumentLabels = {
  supplier: string;
  contractor: string;
  seller: string;
  shipper: string;
  payer: string;
  customer: string;
  buyer: string;
  consignee: string;
  paymentDetails: string;
  paymentRecipient: string;
  bank: string;
  iban: string;
  purpose: string;
  /** Caption under the NBU payment QR and its image alt text. */
  paymentQrCaption: string;
  paymentQrAlt: string;
  /** Pieces of the payment purpose: "<prefix> <number> <from> <date>". */
  purposePrefix: string;
  purposeFrom: string;
  purposeVat: string;
  purposeNoVat: string;
  total: string;
  /** VAT payer: the total less the VAT it includes, printed before the VAT line. */
  amountExclVat: string;
  vatIncluded: string;
  noVat: string;
  /** Invoice and act of a seller whose VAT status is unknown: said instead of nothing. */
  vatNotSpecified: string;
  grandTotal: string;
  amountInWords: string;
  dueDate: string;
  contract: string;
  period: string;
  issuedBy: string;
  fromContractor: string;
  fromCustomer: string;
  fromSupplier: string;
  sellerSignature: string;
  dispatchedBy: string;
  shippedBy: string;
  receivedBy: string;
  signature: string;
  stamp: string;
  actStatement: string;
  /** Printed on the sales receipt: the document has no fiscal standing. */
  nonFiscalNotice: string;
  /** Printed on the quotation: it is an offer, not a bill. */
  quoteNotice: string;
  /** Grand total line of the quotation, which is not "due" yet. */
  offerTotal: string;
  /** Grand total line of the sales receipt, which is handed over at the sale, not "due" later. */
  saleTotal: string;
  /** Return note: signature headings, total line, notice and the "made against" block. */
  returnedBy: string;
  returnTotal: string;
  returnNotice: string;
  returnSource: string;
  returnReason: string;
  /** Source phrases end with the number sign; the number and "from <date>" follow. */
  returnSourceWaybill: string;
  returnSourceInvoice: string;
  returnSourceOrder: string;
  validUntil: string;
  paymentTerms: string;
  deliveryTerms: string;
  linesCount: string;
  totalQuantity: string;
  vatId: string;
  vatNonPayer: string;
  priceWithVat: string;
  amountWithVat: string;
  /** Items table: the description header (works for the act, goods otherwise) and price. */
  itemDescription: string;
  goodsDescription: string;
  workDescription: string;
  price: string;
  /** Items table: unit-of-measure header and the unit printed on every line. */
  unitOfMeasure: string;
  unitPiece: string;
  unitService: string;
  /** Caption under the blank line where the buyer's signatory writes position and name. */
  positionAndName: string;
};

export const DOCUMENT_LABELS = {
  uk: {
    supplier: "Постачальник",
    contractor: "Виконавець",
    seller: "Продавець",
    shipper: "Відправник",
    payer: "Платник",
    customer: "Замовник",
    buyer: "Покупець",
    consignee: "Одержувач",
    paymentDetails: "Реквізити для оплати",
    paymentRecipient: "Одержувач",
    bank: "Банк",
    iban: "IBAN",
    purpose: "Призначення платежу",
    paymentQrCaption: "Скануйте для оплати",
    paymentQrAlt: "QR-код для оплати",
    purposePrefix: "Оплата згідно з рахунком №",
    purposeFrom: "від",
    purposeVat: "у т.ч. ПДВ",
    purposeNoVat: "без ПДВ",
    total: "Разом",
    amountExclVat: "Сума без ПДВ",
    vatIncluded: "У тому числі ПДВ",
    noVat: "Без ПДВ",
    vatNotSpecified: "Інформація про ПДВ не зазначена",
    grandTotal: "Всього до сплати",
    amountInWords: "Сума прописом",
    dueDate: "Сплатити до",
    contract: "Договір",
    period: "Період",
    issuedBy: "Виписав(ла)",
    fromContractor: "Від Виконавця",
    fromCustomer: "Від Замовника",
    fromSupplier: "Від Постачальника",
    sellerSignature: "Продавець",
    dispatchedBy: "Відвантажив",
    shippedBy: "Відправив",
    receivedBy: "Отримав",
    signature: "Підпис",
    stamp: "М.П.",
    actStatement:
      "Роботи виконано в повному обсязі, сторони претензій одна до одної не мають.",
    nonFiscalNotice:
      "Не є фіскальним документом і не замінює розрахунковий документ РРО/ПРРО",
    quoteNotice:
      "Комерційна пропозиція не є рахунком. Для оплати буде виставлено рахунок.",
    offerTotal: "Загальна вартість",
    saleTotal: "Всього",
    returnedBy: "Повернув",
    returnTotal: "Вартість повернутого товару",
    returnNotice:
      "Документ підтверджує повернення товару покупцем. Не є фіскальним документом і не є розрахунком коригування до податкової накладної.",
    returnSource: "Підстава",
    returnReason: "Причина повернення",
    returnSourceWaybill: "Видаткова накладна №",
    returnSourceInvoice: "Рахунок на оплату №",
    returnSourceOrder: "Замовлення №",
    validUntil: "Пропозиція дійсна до",
    paymentTerms: "Умови оплати",
    deliveryTerms: "Умови поставки",
    linesCount: "Найменувань",
    totalQuantity: "Загальна кількість",
    vatId: "ІПН",
    vatNonPayer: "Не є платником ПДВ",
    priceWithVat: "Ціна з ПДВ",
    amountWithVat: "Сума з ПДВ",
    itemDescription: "Опис",
    goodsDescription: "Найменування товару",
    workDescription: "Найменування робіт (послуг)",
    price: "Ціна",
    unitOfMeasure: "Од. вим.",
    unitPiece: "шт.",
    unitService: "посл.",
    positionAndName: "посада, ПІБ",
  },
  ru: {
    supplier: "Поставщик",
    contractor: "Исполнитель",
    seller: "Продавец",
    shipper: "Отправитель",
    payer: "Плательщик",
    customer: "Заказчик",
    buyer: "Покупатель",
    consignee: "Получатель",
    paymentDetails: "Реквизиты для оплаты",
    paymentRecipient: "Получатель",
    bank: "Банк",
    iban: "IBAN",
    purpose: "Назначение платежа",
    paymentQrCaption: "Отсканируйте для оплаты",
    paymentQrAlt: "QR-код для оплаты",
    purposePrefix: "Оплата по счёту №",
    purposeFrom: "от",
    purposeVat: "в т.ч. НДС",
    purposeNoVat: "без НДС",
    total: "Итого",
    amountExclVat: "Сумма без НДС",
    vatIncluded: "В том числе НДС",
    noVat: "Без НДС",
    vatNotSpecified: "Информация об НДС не указана",
    grandTotal: "Всего к оплате",
    amountInWords: "Сумма прописью",
    dueDate: "Оплатить до",
    contract: "Договор",
    period: "Период",
    issuedBy: "Выписал(а)",
    fromContractor: "От Исполнителя",
    fromCustomer: "От Заказчика",
    fromSupplier: "От Поставщика",
    sellerSignature: "Продавец",
    dispatchedBy: "Отпустил",
    shippedBy: "Отправил",
    receivedBy: "Получил",
    signature: "Подпись",
    stamp: "М.П.",
    actStatement:
      "Работы выполнены в полном объёме, стороны претензий друг к другу не имеют.",
    nonFiscalNotice:
      "Не является фискальным документом и не заменяет расчётный документ РРО/ПРРО",
    quoteNotice:
      "Коммерческое предложение не является счётом. Для оплаты будет выставлен счёт.",
    offerTotal: "Общая стоимость",
    saleTotal: "Всего",
    returnedBy: "Вернул",
    returnTotal: "Стоимость возвращённого товара",
    returnNotice:
      "Документ подтверждает возврат товара покупателем. Не является фискальным документом и не является расчётом корректировки к налоговой накладной.",
    returnSource: "Основание",
    returnReason: "Причина возврата",
    returnSourceWaybill: "Расходная накладная №",
    returnSourceInvoice: "Счёт на оплату №",
    returnSourceOrder: "Заказ №",
    validUntil: "Предложение действительно до",
    paymentTerms: "Условия оплаты",
    deliveryTerms: "Условия поставки",
    linesCount: "Наименований",
    totalQuantity: "Общее количество",
    vatId: "ИНН плательщика НДС",
    vatNonPayer: "Не является плательщиком НДС",
    priceWithVat: "Цена с НДС",
    amountWithVat: "Сумма с НДС",
    itemDescription: "Описание",
    goodsDescription: "Наименование товара",
    workDescription: "Наименование работ (услуг)",
    price: "Цена",
    unitOfMeasure: "Ед. изм.",
    unitPiece: "шт.",
    unitService: "усл.",
    positionAndName: "должность, ФИО",
  },
  en: {
    supplier: "Supplier",
    contractor: "Contractor",
    seller: "Seller",
    shipper: "Shipper",
    payer: "Payer",
    customer: "Customer",
    buyer: "Buyer",
    consignee: "Consignee",
    paymentDetails: "Payment details",
    paymentRecipient: "Beneficiary",
    bank: "Bank",
    iban: "IBAN",
    purpose: "Payment reference",
    paymentQrCaption: "Scan to pay",
    paymentQrAlt: "Payment QR code",
    purposePrefix: "Payment for invoice No.",
    purposeFrom: "dated",
    purposeVat: "incl. VAT",
    purposeNoVat: "VAT not applicable",
    total: "Subtotal",
    amountExclVat: "Amount excl. VAT",
    vatIncluded: "VAT included",
    noVat: "No VAT",
    vatNotSpecified: "VAT information not specified",
    grandTotal: "Total due",
    amountInWords: "Amount in words",
    dueDate: "Pay by",
    contract: "Contract",
    period: "Period",
    issuedBy: "Issued by",
    fromContractor: "On behalf of the Contractor",
    fromCustomer: "On behalf of the Customer",
    fromSupplier: "On behalf of the Supplier",
    sellerSignature: "Seller",
    dispatchedBy: "Released by",
    shippedBy: "Shipped by",
    receivedBy: "Received by",
    signature: "Signature",
    stamp: "Seal",
    actStatement:
      "The work has been completed in full; the parties have no claims against each other.",
    nonFiscalNotice:
      "Not a fiscal receipt; does not replace a settlement document issued by a cash register (RRO/PRRO).",
    quoteNotice:
      "This quotation is not an invoice. An invoice will be issued for payment.",
    offerTotal: "Total",
    saleTotal: "Total",
    returnedBy: "Returned by",
    returnTotal: "Value of returned goods",
    returnNotice:
      "This document confirms that the buyer returned the goods. It is not a fiscal document and not an adjustment calculation to a tax invoice.",
    returnSource: "Basis",
    returnReason: "Reason for return",
    returnSourceWaybill: "Delivery note No.",
    returnSourceInvoice: "Invoice No.",
    returnSourceOrder: "Order No.",
    validUntil: "Valid until",
    paymentTerms: "Payment terms",
    deliveryTerms: "Delivery terms",
    linesCount: "Line items",
    totalQuantity: "Total quantity",
    vatId: "VAT ID",
    vatNonPayer: "Not a VAT payer",
    priceWithVat: "Price incl. VAT",
    amountWithVat: "Amount incl. VAT",
    itemDescription: "Description",
    goodsDescription: "Description of goods",
    workDescription: "Description of work (services)",
    price: "Price",
    unitOfMeasure: "Unit",
    unitPiece: "pcs",
    unitService: "service",
    positionAndName: "position, full name",
  },
} satisfies Record<DocumentLanguage, DocumentLabels>;

export const TAX_ID_LABELS: Record<
  DocumentLanguage,
  Record<"edrpou" | "rnokpp", string>
> = {
  uk: { edrpou: "ЄДРПОУ", rnokpp: "РНОКПП" },
  ru: { edrpou: "ЕГРПОУ", rnokpp: "РНОКПП" },
  en: { edrpou: "EDRPOU", rnokpp: "RNOKPP" },
};

export type StyleLabelOverrides = Record<
  "invoiceNo" | "invoiceDate" | "generatedAt" | "thankYou" | "footerMessage",
  string
>;

/**
 * Labels the styles define for a receipt ("Receipt generated", "Thank you for your
 * purchase") that would be wrong on an invoice or an act.
 */
export const STYLE_LABEL_OVERRIDES: Record<
  GeneratableDocumentType,
  Record<DocumentLanguage, StyleLabelOverrides>
> = {
  waybill: {
    uk: {
      invoiceNo: "Номер накладної:",
      invoiceDate: "Дата накладної:",
      generatedAt: "Документ сформовано:",
      thankYou: "Дякуємо за співпрацю!",
      footerMessage: "Якщо у вас є питання, будь ласка, зв’яжіться з нами.",
    },
    ru: {
      invoiceNo: "Номер накладной:",
      invoiceDate: "Дата накладной:",
      generatedAt: "Документ сформирован:",
      thankYou: "Благодарим за сотрудничество!",
      footerMessage: "Если у вас есть вопросы, пожалуйста, свяжитесь с нами.",
    },
    en: {
      invoiceNo: "Delivery note No:",
      invoiceDate: "Delivery note date:",
      generatedAt: "Document generated:",
      thankYou: "Thank you for your business!",
      footerMessage: "If you have any questions, please contact us.",
    },
  },
  invoice: {
    uk: {
      invoiceNo: "Номер рахунку:",
      invoiceDate: "Дата рахунку:",
      generatedAt: "Рахунок сформовано:",
      thankYou: "Дякуємо за співпрацю!",
      footerMessage: "Якщо у вас є питання, будь ласка, зв’яжіться з нами.",
    },
    ru: {
      invoiceNo: "Номер счёта:",
      invoiceDate: "Дата счёта:",
      generatedAt: "Счёт сформирован:",
      thankYou: "Благодарим за сотрудничество!",
      footerMessage: "Если у вас есть вопросы, пожалуйста, свяжитесь с нами.",
    },
    en: {
      invoiceNo: "Invoice No:",
      invoiceDate: "Invoice date:",
      generatedAt: "Invoice generated:",
      thankYou: "Thank you for your business!",
      footerMessage: "If you have any questions, please contact us.",
    },
  },
  act: {
    uk: {
      invoiceNo: "Номер акта:",
      invoiceDate: "Дата акта:",
      generatedAt: "Акт сформовано:",
      thankYou: "Дякуємо за співпрацю!",
      footerMessage: "Якщо у вас є питання, будь ласка, зв’яжіться з нами.",
    },
    ru: {
      invoiceNo: "Номер акта:",
      invoiceDate: "Дата акта:",
      generatedAt: "Акт сформирован:",
      thankYou: "Благодарим за сотрудничество!",
      footerMessage: "Если у вас есть вопросы, пожалуйста, свяжитесь с нами.",
    },
    en: {
      invoiceNo: "Act No:",
      invoiceDate: "Act date:",
      generatedAt: "Act generated:",
      thankYou: "Thank you for your business!",
      footerMessage: "If you have any questions, please contact us.",
    },
  },
  sales_receipt: {
    uk: {
      invoiceNo: "Номер товарного чека:",
      invoiceDate: "Дата:",
      generatedAt: "Документ сформовано:",
      thankYou: "Дякуємо за покупку!",
      footerMessage: "Якщо у вас є питання, будь ласка, зв’яжіться з нами.",
    },
    ru: {
      invoiceNo: "Номер товарного чека:",
      invoiceDate: "Дата:",
      generatedAt: "Документ сформирован:",
      thankYou: "Спасибо за покупку!",
      footerMessage: "Если у вас есть вопросы, пожалуйста, свяжитесь с нами.",
    },
    en: {
      invoiceNo: "Receipt No:",
      invoiceDate: "Date:",
      generatedAt: "Document generated:",
      thankYou: "Thank you for your purchase!",
      footerMessage: "If you have any questions, please contact us.",
    },
  },
  packing_list: {
    uk: {
      invoiceNo: "Номер пакувального листа:",
      invoiceDate: "Дата:",
      generatedAt: "Документ сформовано:",
      thankYou: "Дякуємо за співпрацю!",
      footerMessage: "Якщо у вас є питання, будь ласка, зв’яжіться з нами.",
    },
    ru: {
      invoiceNo: "Номер упаковочного листа:",
      invoiceDate: "Дата:",
      generatedAt: "Документ сформирован:",
      thankYou: "Благодарим за сотрудничество!",
      footerMessage: "Если у вас есть вопросы, пожалуйста, свяжитесь с нами.",
    },
    en: {
      invoiceNo: "Packing list No:",
      invoiceDate: "Date:",
      generatedAt: "Document generated:",
      thankYou: "Thank you for your business!",
      footerMessage: "If you have any questions, please contact us.",
    },
  },
  return_note: {
    uk: {
      invoiceNo: "Номер накладної на повернення:",
      invoiceDate: "Дата повернення:",
      generatedAt: "Документ сформовано:",
      thankYou: "Дякуємо за співпрацю!",
      footerMessage: "Якщо у вас є питання, будь ласка, зв’яжіться з нами.",
    },
    ru: {
      invoiceNo: "Номер накладной на возврат:",
      invoiceDate: "Дата возврата:",
      generatedAt: "Документ сформирован:",
      thankYou: "Благодарим за сотрудничество!",
      footerMessage: "Если у вас есть вопросы, пожалуйста, свяжитесь с нами.",
    },
    en: {
      invoiceNo: "Return note No:",
      invoiceDate: "Return date:",
      generatedAt: "Document generated:",
      thankYou: "Thank you for your business!",
      footerMessage: "If you have any questions, please contact us.",
    },
  },
  quote: {
    uk: {
      invoiceNo: "Номер пропозиції:",
      invoiceDate: "Дата пропозиції:",
      generatedAt: "Пропозицію сформовано:",
      thankYou: "Дякуємо за інтерес до нашої пропозиції!",
      footerMessage: "Якщо у вас є питання, будь ласка, зв’яжіться з нами.",
    },
    ru: {
      invoiceNo: "Номер предложения:",
      invoiceDate: "Дата предложения:",
      generatedAt: "Предложение сформировано:",
      thankYou: "Благодарим за интерес к нашему предложению!",
      footerMessage: "Если у вас есть вопросы, пожалуйста, свяжитесь с нами.",
    },
    en: {
      invoiceNo: "Quotation No:",
      invoiceDate: "Quotation date:",
      generatedAt: "Quotation generated:",
      thankYou: "Thank you for your interest in our offer!",
      footerMessage: "If you have any questions, please contact us.",
    },
  },
};
