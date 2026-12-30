// Each class of value the writer once took on trust, refused by its path: a retained record the rules read against
// the rows; a field the rows would give back changed; and a number JSON would change (a key one file indexes
// written twice is identities.test.ts). Every case asserts the typed refusal, the one-pass contract, and that the
// document less the refused paths writes and reads back as the rule claims (refusal-cases.ts); a record out of the
// reader's shape is retained-records.test.ts.
import { expect, test } from "bun:test";
import { join } from "node:path";
import { updateInUnsafe } from "@thi.ng/paths";
import { omit } from "es-toolkit";
import { sha256Urn } from "../../../../src/atif/document/blobs.ts";
import type {
  Action,
  AtifTrajectory,
  ContentPart,
  Step,
  TrajectoryWithSteps,
} from "../../../../src/atif/document/records.ts";
import { readSession } from "../../../../src/harnesses/claude-code/session/read.ts";
import { unsupportedFields } from "../../../../src/harnesses/claude-code/session/unsupported.ts";
import { writeSession } from "../../../../src/harnesses/claude-code/session/write.ts";
import {
  blockIdentities,
  blockOfPart,
  identityBlocksOf,
  injectedKindOf,
} from "../../../../src/harnesses/claude-code/store/parts.ts";
import {
  EMPTY_NAMESPACE,
  type SessionDocument,
} from "../../../../src/harnesses/contract/records.ts";
import type { JsonObject } from "../../../../src/shared/json.ts";
import { withoutNamespace } from "../../census/record-contract.ts";
import { expectOnePass } from "../../contract/one-pass.ts";
import {
  AGENT_ID,
  OWN_ROWS_SESSION,
  oneBlockSession,
  profile,
  SESSION_ID,
  SEVERAL_BLOCK_SESSION,
  WORKSPACE,
  withScratch,
  writeChecked,
} from "../harness/fixtures.ts";
import {
  boundaryRow,
  callsSession,
  expectWrittenByteEqual,
  namingAfterResults,
  noticeRow,
  type ResultRowSpec,
  sessionPath,
  shapeRow,
  summaryRow,
  textRow,
  twoCallSession,
  uuidAt,
  withBlocks,
} from "../harness/hand-built.ts";
import {
  type Case,
  DUPLICATE_ROWS,
  type Edit,
  type Extended,
  entriesOf,
  expectIds,
  expectRefused,
  FIXTURE_VERSION,
  FROM_LAST_RESPONSE,
  fixture,
  MARK_NOT_CARRIED,
  markGone,
  NOT_A_FIELD,
  NOTHING_LEFT,
  NS,
  ONE_ROW_END,
  outOfShape,
  RESULT_END,
  type Refusal,
  recordOf,
  recordPath,
  refusedFields,
  stepOf,
  wholeRecord,
  withAction,
  withEntry,
  withHeader,
  withPart,
  withRecord,
  withRow,
  withStep,
  withTrajectory,
} from "../harness/refusal-cases.ts";

const ENCODED_NUMBER =
  "a number no store's encoding gives back as given: not finite, a negative zero, or an integer past 2^53 - 1";
const RECORD_ENCODING = "the retained record holds a value no store's encoding gives back as given";
const RESULT_ROW_OPENING =
  "a person's row opening with a tool_result block is read as a result row, which names no call of this step";
const RESULT_CONTENT =
  "a result block's content is text or blocks, as the reader holds it, so this content would never read back; the block stands without it";
const NO_DIGEST =
  "a media block carries its bytes from the document's blob, which only a digest names";
const ACTION_ORDER =
  "the reader gives the calls back in the order of their markers in the content, and this list orders them otherwise, so the calls go with their markers";
const RESULT_LINE =
  "its result row's line is not past the row holding its call, and the writer lays the rows out by line";
const UNWRITTEN_RECORD =
  "the call writes no result row (no output, or none of its parts stands), so its retained record would be lost in silence; without the record a result writes fresh";
const NAMESPACE_KEY =
  "verbatim's namespace holds what the reader wrote there (a record, a trajectory's harness), and no row has a field for this key";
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

// The reason a record gives when its row is of a kind the step no longer maps to.
function rowReplaced(mapped: string, kind: string): string {
  return `the step maps to a ${mapped} row, not the ${kind} row retained, which the writer would not restore; the record goes with the rows before it, and the step writes fresh`;
}

const AUDIO: ContentPart = {
  type: "audio",
  source: { uri: "https://example.com/a.wav", media_type: "audio/wav" },
};
const AUDIO_NO_BLOCK = "a audio part has no block in the Messages API";
const SUMMARY_ROW_UNWRITTEN =
  "the compaction names no summary, so its summary row is not written: the retained entry goes by its path and the boundary row stands alone";
const RESULT_UNHELD =
  "its result row's line stands after the row holding its call, which no retained row of the step holds, so the writer lays the result after the response rendered anew";
const TAIL_NOT_TURN =
  "a response or a compaction is no row's tail: the tail rides on the turn read from the blocks after a result row's results";
const TAIL_WITH_RECORD =
  "a step with rows of its own is no row's tail: the tail rides on a turn whose row the result before it keeps";
const TAIL_UNHELD =
  "the tail names no result row a record before it holds, so no written row would take the turn's blocks; without it the turn writes fresh";
const TAIL_PAST =
  "a step stands between the tail's row and this turn, or a turn took the row's tail already, so the row would carry the blocks back before them; without the tail the turn writes fresh";
// The result row of step 6's call toolu_001, which a turn's tail may name.
const RESULT_ROW = "00000000-0000-4000-8000-000000000009";

function tailPath(step: number): string {
  return `steps[${step}].extensions[${JSON.stringify(NS)}].tail`;
}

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
const ANSWERED: Action = { ...CALL, output: [{ type: "text", text: "" }] };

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

function withUnansweredCall(document: SessionDocument, call: Action): SessionDocument {
  return withStep(document, 13, (step) => ({
    ...step,
    content: [...(step.content ?? []), MARKER],
    actions: [call],
  }));
}

function agentModelOf(trajectory: AtifTrajectory, index = 0): string | undefined {
  return trajectory.trajectories[index]?.trajectory.agent.model?.name;
}

const BYTES = new TextEncoder().encode("five!");
const DIGEST = sha256Urn(BYTES);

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

// The step after the split compaction stands as a row of its own: as many steps read back as reduced, and the
// compaction still names no summary.
function expectOwnRow(kind: string): (reduced: AtifTrajectory, back: AtifTrajectory) => void {
  return (reduced, back) => {
    const text = stepOf(back, [0, 15])?.content?.[0];
    const mark = (text?.extensions?.[NS] as { injected?: { kind?: unknown } } | undefined)
      ?.injected;
    expect([
      back.trajectories[0]?.steps.length,
      stepOf(back, [0, 14])?.compaction?.summary,
      mark,
    ]).toEqual([reduced.trajectories[0]?.steps.length, undefined, { kind }]);
  };
}

const SUMMARY_FOLDED =
  "the reader folds a compact summary row after a boundary into that compaction, which names no summary; give the compaction its summary";
const RESULT_PART: ContentPart = {
  type: "data",
  data: { type: "tool_result", tool_use_id: "toolu_001", content: "x" },
};

