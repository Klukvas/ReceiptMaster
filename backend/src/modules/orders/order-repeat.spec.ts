import {
  buildRepeatPayload,
  neededPerProduct,
  previousMonthPeriod,
  stockShortfalls,
} from "./order-repeat";

describe("order repeat helpers", () => {
  const source = {
    recipient_id: "rec-1",
    items: [
      { product_id: "p-b", qty: 2, unit_price_cents: 1500 },
      { product_id: "p-a", qty: 1, unit_price_cents: 0 },
    ],
  };

  describe("buildRepeatPayload", () => {
    it("copies recipient, products, quantities and each line's own price", () => {
      expect(buildRepeatPayload(source)).toEqual({
        recipientId: "rec-1",
        items: [
          { productId: "p-b", qty: 2, unitPriceCents: 1500 },
          { productId: "p-a", qty: 1, unitPriceCents: 0 },
        ],
      });
    });

    it("leaves the source untouched", () => {
      const frozen = JSON.parse(JSON.stringify(source));
      buildRepeatPayload(source);
      expect(source).toEqual(frozen);
    });
  });

  describe("neededPerProduct", () => {
    it("adds up a product that appears on several lines", () => {
      const needed = neededPerProduct([
        { product_id: "p-a", qty: 2, unit_price_cents: 1 },
        { product_id: "p-a", qty: 3, unit_price_cents: 1 },
        { product_id: "p-b", qty: 1, unit_price_cents: 1 },
      ]);
      expect([...needed]).toEqual([
        ["p-a", 5],
        ["p-b", 1],
      ]);
    });
  });

  describe("stockShortfalls", () => {
    it("names exactly the missing units, sorted by product id", () => {
      expect(
        stockShortfalls(source.items, [
          { id: "p-b", quantity: 0 },
          { id: "p-a", quantity: 0 },
        ]),
      ).toEqual([
        { productId: "p-a", needed: 1, available: 0, missing: 1 },
        { productId: "p-b", needed: 2, available: 0, missing: 2 },
      ]);
    });

    it("omits products whose stock covers the repeat", () => {
      expect(
        stockShortfalls(source.items, [
          { id: "p-b", quantity: 1 },
          { id: "p-a", quantity: 5 },
        ]),
      ).toEqual([{ productId: "p-b", needed: 2, available: 1, missing: 1 }]);
    });

    it("treats negative stock as more missing", () => {
      expect(
        stockShortfalls(
          [{ product_id: "p-a", qty: 1, unit_price_cents: 1 }],
          [{ id: "p-a", quantity: -2 }],
        ),
      ).toEqual([{ productId: "p-a", needed: 1, available: -2, missing: 3 }]);
    });

    it("skips a deleted product, which create() then answers with 404", () => {
      expect(
        stockShortfalls(source.items, [{ id: "p-a", quantity: 0 }]),
      ).toEqual([{ productId: "p-a", needed: 1, available: 0, missing: 1 }]);
    });
  });

  describe("previousMonthPeriod", () => {
    it("is the whole previous calendar month", () => {
      expect(
        previousMonthPeriod(new Date("2026-12-23T10:00:00Z"), "Europe/Kyiv"),
      ).toEqual({ from: "2026-11-01", to: "2026-11-30" });
    });

    it("crosses the year in January", () => {
      expect(
        previousMonthPeriod(new Date("2027-01-15T10:00:00Z"), "Europe/Kyiv"),
      ).toEqual({ from: "2026-12-01", to: "2026-12-31" });
    });

    it("knows leap Februaries", () => {
      expect(
        previousMonthPeriod(new Date("2028-03-10T10:00:00Z"), "Europe/Kyiv"),
      ).toEqual({ from: "2028-02-01", to: "2028-02-29" });
    });

    it("counts the month in the document time zone, not UTC", () => {
      // 22:30 UTC on 31 January is already 1 February in Kyiv (UTC+2).
      const now = new Date("2027-01-31T22:30:00Z");
      expect(previousMonthPeriod(now, "Europe/Kyiv")).toEqual({
        from: "2027-01-01",
        to: "2027-01-31",
      });
      expect(previousMonthPeriod(now, "UTC")).toEqual({
        from: "2026-12-01",
        to: "2026-12-31",
      });
    });
  });
});
