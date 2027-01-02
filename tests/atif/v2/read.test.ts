// The wire contract with every other ATIF tool: a document written by verbatim reads back to the same bytes, the
// blobs it names resolve beside it, the leniencies the spec asks of a reader hold, and the two formats verbatim
// does not read are refused by name. A cross-line refusal the conformance suite has a case for is the suite's;
// the ones it has none for are pinned at the end, each with the control that differs by the least that is valid.
import { expect, setDefaultTimeout, test } from "bun:test";
import {
  mkdirSync,
  mkdtempDisposableSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { AtifTrajectory, RuleSlug, Step } from "../../../src/atif/document/records.ts";
import { hydrate } from "../../../src/atif/v2/hydrate.ts";
import { parseAtifV2, readAtifFile } from "../../../src/atif/v2/read.ts";
import { refusal } from "../../helpers/atif/refusal.ts";
import { atifText } from "../../helpers/atif/text.ts";
import { CHILD_CAP, scaled } from "../../helpers/host/constants.ts";

setDefaultTimeout(CHILD_CAP);

const FIXTURES = join(import.meta.dir, "..", "..", "fixtures", "atif");
const V2_FIXTURES = readdirSync(FIXTURES)
  .filter((name) => name.endsWith(".atif.jsonl"))
  .sort();
const SVG_DIGEST = "urn:sha256:5773e4fc1ba216be1edbc6a0d78bba2d92445ef700ebcb1f3c285df9e031194f";
const SVG_PATH = "blobs/sha256/57/5773e4fc1ba216be1edbc6a0d78bba2d92445ef700ebcb1f3c285df9e031194f";
const READ_MODULE = resolve(import.meta.dir, "../../../src/atif/v2/read.ts");
const META_LINE =
  '{"type":"meta","meta":{"schema_version":"ATIF-v2.0","document_type":"trajectories"}}';
// A pipe's producer: node writes the file named to stdout, since cat is not on the unit tier's PATH.
const WRITE_OUT = 'process.stdout.write(require("node:fs").readFileSync(process.argv[1]))';
// A child reading its own stdin through the reader, and whether that stdin is a pipe.
const PIPE_PROBE = `
  const { fstatSync } = await import("node:fs");
  const { readAtifFile } = await import(${JSON.stringify(READ_MODULE)});
  const { document } = await readAtifFile("/dev/stdin");
  process.stdout.write(JSON.stringify({ fifo: fstatSync(0).isFIFO(), steps: document.trajectories[0].steps.length }));
`;
// The reader's probe: a file of PADDED_RECORDS step records padded to PADDED_LINE_BYTES with whitespace outside
// their strings, which the parse drops, read through the reader or as one string in a node process (the shipped
// runtime), with the process's peak resident memory over the read, so a string built and dropped on the way still
// counts. A heap cap would not do: node keeps a large decoded string outside the V8 heap.
const PADDED_RECORDS = 500;
const PADDED_LINE_BYTES = 100 * 1024;
const PROCFS = process.platform === "linux";
const READ_PROBE = `
  const [, file, mode] = process.argv;
  const { readFileSync } = await import("node:fs");
  const { readAtifFile } = await import(${JSON.stringify(READ_MODULE)});
  const base = process.resourceUsage().maxRSS * 1024;
  const held = mode === "whole" ? readFileSync(file, "utf8") : await readAtifFile(file);
  const peak = process.resourceUsage().maxRSS * 1024;
  const steps = typeof held === "string" ? 0 : held.document.trajectories[0].steps.length;
  process.stdout.write(JSON.stringify({ steps, growth: peak - base }));
`;

function fixture(name: string): string {
  return readFileSync(join(FIXTURES, name), "utf8");
}

/** A record's line padded with spaces before its closing brace to `bytes`, which the parse drops. */
function padded(line: string, bytes: number): string {
  return `${line.slice(0, -1)}${" ".repeat(bytes - line.length)}}`;
}

// A process's peak starts at the size of the process it was forked from (Linux records the forked copy's high-water
// mark at the exec), so the probe is forked from a shell of a few megabytes, never from this suite.
function peakGrowth(file: string, mode: "reader" | "whole"): { steps: number; growth: number } {
  const child = Bun.spawnSync(
    ["sh", "-c", 'node --input-type=module -e "$0" "$1" "$2"', READ_PROBE, file, mode],
    { stdout: "pipe", stderr: "pipe" },
  );
  if (child.exitCode !== 0) throw new Error(child.stderr.toString());

  return JSON.parse(child.stdout.toString()) as { steps: number; growth: number };
}

test.each(V2_FIXTURES)("%s reads and writes back byte for byte", (name) => {
  const text = fixture(name);

  expect(atifText(parseAtifV2(text).document)).toBe(text);
});

test("the file reader resolves a blob beside the file by digest and refuses a tampered one", async () => {
  const read = await readAtifFile(join(FIXTURES, "image-by-digest.atif.jsonl"));
  const svg = read.blobs.get(SVG_DIGEST);

  expect(read.format).toBe("v2-trajectories");
  expect(svg === undefined ? undefined : Buffer.from(svg).toString("utf8")).toBe(
    readFileSync(join(FIXTURES, SVG_PATH), "utf8"),
  );
  expect(
    read.blobs.get("urn:sha256:0000000000000000000000000000000000000000000000000000000000000000"),
  ).toBe(undefined);

  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-atif-read-"));

  writeFileSync(join(scratch.path, "image.atif.jsonl"), fixture("image-by-digest.atif.jsonl"));
  mkdirSync(join(scratch.path, "blobs", "sha256", "57"), { recursive: true });
  writeFileSync(join(scratch.path, SVG_PATH), "not the bytes the digest names");

  const tampered = await readAtifFile(join(scratch.path, "image.atif.jsonl"));
  expect(refusal(() => tampered.blobs.get(SVG_DIGEST)).rule).toBe("blob-digest-mismatch");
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
  expect(atifText(document)).toBe(fixture("text-turn.atif.jsonl"));
});

test.each([
  [
    "events.atif-e.jsonl",
    "invalid-record-type",
    'an ATIF events document (meta.document_type "events"); verbatim reads trajectories documents, so consolidate it first',
  ],
  [
    "headerless-events.atif-e.jsonl",
    "invalid-meta-header",
    "line 1 is an event record, a headerless ATIF events stream; verbatim reads trajectories documents",
  ],
])("%s is refused as %s, naming what it is", async (name, rule, detail) => {
  await expect(readAtifFile(join(FIXTURES, name))).rejects.toMatchObject({
    name: "AtifError",
    rule,
    detail,
  });
});

// JSON.parse rounds the integer literal 9007199254740993 to ...992 and 9223372036854775807 to 2^63, so an
// integer literal past 2^53 - 1 is refused; a float spelling of such a value is a float, which an integer field
// refuses through the record check's integer keyword. Both int64 endpoints lie outside the safe integer range (the
// minimum a double holds exactly, the maximum not), so both are refused, never rounded.
test.each([
  [
    "9007199254740993",
    "invalid-json",
    /^"input_tokens" 9007199254740993 exceeds 2\^53 - 1\b.*inside int64\b/,
  ],
  [
    "9223372036854775807",
    "invalid-json",
    /^"input_tokens" 9223372036854775807 exceeds 2\^53 - 1\b.*inside int64\b/,
  ],
  [
    "-9223372036854775808",
    "invalid-json",
    /^"input_tokens" -9223372036854775808 exceeds 2\^53 - 1\b.*inside int64\b/,
  ],
  [
    "9223372036854775808",
    "integer-out-of-range",
    /^"input_tokens" 9223372036854775808 is outside int64$/,
  ],
  [
    "9007199254740993e0",
    "schema-violation",
    /^input_tokens is written as 9007199254740993e0, not an integer$/,
  ],
  [
    "9007199254740993.0",
    "schema-violation",
    /^input_tokens is written as 9007199254740993\.0, not an integer$/,
  ],
  ["12.0", "schema-violation", /^input_tokens is written as 12\.0, not an integer$/],
  ["1e400", "invalid-json", /^"input_tokens" is not a finite number \(1e400\)$/],
])("an input_tokens literal of %s is refused as %s, never rounded", (literal, rule, detail) => {
  const text = fixture("text-turn.atif.jsonl").replace(
    '"input_tokens":12',
    `"input_tokens":${literal}`,
  );
  const error = refusal(() => parseAtifV2(text));

  expect([error.rule, error.line, error.detail]).toEqual([rule, 5, expect.stringMatching(detail)]);
});

// JSON.parse makes 1.00000000000000001 into 1 before anything can see the fraction, so the spelling is what an
// integer field is held to; a float field, and an opaque payload, take any finite float at any magnitude, an
// integral spelling (2000.0) among them, read as its number and written back in digits.
test("an integer field refuses a fractional spelling; float fields and opaque payloads take any float", () => {
  const original = fixture("text-turn.atif.jsonl");
  const fractionalStep = original.replace('"step_id":1,', '"step_id":1.00000000000000001,');
  const durationSpelled = (literal: string): string =>
    original.replaceAll('"total_duration_ms":2000', `"total_duration_ms":${literal}`);
  const avogadro = original.replace(
    '"message_was_string":true}}}}\n{"type":"step"',
    '"message_was_string":true,"count":6.02214076e23}}}}\n{"type":"step"',
  );
  // A read of the duration spelled otherwise: its warnings, the field at both records, and the text written back.
  // The writer's hydrate rolls a dropped final_metrics up again from the steps and the timestamps, and 2000.25 is
  // off the 2000 that rollup gives, so the text round trip tells a read from it.
  const durationRead = (text: string): unknown[] => {
    const read = parseAtifV2(text);

    return [
      read.warnings,
      read.document.trajectories[0]?.trajectory.final_metrics?.total_duration_ms,
      read.document.sessions[0]?.session.final_metrics?.total_duration_ms,
      atifText(read.document),
    ];
  };
  const refused = refusal(() => parseAtifV2(fractionalStep));

  expect([refused.rule, refused.line, refused.detail]).toEqual([
    "schema-violation",
    4,
    "step_id is written as 1.00000000000000001, not an integer",
  ]);
  expect(durationRead(durationSpelled("2000.25"))).toEqual([
    [],
    2000.25,
    2000.25,
    durationSpelled("2000.25"),
  ]);
  expect(durationRead(durationSpelled("2000.0"))).toEqual([[], 2000, 2000, original]);
  expect(
    parseAtifV2(avogadro).document.trajectories[0]?.steps[0]?.extensions?.["com.harborframework.v1"]
      ?.count,
  ).toBe(6.02214076e23);
});

// A manifest preview may leave any field out, so an absent parent_trajectory_id says nothing there; the
// lineage fields it does carry still have to agree on whether the trajectory is a root. The subagent fixture's
// second entry previews a child, so a depth of 1 without the parent is both consistent and the body's own.
test("a manifest preview whose lineage fields disagree is refused; one that omits the parent is not", () => {
  const lines = fixture("subagent-trajectory.atif.jsonl").split("\n");
  const withPreview = (trajectory: object): string => {
    const meta = JSON.parse(lines[0] as string);
    meta.meta.manifest.trajectories[1].trajectory = trajectory;
    return [JSON.stringify(meta), ...lines.slice(1)].join("\n");
  };

  const error = refusal(() =>
    parseAtifV2(withPreview({ parent_trajectory_id: "other", trajectory_depth: 0 })),
  );

  expect([error.rule, error.line]).toEqual(["schema-violation", 1]);
  expect(error.detail).toMatch(/lineage fields disagree/);
  expect(parseAtifV2(withPreview({ trajectory_depth: 1 })).warnings).toEqual([]);
});

// ajv-formats takes an offset without minutes (+01), which RFC 3339 does not write; the record check's timestamp
// keyword holds every Timestamp-typed field to the grammar, so the value is refused by name instead of losing
// every comparison.
test("a timestamp with an offset without minutes is refused by field; the same offset with minutes reads", () => {
  const at = (timestamp: string): string =>
    fixture("text-turn.atif.jsonl").replaceAll("2026-01-02T10:00:00Z", timestamp);

  const error = refusal(() => parseAtifV2(at("2026-01-02T10:00:00+01")));

  expect([error.rule, error.line]).toEqual(["schema-violation", 1]);
  expect(error.detail).toBe('start_time "2026-01-02T10:00:00+01" is not an RFC 3339 date-time');
  expect(parseAtifV2(at("2026-01-02T10:00:00+01:00")).warnings).toEqual([]);
});

// A fixture's records as JSON.parse types them, so an edit names a field as the fixture spells it.
type Records = ReturnType<typeof JSON.parse>[];

type Edit = (records: Records) => void;

/** One rule the spec states and the suite has no case for: the document that breaks it, and the control. */
interface CrossLineRule {
  readonly name: string;
  readonly fixture: string;
  readonly rule: RuleSlug;
  readonly line: number;
  readonly detail: RegExp;
  readonly broken: Edit;
  readonly control: Edit;
}

const NESTED_CONTROL: Edit = (records) => {
  records[4].step.actions.push({ action_id: "call-2", name: "shell", parent_action_id: "call-1" });
};
const RANGE_CONTROL: Edit = (records) => {
  Object.assign(records[5].step.compaction, { step_id_start: 1, step_id_end: 2 });
};
const CROSS_LINE_RULES: readonly CrossLineRule[] = [
  {
    name: "a manifest step_count the body contradicts; the control respells a time and omits a field",
    fixture: "text-turn.atif.jsonl",
    rule: "invalid-manifest",
    line: 1,
    detail: /manifest trajectory "sess-text-turn" at \/step_count is 5 but the record says 2/,
    broken: (records) => {
      records[0].meta.manifest.trajectories[0].trajectory.step_count = 5;
    },
    control: (records) => {
      const preview = records[0].meta.manifest.trajectories[0].trajectory;
      preview.start_time = "2026-01-02T11:00:00+01:00";
      delete preview.status;
    },
  },
  {
    name: "a manifest field the body lacks; the control previews an empty list the body leaves out",
    fixture: "text-turn.atif.jsonl",
    rule: "invalid-manifest",
    line: 1,
    detail:
      /manifest trajectory "sess-text-turn" at \/title is "preview-only" but the record says absent/,
    broken: (records) => {
      records[0].meta.manifest.trajectories[0].trajectory.title = "preview-only";
    },
    control: (records) => {
      records[0].meta.manifest.trajectories[0].trajectory.tags = [];
    },
  },
  {
    name: "a manifest title that spells the body's instant another way; the control spells it the same",
    fixture: "text-turn.atif.jsonl",
    rule: "invalid-manifest",
    line: 1,
    detail:
      /manifest trajectory "sess-text-turn" at \/title is "2026-01-02T11:00:00\+01:00" but the record says "2026-01-02T10:00:00Z"/,
    broken: (records) => {
      records[2].trajectory.title = "2026-01-02T10:00:00Z";
      records[0].meta.manifest.trajectories[0].trajectory.title = "2026-01-02T11:00:00+01:00";
    },
    control: (records) => {
      records[2].trajectory.title = "2026-01-02T10:00:00Z";
      records[0].meta.manifest.trajectories[0].trajectory.title = "2026-01-02T10:00:00Z";
    },
  },
  {
    name: "a manifest extension payload short of the body's keys; the control previews it whole",
    fixture: "text-turn.atif.jsonl",
    rule: "invalid-manifest",
    line: 1,
    detail:
      /manifest session "sess-text-turn" at \/extensions\/com\.example\.x is \{"one":1\} but the record says \{"one":1,"two":2\}/,
    broken: (records) => {
      records[1].session.extensions = { "com.example.x": { one: 1, two: 2 } };
      records[0].meta.manifest.sessions[0].session.extensions = { "com.example.x": { one: 1 } };
    },
    control: (records) => {
      records[1].session.extensions = { "com.example.x": { one: 1, two: 2 } };
      records[0].meta.manifest.sessions[0].session.extensions = {
        "com.example.x": { one: 1, two: 2 },
      };
    },
  },
  {
    name: "a manifest inlining the agent's tools; the control keeps them on the body alone",
    fixture: "text-turn.atif.jsonl",
    rule: "invalid-manifest",
    line: 1,
    detail: /manifest trajectory "sess-text-turn" inlines agent\.tools/,
    broken: (records) => {
      records[2].trajectory.agent.tools = [{ name: "shell" }];
      records[0].meta.manifest.trajectories[0].trajectory.agent.tools = [{ name: "shell" }];
    },
    control: (records) => {
      records[2].trajectory.agent.tools = [{ name: "shell" }];
    },
  },
  {
    name: "a manifest step_count the body record leaves off; the control leaves it off the preview too",
    fixture: "text-turn.atif.jsonl",
    rule: "invalid-manifest",
    line: 1,
    detail: /manifest trajectory "sess-text-turn" at \/step_count is 2 but the record says absent/,
    broken: (records) => {
      delete records[2].trajectory.step_count;
    },
    control: (records) => {
      delete records[2].trajectory.step_count;
      delete records[0].meta.manifest.trajectories[0].trajectory.step_count;
    },
  },
  {
    name: "a manifest environment short of the body's keys; the control previews the list whole",
    fixture: "text-turn.atif.jsonl",
    rule: "invalid-manifest",
    line: 1,
    detail:
      /manifest trajectory "sess-text-turn" at \/environments\/0 is \{"name":"dev"\} but the record says \{"name":"dev","cwd":"\/repo\/work"\}/,
    broken: (records) => {
      records[2].trajectory.environments = [{ name: "dev", cwd: "/repo/work" }];
      records[0].meta.manifest.trajectories[0].trajectory.environments = [{ name: "dev" }];
    },
    control: (records) => {
      records[2].trajectory.environments = [{ name: "dev", cwd: "/repo/work" }];
      records[0].meta.manifest.trajectories[0].trajectory.environments = [
        { name: "dev", cwd: "/repo/work" },
      ];
    },
  },
  {
    name: "a manifest extensions map short of a body namespace; the control previews both",
    fixture: "text-turn.atif.jsonl",
    rule: "invalid-manifest",
    line: 1,
    detail:
      /manifest session "sess-text-turn" at \/extensions is \{"com\.example\.x":\{"one":1\}\} but the record says \{"com\.example\.x":\{"one":1\},"com\.example\.y":\{"two":2\}\}/,
    broken: (records) => {
      records[1].session.extensions = { "com.example.x": { one: 1 }, "com.example.y": { two: 2 } };
      records[0].meta.manifest.sessions[0].session.extensions = { "com.example.x": { one: 1 } };
    },
    control: (records) => {
      records[1].session.extensions = { "com.example.x": { one: 1 }, "com.example.y": { two: 2 } };
      records[0].meta.manifest.sessions[0].session.extensions = {
        "com.example.x": { one: 1 },
        "com.example.y": { two: 2 },
      };
    },
  },
  {
    name: "a manifest payload keyed __proto__ against an empty body payload; the control is empty too",
    fixture: "text-turn.atif.jsonl",
    rule: "invalid-manifest",
    line: 1,
    detail:
      /manifest session "sess-text-turn" at \/extensions\/com\.example\.x\/__proto__ is \{\} but the record says absent/,
    broken: (records) => {
      records[1].session.extensions = { "com.example.x": {} };
      records[0].meta.manifest.sessions[0].session.extensions = {
        "com.example.x": JSON.parse('{"__proto__":{}}'),
      };
    },
    control: (records) => {
      records[1].session.extensions = { "com.example.x": {} };
      records[0].meta.manifest.sessions[0].session.extensions = { "com.example.x": {} };
    },
  },
  {
    name: "a manifest duration one integer off the body's; the control is a float literal that close",
    fixture: "tool-action.atif.jsonl",
    rule: "invalid-manifest",
    line: 1,
    detail:
      /manifest session "sess-tool-action" at \/final_metrics\/total_duration_ms is 1000000000 but the record says 1000000001/,
    broken: (records) => {
      records[1].session.final_metrics.total_duration_ms = 1000000001;
      records[0].meta.manifest.sessions[0].session.final_metrics.total_duration_ms = 1000000000;
    },
    control: (records) => {
      records[1].session.final_metrics.total_duration_ms = 1000000001;
      records[0].meta.manifest.sessions[0].session.final_metrics.total_duration_ms =
        JSON.rawJSON("1000000000.0");
    },
  },
  {
    name: "a manifest entry naming a trajectory the body lacks; the control lists the session alone",
    fixture: "text-turn.atif.jsonl",
    rule: "invalid-manifest",
    line: 1,
    detail: /manifest names trajectory "ghost", which has no trajectory record/,
    broken: (records) => {
      records[0].meta.manifest.trajectories[0].trajectory_id = "ghost";
    },
    control: (records) => {
      delete records[0].meta.manifest.trajectories;
    },
  },
  {
    name: "a manifest listing a trajectory twice; the control lists it once with fewer fields",
    fixture: "say-hello.atif.jsonl",
    rule: "invalid-manifest",
    line: 1,
    detail: /manifest lists trajectory "say-hello" twice/,
    broken: (records) => {
      const [entry] = records[0].meta.manifest.trajectories;
      records[0].meta.manifest.trajectories = [entry, entry];
    },
    control: (records) => {
      records[0].meta.manifest.trajectories[0].trajectory = { status: "completed" };
    },
  },
  {
    name: "a manifest session rollup the body contradicts; the control respells the end time",
    fixture: "text-turn.atif.jsonl",
    rule: "invalid-manifest",
    line: 1,
    detail:
      /manifest session "sess-text-turn" at \/final_metrics\/total_steps is 9 but the record says 2/,
    broken: (records) => {
      records[0].meta.manifest.sessions[0].session.final_metrics.total_steps = 9;
    },
    control: (records) => {
      records[0].meta.manifest.sessions[0].session.end_time = "2026-01-02T10:00:02.000Z";
    },
  },
  {
    name: "a manifest cost off the body's; the control sits within the comparator's tolerance",
    fixture: "tool-action.atif.jsonl",
    rule: "invalid-manifest",
    line: 1,
    detail:
      /manifest session "sess-tool-action" at \/final_metrics\/total_cost_usd is 0\.7 but the record says 0\.75/,
    broken: (records) => {
      records[0].meta.manifest.sessions[0].session.final_metrics.total_cost_usd = 0.7;
    },
    control: (records) => {
      records[0].meta.manifest.sessions[0].session.final_metrics.total_cost_usd = 0.75000000000001;
    },
  },
  {
    name: "a non-Delta trajectory starting at step 5; the control is a Delta child starting at 3",
    fixture: "say-hello.atif.jsonl",
    rule: "non-contiguous-step-id",
    line: 2,
    detail: /trajectory "say-hello" declares first_step_id 5 but is not a Delta trajectory/,
    broken: (records) => {
      records[1].trajectory.first_step_id = 5;
      records[2].step.step_id = 5;
      records[3].step.step_id = 6;
    },
    control: (records) => {
      records.push(
        {
          type: "trajectory",
          trajectory_id: "retry",
          trajectory: {
            parent_trajectory_id: "say-hello",
            parent_steps_excluded: true,
            agent: { name: "example-agent" },
            first_step_id: 3,
          },
        },
        {
          type: "step",
          trajectory_id: "retry",
          step: { step_id: 3, source: "agent", content: [{ type: "text", text: "Hi." }] },
        },
      );
    },
  },
  {
    name: "a child's depth off its ancestor count; the control declares no depth",
    fixture: "subagent-trajectory.atif.jsonl",
    rule: "schema-violation",
    line: 6,
    detail: /lineage fields disagree: trajectory_depth 2 but ancestor_trajectory_ids lists 1/,
    broken: (records) => {
      records[5].trajectory.trajectory_depth = 2;
    },
    control: (records) => {
      delete records[5].trajectory.trajectory_depth;
    },
  },
  {
    name: "a child's ancestors ending elsewhere than its parent; the control is the fixture's own chain",
    fixture: "subagent-trajectory.atif.jsonl",
    rule: "schema-violation",
    line: 6,
    detail:
      /lineage fields disagree: ancestor_trajectory_ids ends with "elsewhere", not parent_trajectory_id "root"/,
    broken: (records) => {
      records[5].trajectory.ancestor_trajectory_ids = ["elsewhere"];
    },
    control: (records) => {
      records[5].trajectory.ancestor_trajectory_ids = ["root"];
    },
  },
  {
    name: "a child among its own ancestors; the control is the fixture's own chain",
    fixture: "subagent-trajectory.atif.jsonl",
    rule: "schema-violation",
    line: 6,
    detail:
      /lineage fields disagree: ancestor_trajectory_ids names the trajectory itself, "worker"/,
    broken: (records) => {
      records[5].trajectory.ancestor_trajectory_ids = ["worker", "root"];
      records[5].trajectory.trajectory_depth = 2;
    },
    control: (records) => {
      records[5].trajectory.ancestor_trajectory_ids = ["root"];
    },
  },
  {
    name: "a child's ancestors repeating an id; the control is the fixture's own chain",
    fixture: "subagent-trajectory.atif.jsonl",
    rule: "schema-violation",
    line: 6,
    detail: /lineage fields disagree: ancestor_trajectory_ids repeats an id/,
    broken: (records) => {
      records[5].trajectory.ancestor_trajectory_ids = ["root", "root"];
      records[5].trajectory.trajectory_depth = 2;
    },
    control: (records) => {
      records[5].trajectory.ancestor_trajectory_ids = ["root"];
    },
  },
  {
    name: "an action nested under an action nothing declares; the control nests under the step's own",
    fixture: "tool-action.atif.jsonl",
    rule: "unresolved-parent-action",
    line: 5,
    detail:
      /action "call-1" names parent_action_id "nope", which no action of trajectory "tool-action" declares/,
    broken: (records) => {
      records[4].step.actions[0].parent_action_id = "nope";
    },
    control: NESTED_CONTROL,
  },
  {
    name: "an action nested under itself; the control nests a second action under it",
    fixture: "tool-action.atif.jsonl",
    rule: "unresolved-parent-action",
    line: 5,
    detail: /actions enclose one another through parent_action_id: call-1 -> call-1/,
    broken: (records) => {
      records[4].step.actions[0].parent_action_id = "call-1";
    },
    control: NESTED_CONTROL,
  },
  {
    name: "two actions nested under each other; the control nests one under the other",
    fixture: "tool-action.atif.jsonl",
    rule: "unresolved-parent-action",
    line: 5,
    detail: /actions enclose one another through parent_action_id: call-1 -> call-2 -> call-1/,
    broken: (records) => {
      records[4].step.actions[0].parent_action_id = "call-2";
      records[4].step.actions.push({
        action_id: "call-2",
        name: "shell",
        parent_action_id: "call-1",
      });
    },
    control: NESTED_CONTROL,
  },
  {
    name: "an action with an error and errored false; the control declares errored true",
    fixture: "tool-action.atif.jsonl",
    rule: "schema-violation",
    line: 5,
    detail: /action "call-1" carries an error but declares errored false/,
    broken: (records) => {
      Object.assign(records[4].step.actions[0], { error: { message: "boom" }, errored: false });
    },
    control: (records) => {
      Object.assign(records[4].step.actions[0], { error: { message: "boom" }, errored: true });
    },
  },
  {
    name: "a cycle below an action outside it, named by its own segment; the control nests in a line",
    fixture: "tool-action.atif.jsonl",
    rule: "unresolved-parent-action",
    line: 5,
    detail: /actions enclose one another through parent_action_id: call-2 -> call-3 -> call-2/,
    broken: (records) => {
      records[4].step.actions[0].parent_action_id = "call-2";
      records[4].step.actions.push(
        { action_id: "call-2", name: "shell", parent_action_id: "call-3" },
        { action_id: "call-3", name: "shell", parent_action_id: "call-2" },
      );
    },
    control: NESTED_CONTROL,
  },
  {
    name: "an action exiting non-zero with errored false; the control exits zero",
    fixture: "tool-action.atif.jsonl",
    rule: "schema-violation",
    line: 5,
    detail: /action "call-1" carries exit code 1 but declares errored false/,
    broken: (records) => {
      Object.assign(records[4].step.actions[0], {
        errored: false,
        canonical: { type: "shell_command", shell_command: { command: "ls", exit_code: 1 } },
      });
    },
    control: (records) => {
      Object.assign(records[4].step.actions[0], {
        errored: false,
        canonical: { type: "shell_command", shell_command: { command: "ls", exit_code: 0 } },
      });
    },
  },
  {
    name: "a compaction range running backwards; the control compacts the two steps before it",
    fixture: "compaction-step.atif.jsonl",
    rule: "schema-violation",
    line: 6,
    detail: /compaction range runs backwards, from step 2 to step 1/,
    broken: (records) => {
      Object.assign(records[5].step.compaction, { step_id_start: 2, step_id_end: 1 });
    },
    control: RANGE_CONTROL,
  },
  {
    name: "a compaction range backwards within one step by its event ids; the control names them in order",
    fixture: "compaction-step.atif.jsonl",
    rule: "schema-violation",
    line: 6,
    detail: /compaction range runs backwards, within step 2, from event "e2" to event "e1"/,
    broken: (records) => {
      records[4].step.event_ids = ["e1", "e2"];
      Object.assign(records[5].step.compaction, { event_id_start: "e2", event_id_end: "e1" });
    },
    control: (records) => {
      records[4].step.event_ids = ["e1", "e2"];
      Object.assign(records[5].step.compaction, { event_id_start: "e1", event_id_end: "e2" });
    },
  },
  {
    name: "a compaction range backwards within one action's events; the control spans two parallel actions as the spec's paired example does",
    fixture: "compaction-step.atif.jsonl",
    rule: "schema-violation",
    line: 6,
    detail: /compaction range runs backwards, within step 2, from event "e4" to event "e3"/,
    broken: (records) => {
      records[4].step.actions = [
        { action_id: "a", name: "shell", event_ids: ["e2", "e3", "e4"] },
        { action_id: "b", name: "shell", event_ids: ["e2", "e5"] },
      ];
      Object.assign(records[5].step.compaction, { event_id_start: "e4", event_id_end: "e3" });
    },
    control: (records) => {
      records[4].step.actions = [
        { action_id: "a", name: "shell", event_ids: ["e2", "e4"] },
        { action_id: "b", name: "shell", event_ids: ["e2", "e3"] },
      ];
      Object.assign(records[5].step.compaction, {
        boundary: "truncate",
        event_id_start: "e3",
        event_id_end: "e4",
        step_id_start: 2,
        step_id_end: 2,
      });
    },
  },
  {
    name: "a step-less Delta child whose parent_step_id is past its parent's steps; the control names the last one",
    fixture: "say-hello.atif.jsonl",
    rule: "non-contiguous-step-id",
    line: 5,
    detail: /^Delta trajectory "retry" omits steps 1 to 5 but its parent chain supplies no step 3$/,
    broken: (records) => {
      records.push({
        type: "trajectory",
        trajectory_id: "retry",
        trajectory: {
          parent_trajectory_id: "say-hello",
          parent_steps_excluded: true,
          parent_step_id: 5,
          agent: { name: "example-agent" },
        },
      });
    },
    control: (records) => {
      records.push({
        type: "trajectory",
        trajectory_id: "retry",
        trajectory: {
          parent_trajectory_id: "say-hello",
          parent_steps_excluded: true,
          parent_step_id: 2,
          agent: { name: "example-agent" },
        },
      });
    },
  },
  {
    name: "a compaction range backwards through an event the step's list and an action's list share; the control runs forwards",
    fixture: "compaction-step.atif.jsonl",
    rule: "schema-violation",
    line: 6,
    detail: /compaction range runs backwards, within step 2, from event "e4" to event "e2"/,
    broken: (records) => {
      records[4].step.event_ids = ["e2", "e3"];
      records[4].step.actions = [{ action_id: "a", name: "shell", event_ids: ["e3", "e4"] }];
      Object.assign(records[5].step.compaction, { event_id_start: "e4", event_id_end: "e2" });
    },
    control: (records) => {
      records[4].step.event_ids = ["e2", "e3"];
      records[4].step.actions = [{ action_id: "a", name: "shell", event_ids: ["e3", "e4"] }];
      Object.assign(records[5].step.compaction, { event_id_start: "e2", event_id_end: "e4" });
    },
  },
  {
    name: "a compaction range running backwards by its event ids; the control names them in order",
    fixture: "compaction-step.atif.jsonl",
    rule: "schema-violation",
    line: 6,
    detail: /compaction range runs backwards, from step 2 to step 1/,
    broken: (records) => {
      records[3].step.event_ids = ["e1"];
      records[4].step.event_ids = ["e2"];
      Object.assign(records[5].step.compaction, { event_id_start: "e2", event_id_end: "e1" });
    },
    control: (records) => {
      records[3].step.event_ids = ["e1"];
      records[4].step.event_ids = ["e2"];
      Object.assign(records[5].step.compaction, { event_id_start: "e1", event_id_end: "e2" });
    },
  },
  {
    name: "a compaction range past its own step; the control ends at the step itself",
    fixture: "compaction-step.atif.jsonl",
    rule: "schema-violation",
    line: 6,
    detail:
      /compaction range ends at step 4, past step 3 of "compaction-step", the step compacting it/,
    broken: (records) => {
      Object.assign(records[5].step.compaction, { step_id_start: 1, step_id_end: 4 });
    },
    control: (records) => {
      Object.assign(records[5].step.compaction, { step_id_start: 1, step_id_end: 3 });
    },
  },
];

function edited(name: string, edit: Edit): string {
  const records: Records = fixture(name)
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line));
  edit(records);

  return `${records.map((record) => JSON.stringify(record)).join("\n")}\n`;
}

