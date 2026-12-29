// The identity walk's contracts, which nothing else holds: it keeps opaque exactly the payloads the ATIF schema types
// as free JSON, read by position, so no identity-named key inside a tool's data is ever taken while an identity
// field of a typed record is, at every depth, a modification keyed like an opaque or an identity field included;
// and the comparison built on it sees a field added as much as one dropped.
import { expect, test } from "bun:test";
import { sha256Urn } from "../../../src/atif/document/blobs.ts";
import {
  ATIF_SCHEMA_VERSION,
  type AtifTrajectory,
  type Step,
  VERBATIM_EXTENSION_NAMESPACE,
} from "../../../src/atif/document/records.ts";
import { hydrate } from "../../../src/atif/v2/hydrate.ts";
import { isJsonObject, type JsonObject } from "../../../src/shared/json.ts";
import {
  contentDiff,
  DURATION_FIELDS,
  IDENTITY_FIELDS,
  readBackDefects,
  withoutIdentity,
} from "./atif.ts";

// A namespace that is not verbatim's, whose payloads stay.
const OTHER = "com.example.other";

// The one timestamp every timed record carries.
const AT = "2026-01-02T10:00:00Z";

// One record of every kind that owns identity or extensions, beside opaque payloads spelling identity names.
const DOCUMENT: AtifTrajectory = {
  meta: {
    schema_version: ATIF_SCHEMA_VERSION,
    document_type: "trajectories",
    create_time: AT,
    extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { store: "x" }, [OTHER]: { kept: true } },
  },
  sessions: [{ type: "session", session_id: "ses-1", session: { start_time: AT } }],
  trajectories: [
    {
      type: "trajectory",
      session_id: "ses-1",
      trajectory_id: "traj-1",
      trajectory: {
        status: "running",
        final_metrics: { total_steps: 1, total_duration_ms: 5 },
        start_time: AT,
        end_time: AT,
        parent_trajectory_id: "parent",
        parent_event_id: "parent-event",
        ancestor_trajectory_ids: ["parent"],
        child_trajectory_ids: ["child"],
        parent_step_id: 1,
        first_step_id: 1,
        agent: {
          name: "agent",
          model: {
            name: "model",
            parameters: { start_time: "kept" },
            extensions: { [VERBATIM_EXTENSION_NAMESPACE]: {} },
          },
          extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { id: 1 } },
        },
        environments: [
          { cwd: "/w", vcs: { branch: "b", extensions: { [VERBATIM_EXTENSION_NAMESPACE]: {} } } },
        ],
        extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { harness: {} } },
        modified_fields: {
          notes: {
            truncation: { original_bytes: 9, extensions: { [VERBATIM_EXTENSION_NAMESPACE]: {} } },
          },
          arguments: {
            redactions: [
              { strategy: "mask", extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { n: 1 } } },
            ],
          },
          start_time: { truncation: { original_bytes: 3 } },
        },
      },
      steps: [
        {
          source: "agent",
          start_time: AT,
          end_time: AT,
          event_ids: ["e1"],
          original_trajectory_id: "origin",
          compaction: {
            trigger: "auto",
            summary: "s",
            event_id_start: "e0",
            event_id_end: "e9",
            step_id_start: 1,
            step_id_end: 9,
            compaction_trajectory_id: "compaction",
          },
          content: [
            {
              type: "text",
              text: "t",
              modified_fields: {
                text: {
                  truncation: { extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { seq: 1 } } },
                },
              },
            },
            { type: "data", data: { start_time: "kept", session_id: "kept" } },
            {
              type: "action",
              action_id: "call-1",
              extensions: { [VERBATIM_EXTENSION_NAMESPACE]: {} },
            },
          ],
          actions: [
            {
              action_id: "call-1",
              name: "spawn",
              arguments: { session_id: "kept" },
              start_time: AT,
              end_time: AT,
              event_ids: ["e2"],
              approval: { decision: "approved", authority: "user", decision_time: AT },
              canonical: {
                type: "multi",
                multi: {
                  actions: [
                    {
                      type: "subagent",
                      subagent: { trajectory_id: "child", agent_name: "researcher" },
                      extensions: { [VERBATIM_EXTENSION_NAMESPACE]: {} },
                    },
                  ],
                },
              },
              output: [
                {
                  type: "text",
                  text: "o",
                  extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { id: 1 }, [OTHER]: { kept: 1 } },
                },
              ],
              metrics: { input_tokens: 1, extensions: { [VERBATIM_EXTENSION_NAMESPACE]: {} } },
            },
            // A canonical action's own free JSON, which no field name marks as a payload.
            {
              action_id: "call-2",
              name: "fetch",
              canonical: {
                type: "web_fetch",
                web_fetch: { url: "https://example.com/", headers: { session_id: "kept" } },
              },
            },
            // A canonical record is a typed record, not a payload: its identity comes off like any other's.
            {
              action_id: "call-3",
              name: "send",
              canonical: {
                type: "message_send",
                message_send: { sender: { name: "worker", trajectory_id: "peer" }, message: "hi" },
              },
            },
          ],
          extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { record: {} } },
        },
      ],
    },
  ],
  extensions: [
    {
      type: "extension",
      trajectory_id: "traj-1",
      extension: { namespace: VERBATIM_EXTENSION_NAMESPACE, data: { rollout: 1 } },
    },
    {
      type: "extension",
      session_id: "ses-1",
      extension: { namespace: OTHER, data: { trajectory_id: "kept" } },
    },
  ],
};

