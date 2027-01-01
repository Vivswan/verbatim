// The record schema the walk holds every retained record to: the reader's output of the fixture passes for every
// record kind, and a record off the reader's shape fails with the schema's first error as the reason, so a shape
// the writer would meet is refused before anything dereferences it.
import { expect, setDefaultTimeout, test } from "bun:test";
import { omit } from "es-toolkit";
import {
  type Action,
  type ContentPart,
  type Step,
  VERBATIM_EXTENSION_NAMESPACE,
} from "../../../../src/atif/document/records.ts";
import type { SessionDocument } from "../../../../src/harnesses/contract/records/records.ts";
import {
  type RecordKind,
  recordFault,
} from "../../../../src/harnesses/opencode/store/record-schema.ts";
import type { JsonObject } from "../../../../src/shared/json.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { PIXEL } from "../harness/foreign.ts";
import { fixtureDocument, withReasoningRow } from "../harness/store.ts";

setDefaultTimeout(STORE_CAP);

const DIGEST = `urn:sha256:${"0".repeat(64)}`;
const MEDIA = `media:${"0".repeat(64)}`;

interface Owner {
  readonly extensions?: Record<string, JsonObject>;
}

function recordOf(owner: Owner | undefined): JsonObject {
  const record = owner?.extensions?.[VERBATIM_EXTENSION_NAMESPACE]?.record;
  if (record === undefined || typeof record !== "object" || Array.isArray(record)) {
    throw new Error("the owner carries no record");
  }

  return record as JsonObject;
}

function stepKind(step: Step): RecordKind {
  if (step.source === "system") return "compaction";

  return step.source === "user" ? "user" : "assistant";
}

function partKind(part: ContentPart): RecordKind | undefined {
  if (part.type === "text") return "text";

  return part.type === "data" ? "reasoning" : undefined;
}

// Every retained record of a document by its kind, with the fault its kind's schema finds, or none.
function recordFaults(
  document: SessionDocument,
): { kind: RecordKind; fault: string | undefined }[] {
  const found: { kind: RecordKind; fault: string | undefined }[] = [];
  const check = (kind: RecordKind | undefined, owner: Owner, where: string): void => {
    if (kind === undefined || owner.extensions?.[VERBATIM_EXTENSION_NAMESPACE] === undefined)
      return;

    const fault = recordFault(kind, recordOf(owner));
    found.push({ kind, fault: fault === undefined ? undefined : `${where} (${kind}): ${fault}` });
  };
  for (const [at, entry] of document.trajectory.trajectories.entries()) {
    check("session", entry.trajectory, `trajectories[${at}]`);
    for (const [index, step] of entry.steps.entries()) {
      const where = `trajectories[${at}].steps[${index}]`;
      check(stepKind(step), step, where);
      for (const [position, part] of (step.content ?? []).entries()) {
        check(partKind(part), part, `${where}.content[${position}]`);
      }
      for (const [position, action] of (step.actions ?? []).entries()) {
        check("tool", action, `${where}.actions[${position}]`);
      }
    }
  }

  return found;
}

test("every record the reader emits for the fixture passes its kind's schema, a reasoning row's included", async () => {
  const document = await fixtureDocument();
  expect(recordFaults(document).flatMap(({ fault }) => fault ?? [])).toEqual([]);
  expect(document.trajectory.trajectories.length).toBeGreaterThan(1);

  const reasoned = recordFaults(await fixtureDocument(withReasoningRow()));
  expect(reasoned.flatMap(({ fault }) => fault ?? [])).toEqual([]);
  const kinds: string[] = [...new Set(reasoned.map(({ kind }) => kind))].toSorted();
  expect(kinds).toEqual([
    "assistant",
    "compaction",
    "reasoning",
    "session",
    "text",
    "tool",
    "user",
  ]);
});

// Shapes 2.7.0 writes that the fixture's rows do not show: a call's error with what the provider gave, an
// attachment read through a media reference (its bytes' digest under `data` as for inline bytes, the reference
// beside it until the walk names it), and a row's parts held inline.
test("the shapes 2.7.0 writes past the fixture's pass their kind's schema", async () => {
  const document = await fixtureDocument();
  const [entry] = document.trajectory.trajectories;
  const steps = entry?.steps ?? [];
  const user = recordOf(steps.find((step) => step.source === "user"));
  const agentStep = steps.find((step) => step.source === "agent");
  const assistant = recordOf(agentStep);
  const tool = recordOf(agentStep?.actions?.[0] as Action | undefined);
  const file = { mime: "image/png", source: { type: "uri", uri: "file:///dot.png" } };
  const cases: readonly [RecordKind, JsonObject][] = [
    [
      "tool",
      {
        ...tool,
        state: {
          status: "error",
          input: {},
          error: {
            type: "rate_limit",
            message: "retry",
            status: 429,
            response: { body: "slow down" },
            retryAfterMs: 1000,
          },
        },
      },
    ],
    ["user", { ...user, files: [{ ...file, data: DIGEST }] }],
    ["user", { ...user, files: [{ ...file, uri: MEDIA, data: DIGEST }] }],
    [
      "assistant",
      {
        ...assistant,
        parts: 2,
        content: [
          { type: "text", text: "Reading it." },
          { type: "reasoning", text: "r", time: { created: 1 } },
        ],
      },
    ],
  ];
  for (const [kind, record] of cases) expect(recordFault(kind, record), kind).toBeUndefined();
});

