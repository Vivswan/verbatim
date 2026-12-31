// The contract's shared grammars and walks, each as case tables. A printed reference names the directory a profile
// is cached under, so a parse that let a path separator or a second "@" through, or a print that spelled a ref
// differently from the input, would scatter the cache where no later lookup finds it. A token count before a
// compaction is one number a plug-in states beside its limit. A field path is spelled by the writers and read by the
// CLI's --drop-unsupported, which must agree on every key kind. The refusal walk names each unsupported field once,
// drops exactly the named paths, folds a container's reasons over its children's, and judges a derived field on the
// document the other drops leave.
import { expect, type Mock, mock, test } from "bun:test";
import { join } from "node:path";
import { UnwritableDocumentError } from "../../../src/atif/document/model.ts";
import type {
  AtifTrajectory,
  ExtensionRecord,
  SessionRecord,
  Step,
  TrajectoryWithSteps,
} from "../../../src/atif/document/records.ts";
import type { SchemaKind } from "../../../src/atif/schema/position.ts";
import {
  documentKeys,
  type FieldKey,
  fieldKeys,
  fieldPath,
  keysBefore,
  schemaAt,
  trajectoryKeys,
  withoutFields,
} from "../../../src/harnesses/contract/paths.ts";
import {
  allRefused,
  claimedPath,
  droppedBefore,
  EMPTY_EXTENSIONS,
  EMPTY_NAMESPACE,
  foldEmptied,
  type Harness,
  isDefaultLayout,
  laidPath,
  NON_RECORD_NAMESPACE,
  parseHarnessRef,
  pastLimit,
  printHarnessRef,
  reduceSession,
  refusalOf,
  refuseDerived,
  refuseDocumentRecords,
  refuseEncoding,
  refuseLeaves,
  refuseUnwrittenNamespace,
  type SessionDocument,
  UNSPELLED_ID,
  UNWRITTEN_NAMESPACE,
  type UnsupportedField,
  UnsupportedFieldsError,
  underLimit,
  unlimited,
  unspelledIds,
  versionNotice,
  WriteAfterDropError,
  withDropped,
  writeLessRefused,
} from "../../../src/harnesses/contract/records.ts";
import { harness as example } from "../../../src/harnesses/example/harness/harness.ts";
import { FRESH } from "../../../src/profile/probe/suite/fresh.ts";
import type { JsonObject } from "../../../src/shared/json.ts";
import { exampleProfile } from "../../helpers/profile/example.ts";
import { freeJsonPositions } from "../census/atif-schema.ts";

const ROUND_TRIPS = [
  ["claude-code", { name: "claude-code" }],
  ["claude-code@2.1.353", { name: "claude-code", version: "2.1.353" }],
  ["codex@latest", { name: "codex", version: "latest" }],
  ["example@0.1.0-rc.1+build.7", { name: "example", version: "0.1.0-rc.1+build.7" }],
] as const;
const MALFORMED = [
  "",
  "@2.1.353",
  "claude-code@",
  "Claude-Code",
  "claude code",
  "-code",
  "codex@1@2",
  "codex@../1",
  "codex/x@1",
  "codex@1 ",
  "codex@1\n",
  "codex@1..",
  "codex@1.",
];

test.each(ROUND_TRIPS)("%s parses to its parts and prints back byte-equal", (text, ref) => {
  expect(parseHarnessRef(text)).toEqual(ref);
  expect(printHarnessRef(parseHarnessRef(text))).toBe(text);
});

test.each(MALFORMED)("%j is refused rather than becoming a cache file name", (text) => {
  expect(() => parseHarnessRef(text)).toThrow("malformed harness reference");
});

// The reply before a compact step is one number a plug-in states beside the limit its env configures; a usage at
// or past the window for a harness compacted through its own command makes the harness compact inside the turn
// (two unscripted calls), and one under the limit for a harness compacted on overflow draws no compaction at all.
// Each case: the constructor call as written, and the number it gives or the words of its refusal.
const TOKEN_CASES: readonly [call: string, make: () => number, outcome: number | string][] = [
  ["underLimit(19_500, 20_000)", () => underLimit(19_500, 20_000), 19_500],
  ["underLimit(20_000, 20_000)", () => underLimit(20_000, 20_000), "needs it under the limit"],
  ["underLimit(95_000, 20_000)", () => underLimit(95_000, 20_000), "needs it under the limit"],
  ["pastLimit(95_000, 20_000)", () => pastLimit(95_000, 20_000), 95_000],
  ["pastLimit(20_000, 20_000)", () => pastLimit(20_000, 20_000), "needs it past the limit"],
  ["pastLimit(19_500, 20_000)", () => pastLimit(19_500, 20_000), "needs it past the limit"],
  ["unlimited(1200)", () => unlimited(1200), 1200],
  ["unlimited(0)", () => unlimited(0), "positive whole number"],
  ["unlimited(1.5)", () => unlimited(1.5), "positive whole number"],
];

test.each(TOKEN_CASES)("tokens before a compaction: %s", (_call, make, outcome) => {
  if (typeof outcome === "number") {
    expect(make()).toBe(outcome);
  } else {
    expect(make).toThrow(outcome);
  }
});

// The CLI's --drop-unsupported drops what a writer's refusal named: the spelling the writers produce and the
// reading the CLI does are two functions that must agree on every key kind, or the wrong field is dropped.
const PATH_ROUND_TRIPS: readonly (readonly [string, readonly FieldKey[]])[] = [
  ["agent.version", ["agent", "version"]],
  ["steps[4].metrics.cache_read_tokens", ["steps", 4, "metrics", "cache_read_tokens"]],
  ['steps[2].extensions["com.example.other"]', ["steps", 2, "extensions", "com.example.other"]],
  [
    'steps[0].content[1].extensions["a \\"quoted\\" key"]',
    ["steps", 0, "content", 1, "extensions", 'a "quoted" key'],
  ],
  ["trajectories[1]", ["trajectories", 1]],
  ['steps[0].actions[0].arguments[""]', ["steps", 0, "actions", 0, "arguments", ""]],
  ["trajectories[1].steps[0].citations", ["trajectories", 1, "steps", 0, "citations"]],
  ['["not an identifier"].x', ["not an identifier", "x"]],
];
const MALFORMED_PATHS = [
  "",
  ".agent",
  "steps[0]metrics",
  'agent["x"]y',
  '["\\u"]',
  '["a\u0001b"]',
  "steps[]",
  "steps[01]",
  "steps[-1]",
  "steps[a]",
  "agent..version",
  'x["unterminated]',
];

test.each(PATH_ROUND_TRIPS)("%s spells its keys and reads back to them", (path, keys) => {
  expect(fieldKeys(path)).toEqual([...keys]);
  expect(fieldPath(...keys)).toBe(path);
});

test.each(MALFORMED_PATHS)("%j is not a field path", (path) => {
  expect(() => fieldKeys(path)).toThrow(/field path/);
});

// Two rules meeting at one part name its path twice; a list that drops by path must see it once, or the drop
// of the first shifts a neighbour under the second.
test("the refusal names every field once, a path two rules named with both reasons", () => {
  const error = new UnsupportedFieldsError("codex", [
    { path: "status", why: "the rollout keeps no trajectory status" },
    { path: "steps[1].content[0]", why: "a data part has no Codex item" },
    { path: "steps[1].content[0]", why: "only a response holds a call item" },
    { path: "steps[1].content[0]", why: "a data part has no Codex item" },
  ]);

  expect(error.harness).toBe("codex");
  expect(error.paths).toEqual(["status", "steps[1].content[0]"]);
  expect(error.fields[1]).toEqual({
    path: "steps[1].content[0]",
    why: "a data part has no Codex item; only a response holds a call item",
  });
  expect(error.message.split("\n")).toHaveLength(3);
});

// The derived header fields, judged by the spec's rule stated here by hand: a trajectory whose last step stopped as
// completed and reported one usage derives status completed and a rollup of two steps and one call; once the
// other refusals drop that stop reason, the derivation says running, and a declared completed goes with it.
test("the refusal says one field in the singular, and a derived header field is judged on the document the other drops leave", () => {
  const single = new UnsupportedFieldsError("codex", [{ path: "status", why: "no field" }]);
  expect(single.message).toBe(
    "codex has no place for one field of the trajectory:\n  status: no field",
  );

  const steps: Step[] = [
    { source: "user", content: [{ type: "text", text: "go" }] },
    {
      source: "agent",
      content: [{ type: "text", text: "done" }],
      stop_reason: "completed",
      metrics: { input_tokens: 1, output_tokens: 2 },
    },
  ];
  const rollup = {
    total_steps: 2,
    total_llm_calls: 1,
    total_input_tokens: 1,
    total_output_tokens: 2,
  };
  const declaring = (header: Record<string, unknown>): AtifTrajectory => ({
    meta: { schema_version: "ATIF-v2.0", document_type: "trajectories" },
    sessions: [],
    trajectories: [
      {
        type: "trajectory",
        trajectory_id: "root",
        trajectory: { agent: { name: "a" }, ...header },
        steps,
      },
    ],
    extensions: [],
  });
  const paths = (document: AtifTrajectory, before: readonly string[]): string[] => {
    const out: UnsupportedField[] = before.map((path) => ({ path, why: "elsewhere" }));
    refuseDerived(out, document);

    return out.map((field) => field.path);
  };

  expect(paths(declaring({ status: "completed", final_metrics: rollup }), [])).toEqual([]);
  expect(paths(declaring({ status: "running" }), [])).toEqual(["status"]);
  expect(paths(declaring({ final_metrics: { ...rollup, total_steps: 9 } }), [])).toEqual([
    "final_metrics",
  ]);
  expect(paths(declaring({ status: "completed" }), ["steps[1].stop_reason"])).toEqual([
    "steps[1].stop_reason",
    "status",
  ]);
});

/** The document with every trajectory record in session `sessionId`. */
function inSession(document: AtifTrajectory, sessionId: string): AtifTrajectory {
  return {
    ...document,
    trajectories: document.trajectories.map((entry) => ({ ...entry, session_id: sessionId })),
  };
}

