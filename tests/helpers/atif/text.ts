// The writer's output as one string, for a test that compares it to a fixture's text or hands it to a parser: the
// writer itself gives the lines, since a document's text can outgrow one string, and a test joins them as the
// example writer does for its own file; a stream of bytes is collected with node's own buffer().
// fixtureDocument is the other direction: a hand-authored fixture under tests/fixtures/atif, parsed as the file `to`
// reads it (hydrated).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { AtifTrajectory } from "../../../src/atif/document/records.ts";
import { parseAtifV2 } from "../../../src/atif/v2/read.ts";
import { writeAtifV2 } from "../../../src/atif/v2/write.ts";

/**
 * The document as ATIF v2.0 NDJSON text, the writer's lines joined.
 *
 * @throws {AtifError} the document would not read back as valid ATIF
 */
export function atifText(document: AtifTrajectory): string {
  return [...writeAtifV2(document)].join("");
}

const FIXTURES = join(import.meta.dir, "../../fixtures/atif");

/** The fixture `<name>.atif.jsonl`, parsed. */
export function fixtureDocument(name: string): AtifTrajectory {
  return parseAtifV2(readFileSync(join(FIXTURES, `${name}.atif.jsonl`), "utf8")).document;
}