// The namespace grammar is the spec validator's own, not RFC 3986: it takes "[" and "]" after the scheme, which an
// RFC 3986 grammar (ajv-formats' uri) refuses, so a document the spec's validator accepts would be refused here.
test("an extensions key with brackets after its scheme reads, as the spec's validator takes it; a bare word is refused", () => {
  const keyed = (namespace: string): string =>
    edited("text-turn.atif.jsonl", (records) => {
      records[1].session.extensions = { [namespace]: { one: 1 } };
    });

  expect(parseAtifV2(keyed("https://example.com/?a[]=1")).warnings).toEqual([]);

  const error = refusal(() => parseAtifV2(keyed("example")));
  expect([error.rule, error.line]).toEqual(["schema-violation", 2]);
  expect(error.detail).toBe(
    'extensions key "example" is neither a reverse-DNS domain nor an RFC 3986 URI',
  );
});

// The spec's sticky flag: an action carrying an error reads as errored whether the flag was written or left
// off, and the written document says so.
test("an action's error fills an absent errored flag on read, and reads the same as one declaring it", () => {
  const withError = (errored: boolean | undefined): string =>
    edited("tool-action.atif.jsonl", (records) => {
      Object.assign(records[4].step.actions[0], { error: { message: "boom" } });
      if (errored !== undefined) records[4].step.actions[0].errored = errored;
    });

  const implied = parseAtifV2(withError(undefined));
  const declared = parseAtifV2(withError(true));

  expect(implied.document.trajectories[0]?.steps[1]?.actions?.[0]?.errored).toBe(true);
  expect(implied.document).toEqual(declared.document);
  expect(atifText(implied.document)).toBe(withError(true));

  const exited = parseAtifV2(
    edited("tool-action.atif.jsonl", (records) => {
      records[4].step.actions[0].canonical = {
        type: "shell_command",
        shell_command: { command: "ls", exit_code: 2 },
      };
    }),
  );
  expect(exited.document.trajectories[0]?.steps[1]?.actions?.[0]?.errored).toBe(true);
});

