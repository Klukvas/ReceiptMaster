export const authInputClass = (hasError: boolean, extra = ""): string =>
  `appearance-none block w-full px-3 py-2 border ${
    hasError ? "border-danger-base" : "border-[var(--color-border)]"
  } placeholder-content-tertiary text-content bg-elevated rounded-md focus:outline-none focus:ring-2 focus:ring-[var(--color-ring)] focus:border-accent-base sm:text-sm transition-colors duration-200 ${extra}`;
