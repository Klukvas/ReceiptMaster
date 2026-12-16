const defaultLabel =
  "Рахунки з автонумерацією і збереженими клієнтами — безкоштовно";
export const [hub, suma, invoice, act, waybill, fop, receipt, quote, vat] = [
  {
    slug: "",
    path: "/tools",
    title: "Безкоштовні генератори документів для ФОП — ReceiptMaster",
    description:
      "Рахунок, акт, видаткова накладна, інвойс англійською, товарний чек і комерційна пропозиція у PDF. Сума прописом і калькулятор ПДВ онлайн. Безкоштовно, без реєстрації.",
    h1: "Безкоштовні інструменти для ФОП",
    updated: "2026-12-16",
    relatedPosts: [
      "amount-in-words-invoice-uk",
      "invoice-numbering-rules-uk",
      "act-of-completed-work-uk",
      "how-to-fill-in-a-waybill-uk",
      "digital-invoicing-eu-uk",
      "pdf-receipt-templates-uk",
      "how-to-write-a-quotation-uk",
      "markup-vs-margin-uk",
    ],
  },
  {
    slug: "suma-propysom",
    cta: "register",
    ctaLabel: defaultLabel,
    path: "/tools/suma-propysom",
    title: "Сума прописом у гривнях онлайн, з копійками — ReceiptMaster",
    description:
      "Введіть суму й отримайте її прописом українською: «Одна тисяча двісті п’ятдесят гривень 50 копійок». Для рахунків, актів і договорів. Без реєстрації.",
    h1: "Сума прописом онлайн",
    updated: "2026-12-16",
    relatedPosts: ["amount-in-words-invoice-uk"],
  },
  {
    slug: "rakhunok-na-oplatu",
    filePrefix: "rakhunok",
    cta: "register",
    ctaLabel: defaultLabel,
    path: "/tools/rakhunok-na-oplatu",
    title: "Рахунок на оплату онлайн — PDF безкоштовно — ReceiptMaster",
    description:
      "Генератор рахунку на оплату для ФОП і ТОВ: реквізити, IBAN, без ПДВ або з ПДВ, сума прописом. Заповніть і завантажте PDF за хвилину, без реєстрації.",
    h1: "Рахунок на оплату онлайн",
    updated: "2026-12-16",
    relatedPosts: ["invoice-numbering-rules-uk", "amount-in-words-invoice-uk"],
  },
  {
    slug: "akt-vykonanykh-robit",
    cta: "start",
    ctaLabel: "Рахунок + акт щомісяця в 1 клік",
    filePrefix: "akt",
    path: "/tools/akt-vykonanykh-robit",
    title: "Акт виконаних робіт онлайн — бланк і PDF — ReceiptMaster",
    description:
      "Складіть акт виконаних робіт (наданих послуг): сторони, перелік робіт, сума прописом, підписи. PDF без реєстрації, безкоштовно.",
    h1: "Акт виконаних робіт онлайн",
    updated: "2026-12-16",
    relatedPosts: ["act-of-completed-work-uk"],
  },
  {
    slug: "vydatkova-nakladna",
    path: "/tools/vydatkova-nakladna",
    filePrefix: "nakladna",
    title: "Видаткова накладна онлайн — бланк і PDF безкоштовно — ReceiptMaster",
    h1: "Видаткова накладна онлайн",
    description:
      "Заповніть видаткову накладну на товари онлайн. Реквізити сторін, ціни з ПДВ або без ПДВ, сума прописом і місця для підписів у PDF без реєстрації.",
    updated: "2026-12-16",
    relatedPosts: ["how-to-fill-in-a-waybill-uk"],
    cta: "register",
    ctaLabel: "Видаткові накладні із замовлень з автонумерацією — безкоштовно",
  },
  {
    slug: "invoice-fop",
    path: "/tools/invoice-fop",
    filePrefix: "invoice",
    title:
      "Інвойс іноземному клієнту для ФОП — англійською, USD/EUR — ReceiptMaster",
    h1: "Інвойс іноземному клієнту",
    description:
      "Створіть інвойс англійською у USD чи EUR для ФОП без ПДВ. Укажіть дані клієнта, український IBAN, SWIFT/BIC і строк оплати. Завантажте PDF без реєстрації.",
    updated: "2026-12-16",
    relatedPosts: ["digital-invoicing-eu-uk"],
    cta: "start",
    ctaLabel: "Інвойс + акт щомісяця в 1 клік",
  },
  {
    slug: "tovarnyi-chek",
    path: "/tools/tovarnyi-chek",
    filePrefix: "chek",
    title: "Товарний чек онлайн — бланк і PDF безкоштовно — ReceiptMaster",
    h1: "Товарний чек онлайн",
    description:
      "Заповніть товарний чек для роздрібного покупця або компанії. Перелік товарів, ціни, ПДВ і сума прописом у PDF без реєстрації. Чек не є фіскальним.",
    updated: "2026-12-16",
    relatedPosts: ["pdf-receipt-templates-uk"],
    cta: "register",
    ctaLabel: "Товарні чеки із замовлень з автонумерацією — безкоштовно",
  },
  {
    slug: "komertsiyna-propozytsiya",
    path: "/tools/komertsiyna-propozytsiya",
    filePrefix: "kp",
    title: "Комерційна пропозиція онлайн — шаблон і PDF — ReceiptMaster",
    h1: "Комерційна пропозиція онлайн",
    description:
      "Підготуйте комерційну пропозицію на товари чи послуги. Зазначте ціни, строк дії, умови оплати й доставки та завантажте PDF без реєстрації.",
    updated: "2026-12-16",
    relatedPosts: ["how-to-write-a-quotation-uk"],
    cta: "start",
    ctaLabel: "Комерційні пропозиції й рахунки в 1 клік",
  },
  {
    slug: "kalkulyator-pdv",
    path: "/tools/kalkulyator-pdv",
    title:
      "Калькулятор ПДВ онлайн: виділити або нарахувати ПДВ — ReceiptMaster",
    h1: "Калькулятор ПДВ",
    description:
      "Виділіть ПДВ із ціни або нарахуйте зверху за ставкою 20%, 14% чи 7%. Отримайте суми без ПДВ і з ПДВ, податок прописом та приклади розрахунку.",
    updated: "2026-12-16",
    relatedPosts: ["markup-vs-margin-uk"],
    cta: "register",
    ctaLabel: defaultLabel,
  },
] as const;
export const tools = [suma, invoice, act, waybill, fop, receipt, quote, vat] as const;
export const TOOLS_HUB_PATH = hub.path;
export type Tool = (typeof tools)[number];
export type DocumentToolInfo = Extract<Tool, { filePrefix: string }>;
export type DocumentTool = DocumentToolInfo["slug"];
export const relatedToolFor = (slug: string) =>
  tools.find((tool) => tool.relatedPosts[0] === slug);