// The index a Delta child inherits keeps the prefix's binding of an id the child declares again later, so a
// grandchild cutting the prefix shorter still finds the enclosing action the root declared.
test("a Delta grandchild resolves an enclosing action its retry declares again at a later step", () => {
  const document = edited("tool-action.atif.jsonl", (records) => {
    records[4].step.actions[0].action_id = "outer";
    records[4].step.content[1].action_id = "outer";
    const nested = (id: string, parent: string, step: number, extra: object) => [
      {
        type: "trajectory",
        session_id: "sess-tool-action",
        trajectory_id: id,
        trajectory: {
          parent_trajectory_id: parent,
          parent_steps_excluded: true,
          agent: { name: "example-agent" },
          first_step_id: step,
        },
      },
      {
        type: "step",
        session_id: "sess-tool-action",
        trajectory_id: id,
        step: { step_id: step, source: "agent", content: [{ type: "text", text: "." }], ...extra },
      },
    ];
    records.push(
      ...nested("retry", "tool-action", 3, { actions: [{ action_id: "outer", name: "shell" }] }),
      ...nested("again", "retry", 3, {
        actions: [{ action_id: "inner", name: "shell", parent_action_id: "outer" }],
      }),
    );
  });

  expect(parseAtifV2(document).document.trajectories).toHaveLength(3);
});

