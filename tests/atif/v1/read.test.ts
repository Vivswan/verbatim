// The v1 migration as the spec's reference fixes it: each v1 fixture reads to its hand-written v2 twin, byte for
// byte, and the files a v1 document names resolve beside it and nowhere else.
import { expect, setDefaultTimeout, test } from "bun:test";
import {
  mkdirSync,
  mkdtempDisposableSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readJsonSync } from "fs-extra/esm";
import type { RuleSlug } from "../../../src/atif/document/records.ts";
import { parseAtifV1 } from "../../../src/atif/v1/read.ts";
import { readAtifFile } from "../../../src/atif/v2/read.ts";
import type { JsonObject } from "../../../src/shared/json.ts";
import { refusal } from "../../helpers/atif/refusal.ts";
import { atifText } from "../../helpers/atif/text.ts";
import { STORE_CAP } from "../../helpers/host/constants.ts";
import { spelledDirectory } from "../../helpers/host/fs.ts";

setDefaultTimeout(STORE_CAP);

const FIXTURES = join(import.meta.dir, "..", "..", "fixtures", "atif");
const V1_FIXTURES = readdirSync(FIXTURES)
  .filter((name) => name.endsWith(".v1.json"))
  .sort();

function segment(id: string, next: string | undefined): string {
  return JSON.stringify({
    schema_version: "ATIF-v1.8",
    session_id: "sess-chain",
    trajectory_id: id,
    agent: { name: "example-agent", version: "1.0.0" },
    steps: [{ step_id: 1, timestamp: "2026-05-06T07:00:00Z", source: "user", message: `in ${id}` }],
    ...(next === undefined ? {} : { continued_trajectory_ref: next }),
  });
}

/** The rule and the detail (the field's path, then the reason) of the refusal `text` earns. */
function refused(text: string): readonly [RuleSlug, string] {
  const error = refusal(() => parseAtifV1(text));

  return [error.rule, error.detail];
}

// The subagent fixture at `version` with its one reference replaced by `ref`: under v1.6 the child carries the
// session_id that minor requires, and a reference may stand on a legacy session_id alone.
function subagentDocument(version: string, ref: JsonObject): string {
  const document = readJsonSync(join(FIXTURES, "subagent-trajectory.v1.json"));
  const [child] = document.subagent_trajectories;
  document.schema_version = version;
  child.schema_version = version;
  if (version === "ATIF-v1.6") child.session_id = "sess-worker";
  document.steps[1].observation.results[0].subagent_trajectory_ref = [ref];

  return JSON.stringify(document);
}

test.each(V1_FIXTURES)("%s reads to its hand-written v2 twin, byte for byte", (name) => {
  const twin = readFileSync(join(FIXTURES, name.replace(".v1.json", ".atif.jsonl")), "utf8");
  const read = parseAtifV1(readFileSync(join(FIXTURES, name), "utf8"));

  expect(read.warnings).toEqual([]);
  expect(atifText(read.document)).toBe(twin);
});

// v1 integer fields are held to an integer spelling for the same reason the v2 reader is: JSON.parse has already
// made 2.0 into 2. A year below 0100 is kept as written; Date.UTC alone would read 0099 as 1999. A leap second
// is a timestamp only at 23:59 UTC, the one place the v2 schema's date-time format takes it.
test("v1 timestamps and integers: float spelling refused, year 0099 kept, leap second only at 23:59 UTC", () => {
  const original = readFileSync(join(FIXTURES, "text-turn.v1.json"), "utf8");
  const at = (timestamp: string): string => original.replace("2026-01-02T10:00:00Z", timestamp);

  expect(refused(original.replace('"step_id": 2,', '"step_id": 2.0,'))).toEqual([
    "v1-invalid-step",
    "the document.steps[1].step_id: is not an integer",
  ]);
  expect(
    refused(original.replace('"step_id": 2,', '"step_id": 2, "llm_call_count": 1.0,')),
  ).toEqual([
    "v1-invalid-llm-call-count",
    "the document.steps[1].llm_call_count: is not an integer",
  ]);
  expect(
    parseAtifV1(at("0099-01-02T03:04:05Z")).document.trajectories[0]?.steps[0]?.start_time,
  ).toBe("0099-01-02T03:04:05Z");
  expect(
    parseAtifV1(at("2025-12-31T18:59:60-05:00")).document.trajectories[0]?.steps[0]?.start_time,
  ).toBe("2025-12-31T23:59:60Z");
  expect(refused(at("2026-01-02T10:00:60Z"))).toEqual([
    "v1-invalid-step",
    'the document.steps[0].timestamp: "2026-01-02T10:00:60Z" is not an ISO 8601 timestamp',
  ]);
});

