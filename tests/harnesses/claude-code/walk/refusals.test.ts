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
import type { SessionDocument } from "../../../../src/harnesses/contract/records/records.ts";
import type { JsonObject } from "../../../../src/shared/json.ts";
import { withoutNamespace } from "../../census/record-contract.ts";
import { AGENT_ID, SESSION_ID, WORKSPACE } from "../harness/fixtures.ts";
import {
  AUDIO,
  BYTES,
  type Case,
  DIGEST,
  type Extended,
  entriesOf,
  expectIds,
  expectOwnRow,
  expectRefused,
  FIXTURE_VERSION,
  NS,
  recordOf,
  recordPath,
  stepOf,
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

// The result row of step 6's call toolu_001, which a turn's tail may name.
const RESULT_ROW = "00000000-0000-4000-8000-000000000009";

// A tail the namespace holds alone goes with the map, the fold lifting the one key to the extensions.
function tailGone(step: number): string {
  return `steps[${step}].extensions`;
}

// `step` with `tail` under verbatim's namespace, its record kept or taken away.
function withTail(step: Step, tail: unknown, record = true): Step {
  const { record: own, ...rest } = (step.extensions?.[NS] ?? {}) as JsonObject;
  const payload = { ...rest, ...(record && own !== undefined ? { record: own } : {}), tail };

  return { ...step, extensions: { ...step.extensions, [NS]: payload as JsonObject } };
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
    refused: [wholeRecord("steps[8]")],
    walked: [`steps[8].extensions["${NS}"].record`],
    within: [["steps[8].extensions", "entries[0].line"]],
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
    refused: [wholeRecord("steps[6].actions[0]")],
    walked: [`steps[6].actions[0].extensions["${NS}"].record`],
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
    refused: [wholeRecord("steps[10].actions[0]"), "steps[10].end_time"],
    walked: [`steps[10].actions[0].extensions["${NS}"].record`, "steps[10].end_time"],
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
    refused: ["steps[15].content[0].extensions"],
    walked: [`steps[15].content[0].extensions["${NS}"]`],
    within: [["steps[15].content[0].extensions", "injected.extra"]],
    same: [0, 15],
  },
  {
    name: "a part payload whose extras are no object",
    edit: (document) =>
      withStep(document, 7, (step) =>
        withPart(step, 1, (part) => ({ ...part, extensions: { [NS]: { extras: "none" } } })),
      ),
    refused: ["steps[7].content[1].extensions"],
    walked: [`steps[7].content[1].extensions["${NS}"]`],
    within: [["steps[7].content[1].extensions", "extras"]],
    same: [0, 7],
  },
  // The turn read from the blocks after a result row's results names that row as its tail, which the first
  // result's record keeps; a tail anywhere else, off its shape, or naming no such row goes by its path, and the
  // step writes fresh.
  {
    name: "a tail on a response",
    edit: (document) => withStep(document, 6, (step) => withTail(step, { row: RESULT_ROW })),
    refused: [tailPath(6)],
    walked: [`steps[6].extensions["${NS}"].tail`],
    same: [0, 6],
  },
  {
    name: "a tail on a compaction",
    edit: (document) => withStep(document, 14, (step) => withTail(step, { row: RESULT_ROW })),
    refused: [tailPath(14)],
    walked: [`steps[14].extensions["${NS}"].tail`],
    same: [0, 14],
  },
  {
    name: "a tail beside the turn's own record",
    edit: (document) => withStep(document, 8, (step) => withTail(step, { row: RESULT_ROW })),
    refused: [tailPath(8)],
    walked: [`steps[8].extensions["${NS}"].tail`],
    same: [0, 8],
  },
  {
    name: "a tail naming its row otherwise than as { row }",
    edit: (document) =>
      withStep(document, 8, (step) => withTail(step, { row: RESULT_ROW, line: 23 }, false)),
    refused: [tailGone(8)],
    walked: [`steps[8].extensions["${NS}"].tail`],
    within: [["steps[8].extensions", "line"]],
    same: [0, 8],
  },
  // The meta row after the compaction, made a tail of the toolu_004 result row before it.
  {
    name: "a tail past the compaction between it and its row",
    edit: (document) =>
      withStep(document, 15, (step) =>
        withTail(step, { row: "00000000-0000-4000-8000-000000000019" }, false),
      ),
    refused: [tailGone(15)],
    walked: [`steps[15].extensions["${NS}"].tail`],
    same: [0, 15],
  },
  {
    name: "a tail naming no result row a record before it holds",
    edit: (document) =>
      withStep(document, 8, (step) =>
        withTail(step, { row: "00000000-0000-4000-8000-000000000404" }, false),
      ),
    refused: [tailGone(8)],
    walked: [`steps[8].extensions["${NS}"].tail`],
    same: [0, 8],
  },
];

