// The hash Claude Code names a sent message by: SHA-256 over the role and content with keys sorted deep, a bare
// string content lifted to one text block, fed block by block so a message past the runtime's string limit hashes
// as the harness, on another engine, hashed it. @discoveryjs/json-ext's stringifyChunked spells a kept number
// literal as {"rawJSON":"..."} where JSON.stringify spells its digits (1.1.0), so the frame stays here.

import { constants } from "node:buffer";
import { createHash } from "node:crypto";
import sortKeys from "sort-keys";
import { type Block, HARNESS_NAME } from "../harness/records.ts";

/** A message as the index hashes it. */
export interface HashedMessage {
  readonly role: string;
  readonly content: string | readonly Block[];
}

// A kept number literal is not sorted into, so it stays by reference and spells as its digits; sorted into, it
// is copied to a plain object (hash.test.ts).
function canonical(block: Block): string {
  const sorted = sortKeys(block, { deep: ({ value }) => !JSON.isRawJSON(value) });
  try {
    return JSON.stringify(sorted);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;

    throw new Error(
      `${HARNESS_NAME} cannot hash a message: one block's canonical JSON passes the 0x${constants.MAX_STRING_LENGTH.toString(16)} characters the runtime holds in one string (${error.message})`,
    );
  }
}

/** The index's hash of `message`. */
export function messageHash(message: HashedMessage): string {
  const content =
    typeof message.content === "string"
      ? [{ type: "text", text: message.content }]
      : message.content;
  // The pieces spell JSON.stringify of the whole sorted message byte for byte: the sorted keys put `content` before
  // `role`, and the deep sort reaches each block the same from the whole or on its own.
  const hash = createHash("sha256").update('{"content":[');
  content.forEach((block, index) => {
    if (index > 0) hash.update(",");
    hash.update(canonical(block));
  });
  hash.update(`],"role":${JSON.stringify(message.role)}}`);

  return hash.digest("hex");
}

/**
 * The hash of a row's result blocks, content and all, as the record keeps it to tell an unchanged result from an
 * edit: the harness's structured copy of the result stands while the blocks written hash the same.
 */
export function resultDigest(results: readonly Block[]): string {
  return messageHash({ role: "user", content: results });
}