// A Delta chain hundreds deep reads with its prefix, never as missing it, and a gap in it is refused where the
// prefix lacks the step. The ancestor walk over a child-first tree of thousands stays within the stack and reaches
// the root.
test("a 400-deep Delta chain reads and a gap in it is refused; a 5000-deep child-first tree reads to its root", () => {
  const AGENT = { name: "example-agent" };
  // Each retry omits its parent chain's steps and adds one. From the retry at `gap` on, each starts one step
  // later, so that retry's prefix asks for a step no ancestor holds.
  const deltaChain = (gap = Number.POSITIVE_INFINITY): string =>
    edited("say-hello.atif.jsonl", (records) => {
      let parent = "say-hello";
      for (let depth = 1; depth <= 400; depth += 1) {
        const id = `retry-${depth}`;
        const stepId = depth + (depth < gap ? 2 : 3);
        const trajectory = {
          parent_trajectory_id: parent,
          parent_steps_excluded: true,
          agent: AGENT,
          first_step_id: stepId,
        };
        records.push(
          { type: "trajectory", trajectory_id: id, trajectory },
          {
            type: "step",
            trajectory_id: id,
            step: { step_id: stepId, source: "agent", content: [{ type: "text", text: "Hi." }] },
          },
        );
        parent = id;
      }
    });
  const childFirst = edited("say-hello.atif.jsonl", (records) => {
    for (let depth = 5000; depth >= 1; depth -= 1) {
      const parent = depth === 1 ? "say-hello" : `child-${depth - 1}`;
      records.push({
        type: "trajectory",
        trajectory_id: `child-${depth}`,
        trajectory: { parent_trajectory_id: parent, agent: AGENT },
      });
    }
  });

  const chain = parseAtifV2(deltaChain());
  const gap = refusal(() => parseAtifV2(deltaChain(200)));
  const tree = parseAtifV2(childFirst);
  const deepest = hydrate(tree.document).trajectories.find(
    (entry) => entry.trajectory_id === "child-5000",
  );

  expect([chain.warnings, chain.document.trajectories.length]).toEqual([[], 401]);
  // retry-200's trajectory record is line 403: the fixture's four lines, then two per retry.
  expect([gap.rule, gap.line, gap.detail]).toEqual([
    "non-contiguous-step-id",
    403,
    'Delta trajectory "retry-200" omits steps 1 to 202 but its parent chain supplies no step 202',
  ]);
  expect([tree.warnings, tree.document.trajectories.length]).toEqual([[], 5001]);
  expect(deepest?.trajectory.trajectory_depth).toBe(5000);
  expect(deepest?.trajectory.ancestor_trajectory_ids).toEqual([
    "say-hello",
    ...Array.from({ length: 4999 }, (_, index) => `child-${index + 1}`),
  ]);
});