// A hand-written document: a root with two steps and a subagent child with its own extension record.
function twoTrajectories(): AtifTrajectory {
  const child: TrajectoryWithSteps = {
    type: "trajectory",
    trajectory_id: "child",
    trajectory: { parent_trajectory_id: "root", agent: { name: "worker" } },
    steps: [{ source: "user", content: [{ type: "text", text: "go" }], citations: [{ uri: "u" }] }],
  };
  const root: TrajectoryWithSteps = {
    type: "trajectory",
    trajectory_id: "root",
    trajectory: {
      status: "running",
      agent: { name: "a", version: "1", model: { name: "m", provider: "p" } },
      extensions: { "com.example.one": { x: 1 }, "com.github.vivswan.verbatim": { harness: {} } },
    },
    steps: [
      {
        source: "agent",
        content: [
          { type: "text", text: "hi", extensions: { "com.example.two": { y: 2 } } },
          { type: "data", data: { k: "v" } },
          { type: "text", text: "bye" },
        ],
        metrics: { cost_usd: 1 },
        stop_reason: "end_turn",
      },
      { source: "user", content: [{ type: "text", text: "ok" }] },
    ],
  };

  return {
    meta: { schema_version: "ATIF-v2.0", document_type: "trajectories" },
    sessions: [],
    // The child first, so a bare path must find the root by its rule, not by position.
    trajectories: [child, root],
    extensions: [
      {
        type: "extension",
        trajectory_id: "child",
        extension: { namespace: "com.example", data: {} },
      },
      {
        type: "extension",
        trajectory_id: "root",
        extension: { namespace: "com.example", data: {} },
      },
    ],
  };
}

test("dropping fields takes exactly the named paths, indices as given, an emptied extensions map with them and no other container, a record whole with its extension records, and leaves the input alone", () => {
  const given = twoTrajectories();
  const before = JSON.stringify(given);

  const stripped = withoutFields(given, [
    "status",
    "agent.model.provider",
    'extensions["com.example.one"]',
    "steps[0].content[1]",
    'steps[0].content[0].extensions["com.example.two"]',
    "steps[0].metrics.cost_usd",
    "steps[0].stop_reason",
    "steps[1].absent.field",
    "trajectories[0]",
  ]);

  expect(JSON.stringify(given)).toBe(before);
  expect(stripped.trajectories).toEqual([
    {
      type: "trajectory",
      trajectory_id: "root",
      trajectory: {
        agent: { name: "a", version: "1", model: { name: "m" } },
        extensions: { "com.github.vivswan.verbatim": { harness: {} } },
      },
      steps: [
        {
          source: "agent",
          content: [
            { type: "text", text: "hi" },
            { type: "text", text: "bye" },
          ],
          metrics: {},
        },
        { source: "user", content: [{ type: "text", text: "ok" }] },
      ],
    },
  ]);
  expect(stripped.extensions).toEqual([
    { type: "extension", trajectory_id: "root", extension: { namespace: "com.example", data: {} } },
  ]);
  expect(trajectoryKeys(given, 1)).toEqual([]);
  expect(trajectoryKeys(given, 0)).toEqual(["trajectories", 0]);
});

// The root is the second record of the fixture, so the header holding the undefined key is trajectories[1].
function withUndefinedTitle(document: AtifTrajectory): AtifTrajectory {
  const [child, root] = document.trajectories;
  if (child === undefined || root === undefined) throw new Error("two trajectories");

  return {
    ...document,
    trajectories: [child, { ...root, trajectory: { ...root.trajectory, title: undefined } }],
  };
}

// The document's own records are addressed by their own roots: `meta` for the header, `sessions[i]` and
// `extensions[i]` for a record by index; `extensions["ns"]` stays the root trajectory's map.
test("the header's extensions, a session record's field no column holds, and every extension record `kept` does not name are refused by path; the drop takes the record by index, an emptied header map, and the root's map by its quoted key", () => {
  const given = inSession(twoTrajectories(), "s");
  const document: AtifTrajectory = {
    ...given,
    meta: {
      ...given.meta,
      extensions: { "com.example.one": { a: 1 }, "com.example.two": { b: 2 } },
    },
    sessions: [{ type: "session", session_id: "s", session: { title: "t" } }],
  };
  const out: UnsupportedField[] = [];
  refuseDocumentRecords(out, document, {
    extension: (record) => record.trajectory_id === "root",
  });
  const none: UnsupportedField[] = [];
  refuseDocumentRecords(none, document);

  expect(out.map((field) => field.path)).toEqual([
    'meta.extensions["com.example.one"]',
    'meta.extensions["com.example.two"]',
    "sessions[0].session.title",
    "extensions[0]",
  ]);
  expect(none.map((field) => field.path).at(-1)).toBe("extensions[1]");

  const stripped = withoutFields(document, [
    ...out.map((field) => field.path),
    'extensions["com.example.one"]',
    "sessions[0]",
  ]);
  expect(stripped.meta).toEqual({ schema_version: "ATIF-v2.0", document_type: "trajectories" });
  expect(stripped.sessions).toEqual([]);
  expect(stripped.extensions).toEqual(given.extensions.slice(1));
  expect(withoutFields(document, ["extensions[0]", "extensions[1]"]).extensions).toEqual([]);
  expect(stripped.trajectories[1]?.trajectory.extensions).toEqual({
    "com.github.vivswan.verbatim": { harness: {} },
  });
  expect(withoutFields(document, ['meta.extensions["com.example.one"]']).meta.extensions).toEqual({
    "com.example.two": { b: 2 },
  });
});

test("a child's field drops under its record, a path named twice drops once, an own key holding undefined drops, and a record whose every step is dropped keeps an empty step list", () => {
  const given = twoTrajectories();

  const stripped = withoutFields(given, [
    "trajectories[0].steps[0].citations",
    "steps[0]",
    "steps[1]",
  ]);
  const twice = withoutFields(given, ["steps[0].content[0]", "steps[0].content[0]"]);
  const holding = withoutFields(withUndefinedTitle(given), ["title"]);

  expect(stripped.trajectories[0]?.steps).toEqual([
    { source: "user", content: [{ type: "text", text: "go" }] },
  ]);
  expect(stripped.trajectories[1]?.steps).toEqual([]);
  expect(twice.trajectories[1]?.steps[0]?.content).toEqual([
    { type: "data", data: { k: "v" } },
    { type: "text", text: "bye" },
  ]);
  expect(Object.keys(holding.trajectories[1]?.trajectory ?? {})).not.toContain("title");
  expect(withoutFields(given, [])).toBe(given);
});

// A writer's refusal is the shared helper's: the plug-in's walk, run again on the document less what it named,
// until it names nothing. Each case states the walk and the one refusal the helper gives for it.
test("a walk whose second pass names a consequence gives one refusal, the part's reason folded into the step's, and a path on the reduced document is spelled on the document as given", () => {
  const document: AtifTrajectory = {
    meta: { schema_version: "ATIF-v2.0", document_type: "trajectories" },
    sessions: [],
    trajectories: [
      {
        type: "trajectory",
        trajectory_id: "root",
        trajectory: { agent: { name: "a" } },
        steps: [
          { source: "agent", content: [{ type: "data", data: { k: "v" } }] },
          { source: "user", content: [{ type: "text", text: "ok" }], citations: [{ uri: "u" }] },
        ],
      },
    ],
    extensions: [],
  };
  // A data part has no form; a step with no part left has no row; a citation has no field.
  const walk = (current: AtifTrajectory): UnsupportedField[] =>
    (current.trajectories[0]?.steps ?? []).flatMap((step, index) => [
      ...(step.content ?? []).flatMap((part, position) =>
        part.type === "data"
          ? [{ path: `steps[${index}].content[${position}]`, why: "no data form" }]
          : [],
      ),
      ...((step.content?.length ?? 0) === 0
        ? [{ path: `steps[${index}]`, why: "no part left" }]
        : []),
      ...(step.citations === undefined
        ? []
        : [{ path: `steps[${index}].citations`, why: "no field" }]),
    ]);

  const refusal = refusalOf("example", document, walk);
  // The only part named folds into its content in the first pass; the step goes in the second.
  expect(refusal?.fields).toEqual([
    {
      path: "steps[0]",
      why: "no part left; content: none of it would stand, so it goes whole; content: [0]: no data form",
    },
    { path: "steps[1].citations", why: "no field" },
  ]);
  // The same walk on the reduced document names the second step by its new index; the refusal did not.
  expect(walk(withoutFields(document, ["steps[0]"]))).toEqual([
    { path: "steps[0].citations", why: "no field" },
  ]);
  expect(refusalOf("example", withoutFields(document, refusal?.paths ?? []), walk)).toBeUndefined();
});

test("a trajectory record refused whole shifts the root and takes its extension records, and the second pass's paths are spelled on the document as given", () => {
  const document = twoTrajectories();
  // One thread per file; with one left, its first extension record and the agent's version have no place.
  const walk = (current: AtifTrajectory): UnsupportedField[] => {
    if (current.trajectories.length > 1) return [{ path: "trajectories[0]", why: "one thread" }];

    return [
      ...(current.extensions.length > 0 ? [{ path: "extensions[0]", why: "not read" }] : []),
      ...(current.trajectories[0]?.trajectory.agent.version === undefined
        ? []
        : [{ path: "agent.version", why: "no field" }]),
    ];
  };

  expect(refusalOf("example", document, walk)?.fields).toEqual([
    { path: "trajectories[0]", why: "one thread" },
    { path: "extensions[1]", why: "not read" },
    { path: "agent.version", why: "no field" },
  ]);
});

test("a walk that names a field the document does not hold is a defect of the writer, and a walk that names nothing gives no refusal", () => {
  const document = twoTrajectories();
  expect(() =>
    refusalOf("example", document, () => [{ path: "steps[9].citations", why: "no field" }]),
  ).toThrow("the example writer named steps[9].citations, which the document does not hold");
  expect(refusalOf("example", document, () => [])).toBeUndefined();
});

// A path the grammar spells and the document holds in another shape (a list index in quotes) names nothing the
// drop could remove; the fixed point says so instead of running on.
test("a walk naming a list element by a quoted index is a defect of the writer, not a loop", () => {
  const document = twoTrajectories();
  expect(() =>
    refusalOf("example", document, () => [{ path: 'steps["0"]', why: "no field" }]),
  ).toThrow('the example writer named steps["0"], which the document does not hold');
});

test("two spellings of one element drop it once, a field under a record refused whole is folded in the grammar's spelling, and an id a surviving record carries keeps its extension records", () => {
  const document = twoTrajectories();
  // The root sits at index 1: bare and explicit spellings of its first step name one element.
  const once = withoutFields(document, ["steps[0]", "trajectories[1].steps[0]"]);
  expect(once.trajectories[1]?.steps).toHaveLength(1);

  const walk = (current: AtifTrajectory): UnsupportedField[] =>
    current.trajectories.length > 1
      ? [
          { path: "trajectories[0].status", why: "no field" },
          { path: "trajectories[0]", why: "one thread" },
        ]
      : [];
  const withStatus: AtifTrajectory = {
    ...document,
    trajectories: document.trajectories.map((entry, index) =>
      index === 0 ? { ...entry, trajectory: { ...entry.trajectory, status: "running" } } : entry,
    ),
  };
  expect(refusalOf("example", withStatus, walk)?.fields).toEqual([
    { path: "trajectories[0]", why: "one thread; status: no field" },
  ]);

  const twin: AtifTrajectory = {
    ...document,
    trajectories: [
      { ...(document.trajectories[0] as TrajectoryWithSteps), trajectory_id: "root" },
      document.trajectories[1] as TrajectoryWithSteps,
    ],
  };
  const left = withoutFields(twin, ["trajectories[0]"]);
  expect(left.extensions.map((record) => record.trajectory_id)).toEqual(["child", "root"]);
});

