// The wire contract with every other ATIF tool: a document written by verbatim reads back to the same bytes, the
// blobs it names resolve beside it, the leniencies the spec asks of a reader hold, and the two formats verbatim
// does not read are refused by name. Cross-line refusals are the conformance suite's.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseAtifV2, readAtifFile } from "../../../src/atif/v2/read.ts";
import { writeAtifV2 } from "../../../src/atif/v2/write.ts";
import { refusal } from "../../helpers/atif/refusal.ts";

const FIXTURES = join(import.meta.dir, "..", "..", "fixtures", "atif");
const V2_FIXTURES = readdirSync(FIXTURES)
  .filter((name) => name.endsWith(".atif.jsonl"))
  .sort();
const SVG_DIGEST = "urn:sha256:5773e4fc1ba216be1edbc6a0d78bba2d92445ef700ebcb1f3c285df9e031194f";
const SVG_PATH = "blobs/sha256/57/5773e4fc1ba216be1edbc6a0d78bba2d92445ef700ebcb1f3c285df9e031194f";

function fixture(name: string): string {
  return readFileSync(join(FIXTURES, name), "utf8");
}

test.each(V2_FIXTURES)("%s reads and writes back byte for byte", (name) => {
  const text = fixture(name);

  expect(writeAtifV2(parseAtifV2(text).document)).toBe(text);
});