// The same document with the identity off and the opaque payloads as they were.
const CONTENT = {
  meta: {
    schema_version: ATIF_SCHEMA_VERSION,
    document_type: "trajectories",
    extensions: { [OTHER]: { kept: true } },
  },
  trajectories: [
    {
      type: "trajectory",
      trajectory: {
        status: "running",
        final_metrics: { total_steps: 1 },
        agent: { model: { name: "model", parameters: { start_time: "kept" } } },
        environments: [{ cwd: "/w", vcs: { branch: "b" } }],
        modified_fields: {
          notes: { truncation: { original_bytes: 9 } },
          arguments: { redactions: [{ strategy: "mask" }] },
          start_time: { truncation: { original_bytes: 3 } },
        },
      },
      steps: [
        {
          source: "agent",
          compaction: { trigger: "auto", summary: "s" },
          content: [
            { type: "text", text: "t", modified_fields: { text: { truncation: {} } } },
            { type: "data", data: { start_time: "kept", session_id: "kept" } },
            { type: "action", action_id: "call-1" },
          ],
          actions: [
            {
              action_id: "call-1",
              name: "spawn",
              arguments: { session_id: "kept" },
              approval: { decision: "approved", authority: "user" },
              canonical: {
                type: "multi",
                multi: { actions: [{ type: "subagent", subagent: { agent_name: "researcher" } }] },
              },
              output: [{ type: "text", text: "o", extensions: { [OTHER]: { kept: 1 } } }],
              metrics: { input_tokens: 1 },
            },
            {
              action_id: "call-2",
              name: "fetch",
              canonical: {
                type: "web_fetch",
                web_fetch: { url: "https://example.com/", headers: { session_id: "kept" } },
              },
            },
            {
              action_id: "call-3",
              name: "send",
              canonical: {
                type: "message_send",
                message_send: { sender: { name: "worker" }, message: "hi" },
              },
            },
          ],
        },
      ],
    },
  ],
  extensions: [
    { type: "extension", extension: { namespace: OTHER, data: { trajectory_id: "kept" } } },
  ],
};

test("identity comes off every record that owns it, at every depth, and the content and the opaque payloads stay", () => {
  expect(withoutIdentity(DOCUMENT)).toEqual(CONTENT);
});