// A duplicate id across a record dropped whole and one that stays: the derived rule judges the one that stays, at
// its place on the document as given (the first parentless record is the root here, so the kept one is explicit).
test("refuseDerived judges a kept record by its place, not by an id another record shares", () => {
  const document = twoTrajectories();
  const root = document.trajectories[1] as TrajectoryWithSteps;
  const twin: AtifTrajectory = {
    ...document,
    trajectories: [
      {
        ...(document.trajectories[0] as TrajectoryWithSteps),
        trajectory_id: "root",
        trajectory: { agent: { name: "worker" }, status: "completed" },
      },
      { ...root, trajectory: { ...root.trajectory, status: "completed" } },
    ],
  };
  const out: UnsupportedField[] = [{ path: "trajectories[0]", why: "one thread" }];
  refuseDerived(out, twin);
  expect(out.map((field) => field.path)).toEqual(["trajectories[0]", "trajectories[1].status"]);
});

// A path spelled with the root's explicit `trajectories[k]` sits under the root's bare field all the same: the
// derived rule reads both through the document, so the leaf folds under the whole field it names.
test("refuseDerived folds a path spelled with the root's explicit index under the root's bare field", () => {
  const document = twoTrajectories();
  const root = document.trajectories[1] as TrajectoryWithSteps;
  const declaring: AtifTrajectory = {
    ...document,
    trajectories: [
      document.trajectories[0] as TrajectoryWithSteps,
      { ...root, trajectory: { ...root.trajectory, final_metrics: { total_steps: 99 } } },
    ],
  };
  const out: UnsupportedField[] = [
    {
      path: 'trajectories[1].final_metrics.extensions["com.github.vivswan.verbatim"]',
      why: "empty",
    },
  ];
  refuseDerived(out, declaring);
  expect(out.map((field) => field.path)).toEqual(["final_metrics"]);
});

// An empty key is a key JSON allows (a tool's argument, a namespace), so the grammar spells it and the drop takes
// it, at a leaf and as a map's key alike.
test("an empty key is named, dropped, and refused like any other", () => {
  const document = twoTrajectories();
  const root = document.trajectories[1] as TrajectoryWithSteps;
  const step: Step = {
    source: "agent",
    content: [{ type: "text", text: "x" }],
    actions: [{ action_id: "c1", name: "t", arguments: { input: "ok", "": true } }],
    extensions: { "": { x: 1 }, "com.example": { y: 2 } },
  };
  const given: AtifTrajectory = {
    ...document,
    trajectories: [document.trajectories[0] as TrajectoryWithSteps, { ...root, steps: [step] }],
  };
  const paths = ['steps[0].actions[0].arguments[""]', 'steps[0].extensions[""]'];
  const left = withoutFields(given, paths).trajectories[1]?.steps[0];
  expect(left?.actions?.[0]?.arguments).toEqual({ input: "ok" });
  expect(left?.extensions).toEqual({ "com.example": { y: 2 } });
  const walk = (current: AtifTrajectory): UnsupportedField[] => {
    const own = current.trajectories[1]?.steps[0];

    return [
      ...(own?.actions?.[0]?.arguments?.[""] === undefined
        ? []
        : [{ path: paths[0] as string, why: "no field" }]),
      ...(own?.extensions?.[""] === undefined
        ? []
        : [{ path: paths[1] as string, why: "no namespace" }]),
    ];
  };
  expect(refusalOf("example", given, walk)?.paths).toEqual(paths);
});

// A record whose link went in the same pass as its trajectory stays, and a later pass names it by its place on
// the document given: the removals are read off the stripped list, not the original's links.
test("an extension record that lost its link in the pass that dropped its trajectory stays, and a later pass names it by its original index", () => {
  const document = twoTrajectories();
  const [first, second] = document.extensions;
  const given: AtifTrajectory = {
    ...document,
    extensions: [
      first as ExtensionRecord,
      { ...(first as ExtensionRecord), extension: { namespace: "com.example.two", data: {} } },
      second as ExtensionRecord,
    ],
  };
  const walk = (current: AtifTrajectory): UnsupportedField[] =>
    current.trajectories.length > 1
      ? [
          { path: "trajectories[0]", why: "one thread" },
          { path: "extensions[0].trajectory_id", why: "no link" },
        ]
      : current.extensions.map((_record, index) => ({
          path: `extensions[${index}]`,
          why: "not read",
        }));
  expect(refusalOf("example", given, walk)?.fields).toEqual([
    { path: "trajectories[0]", why: "one thread" },
    { path: "extensions[0]", why: "not read; trajectory_id: no link" },
    { path: "extensions[2]", why: "not read" },
  ]);
});

// A record goes whole when nothing of it would be carried: no key at all, or an extensions map without verbatim's
// namespace; one holding verbatim's namespace is kept, since that is the one a writer carries. The walks' own
// whole-record rules sit in front of this predicate, so its branches are pinned here.
test.each([
  [{}, true],
  [{ extensions: { "com.github.vivswan.verbatim": { x: 1 } } }, false],
  [{ extensions: { "com.example": { x: 1 } } }, true],
])("allRefused(%j, [input_tokens, extensions]) is %p", (record, whole) => {
  expect(allRefused(record, ["input_tokens", "extensions"])).toBe(whole);
});

// What no store's encoding gives back as given is named by path wherever it sits, and never under a path another
// rule already named, so a walk calling this last stays one pass.
test("refuseEncoding names a negative zero, an unsafe integer, a non-finite number, and a lone surrogate by path, skipping what is already named", () => {
  const document = twoTrajectories();
  const root = document.trajectories[1] as TrajectoryWithSteps;
  const bad: Step = {
    source: "agent",
    content: [{ type: "text", text: "lone \ud800" }],
    actions: [
      {
        action_id: "c1",
        name: "t",
        arguments: { x: -0, nested: [1e20], inf: Number.POSITIVE_INFINITY },
      },
    ],
    metrics: { input_tokens: 1, output_tokens: 2 ** 53, cache_read_tokens: Number.NaN },
    extensions: { "com.example": { "k\udc00": 1 } },
  };
  const given: AtifTrajectory = {
    ...document,
    trajectories: [document.trajectories[0] as TrajectoryWithSteps, { ...root, steps: [bad, bad] }],
  };
  const out: UnsupportedField[] = [{ path: "steps[1]", why: "elsewhere" }];
  refuseEncoding(out, given, { strings: "wellFormed", times: "text" });
  expect(out.map((field) => field.path)).toEqual([
    "steps[1]",
    "steps[0].content[0].text",
    "steps[0].actions[0].arguments.x",
    "steps[0].actions[0].arguments.nested[0]",
    "steps[0].actions[0].arguments.inf",
    "steps[0].metrics.output_tokens",
    "steps[0].metrics.cache_read_tokens",
    'steps[0].extensions["com.example"]["k\\udc00"]',
  ]);
  expect(out.filter((field) => field.path === "steps[0].content[0].text")[0]?.why).toContain(
    "not well formed",
  );
  const clean: UnsupportedField[] = [];
  refuseEncoding(clean, document, { strings: "wellFormed", times: "text" });
  expect(clean).toEqual([]);
  // A store whose JSON keeps a lone surrogate as its escape refuses the numbers alone.
  const kept: UnsupportedField[] = [];
  refuseEncoding(kept, given, { strings: "any", times: "text" });
  expect(kept.map((field) => field.path)).toEqual([
    "steps[0].actions[0].arguments.x",
    "steps[0].actions[0].arguments.nested[0]",
    "steps[0].actions[0].arguments.inf",
    "steps[0].metrics.output_tokens",
    "steps[0].metrics.cache_read_tokens",
    "steps[1].actions[0].arguments.x",
    "steps[1].actions[0].arguments.nested[0]",
    "steps[1].actions[0].arguments.inf",
    "steps[1].metrics.output_tokens",
    "steps[1].metrics.cache_read_tokens",
  ]);
});

// A store that hashes the root's id (uuid v5 to a session or thread id when it is no UUID), keys a child by it,
// or spells it into a file name loses a lone surrogate: v5 throws a URIError the walk never named, and a file so
// named comes back from the disk as U+FFFD. No drop removes an id, so the root's is the writer's own error; a
// carried child is named for the store to refuse whole. A paired surrogate hashes and spells.
test("unspelledIds throws the writer's error at the root's id and names the carried children whose id holds a lone surrogate, a paired surrogate passing", () => {
  const document = twoTrajectories();
  const [child, root] = document.trajectories as [TrajectoryWithSteps, TrajectoryWithSteps];
  const renamed = (suffix: string): AtifTrajectory => ({
    ...document,
    trajectories: [
      {
        ...child,
        trajectory_id: `${child.trajectory_id}${suffix}`,
        trajectory: { ...child.trajectory, parent_trajectory_id: `${root.trajectory_id}${suffix}` },
      },
      { ...root, trajectory_id: `${root.trajectory_id}${suffix}` },
    ],
  });
  expect(unspelledIds(document, "stub", [0, 1])).toEqual(new Set());
  expect(unspelledIds(renamed("\u{1F600}"), "stub", [0, 1])).toEqual(new Set());
  const childLone = {
    ...document,
    trajectories: [{ ...child, trajectory_id: "child\ud800" }, root],
  };
  expect(unspelledIds(childLone, "stub", [0, 1])).toEqual(new Set([0]));
  expect(unspelledIds(childLone, "stub")).toEqual(new Set());
  const rootLone = (): unknown => unspelledIds(renamed("\ud800"), "stub", [0, 1]);
  expect(rootLone).toThrow(UnwritableDocumentError);
  expect(rootLone).toThrow(`stub cannot write trajectory_id: ${UNSPELLED_ID}`);
});

