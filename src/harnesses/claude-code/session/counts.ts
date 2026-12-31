// The counts a response row's usage reads as, one reading for the reader (the step's metrics) and the writer (the
// counts a record's usage stands for, so an unedited step writes its row back byte for byte).

import { anthropic } from "../../../request/anthropic.ts";
import type { Metrics } from "../../../request/records.ts";
import type { JsonObject } from "../../../shared/json.ts";

/** The counts a usage reads as: the two every row carries, and the cache and reasoning counts where not zero. */
export type Counts = Pick<Metrics, "input_tokens" | "output_tokens"> &
  Partial<Pick<Metrics, "cache_read_tokens" | "cache_write_tokens" | "reasoning_tokens">>;

/** The count names, in the order the writer compares a step's metrics with its record's reading. */
export const COUNT_NAMES = [
  "input_tokens",
  "output_tokens",
  "cache_read_tokens",
  "cache_write_tokens",
  "reasoning_tokens",
] as const satisfies readonly (keyof Metrics)[];

/**
 * The counts of `usage` through the Messages dialect, the output including the thinking tokens where the row's
 * `output_tokens` stands below them (ATIF admits reasoning only inside output; the page's `cut-short-usage` row); a
 * zero cache or reasoning count is left out, so a step equals one that never had it.
 */
export function countsOf(usage: JsonObject): Counts {
  const read = anthropic.parseUsage(usage);
  const { cache_read_tokens, cache_write_tokens, reasoning_tokens } = read;

  return {
    input_tokens: read.input_tokens,
    output_tokens: Math.max(read.output_tokens, reasoning_tokens),
    ...(cache_read_tokens === 0 ? {} : { cache_read_tokens }),
    ...(cache_write_tokens === 0 ? {} : { cache_write_tokens }),
    ...(reasoning_tokens === 0 ? {} : { reasoning_tokens }),
  };
}