test.each(RECORD_RULE_CASES)(
  "a retained record the writer cannot restore goes whole: $name",
  expectRefused,
);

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

const RESULT_PART: ContentPart = {
  type: "data",
  data: { type: "tool_result", tool_use_id: "toolu_001", content: "x" },
};

const CARRIED_CASES: Case[] = [
  {
    name: "an unanswered call flagged as errored",
    edit: (document) => withUnansweredCall(document, { ...CALL, errored: true }),
    refused: ["steps[13].actions[0].errored"],
    walked: ["steps[13].actions[0].errored"],
    same: [0, 13],
  },
  {
    name: "an unanswered call with an end",
    edit: (document) =>
      withUnansweredCall(document, { ...CALL, end_time: "2026-03-04T09:00:07.500Z" }),
    refused: ["steps[13].actions[0].end_time"],
    walked: ["steps[13].actions[0].end_time"],
    same: [0, 13],
  },
  {
    name: "a fresh one-block response whose end is not its start",
    edit: (document) =>
      withStep(document, 13, (step) => ({
        ...withoutNamespace(step, ["steps", 0]),
        end_time: "2026-03-04T09:00:07.500Z",
      })),
    refused: ["steps[13].end_time"],
    walked: ["steps[13].end_time"],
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
    refused: ["steps[6].end_time"],
    walked: ["steps[6].end_time"],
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
    refused: ["steps[7].content[2]"],
    walked: ["steps[7].content[2]"],
    same: [0, 7],
  },
  {
    name: "a data part whose payload names no type",
    edit: (document) =>
      withStep(document, 7, (step) => ({
        ...step,
        content: [...(step.content ?? []), { type: "data", data: { foo: "bar" } }],
      })),
    refused: ["steps[7].content[2]"],
    walked: ["steps[7].content[2]"],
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
    refused: ["steps[8].content[0]"],
    walked: ["steps[8].content[0]"],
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
    refused: ["steps[8].content"],
    walked: ["steps[8].content[0]"],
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
    refused: ["steps[8].content"],
    walked: ["steps[8].content[0]", "steps[8].content[1]"],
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
      ...["actions", "content[0]", "content[1]"].map((leaf) => `trajectories[1].steps[3].${leaf}`),
      "trajectories[1].steps[3].end_time",
    ],
    walked: [
      "trajectories[1].steps[3].actions",
      "trajectories[1].steps[3].content[0]",
      "trajectories[1].steps[3].content[1]",
      "trajectories[1].steps[3].end_time",
    ],
    same: [1, 3],
  },
  {
    name: "an answered call flagged as not errored",
    edit: (document) =>
      withStep(document, 6, (step) =>
        withAction(step, 0, (action) => ({ ...action, errored: false })),
      ),
    refused: ["steps[6].actions[0].errored"],
    walked: ["steps[6].actions[0].errored"],
    same: [0, 6],
  },
  {
    name: "a sidechain's parent step other than the one holding its call",
    edit: (document) => withHeader(document, (header) => ({ ...header, parent_step_id: 12 }), 1),
    refused: ["trajectories[1].parent_step_id"],
    walked: ["trajectories[1].parent_step_id"],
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
    refused: ["agent.model"],
    walked: ["agent.model"],
    back: (_reduced, back) => {
      expect(agentModelOf(back)).toBe("example-model");
    },
  },
  {
    name: "a trajectory start other than its first step's",
    edit: (document) =>
      withHeader(document, (header) => ({ ...header, start_time: "2026-03-04T08:59:59.000Z" })),
    refused: ["start_time"],
    walked: ["start_time"],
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
    refused: ["environments[0].cwd"],
    walked: ["environments[0].cwd"],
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
    refused: ["steps[7].content[0]", "steps[7].end_time"],
    walked: ["steps[7].content[0]", "steps[7].end_time"],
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
    refused: ["steps[8].content[1].source.size_bytes"],
    walked: ["steps[8].content[1].source.size_bytes"],
    back: (_reduced, back) => {
      const part = stepOf(back, [0, 8])?.content?.[1];
      expect(part?.type === "image" ? part.source.size_bytes : undefined).toBe(BYTES.length);
    },
  },
  {
    name: "an empty content on a user turn",
    edit: (document) => withStep(document, 8, (step) => ({ ...step, content: [] })),
    refused: ["steps[8].content"],
    walked: ["steps[8].content"],
    same: [0, 8],
  },
  {
    name: "an empty list of calls on a response",
    edit: (document) => withStep(document, 7, (step) => ({ ...step, actions: [] })),
    refused: ["steps[7].actions"],
    walked: ["steps[7].actions"],
    same: [0, 7],
  },
  {
    name: "an empty list of environments",
    edit: (document) => withHeader(document, (header) => ({ ...header, environments: [] })),
    refused: ["environments"],
    walked: ["environments"],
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
    refused: ["steps[6].actions[0].arguments"],
    walked: ["steps[6].actions[0].arguments"],
    same: [0, 6],
  },
  {
    name: "a compact summary step after a compaction without a summary",
    edit: (document) => withSplitSummary(document, () => []),
    refused: ["steps[15]"],
    walked: ["steps[15]"],
    same: [0, 14],
  },
  // The reader walks back past the harness's own rows and over what the drops leave out.
  {
    name: "a compact summary step after a compaction without a summary, the harness's meta step between",
    edit: (document) => withSplitSummary(document, (main) => [main.steps[15] as Step]),
    refused: ["steps[16]"],
    walked: ["steps[16]"],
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
    refused: ["steps[15]", "steps[16]"],
    walked: ["steps[15]", "steps[16]"],
    same: [0, 14],
  },
  // The end rule reads the output as the drops leave it: none standing, the call is unanswered.
  {
    name: "an answered call whose output no part of survives, with the end its result row carried",
    edit: withAudioOutput,
    refused: [
      wholeRecord("steps[11].actions[0]"),
      "steps[11].actions[0].output",
      "steps[11].actions[0].errored",
      "steps[11].actions[0].end_time",
      "steps[11].end_time",
    ],
    walked: [
      "steps[11].actions[0].end_time",
      "steps[11].actions[0].errored",
      `steps[11].actions[0].extensions["${NS}"].record`,
      "steps[11].actions[0].output[0]",
      "steps[11].end_time",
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
      wholeRecord("steps[11].actions[0]"),
      "steps[11].actions[0].output",
      "steps[11].actions[0].errored",
      "steps[11].actions[0].end_time",
      "steps[11].end_time",
    ],
    walked: [
      "steps[11].actions[0].end_time",
      "steps[11].actions[0].errored",
      `steps[11].actions[0].extensions["${NS}"].record`,
      "steps[11].actions[0].output[0]",
      "steps[11].end_time",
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
    refused: ["steps[8].content[0]"],
    walked: ["steps[8].content[0]"],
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
    refused: ["agent.model"],
    walked: ["agent.model"],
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
    refused: ["steps[15]"],
    walked: ["steps[15]"],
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
    refused: ["steps[15]"],
    walked: ["steps[15]"],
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
    refused: [`steps[15].content[0].extensions["${NS}"].extras.n`],
    walked: [`steps[15].content[0].extensions["${NS}"].extras.n`],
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
    refused: ["steps[15].content[0].extensions"],
    walked: [`steps[15].content[0].extensions["${NS}"]`],
    within: [["steps[15].content[0].extensions", "extras"]],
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
      wholeRecord("steps[11].actions[0]"),
      "steps[11].actions[0].output",
      "steps[11].actions[0].errored",
      "steps[11].actions[0].end_time",
      "steps[11].end_time",
    ],
    walked: [
      "steps[11].actions[0].end_time",
      "steps[11].actions[0].errored",
      `steps[11].actions[0].extensions["${NS}"].record`,
      "steps[11].actions[0].output[0]",
      "steps[11].end_time",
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
      wholeRecord("steps[11].actions[0]"),
      "steps[11].actions[0].output",
      "steps[11].actions[0].errored",
      "steps[11].actions[0].end_time",
      "steps[11].end_time",
    ],
    walked: [
      "steps[11].actions[0].end_time",
      "steps[11].actions[0].errored",
      `steps[11].actions[0].extensions["${NS}"].record`,
      "steps[11].actions[0].output[0]",
      "steps[11].end_time",
    ],
    same: [0, 11],
  },
  {
    name: "a call without an output, its result record retained",
    edit: (document) =>
      withStep(document, 11, (step) => withAction(step, 0, (action) => omit(action, ["output"]))),
    refused: [
      wholeRecord("steps[11].actions[0]"),
      "steps[11].actions[0].errored",
      "steps[11].actions[0].end_time",
      "steps[11].end_time",
    ],
    walked: [
      "steps[11].actions[0].end_time",
      "steps[11].actions[0].errored",
      `steps[11].actions[0].extensions["${NS}"].record`,
      "steps[11].end_time",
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
    refused: [wholeRecord("steps[11].actions[0]")],
    walked: [`steps[11].actions[0].extensions["${NS}"].record`],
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
    refused: [wholeRecord("steps[11].actions[0]")],
    walked: [`steps[11].actions[0].extensions["${NS}"].record`],
    same: [0, 11],
  },
  // Verbatim's namespace holds the reader's own keys alone; another key would be dropped in silence.
  {
    name: "a key of its own under verbatim's namespace on a step",
    edit: (document) => withStep(document, 11, (step) => withNamespaceKey(step, "extra", 1)),
    refused: [`steps[11].extensions["${NS}"].extra`],
    walked: [`steps[11].extensions["${NS}"].extra`],
    same: [0, 11],
  },
  {
    name: "a key of its own under verbatim's namespace on a call",
    edit: (document) =>
      withStep(document, 11, (step) =>
        withAction(step, 0, (action) => withNamespaceKey(action, "extra", 1)),
      ),
    refused: [`steps[11].actions[0].extensions["${NS}"].extra`],
    walked: [`steps[11].actions[0].extensions["${NS}"].extra`],
    same: [0, 11],
  },
  {
    name: "a key of its own under verbatim's namespace on a sidechain",
    edit: (document) => withHeader(document, (header) => withNamespaceKey(header, "extra", 1), 1),
    refused: [`trajectories[1].extensions["${NS}"].extra`],
    walked: [`trajectories[1].extensions["${NS}"].extra`],
    back: expectIds([SESSION_ID, AGENT_ID]),
  },
  {
    name: "a key of its own under verbatim's namespace on a part, beside its extras",
    edit: (document) =>
      withStep(document, 7, (step) =>
        withPart(step, 1, (part) => withNamespaceKey(part, "extra", 1)),
      ),
    refused: [`steps[7].content[1].extensions["${NS}"].extra`],
    walked: [`steps[7].content[1].extensions["${NS}"].extra`],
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
    refused: ["steps[7].content[2].extensions"],
    walked: [`steps[7].content[2].extensions["${NS}"].extras`],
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
    refused: [`steps[7].content[1].extensions["${NS}"].extras.text`],
    walked: [`steps[7].content[1].extensions["${NS}"].extras.text`],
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
    refused: ["steps[8].extensions"],
    walked: [`steps[8].extensions["${NS}"]`],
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
    refused: ["steps[6].actions[0].extensions"],
    walked: [`steps[6].actions[0].extensions["${NS}"]`],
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
    refused: ["trajectories[1].extensions"],
    walked: [`trajectories[1].extensions["${NS}"]`],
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
    refused: ["steps[7].content[1].extensions"],
    walked: [`steps[7].content[1].extensions["${NS}"]`],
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
    refused: ["steps[5].content"],
    walked: ["steps[5].content"],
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
      wholeRecord("steps[11].actions[0]"),
      "steps[11].actions[0].output",
      "steps[11].actions[0].errored",
      "steps[11].actions[0].end_time",
      "steps[11].end_time",
    ],
    walked: [
      "steps[11].actions[0].end_time",
      "steps[11].actions[0].errored",
      `steps[11].actions[0].extensions["${NS}"].record`,
      "steps[11].actions[0].output[0]",
      "steps[11].end_time",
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
    refused: ["steps[15]"],
    walked: ["steps[15]"],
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
    refused: ["steps[8].content[0].extensions"],
    walked: [`steps[8].content[0].extensions["${NS}"].injected`],
    same: [0, 8],
  },
  {
    name: "a mark on a response's text",
    edit: (document) =>
      withStep(document, 13, (step) =>
        withPart(step, 0, (part) => withNamespaceKey(part, "injected", { kind: "meta" })),
      ),
    refused: [`steps[13].content[0].extensions["${NS}"].injected`],
    walked: [`steps[13].content[0].extensions["${NS}"].injected`],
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
    refused: ["steps[11].actions[0].output[0].extensions"],
    walked: [`steps[11].actions[0].output[0].extensions["${NS}"].injected`],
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
    refused: ["steps[15].content[0].extensions"],
    walked: [`steps[15].content[0].extensions["${NS}"].injected`],
    same: [0, 15],
  },
  // A media source's extras come back only as an object with a key beside the digest.
  ...(
    [
      ["a media source's extras that are no object", "lost", ["source"]],
      ["a media source's extras with no key", {}, ["source"]],
      [
        "a media source's extras of a built key alone, which the drops empty",
        { type: "base64" },
        ["source", "type"],
      ],
    ] as const
  ).map(
    ([name, source, named]): Case => ({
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
      refused: ["steps[8].content[1].extensions"],
      walked: [`steps[8].content[1].extensions["${NS}"].extras`],
      // The reason names the source field the media extras lack or hold alone, and the built key it would drop.
      within: named.map((field) => ["steps[8].content[1].extensions", field] as const),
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
    refused: [`steps[1].content[0].extensions["${NS}"].extras`],
    walked: [`steps[1].content[0].extensions["${NS}"].extras`],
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
      refused: [`steps[17].content[0].extensions["${NS}"].extras`],
      walked: [`steps[17].content[0].extensions["${NS}"].extras`],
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
      refused: ["steps[3].content", `${recordPath("steps[3]")}.entries[0].row.rendered`],
      walked: [
        "steps[3].content[0]",
        "steps[3].content[1]",
        `steps[3].extensions["${NS}"].record.entries[0].row.rendered`,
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
    refused: ["steps[3].content", `${recordPath("steps[3]")}.entries[0].row.rendered`],
    walked: ["steps[3].content[0]", `steps[3].extensions["${NS}"].record.entries[0].row.rendered`],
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
    refused: ["steps[3].content", `${recordPath("steps[3]")}.entries[0].row.rendered`],
    walked: [
      "steps[3].content[0]",
      "steps[3].content[1]",
      "steps[3].content[2]",
      `${recordPath("steps[3]")}.entries[0].row.rendered`,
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
    refused: ["steps[3].content[0].extensions"],
    walked: [`steps[3].content[0].extensions["${NS}"].extras`],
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
    refused: ["steps[1].content[0]", `steps[1].content[1].extensions["${NS}"].extras`],
    walked: ["steps[1].content[0]", `steps[1].content[1].extensions["${NS}"].extras`],
    same: [0, 1],
  },
  {
    name: "an audio part then a text without its extras, under an attachment's text-block fragment",
    edit: (document) =>
      withStep(document, 3, (step) => ({ ...step, content: [AUDIO, { type: "text", text: "B" }] })),
    refused: ["steps[3].content", `${recordPath("steps[3]")}.entries[0].row.rendered`],
    walked: [
      "steps[3].content[0]",
      "steps[3].content[1]",
      `steps[3].extensions["${NS}"].record.entries[0].row.rendered`,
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
    refused: ["steps[3].content", `${recordPath("steps[3]")}.entries[0].row.rendered`],
    walked: [
      "steps[3].content[0]",
      "steps[3].content[1]",
      `${recordPath("steps[3]")}.entries[0].row.rendered`,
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
    refused: ["steps[1].content", `${recordPath("steps[1]")}.entries[0].row.rendered`],
    walked: ["steps[1].content[0]", `steps[1].extensions["${NS}"].record.entries[0].row.rendered`],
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
    refused: [wholeRecord("steps[4]")],
    walked: [`steps[4].extensions["${NS}"].record`],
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
    refused: [`steps[8].content[0].extensions["${NS}"].other`],
    walked: [`steps[8].content[0].extensions["${NS}"].other`],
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
    refused: ["steps[8].content[0].extensions"],
    walked: [`steps[8].content[0].extensions["${NS}"]`],
    within: [["steps[8].content[0].extensions", "extras"]],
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
    refused: [wholeRecord("steps[6].actions[0]")],
    walked: [`steps[6].actions[0].extensions["${NS}"].record`],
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
    refused: ["steps[6].end_time"],
    walked: ["steps[6].end_time"],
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
    refused: [`${recordPath("steps[14]")}.entries[1]`],
    walked: [`steps[14].extensions["${NS}"].record.entries[1]`],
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
    refused: [wholeRecord("steps[14]")],
    walked: [`steps[14].extensions["${NS}"].record`],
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
    refused: ["steps[3].compaction", wholeRecord("steps[3]")],
    walked: ["steps[3].compaction", `steps[3].extensions["${NS}"].record`],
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
          ? `${prefix}extensions["${NS}"].harness`
          : `${prefix}extensions["${NS}"].harness.${key}`,
      ],
      walked: [
        key === undefined
          ? `${prefix}extensions["${NS}"].harness`
          : `${prefix}extensions["${NS}"].harness.${key}`,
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
      refused: [`steps[${step}].content[${index}].extensions`],
      walked: [`steps[${step}].content[${index}].extensions["${NS}"].extras`],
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
    refused: ["steps[8].content[1].extensions"],
    walked: [`steps[8].content[1].extensions["${NS}"].extras`],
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
    refused: ["steps[15]"],
    walked: ["steps[15]"],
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
      refused: ["steps[13].content[0].extensions"],
      walked: [`steps[13].content[0].extensions["${NS}"].extras`],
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
    refused: ["steps[15]"],
    walked: ["steps[15]"],
    same: [0, 14],
  },
  // On a text an attachment rendered as a string (step 1, the environment), the extras go whole, one judgment:
  // nothing beneath them, and a payload out of shape goes as the namespace alone.
  ...(
    [
      ["naming the text and more", { text: "gone", foo: 1 }, true],
      ["of another type", { type: "image", foo: 1 }, true],
      ["that are no object", "bad", false],
    ] as const
  ).map(
    ([what, extras, inExtras]): Case => ({
      name: `extras ${what}, on the text of an attachment rendered as a string`,
      edit: (document) =>
        withStep(document, 1, (step) =>
          withPart(step, 0, (part) => withNamespaceKey(part, "extras", extras)),
        ),
      refused: [
        inExtras
          ? `steps[1].content[0].extensions["${NS}"].extras`
          : "steps[1].content[0].extensions",
      ],
      walked: [
        inExtras
          ? `steps[1].content[0].extensions["${NS}"].extras`
          : `steps[1].content[0].extensions["${NS}"]`,
      ],
      // A payload out of shape is named by the schema's field under the namespace.
      within: inExtras ? [] : [["steps[1].content[0].extensions", "extras"]],
      same: [0, 1],
    }),
  ),
  // A sidechain with no parent call standing writes no meta file, so a retained meta would be lost in silence.
  {
    name: "a sidechain record's meta with no parent call",
    edit: (document) =>
      withHeader(document, (header) => omit(header, ["parent_action_id", "parent_step_id"]), 1),
    refused: [`${recordPath("trajectories[1]")}.meta`],
    walked: [`trajectories[1].extensions["${NS}"].record.meta`],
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
    refused: [0, 1].map((index) => `steps[8].content[${index}]`),
    walked: ["steps[8].content[0]", "steps[8].content[1]"],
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
    refused: ["steps[8].content[1]"],
    walked: ["steps[8].content[1]"],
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
    refused: ["steps[6].actions[0].arguments.offset"],
    walked: ["steps[6].actions[0].arguments.offset"],
    same: [0, 6],
  },
  {
    name: "a negative zero nested in a call's arguments",
    edit: (document) => withArguments(document, { lines: [1, -0] }),
    refused: ["steps[6].actions[0].arguments.lines[1]"],
    walked: ["steps[6].actions[0].arguments.lines[1]"],
    same: [0, 6],
  },
  // A call's only argument: the fold lifts the refusal to the arguments and names the child bare, as a dot child.
  {
    name: "a negative zero as a call's only argument",
    edit: (document) =>
      withStep(document, 6, (step) =>
        withAction(step, 0, (action) => ({ ...action, arguments: { offset: -0 } })),
      ),
    refused: ["steps[6].actions[0].arguments"],
    walked: ["steps[6].actions[0].arguments.offset"],
    same: [0, 6],
  },
  {
    name: "a negative zero in a fresh response's counts, which the row writes both of or neither",
    edit: (document) =>
      withStep(document, 13, (step) => ({
        ...withoutNamespace(step, ["steps", 0]),
        metrics: { ...step.metrics, output_tokens: -0 },
      })),
    refused: ["steps[13].metrics"],
    walked: ["steps[13].metrics", "steps[13].metrics"],
    within: [["steps[13].metrics", "output_tokens"]],
  },
  {
    name: "a negative zero in a recorded response's counts, which its row has no value for",
    edit: (document) =>
      withStep(document, 13, (step) => ({
        ...step,
        metrics: { ...step.metrics, output_tokens: -0 },
      })),
    refused: ["steps[13]"],
    walked: ["steps[13]", "steps[13]"],
    within: [["steps[13]", "metrics.output_tokens"]],
  },
  {
    name: "a negative zero as a cache count goes as the zero it is",
    edit: (document) =>
      withStep(document, 7, (step) => ({
        ...step,
        metrics: { ...step.metrics, cache_read_tokens: -0 },
      })),
    refused: ["steps[7].metrics.cache_read_tokens"],
    walked: ["steps[7].metrics.cache_read_tokens"],
    same: [0, 7],
  },
  {
    name: "a negative zero in a compaction's counts, which the boundary row writes both of",
    edit: (document) =>
      withStep(document, 14, (step) => ({
        ...step,
        compaction: { ...step.compaction, tokens_before: -0 },
      })),
    refused: ["steps[14]"],
    walked: ["steps[14]", "steps[14]"],
    within: [["steps[14]", "compaction.tokens_before"]],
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
    refused: ["steps[7].content[2].data.input.n"],
    walked: ["steps[7].content[2].data.input.n"],
    same: [0, 7],
  },
  {
    name: "an integer past the ones JSON holds exactly",
    edit: (document) => withArguments(document, { offset: 2 ** 53 }),
    refused: ["steps[6].actions[0].arguments.offset"],
    walked: ["steps[6].actions[0].arguments.offset"],
    same: [0, 6],
  },
];

test.each(ENCODING_CASES)(
  "a number JSON would change is refused by its path: $name",
  expectRefused,
);