// A time field is held to what the store keeps of one, found by the ATIF schema's positions: as text every
// spelling comes back; as a count, a digit past the count's, a leap second, and a UTC year an offset folds outside
// 0000 to 9999 do not. An ISO text inside a tool's arguments is the tool's data, never a time, and the header's own
// end time, which every store derives on read, is nobody's to encode.
test("refuseEncoding holds every time field to the store's count by path, the header's own end and a tool's data aside, and passes them all as text", () => {
  const document = twoTrajectories();
  const root = document.trajectories[1] as TrajectoryWithSteps;
  const finer: Step = {
    source: "agent",
    start_time: "2026-01-01T23:59:60Z",
    end_time: "9999-12-31T23:00:00-02:00",
    content: [{ type: "text", text: "hi" }],
    actions: [
      {
        action_id: "c1",
        name: "t",
        arguments: { at: "2026-01-01T00:00:00.1234567891Z" },
        start_time: "2026-01-01T00:00:00.123456789Z",
        end_time: "2026-01-01T00:00:00.1234567891Z",
      },
    ],
  };
  const counted: Step = {
    source: "user",
    start_time: "0000-01-01T00:00:00Z",
    end_time: "9999-12-31T23:59:59.250000000+00:00",
    content: [{ type: "text", text: "ok" }],
  };
  const given: AtifTrajectory = {
    ...document,
    sessions: [
      {
        type: "session",
        session_id: "s",
        session: {
          start_time: "0000-01-01T00:00:00+01:00",
          end_time: "2026-01-01T01:00:00.250+01:00",
        },
      },
    ],
    trajectories: [
      document.trajectories[0] as TrajectoryWithSteps,
      {
        ...root,
        trajectory: {
          ...root.trajectory,
          start_time: "2026-01-01T00:00:00.2505Z",
          end_time: "2026-01-01T00:00:00.2505Z",
        },
        steps: [finer, counted],
      },
    ],
  };
  const under = (times: "text" | "milliseconds" | "nanoseconds"): UnsupportedField[] => {
    const out: UnsupportedField[] = [];
    refuseEncoding(out, given, { strings: "any", times });

    return out;
  };
  expect(under("milliseconds").map((field) => field.path)).toEqual([
    "start_time",
    "steps[0].start_time",
    "steps[0].end_time",
    "steps[0].actions[0].start_time",
    "steps[0].actions[0].end_time",
    "sessions[0].session.start_time",
  ]);
  expect(under("nanoseconds").map((field) => field.path)).toEqual([
    "steps[0].start_time",
    "steps[0].end_time",
    "steps[0].actions[0].end_time",
    "sessions[0].session.start_time",
  ]);
  expect(under("text")).toEqual([]);
});

// A tool's arguments may carry the keys a prototype answers for; the drop and the walk treat them as data.
test.each(["constructor", "prototype", "__proto__"])(
  "a field under an argument key named %s is dropped and refused like any other",
  (name) => {
    const document = twoTrajectories();
    const root = document.trajectories[1] as TrajectoryWithSteps;
    const step = JSON.parse(
      `{"source":"agent","content":[{"type":"text","text":"x"}],"actions":[{"action_id":"c1","name":"t","arguments":{${JSON.stringify(name)}:{"n":-0,"keep":1}}}]}`,
    ) as Step;
    const given: AtifTrajectory = {
      ...document,
      trajectories: [document.trajectories[0] as TrajectoryWithSteps, { ...root, steps: [step] }],
    };
    const path = `steps[0].actions[0].arguments.${name}.n`;
    const left = withoutFields(given, [path]).trajectories[1]?.steps[0]?.actions?.[0]?.arguments;
    expect(JSON.stringify(left)).toBe(`{${JSON.stringify(name)}:{"keep":1}}`);
    const walk = (current: AtifTrajectory): UnsupportedField[] => {
      const out: UnsupportedField[] = [];
      refuseEncoding(out, current, { strings: "wellFormed", times: "text" });

      return out;
    };
    expect(refusalOf("example", given, walk)?.paths).toEqual([path]);
  },
);

// An extension record of a trajectory refused whole goes with the trajectory, not beside it.
test("an extension record under a trajectory refused whole is folded into the trajectory's refusal", () => {
  const document = twoTrajectories();
  const walk = (current: AtifTrajectory): UnsupportedField[] =>
    current.trajectories.length > 1
      ? [
          { path: "extensions[0]", why: "not read" },
          { path: "trajectories[0]", why: "one thread" },
        ]
      : [];
  expect(refusalOf("example", document, walk)?.fields).toEqual([
    { path: "trajectories[0]", why: "one thread; extensions[0]: not read" },
  ]);
});

// A container a pass would leave empty is named in its children's place, up the tree, in that pass.
test("foldEmptied names the only part, the one argument key, and the last call as their containers, never a step", () => {
  const document = twoTrajectories();
  const root = document.trajectories[1] as TrajectoryWithSteps;
  const step: Step = {
    source: "agent",
    content: [{ type: "data", data: { k: "v" } }],
    actions: [{ action_id: "c1", name: "t", arguments: { only: -0 } }],
  };
  const given: AtifTrajectory = {
    ...document,
    trajectories: [document.trajectories[0] as TrajectoryWithSteps, { ...root, steps: [step] }],
  };
  const named: UnsupportedField[] = [
    { path: "steps[0].content[0]", why: "no data form" },
    { path: "steps[0].actions[0].arguments.only", why: "a negative zero" },
  ];
  expect(foldEmptied(given, named)).toEqual([
    { path: "steps[0].content", why: "none of it would stand, so it goes whole" },
    { path: "steps[0].content", why: "[0]: no data form" },
    { path: "steps[0].actions[0].arguments", why: "none of it would stand, so it goes whole" },
    { path: "steps[0].actions[0].arguments", why: "only: a negative zero" },
  ]);
  // A step named whole does not fold into its list, and a header field does not fold into the header.
  const whole: UnsupportedField[] = [
    { path: "steps[0]", why: "no row" },
    { path: "agent.version", why: "no field" },
  ];
  expect(foldEmptied(given, whole)).toEqual(whole);
  // The walk's refusal carries the fold: the reduced document holds no empty container.
  const walk = (current: AtifTrajectory): UnsupportedField[] =>
    (current.trajectories[1]?.steps[0]?.content ?? []).flatMap((part, index) =>
      part.type === "data" ? [{ path: `steps[0].content[${index}]`, why: "no data form" }] : [],
    );
  const refusal = refusalOf("example", given, walk);
  expect(refusal?.fields).toEqual([
    {
      path: "steps[0].content",
      why: "none of it would stand, so it goes whole; [0]: no data form",
    },
  ]);
  expect(
    withoutFields(given, refusal?.paths ?? []).trajectories[1]?.steps[0]?.content,
  ).toBeUndefined();
  // A leaf ten records down as the sole argument folds to the arguments once, its one reason carried once.
  const nested = Array.from({ length: 10 }).reduce<Record<string, unknown>>(
    (inner, _unused, depth) => ({ [`k${depth}`]: inner }),
    { n: -0 },
  );
  const deep: AtifTrajectory = {
    ...document,
    trajectories: [
      document.trajectories[0] as TrajectoryWithSteps,
      {
        ...root,
        steps: [
          {
            source: "agent",
            content: [{ type: "text", text: "x" }],
            actions: [{ action_id: "c1", name: "t", arguments: nested as JsonObject }],
          },
        ],
      },
    ],
  };
  const under = Array.from({ length: 10 }, (_unused, index) => `k${9 - index}`).join(".");
  expect(
    foldEmptied(deep, [
      { path: `steps[0].actions[0].arguments.${under}.n`, why: "a negative zero" },
    ]),
  ).toEqual([
    { path: "steps[0].actions[0].arguments", why: "none of it would stand, so it goes whole" },
    { path: "steps[0].actions[0].arguments", why: `${under}.n: a negative zero` },
  ]);
});

// A container named on its own keeps its own reason, and its children fold into it once, however many pass
// names both; a sole argument named with every record down to its leaf folds to the argument once, each reason
// carried once by its keys under it.
test("a named container keeps its reason and takes its children's once, at every depth", () => {
  const document = twoTrajectories();
  const root = document.trajectories[1] as TrajectoryWithSteps;
  const step: Step = {
    source: "system",
    content: [{ type: "data", data: { k: 1 } }],
    actions: [{ action_id: "c1", name: "t", arguments: { a: { b: { c: -0 } }, keep: 1 } }],
  };
  const given: AtifTrajectory = {
    ...document,
    trajectories: [document.trajectories[0] as TrajectoryWithSteps, { ...root, steps: [step] }],
  };
  expect(
    foldEmptied(given, [
      { path: "steps[0].content", why: "no content on compaction" },
      { path: "steps[0].content[0]", why: "no data part" },
    ]),
  ).toEqual([
    { path: "steps[0].content", why: "no content on compaction" },
    { path: "steps[0].content", why: "[0]: no data part" },
  ]);
  // The children first: the container's own reason still comes first.
  expect(
    foldEmptied(given, [
      { path: "steps[0].content[0]", why: "no data part" },
      { path: "steps[0].content", why: "no content on compaction" },
    ]),
  ).toEqual([
    { path: "steps[0].content", why: "no content on compaction" },
    { path: "steps[0].content", why: "[0]: no data part" },
  ]);
  const arguments_ = "steps[0].actions[0].arguments";
  expect(
    foldEmptied(given, [
      { path: `${arguments_}.a`, why: "why a" },
      { path: `${arguments_}.a.b`, why: "why b" },
      { path: `${arguments_}.a.b.c`, why: "a negative zero" },
    ]),
  ).toEqual([
    { path: `${arguments_}.a`, why: "why a" },
    { path: `${arguments_}.a`, why: "b: why b" },
    { path: `${arguments_}.a`, why: "b.c: a negative zero" },
  ]);
  // Without the other key, the arguments empty and go whole, each reason still once.
  const sole: AtifTrajectory = {
    ...given,
    trajectories: [
      given.trajectories[0] as TrajectoryWithSteps,
      {
        ...root,
        steps: [
          {
            ...step,
            actions: [{ action_id: "c1", name: "t", arguments: { a: { b: { c: -0 } } } }],
          },
        ],
      },
    ],
  };
  expect(
    foldEmptied(sole, [
      { path: `${arguments_}.a`, why: "why a" },
      { path: `${arguments_}.a.b`, why: "why b" },
      { path: `${arguments_}.a.b.c`, why: "a negative zero" },
    ]),
  ).toEqual([
    { path: arguments_, why: "none of it would stand, so it goes whole" },
    { path: arguments_, why: "a: why a" },
    { path: arguments_, why: "a.b: why b" },
    { path: arguments_, why: "a.b.c: a negative zero" },
  ]);
});