// The archival forms v1 carries beyond RFC 3339, each normalized as the migration reference reads it: a naive
// time as UTC with its warning, a comma fraction kept to nine digits, an offset without its colon folded in.
test.each([
  ["2026-01-02 10:00", "2026-01-02T10:00:00Z", true],
  ["2026-01-02T10:00:00,123456789123+0530", "2026-01-02T04:30:00.123456789Z", false],
  ["2026-01-02", "2026-01-02T00:00:00Z", true],
])("a v1 timestamp %s reads as %s", (timestamp, normalized, naive) => {
  const original = readFileSync(join(FIXTURES, "text-turn.v1.json"), "utf8");
  const read = parseAtifV1(original.replace("2026-01-02T10:00:00Z", timestamp));

  expect(read.document.trajectories[0]?.steps[0]?.start_time).toBe(normalized);
  expect(read.warnings.map((warning) => warning.rule)).toEqual(
    naive ? ["migration-naive-timestamp"] : [],
  );
});

// An offset past 23:59 is not a timezone, and one that folds the instant out of the years 0000 to 9999 names
// a UTC time RFC 3339 cannot write; normalizing either would move the step in silence.
test.each(["2026-01-02T10:00:02+99:99", "0000-01-01T00:00:00+01:00", "9999-12-31T23:59:59-01:00"])(
  "a v1 timestamp %s is refused, not normalized",
  (timestamp) => {
    const text = readFileSync(join(FIXTURES, "text-turn.v1.json"), "utf8").replace(
      "2026-01-02T10:00:02Z",
      timestamp,
    );

    expect(refused(text)).toEqual([
      "v1-invalid-step",
      `the document.steps[1].timestamp: "${timestamp}" is not an ISO 8601 timestamp`,
    ]);
  },
);

// The suite's rules name a missing schema_version and missing steps by their own slugs, with no case for the
// omission itself; a required-property fault sits on the record's node, which carries the record's slug, not the field's.
test.each([
  ["schema_version", "v1-invalid-schema-version"],
  ["steps", "v1-invalid-step"],
] as const)("a v1 document without %s is refused as %s at that field", (field, rule) => {
  const { [field]: _omitted, ...document } = JSON.parse(segment("seg-1", undefined));

  expect(refused(JSON.stringify(document))).toEqual([rule, `the document.${field}: is required`]);
});

// A refused key is spelled as the grammar spells a path: a root key no identifier spells opens with its bracket
// straight after the label, a nested one under its holder, a bare one after a dot. A dot before a bracket is no
// path of the grammar: fieldKeys rejects that spelling as malformed.
const OPENING = '"schema_version": "ATIF-v1.8",';
const REFUSED_KEYS: readonly (readonly [
  kind: string,
  edit: (text: string) => string,
  where: string,
])[] = [
  [
    "quoted root key",
    (text) => text.replace(OPENING, `"$schema": "https://example.com/atif.json", ${OPENING}`),
    'the document["$schema"]',
  ],
  [
    "quoted nested key",
    (text) => text.replace('"agent": { ', '"agent": { "$schema": "x", '),
    'the document.agent["$schema"]',
  ],
  [
    "bare root key",
    (text) => text.replace(OPENING, `"unknown": 1, ${OPENING}`),
    "the document.unknown",
  ],
];

test.each(REFUSED_KEYS)(
  "a %s outside v1 is refused at its path in the field grammar",
  (_kind, edit, where) => {
    const text = edit(readFileSync(join(FIXTURES, "text-turn.v1.json"), "utf8"));

    expect(refused(text)).toEqual(["v1-invalid-trajectory", `${where}: is not an ATIF v1 field`]);
  },
);

test("a v1 document with a byte order mark reads, with the warning the v2 reader also gives", () => {
  const read = parseAtifV1(`\uFEFF${readFileSync(join(FIXTURES, "text-turn.v1.json"), "utf8")}`);

  expect(read.warnings.map((warning) => warning.rule)).toEqual(["reader-stripped-bom"]);
  expect(atifText(read.document)).toBe(
    readFileSync(join(FIXTURES, "text-turn.atif.jsonl"), "utf8"),
  );
});

// outside.json sits one level above the two segments, so a resolver without the parent-segment check would
// find it: the test is red with that check removed and green with it.
test("a continuation resolves beside the file, BOM and all; a path that leaves the directory stays unresolved", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-atif-v1-"));

  mkdirSync(join(scratch.path, "run"));
  writeFileSync(join(scratch.path, "run", "first.json"), segment("seg-1", "second.json"));
  writeFileSync(
    join(scratch.path, "run", "second.json"),
    `\uFEFF${segment("seg-2", "../outside.json")}`,
  );
  writeFileSync(join(scratch.path, "outside.json"), segment("seg-outside", undefined));

  const read = await readAtifFile(join(scratch.path, "run", "first.json"));

  expect(read.format).toBe("v1-minified");
  expect(
    read.document.trajectories.map((entry) => [entry.trajectory_id, entry.steps.length]),
  ).toEqual([["seg-1", 2]]);
  expect(read.warnings).toEqual([
    { rule: "reader-stripped-bom", message: expect.stringContaining('"second.json"') },
    {
      rule: "migration-unresolved-external-ref",
      message: expect.stringContaining('"../outside.json"'),
    },
  ]);
});

