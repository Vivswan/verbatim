// The hash Claude Code names a sent message by: SHA-256 over the role and content with keys sorted deep, a bare
// string content lifted to one text block. The request index names every message this way, so the writer and the
// request derivation both hash the same.

import { createHash } from "node:crypto";
import sortKeys from "sort-keys";
import type { Block } from "../harness/records.ts";

/** A message as the index hashes it. */
export interface HashedMessage {
  readonly role: string;
  readonly content: string | readonly Block[];
}

/** The index's hash of `message`. */
export function messageHash(message: HashedMessage): string {
  const content =
    typeof message.content === "string"
      ? [{ type: "text", text: message.content }]
      : message.content;
  const canonical = JSON.stringify(sortKeys({ role: message.role, content }, { deep: true }));

  return createHash("sha256").update(canonical).digest("hex");
}

/** The hash of a result block, content and all, as the record keeps it to tell an unchanged result from an edit. */
export function resultDigest(block: Block): string {
  return messageHash({ role: "user", content: [block] });
}
