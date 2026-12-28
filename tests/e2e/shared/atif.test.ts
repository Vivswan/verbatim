// The identity walk's contracts with src/atif/records.ts, which nothing else holds: the fields it keeps opaque are
// exactly the ones the types declare JsonObject, so no identity-named key inside a tool's data is ever taken; the
// identity it sets aside is taken off every record that owns one, at every depth, while the content stays, a
// modification keyed like an opaque or an identity field included; and the comparison built on it sees a field added
// as much as one dropped.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  ATIF_SCHEMA_VERSION,
  type AtifTrajectory,
  VERBATIM_EXTENSION_NAMESPACE,
} from "../../../src/atif/records.ts";
import { isJsonObject } from "../../../src/json.ts";
import { contentDiff, IDENTITY_FIELDS, OPAQUE_FIELDS, withoutIdentity } from "./atif.ts";

// The types the walk's opaque set is held to.
const RECORDS = join(resolve(import.meta.dir, "..", "..", ".."), "src", "atif", "records.ts");

// An opaque field as records.ts declares it, on one line; one wrapped over two would not be read here.
const OPAQUE_DECLARATION = /^\s*readonly ([a-z_]+)\??: JsonObject;$/gm;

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
        agent: { name: "agent", model: { name: "model", parameters: { start_time: "kept" } } },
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
          ],
        },
      ],
    },
  ],
  extensions: [
    { type: "extension", extension: { namespace: OTHER, data: { trajectory_id: "kept" } } },
  ],
};

test("the opaque fields are exactly the ones src/atif/records.ts types as JsonObject", () => {
  const declared = [...readFileSync(RECORDS, "utf8").matchAll(OPAQUE_DECLARATION)].flatMap(
    (match) => (match[1] === undefined ? [] : [match[1]]),
  );

  expect([...new Set(declared)].sort()).toEqual([...OPAQUE_FIELDS].sort());
});

test("identity comes off every record that owns it, at every depth, and the content and the opaque payloads stay", () => {
  expect(withoutIdentity(DOCUMENT)).toEqual(CONTENT);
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

test("the covering document carries every identity field the walk sets aside", () => {
  const spelled = keysOf(DOCUMENT);

  expect([...IDENTITY_FIELDS].filter((field) => !spelled.has(field))).toEqual([]);
});