// A record's native replay data is the store's own value, an empty map inside it included: the empty-map rule
// names the document's own extensions maps, never a payload's.
test("an empty map inside a record's replay data is the store's own value, not an extensions map", () => {
  const record = { inline: 0, type: "text", text: "ok", native: { extensions: {} } };
  expect(recordFault("text", record)).toBeUndefined();
});

test("a record off the reader's shape fails with the schema's first error as the reason", async () => {
  const document = await fixtureDocument();
  {
    const [entry] = document.trajectory.trajectories;
    const steps = entry?.steps ?? [];
    const session = recordOf(entry?.trajectory);
    const user = recordOf(steps.find((step) => step.source === "user"));
    const agentStep = steps.find((step) => step.source === "agent");
    const assistant = recordOf(agentStep);
    const idled = recordOf(steps.find((step) => Array.isArray(recordOf(step).idle)));
    const tool = recordOf(agentStep?.actions?.[0] as Action | undefined);
    const compaction = recordOf(
      steps.find((step) => step.source === "system" && recordOf(step).status === "completed"),
    );
    const summaryless = omit(compaction, ["summary"]);
    const errored = { type: "rate_limit", message: "retry" };
    const file = { mime: "image/png", source: { type: "inline" } };
    const bare = omit(compaction, ["model", "cost", "tokens"]);
    const cases: readonly [RecordKind, JsonObject, string][] = [
      ["session", { ...session, metadata: { a: 1 } }, "/metadata must be string,null"],
      // Every root is closed to the keys the reader writes: a user row carries no usage (2.7.0 User), a session
      // record no key past its columns and the reader's additions, an assistant row no key past 2.7.0's.
      ["user", { ...user, cost: 3, tokens: {} }, "/ must NOT have additional properties"],
      ["session", { ...session, extra: 1 }, "/ must NOT have additional properties"],
      ["assistant", { ...assistant, cost_usd: 1 }, "/ must NOT have additional properties"],
      [
        "assistant",
        { ...idled, idle: [{ ...(idled.idle as JsonObject[])[0], extra: 1 }] },
        "/idle/0 must NOT have additional properties",
      ],
      // The objects within a record are closed to their 2.7.0 keys: a file source is inline or a uri, a mention a
      // span, a retry an attempt with its error, a snapshot its ids and files.
      [
        "user",
        { ...user, files: [{ ...file, source: { type: "ftp" }, data: DIGEST }] },
        '/files/0/source value of tag "type" must be in oneOf',
      ],
      [
        "user",
        { ...user, files: [{ ...file, mention: { start: 0, end: 1 }, data: DIGEST }] },
        "/files/0/mention must have required property 'text'",
      ],
      [
        "user",
        { ...user, agents: [{ name: "explore", extra: 1 }] },
        "/agents/0 must NOT have additional properties",
      ],
      [
        "assistant",
        { ...assistant, retry: { attempt: 1, at: 1 } },
        "/retry must have required property 'error'",
      ],
      [
        "assistant",
        { ...assistant, snapshot: { start: "s", extra: 1 } },
        "/snapshot must NOT have additional properties",
      ],
      [
        "assistant",
        { ...assistant, error: { message: "m" } },
        "/error must have required property 'type'",
      ],
      // A completed compaction relabelled running keeps keys the running state has no place for.
      ["compaction", { ...compaction, status: "running" }, "/ must NOT have additional properties"],
      // A part row's identity is its ordinal and both times, or the index of an inline item: never a mix, and
      // never a part of the row's three.
      [
        "text",
        { ordinal: 0, time_created: 1, time_updated: 1, inline: 0, type: "text", text: "t" },
        "/ must NOT be valid",
      ],
      ["text", { inline: 0, ordinal: 1, type: "text", text: "t" }, "/ must NOT be valid"],
      ["text", { inline: 0, time_created: 1, type: "text", text: "t" }, "/ must NOT be valid"],
      ["text", { ordinal: 0, inline: 0, type: "text", text: "t" }, "/ must NOT be valid"],
      [
        "text",
        { ordinal: 0, time_created: 1, inline: 0, type: "text", text: "t" },
        "/ must NOT be valid",
      ],
      [
        "text",
        { ordinal: 1, time_created: 1, type: "text", text: "t" },
        "/ must have required property 'time_updated'",
      ],
      // A stored result is one item or more, completed or beside an error (2.7.0 NonEmptyArray).
      [
        "tool",
        { ...tool, state: { status: "completed", input: {}, content: [] } },
        "/state/content must NOT have fewer than 1 items",
      ],
      [
        "tool",
        { ...tool, state: { status: "error", input: {}, error: errored, content: [] } },
        "/state/content must NOT have fewer than 1 items",
      ],
      [
        "text",
        { inline: 0, type: "text", text: "t", extra: 1 },
        "/ must NOT have additional properties",
      ],
      [
        "assistant",
        { ...assistant, parts: 1, content: [{ type: "step-start" }] },
        '/content/0 value of tag "type" must be in oneOf',
      ],
      // An attachment's `data` is its bytes' digest, the reader's spelling for inline bytes and for a resolved
      // media reference alike: the bytes themselves, a reference with no digest, or a reference off 2.7.0's
      // grammar is no record the reader wrote.
      ["user", { ...user, files: [{ ...file, data: PIXEL }] }, "/files/0/data must match pattern"],
      [
        "user",
        { ...user, files: [{ ...file, uri: MEDIA }] },
        "/files/0 must have required property 'data'",
      ],
      [
        "user",
        { ...user, files: [{ ...file, data: DIGEST, uri: "file:///dot.png" }] },
        "/files/0/uri must match pattern",
      ],
      // A call's error is the session error 2.7.0 records: its status an HTTP one, its keys those alone.
      [
        "tool",
        { ...tool, state: { status: "error", input: {}, error: { ...errored, status: 42 } } },
        "/state/error/status must be >= 100",
      ],
      [
        "tool",
        { ...tool, state: { status: "error", input: {}, error: { ...errored, code: "x" } } },
        "/state/error must NOT have additional properties",
      ],
      // An inline item is one of the three parts 2.7.0 holds, with that part's keys.
      [
        "assistant",
        { ...assistant, parts: 1, content: [{ type: "tool" }] },
        "/content/0 must have required property 'id'",
      ],
      [
        "assistant",
        { ...assistant, parts: 1, content: [{ type: "file", uri: "x" }] },
        '/content/0 value of tag "type" must be in oneOf',
      ],
      // A running compaction row holds the summary so far and no usage (2.7.0 CompactionRunning).
      [
        "compaction",
        { ...bare, status: "running", summary: "", cost: 3 },
        "/ must NOT have additional properties",
      ],
      ["session", { ...session, time_busy: { bad: 1 } }, "/time_busy must be integer,null"],
      [
        "session",
        { ...session, project: { ...(session.project as JsonObject), vcs: { bad: 1 } } },
        "/project/vcs must be string,null",
      ],
      [
        "session",
        { ...session, event_sequence: { seq: 1, owner_id: { a: 1 } } },
        "/event_sequence/owner_id must be string,null",
      ],
      ["user", { ...user, files: [null] }, "/files/0 must be object"],
      ["assistant", { ...idled, idle: [null, "bad"] }, "/idle/0 must be object"],
      // The reader gives a step its idle list only where a row stands, so an emptied list is off its shape.
      ["assistant", { ...idled, idle: [] }, "/idle must NOT have fewer than 1 items"],
      ["assistant", { ...assistant, content: "oops" }, "/content must be array"],
      ["assistant", { ...assistant, native: "x" }, "/native must be object"],
      [
        "assistant",
        { ...assistant, metadata: { big: 2 ** 53 + 2 } },
        "metadata.big would come back changed",
      ],
      [
        "reasoning",
        { inline: 0, type: "reasoning", text: "r", native: "x" },
        "/native must be object",
      ],
      [
        "tool",
        { ...tool, state: { status: "running", input: {} } },
        "/state must have required property 'metadata'",
      ],
      [
        "tool",
        { ...tool, state: { status: "streaming", input: {} } },
        "/state/input must be string",
      ],
      [
        "tool",
        { ...tool, state: { status: "queued", input: {} } },
        '/state value of tag "status" must be in oneOf',
      ],
      [
        "compaction",
        { ...compaction, status: "queued" },
        '/ value of tag "status" must be in oneOf',
      ],
      [
        "compaction",
        { ...summaryless, status: "running" },
        "/ must have required property 'summary'",
      ],
    ];
    for (const [kind, record, reason] of cases) {
      expect(recordFault(kind, record), `${kind}: ${reason}`).toContain(reason);
    }
  }
});
