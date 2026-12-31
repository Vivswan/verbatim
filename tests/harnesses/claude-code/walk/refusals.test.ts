// Each class of value the writer once took on trust, refused by its path: a retained record the rules read against
// the rows; a field the rows would give back changed; and a number JSON would change (a key one file indexes
// written twice is identities.test.ts). Every case asserts the typed refusal, the one-pass contract, and that the
// document less the refused paths writes and reads back as the rule claims (refusal-cases.ts); a record out of the
// reader's shape is retained-records.test.ts.
// The cases over the rows the records restore (shared result rows, tails, notices, the harness's own row, the
// written-back singles) are rows.test.ts; the machinery both read is ../harness/refusal-cases.ts.

import { expect, test } from "bun:test";
import { updateInUnsafe } from "@thi.ng/paths";
import { omit } from "es-toolkit";
import type {
  Action,
  AtifTrajectory,
  ContentPart,
  Step,
} from "../../../../src/atif/document/records.ts";
import type { SessionDocument } from "../../../../src/harnesses/contract/records.ts";
import { EMPTY_NAMESPACE } from "../../../../src/harnesses/contract/walk.ts";
import type { JsonObject } from "../../../../src/shared/json.ts";
import { withoutNamespace } from "../../census/record-contract.ts";
import { AGENT_ID, SESSION_ID, WORKSPACE } from "../harness/fixtures.ts";
import {
  AUDIO,
  AUDIO_NO_BLOCK,
  BYTES,
  type Case,
  DIGEST,
  DUPLICATE_ROWS,
  type Extended,
  entriesOf,
  expectIds,
  expectOwnRow,
  expectRefused,
  FIXTURE_VERSION,
  FROM_LAST_RESPONSE,
  MARK_NOT_CARRIED,
  NAMESPACE_KEY,
  NOT_A_FIELD,
  NOTHING_LEFT,
  NS,
  ONE_ROW_END,
  RESULT_END,
  RESULT_LINE,
  recordOf,
  recordPath,
  rowReplaced,
  stepOf,
  TAIL_PAST,
  TAIL_UNHELD,
  tailPath,
  wholeRecord,
  withAction,
  withArguments,
  withEntry,
  withHeader,
  withPart,
  withRecord,
  withRow,
  withSplitSummary,
  withStep,
} from "../harness/refusal-cases.ts";

const ENCODED_NUMBER =
  "a number no store's encoding gives back as given: not finite, a negative zero, or an integer past 2^53 - 1";

const RECORD_ENCODING = "the retained record holds a value no store's encoding gives back as given";

const RESULT_ROW_OPENING =
  "a person's row opening with a tool_result block is read as a result row, which names no call of this step";

const NO_DIGEST =
  "a media block carries its bytes from the document's blob, which only a digest names";

const ACTION_ORDER =
  "the reader gives the calls back in the order of their markers in the content, a call no part names after them, and this list orders them otherwise, so the calls go with their markers";

const UNWRITTEN_RECORD =
  "the call writes no result row (no output, or none of its parts stands), so its retained record would be lost in silence; without the record a result writes fresh";

const BUILT_KEY =
  "the block takes this field from the part, so the reader gives the part's back, not this one";

const BARE_BLOCK =
  "a data part's block is written as given and read back bare, so nothing under its namespace comes back";

const SOURCE_EXTRAS =
  "a media source's extras ride beside its digest as an object with a key; anything else the writer drops";

const STRING_FRAGMENT = "the row renders its text as a bare string, which carries no extras";

const BLOCK_TEXT_EXTRAS =
  "a text rendered as a block reads back with the block's type in its extras, so one left without extras would not come back as given";

const RENDERED_UNFILLED =
  "the fragments render parts the step leaves none for, so the row writes unrendered";

// The reason a kind's attachment gives when the parts left do not fill its fragments.
function layout(kind: string): string {
  return `the ${kind} attachment renders its parts in its record's fragments, a text per bare string and a block per block of its kind, which the parts left do not fill`;
}

const SUMMARY_ROW_UNWRITTEN =
  "the compaction names no summary, so its summary row is not written: the retained entry goes by its path and the boundary row stands alone";

const RESULT_UNHELD =
  "its result row's line stands after the row holding its call, which no retained row of the step holds, so the writer lays the result after the response rendered anew";

const TAIL_NOT_TURN =
  "a response or a compaction is no row's tail: the tail rides on the turn read from the blocks after a result row's results";

const TAIL_WITH_RECORD =
  "a step with rows of its own is no row's tail: the tail rides on a turn whose row the result before it keeps";

// The result row of step 6's call toolu_001, which a turn's tail may name.
const RESULT_ROW = "00000000-0000-4000-8000-000000000009";

// A tail the namespace holds alone goes with the map, the fold lifting the one key to the extensions.
function tailGone(step: number, why: string): { readonly path: string; readonly why: string } {
  return {
    path: `steps[${step}].extensions`,
    why: `${NOTHING_LEFT}; [${JSON.stringify(NS)}].tail: ${why}`,
  };
}

// `step` with `tail` under verbatim's namespace, its record kept or taken away.
function withTail(step: Step, tail: unknown, record = true): Step {
  const { record: own, ...rest } = (step.extensions?.[NS] ?? {}) as JsonObject;
  const payload = { ...rest, ...(record && own !== undefined ? { record: own } : {}), tail };

  return { ...step, extensions: { ...step.extensions, [NS]: payload as JsonObject } };
}

const META_UNLINKED =
  "the meta file names the call that spawned the sidechain; with no such call standing the sidechain writes none, so its retained meta would be lost";

const HARNESS_KEY =
  "the namespace's harness names the store that wrote the record by name and version alone, and no row has a field for this key";

const HARNESS_VALUE =
  "the namespace's harness names the store that wrote the record, claude-code and the version its rows say; another name, or a version that is no string, is no reader's record, and the reader gives the rows' own back";

const EMPTY_EXTRAS =
  "the reader never writes empty extras: a block with no key beyond the part's own gives none";

const TEXT_EXTRAS_TYPE =
  "a text's extras carry the block's own keys as the reader writes them, its type text among them; without it, or with another, the reader would give its own";

// The reason the shared fold spells for empty extras alone under the namespace, lifted to the extensions map.
function emptyExtras(): string {
  return `${NOTHING_LEFT}; [${JSON.stringify(NS)}].extras: ${EMPTY_EXTRAS}`;
}

// The reason the shared fold spells for an empty namespace payload, lifted to the extensions map it alone fills.
function emptyNamespace(): string {
  return `${NOTHING_LEFT}; [${JSON.stringify(NS)}]: ${EMPTY_NAMESPACE}`;
}

// The keys under verbatim's namespace on read back: the reader's own, and nothing of a given payload.
function namespaceKeysOf(owner: Extended | undefined): string[] | undefined {
  const payload = owner?.extensions?.[NS];

  return payload === undefined ? undefined : Object.keys(payload);
}

// The part at `index` of step `step` with `extras` as its whole payload under verbatim's namespace.
function withPartExtras(
  document: SessionDocument,
  step: number,
  index: number,
  extras: JsonObject,
): SessionDocument {
  return withStep(document, step, (target) =>
    withPart(target, index, (part) => ({ ...part, extensions: { [NS]: { extras } } })),
  );
}

// A step's attachment record keeping `fragments` as its layout, and the step holding `content` in its place.
function withFragments(
  document: SessionDocument,
  step: number,
  fragments: readonly JsonObject[],
  content: readonly ContentPart[],
): SessionDocument {
  return withStep(document, step, (target) =>
    withRecord(
      { ...target, content },
      withRow(recordOf(target), (row) => ({ ...row, rendered: fragments })),
    ),
  );
}

function withNamespaceKey<T extends Extended>(owner: T, key: string, value: JsonObject[string]): T {
  return {
    ...owner,
    extensions: { ...owner.extensions, [NS]: { ...owner.extensions?.[NS], [key]: value } },
  } as T;
}

const CALL: Action = {
  action_id: "toolu_open",
  name: "Bash",
  arguments: { command: "true" },
};

const MARKER: ContentPart = { type: "action", action_id: "toolu_open" };

