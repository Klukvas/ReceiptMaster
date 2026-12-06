/**
 * Calendar days for the analytics period controls. The API reads a date-only bound as a
 * whole UTC day (both ends inclusive), so the days here are UTC days too.
 */

const utcDay = (date: Date): string => date.toISOString().slice(0, 10);

/** Today as the API counts days; a date-only end bound on it always contains "now". */
export const utcToday = (now: Date = new Date()): string => utcDay(now);

/**
 * First day of a window of `days` calendar days that ends today, today included: the same
 * span as the API's daily series and the plan's history window (7 → today and the 6 days
 * before it). Date.UTC carries a negative day of month back into earlier months and years.
 */
export const windowStartDay = (days: number, now: Date = new Date()): string =>
  utcDay(
    new Date(
      Date.UTC(
        now.getUTCFullYear(),
        now.getUTCMonth(),
        now.getUTCDate() - (days - 1),
      ),
    ),
  );
