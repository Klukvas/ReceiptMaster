import { isEmailLocale, resolveEmailLocale } from "./email-locale";

describe("resolveEmailLocale", () => {
  it.each([
    ["uk", "uk"],
    ["uk-UA", "uk"],
    [" RU_ru ", "ru"],
    ["en-GB", "en"],
  ])("reads %p as %p", (value, expected) => {
    expect(resolveEmailLocale(value)).toBe(expected);
  });

  it.each([undefined, null, 42, "", "de", "ukr"])(
    "falls back to English for %p",
    (value) => {
      expect(resolveEmailLocale(value)).toBe("en");
    },
  );

  it("uses the fallback it is given", () => {
    expect(resolveEmailLocale("pl", "uk")).toBe("uk");
  });

  it("recognises only the supported locales", () => {
    expect(isEmailLocale("ru")).toBe(true);
    expect(isEmailLocale("RU")).toBe(false);
  });
});