// A lone-surrogate key a writer has named on its own is not named again by the encoding walk.
test("refuseEncoding leaves a key its caller already named alone", () => {
  const document = twoTrajectories();
  const root = document.trajectories[1] as TrajectoryWithSteps;
  const given: AtifTrajectory = {
    ...document,
    trajectories: [
      document.trajectories[0] as TrajectoryWithSteps,
      {
        ...root,
        steps: [
          {
            source: "agent",
            content: [{ type: "text", text: "x" }],
            extensions: { "com.example": { "k\udc00": 1 } },
          },
        ],
      },
    ],
  };
  const path = 'steps[0].extensions["com.example"]["k\\udc00"]';
  const out: UnsupportedField[] = [{ path, why: "named by the writer" }];
  refuseEncoding(out, given, { strings: "wellFormed", times: "text" });
  expect(out).toEqual([{ path, why: "named by the writer" }]);
});

// An empty extensions map is a value no store carries and no reader gives back, so the leaf check names it at every
// record of the document (step, part, output part, action, compaction, metrics, model, agent, environment, header)
// and refuseDocumentRecords at the document meta, never inside an opaque payload or a namespace's own data, and
// never under a payload root; it folds with its container.
test("an empty extensions map is named by path at all ten places and the meta, at no opaque payload, and the fold takes its container", () => {
  const document = twoTrajectories();
  const root = document.trajectories[1] as TrajectoryWithSteps;
  const places: Step = {
    source: "system",
    content: [{ type: "text", text: "keep", extensions: {} }],
    actions: [
      {
        action_id: "c1",
        name: "t",
        output: [{ type: "text", text: "o", extensions: {} }],
        extensions: {},
      },
    ],
    compaction: { summary: "", extensions: {} },
    metrics: { input_tokens: 1, extensions: {} },
    model: { name: "m", extensions: {} },
    extensions: {},
  };
  const exclusions: Step = {
    source: "agent",
    content: [{ type: "data", data: { extensions: {} } }],
    actions: [
      {
        action_id: "c2",
        name: "t",
        arguments: { extensions: {} },
        canonical: {
          type: "web_fetch",
          web_fetch: { url: "https://example.com", headers: { extensions: {} } },
        },
      },
      {
        action_id: "c3",
        name: "ask",
        canonical: { type: "elicitation", elicitation: { requested_schema: { extensions: {} } } },
      },
    ],
    model: { name: "m", parameters: { extensions: {} } },
    extensions: { "com.example": { extensions: {} } },
  };
  const given: AtifTrajectory = {
    ...document,
    meta: { ...document.meta, extensions: {} },
    trajectories: [
      document.trajectories[0] as TrajectoryWithSteps,
      {
        ...root,
        trajectory: {
          ...root.trajectory,
          extensions: {},
          environments: [{ cwd: "/w", extensions: {} }],
          agent: {
            name: "a",
            extensions: {},
            tools: [
              {
                name: "t",
                input_schema: { extensions: {} },
                output_schema: { extensions: {} },
                annotations: { extensions: {} },
              },
            ],
          },
        },
        steps: [places, exclusions],
      },
    ],
  };
  const out: UnsupportedField[] = [];
  refuseDocumentRecords(out, given, { extension: () => true });
  refuseEncoding(out, given, { strings: "any", times: "text" });
  expect(out.map((field) => field.path).toSorted()).toEqual(
    [
      "meta.extensions",
      "extensions",
      "agent.extensions",
      "environments[0].extensions",
      "steps[0].extensions",
      "steps[0].content[0].extensions",
      "steps[0].actions[0].extensions",
      "steps[0].actions[0].output[0].extensions",
      "steps[0].compaction.extensions",
      "steps[0].metrics.extensions",
      "steps[0].model.extensions",
    ].toSorted(),
  );
  expect(new Set(out.map((field) => field.why))).toEqual(new Set([EMPTY_EXTENSIONS]));
  // The same values under a payload root are the store's own replay data: nothing is named.
  const payload: UnsupportedField[] = [];
  refuseLeaves(
    payload,
    { inline: 0, type: "text", text: "ok", native: { extensions: {} }, extensions: {} },
    [],
    {
      skip: () => false,
      spell: (keys) => fieldPath(...keys),
      limits: { strings: "any", times: "text" },
      root: "payload",
    },
  );
  expect(payload).toEqual([]);
  // A writer naming the empty summary beside it: the compaction empties and goes whole, the text stands; the
  // empty meta map goes by its path and nothing else of the meta.
  const walk = (current: AtifTrajectory): UnsupportedField[] => {
    const named: UnsupportedField[] = [];
    if (current.trajectories[1]?.steps[0]?.compaction?.summary === "") {
      named.push({ path: "steps[0].compaction.summary", why: "an empty summary" });
    }
    refuseDocumentRecords(named, current, { extension: () => true });
    refuseEncoding(named, current, { strings: "any", times: "text" });

    return named;
  };
  const plain: AtifTrajectory = {
    ...given,
    trajectories: [
      given.trajectories[0] as TrajectoryWithSteps,
      {
        ...root,
        steps: [
          {
            source: "system",
            content: [{ type: "text", text: "keep" }],
            compaction: { summary: "", extensions: {} },
          },
        ],
      },
    ],
  };
  const refusal = refusalOf("example", plain, walk);
  expect(refusal?.paths.toSorted()).toEqual(["meta.extensions", "steps[0].compaction"]);
  const reduced = withoutFields(plain, refusal?.paths ?? []);
  expect(reduced.meta.extensions).toBeUndefined();
  expect(reduced.trajectories[1]?.steps[0]).toEqual({
    source: "system",
    content: [{ type: "text", text: "keep" }],
  });
});

// The keys a reduced path had on the document before the drops: an index counts the elements its list kept
// before it, at every depth of the path.
test("keysBefore maps a reduced path through nested removals in one step", () => {
  const removed = new Map<string, Set<number>>([
    [JSON.stringify(["steps", 0, "actions"]), new Set([0])],
    [JSON.stringify(["steps", 0, "actions", 1, "output"]), new Set([0])],
  ]);
  expect(keysBefore(removed, ["steps", 0, "actions", 0, "output", 0, "text"])).toEqual([
    "steps",
    0,
    "actions",
    1,
    "output",
    1,
    "text",
  ]);
  expect(keysBefore(removed, ["steps", 0, "content", 0])).toEqual(["steps", 0, "content", 0]);
  expect(keysBefore(new Map(), ["steps", 2])).toEqual(["steps", 2]);
});

// A container's own reasons come first however the pass ordered them, then the reasons folded in from beneath.
test("the fold puts a container's own reasons before its children's whatever the order named", () => {
  const document = twoTrajectories();
  const root = document.trajectories[1] as TrajectoryWithSteps;
  const given: AtifTrajectory = {
    ...document,
    trajectories: [
      document.trajectories[0] as TrajectoryWithSteps,
      {
        ...root,
        steps: [
          {
            source: "agent",
            content: [{ type: "text", text: "x" }],
            actions: [{ action_id: "c1", name: "t", arguments: { a: { b: { c: 1 } }, keep: 1 } }],
          },
        ],
      },
    ],
  };
  const arguments_ = "steps[0].actions[0].arguments";
  expect(
    foldEmptied(given, [
      { path: `${arguments_}.a.b.c`, why: "0" },
      { path: `${arguments_}.a.b`, why: "1" },
      { path: `${arguments_}.a`, why: "2" },
      { path: `${arguments_}.a`, why: "3" },
    ]),
  ).toEqual([
    { path: `${arguments_}.a`, why: "2" },
    { path: `${arguments_}.a`, why: "3" },
    { path: `${arguments_}.a`, why: "b: 1" },
    { path: `${arguments_}.a`, why: "b.c: 0" },
  ]);
});

// An empty payload under a namespace at a document record is the empty-map class: a reader gives a record there or
// nothing, never {}, so the namespace entry is refused by its path and the map it empties goes with it; a payload
// with a key stands for the plug-in's own rules, and under a payload root nothing is said.
test("an empty namespace payload is refused by its path at every document record, a filled one and a payload root left alone", () => {
  const document = twoTrajectories();
  const root = document.trajectories[1] as TrajectoryWithSteps;
  const step: Step = {
    source: "agent",
    content: [{ type: "text", text: "hi", extensions: { "com.github.vivswan.verbatim": {} } }],
    actions: [{ action_id: "c1", name: "t", extensions: { "com.example": {} } }],
    metrics: {
      input_tokens: 1,
      extensions: { "com.github.vivswan.verbatim": "bad" as unknown as JsonObject },
    },
    extensions: { "com.github.vivswan.verbatim": {}, "com.example.filled": { k: 1 } },
  };
  const given: AtifTrajectory = {
    ...document,
    trajectories: [
      document.trajectories[0] as TrajectoryWithSteps,
      {
        ...root,
        trajectory: { ...root.trajectory, extensions: { "com.example": {} } },
        steps: [step],
      },
    ],
  };
  const out: UnsupportedField[] = [];
  refuseEncoding(out, given, { strings: "any", times: "text" });
  expect(out.map((field) => field.path).toSorted()).toEqual(
    [
      'extensions["com.example"]',
      'steps[0].extensions["com.github.vivswan.verbatim"]',
      'steps[0].content[0].extensions["com.github.vivswan.verbatim"]',
      'steps[0].actions[0].extensions["com.example"]',
      'steps[0].metrics.extensions["com.github.vivswan.verbatim"]',
    ].toSorted(),
  );
  expect(new Set(out.map((field) => field.why))).toEqual(
    new Set([EMPTY_NAMESPACE, NON_RECORD_NAMESPACE]),
  );
  // The drop takes the namespace and the map it empties, so the second pass names nothing.
  const refusal = refusalOf("example", given, (current) => {
    const named: UnsupportedField[] = [];
    refuseEncoding(named, current, { strings: "any", times: "text" });

    return named;
  });
  expect(refusal?.paths.length).toBe(5);
  const left = withoutFields(given, refusal?.paths ?? []).trajectories[1];
  expect(left?.trajectory.extensions).toBeUndefined();
  expect(left?.steps[0]?.extensions).toEqual({ "com.example.filled": { k: 1 } });
  expect(left?.steps[0]?.content?.[0]).toEqual({ type: "text", text: "hi" });
  const payload: UnsupportedField[] = [];
  refuseLeaves(payload, { extensions: { "com.github.vivswan.verbatim": {} } }, [], {
    skip: () => false,
    spell: (keys) => fieldPath(...keys),
    limits: { strings: "any", times: "text" },
    root: "payload",
  });
  expect(payload).toEqual([]);
});

