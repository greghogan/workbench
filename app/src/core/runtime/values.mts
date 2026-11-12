/** Narrow data read across process and file boundaries before using its fields. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry: unknown) => typeof entry === "string");
}

export function required<T>(value: T, context: string): NonNullable<T> {
  if (value === undefined || value === null) throw new Error(context);
  return value;
}

export function record(value: unknown, context: string): Record<string, unknown> {
  if (!isRecord(value)) throw new Error(context);
  return value;
}

export function string(value: unknown, context: string): string {
  if (typeof value !== "string") throw new Error(context);
  return value;
}

export function strings(value: unknown, context: string): string[] {
  if (!isStringArray(value)) throw new Error(context);
  return value;
}

export function records(value: unknown, context: string): Record<string, unknown>[] {
  if (!Array.isArray(value) || !value.every(isRecord)) throw new Error(context);
  return value;
}

export function stringRecord(value: unknown, context: string): Record<string, string> {
  return Object.fromEntries(
    Object.entries(record(value, context)).map(([key, entry]) => [key, string(entry, context)]),
  );
}

/** Node's spawn typings omit the null output produced when a stream is inherited. */
export function capturedText(value: string | Buffer | null): string {
  return value?.toString() ?? "";
}

export function errorFrom(value: unknown): Error {
  if (value instanceof Error) return value;
  let message: string | undefined;
  try {
    message =
      typeof value === "string"
        ? value
        : JSON.stringify(value, (_, item: unknown) => (typeof item === "bigint" ? String(item) : item));
  } catch {
    message = "Operation failed with an opaque error";
  }
  return new Error(message ? message.slice(0, 4096) : "Operation failed without an error message", { cause: value });
}

/** Keep array order; recursively sort only object keys for reproducible identities. */
export function canonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (isRecord(value))
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonicalValue(value[key])]),
    );
  return value;
}
