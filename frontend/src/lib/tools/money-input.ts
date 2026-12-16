export const MAX_CENTS = 100_000_000_000;

export function parseHryvniaInput(input: string): number | null {
  const match =
    /^(\d+|\d{1,3}(?:[ \u00a0\u202f]\d{3})+)(?:[.,](\d{1,2}))?$/.exec(
      input.trim(),
    );
  if (!match) return null;
  const cents = Number(
    match[1].replace(/\s/g, "") + (match[2] ?? "").padEnd(2, "0"),
  );
  return Number.isSafeInteger(cents) && cents <= MAX_CENTS ? cents : null;
}

export function priceFromQuery(raw: string | null): string {
  const cents = Number(raw);
  if (!raw || !/^\d+$/.test(raw) || cents === 0 || cents > MAX_CENTS) return "";
  return formatHryvnia(cents);
}

export function formatHryvnia(cents: number): string {
  return Math.floor(cents / 100) + "," + String(cents % 100).padStart(2, "0");
}
