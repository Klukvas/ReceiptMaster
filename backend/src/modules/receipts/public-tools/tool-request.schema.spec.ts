import { toolRequestSchema } from "./tool-request.schema";
import { actBody, invoiceBody } from "./public-tools.fixtures";

describe("public document requests", () => {
  const invalid = (body: unknown, field: string) => {
    const result = toolRequestSchema.safeParse(body);
    if (result.success) throw new Error("Expected invalid request");
    expect(result.error.issues.map((i) => i.path.join("."))).toContain(field);
  };
  it("accepts valid invoice and act, trims strings and defaults the number", () => {
    expect(
      toolRequestSchema.parse({
        ...invoiceBody,
        tool: " rakhunok-na-oplatu ",
        buyer: { name: "  😀  " },
      }),
    ).toMatchObject({ number: "1", buyer: { name: "😀" } });
    expect(
      toolRequestSchema.parse({
        ...actBody,
        act: { periodFrom: "2024-02-29", periodTo: "2024-03-01" },
      }).tool,
    ).toBe(actBody.tool);
  });
  it.each([
    [{ iban: undefined }, "iban"],
    [{ iban: "UA203223130000026007233566001" }, "iban"],
    [{ taxId: "1234567" }, "taxId"],
    [{ taxId: "1234x678" }, "taxId"],
    [{ vatPayer: true }, "vatId"],
    [{ vatPayer: true, vatId: "12345678" }, "vatId"],
    [{ name: "a".repeat(201) }, "name"],
    [{ address: "a".repeat(301) }, "address"],
  ] as const)("rejects seller field %j", (patch, field) =>
    invalid(
      { ...invoiceBody, seller: { ...invoiceBody.seller, ...patch } },
      "seller." + field,
    ),
  );
  it.each([
    "\u0001",
    "\t",
    "\u202e",
    "\u200b",
    "\ufeff",
    "\ue001",
    "\ud800",
    "\udfff",
  ])("rejects unsafe text even before trimming", (value) =>
    invalid({ ...invoiceBody, buyer: { name: value + "Name" } }, "buyer.name"),
  );
  it.each(["signatoryName", "signatoryPosition"])(
    "requires %s on acts",
    (field) =>
      invalid(
        { ...actBody, seller: { ...actBody.seller, [field]: " " } },
        "seller." + field,
      ),
  );
  it.each([
    [{ periodFrom: "2026-12-01" }, "periodTo"],
    [{ periodTo: "2026-12-01" }, "periodFrom"],
    [{ periodFrom: "2026-12-02", periodTo: "2026-12-01" }, "periodTo"],
    [{ periodFrom: "2026-02-29", periodTo: "2026-03-01" }, "periodFrom"],
  ] as const)("checks act dates %j", (act, field) =>
    invalid({ ...actBody, act }, "act." + field),
  );
  it.each([
    [{ unknown: true }, ""],
    [{ act: {} }, "act"],
    [{ invoice: { dueDate: "2000-01-01" } }, "invoice"],
    [{ invoice: { dueDate: "2100-01-01" } }, "invoice"],
    [{ invoice: { paymentTermDays: 366 } }, "invoice.paymentTermDays"],
    [{ number: "N@7" }, "number"],
    [{ website: "spam" }, "website"],
    [{ buyer: { name: "X", extra: true } }, "buyer"],
    [{ items: Array(31).fill(invoiceBody.items[0]) }, "items"],
    [{ items: [] }, "items"],
  ] as const)("enforces the strict wire contract %j", (patch, field) =>
    invalid({ ...invoiceBody, ...patch }, field),
  );
  it("forbids invoice details on an act", () =>
    invalid({ ...actBody, invoice: {} }, "invoice"));
  it.each([
    [0, 1, "qty"],
    [-1, 1, "qty"],
    [0.5, 1, "qty"],
    [1_000_001, 1, "qty"],
    [1, 0.5, "unitPriceCents"],
    [1, -1, "unitPriceCents"],
    [1, 1e11 + 1, "unitPriceCents"],
    [2, 1e11, "unitPriceCents"],
    [1e6, 1e11, "unitPriceCents"],
  ] as const)("validates line %s × %s", (qty, unitPriceCents, field) =>
    invalid(
      {
        ...invoiceBody,
        items: [...invoiceBody.items, { name: "X", qty, unitPriceCents }],
      },
      "items.1." + field,
    ),
  );
  it("bounds grand total and accepts the exact ceiling", () => {
    const item = { name: "X", qty: 1, unitPriceCents: 1e11 };
    expect(
      toolRequestSchema.safeParse({ ...invoiceBody, items: [item] }).success,
    ).toBe(true);
    invalid({ ...invoiceBody, items: [item, ...invoiceBody.items] }, "items");
    invalid(
      { ...invoiceBody, items: [{ ...item, unitPriceCents: 0 }] },
      "items",
    );
  });
  it("uses inclusive Kyiv calendar bounds around midnight", () => {
    jest.useFakeTimers().setSystemTime(new Date("2026-12-31T22:30:00Z"));
    try {
      for (const issueDate of ["2026-10-03", "2027-02-01"])
        expect(
          toolRequestSchema.safeParse({ ...invoiceBody, issueDate }).success,
        ).toBe(true);
      for (const issueDate of ["2026-10-02", "2027-02-02"])
        invalid({ ...invoiceBody, issueDate }, "issueDate");
    } finally {
      jest.useRealTimers();
    }
  });
});

it("reports VAT before per-tool, issue date and total errors", () => {
  const result = toolRequestSchema.safeParse({
    ...invoiceBody,
    seller: { ...invoiceBody.seller, iban: undefined, vatPayer: true },
    issueDate: "2000-01-01",
    items: [{ ...invoiceBody.items[0], unitPriceCents: 0 }],
  });
  if (result.success) throw new Error("Expected invalid request");
  expect(result.error.issues.map((i) => i.path.join("."))).toEqual([
    "seller.vatId",
    "seller.iban",
    "issueDate",
    "items",
  ]);
});