// A map's key is any string the document spells, `__proto__` included; a key assigned onto a plain object would
// set its prototype instead and vanish from every comparison.
test("a modification named __proto__ is a key like any other, kept with its record", () => {
  const [entry] = DOCUMENT.trajectories;
  if (entry === undefined) throw new Error("the covering document has no trajectory");

  // Parsed, so the key is the record's own; an object literal's `__proto__` would set its prototype.
  const given: AtifTrajectory = {
    ...DOCUMENT,
    trajectories: [
      {
        ...entry,
        trajectory: {
          ...entry.trajectory,
          modified_fields: JSON.parse('{"__proto__":{"truncation":{"original_bytes":9}}}'),
        },
      },
    ],
  };
  const cleaned = withoutIdentity(given) as {
    trajectories: { trajectory: { modified_fields: JsonObject } }[];
  };
  const map = cleaned.trajectories[0]?.trajectory.modified_fields ?? {};
  expect(Object.hasOwn(map, "__proto__")).toBe(true);
  expect(Object.getOwnPropertyDescriptor(map, "__proto__")?.value).toEqual({
    truncation: { original_bytes: 9 },
  });
});

test("the content comparison sees a field the read side added, and nothing between a document and itself", () => {
  const [entry] = DOCUMENT.trajectories;
  if (entry === undefined) throw new Error("the document has no trajectory");
  const withNote: AtifTrajectory = {
    ...DOCUMENT,
    trajectories: [{ ...entry, trajectory: { ...entry.trajectory, notes: "added on the way" } }],
  };

  expect(contentDiff(DOCUMENT, DOCUMENT)).toEqual([]);
  expect(
    contentDiff(DOCUMENT, withNote).map((leaf) => [leaf.path, leaf.before, leaf.after]),
  ).toEqual([["trajectories[0].trajectory.notes", undefined, "added on the way"]]);
});

// Every key the document spells, at any depth, so the covering document is held to the identity set it covers.
function keysOf(value: unknown, out: Set<string> = new Set()): Set<string> {
  if (Array.isArray(value)) for (const item of value) keysOf(item, out);
  if (isJsonObject(value)) {
    for (const [key, inner] of Object.entries(value)) {
      out.add(key);
      keysOf(inner, out);
    }
  }

  return out;
}

test("the covering document carries every identity and duration field the walk sets aside", () => {
  const spelled = keysOf(DOCUMENT);

  expect([...IDENTITY_FIELDS, ...DURATION_FIELDS].filter((field) => !spelled.has(field))).toEqual(
    [],
  );
});

