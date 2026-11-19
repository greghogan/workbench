import { InvalidInput } from "../runtime/input-errors.js";
export type Validator = ((value: unknown, location: string) => void) & { choices?: string[] };

export function fail(location: string, expected: string): never {
  throw new InvalidInput(`${location}: expected ${expected}`);
}

export const mapping: Validator = (value, location) => {
  if (!value || typeof value !== "object" || Array.isArray(value) || value instanceof Date) fail(location, "a table");
};
export const array =
  (entry: Validator): Validator =>
  (value, location) => {
    if (!Array.isArray(value)) fail(location, "an array");
    value.forEach((item: unknown, index) => {
      entry(item, `${location}[${String(index)}]`);
    });
  };
