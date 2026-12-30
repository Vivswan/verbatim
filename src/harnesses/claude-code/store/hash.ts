// The hash Claude Code names a sent message by: SHA-256 over the message as it went out, every key sorted deep, a
// bare string content lifted to one text block, the blocks fed one by one so a message past the runtime's string
// limit hashes as the harness, on another engine, hashed it. @discoveryjs/json-ext's stringifyChunked spells a kept
// number literal as {"rawJSON":"..."} where JSON.stringify spells its digits (1.1.0), so the frame stays here.

import { constants } from "node:buffer";
import { createHash } from "node:crypto";
import sortKeys from "sort-keys";
import { isJsonObject } from "../../../shared/json.ts";
import { type Block, HARNESS_NAME } from "../harness/records.ts";

/** A message as the index hashes it: the wire message, `role` and `content` with whatever the harness sent beside them (a system message's `output_config`); a stored row's reply fields (`id`, `model`, `usage`) are not sent and not given. */
export interface HashedMessage {
  readonly [key: string]: unknown;
  readonly role: string;
  readonly content: string | readonly Block[];
}

// A kept number literal is not sorted into, so it stays by reference and spells as its digits; sorted into, it
// is copied to a plain object (hash.test.ts). A scalar (the role) has no keys to sort.
function canonical(value: unknown): string {
  const sorted =
    isJsonObject(value) || Array.isArray(value)
      ? sortKeys(value, { deep: ({ value: inner }) => !JSON.isRawJSON(inner) })
      : value;
  try {
    return JSON.stringify(sorted);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;

    throw new Error(
      `${HARNESS_NAME} cannot hash a message: one block's canonical JSON passes the 0x${constants.MAX_STRING_LENGTH.toString(16)} characters the runtime holds in one string (${error.message})`,
    );
  }
}

/** The index's hash of `message`, a key with no value left out as JSON.stringify leaves it. */
export function messageHash(message: HashedMessage): string {
  const content =
    typeof message.content === "string"
      ? [{ type: "text", text: message.content }]
      : message.content;
  // The pieces spell JSON.stringify of the whole sorted message byte for byte: the keys in sort-keys' order (the
  // runtime's), and the deep sort reaches each block the same from the whole or on its own.
  const keys = Object.keys(message)
    .filter((key) => message[key] !== undefined)
    .sort();
  const hash = createHash("sha256").update("{");
  keys.forEach((key, index) => {
    if (index > 0) hash.update(",");
    hash.update(`${JSON.stringify(key)}:`);
    if (key !== "content") {
      hash.update(canonical(message[key]));
      return;
    }

    hash.update("[");
    content.forEach((block, at) => {
      if (at > 0) hash.update(",");
      hash.update(canonical(block));
    });
    hash.update("]");
  });
  hash.update("}");

  return hash.digest("hex");
}

/**
 * The hash of a row's result blocks, content and all, as the record keeps it to tell an unchanged result from an
 * edit: the harness's structured copy of the result stands while the blocks written hash the same.
 */
export function resultDigest(results: readonly Block[]): string {
  return messageHash({ role: "user", content: results });
}