// The schema asks no uniqueness of a step's event_ids, so a list may repeat an id; a compaction range of that one
// event is in order, not a step backwards from the id's later place to its earlier one.
test("a compaction range of one event reads when the step's list repeats the id", () => {
  const document = edited("compaction-step.atif.jsonl", (records) => {
    records[4].step.event_ids = ["e2", "e2"];
    Object.assign(records[5].step.compaction, { event_id_start: "e2", event_id_end: "e2" });
  });

  expect(parseAtifV2(document).warnings).toEqual([]);
});

// What would drift: a cross-line rule the spec states and the conformance suite has no case for, so nothing
// outside this table fails when the reader stops checking it.
test.each(CROSS_LINE_RULES)("$rule: $name", (row) => {
  const error = refusal(() => parseAtifV2(edited(row.fixture, row.broken)));

  expect([error.rule, error.line, error.detail]).toEqual([
    row.rule,
    row.line,
    expect.stringMatching(row.detail),
  ]);
  expect(parseAtifV2(edited(row.fixture, row.control)).warnings).toEqual([]);
});

// The conformance suite's parent-trajectory cycle case is checked by its rule alone; the closed path the refusal
// names, from the id the chain re-enters, and that id's record line are this reader's own.
test("a lineage cycle is refused naming the closed path from the re-entered id at that id's record; a root hung under a trajectory outside the file reads", () => {
  const hung =
    (parent: string): Edit =>
    (records) => {
      Object.assign(records[2].trajectory, {
        parent_trajectory_id: parent,
        ancestor_trajectory_ids: [parent],
        trajectory_depth: 1,
      });
    };

  const error = refusal(() =>
    parseAtifV2(edited("subagent-trajectory.atif.jsonl", hung("worker"))),
  );

  expect([error.rule, error.line, error.detail]).toEqual([
    "lineage-cycle",
    3,
    "parent_trajectory_id cycles through root -> worker -> root",
  ]);
  expect(parseAtifV2(edited("subagent-trajectory.atif.jsonl", hung("outer"))).warnings).toEqual([]);
});

