// The digest a fetched text is pinned by in a profile's source records, one spelling for every fetcher.

import { createHash } from "node:crypto";

/** The sha256 of `text` as `sha256:<hex>`. */
export function sha256Of(text: string): string {
  return `sha256:${createHash("sha256").update(text, "utf8").digest("hex")}`;
}
