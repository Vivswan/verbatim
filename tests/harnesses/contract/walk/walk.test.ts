// The shared walk, as case tables: the refusal walk names each unsupported field once, drops exactly the named paths,
// folds a container's reasons over its children's, and judges a derived field on the document the other drops leave;
// the encoding, the document's own records and verbatim's namespace are refused by the one rule every store calls.

import { expect, setDefaultTimeout, test } from "bun:test";
import { setInUnsafe } from "@thi.ng/paths";
import { omit } from "es-toolkit";
import { sessionOf } from "../../../../src/api/session/atif.ts";
import { UnwritableDocumentError } from "../../../../src/atif/document/model.ts";
import {
  type AtifTrajectory,
  type Extensible,
  type ExtensionRecord,
  type SessionRecord,
  type Step,
  type TrajectoryWithSteps,
  VERBATIM_EXTENSION_NAMESPACE,
} from "../../../../src/atif/document/records.ts";
import { withoutFields } from "../../../../src/harnesses/contract/walk/paths.ts";
import {
  admit,
  allRefused,
  EMPTY_EXTENSIONS,
  EMPTY_NAMESPACE,
  foldEmptied,
  heldRecord,
  judgedRecord,
  knownRecord,
  type NamespaceRecordRule,
  NON_RECORD_NAMESPACE,
  OTHER_NAMESPACE,
  RECORD_KEYS,
  type RecordKeyRule,
  refusalOf,
  refuseDerived,
  refuseDocumentRecords,
  refuseEncoding,
  refuseField,
  refuseLeaves,
  refuseReadBack,
  refuseUnwrittenNamespace,
  type StoreViewOf,
  UNSPELLED_ID,
  UNWRITTEN_NAMESPACE,
  type UnsupportedField,
  UnsupportedFieldsError,
  unrecorded,
  unspelledIds,
  withoutFolded,
  withoutRecord,
} from "../../../../src/harnesses/contract/walk/walk.ts";
import { type FieldKey, fieldPath, type JsonObject } from "../../../../src/shared/json.ts";
import { twoTrajectories } from "../../../helpers/atif/lineage.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";

setDefaultTimeout(STORE_CAP);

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

/** Every derived field `refuseDerived` names on `document`, as `path: why`, under the store view given. */
function derivedReasons(document: AtifTrajectory, viewOf?: StoreViewOf): string[] {
  const out: UnsupportedField[] = [];
  refuseDerived(out, document, viewOf);

  return out.map((field) => `${field.path}: ${field.why}`);
}

/** The reasons on the retry a refusal's way out names: `document` read in memory, hydrated before the store sees it. */
async function retried(document: AtifTrajectory, viewOf?: StoreViewOf): Promise<string[]> {
  const read = await sessionOf({ trajectory: document, blobs: new Map() });

  return derivedReasons(read.trajectory, viewOf);
}