// A plug-in declares the holders its reader writes verbatim's namespace under; on every other holder a payload
// there would be dropped in silence, so the shared walk names it at the namespace's path, nothing beneath, and
// passes over what the walk already named.
test("refuseUnwrittenNamespace names verbatim's payload at every holder the reader writes nothing under", () => {
  const document = twoTrajectories();
  const root = document.trajectories[1] as TrajectoryWithSteps;
  const ns = "com.github.vivswan.verbatim";
  const given: AtifTrajectory = {
    ...document,
    trajectories: [
      document.trajectories[0] as TrajectoryWithSteps,
      {
        ...root,
        trajectory: {
          ...root.trajectory,
          agent: { name: "a", model: { name: "m", extensions: { [ns]: { foo: 1 } } } },
          extensions: { [ns]: { harness: {} } },
        },
        steps: [
          {
            source: "agent",
            content: [{ type: "text", text: "hi", extensions: { [ns]: { foo: 1 } } }],
            actions: [
              {
                action_id: "c1",
                name: "t",
                arguments: { extensions: { [ns]: { foo: 1 } } },
                extensions: { [ns]: { record: {} } },
              },
            ],
            metrics: { input_tokens: 1, extensions: { [ns]: "bad" as unknown as JsonObject } },
            extensions: { [ns]: { record: {} } },
          },
        ],
      },
    ],
  };
  // The reader writes under steps, actions, and the header alone.
  const written = (holder: readonly FieldKey[]) =>
    holder.length === 3 ||
    (holder.length === 4 && holder[2] === "steps") ||
    holder.at(-2) === "actions";
  const out: UnsupportedField[] = [
    { path: "steps[0].metrics.extensions", why: "named by the writer" },
  ];
  refuseUnwrittenNamespace(out, given, written);
  expect(out.map((field) => field.path)).toEqual([
    "steps[0].metrics.extensions",
    `agent.model.extensions[${JSON.stringify(ns)}]`,
    `steps[0].content[0].extensions[${JSON.stringify(ns)}]`,
  ]);
  expect(out[1]?.why).toBe(UNWRITTEN_NAMESPACE);
});

// The derived-header rule runs last and names a field whole; what the leaf walk named beneath it in the same pass
// (an empty namespace payload under the rollup's extensions) goes with it, so no path sits under another.
test("refuseDerived takes the leaves named beneath a derived field it refuses whole", () => {
  const document = twoTrajectories();
  const root = document.trajectories[1] as TrajectoryWithSteps;
  const given: AtifTrajectory = {
    ...document,
    trajectories: [
      document.trajectories[0] as TrajectoryWithSteps,
      {
        ...root,
        trajectory: {
          ...root.trajectory,
          final_metrics: {
            total_steps: 99,
            extensions: { "com.github.vivswan.verbatim": {} },
          },
        },
      },
    ],
  };
  const out: UnsupportedField[] = [];
  refuseEncoding(out, given, { strings: "any", times: "text" });
  expect(out.map((field) => field.path)).toEqual([
    'final_metrics.extensions["com.github.vivswan.verbatim"]',
  ]);
  refuseDerived(out, given);
  expect(out.map((field) => field.path)).toEqual(["final_metrics"]);
});

const CONFIG_UNDER = (osHome: string): string => join(osHome, ".cfg");

// A layout read as default when it is not starts the binary with nothing naming its home.
const LAYOUTS: readonly [layout: string, isDefault: boolean, home: string][] = [
  ["the plug-in's place under the OS home", true, "/run/os-home/.cfg"],
  ["that place with a dot segment and a trailing slash", true, "/run/os-home/./.cfg/"],
  ["a harness home beside the OS home", false, "/run/harness-home"],
  ["a sibling of the OS home sharing its name as a prefix", false, "/run/os-home-2/.cfg"],
  [
    "a sibling of the plug-in's place sharing its name as a prefix",
    false,
    "/run/os-home/.cfg-work",
  ],
  ["a home nested under the plug-in's place", false, "/run/os-home/.cfg/sub"],
];

test.each(LAYOUTS)("%s is the default layout: %j", (_layout, isDefault, home) => {
  const placement = { home, osHome: "/run/os-home", workspace: "/run/work" };

  expect(isDefaultLayout(placement, CONFIG_UNDER)).toBe(isDefault);
});

// The walks read the schema by a field's position, so a key is told from a property and a payload from a record by
// where it sits, whatever the key's name; the cases below are the collisions the old name rule got wrong, and the
// enumeration is the independent reading the lookups are held to at every free position.
const SCHEMA_READINGS: readonly (readonly [path: string, kind: SchemaKind])[] = [
  ["trajectories[0].trajectory.agent.model.parameters", "free"],
  ["trajectory.agent", "none"],
  ["steps[0].actions[0].arguments", "free"],
  ['steps[0].actions[0].arguments[""]', "free"],
  ["trajectories[1].steps[0].actions[0].arguments", "free"],
  ["trajectories[0].trajectory.agent.tools[2].input_schema", "free"],
  ["agent.tools[2].input_schema", "free"],
  [
    "steps[0].actions[0].canonical.multi.actions[0].multi.actions[0].elicitation.requested_schema",
    "free",
  ],
  ["steps[0].actions[0].canonical.script_exec.arguments", "list"],
  ["steps[0].actions[0].canonical.skill_script.arguments[0]", "scalar"],
  ["steps[0].modified_fields", "keyed"],
  ["steps[0].modified_fields.arguments", "fields"],
  ["steps[0].modified_fields.arguments.truncation.extensions", "namespaces"],
  ["steps[0].modified_fields.extensions", "fields"],
  ["steps[0].modified_fields.extensions.truncation.extensions", "namespaces"],
  ["steps[0].extensions", "namespaces"],
  ['steps[0].extensions["com.example"]', "free"],
  ['steps[0].extensions["com.example"].extensions', "free"],
  ["extensions", "namespaces"],
  ["extensions[0]", "fields"],
  ["extensions[0].extension.data", "free"],
  ["extensions[0].extension.data.extensions", "free"],
  ["meta.extensions", "namespaces"],
  ["steps[0].content", "list"],
  ["steps[0].source", "scalar"],
  ["steps[0].start_time", "timestamp"],
  ["steps[0].actions[0].end_time", "timestamp"],
  ["steps[0].actions[0].approval.decision_time", "timestamp"],
  ["trajectories[1].trajectory.end_time", "timestamp"],
  ["sessions[0].session.start_time", "timestamp"],
  ["meta.create_time", "timestamp"],
  ["steps[0].actions[0].arguments.start_time", "free"],
  ["steps[0].nothing", "none"],
  ["steps[0].nothing.extensions", "none"],
];

test("schemaAt reads a field's kind by its position, document keys and the grammar's alike, and calls free every position the schema enumeration finds", () => {
  for (const [path, kind] of SCHEMA_READINGS) {
    expect([path, schemaAt(fieldKeys(path))]).toEqual([path, kind]);
  }
  // The enumeration is the independent reading: not empty, and with the one position everyone knows.
  const free = [...freeJsonPositions()];
  expect(free).toContain("steps[].actions[].arguments");
  const misread = free.filter(
    (position) => schemaAt(fieldKeys(position.replaceAll("[]", "[0]"))) !== "free",
  );
  expect(misread).toEqual([]);
});

// A modified_fields entry is keyed by the field it modifies, so one keyed after a free-JSON field, or after
// `extensions`, holds a record at a key spelled like a payload or a map. The walks judge it by its position: its
// empty maps and empty namespace payloads are named, verbatim's payload there is a holder, and a tool's data stays
// the tool's.
test("an extensions map under a modified_fields entry named after a free field, or after extensions, is the document's own: judged by position and not by its key's name", () => {
  const document = twoTrajectories();
  const root = document.trajectories[1] as TrajectoryWithSteps;
  const ns = "com.github.vivswan.verbatim";
  const given: AtifTrajectory = {
    ...document,
    trajectories: [
      document.trajectories[0] as TrajectoryWithSteps,
      {
        ...root,
        steps: [
          {
            source: "agent",
            content: [
              {
                type: "text",
                text: "hi",
                modified_fields: { data: { redactions: [{ count: 1, extensions: {} }] } },
              },
            ],
            actions: [
              {
                action_id: "c1",
                name: "t",
                modified_fields: {
                  arguments: { truncation: { original_bytes: 9, extensions: {} } },
                },
              },
              {
                action_id: "c2",
                name: "t",
                modified_fields: { arguments: { truncation: { extensions: { [ns]: {} } } } },
              },
              {
                action_id: "c3",
                name: "t",
                modified_fields: { arguments: { extensions: { [ns]: { foo: 1 } } } },
              },
              {
                action_id: "c4",
                name: "t",
                modified_fields: {
                  extensions: { redactions: [{ count: 1 }], truncation: { extensions: {} } },
                },
              },
            ],
            modified_fields: { data: { extensions: {} } },
          },
        ],
      },
    ],
    extensions: [
      {
        type: "extension",
        trajectory_id: "root",
        extension: { namespace: "com.example", data: { extensions: {} } },
      },
    ],
  };
  const out: UnsupportedField[] = [];
  refuseEncoding(out, given, { strings: "any", times: "text" });
  expect(out.map((field) => [field.path, field.why])).toEqual([
    ["steps[0].content[0].modified_fields.data.redactions[0].extensions", EMPTY_EXTENSIONS],
    ["steps[0].actions[0].modified_fields.arguments.truncation.extensions", EMPTY_EXTENSIONS],
    [
      `steps[0].actions[1].modified_fields.arguments.truncation.extensions[${JSON.stringify(ns)}]`,
      EMPTY_NAMESPACE,
    ],
    ["steps[0].actions[3].modified_fields.extensions.truncation.extensions", EMPTY_EXTENSIONS],
    ["steps[0].modified_fields.data.extensions", EMPTY_EXTENSIONS],
  ]);
  // The reader writes under the header alone.
  const unwritten: UnsupportedField[] = [];
  refuseUnwrittenNamespace(unwritten, given, (holder) => holder.length === 3);
  expect(unwritten.map((field) => field.path)).toEqual([
    `steps[0].actions[1].modified_fields.arguments.truncation.extensions[${JSON.stringify(ns)}]`,
    `steps[0].actions[2].modified_fields.arguments.extensions[${JSON.stringify(ns)}]`,
  ]);
});

// The grammar spells a root trajectory's header fields bare and the header's own key never, so a bare `trajectory`
// is a header field and the key is read only after an explicit `trajectories[k]`: the document's own keys and the
// grammar's resolve through the one place.
test("documentKeys reads the header's own key after trajectories[k] alone, and a bare trajectory as a header field", () => {
  const document = twoTrajectories();
  expect(documentKeys(document, "trajectories[0].trajectory.agent")).toEqual([
    "trajectories",
    0,
    "trajectory",
    "agent",
  ]);
  expect(documentKeys(document, "trajectory.agent")).toEqual([
    "trajectories",
    1,
    "trajectory",
    "trajectory",
    "agent",
  ]);
  expect(documentKeys(document, "trajectories[0].steps[1]")).toEqual([
    "trajectories",
    0,
    "steps",
    1,
  ]);
  expect(documentKeys(document, "trajectories[0]")).toEqual(["trajectories", 0]);
  expect(documentKeys(document, "agent.model")).toEqual([
    "trajectories",
    1,
    "trajectory",
    "agent",
    "model",
  ]);
});

