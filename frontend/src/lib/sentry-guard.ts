function normalize(value: string): string {
  return value
    .slice(0, 1000)
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s'"<>)]+/gi, "<url>")
    .replace(/[\w.+-]+@[\w.-]+\.\w+/g, "<email>")
    .replace(/\b[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\b/gi, "<uuid>")
    .replace(/\b(?:0x)?[\da-f]{8,}\b/gi, "<hex>")
    .replace(/[\w-]{16,}/g, (token) =>
      /[a-z]/i.test(token) && /\d/.test(token) ? "<id>" : token,
    )
    .replace(/\d+(?:\.\d+)?/g, "<n>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
}

const stackLimit = 10240;
const evalFrame = /^at [^()?#]* \(eval at (.+)\), <anonymous>(:\d+:\d+)\)$/;

function frameLocation(line: string): string | undefined {
  // Keep both the caller and the position inside V8's anonymous eval script.
  const evaluated = evalFrame.exec(line);
  if (evaluated) line = "at " + evaluated[1] + ")";

  const position = /(:\d+:\d+)\)?$/.exec(line);
  if (!position) return;
  // Strip URL suffixes before looking for the function's opening parenthesis.
  let file = line.slice(0, position.index).split(/[?#]/, 1)[0];
  if (file.startsWith("at ")) {
    file = file.replace(/^at (?:async )?/, "");
    const wrapper = file.indexOf(" (");
    if (wrapper >= 0) file = file.slice(wrapper + 2);
  } else {
    const browser = /^[^@:]*@(\S+)$/.exec(file);
    if (!browser || !/[/.]/.test(browser[1])) return;
    file = browser[1];
  }
  const path = file.split(/[\\/]/).slice(-2).join("/");
  return path + position[1] + (evaluated?.[2] ?? "");
}

function frames(stack: string, header: string): string[] {
  const lines = (text: string) => text.slice(0, stackLimit).split(/\r?\n/, 50);
  const trace = lines(stack);
  // A multiline error message can itself contain perfectly valid frame text.
  const prefix = lines(header);
  if (prefix.every((line, i) => trace[i] === line)) {
    trace.splice(0, prefix.length);
  }
  const result: string[] = [];
  for (const line of trace) {
    const location = frameLocation(line.trim());
    if (location) result.push(location);
    if (result.length === 5) break;
  }
  return result;
}

export function errorFingerprint(error: unknown): number {
  try {
    const parts: string[] = [];
    if (error !== null && typeof error === "object") {
      const { name, message, stack } = error as Partial<
        Record<"name" | "message" | "stack", unknown>
      >;
      const label = typeof name === "string" ? name.slice(0, stackLimit) : null;
      const detail =
        typeof message === "string" ? message.slice(0, stackLimit) : "";
      parts.push(label === null ? "object" : normalize(label).slice(0, 100));
      parts.push(normalize(detail));
      if (typeof stack === "string") {
        const header = [label ?? "Error", detail].filter(Boolean).join(": ");
        parts.push(...frames(stack, header));
      }
    } else {
      parts.push(error === null ? "null" : typeof error);
      if (typeof error === "string") parts.push(normalize(error));
    }
    const key = parts.join("\n");
    // FNV-1a. Only the numeric hash survives this call.
    let hash = 0x811c9dc5;
    for (let i = 0; i < key.length; i++) {
      hash = Math.imul(hash ^ key.charCodeAt(i), 0x01000193);
    }
    return hash >>> 0;
  } catch {
    return 0;
  }
}

type GuardOptions = {
  dedupeMs: number;
  cap: number;
  capWindowMs: number;
  load?: () => string | null;
  save?: (count: number) => void;
  onCapped: () => void;
};

export function createReportGuard({
  dedupeMs,
  cap,
  capWindowMs,
  load,
  save,
  onCapped,
}: GuardOptions) {
  const sent = new Map<number, number>();
  const times: number[] = [];
  let warned = false;

  function pause(): false {
    if (!warned) {
      warned = true;
      onCapped();
    }
    return false;
  }

  return (error: unknown, now = Date.now()): boolean => {
    const hash = errorFingerprint(error);
    const last = sent.get(hash);
    if (last !== undefined && now - last < dedupeMs) return false;

    if (load && save) {
      // Persist before capture so even a throwing SDK consumes the tab budget.
      try {
        const value = load();
        const count =
          value === null ? 0 : /^\d+$/.test(value) ? Number(value) : NaN;
        if (!Number.isSafeInteger(count) || count >= cap) return pause();
        save(count + 1);
      } catch {
        return pause();
      }
    } else {
      while (times.length && now - times[0] >= capWindowMs) times.shift();
      if (times.length >= cap) return pause();
      times.push(now);
      warned = false;
    }

    for (const [key, time] of sent) {
      if (now - time >= dedupeMs) sent.delete(key);
    }
    sent.set(hash, now);
    return true;
  };
}