// The derived header fields, judged by the spec's rule stated here by hand: a trajectory whose last step stopped as
// completed and reported one usage derives status completed and a rollup of two steps and one call; once the
// other refusals drop that stop reason, the derivation says running, and a declared completed goes with it. A
// writer working from the spec alone declares the status, so the refusal names the value given, the value the
// file derives, and the way out.
test("the refusal says one field in the singular, and a derived header field is judged on the document the other drops leave, naming both values of a status", async () => {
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
  const declaring = (header: Record<string, unknown>, own: Step[] = steps): AtifTrajectory => ({
    meta: { schema_version: "ATIF-v2.0", document_type: "trajectories" },
    sessions: [],
    trajectories: [
      {
        type: "trajectory",
        trajectory_id: "root",
        trajectory: { agent: { name: "a" }, ...header },
        steps: own,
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

  expect(derivedReasons(declaring({ status: "running" }))).toEqual([
    'status: "running" where the file derives "completed" from the steps; omit status or write "completed"',
  ]);
  expect(await retried(declaring({}))).toEqual([]);
  expect(derivedReasons(declaring({ final_metrics: { ...rollup, total_steps: 9 } }))).toEqual([
    "final_metrics: the file derives it from the steps, and this value differs; omit final_metrics or write the derived value",
  ]);
  // A store whose kept end state settles the status holds the declared value to that; omission is a way out only
  // where hydration fills the same, since a document hydrated before the store sees it carries the steps' status.
  const settled: StoreViewOf = () => ({ header: { status: "cancelled" } });
  expect(derivedReasons(declaring({ status: "completed" }), settled)).toEqual([
    'status: "completed" where the store\'s kept end state says "cancelled"; write "cancelled"',
  ]);
  const agreeing: StoreViewOf = () => ({ header: { status: "completed" } });
  expect(derivedReasons(declaring({ status: "failed" }), agreeing)).toEqual([
    'status: "failed" where the store\'s kept end state says "completed"; omit status or write "completed"',
  ]);
  // The store's projection of the steps can move the derivation too (a stop reason the store fills on a reply
  // that declares none), and hydration of the document's own steps would not follow it.
  const unstopped = steps.map((step) => omit(step, ["stop_reason"]));
  const projecting: StoreViewOf = () => ({ steps });
  expect(derivedReasons(declaring({ status: "failed" }, unstopped), projecting)).toEqual([
    'status: "failed" where the file derives "completed" from the steps; write "completed"',
  ]);
  expect(await retried(declaring({}, unstopped), projecting)).toEqual([
    'status: "running" where the file derives "completed" from the steps; write "completed"',
  ]);
  expect(await retried(declaring({ status: "completed" }, unstopped), projecting)).toEqual([]);
  // No step carries metrics, so the file derives no rollup, and a declared one has omission alone.
  expect(
    derivedReasons(declaring({ final_metrics: { total_steps: 1 } }, steps.slice(0, 1))),
  ).toEqual(["final_metrics: the file derives none from the steps; omit final_metrics"]);
});

/** The document with every trajectory record in session `sessionId`. */
function inSession(document: AtifTrajectory, sessionId: string): AtifTrajectory {
  return {
    ...document,
    trajectories: document.trajectories.map((entry) => ({ ...entry, session_id: sessionId })),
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

// A refusal a later pass throws by path, a provider the pass resolves and cannot, is read back to the document as
// given through what the earlier passes dropped; a first pass's throw is already on that document.
test("a refusal a later pass throws by path is spelled on the document as given", () => {
  const document: AtifTrajectory = {
    meta: { schema_version: "ATIF-v2.0", document_type: "trajectories" },
    sessions: [],
    trajectories: [
      {
        type: "trajectory",
        trajectory_id: "root",
        trajectory: { agent: { name: "a" } },
        steps: [
          { source: "system", content: [{ type: "text", text: "rules" }] },
          {
            source: "agent",
            model: { name: "probe-model" },
            content: [{ type: "text", text: "hi" }],
          },
        ],
      },
    ],
    extensions: [],
  };
  // A system step has no row; a model naming no provider is resolved once every field stands, and none lists it.
  const walk = (current: AtifTrajectory): UnsupportedField[] => {
    const steps = current.trajectories[0]?.steps ?? [];
    const named = steps.flatMap((step, index) =>
      step.source === "system" ? [{ path: `steps[${index}]`, why: "no row" }] : [],
    );
    if (named.length > 0) return named;

    const at = steps.findIndex(
      (step) => step.model?.provider === undefined && step.model !== undefined,
    );
    if (at >= 0) {
      throw new UnwritableDocumentError("no provider entry lists it", {
        harness: "example",
        path: `steps[${at}].model.provider`,
      });
    }

    return [];
  };

  let thrown: unknown;
  try {
    refusalOf("example", document, walk);
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(UnwritableDocumentError);
  expect((thrown as UnwritableDocumentError).path).toBe("steps[1].model.provider");
  expect((thrown as UnwritableDocumentError).message).toBe(
    "example cannot write steps[1].model.provider: no provider entry lists it",
  );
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
  const withStatus: AtifTrajectory = setInUnsafe(
    document,
    ["trajectories", 0, "trajectory", "status"],
    "running",
  );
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
  // The header's agent record never folds, every field of it named or not: the schema requires it of the header.
  const agentless: UnsupportedField[] = [
    { path: "agent.name", why: "a lone surrogate" },
    { path: "agent.version", why: "no field" },
    { path: "agent.model", why: "no name" },
  ];
  expect(foldEmptied(given, agentless)).toEqual(agentless);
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

// A payload under a namespace is the store's own data, written by a reader that decides what an empty list or
// record there means (a row list with no row, a block's extras with no key): the drops leave a container there
// empty, named by its children's paths, where a container outside a payload, or the payload itself, goes whole.
// The incident: a carried row list refused to its last row went whole with the record's shape around it.
test("foldEmptied leaves a container inside a namespace payload to its children's paths, and folds the payload itself and every container outside it", () => {
  const document = twoTrajectories();
  const root = document.trajectories[1] as TrajectoryWithSteps;
  const ns = JSON.stringify("com.github.vivswan.verbatim");
  const step: Step = {
    source: "agent",
    content: [
      {
        type: "text",
        text: "x",
        extensions: { "com.github.vivswan.verbatim": { extras: { n: -0 } } },
      },
    ],
    actions: [{ action_id: "c1", name: "t", arguments: { only: -0 } }],
    metrics: { input_tokens: 1, extensions: { "com.github.vivswan.verbatim": { tail: -0 } } },
    extensions: {
      "com.github.vivswan.verbatim": { record: { rows: [{ n: -0 }], meta: { k: -0 } } },
    },
  };
  const given: AtifTrajectory = {
    ...document,
    trajectories: [document.trajectories[0] as TrajectoryWithSteps, { ...root, steps: [step] }],
  };
  const inside = [
    `steps[0].extensions[${ns}].record.rows[0].n`,
    `steps[0].extensions[${ns}].record.meta.k`,
    `steps[0].content[0].extensions[${ns}].extras.n`,
  ];
  const named: UnsupportedField[] = [
    ...inside.map((path) => ({ path, why: "a negative zero" })),
    { path: `steps[0].metrics.extensions[${ns}].tail`, why: "a negative zero" },
    { path: "steps[0].actions[0].arguments.only", why: "a negative zero" },
  ];
  expect(foldEmptied(given, named)).toEqual([
    ...inside.map((path) => ({ path, why: "a negative zero" })),
    { path: "steps[0].metrics.extensions", why: "none of it would stand, so it goes whole" },
    { path: "steps[0].metrics.extensions", why: `[${ns}].tail: a negative zero` },
    { path: "steps[0].actions[0].arguments", why: "none of it would stand, so it goes whole" },
    { path: "steps[0].actions[0].arguments", why: "only: a negative zero" },
  ]);
  // The drop leaves the emptied containers inside the payload as they are, and takes the ones outside.
  const walk = (current: AtifTrajectory): UnsupportedField[] => {
    const out: UnsupportedField[] = [];
    refuseEncoding(out, current, { strings: "any", times: "text" });

    return out;
  };
  const refusal = refusalOf("example", given, walk);
  expect(refusal?.paths).toEqual([
    `steps[0].content[0].extensions[${ns}].extras.n`,
    "steps[0].actions[0].arguments",
    "steps[0].metrics.extensions",
    `steps[0].extensions[${ns}].record.rows[0].n`,
    `steps[0].extensions[${ns}].record.meta.k`,
  ]);
  const left = withoutFields(given, refusal?.paths ?? []).trajectories[1]?.steps[0];
  expect(left).toEqual({
    source: "agent",
    content: [
      { type: "text", text: "x", extensions: { "com.github.vivswan.verbatim": { extras: {} } } },
    ],
    actions: [{ action_id: "c1", name: "t" }],
    metrics: { input_tokens: 1 },
    extensions: { "com.github.vivswan.verbatim": { record: { rows: [{}], meta: {} } } },
  });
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
test("refuseDerived holds a session record's start, end, and rollup to the trajectories that name it, a time by its instant", async () => {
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
  expect(derivedReasons(naming([record({ start_time: "2026-03-05T01:59:00.000Z" })]))).toEqual([
    'sessions[0].session.start_time: "2026-03-05T01:59:00.000Z" where the file derives "2026-03-05T02:00:00.000Z" from the trajectories that name the session; omit start_time or write "2026-03-05T02:00:00.000Z"',
  ]);
  expect(derivedReasons(two)).toEqual([
    "sessions[1].session.start_time: the file derives none from the trajectories that name the session; omit start_time",
  ]);

  // A trajectory's declared end is the store's to replace (OWN_HEADER), yet hydration fills the session's end from
  // it, so a retry that omits the session's end refuses again: the way out names the value given back alone, and
  // where none is, the fill and the declared end it comes from.
  const late = "2026-03-05T02:00:03.000Z";
  const ending = (document: AtifTrajectory): AtifTrajectory =>
    setInUnsafe(document, ["trajectories", 0, "trajectory", "end_time"], late);
  expect(derivedReasons(ending(naming([record({ end_time: late })])))).toEqual([
    `sessions[0].session.end_time: "${late}" where the file derives "2026-03-05T02:00:02.000Z" from the trajectories that name the session; write "2026-03-05T02:00:02.000Z"`,
  ]);
  // The retry fills every rollup's duration from that declared end too, so those go with it; the session's end
  // written as given back passes, and the trajectory's rollup alone remains.
  const rollupWhy =
    "the file derives it from the steps, and this value differs; write the derived value";
  expect(await retried(ending(naming([record({})])))).toEqual([
    `final_metrics: ${rollupWhy}`,
    `sessions[0].session.end_time: "${late}" where the file derives "2026-03-05T02:00:02.000Z" from the trajectories that name the session; write "2026-03-05T02:00:02.000Z"`,
    "sessions[0].session.final_metrics: the file derives it from the trajectories that name the session, and this value differs; write the derived value",
  ]);
  expect(await retried(ending(naming([record({ end_time: "2026-03-05T02:00:02.000Z" })])))).toEqual(
    [`final_metrics: ${rollupWhy}`],
  );
  const untimed: Step[] = [{ source: "user", content: [{ type: "text", text: "go" }] }];
  const onlyEnd: AtifTrajectory = setInUnsafe(
    ending(naming([record({ end_time: late })])),
    ["trajectories", 0, "steps"],
    untimed,
  );
  expect(derivedReasons(onlyEnd)).toEqual([
    `sessions[0].session.end_time: the file derives none from the trajectories that name the session, while hydration fills "${late}" from a trajectory's declared end_time`,
  ]);
  expect(await retried({ ...onlyEnd, sessions: [record({})] })).toEqual([
    `sessions[0].session.end_time: the file derives none from the trajectories that name the session, while hydration fills "${late}" from a trajectory's declared end_time`,
  ]);
});

// A rollup is hydration's sum over the steps' and their actions' metrics, a session's over the native steps of the
// trajectories that name it. A step's metrics a store refuses (an input count with no output count, or a user
// step's usage) leave the file no rollup to derive, while hydration of the document as given still sums them, so
// a retry that omits the rollup refuses again; the refusal names the metrics the fill was summed from, not a
// declared rollup, since the document declared none. A session a child alone names is read in the root's session
// by the file and derives none there, while hydration fills its rollup from the child's steps.
test("a rollup hydration sums from a refused step's metrics is refused naming the metrics, for a trajectory and for a session record", async () => {
  const header = { meta: { schema_version: "ATIF-v2.0", document_type: "trajectories" } } as const;
  const metered: Step = {
    source: "user",
    content: [{ type: "text", text: "go" }],
    metrics: { input_tokens: 1, output_tokens: 2 },
  };
  const halfMetered: Step[] = [
    { source: "user", content: [{ type: "text", text: "go" }] },
    {
      source: "agent",
      content: [{ type: "text", text: "done" }],
      stop_reason: "completed",
      metrics: { input_tokens: 1 },
    },
  ];
  const session: SessionRecord = { type: "session", session_id: "s", session: {} };
  const named = (steps: Step[]): AtifTrajectory => ({
    ...header,
    sessions: [session],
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
  const refusedAfter = async (
    document: AtifTrajectory,
    before: readonly string[],
  ): Promise<string[]> => {
    const read = await sessionOf({ trajectory: document, blobs: new Map() });
    const out: UnsupportedField[] = before.map((path) => ({ path, why: "elsewhere" }));
    refuseDerived(out, read.trajectory);

    return out.slice(before.length).map((field) => `${field.path}: ${field.why}`);
  };
  const fromSteps = "from the metrics the steps and their actions carry";
  const fromNative = "from the metrics the session's native steps and their actions carry";

  const half = '{"total_steps":2,"total_llm_calls":1,"total_input_tokens":1}';
  expect(await refusedAfter(named(halfMetered), ["steps[1].metrics"])).toEqual([
    `final_metrics: the file derives none from the steps, while hydration fills ${half} ${fromSteps}`,
    `sessions[0].session.final_metrics: the file derives none from the trajectories that name the session, while hydration fills ${half} ${fromNative}`,
  ]);
  const one =
    '{"total_steps":1,"total_llm_calls":1,"total_input_tokens":1,"total_output_tokens":2}';
  expect(await refusedAfter({ ...named([metered]), sessions: [] }, ["steps[0].metrics"])).toEqual([
    `final_metrics: the file derives none from the steps, while hydration fills ${one} ${fromSteps}`,
  ]);
  expect(await refusedAfter(named([metered]), [])).toEqual([]);

  const root = named([{ source: "user", content: [{ type: "text", text: "go" }] }]);
  const childNaming: AtifTrajectory = {
    ...root,
    sessions: [session, { ...session, session_id: "other" }],
    trajectories: [
      ...root.trajectories,
      {
        type: "trajectory",
        session_id: "other",
        trajectory_id: "child",
        trajectory: { parent_trajectory_id: "root", agent: { name: "worker" } },
        steps: [metered],
      },
    ],
  };
  expect(await refusedAfter(childNaming, [])).toEqual([
    `sessions[1].session.final_metrics: the file derives none from the trajectories that name the session, while hydration fills ${one} ${fromNative}`,
  ]);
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

test("knownRecord names a record's findings in one order: the keys past the kept ones, each foreign namespace, verbatim's keys past the written ones, then each mark in the rule's order", () => {
  const at: FieldKey[] = ["trajectories", 0, "trajectory"];
  const value = {
    kept: 1,
    stray: 2,
    extensions: {
      "com.example.one": { x: 1 },
      [VERBATIM_EXTENSION_NAMESPACE]: {
        written: 1,
        extra: 2,
        harness: { name: "other", version: "1" },
        injected: { kind: "meta", beside: true },
      },
    },
  };
  const out: UnsupportedField[] = [];
  knownRecord(out, value, at, {
    kept: ["kept", "extensions"],
    noField: "no field",
    namespace: { written: ["written", "harness", "injected"], words: { key: "no key" } },
    marks: [
      {
        kind: "harness",
        name: "example",
        words: { value: "another reader's mark", key: "no mark key" },
      },
      {
        kind: "own",
        name: "injected",
        value: { kind: "meta" },
        words: { value: "another kind", key: "no key beside the kind" },
      },
    ],
  });

  const namespace = [...at, "extensions", VERBATIM_EXTENSION_NAMESPACE];
  expect(out).toEqual([
    { path: fieldPath(...at, "stray"), why: "no field" },
    { path: fieldPath(...at, "extensions", "com.example.one"), why: OTHER_NAMESPACE },
    { path: fieldPath(...namespace, "extra"), why: "no key" },
    { path: fieldPath(...namespace, "harness"), why: "another reader's mark" },
    { path: fieldPath(...namespace, "injected", "beside"), why: "no key beside the kind" },
  ]);
});

test("judgedRecord reads the record as present says and leaves the holder as strip says, a copy with the key alone removed or the holder as given; heldRecord names a refused record at the record key", () => {
  const at: FieldKey[] = ["trajectories", 0, "steps", 1];
  const holder: Extensible = {
    extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { record: { kind: "row" }, tail: true } },
  };
  const rule = { at: "record", present: "defined", strip: "none" } as const;
  const standing = judgedRecord(holder, at, {
    ...rule,
    held: (record) => ({ kind: "record", record }),
  });
  expect(standing).toEqual({ kind: "standing", holder, record: { kind: "row" } });
  expect(standing.holder).toBe(holder);

  const given = judgedRecord(holder, at, {
    ...rule,
    held: (record, keys) => ({
      kind: "fault",
      fault: `${JSON.stringify(record)} at ${fieldPath(...keys)}`,
    }),
  });
  expect(given).toEqual({
    kind: "refused",
    holder,
    fault: `{"kind":"row"} at ${fieldPath(...at)}`,
  });
  expect(given.holder).toBe(holder);

  const stripped = judgedRecord(holder, at, {
    ...rule,
    strip: "key",
    held: () => ({ kind: "fault", fault: "off shape" }),
  });
  expect(stripped.holder).toEqual({
    extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { tail: true } },
  });
  expect(holder.extensions?.[VERBATIM_EXTENSION_NAMESPACE]?.record).toEqual({ kind: "row" });
  // The key alone goes, so a record that was the payload's only key leaves the payload empty, not absent.
  const recordOnly: Extensible = {
    extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { record: { kind: "row" } } },
  };
  expect(
    judgedRecord(recordOnly, at, {
      ...rule,
      strip: "key",
      held: () => ({ kind: "fault", fault: "off shape" }),
    }).holder,
  ).toEqual({
    extensions: { [VERBATIM_EXTENSION_NAMESPACE]: {} },
  });
  expect(recordOnly.extensions?.[VERBATIM_EXTENSION_NAMESPACE]?.record).toEqual({ kind: "row" });

  const keyAlone = {
    extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { record: undefined } },
  } as unknown as Extensible;
  expect(
    judgedRecord(keyAlone, at, { ...rule, held: () => ({ kind: "fault", fault: "off shape" }) })
      .kind,
  ).toBe("absent");
  const own: RecordKeyRule = {
    ...rule,
    present: "own",
    held: () => ({ kind: "fault", fault: "off shape" }),
  };
  expect(judgedRecord(keyAlone, at, own).kind).toBe("refused");
  const bare: Extensible = { extensions: {} };
  expect(judgedRecord(bare, at, own)).toEqual({ kind: "absent", holder: bare });

  const out: UnsupportedField[] = [];
  expect(
    heldRecord(out, bare, at, { ...rule, held: () => ({ kind: "fault", fault: "off shape" }) })
      .kind,
  ).toBe("absent");
  expect(out).toEqual([]);
  expect(
    heldRecord(out, holder, at, { ...rule, held: () => ({ kind: "fault", fault: "off shape" }) })
      .kind,
  ).toBe("refused");
  expect(out).toEqual([{ path: fieldPath(...at, ...RECORD_KEYS), why: "off shape" }]);
  expect(
    heldRecord(out, holder, at, {
      ...rule,
      held: (record) => ({ kind: "record", record }),
    }),
  ).toEqual({
    kind: "standing",
    holder,
    record: { kind: "row" },
  });
  expect(out).toHaveLength(1);
});

test("withoutFolded takes the container every child of which the pass named, where the paths alone would leave it empty", () => {
  const document = twoTrajectories();
  const fields = [
    { path: fieldPath("trajectories", 0, "steps", 0, "content", 0), why: "no block" },
  ];
  const child = (left: AtifTrajectory) => (left.trajectories[0] as TrajectoryWithSteps).steps[0];

  expect(child(withoutFolded(document, fields))?.content).toBeUndefined();
  expect(
    child(
      withoutFields(
        document,
        fields.map((field) => field.path),
      ),
    )?.content,
  ).toEqual([]);
});

test("judgedRecord under the namespace rule reads the payload by the key's existence, and a refused one leaves the holder without the payload and without the map that empties, where the record key's strip leaves the payload empty", () => {
  const at: FieldKey[] = ["trajectories", 0, "steps", 2];
  const rule: NamespaceRecordRule = {
    at: "namespace",
    held: (payload) =>
      (payload as { items?: unknown[] }).items?.length === 0
        ? { kind: "fault", fault: "no item" }
        : { kind: "record", record: payload },
  };
  const alone: Extensible = { extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { items: [] } } };
  const refused = judgedRecord(alone, at, rule);
  expect(refused.kind).toBe("refused");
  expect(refused.holder.extensions).toBeUndefined();
  expect(alone.extensions?.[VERBATIM_EXTENSION_NAMESPACE]).toEqual({ items: [] });

  const beside: Extensible = {
    extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { items: [] }, "com.example.one": { x: 1 } },
  };
  expect(judgedRecord(beside, at, rule).holder).toEqual({
    extensions: { "com.example.one": { x: 1 } },
  });
  expect(beside.extensions?.[VERBATIM_EXTENSION_NAMESPACE]).toEqual({ items: [] });
  const standing: Extensible = { extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { items: [1] } } };
  expect(judgedRecord(standing, at, rule)).toEqual({
    kind: "standing",
    holder: standing,
    record: { items: [1] },
  });
  expect(judgedRecord({ extensions: {} }, at, rule).kind).toBe("absent");
  // The key's existence is the presence: an own key holding undefined is a record, judged and refused.
  const ownUndefined = {
    extensions: { [VERBATIM_EXTENSION_NAMESPACE]: undefined },
  } as unknown as Extensible;
  const undefinedRule: NamespaceRecordRule = {
    at: "namespace",
    held: (payload) =>
      payload === undefined
        ? { kind: "fault", fault: "no payload" }
        : { kind: "record", record: payload },
  };
  expect(judgedRecord(ownUndefined, at, undefinedRule)).toStrictEqual({
    kind: "refused",
    holder: { extensions: undefined },
    fault: "no payload",
  });
  // The strip on a holder with no map at all writes the key undefined too, the one shape every stripped holder has.
  const bare: Extensible & { readonly kind: string } = { kind: "row" };
  expect(unrecorded(bare)).toStrictEqual({ kind: "row", extensions: undefined });

  const out: UnsupportedField[] = [];
  heldRecord(out, alone, at, rule);
  expect(out).toEqual([
    { path: fieldPath(...at, "extensions", VERBATIM_EXTENSION_NAMESPACE), why: "no item" },
  ]);

  // The record key's strip beside it: the payload stays, emptied.
  const keyed: Extensible = {
    extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { record: { items: [] } } },
  };
  expect(
    judgedRecord(keyed, at, {
      at: "record",
      present: "defined",
      strip: "key",
      held: () => ({ kind: "fault", fault: "no item" }),
    }).holder,
  ).toEqual({ extensions: { [VERBATIM_EXTENSION_NAMESPACE]: {} } });
});

test("knownRecord's nested keys are named under their object with the holder's words, after the holder's keys and before the namespaces, and a nested value that is no object names nothing", () => {
  const at: FieldKey[] = ["trajectories", 0, "steps", 0, "content", 1];
  const part = {
    type: "image",
    source: { digest: "sha256:0", bytes: 1, extra: true },
    stray: 1,
    extensions: { "com.example.one": {} },
  };
  const out: UnsupportedField[] = [];
  knownRecord(out, part, at, {
    kept: ["type", "source", "extensions"],
    noField: "no field",
    nested: [
      { key: "source", kept: ["digest"] },
      { key: "type", kept: [] },
    ],
  });
  expect(out).toEqual([
    { path: fieldPath(...at, "stray"), why: "no field" },
    { path: fieldPath(...at, "source", "bytes"), why: "no field" },
    { path: fieldPath(...at, "source", "extra"), why: "no field" },
    { path: fieldPath(...at, "extensions", "com.example.one"), why: OTHER_NAMESPACE },
  ]);
});

test("withoutRecord refuses the payload whole at the holder's namespace, taking out what was named beneath it, and returns the holder unrecorded", () => {
  const at: FieldKey[] = ["trajectories", 0, "steps", 3];
  const step: Extensible & { readonly source: string } = {
    source: "agent",
    extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { items: [] }, "com.example.one": { x: 1 } },
  };
  const out: UnsupportedField[] = [
    { path: fieldPath(...at, "extensions", VERBATIM_EXTENSION_NAMESPACE, "items"), why: "below" },
    { path: fieldPath(...at, "source"), why: "beside" },
  ];
  const left = withoutRecord(out, step, at, "shifted");
  expect(left).toEqual({ source: "agent", extensions: { "com.example.one": { x: 1 } } });
  expect(out).toEqual([
    { path: fieldPath(...at, "source"), why: "beside" },
    { path: fieldPath(...at, "extensions", VERBATIM_EXTENSION_NAMESPACE), why: "shifted" },
  ]);
});

test("a namespace rule carries no strip, and a refused holder keeps its type under the record key rule with strip none, promises no record under strip key, and no payload under the namespace rule", () => {
  const at: FieldKey[] = ["trajectories", 0, "steps", 0];
  const typed = { extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { record: { items: [1] } } } };
  const withStrip = {
    at: "namespace",
    strip: "none",
    held: () => ({ kind: "fault" as const, fault: "refused" }),
  } as const;
  // @ts-expect-error a namespace rule with a strip is no RetainedRule, so Left never reads it as the holder as given
  expect(judgedRecord(typed, at, withStrip).kind).toBe("refused");

  const namespaced = judgedRecord(typed, at, {
    at: "namespace",
    held: () => ({ kind: "fault", fault: "refused" }),
  });
  if (namespaced.kind !== "refused") throw new Error("the namespace rule refused");
  // @ts-expect-error the holder a namespace rule leaves promises no payload
  expect(namespaced.holder.extensions?.[VERBATIM_EXTENSION_NAMESPACE]?.record).toBeUndefined();

  const kept = judgedRecord(typed, at, {
    at: "record",
    present: "own",
    strip: "none",
    held: () => ({ kind: "fault", fault: "refused" }),
  });
  if (kept.kind !== "refused") throw new Error("the record key rule refused");
  expect(kept.holder.extensions[VERBATIM_EXTENSION_NAMESPACE].record.items).toEqual([1]);

  const stripped = judgedRecord(typed, at, {
    at: "record",
    present: "own",
    strip: "key",
    held: () => ({ kind: "fault", fault: "refused" }),
  });
  if (stripped.kind !== "refused") throw new Error("the record key rule refused");
  // @ts-expect-error the holder strip key leaves promises no record under the namespace, which the strip took
  expect(stripped.holder.extensions[VERBATIM_EXTENSION_NAMESPACE].record).toBeUndefined();
});

test("refuseReadBack names a field with the word it would read back as, typed beside the sentence, and foldEmptied carries the word on the field's own reason and not on one lifted under a container", () => {
  const document = twoTrajectories();
  const out: UnsupportedField[] = [];
  refuseReadBack(
    out,
    ["trajectories", 0, "steps", 0, "stop_reason"],
    "tools",
    (word) => `would read back as ${word}`,
  );
  refuseField(out, ["trajectories", 0, "steps", 1], "no step");
  expect(out[0]).toStrictEqual({
    path: fieldPath("trajectories", 0, "steps", 0, "stop_reason"),
    why: "would read back as tools",
    readsBackAs: "tools",
  });
  expect(out[1]).toStrictEqual({ path: fieldPath("trajectories", 0, "steps", 1), why: "no step" });
  expect(
    foldEmptied(document, out).find((field) => field.path.endsWith("stop_reason"))?.readsBackAs,
  ).toBe("tools");

  // A step's only part named with the word: the content list goes whole and the part's reason lifts under it, the
  // word staying with the part's own reason, never on the lifted one.
  const root = document.trajectories[1] as TrajectoryWithSteps;
  const step: Step = { source: "agent", content: [{ type: "data", data: { k: "v" } }] };
  const given: AtifTrajectory = {
    ...document,
    trajectories: [document.trajectories[0] as TrajectoryWithSteps, { ...root, steps: [step] }],
  };
  const lifted = foldEmptied(given, [
    { path: "steps[0].content[0]", why: "would read back as text", readsBackAs: "text" },
  ]);
  expect(lifted.map((field) => field.path)).toEqual(["steps[0].content", "steps[0].content"]);
  expect(lifted.some((field) => field.readsBackAs !== undefined)).toBe(false);
  // The container named with a word of its own beside the lifted child: its own reason keeps its word, the
  // lifted one carries none.
  const both = foldEmptied(given, [
    { path: "steps[0].content", why: "would read back as blocks", readsBackAs: "blocks" },
    { path: "steps[0].content[0]", why: "would read back as text", readsBackAs: "text" },
  ]);
  expect(both.map((field) => [field.path, field.readsBackAs])).toEqual([
    ["steps[0].content", "blocks"],
    ["steps[0].content", undefined],
  ]);
});

test("the read-back word survives the error's one entry per path where every word given agrees, goes where two disagree, and reaches refusalOf's fields", () => {
  const same = new UnsupportedFieldsError("example", [
    { path: "steps[0].stop_reason", why: "would read back as tools", readsBackAs: "tools" },
    { path: "steps[0].stop_reason", why: "only a response row holds it" },
    { path: "steps[0].stop_reason", why: "the table's word is tools", readsBackAs: "tools" },
  ]);
  expect(same.fields).toStrictEqual([
    {
      path: "steps[0].stop_reason",
      why: "would read back as tools; only a response row holds it; the table's word is tools",
      readsBackAs: "tools",
    },
  ]);
  const apart = new UnsupportedFieldsError("example", [
    { path: "steps[0].stop_reason", why: "as tools", readsBackAs: "tools" },
    { path: "steps[0].stop_reason", why: "as completed", readsBackAs: "completed" },
  ]);
  expect(apart.fields).toStrictEqual([
    { path: "steps[0].stop_reason", why: "as tools; as completed" },
  ]);

  const document = setInUnsafe(
    twoTrajectories(),
    ["trajectories", 0, "steps", 0, "stop_reason"],
    "end_turn",
  ) as AtifTrajectory;
  const walk = (left: AtifTrajectory) =>
    (left.trajectories[0] as TrajectoryWithSteps).steps[0]?.stop_reason === undefined
      ? []
      : [
          {
            path: fieldPath("trajectories", 0, "steps", 0, "stop_reason"),
            why: "would read back as tools",
            readsBackAs: "tools",
          },
        ];
  expect(refusalOf("example", document, walk)?.fields).toStrictEqual([
    {
      path: fieldPath("trajectories", 0, "steps", 0, "stop_reason"),
      why: "would read back as tools",
      readsBackAs: "tools",
    },
  ]);
});

// The reduced pass settles nothing, so whatever a writer's own rule would throw on the reduced document never
// stands in the refusal's way; a walk that names nothing settles its one pass.
test("admit runs the pass to the fixed point: a first pass that names a field is followed by one on the reduced document, which settles nothing, before the refusal is thrown; a walk that names nothing settles and returns its one pass's value", () => {
  const document = twoTrajectories();
  const seen: number[] = [];
  const settled: number[] = [];
  const childSteps = (left: AtifTrajectory) =>
    (left.trajectories[0] as TrajectoryWithSteps).steps.length;
  const pass = (left: AtifTrajectory) => {
    const steps = childSteps(left);
    seen.push(steps);

    return {
      fields:
        steps === 1 ? [{ path: fieldPath("trajectories", 0, "steps", 0), why: "no step" }] : [],
      settle: () => {
        settled.push(steps);

        return steps;
      },
    };
  };

  expect(() => admit("example", document, pass)).toThrow(UnsupportedFieldsError);
  expect(seen).toEqual([1, 0]);
  expect(settled).toEqual([]);
  expect(
    admit("example", withoutFields(document, [fieldPath("trajectories", 0, "steps", 0)]), pass),
  ).toBe(0);
  expect(settled).toEqual([0]);
});
