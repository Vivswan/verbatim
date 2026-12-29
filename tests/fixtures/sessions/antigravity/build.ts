#!/usr/bin/env bun
// Builds a conversation database from a hand-authored JSON conversation, so a `.db` fixture is never a copy of a
// real run: `bun build.ts <conversation.json> <out.db>`. The JSON is the store's decoded form, the same shape the
// reader produces; tests call `buildFixture` into a scratch directory they remove.

import { readFileSync } from "node:fs";
import type { Conversation } from "../../../../src/harnesses/antigravity/harness/records.ts";
import { writeConversation } from "../../../../src/harnesses/antigravity/store/store.ts";

/** Read a JSON conversation fixture. */
export function readFixture(path: string): Conversation {
  return JSON.parse(readFileSync(path, "utf8")) as Conversation;
}

/** Encode a JSON conversation fixture into a database at `out`. */
export function buildFixture(fixture: string, out: string): Conversation {
  const conversation = readFixture(fixture);
  writeConversation(out, conversation);

  return conversation;
}

if (import.meta.main) {
  const [fixture, out] = process.argv.slice(2);
  if (fixture === undefined || out === undefined) {
    process.stderr.write("usage: build.ts <conversation.json> <out.db>\n");
    process.exit(2);
  }

  buildFixture(fixture, out);
}