// Containment: a reading may add a field under a key the harness's GAPS row names as the store's own and nothing
// else; the agent's name and version are the harness's; a data URL is compared as the blob it is read into.
test("a reading contains the given document: an addition passes under an own key alone, the agent's identity is the store's, and a data URL is its digest", () => {
  const [entry] = DOCUMENT.trajectories;
  if (entry === undefined) throw new Error("the covering document has no trajectory");

  const back: AtifTrajectory = {
    ...DOCUMENT,
    trajectories: [
      {
        ...entry,
        trajectory: {
          ...entry.trajectory,
          title: "added by the store",
          agent: { ...entry.trajectory.agent, name: "the-harness", version: "9" },
        },
      },
    ],
  };
  expect(readBackDefects(DOCUMENT, back, new Set(["trajectory.title"]))).toEqual([]);
  expect(
    readBackDefects(DOCUMENT, back, new Set()).map((leaf) => [leaf.path, leaf.before, leaf.after]),
  ).toEqual([["trajectories[0].trajectory.title", undefined, "added by the store"]]);
  // Controls: an own key lets its own addition through and nothing else; an addition under an own key already
  // present, one inside an opaque payload, and a changed value are defects, however the own set spells them.
  const { environments: _covering, ...bare } = entry.trajectory;
  const withHeader = (header: Record<string, unknown>): AtifTrajectory => ({
    ...DOCUMENT,
    trajectories: [{ ...entry, trajectory: { ...bare, ...header } }],
  });
  const paths = (given: AtifTrajectory, read: AtifTrajectory, own: string[]) =>
    readBackDefects(given, read, new Set(own)).map((leaf) => leaf.path);
  const environments = [{ cwd: "/work" }];
  expect(paths(withHeader({}), withHeader({ environments }), ["trajectory.environments"])).toEqual(
    [],
  );
  expect(
    paths(withHeader({}), withHeader({ environments }), ["trajectory.environment.cwd"]),
  ).toEqual(["trajectories[0].trajectory.environments"]);
  expect(
    paths(withHeader({ environments }), withHeader({ environments: [{ cwd: "/work", os: "x" }] }), [
      "trajectory.environments",
    ]),
  ).toEqual(["trajectories[0].trajectory.environments[0].os"]);
  expect(
    paths(withHeader({ environments }), withHeader({ environments: [{ cwd: "/elsewhere" }] }), [
      "trajectory.environments",
      "trajectory.environment.cwd",
    ]),
  ).toEqual(["trajectories[0].trajectory.environments[0].cwd"]);
  // An own name is scoped to its record: a step's model is the store's, an action's is not; a map by name takes
  // no own addition.
  const withStep = (step: Record<string, unknown>): AtifTrajectory => ({
    ...DOCUMENT,
    trajectories: [{ ...entry, steps: [step as never, ...entry.steps] }],
  });
  const call = { action_id: "call_1", name: "read" };
  expect(
    paths(
      withStep({ source: "agent", actions: [call] }),
      withStep({ source: "agent", actions: [call], model: { name: "m" } }),
      ["step.model"],
    ),
  ).toEqual([]);
  expect(
    paths(
      withStep({ source: "agent", actions: [call] }),
      withStep({ source: "agent", actions: [{ ...call, model: { name: "m" } }] }),
      ["step.model"],
    ),
  ).toEqual(["trajectories[0].steps[0].actions[0].model"]);
  // A record added whole is own when the rows name every field under it, as a row naming `step.model.name` covers
  // a `model` the store fills; a field under it the rows do not name, or a record with no field, is a defect at
  // the record.
  const filled = (model: Record<string, unknown>) =>
    paths(
      withStep({ source: "agent", actions: [call] }),
      withStep({ source: "agent", actions: [call], model }),
      ["step.model.name"],
    );
  expect(filled({ name: "m" })).toEqual([]);
  expect(filled({ name: "m", provider: "p" })).toEqual(["trajectories[0].steps[0].model"]);
  expect(filled({})).toEqual(["trajectories[0].steps[0].model"]);
  expect(
    paths(
      withStep({ source: "user" }),
      withStep({ source: "user", extensions: { "com.example": { model: "m" } } }),
      ["extension.com", "com.example.model"],
    ),
  ).toEqual(["trajectories[0].steps[0].extensions"]);
  expect(
    paths(
      withStep({ source: "user", extensions: { "com.example": {} } }),
      withStep({ source: "user", extensions: { "com.example": { model: "m" } } }),
      ["com.example.model", "extension.model", "step.model", "step.extensions.com.example.model"],
    ),
  ).toEqual(["trajectories[0].steps[0].extensions.com.example.model"]);
  // A namespace added to the map is an addition inside it, however exactly the own set spells it.
  expect(
    paths(
      withStep({ source: "user", extensions: { "com.example": {} } }),
      withStep({ source: "user", extensions: { "com.example": {}, "com.example.other": {} } }),
      ["step.extensions.com.example.other"],
    ),
  ).toEqual(["trajectories[0].steps[0].extensions.com.example.other"]);
  // A map by field name takes no own addition either, however exactly the own set spells the key.
  const modified = { notes: { truncation: { original_bytes: 1 } } };
  expect(
    paths(
      withHeader({ modified_fields: modified }),
      withHeader({
        modified_fields: { ...modified, title: { truncation: { original_bytes: 2 } } },
      }),
      ["trajectory.modified_fields", "trajectory.modified_fields.title"],
    ),
  ).toEqual(["trajectories[0].trajectory.modified_fields.title"]);
  // A usage the store adds on a response that named none moves the rollup the layer derives: the own addition is
  // taken into the given before both are derived, so the rollup agrees.
  const { final_metrics: _rollup, status: _status, ...plain } = bare;
  const uncounted: AtifTrajectory = {
    ...DOCUMENT,
    trajectories: [
      {
        ...entry,
        trajectory: { ...plain, agent: { name: "a" } },
        steps: [
          { source: "user", content: [{ type: "text", text: "go" }] },
          { source: "agent", content: [{ type: "text", text: "done" }], stop_reason: "completed" },
        ],
      },
    ],
  };
  const counted: AtifTrajectory = {
    ...uncounted,
    trajectories: [
      {
        ...(uncounted.trajectories[0] as (typeof uncounted.trajectories)[number]),
        steps: [
          { source: "user", content: [{ type: "text", text: "go" }] },
          {
            source: "agent",
            content: [{ type: "text", text: "done" }],
            stop_reason: "completed",
            metrics: { input_tokens: 0, output_tokens: 0 },
          },
        ],
      },
    ],
  };
  // The reading comes derived, as the tier reads it back.
  expect(paths(uncounted, hydrate(counted), ["step.metrics"])).toEqual([]);
  expect(paths(uncounted, hydrate(counted), [])).toContain("trajectories[0].steps[1].metrics");
  const first = (document: AtifTrajectory) =>
    document.trajectories[0] as (typeof document.trajectories)[number];
  const withRollup = (
    document: AtifTrajectory,
    rollup: Record<string, unknown>,
  ): AtifTrajectory => ({
    ...document,
    trajectories: [
      {
        ...first(document),
        trajectory: {
          ...first(document).trajectory,
          final_metrics: rollup,
        } as (typeof document.trajectories)[number]["trajectory"],
      },
      ...document.trajectories.slice(1),
    ],
  });
  // A reading that keeps the producer's cost-only rollup beside an own usage is contained: no total the producer
  // never declared is expected. One that drops it and derives its own lost the cost and the extension and added
  // totals of its own; one that declares totals the given's steps never derived is held to the producer's.
  const costedRollup = { total_cost_usd: 0.42, extensions: { "com.example": { x: 1 } } };
  expect(
    paths(withRollup(uncounted, costedRollup), hydrate(withRollup(counted, costedRollup)), [
      "step.metrics",
    ]),
  ).toEqual([]);
  expect(paths(withRollup(uncounted, costedRollup), hydrate(counted), ["step.metrics"])).toEqual([
    "trajectories[0].trajectory.final_metrics.extensions",
    "trajectories[0].trajectory.final_metrics.total_cost_usd",
    "trajectories[0].trajectory.final_metrics.total_input_tokens",
    "trajectories[0].trajectory.final_metrics.total_llm_calls",
    "trajectories[0].trajectory.final_metrics.total_output_tokens",
    "trajectories[0].trajectory.final_metrics.total_steps",
  ]);
  const producers = {
    ...costedRollup,
    total_steps: 2,
    total_llm_calls: 1,
    total_input_tokens: 999,
    total_output_tokens: 50,
  };
  expect(paths(withRollup(uncounted, producers), hydrate(counted), ["step.metrics"])).toEqual([
    "trajectories[0].trajectory.final_metrics.extensions",
    "trajectories[0].trajectory.final_metrics.total_cost_usd",
    "trajectories[0].trajectory.final_metrics.total_input_tokens",
    "trajectories[0].trajectory.final_metrics.total_output_tokens",
  ]);
  // A given already derived (as the tier hands it over) carries totals the own usage moves: those follow the
  // steps; a duration, which counts from identity, is no part of the equality that lets them.
  const metered: Step = {
    source: "agent",
    content: [{ type: "text", text: "first" }],
    metrics: { input_tokens: 10, output_tokens: 5 },
  };
  const unmetered: Step = {
    source: "agent",
    content: [{ type: "text", text: "done" }],
    stop_reason: "completed",
  };
  const withSteps = (document: AtifTrajectory, steps: Step[]): AtifTrajectory => ({
    ...document,
    trajectories: [{ ...first(document), steps }, ...document.trajectories.slice(1)],
  });
  const partly = withSteps(uncounted, [metered, unmetered]);
  const fully = withSteps(uncounted, [
    metered,
    { ...unmetered, metrics: { input_tokens: 1, output_tokens: 1 } },
  ]);
  expect(paths(hydrate(partly), hydrate(fully), ["step.metrics"])).toEqual([]);
  expect(paths(hydrate(partly), hydrate(fully), [])).toContain("trajectories[0].steps[1].metrics");
  // An own usage that brings a count the given's derivation lacked (a cache read) brings its total too.
  const cached = withSteps(uncounted, [
    metered,
    { ...unmetered, metrics: { input_tokens: 1, output_tokens: 1, cache_read_tokens: 3 } },
  ]);
  expect(paths(hydrate(partly), hydrate(cached), ["step.metrics"])).toEqual([]);
  const { total_duration_ms: _duration, ...timeless } =
    first(hydrate(partly)).trajectory.final_metrics ?? {};
  expect(paths(withRollup(hydrate(partly), timeless), hydrate(fully), ["step.metrics"])).toEqual(
    [],
  );
  // Controls: a reading that changed the status or an explicit rollup total is a defect; only the given's
  // rollup is derived afresh, never the reading's.
  const derived = hydrate(partly);
  const header = first(derived).trajectory;
  const declared = (changes: Record<string, unknown>): AtifTrajectory => ({
    ...derived,
    trajectories: [
      { ...first(derived), trajectory: { ...header, ...changes } as typeof header & object },
    ],
  });
  expect(paths(derived, declared({ status: "running" }), [])).toEqual([
    "trajectories[0].trajectory.status",
  ]);
  // A given that declares what its steps do not derive is held to its declaration: the reading's derived values
  // are a change; a declared cost or an extension the reading dropped is a drop; a changed reading is a change.
  const declaring = declared({
    status: "failed",
    final_metrics: { ...(header.final_metrics ?? {}), total_input_tokens: 999 },
  });
  expect(paths(declaring, derived, [])).toEqual([
    "trajectories[0].trajectory.final_metrics.total_input_tokens",
    "trajectories[0].trajectory.status",
  ]);
  const costed = declared({
    final_metrics: {
      ...(header.final_metrics ?? {}),
      total_cost_usd: 0.42,
      extensions: { "com.example": { x: 1 } },
    },
  });
  expect(paths(costed, derived, [])).toEqual([
    "trajectories[0].trajectory.final_metrics.extensions",
    "trajectories[0].trajectory.final_metrics.total_cost_usd",
  ]);
  expect(
    paths(
      derived,
      declared({
        status: "failed",
        final_metrics: { total_steps: 99, total_cost_usd: 99, extensions: { "com.example": {} } },
      }),
      [],
    ),
  ).toEqual([
    "trajectories[0].trajectory.final_metrics.extensions",
    "trajectories[0].trajectory.final_metrics.total_cost_usd",
    "trajectories[0].trajectory.final_metrics.total_input_tokens",
    "trajectories[0].trajectory.final_metrics.total_llm_calls",
    "trajectories[0].trajectory.final_metrics.total_output_tokens",
    "trajectories[0].trajectory.final_metrics.total_steps",
    "trajectories[0].trajectory.status",
  ]);
  // A subagent's rollup follows its own usage alone: one side moves, the other stands.
  const child = (steps: Step[]): AtifTrajectory["trajectories"][number] => ({
    type: "trajectory",
    trajectory_id: "child",
    trajectory: {
      agent: { name: "worker" },
      parent_trajectory_id: entry.trajectory_id,
      parent_reason: "subagent",
    },
    steps,
  });
  const parentOf = (document: AtifTrajectory, steps: Step[]): AtifTrajectory => ({
    ...document,
    trajectories: [...document.trajectories, child(steps)],
  });
  const childMoves = [
    hydrate(parentOf(uncounted, [metered, unmetered])),
    hydrate(
      parentOf(uncounted, [
        metered,
        { ...unmetered, metrics: { input_tokens: 1, output_tokens: 1 } },
      ]),
    ),
  ] as const;
  expect(paths(childMoves[0], childMoves[1], ["step.metrics"])).toEqual([]);
  const childDefects = paths(childMoves[0], childMoves[1], []);
  expect(childDefects).toContain("trajectories[1].steps[1].metrics");
  expect(childDefects.every((path) => path.startsWith("trajectories[1]"))).toBe(true);
  const rootMoves = [
    hydrate(parentOf(uncounted, [metered, unmetered])),
    hydrate(parentOf(counted, [metered, unmetered])),
  ] as const;
  expect(paths(rootMoves[0], rootMoves[1], ["step.metrics"])).toEqual([]);
  const rootDefects = paths(rootMoves[0], rootMoves[1], []);
  expect(rootDefects).toContain("trajectories[0].steps[1].metrics");
  expect(rootDefects.every((path) => path.startsWith("trajectories[0]"))).toBe(true);
  // An own name is scoped by the whole record path: a step's metrics id is not an action's.
  const respond = (metrics: Record<string, unknown>, action: Record<string, unknown>) =>
    withStep({
      source: "agent",
      content: [{ type: "text", text: "x" }],
      metrics,
      actions: [{ ...call, ...action }],
    });
  const base = respond({ input_tokens: 1, output_tokens: 1 }, { metrics: { input_tokens: 1 } });
  expect(
    paths(
      base,
      respond(
        { input_tokens: 1, output_tokens: 1, response_id: "r1" },
        { metrics: { input_tokens: 1 } },
      ),
      ["step.metrics.response_id"],
    ),
  ).toEqual([]);
  expect(
    paths(
      base,
      respond(
        { input_tokens: 1, output_tokens: 1 },
        { metrics: { input_tokens: 1, response_id: "r1" } },
      ),
      ["step.metrics.response_id"],
    ),
  ).toEqual(["trajectories[0].steps[0].actions[0].metrics.response_id"]);
  const opaque = (data: JsonObject): AtifTrajectory => ({
    ...DOCUMENT,
    trajectories: [
      { ...entry, steps: [{ source: "user", content: [{ type: "data", data }] }, ...entry.steps] },
    ],
  });
  expect(
    paths(opaque({ k: 1 }), opaque({ k: 1, title: "x" }), ["data.title", "step.part.data.title"]),
  ).toEqual(["trajectories[0].steps[0].content[0].data.title"]);

  const dot = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
  const given = withImage({
    uri: `data:image/png;base64,${dot.toString("base64")}`,
    media_type: "image/png",
  });
  const read = withImage({
    digest: sha256Urn(new Uint8Array(dot)),
    media_type: "image/png",
    size_bytes: 4,
  });
  expect(readBackDefects(given, read, new Set())).toEqual([]);
  // A declared size stands on both sides: a reading that changed it is a change, whatever the bytes count.
  const sized = withImage({
    uri: `data:image/png;base64,${dot.toString("base64")}`,
    media_type: "image/png",
    size_bytes: 1,
  });
  const resized = withImage({
    digest: sha256Urn(new Uint8Array(dot)),
    media_type: "image/png",
    size_bytes: 2,
  });
  expect(readBackDefects(sized, resized, new Set()).map((leaf) => leaf.path)).toEqual([
    "trajectories[0].steps[0].content[0].source.size_bytes",
  ]);
  // A key the given source spells with no value declares nothing: the computed size and media type stand.
  const unsized = withImage({
    uri: `data:image/png;base64,${dot.toString("base64")}`,
    media_type: undefined,
    size_bytes: undefined,
  });
  expect(readBackDefects(unsized, read, new Set())).toEqual([]);
});

function withImage(source: Record<string, unknown>): AtifTrajectory {
  const [entry] = DOCUMENT.trajectories;
  if (entry === undefined) throw new Error("the covering document has no trajectory");

  return {
    ...DOCUMENT,
    trajectories: [
      {
        ...entry,
        steps: [{ source: "user", content: [{ type: "image", source } as never] }, ...entry.steps],
      },
    ],
  };
}