// A record in shape the writer still cannot restore goes whole too, by the rule's own reason.
const RECORD_RULE_CASES: Case[] = [
  {
    name: "a record holding a number no encoding gives back as given",
    edit: (document) =>
      withStep(document, 8, (step) =>
        withRecord(
          step,
          withEntry(recordOf(step), (entry) => ({ ...entry, line: -0 })),
        ),
      ),
    refused: [wholeRecord("steps[8]", `${RECORD_ENCODING} (entries[0].line: ${ENCODED_NUMBER})`)],
    same: [0, 8],
  },
  {
    name: "a result row at a line before the row holding its call",
    edit: (document) =>
      withStep(document, 6, (step) =>
        withAction(step, 0, (action) =>
          withRecord(
            action,
            withEntry(recordOf(action), (entry) => ({ ...entry, line: 1 })),
          ),
        ),
      ),
    refused: [wholeRecord("steps[6].actions[0]", RESULT_LINE)],
    same: [0, 6],
  },
  // The refused record's row is written fresh, past every recorded row, so the end the rows give back is that
  // result's; step 10's call row sits at line 28 and its result at 29.
  {
    name: "a result row at a line before the row holding its call, with an end the fresh result then carries",
    edit: (document) =>
      withStep(document, 10, (step) => ({
        ...withAction(step, 0, (action) =>
          withRecord(
            action,
            withEntry(recordOf(action), (entry) => ({ ...entry, line: 27 })),
          ),
        ),
        end_time: step.start_time,
      })),
    refused: [
      wholeRecord("steps[10].actions[0]", RESULT_LINE),
      { path: "steps[10].end_time", why: RESULT_END },
    ],
    same: [0, 10],
  },
  {
    name: "a mark with a key of its own",
    edit: (document) =>
      withStep(document, 15, (step) =>
        withPart(step, 0, (part) => ({
          ...part,
          extensions: { [NS]: { injected: { kind: "meta", extra: 1 } } },
        })),
      ),
    refused: [
      {
        path: "steps[15].content[0].extensions",
        why: `${NOTHING_LEFT}; [${JSON.stringify(NS)}]: the retained part payload is not the shape the reader wrote (injected.extra: ${NOT_A_FIELD})`,
      },
    ],
    same: [0, 15],
  },
  {
    name: "a part payload whose extras are no object",
    edit: (document) =>
      withStep(document, 7, (step) =>
        withPart(step, 1, (part) => ({ ...part, extensions: { [NS]: { extras: "none" } } })),
      ),
    refused: [
      {
        path: "steps[7].content[1].extensions",
        why: `${NOTHING_LEFT}; [${JSON.stringify(NS)}]: the retained part payload is not the shape the reader wrote (extras: must be object)`,
      },
    ],
    same: [0, 7],
  },
  // The turn read from the blocks after a result row's results names that row as its tail, which the first
  // result's record keeps; a tail anywhere else, off its shape, or naming no such row goes by its path, and the
  // step writes fresh.
  {
    name: "a tail on a response",
    edit: (document) => withStep(document, 6, (step) => withTail(step, { row: RESULT_ROW })),
    refused: [{ path: tailPath(6), why: TAIL_NOT_TURN }],
    same: [0, 6],
  },
  {
    name: "a tail on a compaction",
    edit: (document) => withStep(document, 14, (step) => withTail(step, { row: RESULT_ROW })),
    refused: [{ path: tailPath(14), why: TAIL_NOT_TURN }],
    same: [0, 14],
  },
  {
    name: "a tail beside the turn's own record",
    edit: (document) => withStep(document, 8, (step) => withTail(step, { row: RESULT_ROW })),
    refused: [{ path: tailPath(8), why: TAIL_WITH_RECORD }],
    same: [0, 8],
  },
  {
    name: "a tail naming its row otherwise than as { row }",
    edit: (document) =>
      withStep(document, 8, (step) => withTail(step, { row: RESULT_ROW, line: 23 }, false)),
    refused: [tailGone(8, `the tail is not the shape the reader wrote (line: ${NOT_A_FIELD})`)],
    same: [0, 8],
  },
  // The meta row after the compaction, made a tail of the toolu_004 result row before it.
  {
    name: "a tail past the compaction between it and its row",
    edit: (document) =>
      withStep(document, 15, (step) =>
        withTail(step, { row: "00000000-0000-4000-8000-000000000019" }, false),
      ),
    refused: [tailGone(15, TAIL_PAST)],
    same: [0, 15],
  },
  {
    name: "a tail naming no result row a record before it holds",
    edit: (document) =>
      withStep(document, 8, (step) =>
        withTail(step, { row: "00000000-0000-4000-8000-000000000404" }, false),
      ),
    refused: [tailGone(8, TAIL_UNHELD)],
    same: [0, 8],
  },
];

test.each(RECORD_RULE_CASES)(
  "a retained record the writer cannot restore goes whole: $name",
  expectRefused,
);

const UNANSWERED =
  "a result row carries the flag and the end, and a call without an output writes no result row";

// The call makes the response one with calls, which stopped to call tools (the end-state table), so its word follows.
function withUnansweredCall(document: SessionDocument, call: Action): SessionDocument {
  return withStep(document, 13, (step) => ({
    ...step,
    content: [...(step.content ?? []), MARKER],
    actions: [call],
    stop_reason: "tools",
  }));
}

function agentModelOf(trajectory: AtifTrajectory, index = 0): string | undefined {
  return trajectory.trajectories[index]?.trajectory.agent.model?.name;
}

// A value the rows would give back changed is refused where it stands, never rewritten: the refusal names the
// field and the read back, less that field, is what the rule says the rows give.
// Step 11's call toolu_003, its text output replaced by a part the Messages API has no block for: the output
// goes whole, the call is unanswered, and its result row (uuid ...017) is never written.
function withAudioOutput(document: SessionDocument): SessionDocument {
  return withStep(document, 11, (step) =>
    withAction(step, 0, (action) => ({
      ...action,
      output: [
        { type: "audio", source: { uri: "https://example.com/a.wav", media_type: "audio/wav" } },
      ] as unknown as Action["output"],
    })),
  );
}

const UNWRITTEN_RESULT_UUID = "00000000-0000-4000-8000-000000000017";

const SUMMARY_FOLDED =
  "the reader folds a compact summary row after a boundary into that compaction, which names no summary; give the compaction its summary";

const RESULT_PART: ContentPart = {
  type: "data",
  data: { type: "tool_result", tool_use_id: "toolu_001", content: "x" },
};