// Step 14 as a compaction naming no summary, then the steps `between` gives, then the summary the harness would
// write as a step of its own; the meta step keeps its place after them unless `between` moved it.
function withSplitSummary(
  document: SessionDocument,
  between: (main: TrajectoryWithSteps) => Step[],
): SessionDocument {
  return withTrajectory(document, 0, (main) => {
    const step = main.steps[14] as Step;
    const compaction = step.compaction === undefined ? {} : omit(step.compaction, ["summary"]);
    const summary = {
      ...omit(withoutNamespace(step, ["steps", 0]), ["compaction"]),
      content: [
        {
          type: "text",
          text: "what was said so far",
          extensions: { [NS]: { injected: { kind: "compact_summary" } } },
        },
      ],
    } as unknown as Step;
    const middle = between(main);
    const rest = main.steps.slice(15).filter((later) => !middle.includes(later));

    return {
      ...main,
      steps: [
        ...main.steps.slice(0, 14),
        { ...withoutNamespace(step, ["steps", 0]), compaction } as Step,
        ...middle,
        summary,
        ...rest,
      ],
    };
  });
}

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
    name: "a call no marker names, beside one a marker names",
    edit: (document) =>
      withStep(document, 13, (step) => ({
        ...step,
        content: [...(step.content ?? []), MARKER],
        actions: [ANSWERED, { ...ANSWERED, action_id: "toolu_more" }],
      })),
    refused: [
      {
        path: "steps[13].actions[1]",
        why: "no part of the step names it, and the reader gives a part for every block it writes; name it with a marker",
      },
    ],
    same: [0, 13],
  },
  {
    name: "calls no marker names, so the list goes whole",
    edit: (document) => withStep(document, 13, (step) => ({ ...step, actions: [ANSWERED] })),
    refused: [
      {
        path: "steps[13].actions",
        why: "no part of the step names any of them, and the reader gives a part for every block it writes; name each with a marker",
      },
    ],
    same: [0, 13],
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
  // Extras the encoding empties a leaf of still stand where a container of theirs stays, empty or not, since the
  // fold takes only a container every entry of which goes; the writer then gives blocks, which the reader never folds.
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
      ["a media source's extras that are no object", "lost"],
      ["a media source's extras with no key", {}],
    ] as const
  ).map(
    ([name, source]): Case => ({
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
          why: `${NOTHING_LEFT}; [${JSON.stringify(NS)}].extras.source: ${SOURCE_EXTRAS}`,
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

const RESULT_PLACED =
  "a later block of its row names a call the step's rows place already (its own record, or a block before it), and one block writes a result; without the record the results write fresh";
const RESULT_LATE =
  "a later result block of its row stands past a block of another kind, where the reader refuses the row; without the record the results write fresh";
const NOTICE_BEHIND =
  "the notice's row sits before a result row whose tail a turn before this step took, so the writer would carry the notice back ahead of that turn; without the record the notice writes fresh";
const FROM_SHAPE_ROW =
  "the store's api-request-shape row says what the harness sent, and the writer carries that row, not the field";
const TAIL_BEHIND =
  "a turn took the tail of a result row after this one in the file, so the row would carry the blocks back before that turn; without the tail the turn writes fresh";
const RESULT_STRAY =
  "a block of its row names no answered call of the step, which the row would be written without; without the record the results write fresh";
// A result row of several blocks is one row for every result it holds and for the turn read from the blocks after
// them. The walk refuses by path every edit that row cannot carry, so an edited document writes faithfully or
// refuses, never writing a changed row in silence. Each case stands beside its control, the same session in the
// measured one-result form (oneBlockRows), where the edit stands.
const RESULT_SHARED_END =
  "the result shares its row with another call's, and the row carries one time, the holder's; an end apart from it reads back as the row's";
const TAIL_SOURCE =
  "the tail's turn reads with the source its row's marks give, so another source reads back changed; without the tail the turn writes fresh";
const TAIL_TIME =
  "the tail's turn starts when its row does, at the result's end, so another start reads back changed; without the tail the turn writes fresh";
const TAIL_EMPTY =
  "a tail with no block left writes nothing into its row, and the turn would vanish; without the tail the turn writes fresh";
const TAIL_RESULT_PART =
  "a tail's blocks go back after its row's results, where a tool_result reads as a result past the row's others and is refused";
/** The several-block document and its one-result control, read from the hand-authored home. */
async function pair(home: string): Promise<{ several: SessionDocument; control: SessionDocument }> {
  return {
    several: await readSession(SEVERAL_BLOCK_SESSION),
    control: await readSession(await oneBlockSession(home)),
  };
}

function walk(document: SessionDocument) {
  return unsupportedFields(document.trajectory, WORKSPACE, document.blobs);
}

// The one-pass contract over the document: nothing named under a record refused whole, and the reduced walks clean.
function onePass(document: SessionDocument, label: string): void {
  expectOnePass(
    (trajectory) => unsupportedFields(trajectory, WORKSPACE, document.blobs),
    document.trajectory,
    label,
  );
}

function stepsOf(document: SessionDocument): readonly Step[] {
  return document.trajectory.trajectories[0]?.steps ?? [];
}

async function writtenBack(document: SessionDocument, home: string): Promise<SessionDocument> {
  const written = await writeChecked(document, profile(), { home, workspace: WORKSPACE });

  return readSession(written.paths[0] ?? "");
}

// The writer lays rows out by line, so a call's row moved past the shared result row would put an answer before
// its question; the row's record goes whole for any call the row holds, as a one-result row's own goes.
test("a held call's row moved past the shared result row refuses the row's record, as a one-result row's own record refuses", async () => {
  await withScratch(async (home) => {
    const shared = await twoCallSession(join(home, "shared"), true);
    const moved = withStep(shared, 1, (step) =>
      withRecord(
        step,
        withEntry(recordOf(step), (entry) => ({ ...entry, line: 9 }), 1),
      ),
    );
    expect(walk(moved)).toEqual([{ path: recordPath("steps[1].actions[0]"), why: RESULT_LINE }]);

    const control = await twoCallSession(join(home, "control"), false);
    const movedControl = withStep(control, 1, (step) =>
      withRecord(
        step,
        withEntry(recordOf(step), (entry) => ({ ...entry, line: 9 }), 1),
      ),
    );
    expect(walk(movedControl)).toEqual([
      { path: recordPath("steps[1].actions[1]"), why: RESULT_LINE },
    ]);
  });
});

// One row carries one time, so a result sharing it cannot keep an end of its own.
test("a result sharing a row keeps the row's end: an end apart from the holder's is refused by its path, where a one-result row keeps the end it is given", async () => {
  await withScratch(async (home) => {
    const { several, control } = await pair(home);
    const later = "2026-03-04T09:10:02.100Z";
    const edited = withStep(several, 1, (step) =>
      withAction(step, 1, (action) => ({ ...action, end_time: later })),
    );
    expect(walk(edited)).toEqual([
      { path: "steps[1].actions[1].end_time", why: RESULT_SHARED_END },
    ]);

    // The row's own time is the step's end too, so the control moves both, as any edit of a last result's end does.
    const editedControl = withStep(control, 1, (step) => ({
      ...withAction(step, 1, (action) => ({ ...action, end_time: later })),
      end_time: later,
    }));
    expect(walk(editedControl)).toEqual([]);
    const back = await writtenBack(editedControl, join(home, "written"));
    expect(stepsOf(back)[1]?.actions?.[1]?.end_time).toBe(later);
  });
});

// The turn read from a row's trailing blocks starts when the row does and reads with the row's marks; an edit to
// either cannot ride in the row, so the tail goes and the turn writes as a row of its own.
test("a tail whose turn's source or start left the row is refused as a tail, where a one-result row's own turn keeps its start", async () => {
  await withScratch(async (home) => {
    const { several, control } = await pair(home);
    const later = "2026-03-04T09:10:04.500Z";
    expect(walk(withStep(several, 3, (step) => ({ ...step, source: "system" })))).toEqual([
      { path: tailPath(3), why: TAIL_SOURCE },
    ]);
    expect(walk(withStep(several, 3, (step) => ({ ...step, start_time: later })))).toEqual([
      { path: tailPath(3), why: TAIL_TIME },
    ]);

    const editedControl = withStep(control, 3, (step) => ({ ...step, start_time: later }));
    expect(walk(editedControl)).toEqual([]);
    const back = await writtenBack(editedControl, join(home, "written"));
    expect(stepsOf(back)[3]?.start_time).toBe(later);
  });
});

// A tail with nothing left to write would vanish from the row and the document; the tail goes instead.
test("a tail emptied, as given or by its parts' refusals, is refused as a tail, where a one-result row's own turn stands", async () => {
  await withScratch(async (home) => {
    const { several, control } = await pair(home);
    expect(walk(withStep(several, 3, (step) => ({ ...step, content: undefined })))).toEqual([
      { path: tailPath(3), why: TAIL_EMPTY },
    ]);
    expect(walk(withStep(several, 3, (step) => ({ ...step, content: [AUDIO] })))).toEqual([
      { path: "steps[3].content[0]", why: AUDIO_NO_BLOCK },
      { path: tailPath(3), why: TAIL_EMPTY },
    ]);

    const emptiedControl = withStep(control, 3, (step) => ({ ...step, content: undefined }));
    expect(walk(emptiedControl)).toEqual([]);
    const back = await writtenBack(emptiedControl, join(home, "written"));
    expect(stepsOf(back)).toHaveLength(stepsOf(control).length);
  });
});

// The row carries its tail's blocks at its own place in the file; a turn moved past a response, a compaction, or
// another turn would read back before it.
test("a tail moved past a response, or with a turn put between it and its row, is refused as a tail", async () => {
  const several = await readSession(SEVERAL_BLOCK_SESSION);
  const [main, ...rest] = several.trajectory.trajectories;
  const tail = main?.steps[3];
  if (main === undefined || tail === undefined)
    throw new Error("the fixture carries the tail turn");

  const reordered = (steps: Step[]): SessionDocument => ({
    ...several,
    trajectory: { ...several.trajectory, trajectories: [{ ...main, steps }, ...rest] },
  });
  const past = reordered([...main.steps.slice(0, 3), ...main.steps.slice(4), tail]);
  expect(walk(past)).toEqual([{ path: tailPath(4), why: TAIL_PAST }]);

  const prompt: Step = { source: "user", content: [{ type: "text", text: "Also this." }] };
  const between = reordered([...main.steps.slice(0, 3), prompt, ...main.steps.slice(3)]);
  expect(walk(between)).toEqual([{ path: tailPath(4), why: TAIL_PAST }]);
});

// A row carries one turn's blocks after its results: a second turn naming the row stands past the first, a turn,
// and a tool_result among a tail's blocks would read as a misplaced result.
test("a second turn naming one row as its tail stands past the first, and a tool_result among a tail's blocks is refused by its path", async () => {
  const several = await readSession(SEVERAL_BLOCK_SESSION);
  const [main, ...rest] = several.trajectory.trajectories;
  const tail = main?.steps[3];
  if (main === undefined || tail === undefined)
    throw new Error("the fixture carries the tail turn");

  const twice: SessionDocument = {
    ...several,
    trajectory: {
      ...several.trajectory,
      trajectories: [
        { ...main, steps: [...main.steps.slice(0, 4), tail, ...main.steps.slice(4)] },
        ...rest,
      ],
    },
  };
  expect(walk(twice)).toEqual([{ path: tailPath(4), why: TAIL_PAST }]);

  const resultPart: ContentPart = {
    type: "data",
    data: { type: "tool_result", tool_use_id: "toolu_403", content: "x" },
  };
  const withResult = withStep(several, 3, (step) => ({
    ...step,
    content: [...(step.content ?? []), resultPart],
  }));
  expect(walk(withResult)).toEqual([{ path: "steps[3].content[1]", why: TAIL_RESULT_PART }]);
});

// A call's result has one place among the step's rows: its own record's, else the first later block naming it. A
// block naming a call placed already (by its own record, by a block before it in the row, or by another record's
// row) would be written over or dropped with its fields, and so would a block naming no answered call of the
// step: either sends the holder's record whole.
test("a record whose later block names a call placed already, by its own record, by a block before it, or by another record's row, or no answered call of the step, goes whole, where the shared row holding both stands", async () => {
  await withScratch(async (home) => {
    const [a, b, c] = ["toolu_a", "toolu_b", "toolu_c"];
    const control = await twoCallSession(join(home, "control"), false);
    const owned = withStep(control, 1, (step) => namingAfterResults(step, 0, b));
    expect(walk(owned)).toEqual([{ path: recordPath("steps[1].actions[0]"), why: RESULT_PLACED }]);

    const shared = await twoCallSession(join(home, "shared"), true);
    expect(walk(shared)).toEqual([]);
    const twice = withStep(shared, 1, (step) =>
      namingAfterResults(step, 0, b, { cache_control: { type: "ephemeral" } }),
    );
    expect(walk(twice)).toEqual([{ path: recordPath("steps[1].actions[0]"), why: RESULT_PLACED }]);
    onePass(twice, "a call named twice in one row");

    // A later result block naming no call at all is a result the row cannot place, not a block of another kind.
    const unnamed = withStep(shared, 1, (step) =>
      withAction(step, 0, (action) =>
        withRecord(
          action,
          withRow(recordOf(action), (row) =>
            withBlocks(row, (blocks) => [
              ...blocks,
              { type: "tool_result", cache_control: { type: "ephemeral" } },
            ]),
          ),
        ),
      ),
    );
    expect(walk(unnamed)).toEqual([{ path: recordPath("steps[1].actions[0]"), why: RESULT_STRAY }]);
    onePass(unnamed, "a later result naming no call");

    // The reader refuses a row whose result stands past a block of another kind, so a record with one cannot be
    // written back as it is: the writer would hoist the result ahead of the block.
    const late = withStep(shared, 1, (step) =>
      withAction(step, 0, (action) =>
        withRecord(
          action,
          withRow(recordOf(action), (row) =>
            withBlocks(row, (blocks) => [
              blocks[0] as JsonObject,
              { type: "text" },
              blocks[1] as JsonObject,
            ]),
          ),
        ),
      ),
    );
    expect(walk(late)).toEqual([{ path: recordPath("steps[1].actions[0]"), why: RESULT_LATE }]);
    onePass(late, "a later result past a text block");

    // A record refused for a fault of its own frees the call it owned: the valid shared record naming that call
    // keeps it, and the stray's record alone goes.
    const first = stepsOf(control)[1]?.actions?.[0]?.end_time;
    const partner = withStep(control, 1, (step) => ({
      ...withAction(
        namingAfterResults(namingAfterResults(step, 0, b), 1, "toolu_999"),
        1,
        (action) => ({ ...action, end_time: first }),
      ),
      end_time: first,
    }));
    expect(walk(partner)).toEqual([{ path: recordPath("steps[1].actions[1]"), why: RESULT_STRAY }]);
    onePass(partner, "a stray beside a valid shared record");

    // A record naming its own call again is at fault itself, so a valid shared partner naming that call keeps it;
    // the held call's end and the response's end follow the row that holds it.
    const second = stepsOf(control)[1]?.actions?.[1]?.end_time;
    const selfTwice = withStep(control, 1, (step) => ({
      ...withAction(namingAfterResults(namingAfterResults(step, 0, a), 1, a), 0, (action) => ({
        ...action,
        end_time: second,
      })),
      end_time: second,
    }));
    expect(walk(selfTwice)).toEqual([
      { path: recordPath("steps[1].actions[0]"), why: RESULT_PLACED },
    ]);
    onePass(selfTwice, "a record naming its own call again beside a partner naming it");
    const mirror = withStep(control, 1, (step) => ({
      ...withAction(namingAfterResults(namingAfterResults(step, 0, b), 1, b), 1, (action) => ({
        ...action,
        end_time: first,
      })),
      end_time: first,
    }));
    expect(walk(mirror)).toEqual([{ path: recordPath("steps[1].actions[1]"), why: RESULT_PLACED }]);
    onePass(mirror, "a partner naming a call whose record names it again");

    // The line rule reads the head run alone, so a late result reports as late, whatever its call row's line.
    const lateMoved = withStep(late, 1, (step) =>
      withRecord(
        step,
        withEntry(recordOf(step), (entry) => ({ ...entry, line: 9 }), 1),
      ),
    );
    expect(walk(lateMoved)).toEqual([
      { path: recordPath("steps[1].actions[0]"), why: RESULT_LATE },
    ]);

    const three = await callsSession(
      join(home, "three"),
      [a, b, c],
      [{ ids: [a, c] }, { ids: [b] }],
    );
    expect(walk(three)).toEqual([]);
    const across = withStep(three, 1, (step) => namingAfterResults(step, 1, c));
    expect(walk(across)).toEqual([{ path: recordPath("steps[1].actions[1]"), why: RESULT_PLACED }]);
    onePass(across, "a call named by two records' rows");

    const dropped = withStep(shared, 1, (step) => ({
      ...step,
      content: (step.content ?? []).filter(
        (part) => part.type !== "action" || part.action_id !== "toolu_b",
      ),
      actions: (step.actions ?? []).filter((action) => action.action_id !== "toolu_b"),
    }));
    expect(unsupportedFields(dropped.trajectory, WORKSPACE, dropped.blobs)).toEqual([
      { path: recordPath("steps[1].actions[0]"), why: RESULT_STRAY },
    ]);
  });
});

// A record the plan refuses leaves it whole: its row is held for no tail and its results are timed as fresh ones,
// on the first pass as on the second, so nothing stands on the first pass that the second would refuse.
test("a refused shared record holds its row for no tail and times no result: the tail naming the row goes with it, and nothing else does", async () => {
  const several = await readSession(SEVERAL_BLOCK_SESSION);
  const stray = (step: Step): Step => namingAfterResults(step, 0, "toolu_999");
  const main = withStep(several, 2, stray);
  expect(walk(main)).toEqual([
    { path: recordPath("steps[2].actions[0]"), why: RESULT_STRAY },
    { path: tailPath(3), why: TAIL_UNHELD },
  ]);
  onePass(main, "a stray block on the tail's row");

  // The sidechain's record holds the first and third results and a stray; the second writes fresh, at an end of
  // its own, the response's. With the refused record still in the plan the second result would sit last and the
  // end would stand, where the plan without it puts the third result last, at its own earlier end.
  const [, response, after] = several.trajectory.trajectories[1]?.steps ?? [];
  const later = after?.start_time;
  if (response === undefined || later === undefined)
    throw new Error("the sidechain carries a step after its response");
  const sidechain = withStep(
    several,
    1,
    (step) => ({
      ...withAction(
        withAction(step, 0, (action) =>
          withRecord(
            action,
            withRow(recordOf(action), (row) =>
              withBlocks(row, (blocks) => [
                blocks[0] as JsonObject,
                blocks[2] as JsonObject,
                { tool_use_id: "toolu_999", type: "tool_result" },
              ]),
            ),
          ),
        ),
        1,
        (action) => ({ ...action, end_time: later }),
      ),
      end_time: later,
    }),
    1,
  );
  expect(walk(sidechain)).toEqual([
    { path: `trajectories[1].${recordPath("steps[1].actions[0]")}`, why: RESULT_STRAY },
    { path: "trajectories[1].steps[1].end_time", why: RESULT_END },
  ]);
  onePass(sidechain, "a stray block on the three-result row");
});

// A result without an end writes at the time of the result before it, else the step's start, and a result sharing
// its row keeps that time, the row's; the rule holds the result to the time the row is written at, not to an end
// the holder never named.
test("a result sharing a row whose holder names no end keeps the time the row is written at, the step's start, where the one-result control keeps its own end", async () => {
  await withScratch(async (home) => {
    const shared = await twoCallSession(join(home, "shared"), true);
    const start = stepsOf(shared)[1]?.start_time;
    const untimed = (document: SessionDocument, end: string | undefined): SessionDocument =>
      withStep(document, 1, (step) => ({
        ...withAction(
          withAction(step, 0, ({ end_time: _end, ...action }) => action),
          1,
          (action) => ({ ...action, end_time: end }),
        ),
        end_time: end,
      }));
    const atStart = untimed(shared, start);
    expect(walk(atStart)).toEqual([]);
    const back = await writtenBack(atStart, join(home, "written"));
    expect([
      ...(stepsOf(back)[1]?.actions ?? []).map((action) => action.end_time),
      stepsOf(back)[1]?.end_time,
    ]).toEqual([start, start, start]);

    const control = await twoCallSession(join(home, "control"), false);
    const own = stepsOf(control)[1]?.actions?.[1]?.end_time;
    const controlUntimed = untimed(control, own);
    expect(walk(controlUntimed)).toEqual([]);
    const controlBack = await writtenBack(controlUntimed, join(home, "control-written"));
    expect(stepsOf(controlBack)[1]?.actions?.map((action) => action.end_time)).toEqual([
      start,
      own,
    ]);
  });
});

// The rows carry their tails in the file's order: a turn naming a row before one whose tail a turn took already
// would read back before that turn.
test("a tail naming a result row before one whose tail a turn took already is refused as a tail, where the tails in the rows' order stand", async () => {
  await withScratch(async (home) => {
    const [a, b] = ["toolu_a", "toolu_b"];
    const tailed = await callsSession(
      join(home, "tailed"),
      [a, b],
      [a, b].map((id) => ({ ids: [id], after: [{ type: "text", text: `After ${id}.` }] })),
    );
    const texts = (document: SessionDocument) =>
      stepsOf(document).map((step) =>
        step.content?.map((part) => part.type === "text" && part.text),
      );
    expect(walk(tailed)).toEqual([]);
    const back = await writtenBack(tailed, join(home, "written"));
    expect(texts(back)).toEqual(texts(tailed));

    const swapTails = (document: SessionDocument): SessionDocument =>
      withTrajectory(document, 0, (entry) => ({
        ...entry,
        steps: [...entry.steps.slice(0, 2), ...entry.steps.slice(2).toReversed()],
      }));
    const swapped = swapTails(tailed);
    expect(walk(swapped)).toEqual([{ path: tailPath(3), why: TAIL_BEHIND }]);
    onePass(swapped, "tails in the other order");

    // Two rows at one line and one time are ordered as the writer breaks the tie, by call order, and their tails
    // are held to that order too.
    const steps = stepsOf(tailed);
    const at = steps[2]?.start_time;
    const firstAction = steps[1]?.actions?.[0];
    const line = firstAction === undefined ? undefined : entriesOf(recordOf(firstAction))[0]?.line;
    if (at === undefined || typeof line !== "number")
      throw new Error("the first tail has a start and a line");
    const tied = withStep(
      withStep(tailed, 3, (step) => ({ ...step, start_time: at })),
      1,
      (step) => ({
        ...withAction(step, 1, (action) => ({
          ...withRecord(
            action,
            withRow(
              withEntry(recordOf(action), (entry) => ({ ...entry, line })),
              (row) => ({ ...row, timestamp: at }),
            ),
          ),
          end_time: at,
        })),
        end_time: at,
      }),
    );
    expect(walk(tied)).toEqual([]);
    const tiedBack = await writtenBack(tied, join(home, "tied"));
    expect(texts(tiedBack)).toEqual(texts(tailed));
    const tiedSwapped = swapTails(tied);
    expect(walk(tiedSwapped)).toEqual([{ path: tailPath(3), why: TAIL_BEHIND }]);
    onePass(tiedSwapped, "tied tails in the other order");
  });
});

// The reader folds a response's results into its step, so a notice the file held among those rows reads as the
// step after the response, or after the tail read from a result row before it; the writer puts it back where the
// file had it, so the response's span of rows stays open across its tails (which write no row of their own), and a
// side row before the notice stays before the one at the next result row, the last shape the header reads.
test("a notice between a result row with a tail and the response's next result row writes back to its line, with the shape rows around it in order, as without the tail", async () => {
  await withScratch(async (home) => {
    const [a, b] = ["toolu_a", "toolu_b"];
    const rows = (tail: boolean): ResultRowSpec[] => [
      { ids: [a], after: tail ? [{ type: "text", text: "After a." }] : [] },
      {
        ids: [b],
        before: [
          shapeRow("First prompt.", "2026-03-04T09:00:02.200Z"),
          noticeRow(uuidAt(9), "2026-03-04T09:00:02.500Z", "between"),
          shapeRow("Second prompt.", "2026-03-04T09:00:02.800Z"),
        ],
      },
    ];
    for (const [dir, tail] of [
      ["control", false],
      ["tailed", true],
    ] as const) {
      const session = await callsSession(join(home, dir), [a, b], rows(tail));
      expect(session.trajectory.trajectories[0]?.trajectory.agent.system_instructions).toBe(
        "Second prompt.",
      );
      expect(walk(session)).toEqual([]);
      await expectWrittenByteEqual(session, sessionPath(join(home, dir)), join(home, `${dir}-out`));
    }
  });
});

// A notice the file held between a call row and its result row reads after the response, before the tail the
// result row's trailing blocks read as; it goes back to its line on write, between none of the response's result
// rows and the turns after them, so the row stays open for its tail.
test("a notice between a call row and its result row with a tail leaves the row open for the tail: the session walks clean and writes back byte for byte, as without the tail", async () => {
  await withScratch(async (home) => {
    for (const [dir, tail] of [
      ["control", false],
      ["tailed", true],
    ] as const) {
      const session = await callsSession(
        join(home, dir),
        ["toolu_a"],
        [
          {
            ids: ["toolu_a"],
            before: [noticeRow(uuidAt(9), "2026-03-04T09:00:01.500Z", "between")],
            after: tail ? [{ type: "text", text: "After a." }] : [],
          },
        ],
      );
      expect(stepsOf(session).map((step) => step.source)).toEqual(
        tail ? ["user", "agent", "system", "user"] : ["user", "agent", "system"],
      );
      expect(walk(session)).toEqual([]);
      await expectWrittenByteEqual(session, sessionPath(join(home, dir)), join(home, `${dir}-out`));
    }
  });
});

// A fresh turn (no record) emits a row at the end of the rows before it, so it closes the response's span: a notice
// after it in the document cannot go back among the response's rows, and the last shape the header reads changes
// with it. The walk reads the rows by the writer's own emission rule, so it names the header field on pass one
// where the written file would change it in silence, and the reduced document reads back in step order. A tail the
// walk refuses makes the same fresh turn of its step.
test("a fresh turn between a response and a notice closes the response's span, as the writer does: the header's shape is named on pass one and the steps read back in order", async () => {
  await withScratch(async (home) => {
    const [a, b] = ["toolu_a", "toolu_b"];
    const shaped = (ids: readonly string[], spec: Partial<ResultRowSpec>): ResultRowSpec => ({
      ids,
      ...spec,
      before: [
        shapeRow("First prompt.", "2026-03-04T09:00:01.200Z"),
        noticeRow(uuidAt(9), "2026-03-04T09:00:01.500Z", "between"),
        shapeRow("Second prompt.", "2026-03-04T09:00:01.800Z"),
      ],
    });
    const fresh: Step = { source: "user", content: [{ type: "text", text: "Also this." }] };
    const inserted = (document: SessionDocument, at: number, step: Step): SessionDocument =>
      withTrajectory(document, 0, (entry) => ({
        ...entry,
        steps: [...entry.steps.slice(0, at), step, ...entry.steps.slice(at)],
      }));
    const instructionsOf = (document: SessionDocument) =>
      document.trajectory.trajectories[0]?.trajectory.agent.system_instructions;
    const readBack = async (document: SessionDocument, dir: string) => {
      const back = await writtenBack(document, join(home, dir));

      return {
        sources: stepsOf(back).map((step) => step.source),
        instructions: instructionsOf(back),
      };
    };

    const session = await callsSession(join(home, "fresh"), [a], [shaped([a], {})]);
    expect(instructionsOf(session)).toBe("Second prompt.");
    const edited = inserted(session, 2, fresh);
    expect(walk(edited)).toEqual([{ path: "agent.system_instructions", why: FROM_SHAPE_ROW }]);
    onePass(edited, "a fresh turn before a notice");
    const reduced = withHeader(edited, (header) => ({
      ...header,
      agent: omit(header.agent, ["system_instructions"]),
    }));
    expect(await readBack(reduced, "fresh-out")).toEqual({
      sources: ["user", "agent", "user", "system"],
      instructions: "First prompt.",
    });

    const tailed = await callsSession(
      join(home, "tailed"),
      [a, b],
      [{ ids: [a], after: [{ type: "text", text: "After a." }] }, shaped([b], {})],
    );
    expect(walk(tailed)).toEqual([]);
    const refusedTail = withStep(tailed, 2, (step) => ({
      ...step,
      start_time: "2026-03-04T09:00:02.250Z",
    }));
    expect(walk(refusedTail)).toEqual([
      { path: tailPath(2), why: TAIL_TIME },
      { path: "agent.system_instructions", why: FROM_SHAPE_ROW },
    ]);
    onePass(refusedTail, "a refused tail before a notice");
    const reducedTail = withHeader(
      withStep(refusedTail, 2, (step) => ({ ...step, extensions: undefined })),
      (header) => ({ ...header, agent: omit(header.agent, ["system_instructions"]) }),
    );
    expect(await readBack(reducedTail, "tailed-out")).toEqual({
      sources: ["user", "agent", "user", "system"],
      instructions: "First prompt.",
    });
  });
});

// The cursors a tail leaves (the row it took, the rank it closed to) belong to the span it took them in: a later
// span, a second response's rows or a compaction's boundary and summary, starts with none, so a notice going back
// among its rows is judged against that span alone, whatever lines the records put the earlier rows at.
test("a notice going back among a later span's rows is judged by that span alone, after a tail took a row whose record puts it past the notice", async () => {
  await withScratch(async (home) => {
    const tailed: ResultRowSpec = { ids: ["toolu_a"], after: [{ type: "text", text: "After a." }] };
    const notice = noticeRow(uuidAt(9), "2026-03-04T09:00:03.500Z", "between");
    const spans = {
      response: [
        textRow("msg_two", 0, "First.", uuidAt(7), "2026-03-04T09:00:03.000Z"),
        notice,
        textRow("msg_two", 1, "Second.", uuidAt(8), "2026-03-04T09:00:04.000Z"),
      ],
      compaction: [
        boundaryRow(uuidAt(7), "2026-03-04T09:00:03.000Z"),
        notice,
        summaryRow(uuidAt(8), "2026-03-04T09:00:04.000Z", "What was said so far."),
      ],
    };
    for (const [name, after] of Object.entries(spans)) {
      const session = await callsSession(join(home, name), ["toolu_a"], [tailed], after);
      const sources = stepsOf(session).map((step) => step.source);
      expect(sources).toEqual([
        "user",
        "agent",
        "user",
        name === "response" ? "agent" : "system",
        "system",
      ]);
      expect(walk(session)).toEqual([]);
      const past = withStep(session, 1, (step) =>
        withAction(step, 0, (action) =>
          withRecord(
            action,
            withEntry(recordOf(action), (entry) => ({ ...entry, line: 9 })),
          ),
        ),
      );
      expect(walk(past)).toEqual([]);
      const back = await writtenBack(past, join(home, `${name}-out`));
      expect(stepsOf(back).map((step) => step.source)).toEqual(sources);
    }
  });
});

// A notice goes back to its line, so it closes the open result rows at or before that line, and it cannot go back
// ahead of a tail a turn before it took: a document that swaps a notice and a tail across each other's rows reads
// back in step order, or refuses, never swapped in silence.
test("a notice and a tail swapped across each other's rows read back in step order or refuse: the notice closes the rows at or before its line, and one behind a taken tail loses its record", async () => {
  await withScratch(async (home) => {
    const [a, b] = ["toolu_a", "toolu_b"];
    const swapLast = (document: SessionDocument): SessionDocument =>
      withTrajectory(document, 0, (entry) => ({
        ...entry,
        steps: [...entry.steps.slice(0, -2), ...entry.steps.slice(-2).toReversed()],
      }));
    const sourcesBack = async (document: SessionDocument, dir: string) =>
      stepsOf(await writtenBack(document, join(home, dir))).map((step) => step.source);

    // The notice after the tailed row: swapped, the tail's row is closed by the notice, so the tail goes.
    const after = await callsSession(
      join(home, "after"),
      [a, b],
      [
        { ids: [a], after: [{ type: "text", text: "After a." }] },
        { ids: [b], before: [noticeRow(uuidAt(9), "2026-03-04T09:00:02.500Z", "between")] },
      ],
    );
    expect(stepsOf(after).map((step) => step.source)).toEqual(["user", "agent", "user", "system"]);
    const noticeFirst = swapLast(after);
    expect(walk(noticeFirst)).toEqual([{ path: tailPath(3), why: TAIL_PAST }]);
    onePass(noticeFirst, "a notice moved before the tail of a row before it");
    const reducedTail = withStep(noticeFirst, 3, (step) => ({ ...step, extensions: undefined }));
    expect(await sourcesBack(reducedTail, "after-out")).toEqual([
      "user",
      "agent",
      "system",
      "user",
    ]);

    // The notice before the tailed row: swapped, the tail took the row the notice would go back ahead of, so the
    // notice's record goes and the notice writes fresh after the tail.
    const before = await callsSession(
      join(home, "before"),
      [a],
      [
        {
          ids: [a],
          before: [noticeRow(uuidAt(9), "2026-03-04T09:00:01.500Z", "between")],
          after: [{ type: "text", text: "After a." }],
        },
      ],
    );
    const tailFirst = swapLast(before);
    expect(walk(tailFirst)).toEqual([{ path: recordPath("steps[3]"), why: NOTICE_BEHIND }]);
    onePass(tailFirst, "a notice moved after the tail of a row after it");
    const reducedNotice = withStep(tailFirst, 3, (step) => ({ ...step, extensions: undefined }));
    expect(await sourcesBack(reducedNotice, "before-out")).toEqual([
      "user",
      "agent",
      "user",
      "system",
    ]);
  });
});

// The harness's meta row gives its tail's texts the meta mark, whatever the step says of itself: a summary mark on
// the harness's turn after it is no mark of that row, where the source rule alone would let it stand.
test("a mark on a tail's text after the harness's meta result row is judged by the row: the meta mark stands, a summary mark is refused", async () => {
  await withScratch(async (home) => {
    const meta = await callsSession(
      join(home, "meta"),
      ["toolu_a"],
      [{ ids: ["toolu_a"], after: [{ type: "text", text: "After it." }], over: { isMeta: true } }],
    );
    expect(stepsOf(meta)[2]?.source).toBe("system");
    expect(walk(meta)).toEqual([]);
    const back = await writtenBack(meta, join(home, "written"));
    expect(withoutNamespace(stepsOf(back), ["steps"])).toEqual(
      withoutNamespace(stepsOf(meta), ["steps"]),
    );

    const summary = withStep(meta, 2, (step) => ({
      ...step,
      content: (step.content ?? []).map((part) => ({
        ...part,
        extensions: { [NS]: { ...part.extensions?.[NS], injected: { kind: "compact_summary" } } },
      })),
    }));
    expect(walk(summary)).toEqual([
      {
        path: `steps[2].content[0].extensions[${JSON.stringify(NS)}].injected`,
        why: MARK_NOT_CARRIED,
      },
    ]);
  });
});

// A tail's text carries the mark its row gives, the result row's kind (none for the person's), whatever the step
// says of itself.
test("a mark on a tail's text is judged by the row it goes back into, not the turn's source", async () => {
  const several = await readSession(SEVERAL_BLOCK_SESSION);
  const marked = withStep(several, 3, (step) => ({
    ...step,
    content: (step.content ?? []).map((part) => ({
      ...part,
      extensions: { [NS]: { ...part.extensions?.[NS], injected: { kind: "meta" } } },
    })),
  }));
  expect(unsupportedFields(marked.trajectory, WORKSPACE, several.blobs)).toEqual([
    {
      path: `steps[3].content[0].extensions[${JSON.stringify(NS)}].injected`,
      why: MARK_NOT_CARRIED,
    },
  ]);
});

// The row is timed as the writer times it: the holder's end, else the result before it, else the step's start;
// a tail's start must be that time, whichever rule gives it.
test("a tail's start is checked against the time the row is written at when its result carries no end", async () => {
  await withScratch(async (home) => {
    const { several, control } = await pair(home);
    const untimed = withStep(several, 2, (step) =>
      withAction(step, 0, ({ end_time: _end, ...action }) => action),
    );
    expect(unsupportedFields(untimed.trajectory, WORKSPACE, several.blobs)).toEqual([
      { path: "steps[2].end_time", why: RESULT_END },
      { path: tailPath(3), why: TAIL_TIME },
    ]);

    const untimedControl = withStep(control, 2, (step) =>
      withAction(step, 0, ({ end_time: _end, ...action }) => action),
    );
    expect(unsupportedFields(untimedControl.trajectory, WORKSPACE, control.blobs)).toEqual([
      { path: "steps[2].end_time", why: RESULT_END },
    ]);
  });
});

// Any step between the row's results and its tail would read back on the other side of the row's blocks, the
// harness's own included.
test("a tail with the harness's own step between it and its row is refused as a tail", async () => {
  const several = await readSession(SEVERAL_BLOCK_SESSION);
  const [main, ...rest] = several.trajectory.trajectories;
  if (main === undefined) throw new Error("the fixture carries a main trajectory");

  const meta: Step = {
    source: "system",
    content: [
      { type: "text", text: "META MESSAGE", extensions: { [NS]: { injected: { kind: "meta" } } } },
    ],
  };
  const between = {
    ...several.trajectory,
    trajectories: [
      { ...main, steps: [...main.steps.slice(0, 3), meta, ...main.steps.slice(3)] },
      ...rest,
    ],
  };
  expect(unsupportedFields(between, WORKSPACE, several.blobs)).toEqual([
    { path: tailPath(4), why: TAIL_PAST },
  ]);
});
test.each(CARRIED_CASES)(
  "a value the rows would change is refused where it stands: $name",
  expectRefused,
);

function withArguments(document: SessionDocument, more: JsonObject): SessionDocument {
  return withStep(document, 6, (step) =>
    withAction(step, 0, (action) => ({ ...action, arguments: { ...action.arguments, ...more } })),
  );
}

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

// Claude Code's JSONL keeps a lone surrogate as its escape, so a string is held to no encoding here.
test("a lone surrogate in a call's arguments is written and read back as given", async () => {
  const given = withArguments(fixture(), { text: "half \ud83d of a pair" });
  await withScratch(async (home) => {
    const written = await writeChecked(given, profile(), { home, workspace: WORKSPACE });
    const back = (await readSession(written.paths[0] ?? "")).trajectory;
    expect(stepOf(back, [0, 6])?.actions?.[0]?.arguments).toEqual(
      stepOf(given.trajectory, [0, 6])?.actions?.[0]?.arguments,
    );
  });
});

test("a zero and the largest exact integer are written as given", async () => {
  const given = withArguments(fixture(), { offset: 0, limit: 2 ** 53 - 1 });
  await withScratch(async (home) => {
    const written = await writeChecked(given, profile(), { home, workspace: WORKSPACE });
    const back = (await readSession(written.paths[0] ?? "")).trajectory;
    expect(stepOf(back, [0, 6])?.actions?.[0]?.arguments).toEqual(
      stepOf(given.trajectory, [0, 6])?.actions?.[0]?.arguments,
    );
  });
});

// Only a text part carries an injected kind back, so a kind on an image part is refused by its path; what is left
// (no kind on a text part) is written as the meta row, which the reader never folds.
test("a system step whose injected kind rides on an image part is refused there and written as its text says", async () => {
  const document = withSplitSummary(fixture(), () => []);
  const given = {
    ...withStep(document, 15, (step) => ({
      ...step,
      content: [
        {
          type: "image",
          source: { digest: DIGEST, media_type: "image/png", size_bytes: BYTES.byteLength },
          extensions: { [NS]: { injected: { kind: "compact_summary" } } },
        },
        { type: "text", text: "what was said so far" },
      ],
    })),
    blobs: new Map([...document.blobs, [DIGEST, BYTES]]),
  };
  const walk = (document: AtifTrajectory) => unsupportedFields(document, WORKSPACE, given.blobs);
  await withScratch(async (home) => {
    const refused = await refusedFields(() =>
      writeSession(given, profile(), { home: join(home, "given"), workspace: WORKSPACE }),
    );
    expect(refused).toEqual([
      {
        path: "steps[15].content[0].extensions",
        why: `${NOTHING_LEFT}; [${JSON.stringify(NS)}].injected: ${NAMESPACE_KEY}`,
      },
    ]);
    const { reduced } = expectOnePass(walk, given.trajectory, "a kind on an image part");
    const written = await writeChecked({ ...given, trajectory: reduced }, profile(), {
      home: join(home, "reduced"),
      workspace: WORKSPACE,
    });
    const back = (await readSession(written.paths[0] ?? "")).trajectory;
    const row = entriesOf(recordOf(stepOf(back, [0, 15]) as Step))[0]?.row as JsonObject;
    expect([
      back.trajectories[0]?.steps.length,
      stepOf(back, [0, 14])?.compaction?.summary,
      row.isMeta,
      row.isCompactSummary,
    ]).toEqual([reduced.trajectories[0]?.steps.length, undefined, true, undefined]);
  });
});

// The writer gives a compact summary step of one plain text part a string row, which the reader folds into the
// open boundary; blocks (two text parts, or extras on one) it never folds, so such a step stands as its own.
test("a compact summary step of two text parts after a summaryless compaction is written as its own row", async () => {
  const document = withSplitSummary(fixture(), () => []);
  const given = withStep(document, 15, (step) => ({
    ...step,
    content: [...(step.content ?? []), { type: "text", text: "and more" }],
  }));
  await withScratch(async (home) => {
    const written = await writeChecked(given, profile(), { home, workspace: WORKSPACE });
    const back = (await readSession(written.paths[0] ?? "")).trajectory;
    expect([
      back.trajectories[0]?.steps.length,
      stepOf(back, [0, 14])?.compaction?.summary,
    ]).toEqual([given.trajectory.trajectories[0]?.steps.length, undefined]);
  });
});

// The walk judges whether a record's rows restore in place by the identities the writer's blocks carry, so a
// tool_use block the reader kept as data (no name or input) must read alike on both sides.
test("a tool_use block kept as a data part carries its call id in both identity readings", () => {
  const part: ContentPart = { type: "data", data: { type: "tool_use", id: "toolu_x" } };
  const identities = blockIdentities(identityBlocksOf([part]));
  expect([identities, blockIdentities([blockOfPart(part, [], new Map())])]).toEqual([
    ["call:toolu_x"],
    ["call:toolu_x"],
  ]);
});

// Extras with an empty container alone are extras all the same: the writer gives blocks, which the reader never
// folds, so the step stands as its own row.
test("a compact summary step whose text carries extras of an empty list is written as its own row", async () => {
  const document = withSplitSummary(fixture(), () => []);
  const given = withStep(document, 15, (step) => ({
    ...step,
    content: [
      {
        type: "text",
        text: "what was said so far",
        extensions: {
          [NS]: { injected: { kind: "compact_summary" }, extras: { type: "text", nested: [] } },
        },
      },
    ],
  }));
  await withScratch(async (home) => {
    const written = await writeChecked(given, profile(), { home, workspace: WORKSPACE });
    expectOwnRow("compact_summary")(
      given.trajectory,
      (await readSession(written.paths[0] ?? "")).trajectory,
    );
  });
});

// A media source's extras with a key ride beside the digest and come back.
test("a media source's extras with a key come back beside the digest", async () => {
  const given = {
    ...withStep(fixture(), 8, (step) => ({
      ...step,
      content: [
        ...(step.content ?? []),
        {
          type: "image",
          source: { digest: DIGEST, media_type: "image/png", size_bytes: BYTES.byteLength },
          extensions: { [NS]: { extras: { source: { label: "ok" } } } },
        },
      ],
    })),
    blobs: new Map([...fixture().blobs, [DIGEST, BYTES]]),
  };
  await withScratch(async (home) => {
    const written = await writeChecked(given, profile(), { home, workspace: WORKSPACE });
    const back = (await readSession(written.paths[0] ?? "")).trajectory;
    expect(stepOf(back, [0, 8])?.content?.[1]?.extensions).toEqual({
      [NS]: { extras: { source: { label: "ok" } } },
    });
  });
});

// A result block past a person's opening writes as given, so a content the reader holds to text or blocks is
// named where it sits: the content itself, whatever the validator names under it (a block missing its type is a
// property the document does not hold, which no drop could remove), the block standing without it. The walk alone
// is held here, since the written row would answer no call.
test.each([
  ["an object", { text: "unreadable" }],
  ["a block without a type", [{}]],
  ["a block whose type is a number", [{ type: 3, text: "bad" }]],
])(
  "a user turn carrying a tool_result payload whose content is %s is refused at that content, once",
  async (_what, content) => {
    const given = withStep(fixture(), 8, (step) => ({
      ...step,
      content: [
        ...(step.content ?? []),
        {
          type: "data",
          data: { type: "tool_result", tool_use_id: "toolu_x", content },
        } as unknown as ContentPart,
      ],
    }));
    await withScratch(async (home) => {
      const fields = await refusedFields(() =>
        writeSession(given, profile(), { home, workspace: WORKSPACE }),
      );
      expect(fields.map((field) => [field.path, field.why])).toEqual([
        ["steps[8].content[1].data.content", RESULT_CONTENT],
      ]);
      expectOnePass(
        (document) => unsupportedFields(document, WORKSPACE, given.blobs),
        given.trajectory,
        "a malformed result content",
      );
    });
  },
);

// The same content under a call's output names the content alone: the part stands without it, so the call stays
// answered and keeps its flag, its end, and its retained row, which a refusal of the whole part would have taken
// (the result row then written fresh, the flag and the end gone with it).
test("a call's output holding a tool_result payload whose content is neither text nor blocks keeps the call answered", async () => {
  await expectRefused({
    name: "a malformed result content under a call's output",
    edit: (document) =>
      withStep(document, 11, (step) =>
        withAction(step, 0, (action) => ({
          ...action,
          output: [
            {
              type: "data",
              data: { type: "tool_result", tool_use_id: "toolu_x", content: { text: "bad" } },
            },
          ] as unknown as Action["output"],
        })),
      ),
    refused: [{ path: "steps[11].actions[0].output[0].data.content", why: RESULT_CONTENT }],
    same: [0, 11],
  });
});

// A result whose record went (a fresh result) is written at the last line the step's rows and recorded results
// reach, after a recorded result at that line only by call order, so the end the rows give back is the recorded
// second result's, the step's own, and nothing is refused; a walk placing the fresh result past every row read
// the end as the first result's and refused the step's end. The sidechain's step 4 answers two calls, its second
// result at line 9.
test("a response whose first result lost its record keeps its end, which the recorded second result still carries", async () => {
  const given = withStep(
    fixture(),
    3,
    (step) => withAction(step, 0, (action) => omit(action, ["extensions"])),
    1,
  );
  await withScratch(async (home) => {
    const written = await writeChecked(given, profile(), { home, workspace: WORKSPACE });
    const back = (await readSession(written.paths[0] ?? "")).trajectory;
    expect(stepOf(back, [1, 3])?.end_time).toBe(stepOf(given.trajectory, [1, 3])?.end_time);
  });
});

const SYNTHETIC_RESPONSE =
  "the synthetic model marks the harness's own row, which the reader gives back as a system step marked synthetic; a response names the model that wrote it, else the trajectory's stands in";
const SYNTHETIC_EMPTY =
  "the harness's own response row holds a block, and no part of this step would stand, so the step has no row";

const OWN_ROWS_DOCUMENT = await readSession(OWN_ROWS_SESSION);

// A case on the own-rows fixture: step `at` edited, and what it reads back as, through the step and its row.
function ownRowCase(
  name: string,
  at: number,
  edit: Edit<Step>,
  refused: readonly Refusal[],
  back: (step: Step | undefined, row: JsonObject | undefined) => unknown,
  expected: unknown,
): Case {
  return {
    name,
    document: () => structuredClone(OWN_ROWS_DOCUMENT),
    edit: (document) => withStep(document, at, edit),
    refused,
    back: (_reduced, read) => {
      const step = stepOf(read, [0, at]);
      const row = entriesOf(recordOf(step as Step))[0]?.row as JsonObject | undefined;
      expect(back(step, row), name).toEqual(expected);
    },
  };
}

const modelOf = (row: JsonObject | undefined) => (row?.message as JsonObject | undefined)?.model;

// The harness's own response row (GAPS synthetic-row) comes back by the rule the reader read it with, and what no
// row would give back is refused: a user step over it maps to a user row (its record goes whole, a fresh user row
// is written); a text marked otherwise loses its mark (the row carries synthetic back); a step left with no part
// has no row; a response or the trajectory's agent naming the synthetic model goes whole at its model (one path,
// its keys unjudged), and a response record holding such a row is off its shape; a fresh step marked synthetic
// has no row of its own and writes as a meta row.
const OWN_ROW_CASES: Case[] = [
  ownRowCase(
    "a user step over the row",
    3,
    (step) => ({
      ...step,
      source: "user",
      content: [omit(step.content?.[0] as ContentPart, ["extensions"]) as ContentPart],
    }),
    [wholeRecord("steps[3]", rowReplaced("user", "synthetic"))],
    (step, row) => [step?.source, row?.type, row?.isApiErrorMessage],
    ["user", "user", undefined],
  ),
  ownRowCase(
    "a text marked meta over the row",
    3,
    (step) =>
      withPart(step, 0, (part) => ({
        ...part,
        extensions: { [NS]: { injected: { kind: "meta" } } },
      })),
    [markGone("steps[3].content[0]")],
    (step, row) => [injectedKindOf(step?.content?.[0] as ContentPart), row?.isApiErrorMessage],
    ["synthetic", true],
  ),
  ownRowCase(
    "the step left with no part",
    3,
    (step) => omit(step, ["content"]),
    [{ path: "steps[3]", why: SYNTHETIC_EMPTY }],
    (step) => step?.content?.map((part) => (part.type === "text" ? part.text : part.type)),
    ["Try again."],
  ),
  ownRowCase(
    "a response naming the synthetic model, with a key beside the name",
    1,
    (step) => ({ ...step, model: { name: "<synthetic>", provider: "example" } }),
    [{ path: "steps[1].model", why: SYNTHETIC_RESPONSE }],
    (step, row) => [step?.model, modelOf(row), row?.uuid],
    [{ name: "example-model" }, "example-model", "00000000-0000-4000-8000-000000000502"],
  ),
  ownRowCase(
    "a response over the harness's own row",
    3,
    (step) => ({ ...step, source: "agent", model: { name: "<synthetic>" } }),
    [
      wholeRecord("steps[3]", outOfShape("entries[0].row.isApiErrorMessage: must NOT be valid")),
      { path: "steps[3].model", why: SYNTHETIC_RESPONSE },
      { path: `steps[3].content[0].extensions["${NS}"].injected`, why: MARK_NOT_CARRIED },
    ],
    (step, row) => [step?.source, step?.model, modelOf(row)],
    ["agent", { name: "example-model" }, "example-model"],
  ),
  ownRowCase(
    "a fresh step marked synthetic",
    10,
    (step) => omit(step, ["extensions"]),
    [{ path: `steps[10].content[0].extensions["${NS}"].injected`, why: MARK_NOT_CARRIED }],
    (step, row) => [step?.source, injectedKindOf(step?.content?.[0] as ContentPart), row?.isMeta],
    ["system", "meta", true],
  ),
  {
    name: "the trajectory's agent naming the synthetic model, with a key beside the name",
    document: () => structuredClone(OWN_ROWS_DOCUMENT),
    edit: (document) =>
      withHeader(document, (header) => ({
        ...header,
        agent: { ...header.agent, model: { name: "<synthetic>", provider: "example" } },
      })),
    refused: [{ path: "agent.model", why: SYNTHETIC_RESPONSE }],
    back: (_reduced, read) => {
      expect(read.trajectories[0]?.trajectory.agent.model).toEqual({ name: "example-model" });
    },
  },
];

test.each(OWN_ROW_CASES)("the harness's own response row holds its kind: $name", expectRefused);