// The continuation is the document's sibling as the kernel places it: resolving the directory lexically collapsed a
// `..` after a linked directory into another directory, where the continuation is not.
test("a continuation beside a document spelled through a linked directory and `..` resolves where the kernel puts the document", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-atif-v1-"));
  const directory = spelledDirectory(scratch.path, "linked and `..`").spelled;
  writeFileSync(`${directory}/first.json`, segment("seg-1", "second.json"));
  writeFileSync(`${directory}/second.json`, segment("seg-2", undefined));

  const read = await readAtifFile(`${directory}/first.json`);

  expect(read.warnings).toEqual([]);
  expect(
    read.document.trajectories.map((entry) => [entry.trajectory_id, entry.steps.length]),
  ).toEqual([["seg-1", 2]]);
});

// The migration reference copies a v1 value into a v2 integer field only when it is a JSON integer; 1e18 is
// a float whose digits the writer would refuse as past 2^53 - 1, so it stays in the v1 extension copy.
test("a compaction token count spelled as a float is not promoted; the copy keeps it and the writer accepts the result", () => {
  const text = readFileSync(join(FIXTURES, "compaction-step.v1.json"), "utf8").replace(
    '"tokens_before": 905',
    '"tokens_before": 1e18',
  );

  const read = parseAtifV1(text);
  const step = read.document.trajectories[0]?.steps[2];
  const copy = step?.extensions?.["com.harborframework.v1"]?.extra as {
    context_management: { tokens_before: number };
  };

  expect(step?.compaction).toEqual({
    trigger: "compaction",
    boundary: "replace",
    summary: "Summary: the user asked to keep going; the agent kept working.",
    tokens_after: 20,
  });
  expect(copy.context_management.tokens_before).toBe(1e18);
  expect(read.warnings).toEqual([
    {
      rule: "migration-unpromoted-non-integer",
      message: expect.stringContaining("extra.context_management.tokens_before=1e18"),
    },
  ]);
  expect(atifText(read.document)).toBe(
    readFileSync(join(FIXTURES, "compaction-step.atif.jsonl"), "utf8")
      .replace('kept working.","tokens_before":905,', 'kept working.",')
      .replace(
        '"boundary":"replace","tokens_before":905',
        '"boundary":"replace","tokens_before":1e+18',
      ),
  );
});

// Aliases are tried in precedence order; one holding a float is named and passed over, and the next wins.
test("a metrics.extra alias spelled as a float is passed over with a warning and the next alias is promoted", () => {
  const text = readFileSync(join(FIXTURES, "tool-action.v1.json"), "utf8").replace(
    '"cached_tokens": 10,',
    '"cached_tokens": 10, "extra": { "cache_write_tokens": 5.0, "cache_creation_input_tokens": 3 },',
  );

  const read = parseAtifV1(text);
  const metrics = read.document.trajectories[0]?.steps[1]?.metrics;

  expect(metrics?.cache_write_tokens).toBe(3);
  expect(metrics?.extensions).toEqual({
    "com.harborframework.v1": {
      extra: { cache_write_tokens: 5, cache_creation_input_tokens: 3 },
    },
  });
  expect(read.warnings).toEqual([
    {
      rule: "migration-unpromoted-non-integer",
      message: expect.stringContaining("metrics.extra.cache_write_tokens=5.0"),
    },
  ]);
});

// JSON.parse makes "__proto__" an own key like any other; a merge by assignment would run the inherited setter
// and drop it, so observation extras are merged as data properties.
test('an observation extra keyed "__proto__" survives the merge into observation_extra', () => {
  const text = readFileSync(join(FIXTURES, "tool-action.v1.json"), "utf8").replace(
    '"extra": { "exit_code": 0 }',
    '"extra": { "exit_code": 0, "__proto__": { "planted": true } }',
  );

  const written = atifText(parseAtifV1(text).document);

  expect(written).toContain('"observation_extra":{"exit_code":0,"__proto__":{"planted":true}}');
});

// An empty trajectory_id names nothing, and so does an empty legacy session_id, the one name a v1.6 reference
// may stand on; the same reference with its name filled in reads.
test.each([
  ["ATIF-v1.7", { trajectory_id: "" }, { trajectory_id: "worker" }],
  ["ATIF-v1.6", { session_id: "" }, { session_id: "sess-worker" }],
])(
  "an %s subagent reference whose one name is empty, %p, is refused as naming nothing",
  (version, empty, named) => {
    expect(refused(subagentDocument(version, empty))).toEqual([
      "v1-invalid-subagent-ref",
      "the document.steps[1].observation.results[0].subagent_trajectory_ref[0]: names neither trajectory_id nor trajectory_path",
    ]);
    expect(parseAtifV1(subagentDocument(version, named)).warnings).toEqual([]);
  },
);