// The reader walks a file line by line, so its memory follows the records, not the file: a 50 MB file of records
// padded with whitespace outside their strings peaks a process below the file, where the whole-file read (the
// control) peaks at the file or more. Each read runs in its own process, so the measure is the read's and not this
// suite's; a file past the runtime's string limit is tests/scripts/build/large-session.test.ts.
test(
  "the reader's memory follows the records, not the file: a 50 MB padded file read line by line peaks below the file, read whole at the file or more",
  () => {
    const step: Step = {
      source: "user",
      start_time: "2026-03-04T09:00:00Z",
      end_time: "2026-03-04T09:00:00Z",
      content: [{ type: "text", text: "x" }],
    };
    const document: AtifTrajectory = {
      meta: { schema_version: "ATIF-v2.0", document_type: "trajectories" },
      sessions: [],
      trajectories: [
        {
          type: "trajectory",
          trajectory_id: "root",
          trajectory: { agent: { name: "probe" } },
          steps: Array.from({ length: PADDED_RECORDS }, () => step),
        },
      ],
      extensions: [],
    };
    const lines = atifText(document)
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => (line.startsWith('{"type":"step"') ? padded(line, PADDED_LINE_BYTES) : line));
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-atif-read-"));
    const path = join(scratch.path, "padded.atif.jsonl");
    writeFileSync(path, `${lines.join("\n")}\n`);
    const { size } = statSync(path);

    const whole = peakGrowth(path, "whole");
    const streamed = peakGrowth(path, "reader");

    expect(size).toBeGreaterThan(PADDED_RECORDS * PADDED_LINE_BYTES);
    expect(whole.growth).toBeGreaterThanOrEqual(size);
    expect(streamed.steps).toBe(PADDED_RECORDS);
    expect(streamed.growth).toBeLessThan(size);
  },
  scaled(60_000),
);

