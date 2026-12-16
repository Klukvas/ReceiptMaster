export const [hub, suma, invoice, act] = [
  {
    slug: "",
    path: "/tools",
    title: "Безкоштовні генератори документів для ФОП — ReceiptMaster",
    description:
      "Рахунок на оплату, акт виконаних робіт і сума прописом онлайн: заповніть форму й завантажте PDF без реєстрації. Безкоштовно для ФОП і малого бізнесу.",
    h1: "Безкоштовні інструменти для ФОП",
    updated: "2026-12-16",
    relatedPosts: [
      "amount-in-words-invoice-uk",
      "invoice-numbering-rules-uk",
      "act-of-completed-work-uk",
    ],
  },
  {
    slug: "suma-propysom",
    cta: "register",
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
    cta: "register",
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
    path: "/tools/akt-vykonanykh-robit",
    title: "Акт виконаних робіт онлайн — бланк і PDF — ReceiptMaster",
    description:
      "Складіть акт виконаних робіт (наданих послуг): сторони, перелік робіт, сума прописом, підписи. PDF без реєстрації, безкоштовно.",
    h1: "Акт виконаних робіт онлайн",
    updated: "2026-12-16",
    relatedPosts: ["act-of-completed-work-uk"],
  },
] as const;
export const tools = [suma, invoice, act] as const;
export const TOOLS_HUB_PATH = hub.path;
export type Tool = (typeof tools)[number];
export type DocumentTool = typeof invoice.slug | typeof act.slug;
export const relatedToolFor = (slug: string) =>
  tools.find((tool) => tool.relatedPosts[0] === slug);