// A record's own ids sit beside `trajectory` and `steps`, not in the header, and the grammar spells them like the
// rest: bare for the root, under `trajectories[k]` otherwise. The example writer once spelled the root's id as
// `trajectories[0].trajectory_id` because the bare key read as a header field.
test("documentKeys reads trajectory_id and session_id as the record's own keys, bare for the root and under trajectories[k]", () => {
  const document = twoTrajectories();
  expect(documentKeys(document, "trajectory_id")).toEqual(["trajectories", 1, "trajectory_id"]);
  expect(documentKeys(document, "trajectories[0].session_id")).toEqual([
    "trajectories",
    0,
    "session_id",
  ]);
});

// Only a map the schema types as namespaces is absence when emptied: a record named extensions inside a tool's
// JSON is the tool's own, and stays as the empty record the drop left it.
test("withoutFields takes an emptied extensions map by its position, and leaves an emptied record named extensions inside tool JSON", () => {
  const document = twoTrajectories();
  const root = document.trajectories[1] as TrajectoryWithSteps;
  const given: AtifTrajectory = {
    ...document,
    trajectories: [
      document.trajectories[0] as TrajectoryWithSteps,
      {
        ...root,
        steps: [
          {
            source: "agent",
            actions: [
              {
                action_id: "c1",
                name: "t",
                arguments: { extensions: { x: 1 } },
                extensions: { "com.example": { y: 2 } },
              },
            ],
          },
        ],
      },
    ],
  };
  const left = withoutFields(given, [
    "steps[0].actions[0].arguments.extensions.x",
    'steps[0].actions[0].extensions["com.example"]',
  ]);
  expect(left.trajectories[1]?.steps[0]?.actions?.[0]).toEqual({
    action_id: "c1",
    name: "t",
    arguments: { extensions: {} },
  });
});

// The one drop runs under two attempts, the store's write (`writeLessRefused`) and its admission (`reduceSession`),
// through one rule. A writer that refuses a path the document does not hold has a defect, named before any drop or
// second attempt; otherwise a false drop would be listed and the document written, or derived on, unchanged.
const TARGET = {
  home: "/home/user/h",
  osHome: "/home/user/h",
  workspace: "/home/user/w",
  tree: "/home/user/w",
};
const WHOLE = { trajectory: FRESH.trajectory, blobs: new Map() };

/** The attempt a drop runs under: the store member that answers it, and the shared function that drives it. */
type Attempt = readonly [
  name: string,
  member: "write" | "admit",
  run: (stub: Pick<Harness, "name" | "session">, document: SessionDocument) => Promise<unknown>,
];

const ATTEMPTS: readonly Attempt[] = [
  [
    "writeLessRefused",
    "write",
    (stub, document) =>
      writeLessRefused(stub, document, exampleProfile(), TARGET, async () => new Map()),
  ],
  [
    "reduceSession",
    "admit",
    (stub, document) => reduceSession(stub, document, exampleProfile(), TARGET, true),
  ],
];

/** A stub store whose `member` fails each attempt with the next of `failures`; the mock counts the attempts. */
function failing(
  member: Attempt[1],
  failures: readonly Error[],
): { stub: Pick<Harness, "name" | "session">; attempts: Mock<(...args: never[]) => unknown> } {
  if (member === "write") {
    const write = mock<typeof example.session.write>();
    for (const failure of failures) write.mockRejectedValueOnce(failure);

    return { stub: { name: "stub", session: { ...example.session, write } }, attempts: write };
  }

  const admit = mock<typeof example.session.admit>();
  for (const failure of failures) admit.mockThrowOnce(failure);

  return { stub: { name: "stub", session: { ...example.session, admit } }, attempts: admit };
}

test.each(ATTEMPTS)(
  "%s refuses a refusal naming a path the document does not hold, by writer and path, and asks the store once",
  async (_name, member, run) => {
    const { stub, attempts } = failing(member, [
      new UnsupportedFieldsError("stub", [{ path: "steps[99].a", why: "a field no member has" }]),
    ]);

    await expect(run(stub, WHOLE)).rejects.toThrow(
      "the stub writer refused steps[99].a, which the document does not hold, a defect of that writer",
    );
    expect(attempts).toHaveBeenCalledTimes(1);
  },
);

// A failure after the drop carries the dropped fields, so a caller lists the drop before the error as `to` does: the
// failure is the cause, kept whole, and the message its own, or for a writer that refuses again (its own defect) the
// defect spelled out; the second refusal names another path, so the fields reported are the first drop's.
const REFUSED = [{ path: "agent.model", why: "planted" }];
const AGAIN = new UnsupportedFieldsError("stub", [{ path: "agent.version", why: "planted again" }]);
const FULL = new Error("the home is full");
const FAILURES: readonly (readonly [name: string, failure: Error, message: string])[] = [
  [
    "a second refusal",
    AGAIN,
    "the stub writer refused again after dropping what it named, which is a defect of that writer: agent.version",
  ],
  ["a failure that is no refusal", FULL, "the home is full"],
];

test.each(
  ATTEMPTS.flatMap(([name, member, run]) =>
    FAILURES.map(
      ([failing, failure, message]) => [name, failing, member, run, failure, message] as const,
    ),
  ),
)(
  "%s wraps %s after the drop in WriteAfterDropError with the dropped fields, the failure its cause",
  async (_name, _failing, member, run, failure, message) => {
    const { stub } = failing(member, [new UnsupportedFieldsError("stub", REFUSED), failure]);

    const thrown = run(stub, WHOLE);
    await expect(thrown).rejects.toBeInstanceOf(WriteAfterDropError);
    await expect(thrown).rejects.toMatchObject({ dropped: REFUSED, cause: failure, message });
  },
);

// The drop before a later failure rides on the error itself, as WriteAfterDropError carries its own: an Error takes it
// once and keeps the first list, a WriteAfterDropError keeps the list it has, and a value that is no Error, or an
// empty drop, passes as given; `droppedBefore` reads the list back, none where there is none.
test("withDropped puts the dropped fields on an error once and leaves one carrying its own, a non-error, or an empty drop as given", () => {
  const dropped = [{ path: "agent.model", why: "planted" }];
  const again = [{ path: "agent.version", why: "again" }];
  const plain = new Error("the turn failed");

  expect(withDropped(plain, dropped)).toBe(plain);
  expect(droppedBefore(withDropped(plain, again))).toEqual(dropped);
  expect(
    droppedBefore(withDropped(new WriteAfterDropError(dropped, plain, "failed"), again)),
  ).toEqual(dropped);
  expect(withDropped("text", dropped)).toBe("text");
  expect(droppedBefore(withDropped(new Error("none"), []))).toEqual([]);
  expect(droppedBefore("text")).toEqual([]);
});

// A store holds one session, the root trajectory's: the session record naming it is the one whose fields are
// judged (the uncarried ones by path unless the caller's store carries them, an empty extensions map by the rule
// every own record has), wherever it sits; every other record goes whole; a child naming another session loses
// the id by path and is read in the root's session from then on, so the session's derivation counts its steps.
test("refuseDocumentRecords names every session record but the root's whole, the root's uncarried fields by path, a child's session other than the root's by its id, an empty extensions map as everywhere, and the drop takes them", () => {
  const given = inSession(twoTrajectories(), "s");
  const first: SessionRecord = {
    type: "session",
    session_id: "s",
    session: {
      title: "t",
      principal: { identifier: "p" },
      tags: ["x"],
      extensions: { "com.example": { a: 1 } },
      start_time: "2026-03-05T02:00:00.000Z",
    },
  };
  const second: SessionRecord = { type: "session", session_id: "other", session: { title: "u" } };
  const document: AtifTrajectory = { ...given, sessions: [first, second] };
  const out: UnsupportedField[] = [];
  refuseDocumentRecords(out, document);

  expect(out.map((field) => field.path)).toEqual([
    "sessions[0].session.title",
    "sessions[0].session.principal",
    "sessions[0].session.tags",
    "sessions[0].session.extensions",
    "sessions[1]",
    "extensions[0]",
    "extensions[1]",
  ]);
  const carried: UnsupportedField[] = [];
  refuseDocumentRecords(carried, document, { session: ["title"] });
  expect(carried.map((field) => field.path)).not.toContain("sessions[0].session.title");
  const empty: UnsupportedField[] = [];
  refuseDocumentRecords(empty, {
    ...given,
    sessions: [{ type: "session", session_id: "s", session: { extensions: {} } }],
  });
  expect(empty[0]).toEqual({ path: "sessions[0].session.extensions", why: EMPTY_EXTENSIONS });
  expect(
    withoutFields(
      document,
      out.map((field) => field.path),
    ).sessions,
  ).toEqual([
    { type: "session", session_id: "s", session: { start_time: "2026-03-05T02:00:00.000Z" } },
  ]);

  // The root's record is the one kept wherever it sits; a root in no session keeps none.
  const rootSecond: UnsupportedField[] = [];
  refuseDocumentRecords(rootSecond, { ...given, sessions: [second, first] });
  expect(rootSecond.map((field) => field.path).slice(0, 2)).toEqual([
    "sessions[0]",
    "sessions[1].session.title",
  ]);
  const sessionless: UnsupportedField[] = [];
  refuseDocumentRecords(sessionless, { ...twoTrajectories(), sessions: [first] });
  expect(sessionless.map((field) => field.path)[0]).toBe("sessions[0]");

  // The child is trajectories[0]; its session goes by the id's path, and the drop leaves it session-less.
  const strayChild: AtifTrajectory = {
    ...document,
    trajectories: document.trajectories.map((entry) =>
      entry.trajectory_id === "child" ? { ...entry, session_id: "other" } : entry,
    ),
  };
  const stray: UnsupportedField[] = [];
  refuseDocumentRecords(stray, strayChild);
  expect(stray.map((field) => field.path)).toContain("trajectories[0].session_id");
  const landed = withoutFields(strayChild, ["trajectories[0].session_id"]);
  expect(landed.trajectories.map((entry) => entry.session_id)).toEqual([undefined, "s"]);
  const none: UnsupportedField[] = [];
  refuseDocumentRecords(none, landed);
  expect(none.map((field) => field.path)).not.toContain("trajectories[0].session_id");

  // A child a store refuses whole before this rule runs (codex, antigravity, claude-code) is not named beneath.
  const whole: UnsupportedField[] = [{ path: "trajectories[0]", why: "a record the store drops" }];
  refuseDocumentRecords(whole, strayChild);
  expect(whole.map((field) => field.path)).not.toContain("trajectories[0].session_id");

  // The stores read every kept record in the root's session, so the session derives over the child's steps too: an
  // end at the root's last step is refused as derived, one at the child's later step passes.
  const timed = (end: string): AtifTrajectory => ({
    ...strayChild,
    sessions: [{ type: "session", session_id: "s", session: { end_time: end } }],
    trajectories: strayChild.trajectories.map((entry) => ({
      ...entry,
      steps: entry.steps.map((step) => ({
        ...step,
        start_time: "2026-03-05T02:00:00Z",
        end_time: entry.trajectory_id === "child" ? "2026-03-05T03:00:00Z" : "2026-03-05T02:00:02Z",
      })),
    })),
  });
  const early: UnsupportedField[] = [];
  refuseDocumentRecords(early, timed("2026-03-05T02:00:02Z"));
  refuseDerived(early, timed("2026-03-05T02:00:02Z"));
  expect(early.map((field) => field.path)).toEqual(
    expect.arrayContaining(["trajectories[0].session_id", "sessions[0].session.end_time"]),
  );
  const late: UnsupportedField[] = [];
  refuseDocumentRecords(late, timed("2026-03-05T03:00:00Z"));
  refuseDerived(late, timed("2026-03-05T03:00:00Z"));
  expect(late.map((field) => field.path)).not.toContain("sessions[0].session.end_time");
});