const CARRIED_CASES: Case[] = [
  {
    name: "an unanswered call flagged as errored",
    edit: (document) => withUnansweredCall(document, { ...CALL, errored: true }),
    refused: [{ path: "steps[13].actions[0].errored", why: UNANSWERED }],
    same: [0, 13],
  },
  {
    name: "an unanswered call with an end",
    edit: (document) =>
      withUnansweredCall(document, { ...CALL, end_time: "2026-03-04T09:00:07.500Z" }),
    refused: [{ path: "steps[13].actions[0].end_time", why: UNANSWERED }],
    same: [0, 13],
  },
  {
    name: "a fresh one-block response whose end is not its start",
    edit: (document) =>
      withStep(document, 13, (step) => ({
        ...withoutNamespace(step, ["steps", 0]),
        end_time: "2026-03-04T09:00:07.500Z",
      })),
    refused: [
      {
        path: "steps[13].end_time",
        why: "the response's one row carries one time, which reads back as its start and its end alike",
      },
    ],
    back: (reduced, back) => {
      const step = stepOf(back, [0, 13]);
      expect([step?.start_time, step?.end_time]).toEqual([
        stepOf(reduced, [0, 13])?.start_time,
        stepOf(reduced, [0, 13])?.start_time,
      ]);
    },
  },
  {
    name: "a response ended by its result row, given another end",
    edit: (document) =>
      withStep(document, 6, (step) => ({ ...step, end_time: "2026-03-04T09:00:02.500Z" })),
    refused: [
      {
        path: "steps[6].end_time",
        why: "the step's last row is a result at its own end, which the reader gives back as the step's end",
      },
    ],
    back: (_reduced, back) => {
      const step = stepOf(back, [0, 6]);
      expect(step?.end_time).toBe(step?.actions?.[0]?.end_time);
    },
  },
  {
    name: "a data part whose payload the reader gives back as text",
    edit: (document) =>
      withStep(document, 7, (step) => ({
        ...step,
        content: [
          ...(step.content ?? []),
          { type: "data", data: { type: "text", text: "Plain." } },
        ],
      })),
    refused: [
      {
        path: "steps[7].content[2]",
        why: "its payload is a block the reader gives back as a text part; give it as one",
      },
    ],
    same: [0, 7],
  },
  {
    name: "a data part whose payload names no type",
    edit: (document) =>
      withStep(document, 7, (step) => ({
        ...step,
        content: [...(step.content ?? []), { type: "data", data: { foo: "bar" } }],
      })),
    refused: [
      {
        path: "steps[7].content[2]",
        why: "the reader keeps a block by its type, and this payload names none, so the row would not read back",
      },
    ],
    same: [0, 7],
  },
  {
    name: "a user turn opening with a tool_result payload",
    edit: (document) =>
      withStep(document, 8, (step) => ({
        ...step,
        content: [
          { type: "data", data: { type: "tool_result", tool_use_id: "toolu_001", content: "x" } },
          ...(step.content ?? []),
        ],
      })),
    refused: [
      {
        path: "steps[8].content[0]",
        why: "a person's row opening with a tool_result block is read as a result row, which names no call of this step",
      },
    ],
    same: [0, 8],
  },
  {
    name: "a user turn whose every part goes, so the list goes whole in one pass",
    edit: (document) =>
      withStep(document, 8, (step) => ({
        ...step,
        content: [
          { type: "data", data: { type: "tool_result", tool_use_id: "toolu_001", content: "x" } },
        ],
      })),
    refused: [
      {
        path: "steps[8].content",
        why: `${NOTHING_LEFT}; [0]: a person's row opening with a tool_result block is read as a result row, which names no call of this step`,
      },
    ],
    same: [0, 8],
  },
  // The opening rule is judged on the first part the drops leave, not the first as given.
  {
    name: "a user turn whose first surviving part opens with a tool_result payload",
    edit: (document) =>
      withStep(document, 8, (step) => ({
        ...step,
        content: [
          {
            type: "audio",
            source: { uri: "https://example.com/a.wav", media_type: "audio/wav" },
          } as unknown as ContentPart,
          { type: "data", data: { type: "tool_result", tool_use_id: "toolu_001", content: "x" } },
        ],
      })),
    refused: [
      {
        path: "steps[8].content",
        why: `${NOTHING_LEFT}; [0]: a audio part has no block in the Messages API; [1]: a person's row opening with a tool_result block is read as a result row, which names no call of this step`,
      },
    ],
    same: [0, 8],
  },
  // The markers go whole with the calls, so a key on one is named under nothing.
  {
    name: "calls listed against their markers' order, a marker carrying a key no block has",
    edit: (document) =>
      withStep(
        document,
        3,
        (step) => ({
          ...step,
          content: [
            { ...(step.content?.[0] as ContentPart), note: "first" } as unknown as ContentPart,
            ...(step.content ?? []).slice(1),
            { type: "text", text: "Both counted." },
          ],
          actions: [...(step.actions ?? [])].reverse(),
        }),
        1,
      ),
    refused: [
      ...["actions", "content[0]", "content[1]"].map((leaf) => ({
        path: `trajectories[1].steps[3].${leaf}`,
        why: ACTION_ORDER,
      })),
      { path: "trajectories[1].steps[3].end_time", why: ONE_ROW_END },
    ],
    same: [1, 3],
  },
  {
    name: "an answered call flagged as not errored",
    edit: (document) =>
      withStep(document, 6, (step) =>
        withAction(step, 0, (action) => ({ ...action, errored: false })),
      ),
    refused: [
      {
        path: "steps[6].actions[0].errored",
        why: "a result row carries is_error only when the call errored, so a false flag reads back as absent",
      },
    ],
    same: [0, 6],
  },
  {
    name: "a sidechain's parent step other than the one holding its call",
    edit: (document) => withHeader(document, (header) => ({ ...header, parent_step_id: 12 }), 1),
    refused: [
      {
        path: "trajectories[1].parent_step_id",
        why: "the reader derives it from the step holding the parent action, which is another step",
      },
    ],
    back: (_reduced, back) => {
      expect(back.trajectories[1]?.trajectory.parent_step_id).toBe(13);
    },
  },
  {
    name: "an agent model other than the last response's",
    edit: (document) =>
      withHeader(document, (header) => ({
        ...header,
        agent: { ...header.agent, model: { name: "other-model" } },
      })),
    refused: [
      {
        path: "agent.model",
        why: "the reader gives the agent's model as the last response's, and this record names another, or no response writes one",
      },
    ],
    back: (_reduced, back) => {
      expect(agentModelOf(back)).toBe("example-model");
    },
  },
  {
    name: "a trajectory start other than its first step's",
    edit: (document) =>
      withHeader(document, (header) => ({ ...header, start_time: "2026-03-04T08:59:59.000Z" })),
    refused: [
      {
        path: "start_time",
        why: "the reader gives the trajectory's start as its first step's, and this one differs",
      },
    ],
    back: (reduced, back) => {
      expect(back.trajectories[0]?.trajectory.start_time).toBe(stepOf(reduced, [0, 0])?.start_time);
    },
  },
  {
    name: "an environment cwd other than the session's",
    edit: (document) =>
      withHeader(document, (header) => ({
        ...header,
        environments: [{ ...header.environments?.[0], cwd: "/home/example/elsewhere" }],
      })),
    refused: [
      {
        path: "environments[0].cwd",
        why: "the store's environment attachment says it, and the writer carries that row, not the field",
      },
    ],
    back: (_reduced, back) => {
      expect(back.trajectories[0]?.trajectory.environments?.[0]?.cwd).toBe(WORKSPACE);
    },
  },
  {
    name: "a reasoning part without text",
    edit: (document) =>
      withStep(document, 7, (step) => ({
        ...step,
        content: [
          { type: "reasoning", reasoning: { signature: "c2lnbmF0dXJl" } },
          ...(step.content ?? []).slice(1),
        ],
      })),
    refused: [
      {
        path: "steps[7].content[0]",
        why: "a thinking block carries its text, and this part names none, so it would read back as an empty text",
      },
      { path: "steps[7].end_time", why: ONE_ROW_END },
    ],
    same: [0, 7],
  },
  {
    name: "a media part whose size is not its blob's",
    edit: (document) => ({
      ...withStep(document, 8, (step) => ({
        ...step,
        content: [
          ...(step.content ?? []),
          { type: "image", source: { media_type: "image/png", digest: DIGEST, size_bytes: 4 } },
        ],
      })),
      blobs: new Map([...document.blobs, [DIGEST, BYTES]]),
    }),
    refused: [
      {
        path: "steps[8].content[1].source.size_bytes",
        why: "is not the size of the blob the digest names, which the reader gives back",
      },
    ],
    back: (_reduced, back) => {
      const part = stepOf(back, [0, 8])?.content?.[1];
      expect(part?.type === "image" ? part.source.size_bytes : undefined).toBe(BYTES.length);
    },
  },
  {
    name: "an empty content on a user turn",
    edit: (document) => withStep(document, 8, (step) => ({ ...step, content: [] })),
    refused: [
      {
        path: "steps[8].content",
        why: "an empty list the row cannot tell from none; the reader gives none",
      },
    ],
    same: [0, 8],
  },
  {
    name: "an empty list of calls on a response",
    edit: (document) => withStep(document, 7, (step) => ({ ...step, actions: [] })),
    refused: [
      {
        path: "steps[7].actions",
        why: "an empty list the row cannot tell from none; the reader gives none",
      },
    ],
    same: [0, 7],
  },
  {
    name: "an empty list of environments",
    edit: (document) => withHeader(document, (header) => ({ ...header, environments: [] })),
    refused: [
      {
        path: "environments",
        why: "an empty list the row cannot tell from none; the reader gives none",
      },
    ],
    back: (_reduced, back) => {
      expect(back.trajectories[0]?.trajectory.environments?.length).toBe(1);
    },
  },
  {
    name: "a call with an empty arguments object",
    edit: (document) =>
      withStep(document, 6, (step) =>
        withAction(step, 0, (action) => ({ ...action, arguments: {} })),
      ),
    refused: [
      {
        path: "steps[6].actions[0].arguments",
        why: "an empty arguments object the block cannot tell from none; the reader gives none",
      },
    ],
    same: [0, 6],
  },
  {
    name: "a compact summary step after a compaction without a summary",
    edit: (document) => withSplitSummary(document, () => []),
    refused: [{ path: "steps[15]", why: SUMMARY_FOLDED }],
    same: [0, 14],
  },
  // The reader walks back past the harness's own rows and over what the drops leave out.
  {
    name: "a compact summary step after a compaction without a summary, the harness's meta step between",
    edit: (document) => withSplitSummary(document, (main) => [main.steps[15] as Step]),
    refused: [{ path: "steps[16]", why: SUMMARY_FOLDED }],
    same: [0, 14],
  },
  {
    name: "a compact summary step after a compaction without a summary, a response of no surviving block between",
    edit: (document) =>
      withSplitSummary(document, (main) => [
        {
          ...withoutNamespace(main.steps[7] as Step, ["steps", 0]),
          content: [{ type: "reasoning", reasoning: { signature: "c2lnbmF0dXJl" } }],
          metrics: { ...main.steps[7]?.metrics, response_id: "msg_blockless" },
        },
      ]),
    refused: [
      {
        path: "steps[15]",
        why: "a response row holds at least one block, and none of this step's would survive",
      },
      { path: "steps[16]", why: SUMMARY_FOLDED },
    ],
    same: [0, 14],
  },
  // The end rule reads the output as the drops leave it: none standing, the call is unanswered.
  {
    name: "an answered call whose output no part of survives, with the end its result row carried",
    edit: withAudioOutput,
    refused: [
      wholeRecord("steps[11].actions[0]", UNWRITTEN_RECORD),
      {
        path: "steps[11].actions[0].output",
        why: `${NOTHING_LEFT}; [0]: a audio part has no block in the Messages API`,
      },
      { path: "steps[11].actions[0].errored", why: UNANSWERED },
      { path: "steps[11].actions[0].end_time", why: UNANSWERED },
      { path: "steps[11].end_time", why: ONE_ROW_END },
    ],
    same: [0, 11],
  },
  // A row no part of whose output survives is never written, so its uuid is free for another record.
  {
    name: "a person's row under the uuid of a result row no part of whose output survives",
    edit: (document) =>
      withStep(withAudioOutput(document), 8, (step) =>
        withRecord(
          step,
          withRow(recordOf(step), (row) => ({ ...row, uuid: UNWRITTEN_RESULT_UUID })),
        ),
      ),
    refused: [
      wholeRecord("steps[11].actions[0]", UNWRITTEN_RECORD),
      {
        path: "steps[11].actions[0].output",
        why: `${NOTHING_LEFT}; [0]: a audio part has no block in the Messages API`,
      },
      { path: "steps[11].actions[0].errored", why: UNANSWERED },
      { path: "steps[11].actions[0].end_time", why: UNANSWERED },
      { path: "steps[11].end_time", why: ONE_ROW_END },
    ],
    same: [0, 8],
  },
  // A leading result block goes whole, so a key on it is named under nothing.
  {
    name: "a user turn opening with a tool_result payload that carries a key no block has",
    edit: (document) =>
      withStep(document, 8, (step) => ({
        ...step,
        content: [
          { ...RESULT_PART, modified_fields: { data: {} } } as unknown as ContentPart,
          ...(step.content ?? []),
        ],
      })),
    refused: [{ path: "steps[8].content[0]", why: RESULT_ROW_OPENING }],
    same: [0, 8],
  },
  // The agent's model goes whole with the keys under it that have no field.
  {
    name: "an agent model other than the last response's, with a provider beside its name",
    edit: (document) =>
      withHeader(document, (header) => ({
        ...header,
        agent: { ...header.agent, model: { name: "other-model", provider: "anthropic" } },
      })),
    refused: [{ path: "agent.model", why: FROM_LAST_RESPONSE }],
  },
  // The fold is predicted on the parts the turn rules, the encoding check, and the fold leave: a leading result
  // block goes, as do extras the encoding empties, and one plain text is left either way.
  {
    name: "a compact summary step opening with a tool_result payload, after a compaction without a summary",
    edit: (document) =>
      withStep(
        withSplitSummary(document, () => []),
        15,
        (step) => ({
          ...step,
          content: [RESULT_PART, ...(step.content ?? [])],
        }),
      ),
    refused: [{ path: "steps[15]", why: SUMMARY_FOLDED }],
    same: [0, 14],
  },
  {
    name: "a compact summary step whose text carries extras the encoding empties, after a compaction without a summary",
    edit: (document) =>
      withStep(
        withSplitSummary(document, () => []),
        15,
        (step) => ({
          ...step,
          content: [
            {
              type: "text",
              text: "what was said so far",
              extensions: { [NS]: { injected: { kind: "compact_summary" }, extras: { n: -0 } } },
            },
          ],
        }),
      ),
    refused: [{ path: "steps[15]", why: SUMMARY_FOLDED }],
    same: [0, 14],
  },
  // Extras the encoding empties a leaf of still stand where a key of theirs stays, since checkPartPayload and
  // refuseEmptied name extras only where every key goes; the writer then gives blocks, which the reader never folds.
  {
    name: "a compact summary step whose text carries extras the encoding empties a leaf of, beside an empty one",
    edit: (document) =>
      withStep(
        withSplitSummary(document, () => []),
        15,
        (step) => ({
          ...step,
          content: [
            {
              type: "text",
              text: "what was said so far",
              extensions: {
                [NS]: {
                  injected: { kind: "compact_summary" },
                  extras: { type: "text", n: -0, ok: {} },
                },
              },
            },
          ],
        }),
      ),
    refused: [{ path: `steps[15].content[0].extensions["${NS}"].extras.n`, why: ENCODED_NUMBER }],
    back: expectOwnRow("compact_summary"),
  },
  // A payload out of the reader's shape goes in this pass, and the kind it carried with it, leaving a system step.
  {
    name: "a compact summary step whose text payload holds extras that are no object",
    edit: (document) =>
      withStep(
        withSplitSummary(document, () => []),
        15,
        (step) => ({
          ...step,
          content: [
            {
              type: "text",
              text: "what was said so far",
              extensions: { [NS]: { injected: { kind: "compact_summary" }, extras: [] } },
            },
          ],
        }),
      ),
    refused: [
      {
        path: "steps[15].content[0].extensions",
        why: `${NOTHING_LEFT}; [${JSON.stringify(NS)}]: the retained part payload is not the shape the reader wrote (extras: must be object)`,
      },
    ],
    back: expectOwnRow("meta"),
  },
  // A result record on a call that loses its whole output is never written, so no rule of a written row holds it,
  // nor the encoding check, nor the shape (the derived header reads only rows that will be written).
  {
    name: "an answered call whose output no part of survives, its result record out of the reader's shape",
    edit: (document) =>
      withStep(withAudioOutput(document), 11, (step) =>
        withAction(step, 0, (action) =>
          withRecord(action, { ...recordOf(action), entries: "not-an-array" }),
        ),
      ),
    refused: [
      wholeRecord("steps[11].actions[0]", UNWRITTEN_RECORD),
      {
        path: "steps[11].actions[0].output",
        why: `${NOTHING_LEFT}; [0]: a audio part has no block in the Messages API`,
      },
      { path: "steps[11].actions[0].errored", why: UNANSWERED },
      { path: "steps[11].actions[0].end_time", why: UNANSWERED },
      { path: "steps[11].end_time", why: ONE_ROW_END },
    ],
    same: [0, 11],
  },
  {
    name: "an answered call whose output no part of survives, its result recorded at a line no encoding gives back",
    edit: (document) =>
      withStep(withAudioOutput(document), 11, (step) =>
        withAction(step, 0, (action) =>
          withRecord(
            action,
            withEntry(recordOf(action), (entry) => ({ ...entry, line: -0 })),
          ),
        ),
      ),
    refused: [
      wholeRecord("steps[11].actions[0]", UNWRITTEN_RECORD),
      {
        path: "steps[11].actions[0].output",
        why: `${NOTHING_LEFT}; [0]: a audio part has no block in the Messages API`,
      },
      { path: "steps[11].actions[0].errored", why: UNANSWERED },
      { path: "steps[11].actions[0].end_time", why: UNANSWERED },
      { path: "steps[11].end_time", why: ONE_ROW_END },
    ],
    same: [0, 11],
  },
  {
    name: "a call without an output, its result record retained",
    edit: (document) =>
      withStep(document, 11, (step) => withAction(step, 0, (action) => omit(action, ["output"]))),
    refused: [
      wholeRecord("steps[11].actions[0]", UNWRITTEN_RECORD),
      { path: "steps[11].actions[0].errored", why: UNANSWERED },
      { path: "steps[11].actions[0].end_time", why: UNANSWERED },
      { path: "steps[11].end_time", why: ONE_ROW_END },
    ],
    same: [0, 11],
  },
  // An output given empty is an empty result row, which the reader gives back as given, so the call is answered
  // and its record held to every rule of a written row.
  {
    name: "a call with an empty output, its result recorded before its call",
    edit: (document) =>
      withStep(document, 11, (step) =>
        withAction(step, 0, (action) =>
          withRecord(
            { ...action, output: [] },
            withEntry(recordOf(action), (entry) => ({ ...entry, line: 1 })),
          ),
        ),
      ),
    refused: [wholeRecord("steps[11].actions[0]", RESULT_LINE)],
    same: [0, 11],
  },
  {
    name: "a call with an empty output, its result row under the uuid of a person's row",
    edit: (document) =>
      withStep(document, 11, (step) =>
        withAction(step, 0, (action) =>
          withRecord(
            { ...action, output: [] },
            withRow(recordOf(action), (row) => ({
              ...row,
              uuid: (
                (entriesOf(recordOf(stepOf(document.trajectory, [0, 8]) as Step))[0] as JsonObject)
                  .row as JsonObject
              ).uuid as string,
            })),
          ),
        ),
      ),
    refused: [wholeRecord("steps[11].actions[0]", DUPLICATE_ROWS)],
    same: [0, 11],
  },
  // Verbatim's namespace holds the reader's own keys alone; another key would be dropped in silence.
  {
    name: "a key of its own under verbatim's namespace on a step",
    edit: (document) => withStep(document, 11, (step) => withNamespaceKey(step, "extra", 1)),
    refused: [{ path: `steps[11].extensions["${NS}"].extra`, why: NAMESPACE_KEY }],
    same: [0, 11],
  },
  {
    name: "a key of its own under verbatim's namespace on a call",
    edit: (document) =>
      withStep(document, 11, (step) =>
        withAction(step, 0, (action) => withNamespaceKey(action, "extra", 1)),
      ),
    refused: [{ path: `steps[11].actions[0].extensions["${NS}"].extra`, why: NAMESPACE_KEY }],
    same: [0, 11],
  },
  {
    name: "a key of its own under verbatim's namespace on a sidechain",
    edit: (document) => withHeader(document, (header) => withNamespaceKey(header, "extra", 1), 1),
    refused: [{ path: `trajectories[1].extensions["${NS}"].extra`, why: NAMESPACE_KEY }],
    back: expectIds([SESSION_ID, AGENT_ID]),
  },
  {
    name: "a key of its own under verbatim's namespace on a part, beside its extras",
    edit: (document) =>
      withStep(document, 7, (step) =>
        withPart(step, 1, (part) => withNamespaceKey(part, "extra", 1)),
      ),
    refused: [{ path: `steps[7].content[1].extensions["${NS}"].extra`, why: NAMESPACE_KEY }],
    same: [0, 7],
  },
  // A part's payload holds what its block gives back: a data part's block comes back bare, and a key the block
  // takes from the part (a text's text) comes back as the part's.
  {
    name: "extras under verbatim's namespace on a data part",
    edit: (document) =>
      withStep(document, 7, (step) => ({
        ...step,
        content: [
          ...(step.content ?? []),
          {
            type: "data",
            data: { type: "redacted_thinking", data: "abc" },
            extensions: { [NS]: { extras: { extra: true } } },
          },
        ],
      })),
    refused: [
      {
        path: "steps[7].content[2].extensions",
        why: `${NOTHING_LEFT}; [${JSON.stringify(NS)}].extras: ${BARE_BLOCK}`,
      },
    ],
    same: [0, 7],
  },
  {
    name: "extras naming the text of a text part",
    edit: (document) =>
      withStep(document, 7, (step) =>
        withPart(step, 1, (part) => ({
          ...part,
          extensions: { [NS]: { extras: { type: "text", text: "gone" } } },
        })),
      ),
    refused: [{ path: `steps[7].content[1].extensions["${NS}"].extras.text`, why: BUILT_KEY }],
    same: [0, 7],
  },
  // An empty payload under verbatim's namespace is the empty-map class on every holder: refused at the namespace,
  // which the shared fold lifts to the extensions map it alone fills.
  {
    name: "an empty payload under verbatim's namespace on a step",
    edit: (document) =>
      withStep(document, 8, (step) => ({
        ...withoutNamespace(step, ["steps", 0]),
        extensions: { [NS]: {} },
      })),
    refused: [{ path: "steps[8].extensions", why: emptyNamespace() }],
    same: [0, 8],
    back: (_reduced, back) => {
      expect(namespaceKeysOf(stepOf(back, [0, 8]))).toEqual(["record"]);
    },
  },
  {
    name: "an empty payload under verbatim's namespace on a call",
    edit: (document) =>
      withStep(document, 6, (step) =>
        withAction(step, 0, (action) => ({
          ...withoutNamespace(action, ["steps", 0, "actions", 0]),
          extensions: { [NS]: {} },
        })),
      ),
    refused: [{ path: "steps[6].actions[0].extensions", why: emptyNamespace() }],
    same: [0, 6],
    back: (_reduced, back) => {
      expect(namespaceKeysOf(stepOf(back, [0, 6])?.actions?.[0])).toEqual(["record"]);
    },
  },
  {
    name: "an empty payload under verbatim's namespace on a sidechain",
    edit: (document) =>
      withHeader(
        document,
        (header) => ({
          ...withoutNamespace(header, ["trajectories", 0, "trajectory"]),
          extensions: { [NS]: {} },
        }),
        1,
      ),
    refused: [{ path: "trajectories[1].extensions", why: emptyNamespace() }],
    back: (reduced, back) => {
      expectIds([SESSION_ID, AGENT_ID])(reduced, back);
      expect(namespaceKeysOf(back.trajectories[1]?.trajectory)).toEqual(["harness", "record"]);
    },
  },
  {
    name: "an empty payload under verbatim's namespace on a part",
    edit: (document) =>
      withStep(document, 7, (step) =>
        withPart(step, 1, (part) => ({ ...part, extensions: { [NS]: {} } })),
      ),
    refused: [{ path: "steps[7].content[1].extensions", why: emptyNamespace() }],
    same: [0, 7],
    // The record restores the row, so the block's extras come back as the reader's own.
    back: (_reduced, back) => {
      expect(namespaceKeysOf(stepOf(back, [0, 7])?.content?.[1])).toEqual(["extras"]);
    },
  },
  // A mark on a payload out of shape goes with the payload in this pass, so the step is judged as the attachment
  // its row is, whose content goes whole.
  {
    name: "an unrendered attachment step with text marked a compact summary by a payload out of shape",
    edit: (document) =>
      withStep(document, 5, (step) => ({
        ...step,
        content: [
          {
            type: "text",
            text: "a snapshot",
            extensions: { [NS]: { injected: { kind: "compact_summary" }, extras: "bad" } },
          },
        ],
      })),
    refused: [
      {
        path: "steps[5].content",
        why: "the prompt_snapshot attachment renders nothing, so it takes no content",
      },
    ],
    same: [0, 5],
  },
  // A result record on a call that loses its whole output is never written, so no rule of a written row holds it.
  {
    name: "an answered call whose output no part of survives, its result recorded before its call",
    edit: (document) =>
      withStep(withAudioOutput(document), 11, (step) =>
        withAction(step, 0, (action) =>
          withRecord(
            action,
            withEntry(recordOf(action), (entry) => ({ ...entry, line: 1 })),
          ),
        ),
      ),
    refused: [
      wholeRecord("steps[11].actions[0]", UNWRITTEN_RECORD),
      {
        path: "steps[11].actions[0].output",
        why: `${NOTHING_LEFT}; [0]: a audio part has no block in the Messages API`,
      },
      { path: "steps[11].actions[0].errored", why: UNANSWERED },
      { path: "steps[11].actions[0].end_time", why: UNANSWERED },
      { path: "steps[11].end_time", why: ONE_ROW_END },
    ],
    same: [0, 11],
  },
  // The fold is predicted with the part as every rule leaves it: extras the built-key rule empties are no extras.
  {
    name: "a compact summary step whose text carries extras naming the text, after a compaction without a summary",
    edit: (document) =>
      withStep(
        withSplitSummary(document, () => []),
        15,
        (step) => ({
          ...step,
          content: [
            {
              type: "text",
              text: "what was said so far",
              extensions: {
                [NS]: { injected: { kind: "compact_summary" }, extras: { text: "gone" } },
              },
            },
          ],
        }),
      ),
    refused: [{ path: "steps[15]", why: SUMMARY_FOLDED }],
    same: [0, 14],
  },
  // A mark comes back only from a system step's row, as that row's kind; any other mark goes by its path.
  {
    name: "a mark on a person's text",
    edit: (document) =>
      withStep(document, 8, (step) =>
        withPart(step, 0, (part) => ({
          ...part,
          extensions: { [NS]: { injected: { kind: "meta" } } },
        })),
      ),
    refused: [
      {
        path: "steps[8].content[0].extensions",
        why: `${NOTHING_LEFT}; [${JSON.stringify(NS)}].injected: ${MARK_NOT_CARRIED}`,
      },
    ],
    same: [0, 8],
  },
  {
    name: "a mark on a response's text",
    edit: (document) =>
      withStep(document, 13, (step) =>
        withPart(step, 0, (part) => withNamespaceKey(part, "injected", { kind: "meta" })),
      ),
    refused: [{ path: `steps[13].content[0].extensions["${NS}"].injected`, why: MARK_NOT_CARRIED }],
    same: [0, 13],
  },
  {
    name: "a mark on a result's text",
    edit: (document) =>
      withStep(document, 11, (step) =>
        withAction(step, 0, (action) =>
          updateInUnsafe(action, ["output", 0], (part: ContentPart) => ({
            ...part,
            extensions: { [NS]: { injected: { kind: "meta" } } },
          })),
        ),
      ),
    refused: [
      {
        path: "steps[11].actions[0].output[0].extensions",
        why: `${NOTHING_LEFT}; [${JSON.stringify(NS)}].injected: ${MARK_NOT_CARRIED}`,
      },
    ],
    same: [0, 11],
  },
  {
    name: "a mark of an unknown kind on the harness's text",
    edit: (document) =>
      withStep(document, 15, (step) =>
        withPart(step, 0, (part) => ({
          ...part,
          extensions: { [NS]: { injected: { kind: "nope" } } },
        })),
      ),
    refused: [
      {
        path: "steps[15].content[0].extensions",
        why: `${NOTHING_LEFT}; [${JSON.stringify(NS)}].injected: ${MARK_NOT_CARRIED}`,
      },
    ],
    same: [0, 15],
  },
  // A media source's extras come back only as an object with a key beside the digest.
  ...(
    [
      ["a media source's extras that are no object", "lost", SOURCE_EXTRAS],
      ["a media source's extras with no key", {}, SOURCE_EXTRAS],
      [
        "a media source's extras of a built key alone, which the drops empty",
        { type: "base64" },
        `${SOURCE_EXTRAS} (type: ${BUILT_KEY})`,
      ],
    ] as const
  ).map(
    ([name, source, taken]): Case => ({
      name,
      edit: (document) => ({
        ...withStep(document, 8, (step) => ({
          ...step,
          content: [
            ...(step.content ?? []),
            {
              type: "image",
              source: { digest: DIGEST, media_type: "image/png", size_bytes: BYTES.byteLength },
              extensions: { [NS]: { extras: { source } } },
            } as unknown as ContentPart,
          ],
        })),
        blobs: new Map([...document.blobs, [DIGEST, BYTES]]),
      }),
      refused: [
        {
          path: "steps[8].content[1].extensions",
          why: `${NOTHING_LEFT}; [${JSON.stringify(NS)}].extras: ${EMPTY_EXTRAS} (source: ${taken})`,
        },
      ],
      same: [0, 8],
    }),
  ),
  // An attachment rendered as bare strings renders a text's extras nowhere.
  {
    name: "extras on the text of an attachment rendered as a string",
    edit: (document) =>
      withStep(document, 1, (step) =>
        withPart(step, 0, (part) => withNamespaceKey(part, "extras", { foo: 1 })),
      ),
    refused: [{ path: `steps[1].content[0].extensions["${NS}"].extras`, why: STRING_FRAGMENT }],
    same: [0, 1],
  },
  // A notice row renders its text as a bare string too, so the extras on its one text go by that one rule, once:
  // a second rule naming the extras' own field beside it (a copy of the text), or the same path for being empty,
  // would name a path under a field already named, which the fold rejects. Step 17 is the fixture's local command.
  ...(
    [
      ["extras copying the text", { type: "text", text: "copied" }],
      ["empty extras", {}],
    ] as const
  ).map(
    ([what, extras]): Case => ({
      name: `${what} on the text of a notice, which renders it as a string`,
      edit: (document) =>
        withStep(document, 17, (step) => ({
          ...step,
          content: (step.content ?? []).map((part) => withNamespaceKey(part, "extras", extras)),
        })),
      refused: [{ path: `steps[17].content[0].extensions["${NS}"].extras`, why: STRING_FRAGMENT }],
      same: [0, 17],
    }),
  ),
  // An attachment's record keeps its fragments' layout, which the parts left after their own drops fill or the
  // content goes whole, the layout with it: the row writes unrendered. Step 3's instructions render one block.
  ...(
    [
      ["an image without a digest", { type: "image", source: { media_type: "image/png" } }],
      [
        "an image naming a URI alone",
        { type: "image", source: { media_type: "image/png", uri: "https://example.com/a.png" } },
      ],
    ] as const
  ).map(
    ([what, image]): Case => ({
      name: `${what} after a reasoning part, under an attachment's thinking-and-image fragment`,
      edit: (document) =>
        withFragments(
          document,
          3,
          [{ content: [{ type: "thinking" }, { type: "image" }] }],
          [{ type: "reasoning", reasoning: { text: "keep" } }, image as ContentPart],
        ),
      refused: [
        {
          path: "steps[3].content",
          why: `${NOTHING_LEFT}; [1]: ${NO_DIGEST}; [0]: ${layout("instructions")}`,
        },
        { path: `${recordPath("steps[3]")}.entries[0].row.rendered`, why: RENDERED_UNFILLED },
      ],
      same: [0, 3],
    }),
  ),
  {
    name: "a text under an attachment's block fragment without its extras",
    edit: (document) =>
      withStep(document, 3, (step) => ({
        ...step,
        content: (step.content ?? []).map((part) => omit(part, ["extensions"]) as ContentPart),
      })),
    refused: [
      { path: "steps[3].content", why: `${NOTHING_LEFT}; [0]: ${BLOCK_TEXT_EXTRAS}` },
      { path: `${recordPath("steps[3]")}.entries[0].row.rendered`, why: RENDERED_UNFILLED },
    ],
    same: [0, 3],
  },
  {
    name: "a text past an attachment's mixed string and block fragments",
    edit: (document) =>
      withFragments(
        document,
        3,
        [{ content: "" }, { content: [{ type: "text" }] }],
        [
          { type: "text", text: "A" },
          { type: "text", text: "B", extensions: { [NS]: { extras: { type: "text" } } } },
          { type: "text", text: "C", extensions: { [NS]: { extras: { type: "text" } } } },
        ],
      ),
    refused: [
      {
        path: "steps[3].content",
        why: `${NOTHING_LEFT}; [0]: ${layout("instructions")}; [1]: ${layout("instructions")}; [2]: ${layout("instructions")}`,
      },
      { path: `${recordPath("steps[3]")}.entries[0].row.rendered`, why: RENDERED_UNFILLED },
    ],
    same: [0, 3],
  },
  {
    name: "extras on the text under the bare string of an attachment's mixed fragments",
    edit: (document) =>
      withFragments(
        document,
        3,
        [{ content: "" }, { content: [{ type: "text" }] }],
        [
          { type: "text", text: "A", extensions: { [NS]: { extras: { type: "text" } } } },
          { type: "text", text: "B", extensions: { [NS]: { extras: { type: "text" } } } },
        ],
      ),
    refused: [
      {
        path: "steps[3].content[0].extensions",
        why: `${NOTHING_LEFT}; [${JSON.stringify(NS)}].extras: ${STRING_FRAGMENT}`,
      },
    ],
    same: [0, 3],
  },
  // The slots the survivors fill are judged after the step's own drops: a part gone, the next fills its slot.
  {
    name: "an audio part then a text with extras, under an attachment's bare-string fragment",
    edit: (document) =>
      withStep(document, 1, (step) => ({
        ...step,
        content: [
          AUDIO,
          withNamespaceKey(step.content?.[0] as ContentPart, "extras", { type: "text" }),
        ],
      })),
    refused: [
      { path: "steps[1].content[0]", why: AUDIO_NO_BLOCK },
      { path: `steps[1].content[1].extensions["${NS}"].extras`, why: STRING_FRAGMENT },
    ],
    same: [0, 1],
  },
  {
    name: "an audio part then a text without its extras, under an attachment's text-block fragment",
    edit: (document) =>
      withStep(document, 3, (step) => ({ ...step, content: [AUDIO, { type: "text", text: "B" }] })),
    refused: [
      {
        path: "steps[3].content",
        why: `${NOTHING_LEFT}; [0]: ${AUDIO_NO_BLOCK}; [1]: ${BLOCK_TEXT_EXTRAS}`,
      },
      { path: `${recordPath("steps[3]")}.entries[0].row.rendered`, why: RENDERED_UNFILLED },
    ],
    same: [0, 3],
  },
  {
    name: "a second text after an attachment's one text block",
    edit: (document) =>
      withStep(document, 3, (step) => ({
        ...step,
        content: [...(step.content ?? []), { type: "text", text: "B" }],
      })),
    refused: [
      {
        path: "steps[3].content",
        why: `${NOTHING_LEFT}; [0]: ${layout("instructions")}; [1]: ${layout("instructions")}`,
      },
      { path: `${recordPath("steps[3]")}.entries[0].row.rendered`, why: RENDERED_UNFILLED },
    ],
    same: [0, 3],
  },
  // A bare string renders a text part alone: a data part spelling a text block would turn it into a block.
  {
    name: "a data part spelling a text block under an attachment's bare-string fragment",
    edit: (document) =>
      withStep(document, 1, (step) => ({
        ...step,
        content: [{ type: "data", data: { type: "text", value: 1 } }],
      })),
    refused: [
      { path: "steps[1].content", why: `${NOTHING_LEFT}; [0]: ${layout("environment")}` },
      { path: `${recordPath("steps[1]")}.entries[0].row.rendered`, why: RENDERED_UNFILLED },
    ],
    same: [0, 1],
  },
  // A retained row of a kind the step no longer maps to is not restored: the record goes whole, the step fresh.
  {
    name: "an attachment step whose text is marked meta",
    edit: (document) =>
      withStep(document, 4, (step) =>
        withRecord(
          {
            ...step,
            content: (step.content ?? []).map((part) =>
              withNamespaceKey(part, "injected", { kind: "meta" }),
            ),
          },
          withRow(recordOf(step), (row) => ({ ...row, extra: 1 })),
        ),
      ),
    refused: [wholeRecord("steps[4]", rowReplaced("meta", "attachment"))],
    back: (_reduced, back) => {
      const step = stepOf(back, [0, 4]);
      const row = (recordOf(step as Step).entries as JsonObject[])[0]?.row as JsonObject;
      const mark = (
        step?.content?.[0]?.extensions?.[NS] as { injected?: { kind?: unknown } } | undefined
      )?.injected?.kind;
      expect([step?.source, mark, row.type, row.isMeta]).toEqual(["system", "meta", "user", true]);
    },
  },
  // A key beside the reader's own on a part goes by its path, the extras standing, as on a step or a call.
  {
    name: "a key of its own beside valid extras on a part",
    edit: (document) =>
      withStep(document, 8, (step) =>
        withPart(step, 0, (part) => ({
          ...part,
          extensions: { [NS]: { extras: { type: "text", citations: [1] }, other: 1 } },
        })),
      ),
    refused: [{ path: `steps[8].content[0].extensions["${NS}"].other`, why: NAMESPACE_KEY }],
    same: [0, 8],
  },
  // A payload out of the reader's shape goes whole, one judgment per holder: no key of it is named beside.
  {
    name: "a key of its own beside malformed extras on a part",
    edit: (document) =>
      withStep(document, 8, (step) =>
        withPart(step, 0, (part) => ({
          ...part,
          extensions: { [NS]: { extras: "bad", unknownKey: 1 } },
        })),
      ),
    refused: [
      {
        path: "steps[8].content[0].extensions",
        why: `${NOTHING_LEFT}; [${JSON.stringify(NS)}]: the retained part payload is not the shape the reader wrote (extras: must be object)`,
      },
    ],
    same: [0, 8],
  },
  // A retained result row's line stands after the row holding its call; a call the step's record no longer holds
  // (renamed) anchors nothing, so the record goes and the result is written after the response rendered anew.
  {
    name: "a result record of a call the response's record no longer holds",
    edit: (document) =>
      withStep(document, 6, (step) => ({
        ...withAction(step, 0, (action) =>
          withRecord(
            { ...action, action_id: "toolu_B" },
            withEntry(recordOf(action), (entry) => ({ ...entry, line: 4 })),
          ),
        ),
        content: (step.content ?? []).map((part) =>
          part.type === "action" ? { ...part, action_id: "toolu_B" } : part,
        ),
      })),
    refused: [wholeRecord("steps[6].actions[0]", RESULT_UNHELD)],
    same: [0, 6],
  },
  // A result whose time neither the step nor its call names is written at the chain's, not the step's end.
  {
    name: "an end on an answered response whose start and result time are both unknown",
    edit: (document) =>
      withStep(document, 6, (step) => ({
        ...omit(step, ["start_time"]),
        end_time: "2026-03-04T09:59:59.000Z",
        actions: (step.actions ?? []).map((action) => omit(action, ["end_time"])),
      })),
    refused: [{ path: "steps[6].end_time", why: RESULT_END }],
    back: (_reduced, back) => {
      const step = stepOf(back, [0, 6]);
      expect([step?.actions?.[0]?.output !== undefined, step?.end_time]).toEqual([
        true,
        "2026-03-04T09:00:00.000Z",
      ]);
    },
  },
  // A compaction without its summary writes no summary row: the retained entry goes by its path.
  {
    name: "a recorded compaction without its summary, its summary entry retained",
    edit: (document) =>
      withStep(document, 14, (step) => {
        const compaction = step.compaction === undefined ? {} : omit(step.compaction, ["summary"]);

        return { ...step, compaction };
      }),
    refused: [{ path: `${recordPath("steps[14]")}.entries[1]`, why: SUMMARY_ROW_UNWRITTEN }],
    same: [0, 14],
  },
  // A record refused whole takes the entry named under it: one judgment per holder.
  {
    name: "a recorded compaction without its summary, its boundary row carrying another step's uuid",
    // Step 8's user row, which the file writes first.
    edit: (document) =>
      withStep(document, 14, (step) => {
        const compaction = step.compaction === undefined ? {} : omit(step.compaction, ["summary"]);

        return withRecord(
          { ...step, compaction },
          withRow(recordOf(step), (row) => ({
            ...row,
            uuid: "00000000-0000-4000-8000-000000000011",
          })),
        );
      }),
    refused: [wholeRecord("steps[14]", DUPLICATE_ROWS)],
    same: [0, 14],
  },
  // The row kind is judged beside a person's refused compaction, not after its drop.
  {
    name: "an attachment step flipped to a user's, with a compaction of its own",
    edit: (document) =>
      withStep(document, 3, (step) => ({
        ...step,
        source: "user",
        content: [{ type: "text", text: "x" }],
        compaction: { summary: "x" },
      })),
    refused: [
      {
        path: "steps[3].compaction",
        why: "a compaction is the harness's own boundary row, never a person's or the model's step",
      },
      wholeRecord("steps[3]", rowReplaced("user", "attachment")),
    ],
    same: [0, 3],
  },
  // The namespace's harness is the reader's own: name and version, both, as the reader writes them.
  ...(
    [
      [
        "with a key of its own",
        { name: "claude-code", version: FIXTURE_VERSION, extra: 1 },
        "extra",
      ],
      [
        "with constructor beside them",
        { name: "claude-code", version: FIXTURE_VERSION, constructor: 1 },
        "constructor",
      ],
      ["that is no record", "bad", undefined],
      ["naming another reader", { name: "other" }, undefined],
      ["with a version that is no string", { version: 123 }, undefined],
      ["that is empty", {}, undefined],
    ] as const
  ).flatMap(([name, harness, key]): Case[] =>
    [
      ["the session", 0, ""],
      ["a sidechain", 1, "trajectories[1]."],
    ].map(([owner, index, prefix]) => ({
      name: `a harness ${name} on ${owner}`,
      edit: (document) =>
        withHeader(
          document,
          (header) => withNamespaceKey(header, "harness", harness),
          index as number,
        ),
      refused: [
        key === undefined
          ? { path: `${prefix}extensions["${NS}"].harness`, why: HARNESS_VALUE }
          : { path: `${prefix}extensions["${NS}"].harness.${key}`, why: HARNESS_KEY },
      ],
      // The reader gives its own harness back on every trajectory, the sidechain still there.
      back: (_reduced, back) => {
        expect(back.trajectories.length).toBe(2);
        expect(
          (
            back.trajectories[index as number]?.trajectory.extensions?.[NS] as
              | JsonObject
              | undefined
          )?.harness,
        ).toEqual({ name: "claude-code", version: FIXTURE_VERSION });
      },
    })),
  ),
  // The reader never writes empty extras, on any part kind, so a given one is the empty-map class.
  ...(
    [
      ["a reasoning part", 7, 0],
      ["an action marker", 6, 1],
      ["a text part", 13, 0],
    ] as const
  ).map(
    ([kind, step, index]): Case => ({
      name: `empty extras on ${kind}`,
      edit: (document) => withPartExtras(document, step, index, {}),
      refused: [{ path: `steps[${step}].content[${index}].extensions`, why: emptyExtras() }],
      same: [0, step],
    }),
  ),
  {
    name: "empty extras on a media part",
    edit: (document) => ({
      ...withStep(document, 8, (step) => ({
        ...step,
        content: [
          ...(step.content ?? []),
          {
            type: "image",
            source: { digest: DIGEST, media_type: "image/png", size_bytes: BYTES.byteLength },
            extensions: { [NS]: { extras: {} } },
          },
        ],
      })),
      blobs: new Map([...document.blobs, [DIGEST, BYTES]]),
    }),
    refused: [{ path: "steps[8].content[1].extensions", why: emptyExtras() }],
    same: [0, 8],
  },
  {
    name: "empty extras on a compact summary text, after a compaction without a summary",
    edit: (document) =>
      withStep(
        withSplitSummary(document, () => []),
        15,
        (step) => ({
          ...step,
          content: [
            {
              type: "text",
              text: "what was said so far",
              extensions: { [NS]: { injected: { kind: "compact_summary" }, extras: {} } },
            },
          ],
        }),
      ),
    refused: [{ path: "steps[15]", why: SUMMARY_FOLDED }],
    same: [0, 14],
  },
  // A text's extras carry the block's type, text, as the reader writes them; without it, or with another, the
  // extras go whole, since what would be left could not come back either.
  ...(
    [
      ["without the block's type", { foo: 1 }],
      ["with another block's type", { type: "image", foo: 1 }],
      ["with a type that is no string", { type: -0, foo: 1 }],
    ] as const
  ).map(
    ([what, extras]): Case => ({
      name: `a text part's extras ${what}`,
      edit: (document) => withPartExtras(document, 13, 0, extras),
      refused: [
        {
          path: "steps[13].content[0].extensions",
          why: `${NOTHING_LEFT}; [${JSON.stringify(NS)}].extras: ${TEXT_EXTRAS_TYPE}`,
        },
      ],
      same: [0, 13],
    }),
  ),
  {
    name: "a compact summary text whose extras carry another block's type, after a compaction without a summary",
    edit: (document) =>
      withStep(
        withSplitSummary(document, () => []),
        15,
        (step) => ({
          ...step,
          content: [
            {
              type: "text",
              text: "what was said so far",
              extensions: {
                [NS]: { injected: { kind: "compact_summary" }, extras: { type: "image" } },
              },
            },
          ],
        }),
      ),
    refused: [{ path: "steps[15]", why: SUMMARY_FOLDED }],
    same: [0, 14],
  },
  // On a text an attachment rendered as a string (step 1, the environment), the extras go whole, one judgment:
  // nothing beneath them, and a payload out of shape goes as the namespace alone.
  ...(
    [
      ["naming the text and more", { text: "gone", foo: 1 }, STRING_FRAGMENT],
      ["of another type", { type: "image", foo: 1 }, STRING_FRAGMENT],
      ["that are no object", "bad", undefined],
    ] as const
  ).map(
    ([what, extras, why]): Case => ({
      name: `extras ${what}, on the text of an attachment rendered as a string`,
      edit: (document) =>
        withStep(document, 1, (step) =>
          withPart(step, 0, (part) => withNamespaceKey(part, "extras", extras)),
        ),
      refused: [
        why === undefined
          ? {
              path: "steps[1].content[0].extensions",
              why: `${NOTHING_LEFT}; [${JSON.stringify(NS)}]: the retained part payload is not the shape the reader wrote (extras: must be object)`,
            }
          : { path: `steps[1].content[0].extensions["${NS}"].extras`, why },
      ],
      same: [0, 1],
    }),
  ),
  // A sidechain with no parent call standing writes no meta file, so a retained meta would be lost in silence.
  {
    name: "a sidechain record's meta with no parent call",
    edit: (document) =>
      withHeader(document, (header) => omit(header, ["parent_action_id", "parent_step_id"]), 1),
    refused: [{ path: `${recordPath("trajectories[1]")}.meta`, why: META_UNLINKED }],
    back: expectIds([SESSION_ID, AGENT_ID]),
  },
  // Every leading result block opens a result row in turn, so each goes in the one pass.
  {
    name: "a user turn opening with two tool_result payloads",
    edit: (document) =>
      withStep(document, 8, (step) => ({
        ...step,
        content: [RESULT_PART, RESULT_PART, ...(step.content ?? [])],
      })),
    refused: [0, 1].map((index) => ({
      path: `steps[8].content[${index}]`,
      why: RESULT_ROW_OPENING,
    })),
    same: [0, 8],
  },
  // A part refused whole takes its payload with it, named under nothing.
  {
    name: "a media part naming no blob, with a payload out of the reader's shape",
    edit: (document) =>
      withStep(document, 8, (step) => ({
        ...step,
        content: [
          ...(step.content ?? []),
          {
            type: "image",
            source: { media_type: "image/png" },
            extensions: { [NS]: { extras: "none" } },
          },
        ],
      })),
    refused: [{ path: "steps[8].content[1]", why: NO_DIGEST }],
    same: [0, 8],
  },
];