// JSON leaves U+2028 and U+2029 unescaped inside a string, and a splitter that takes them for line endings (node's
// readline does) cuts the record in two; the file holds them raw, which the control checks.
test("a text holding U+2028 and U+2029 reads back from a file in one piece", async () => {
  const separators = "one\u2028two\u2029three";
  const { document } = parseAtifV2(fixture("text-turn.atif.jsonl"));
  const [entry] = document.trajectories;
  const [step] = entry?.steps ?? [];
  if (entry === undefined || step === undefined) throw new Error("the fixture has no step");
  const written = atifText({
    ...document,
    trajectories: [
      { ...entry, steps: [{ ...step, content: [{ type: "text", text: separators }] }] },
    ],
  });
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-atif-read-"));
  const path = join(scratch.path, "separators.atif.jsonl");
  writeFileSync(path, written);

  const read = await readAtifFile(path);

  expect(written).toContain(separators);
  expect(read.document.trajectories[0]?.steps[0]?.content).toEqual([
    { type: "text", text: separators },
  ]);
});

// A pipe has no position to read back from (a positioned read answers ESPIPE), so the reader takes the file as a
// stream from its first byte; the fixture reaches the child through a shell pipe, and the control is that the
// child's stdin is one.
test("the reader takes a pipe: a fixture piped to a child's stdin reads back through /dev/stdin", async () => {
  const text = fixture("text-turn.atif.jsonl");
  const child = Bun.spawnSync(
    [
      "sh",
      "-c",
      'node -e "$0" "$1" | node --input-type=module -e "$2"',
      WRITE_OUT,
      join(FIXTURES, "text-turn.atif.jsonl"),
      PIPE_PROBE,
    ],
    { stdout: "pipe", stderr: "pipe" },
  );

  expect([child.exitCode, child.stderr.toString()]).toEqual([0, ""]);
  expect(JSON.parse(child.stdout.toString())).toEqual({
    fifo: true,
    steps: parseAtifV2(text).document.trajectories[0]?.steps.length,
  });
});

