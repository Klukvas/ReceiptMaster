import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { CreateProductDto } from "./create-product.dto";
import { UpdateProductDto } from "./update-product.dto";

const errorsFor = async (body: Record<string, unknown>) =>
  (await validate(plainToInstance(UpdateProductDto, body))).map(
    (error) => error.property,
  );

describe("UpdateProductDto", () => {
  it.each(["goods", "service", null])(
    "refuses kind %p on PATCH",
    async (kind) => {
      expect(await errorsFor({ kind })).toContain("kind");
    },
  );

  it("accepts a rename alone and a quantity with its expected stock", async () => {
    expect(await errorsFor({ name: "Renamed" })).toEqual([]);
    expect(await errorsFor({ quantity: 15, expectedQuantity: 8 })).toEqual([]);
  });

  it.each([-1, 1.5, "8"])(
    "rejects expectedQuantity %p",
    async (expectedQuantity) => {
      expect(await errorsFor({ quantity: 15, expectedQuantity })).toEqual([
        "expectedQuantity",
      ]);
    },
  );
});

describe("CreateProductDto", () => {
  const input = { name: "Support", currency: "UAH", sale_price_cents: 500 };
  const errors = async (fields: object) =>
    (
      await validate(plainToInstance(CreateProductDto, { ...input, ...fields }))
    ).map((error) => error.property);

  it("requires both stock fields by default and for explicit goods", async () => {
    for (const fields of [{}, { kind: "goods" }]) {
      expect(await errors(fields)).toEqual(
        expect.arrayContaining(["quantity", "purchase_price_cents"]),
      );
    }
    expect(await errors({ kind: "service" })).toEqual([]);
  });

  it("ignores supplierId only for goods", async () => {
    for (const supplierId of [null, "supplier"]) {
      const stock = { quantity: 1, purchase_price_cents: 0, supplierId };
      expect(await errors(stock)).toEqual([]);
      expect(await errors({ ...stock, kind: "goods" })).toEqual([]);
      expect(await errors({ kind: "service", supplierId })).toContain(
        "supplierId",
      );
    }
  });

  it("rejects unknown kinds and foreign currency", async () => {
    expect(await errors({ kind: null })).toContain("kind");
    expect(await errors({ kind: "other" })).toContain("kind");
    expect(await errors({ kind: "service", currency: "USD" })).toContain(
      "currency",
    );
  });
});
