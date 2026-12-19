import { isEmail } from "class-validator";
import { isDeliverableAddress } from "./email-address";

// 64-character local part + "@" = 65; three 60-character labels + their three dots = 183; the
// final label is 6 characters for 254 in all, 7 for 255. Every label stays under the 63-character
// label rule, so only the total-length rule can refuse the longer one.
const addressOfLength = (total: 254 | 255): string =>
  `${"a".repeat(64)}@${"b".repeat(60)}.${"c".repeat(60)}.${"d".repeat(60)}.${"e".repeat(total - 248)}`;

describe("isDeliverableAddress", () => {
  it("accepts an address of exactly 254 characters, the longest isEmail allows", () => {
    const address = addressOfLength(254);

    expect(address).toHaveLength(254);
    expect(isEmail(address)).toBe(true);
    expect(isDeliverableAddress(address)).toBe(true);
  });

  it.each([
    "jane.doe@customer.example",
    "a&b@example.com",
    "user+tag@example.com",
    "user@пошта.укр",
    "о'нил@приклад.укр",
  ])("accepts %p, which registration also accepts", (address) => {
    expect(isEmail(address)).toBe(true);
    expect(isDeliverableAddress(address)).toBe(true);
  });

  it.each([
    ["two addresses", "a@example.test, b@example.test"],
    ["a display name", "Jane <jane@example.test>"],
    ["a line break", "jane@example.test\r\nBcc: x@example.test"],
    ["a space", "jane doe@example.test"],
    ["a quoted local part", '"jane doe"@example.test'],
    ["no domain", "jane@"],
    ["no at sign", "jane.example.test"],
    [
      "an address of 255 characters (one over isEmail's own limit)",
      addressOfLength(255),
    ],
    ["a non-string", 42],
  ])("refuses %s", (_label, value) => {
    if (typeof value === "string" && value.length > 254) {
      expect(isEmail(value)).toBe(false);
    }
    expect(isDeliverableAddress(value)).toBe(false);
  });
});