test("the file reader resolves a blob beside the file by digest and refuses a tampered one", () => {
  const read = readAtifFile(join(FIXTURES, "image-by-digest.atif.jsonl"));
  const svg = read.blobs.get(SVG_DIGEST);

  expect(read.format).toBe("v2-trajectories");
  expect(svg === undefined ? undefined : Buffer.from(svg).toString("utf8")).toBe(
    readFileSync(join(FIXTURES, SVG_PATH), "utf8"),
  );
  expect(
    read.blobs.get("urn:sha256:0000000000000000000000000000000000000000000000000000000000000000"),
  ).toBe(undefined);

  const scratch = mkdtempSync(join(tmpdir(), "verbatim-atif-read-"));
  try {
    writeFileSync(join(scratch, "image.atif.jsonl"), fixture("image-by-digest.atif.jsonl"));
    mkdirSync(join(scratch, "blobs", "sha256", "57"), { recursive: true });
    writeFileSync(join(scratch, SVG_PATH), "not the bytes the digest names");

    const tampered = readAtifFile(join(scratch, "image.atif.jsonl"));
    expect(refusal(() => tampered.blobs.get(SVG_DIGEST)).rule).toBe("blob-digest-mismatch");
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("the reader keeps the spec's two leniencies, each with a warning: a byte order mark, unknown meta keys", () => {
  const lines = fixture("text-turn.atif.jsonl").split("\n");
  const meta = JSON.parse(lines[0] as string);
  meta.meta.future_hint = "v2.1-preview";
  const text = `\uFEFF${[JSON.stringify(meta), ...lines.slice(1)].join("\n")}`;

  const { document, warnings } = parseAtifV2(text);

  expect(warnings.map((warning) => [warning.rule, warning.line])).toEqual([
    ["reader-stripped-bom", 1],
    ["unknown-field", 1],
  ]);
  expect(document.meta).toEqual({ schema_version: "ATIF-v2.0", document_type: "trajectories" });
  expect(writeAtifV2(document)).toBe(fixture("text-turn.atif.jsonl"));
});

test.each([
  ["events.atif-e.jsonl", "invalid-record-type", /events document/],
  ["headerless-events.atif-e.jsonl", "invalid-meta-header", /headerless ATIF events stream/],
])("%s is refused as %s, naming what it is", (name, rule, message) => {
  const error = refusal(() => readAtifFile(join(FIXTURES, name)));

  expect([error.rule, error.message]).toEqual([rule, expect.stringMatching(message)]);
});

// JSON.parse rounds the integer literal 9007199254740993 to ...992 and 2^63 to a float, so an integer literal
// past 2^53 - 1 is refused with its spelling; a float spelling of such a value is a float, which an integer
// field refuses in the schema walk. The int64 boundary literals are inside int64 and still unrepresentable.
test.each([
  [
    "9007199254740993",
    "invalid-json",
    /"input_tokens" 9007199254740993 exceeds 2\^53 - 1.*inside int64/,
  ],
  ["9223372036854775807", "invalid-json", /9223372036854775807 exceeds 2\^53 - 1.*inside int64/],
  ["-9223372036854775808", "invalid-json", /-9223372036854775808 exceeds 2\^53 - 1.*inside int64/],
  [
    "9223372036854775808",
    "integer-out-of-range",
    /"input_tokens" 9223372036854775808 is outside int64/,
  ],
  [
    "9007199254740993e0",
    "schema-violation",
    /input_tokens is written as 9007199254740993e0, not an integer/,
  ],
  [
    "9007199254740993.0",
    "schema-violation",
    /input_tokens is written as 9007199254740993.0, not an integer/,
  ],
  ["12.0", "schema-violation", /input_tokens is written as 12.0, not an integer/],
  ["1e400", "invalid-json", /"input_tokens" is not a finite number \(1e400\)/],
])("an input_tokens literal of %s is refused as %s, never rounded", (literal, rule, message) => {
  const text = fixture("text-turn.atif.jsonl").replace(
    '"input_tokens":12',
    `"input_tokens":${literal}`,
  );
  const error = refusal(() => parseAtifV2(text));

  expect([error.rule, error.line, error.message]).toEqual([
    rule,
    5,
    expect.stringMatching(message),
  ]);
});

// JSON.parse makes 1.00000000000000001 into 1 before anything can see the fraction, so the spelling is what an
// integer field is held to; a float field, and an opaque payload, take any finite float at any magnitude.
test("an integer field refuses a fractional spelling; float fields and opaque payloads take any float", () => {
  const original = fixture("text-turn.atif.jsonl");
  const fractionalStep = original.replace('"step_id":1,', '"step_id":1.00000000000000001,');
  const fractionalDuration = original.replaceAll(
    '"total_duration_ms":2000',
    '"total_duration_ms":2000.0',
  );
  const avogadro = original.replace(
    '"message_was_string":true}}}}\n{"type":"step"',
    '"message_was_string":true,"count":6.02214076e23}}}}\n{"type":"step"',
  );

  expect(refusal(() => parseAtifV2(fractionalStep)).message).toBe(
    "line 4: step_id is written as 1.00000000000000001, not an integer [schema-violation]",
  );
  expect(writeAtifV2(parseAtifV2(fractionalDuration).document)).toBe(original);
  expect(
    parseAtifV2(avogadro).document.trajectories[0]?.steps[0]?.extensions?.["com.harborframework.v1"]
      ?.count,
  ).toBe(6.02214076e23);
});

// A manifest preview may leave any field out, so an absent parent_trajectory_id says nothing there; the
// lineage fields it does carry still have to agree on whether the trajectory is a root.
test("a manifest preview whose lineage fields disagree is refused; one that omits the parent is not", () => {
  const lines = fixture("text-turn.atif.jsonl").split("\n");
  const withPreview = (trajectory: object): string => {
    const meta = JSON.parse(lines[0] as string);
    meta.meta.manifest.trajectories[0].trajectory = trajectory;
    return [JSON.stringify(meta), ...lines.slice(1)].join("\n");
  };

  const error = refusal(() =>
    parseAtifV2(withPreview({ parent_trajectory_id: "other", trajectory_depth: 0 })),
  );

  expect([error.rule, error.line]).toEqual(["schema-violation", 1]);
  expect(error.detail).toMatch(/lineage fields disagree/);
  expect(parseAtifV2(withPreview({ trajectory_depth: 1 })).warnings).toEqual([]);
});

// ajv-formats takes an offset without minutes (+01), which RFC 3339 does not write; the walk holds every
// Timestamp-typed field to the grammar, so the value is refused by name instead of losing every comparison.
test("a timestamp with an offset without minutes is refused by field; the same offset with minutes reads", () => {
  const at = (timestamp: string): string =>
    fixture("text-turn.atif.jsonl").replaceAll("2026-01-02T10:00:00Z", timestamp);

  const error = refusal(() => parseAtifV2(at("2026-01-02T10:00:00+01")));

  expect([error.rule, error.line]).toEqual(["schema-violation", 1]);
  expect(error.detail).toBe('start_time "2026-01-02T10:00:00+01" is not an RFC 3339 date-time');
  expect(parseAtifV2(at("2026-01-02T10:00:00+01:00")).warnings).toEqual([]);
});
