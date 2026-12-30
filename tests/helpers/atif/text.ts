// The writer's output as one string, for a test that compares it to a fixture's text or hands it to a parser: the
// writer itself gives the lines, since a document's text can outgrow one string, and a test joins them as the
// example writer does for its own file; a stream of bytes is collected with node's own buffer().
import type { AtifTrajectory } from "../../../src/atif/document/records.ts";
import { writeAtifV2 } from "../../../src/atif/v2/write.ts";

/**
 * The document as ATIF v2.0 NDJSON text, the writer's lines joined.
 *
 * @throws {AtifError} the document would not read back as valid ATIF
 */
export function atifText(document: AtifTrajectory): string {
  return [...writeAtifV2(document)].join("");
}
