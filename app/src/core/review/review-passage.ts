import { isRecord } from "../runtime/values.mjs";

export interface ReviewPassage {
  quote: string;
  side: "before" | "after";
  occurrence: number;
  offset?: number;
  block?: { prefix: string; offset: number };
}

const position = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

export function validReviewPassage(value: unknown): value is ReviewPassage {
  return (
    isRecord(value) &&
    typeof value.quote === "string" &&
    value.quote.length <= 8192 &&
    Boolean(value.quote.trim()) &&
    (value.side === "before" || value.side === "after") &&
    position(value.occurrence) &&
    value.occurrence > 0 &&
    (value.offset === undefined || position(value.offset)) &&
    (value.block === undefined ||
      (isRecord(value.block) &&
        typeof value.block.prefix === "string" &&
        value.block.prefix.length > 0 &&
        value.block.prefix.length <= 160 &&
        position(value.block.offset)))
  );
}

export function readReviewPassage(input: string): ReviewPassage | undefined {
  try {
    const value: unknown = JSON.parse(input);
    if (validReviewPassage(value)) {
      const { quote, side, occurrence, offset, block } = value;
      return {
        quote,
        side,
        occurrence,
        ...(offset === undefined ? {} : { offset }),
        ...(block ? { block: { prefix: block.prefix, offset: block.offset } } : {}),
      };
    }
  } catch {
    // An invalid anchor cannot identify a passage.
  }
  return undefined;
}