test.each(CARRIED_CASES)(
  "a value the rows would change is refused where it stands: $name",
  expectRefused,
);

const ENCODING_CASES: Case[] = [
  {
    name: "a negative zero in a call's arguments",
    edit: (document) => withArguments(document, { offset: -0 }),
    refused: [{ path: "steps[6].actions[0].arguments.offset", why: ENCODED_NUMBER }],
    same: [0, 6],
  },
  {
    name: "a negative zero nested in a call's arguments",
    edit: (document) => withArguments(document, { lines: [1, -0] }),
    refused: [{ path: "steps[6].actions[0].arguments.lines[1]", why: ENCODED_NUMBER }],
    same: [0, 6],
  },
  {
    name: "a negative zero in a fresh response's counts, which the row writes both of or neither",
    edit: (document) =>
      withStep(document, 13, (step) => ({
        ...withoutNamespace(step, ["steps", 0]),
        metrics: { ...step.metrics, output_tokens: -0 },
      })),
    refused: [
      {
        path: "steps[13].metrics",
        why: `a response row writes input_tokens and output_tokens, and this record lacks one, so a zero would stand in; the record goes whole; output_tokens: ${ENCODED_NUMBER}`,
      },
    ],
  },
  {
    name: "a negative zero in a recorded response's counts, which its row has no value for",
    edit: (document) =>
      withStep(document, 13, (step) => ({
        ...step,
        metrics: { ...step.metrics, output_tokens: -0 },
      })),
    refused: [
      {
        path: "steps[13]",
        why: `a recorded response row writes input_tokens and output_tokens from the step, and this step's metrics would carry no value for one of them; metrics.output_tokens: ${ENCODED_NUMBER}`,
      },
    ],
  },
  {
    name: "a negative zero as a cache count goes as the zero it is",
    edit: (document) =>
      withStep(document, 7, (step) => ({
        ...step,
        metrics: { ...step.metrics, cache_read_tokens: -0 },
      })),
    refused: [
      {
        path: "steps[7].metrics.cache_read_tokens",
        why: "a zero cache or reasoning count reads back as absent; name no count or a positive one",
      },
    ],
    same: [0, 7],
  },
  {
    name: "a negative zero in a compaction's counts, which the boundary row writes both of",
    edit: (document) =>
      withStep(document, 14, (step) => ({
        ...step,
        compaction: { ...step.compaction, tokens_before: -0 },
      })),
    refused: [
      {
        path: "steps[14]",
        why: `a boundary row writes the compaction's trigger, tokens_before, and tokens_after; this one lacks one, so the step has no row; compaction.tokens_before: ${ENCODED_NUMBER}`,
      },
    ],
  },
  {
    name: "a negative zero in a data part",
    edit: (document) =>
      withStep(document, 7, (step) => ({
        ...step,
        content: [
          ...(step.content ?? []),
          {
            type: "data",
            data: {
              type: "server_tool_use",
              id: "srvtoolu_01",
              name: "web_search",
              input: { n: -0, q: 1 },
            },
          },
        ],
      })),
    refused: [{ path: "steps[7].content[2].data.input.n", why: ENCODED_NUMBER }],
    same: [0, 7],
  },
  {
    name: "an integer past the ones JSON holds exactly",
    edit: (document) => withArguments(document, { offset: 2 ** 53 }),
    refused: [{ path: "steps[6].actions[0].arguments.offset", why: ENCODED_NUMBER }],
    same: [0, 6],
  },
];

test.each(ENCODING_CASES)(
  "a number JSON would change is refused by its path: $name",
  expectRefused,
);