// A session record's start, end, and rollup are the file's from the trajectories that name the session, as a
// header's status and rollup are from its steps, stated here by hand: a two-step trajectory starting at 02:00:00
// and ending at 02:00:02 with one metered call gives the session that span, a rollup of two steps and one call,
// and a duration of two seconds. A time is judged by its instant, a dropped step moves the derivation, a record
// refused whole is not looked at, and a record no trajectory names derives nothing, so what it declares goes.
test("refuseDerived holds a session record's start, end, and rollup to the trajectories that name it, a time by its instant", () => {
  const steps: Step[] = [
    {
      source: "user",
      content: [{ type: "text", text: "go" }],
      start_time: "2026-03-05T02:00:00.000Z",
    },
    {
      source: "agent",
      content: [{ type: "text", text: "done" }],
      start_time: "2026-03-05T02:00:01.000Z",
      end_time: "2026-03-05T02:00:02.000Z",
      stop_reason: "completed",
      metrics: { input_tokens: 1, output_tokens: 2 },
    },
  ];
  const rollup = {
    total_steps: 2,
    total_llm_calls: 1,
    total_input_tokens: 1,
    total_output_tokens: 2,
    total_duration_ms: 2000,
  };
  const span = { start_time: "2026-03-05T02:00:00.000Z", end_time: "2026-03-05T02:00:02.000Z" };
  const record = (session: SessionRecord["session"], id = "s"): SessionRecord => ({
    type: "session",
    session_id: id,
    session,
  });
  const naming = (sessions: readonly SessionRecord[]): AtifTrajectory => ({
    meta: { schema_version: "ATIF-v2.0", document_type: "trajectories" },
    sessions,
    trajectories: [
      {
        type: "trajectory",
        session_id: "s",
        trajectory_id: "root",
        trajectory: { agent: { name: "a" } },
        steps,
      },
    ],
    extensions: [],
  });
  const paths = (document: AtifTrajectory, before: readonly string[] = []): string[] => {
    const out: UnsupportedField[] = before.map((path) => ({ path, why: "elsewhere" }));
    refuseDerived(out, document);

    return out.map((field) => field.path);
  };

  expect(paths(naming([record({ ...span, final_metrics: rollup })]))).toEqual([]);
  expect(paths(naming([record({ start_time: "2026-03-05T02:00:00+00:00" })]))).toEqual([]);
  expect(paths(naming([record({ start_time: "2026-03-05T01:59:00.000Z" })]))).toEqual([
    "sessions[0].session.start_time",
  ]);
  expect(paths(naming([record({ end_time: "2026-03-05T03:00:00.000Z" })]))).toEqual([
    "sessions[0].session.end_time",
  ]);
  expect(
    paths(naming([record({ final_metrics: { ...rollup, total_steps: 9 } })]), [
      "sessions[0].session.final_metrics.total_steps",
    ]),
  ).toEqual(["sessions[0].session.final_metrics"]);
  // The last step dropped elsewhere moves the end and the rollup; the start stands.
  expect(paths(naming([record({ ...span, final_metrics: rollup })]), ["steps[1]"])).toEqual([
    "steps[1]",
    "sessions[0].session.end_time",
    "sessions[0].session.final_metrics",
  ]);
  const two = naming([record(span), record({ start_time: "2026-03-05T02:00:00.000Z" }, "other")]);
  expect(paths(two, ["sessions[1]"])).toEqual(["sessions[1]"]);
  expect(paths(two)).toEqual(["sessions[1].session.start_time"]);
});

// A session record's fields are walked for what the store's encoding would give back changed; its own id is
// identity, which no writer's store spells, and is left alone.
test("refuseEncoding names a session record's fields by path and leaves its id alone", () => {
  const document: AtifTrajectory = {
    ...twoTrajectories(),
    sessions: [
      {
        type: "session",
        session_id: "\uD800",
        session: { title: "\uD800", tags: ["ok"], final_metrics: { total_steps: 2 ** 53 } },
      },
    ],
  };
  const out: UnsupportedField[] = [];
  refuseEncoding(out, document, { strings: "wellFormed", times: "text" });
  expect(out.map((field) => field.path)).toEqual([
    "sessions[0].session.title",
    "sessions[0].session.final_metrics.total_steps",
  ]);
  const named: UnsupportedField[] = [{ path: "sessions[0].session.title", why: "named" }];
  refuseEncoding(named, document, { strings: "wellFormed", times: "text" });
  expect(named.map((field) => field.path)).toEqual([
    "sessions[0].session.title",
    "sessions[0].session.final_metrics.total_steps",
  ]);
});

// A derive reads a file under the tree and names it where the harness has it; a home laid inside the tree is still
// the home's, as the sandbox lays the homes apart from the workspace, and a tree inside a home is still the tree.
test("claimedPath names a tree file under the workspace, a home's file inside the tree and any path outside it as they are, and the tree's files when the tree sits inside a home", () => {
  const homeInside = {
    home: "/t/home/.h",
    osHome: "/t/home",
    workspace: "/home/example/project",
    tree: "/t",
  };
  expect(claimedPath(homeInside, "/t/src/CLAUDE.md")).toBe("/home/example/project/src/CLAUDE.md");
  expect(claimedPath(homeInside, "/t/home/.h/skills/a/SKILL.md")).toBe(
    "/t/home/.h/skills/a/SKILL.md",
  );
  expect(claimedPath(homeInside, "/t/home/notes.md")).toBe("/t/home/notes.md");
  expect(claimedPath(homeInside, "/elsewhere/AGENTS.md")).toBe("/elsewhere/AGENTS.md");

  const treeInside = {
    home: "/o/.h",
    osHome: "/o",
    workspace: "/home/example/project",
    tree: "/o/proj",
  };
  expect(claimedPath(treeInside, "/o/proj/AGENTS.md")).toBe("/home/example/project/AGENTS.md");
  expect(claimedPath(treeInside, "/o/.h/config.toml")).toBe("/o/.h/config.toml");

  // The claim is named as spelled: a recorded cwd of `/bin/..` denotes `/usr` on a host whose `/bin` is a link,
  // and the harness prints it as recorded, so no normalization touches it; the tree itself is the workspace.
  const spelled = { home: "/h", osHome: "/h", workspace: "/bin/..", tree: "/usr" };
  expect(claimedPath(spelled, "/usr/CLAUDE.md")).toBe("/bin/../CLAUDE.md");
  expect(claimedPath(spelled, "/usr")).toBe("/bin/..");
  const slashed = { ...spelled, workspace: "/from/atif/" };
  expect(claimedPath(slashed, "/usr/CLAUDE.md")).toBe("/from/atif/CLAUDE.md");
});

// The inverse of claimedPath: a path spelled under the workspace's recorded spelling is read under the tree,
// whatever separator the workspace ends in and with a `..` kept as spelled, since two harnesses map settings
// entries and git metadata through it.
test("laidPath reads a workspace path under the tree by its components, the workspace itself as the tree, and any other path as it is", () => {
  const placement = { home: "/h", osHome: "/h", workspace: "/home/example/project", tree: "/t" };

  expect(laidPath(placement, "/home/example/project/docs")).toBe("/t/docs");
  expect(laidPath(placement, "/home/example/project")).toBe("/t");
  expect(laidPath(placement, "/home/example/projects/docs")).toBe("/home/example/projects/docs");
  expect(laidPath(placement, "/elsewhere/docs")).toBe("/elsewhere/docs");
  expect(
    laidPath({ ...placement, workspace: "/home/example/project/" }, "/home/example/project/docs"),
  ).toBe("/t/docs");
  const spelled = { ...placement, workspace: "/repo/link/.." };
  expect(laidPath(spelled, "/repo/link/../docs")).toBe("/t/docs");
  expect(laidPath(spelled, "/repo/docs")).toBe("/repo/docs");
  expect(laidPath({ ...placement, workspace: "/" }, "/docs")).toBe("/t/docs");
  // A session whose cwd is the OS home: the harness home's files are the home's, the rest of the home the tree's.
  const atHome = {
    home: "/home/example/.claude",
    osHome: "/home/example",
    workspace: "/home/example",
    tree: "/t",
  };
  expect(laidPath(atHome, "/home/example/.claude/skills")).toBe("/home/example/.claude/skills");
  expect(laidPath(atHome, "/home/example/docs")).toBe("/t/docs");
});

// The line `from` prints is built here from what the store said: each version but the verified one, once, in the
// store's own order (never sorted), and nothing when the store said no other or stamps none.
test("versionNotice names each other version in the store's order, and is silent with none", () => {
  const trajectory = twoTrajectories();
  const plugin = (verifiedVersion: string) => ({ ...example, verifiedVersion });

  expect(
    versionNotice(plugin("2"), { trajectory, blobs: new Map(), writtenBy: ["3", "2", "1"] }),
  ).toBe("example session written by 3, 1; this plug-in is verified at 2");
  expect(
    versionNotice(plugin("1"), { trajectory, blobs: new Map(), writtenBy: ["1"] }),
  ).toBeUndefined();
  expect(versionNotice(plugin("1"), { trajectory, blobs: new Map() })).toBeUndefined();
});