// A refusal ends the read before the stream's loop (the opening record), inside it (the second record), or after
// the first chunk is behind (the second record past a 64 KiB first line), and the refusal is the one named with
// its line, not the stream's abort, and the descriptor closes all the same: five refused reads leave the process
// the descriptors it had, counted through /proc where the platform has it.
test.skipIf(!PROCFS).each([
  ["the opening record", '{"type":"meta"}\n', 1],
  ["the second record", `${META_LINE}\n{"type":"step"}\n`, 2],
  [
    "the second record past a 64 KiB first line",
    `${padded(META_LINE, 65_536)}\n{"type":"step"}\n`,
    2,
  ],
])("five reads refused at %s leave no descriptor open", async (_name, text, line) => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-atif-read-"));
  const path = join(scratch.path, "refused.atif.jsonl");
  writeFileSync(path, text);
  const descriptors = () => readdirSync("/proc/self/fd").length;
  const before = descriptors();

  for (let round = 0; round < 5; round += 1) {
    await expect(readAtifFile(path)).rejects.toMatchObject({
      name: "AtifError",
      rule: "schema-violation",
      line,
    });
  }

  expect(descriptors()).toBe(before);
});

// A document holding a byte order mark alone, with or without a newline after it, is empty to the v2 parser, as the
// document with no characters is: the mark is no content, so the refusal is the empty document's and not an empty
// first line's. (A file of the mark alone has no JSON object on its first line and reads as a v1 document, refused
// by that parser as before.)
test.each(["\uFEFF", "\uFEFF\n"])("%j is an empty document to the v2 parser", (text) => {
  expect(refusal(() => parseAtifV2(text))).toMatchObject({
    rule: "invalid-document-framing",
    detail: "the document is empty",
  });
});
