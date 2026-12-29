// Each class of value the writer once took on trust, refused by its path: a key one file indexes (a response id, a
// row uuid, a sidechain file, a call's marker) written twice; a retained record the rules read against the rows; a
// field the rows would give back changed; and a number JSON would change. Every case asserts the typed refusal, the
// one-pass contract, and that the document less the refused paths writes and reads back as the rule claims
// (refusal-cases.ts); a record out of the reader's shape is retained-records.test.ts.
import { expect, test } from "bun:test";
import { join } from "node:path";
import { sha256Urn } from "../../../../src/atif/document/blobs.ts";
import type {
  Action,
  AtifTrajectory,
  ContentPart,
  Step,
  TrajectoryWithSteps,
} from "../../../../src/atif/document/records.ts";
import { CHAIN_KINDS } from "../../../../src/harnesses/claude-code/harness/records.ts";
import { readSession } from "../../../../src/harnesses/claude-code/session/read.ts";
import { unsupportedFields } from "../../../../src/harnesses/claude-code/session/unsupported.ts";
import { writeSession } from "../../../../src/harnesses/claude-code/session/write.ts";
import {
  blockIdentities,
  blockOfPart,
  identityBlocksOf,
} from "../../../../src/harnesses/claude-code/store/parts.ts";
import {
  EMPTY_NAMESPACE,
  type SessionDocument,
} from "../../../../src/harnesses/contract/records.ts";
import type { JsonObject } from "../../../../src/shared/json.ts";
import { expectOnePass } from "../../contract/one-pass.ts";
import {
  profile,
  rowsOf,
  SESSION_ID,
  sidechainPathOf,
  WORKSPACE,
  withoutNamespace,
  withScratch,
  writeChecked,
} from "../harness/fixtures.ts";
import {
  type Case,
  type Edit,
  type Extended,
  entriesOf,
  expectRefused,
  fixture,
  MARK_NOT_CARRIED,
  markGone,
  NOT_A_FIELD,
  NOTHING_LEFT,
  NS,
  outOfShape,
  recordOf,
  recordPath,
  refusedFields,
  STORE_VERSION,
  stepOf,
  wholeRecord,
  withAction,
  withEntry,
  withHeader,
  without,
  withRecord,
  withRow,
  withStep,
  withTrajectory,
} from "./refusal-cases.ts";

const ENCODED_NUMBER =
  "a number no store's encoding gives back as given: not finite, a negative zero, or an integer past 2^53 - 1";
const RECORD_ENCODING = "the retained record holds a value no store's encoding gives back as given";
const DUPLICATE_FILE =
  "another sidechain writes the same transcript, or the meta file beside it, under the session folder; without the record the sidechain writes under its own id";
const DUPLICATE_ROWS =
  "its rows' uuids are rows another record of the file writes, and the store indexes rows by uuid; without the record the step writes fresh rows";
const NO_DESTINATION =
  "no record places its transcript, and its id carries a path separator, so it names none under the session folder's subagents/; the sidechain has no file";
const YIELDED_NO_DESTINATION =
  "another sidechain writes the same transcript under the session folder, and its own id names no transcript free for it; the sidechain has no file";
const RESULT_END =
  "the step's last row is a result at its own end, which the reader gives back as the step's end";
const RESULT_ROW_OPENING =
  "a person's row opening with a tool_result block is read as a result row, which names no call of this step";
const NO_DIGEST =
  "a media block carries its bytes from the document's blob, which only a digest names";
const ACTION_ORDER =
  "the reader gives the calls back in the order of their markers in the content, and this list orders them otherwise, so the calls go with their markers";
const RESULT_LINE =
  "its result row's line is not past the row holding its call, and the writer lays the rows out by line";
const DUPLICATE_ID =
  "another trajectory of the document carries its id, which names the sidechain's transcript; ATIF holds ids unique, so this one goes whole";
const FROM_LAST_RESPONSE =
  "the reader gives the agent's model as the last response's, and this record names another, or no response writes one";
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
const STRING_FRAGMENT =
  "the attachment rendered its text as a bare string, which carries no extras";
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
const META_UNLINKED =
  "the meta file names the call that spawned the sidechain; with no such call standing the sidechain writes none, so its retained meta would be lost";
const HARNESS_KEY =
  "the namespace's harness names the reader by name and version alone, and no row has a field for this key";
const HARNESS_VALUE =
  "the namespace's harness names the reader that wrote the record, claude-code at its store version; the reader gives its own back, so another is refused";
const EMPTY_EXTRAS =
  "the reader never writes empty extras: a block with no key beyond the part's own gives none";
const TEXT_EXTRAS_TYPE =
  "a text's extras carry the block's own keys as the reader writes them, its type text among them; without it, or with another, the reader would give its own";
const META_LINK =
  "the meta file names the call that spawned the sidechain from parent_action_id, which the reader takes the link back from; this record names another, so it goes whole";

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
  return withStep(document, step, (target) => ({
    ...target,
    content: (target.content ?? []).map((part, at) =>
      at === index ? { ...part, extensions: { [NS]: { extras } } } : part,
    ),
  }));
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
const ONE_ROW_END =
  "the response's one row carries one time, which reads back as its start and its end alike";
const SIDECHAIN_ID = "aaaa000000000001";
const SECOND_ID = "aaaa000000000002";
const THIRD_ID = "aaaa000000000003";

// The sidechain again under another id: fresh, with no record of the first's rows, or as read, its records
// carrying the first's rows. Its header names nothing a shape row or an environment row answers for, since
// without the first's rows it has neither.
function sidechainAgain(document: SessionDocument, fresh: boolean): TrajectoryWithSteps {
  const side = document.trajectory.trajectories[1] as TrajectoryWithSteps;
  const { extensions: _record, ...header } = side.trajectory;
  const { system_instructions: _shape, tools: _tools, ...agent } = header.agent;
  const again = { ...side, trajectory_id: SECOND_ID, trajectory: header };
  const copy = fresh ? withoutNamespace(again) : again;

  return {
    ...copy,
    trajectory: { ...copy.trajectory, agent, environments: [{ cwd: WORKSPACE }] },
  };
}

function withTrajectories(
  document: SessionDocument,
  more: readonly TrajectoryWithSteps[],
): SessionDocument {
  return {
    ...document,
    trajectory: {
      ...document.trajectory,
      trajectories: [...document.trajectory.trajectories, ...more],
    },
  };
}

function withSidechainAgain(
  document: SessionDocument,
  change: Edit<TrajectoryWithSteps>,
  fresh: boolean,
): SessionDocument {
  return withTrajectories(document, [change(sidechainAgain(document, fresh))]);
}

function freshSidechain(document: SessionDocument, id: string): TrajectoryWithSteps {
  return { ...sidechainAgain(document, true), trajectory_id: id };
}

// Every retained row of a trajectory's steps and their calls, changed alike; the rows before each entry stay.
function withRows(trajectory: TrajectoryWithSteps, change: Edit<JsonObject>): TrajectoryWithSteps {
  const changed = <T extends Extended>(owner: T): T =>
    owner.extensions?.[NS]?.record === undefined
      ? owner
      : withRecord(owner, {
          ...recordOf(owner),
          entries: entriesOf(recordOf(owner)).map((entry) => ({
            ...entry,
            row: change(entry.row as JsonObject),
          })),
        });

  return {
    ...trajectory,
    steps: trajectory.steps.map((step) => ({
      ...changed(step),
      ...(step.actions === undefined ? {} : { actions: step.actions.map(changed) }),
    })),
  };
}

// The sidechain again under `id`, as read: its records' rows naming `id`, its transcript recorded at `file` under
// the session folder.
function recordedSidechain(
  document: SessionDocument,
  id: string,
  file: string,
): TrajectoryWithSteps {
  const again = withRows(sidechainAgain(document, false), (row) => ({ ...row, agentId: id }));
  const side = document.trajectory.trajectories[1] as TrajectoryWithSteps;

  return {
    ...again,
    trajectory_id: id,
    trajectory: withRecord(again.trajectory, {
      ...recordOf(side.trajectory),
      file: `${SESSION_ID}/subagents/${file}`,
    }),
  };
}

// The trajectories the session folder reads back as, by id, in any order.
function expectIds(
  ids: readonly string[],
): (reduced: AtifTrajectory, back: AtifTrajectory) => void {
  return (_reduced, back) => {
    expect(back.trajectories.map((trajectory) => trajectory.trajectory_id).toSorted()).toEqual(
      [...ids].toSorted(),
    );
  };
}

const expectThreeTrajectories = expectIds([SESSION_ID, SIDECHAIN_ID, SECOND_ID]);

// Step 7 is a recorded response of a reasoning and a text block; step 13 a recorded response of one text block;
// step 6 a recorded response whose call toolu_001 a result row answers; step 8 a user turn; step 4 a rendered
// attachment; step 14 a compaction; step 15 the harness's meta row; the sidechain's step 3 a two-call response.
const IDENTITY_CASES: Case[] = [
  {
    name: "two fresh responses naming one response id",
    edit: (document) =>
      [7, 13].reduce(
        (edited, index) =>
          withStep(edited, index, (step) => ({
            ...withoutNamespace(step),
            metrics: { ...step.metrics, response_id: "msg_same" },
          })),
        document,
      ),
    refused: [
      {
        path: "steps[13].metrics.response_id",
        why: "the reader folds rows into one response by this id, and another response of the file already carries it; without it the writer mints one",
      },
    ],
    back: (_reduced, back) => {
      const ids = (back.trajectories[0]?.steps ?? []).flatMap((step) =>
        step.source === "agent" ? [step.metrics?.response_id] : [],
      );
      expect(new Set(ids).size).toBe(ids.length);
    },
  },
  {
    name: "a step appended with the record of another, so its row's uuid is written twice",
    edit: (document) =>
      withTrajectory(document, 0, (main) => ({
        ...main,
        steps: [...main.steps, main.steps[15] as Step],
      })),
    refused: [wholeRecord("steps[16]", DUPLICATE_ROWS)],
    same: [0, 16],
  },
  // The session folder's name is the record's first segment, whatever it was when the sidechain was read.
  {
    name: "two sidechain records naming one transcript under the session folder's old name and its new one",
    edit: (document) =>
      withSidechainAgain(
        document,
        (again) => ({
          ...again,
          trajectory: withRecord(again.trajectory, {
            ...recordOf((document.trajectory.trajectories[1] as TrajectoryWithSteps).trajectory),
            file: `old-name/subagents/agent-${SIDECHAIN_ID}.jsonl`,
          }),
        }),
        true,
      ),
    refused: [wholeRecord("trajectories[2]", DUPLICATE_FILE)],
    back: expectThreeTrajectories,
  },
  {
    name: "a recorded transcript named by a fresh sidechain's id, so the record yields",
    edit: (document) =>
      withSidechainAgain(
        withHeader(
          document,
          (header) =>
            withRecord(header, {
              ...recordOf(header),
              file: `${SESSION_ID}/subagents/agent-${SECOND_ID}.jsonl`,
            }),
          1,
        ),
        (again) => again,
        true,
      ),
    refused: [{ path: recordPath("trajectories[1]"), why: DUPLICATE_FILE }],
    back: expectThreeTrajectories,
  },
  {
    name: "a fresh sidechain whose id carries a path separator",
    edit: (document) =>
      withSidechainAgain(document, (again) => ({ ...again, trajectory_id: "nested/agent" }), true),
    refused: [{ path: "trajectories[2]", why: NO_DESTINATION }],
    back: expectIds([SESSION_ID, SIDECHAIN_ID]),
  },
  // The parent links of a sidechain refused whole go with it, named under nothing.
  {
    name: "a fresh sidechain whose id carries a path separator, hanging on no call the session makes",
    edit: (document) => {
      const fresh = freshSidechain(document, "nested/agent");

      return withTrajectories(document, [
        { ...fresh, trajectory: { ...fresh.trajectory, parent_action_id: "toolu_none" } },
      ]);
    },
    refused: [{ path: "trajectories[2]", why: NO_DESTINATION }],
    back: expectIds([SESSION_ID, SIDECHAIN_ID]),
  },
  {
    name: "a sidechain whose id carries a path separator and whose record names no transcript under the folder",
    edit: (document) =>
      withTrajectory(document, 1, (side) => ({
        ...side,
        trajectory_id: "nested/agent",
        trajectory: withRecord(side.trajectory, {
          ...recordOf(side.trajectory),
          file: `${SESSION_ID}/notes.txt`,
        }),
      })),
    refused: [{ path: "trajectories[1]", why: NO_DESTINATION }],
    back: expectIds([SESSION_ID]),
  },
  // A yielding record leaves the sidechain under its own id, which may name another's recorded transcript, so
  // the destinations settle together in one pass.
  {
    name: "three sidechain records whose transcripts cascade, each recorded under the next one's id",
    edit: (document) =>
      withTrajectories(
        withHeader(
          document,
          (header) =>
            withRecord(header, {
              ...recordOf(header),
              file: `${SESSION_ID}/subagents/agent-${SECOND_ID}.jsonl`,
            }),
          1,
        ),
        [
          recordedSidechain(document, SECOND_ID, `agent-${THIRD_ID}.jsonl`),
          freshSidechain(document, THIRD_ID),
        ],
      ),
    refused: [
      { path: recordPath("trajectories[1]"), why: DUPLICATE_FILE },
      wholeRecord("trajectories[2]", DUPLICATE_FILE),
    ],
    back: expectIds([SESSION_ID, SIDECHAIN_ID, SECOND_ID, THIRD_ID]),
  },
  {
    name: "two sidechain records naming one transcript, and a third recorded under the second's id",
    edit: (document) =>
      withTrajectories(
        withHeader(
          document,
          (header) =>
            withRecord(header, {
              ...recordOf(header),
              file: `${SESSION_ID}/subagents/shared.jsonl`,
            }),
          1,
        ),
        [
          recordedSidechain(document, SECOND_ID, "shared.jsonl"),
          recordedSidechain(document, THIRD_ID, `agent-${SECOND_ID}.jsonl`),
        ],
      ),
    refused: [{ path: recordPath("trajectories[1]"), why: DUPLICATE_FILE }],
    back: expectIds([SESSION_ID, SIDECHAIN_ID, SECOND_ID, THIRD_ID]),
  },
  {
    name: "a sidechain whose id carries a path separator, recorded at the transcript a fresh sidechain's id names",
    edit: (document) =>
      withTrajectories(
        withTrajectory(document, 1, (side) => ({
          ...withRows(side, (row) => ({ ...row, agentId: "nested/agent" })),
          trajectory_id: "nested/agent",
          trajectory: withRecord(side.trajectory, {
            ...recordOf(side.trajectory),
            file: `${SESSION_ID}/subagents/agent-${SECOND_ID}.jsonl`,
          }),
        })),
        [freshSidechain(document, SECOND_ID)],
      ),
    refused: [{ path: "trajectories[1]", why: YIELDED_NO_DESTINATION }],
    back: expectIds([SESSION_ID, SECOND_ID]),
  },
  // Two transcripts apart only by the record suffix share one meta file, which the reader takes the parent from.
  {
    name: "a sidechain record naming another's transcript with the record suffix",
    edit: (document) =>
      withTrajectories(document, [
        recordedSidechain(document, SECOND_ID, `agent-${SIDECHAIN_ID}.jsonl.record`),
      ]),
    refused: [wholeRecord("trajectories[2]", DUPLICATE_FILE)],
    back: expectIds([SESSION_ID, SIDECHAIN_ID, SECOND_ID]),
  },
  // A recorded transcript its sidechain cannot leave (its id names no other, or names this one) holds against a
  // record that can move, whatever the document order.
  {
    name: "two sidechain records naming one transcript, the second's sidechain unable to move",
    edit: (document) =>
      withTrajectories(
        withHeader(
          document,
          (header) =>
            withRecord(header, {
              ...recordOf(header),
              file: `${SESSION_ID}/subagents/agent-z.jsonl`,
            }),
          1,
        ),
        [recordedSidechain(document, "a/b", "agent-z.jsonl")],
      ),
    refused: [{ path: recordPath("trajectories[1]"), why: DUPLICATE_FILE }],
    back: expectIds([SESSION_ID, SIDECHAIN_ID, "a/b"]),
  },
  {
    name: "two sidechain records naming one transcript, which the second's own id names",
    edit: (document) =>
      withTrajectories(
        withHeader(
          document,
          (header) =>
            withRecord(header, {
              ...recordOf(header),
              file: `${SESSION_ID}/subagents/agent-${SECOND_ID}.jsonl`,
            }),
          1,
        ),
        [recordedSidechain(document, SECOND_ID, `agent-${SECOND_ID}.jsonl`)],
      ),
    refused: [{ path: recordPath("trajectories[1]"), why: DUPLICATE_FILE }],
    back: expectIds([SESSION_ID, SIDECHAIN_ID, SECOND_ID]),
  },
  // Two sidechains under one id would write one transcript; the second goes whole before the placements settle.
  {
    name: "two fresh sidechains under one id",
    edit: (document) =>
      withTrajectories(document, [
        freshSidechain(document, "dup"),
        freshSidechain(document, "dup"),
      ]),
    refused: [{ path: "trajectories[3]", why: DUPLICATE_ID }],
    back: expectIds([SESSION_ID, SIDECHAIN_ID, "dup"]),
  },
  // Of two records on one transcript, the one whose own id names a free transcript yields, whatever the document
  // order, so no sidechain is displaced when dropping one record keeps every one.
  {
    name: "two sidechain records on one transcript, a third recorded under the second's own id",
    edit: (document) =>
      withTrajectories(
        withHeader(
          document,
          (header) =>
            withRecord(header, {
              ...recordOf(header),
              file: `${SESSION_ID}/subagents/agent-z.jsonl`,
            }),
          1,
        ),
        [
          recordedSidechain(document, SECOND_ID, "agent-z.jsonl"),
          recordedSidechain(document, "a/b", `agent-${SECOND_ID}.jsonl`),
        ],
      ),
    refused: [{ path: recordPath("trajectories[1]"), why: DUPLICATE_FILE }],
    back: expectIds([SESSION_ID, SIDECHAIN_ID, SECOND_ID, "a/b"]),
  },
  // The derived header rules run on the trajectories the drops leave, each at its own place: never on one refused
  // whole, and never under another's path.
  {
    name: "two fresh sidechains under one id, each naming an agent model other than its last response's",
    edit: (document) =>
      withTrajectories(
        document,
        ["dup", "dup"].map((id) => {
          const fresh = freshSidechain(document, id);

          return {
            ...fresh,
            trajectory: {
              ...fresh.trajectory,
              agent: { ...fresh.trajectory.agent, model: { name: "other-model" } },
            },
          };
        }),
      ),
    refused: [
      { path: "trajectories[2].agent.model", why: FROM_LAST_RESPONSE },
      { path: "trajectories[3]", why: DUPLICATE_ID },
    ],
    back: expectIds([SESSION_ID, SIDECHAIN_ID, "dup"]),
  },
  {
    name: "a fresh sidechain under the session's id, beside a session agent model other than its last response's",
    edit: (document) => {
      const fresh = freshSidechain(document, SESSION_ID);
      const { model: _model, ...agent } = fresh.trajectory.agent;

      return withTrajectories(
        withHeader(document, (header) => ({
          ...header,
          agent: { ...header.agent, model: { name: "wrong-model" } },
        })),
        [{ ...fresh, trajectory: { ...fresh.trajectory, agent } }],
      );
    },
    refused: [
      { path: "agent.model", why: FROM_LAST_RESPONSE },
      { path: "trajectories[2]", why: DUPLICATE_ID },
    ],
    back: expectIds([SESSION_ID, SIDECHAIN_ID]),
  },
  {
    name: "a fresh sidechain whose id carries a path separator, beside a recorded one of that id naming another agent model",
    edit: (document) =>
      withTrajectories(
        withTrajectory(document, 1, (side) => ({
          ...withRows(side, (row) => ({ ...row, agentId: "a/b" })),
          trajectory_id: "a/b",
          trajectory: {
            ...side.trajectory,
            agent: { ...side.trajectory.agent, model: { name: "other-model" } },
          },
        })),
        [freshSidechain(document, "a/b")],
      ),
    refused: [
      { path: "trajectories[1].agent.model", why: FROM_LAST_RESPONSE },
      { path: "trajectories[2]", why: NO_DESTINATION },
    ],
    back: expectIds([SESSION_ID, "a/b"]),
  },
  // The placements are one assignment over the colliding set: every sidechain kept where that can be, the fewest
  // records dropped among those, so a record's own transcript being taken moves that record, not a third sidechain.
  {
    name: "four sidechain records, two on one transcript and the others on those two's own ids",
    edit: (document) =>
      withTrajectories(
        withHeader(
          document,
          (header) =>
            withRecord(header, {
              ...recordOf(header),
              file: `${SESSION_ID}/subagents/agent-z.jsonl`,
            }),
          1,
        ),
        [
          recordedSidechain(document, SECOND_ID, "agent-z.jsonl"),
          recordedSidechain(document, THIRD_ID, `agent-${SIDECHAIN_ID}.jsonl`),
          recordedSidechain(document, "a/b", `agent-${SECOND_ID}.jsonl`),
        ],
      ),
    refused: [
      { path: recordPath("trajectories[1]"), why: DUPLICATE_FILE },
      wholeRecord("trajectories[3]", DUPLICATE_FILE),
    ],
    back: expectIds([SESSION_ID, SIDECHAIN_ID, SECOND_ID, THIRD_ID, "a/b"]),
  },
  // The meta file is written from the link, so a retained meta naming another call cannot be restored as read.
  {
    name: "a sidechain record whose meta names a call other than the parent action",
    edit: (document) =>
      withHeader(
        document,
        (header) =>
          withRecord(header, {
            ...recordOf(header),
            meta: { ...(recordOf(header).meta as JsonObject), toolUseId: "edited" },
          }),
        1,
      ),
    refused: [{ path: `${recordPath("trajectories[1]")}.meta`, why: META_LINK }],
    back: (_reduced, back) => {
      const meta = recordOf((back.trajectories[1] as TrajectoryWithSteps).trajectory)
        .meta as JsonObject;
      expect(meta.toolUseId).toBe("toolu_004");
    },
  },
  // A result row written fresh goes last, so the end the rows give back is that result's.
  {
    name: "a result record whose row's uuid is its response's, so the result is written fresh and last",
    edit: (document) =>
      withStep(
        document,
        3,
        (step) =>
          withAction(step, 0, (action) =>
            withRecord(
              action,
              withRow(recordOf(action), (row) => ({
                ...row,
                uuid: ((entriesOf(recordOf(step))[0] as JsonObject).row as JsonObject)
                  .uuid as string,
              })),
            ),
          ),
        1,
      ),
    refused: [
      wholeRecord("trajectories[1].steps[3].actions[0]", DUPLICATE_ROWS),
      { path: "trajectories[1].steps[3].end_time", why: RESULT_END },
    ],
    same: [1, 3],
  },
  {
    name: "a sidechain under a new id whose records carry the rows of another",
    edit: (document) => withSidechainAgain(document, (again) => again, false),
    refused: [
      ...[0, 1, 2, 3, 4].map((step) => `trajectories[2].steps[${step}]`),
      ...[0, 1].map((call) => `trajectories[2].steps[3].actions[${call}]`),
    ]
      .map((at) =>
        wholeRecord(
          at,
          outOfShape(`entries[0].row.agentId: ${SECOND_ID}, the sidechain's id, or absent`),
        ),
      )
      // The attachment step's record gone, it writes as the meta row, which gives its mark back as meta.
      .concat(markGone("trajectories[2].steps[1].content[0]")),
    back: expectThreeTrajectories,
  },
  // The calls go whole with their records, so no record under them is counted against the file's uuids.
  {
    name: "a response appended without its marker, its calls and their records going whole",
    edit: (document) =>
      withTrajectory(document, 0, (main) => {
        const response = main.steps[6] as Step;

        return {
          ...main,
          steps: [
            ...main.steps,
            {
              ...response,
              content: (response.content ?? []).filter((part) => part.type !== "action"),
            },
          ],
        };
      }),
    refused: [
      wholeRecord("steps[16]", DUPLICATE_ROWS),
      {
        path: "steps[16].actions",
        why: "no part of the step names any of them, and the reader gives a part for every block it writes; name each with a marker",
      },
      { path: "steps[16].end_time", why: ONE_ROW_END },
      {
        path: "steps[16].metrics.response_id",
        why: "the reader folds rows into one response by this id, and another response of the file already carries it; without it the writer mints one",
      },
    ],
    back: (_reduced, back) => {
      const ids = [6, 16].map((index) => stepOf(back, [0, index])?.metrics?.response_id);
      expect(ids.every((id) => id !== undefined) && ids[0] !== ids[1]).toBe(true);
    },
  },
  {
    name: "a second marker naming the call another marker of the step names",
    edit: (document) =>
      withStep(document, 6, (step) => ({
        ...step,
        content: [...(step.content ?? []), { type: "action", action_id: "toolu_001" }],
      })),
    refused: [
      {
        path: "steps[6].content[2]",
        why: "names a call another marker of the step already names; the reader gives one call per block, so a second block is a second call",
      },
    ],
    same: [0, 6],
  },
];

test.each(IDENTITY_CASES)("a key one file indexes is written once: $name", expectRefused);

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
      withStep(document, 15, (step) => ({
        ...step,
        content: (step.content ?? []).map((part, index) =>
          index === 0
            ? { ...part, extensions: { [NS]: { injected: { kind: "meta", extra: 1 } } } }
            : part,
        ),
      })),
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
      withStep(document, 7, (step) => ({
        ...step,
        content: (step.content ?? []).map((part, index) =>
          index === 1 ? { ...part, extensions: { [NS]: { extras: "none" } } } : part,
        ),
      })),
    refused: [
      {
        path: "steps[7].content[1].extensions",
        why: `${NOTHING_LEFT}; [${JSON.stringify(NS)}]: the retained part payload is not the shape the reader wrote (extras: must be object)`,
      },
    ],
    same: [0, 7],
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
    const { summary: _summary, ...compaction } = step.compaction ?? {};
    const summary = {
      ...without(withoutNamespace(step), "compaction"),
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
        { ...withoutNamespace(step), compaction } as Step,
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
        ...withoutNamespace(step),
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
          ...withoutNamespace(main.steps[7] as Step),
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
      withStep(document, 11, (step) =>
        withAction(step, 0, ({ output: _output, ...action }) => action as Action),
      ),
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
    back: expectIds([SESSION_ID, SIDECHAIN_ID]),
  },
  {
    name: "a key of its own under verbatim's namespace on a part, beside its extras",
    edit: (document) =>
      withStep(document, 7, (step) => ({
        ...step,
        content: (step.content ?? []).map((part, index) =>
          index === 1 ? withNamespaceKey(part, "extra", 1) : part,
        ),
      })),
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
      withStep(document, 7, (step) => ({
        ...step,
        content: (step.content ?? []).map((part, index) =>
          index === 1
            ? { ...part, extensions: { [NS]: { extras: { type: "text", text: "gone" } } } }
            : part,
        ),
      })),
    refused: [{ path: `steps[7].content[1].extensions["${NS}"].extras.text`, why: BUILT_KEY }],
    same: [0, 7],
  },
  // An empty payload under verbatim's namespace is the empty-map class on every holder: refused at the namespace,
  // which the shared fold lifts to the extensions map it alone fills.
  {
    name: "an empty payload under verbatim's namespace on a step",
    edit: (document) =>
      withStep(document, 8, (step) => ({ ...withoutNamespace(step), extensions: { [NS]: {} } })),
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
          ...withoutNamespace(action),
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
        (header) => ({ ...withoutNamespace(header), extensions: { [NS]: {} } }),
        1,
      ),
    refused: [{ path: "trajectories[1].extensions", why: emptyNamespace() }],
    back: (reduced, back) => {
      expectIds([SESSION_ID, SIDECHAIN_ID])(reduced, back);
      expect(namespaceKeysOf(back.trajectories[1]?.trajectory)).toEqual(["harness", "record"]);
    },
  },
  {
    name: "an empty payload under verbatim's namespace on a part",
    edit: (document) =>
      withStep(document, 7, (step) => ({
        ...step,
        content: (step.content ?? []).map((part, index) =>
          index === 1 ? { ...part, extensions: { [NS]: {} } } : part,
        ),
      })),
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
      withStep(document, 8, (step) => ({
        ...step,
        content: (step.content ?? []).map((part, index) =>
          index === 0 ? { ...part, extensions: { [NS]: { injected: { kind: "meta" } } } } : part,
        ),
      })),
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
      withStep(document, 13, (step) => ({
        ...step,
        content: (step.content ?? []).map((part, index) =>
          index === 0 ? withNamespaceKey(part, "injected", { kind: "meta" }) : part,
        ),
      })),
    refused: [{ path: `steps[13].content[0].extensions["${NS}"].injected`, why: MARK_NOT_CARRIED }],
    same: [0, 13],
  },
  {
    name: "a mark on a result's text",
    edit: (document) =>
      withStep(document, 11, (step) =>
        withAction(step, 0, (action) => ({
          ...action,
          output: (action.output ?? []).map((part, index) =>
            index === 0 ? { ...part, extensions: { [NS]: { injected: { kind: "meta" } } } } : part,
          ),
        })),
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
      withStep(document, 15, (step) => ({
        ...step,
        content: (step.content ?? []).map((part, index) =>
          index === 0 ? { ...part, extensions: { [NS]: { injected: { kind: "nope" } } } } : part,
        ),
      })),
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
      withStep(document, 1, (step) => ({
        ...step,
        content: (step.content ?? []).map((part, index) =>
          index === 0 ? withNamespaceKey(part, "extras", { foo: 1 }) : part,
        ),
      })),
    refused: [{ path: `steps[1].content[0].extensions["${NS}"].extras`, why: STRING_FRAGMENT }],
    same: [0, 1],
  },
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
        content: (step.content ?? []).map(({ extensions: _gone, ...part }) => part as ContentPart),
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
      withStep(document, 8, (step) => ({
        ...step,
        content: (step.content ?? []).map((part, index) =>
          index === 0
            ? {
                ...part,
                extensions: { [NS]: { extras: { type: "text", citations: [1] }, other: 1 } },
              }
            : part,
        ),
      })),
    refused: [{ path: `steps[8].content[0].extensions["${NS}"].other`, why: NAMESPACE_KEY }],
    same: [0, 8],
  },
  // A payload out of the reader's shape goes whole, one judgment per holder: no key of it is named beside.
  {
    name: "a key of its own beside malformed extras on a part",
    edit: (document) =>
      withStep(document, 8, (step) => ({
        ...step,
        content: (step.content ?? []).map((part, index) =>
          index === 0 ? { ...part, extensions: { [NS]: { extras: "bad", unknownKey: 1 } } } : part,
        ),
      })),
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
      withStep(document, 6, ({ start_time: _start, ...step }) => ({
        ...step,
        end_time: "2026-03-04T09:59:59.000Z",
        actions: (step.actions ?? []).map(({ end_time: _end, ...action }) => action),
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
        const { summary: _gone, ...compaction } = step.compaction ?? {};

        return { ...step, compaction: compaction as Step["compaction"] };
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
        const { summary: _gone, ...compaction } = step.compaction ?? {};

        return withRecord(
          { ...step, compaction: compaction as Step["compaction"] },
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
      ["with a key of its own", { name: "claude-code", version: STORE_VERSION, extra: 1 }, "extra"],
      [
        "with constructor beside them",
        { name: "claude-code", version: STORE_VERSION, constructor: 1 },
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
        ).toEqual({ name: "claude-code", version: STORE_VERSION });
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
        withStep(document, 1, (step) => ({
          ...step,
          content: (step.content ?? []).map((part, index) =>
            index === 0 ? withNamespaceKey(part, "extras", extras) : part,
          ),
        })),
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
      withHeader(
        document,
        ({ parent_action_id: _call, parent_step_id: _step, ...header }) => header,
        1,
      ),
    refused: [{ path: `${recordPath("trajectories[1]")}.meta`, why: META_UNLINKED }],
    back: expectIds([SESSION_ID, SIDECHAIN_ID]),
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
        ...withoutNamespace(step),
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
  await withScratch((home) => {
    const written = writeChecked(given, profile(), { home, workspace: WORKSPACE });
    const back = readSession(written.paths[0] ?? "").trajectory;
    expect(stepOf(back, [0, 6])?.actions?.[0]?.arguments).toEqual(
      stepOf(given.trajectory, [0, 6])?.actions?.[0]?.arguments,
    );
  });
});

// The writer gives every restored row the session's id and cwd, so a record's rows from another session are no
// finding of the walk's.
test("a record whose rows carry another session id is written under the session's", async () => {
  const given = withStep(fixture(), 8, (step) =>
    withRecord(
      step,
      withRow(recordOf(step), (row) => ({
        ...row,
        sessionId: "22222222-2222-4222-8222-222222222222",
      })),
    ),
  );
  await withScratch((home) => {
    const written = writeChecked(given, profile(), { home, workspace: WORKSPACE });
    const back = readSession(written.paths[0] ?? "").trajectory;
    const row = entriesOf(recordOf(stepOf(back, [0, 8]) as Step))[0]?.row as JsonObject;
    expect([back.trajectories[0]?.trajectory_id, row.sessionId]).toEqual([SESSION_ID, SESSION_ID]);
  });
});

test("a zero and the largest exact integer are written as given", async () => {
  const given = withArguments(fixture(), { offset: 0, limit: 2 ** 53 - 1 });
  await withScratch((home) => {
    const written = writeChecked(given, profile(), { home, workspace: WORKSPACE });
    const back = readSession(written.paths[0] ?? "").trajectory;
    expect(stepOf(back, [0, 6])?.actions?.[0]?.arguments).toEqual(
      stepOf(given.trajectory, [0, 6])?.actions?.[0]?.arguments,
    );
  });
});

// The reader names a sidechain by its first row carrying an agentId, else by its file, so the writer gives every
// restored row the sidechain's id, as it gives every row the session's id and cwd.
test("a sidechain whose retained rows lack its id is written with it on every row", async () => {
  const given = withTrajectory(fixture(), 1, (side) =>
    withRows(side, (row) => without(row, "agentId")),
  );
  await withScratch((home) => {
    const written = writeChecked(given, profile(), { home, workspace: WORKSPACE });
    const back = readSession(written.paths[0] ?? "").trajectory;
    const ids = rowsOf<JsonObject>(sidechainPathOf(written.paths))
      .filter((row) => (CHAIN_KINDS as readonly string[]).includes(String(row.type)))
      .map((row) => row.agentId);
    expect({
      trajectories: back.trajectories.map((trajectory) => trajectory.trajectory_id),
      rows: ids.length,
      agentIds: [...new Set(ids)],
    }).toEqual({ trajectories: [SESSION_ID, SIDECHAIN_ID], rows: 8, agentIds: [SIDECHAIN_ID] });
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
  await withScratch((home) => {
    const refused = refusedFields(() =>
      writeSession(given, profile(), { home: join(home, "given"), workspace: WORKSPACE }),
    );
    expect(refused).toEqual([
      {
        path: "steps[15].content[0].extensions",
        why: `${NOTHING_LEFT}; [${JSON.stringify(NS)}].injected: ${NAMESPACE_KEY}`,
      },
    ]);
    const { reduced } = expectOnePass(walk, given.trajectory, "a kind on an image part");
    const written = writeChecked({ ...given, trajectory: reduced }, profile(), {
      home: join(home, "reduced"),
      workspace: WORKSPACE,
    });
    const back = readSession(written.paths[0] ?? "").trajectory;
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
  await withScratch((home) => {
    const written = writeChecked(given, profile(), { home, workspace: WORKSPACE });
    const back = readSession(written.paths[0] ?? "").trajectory;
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
  await withScratch((home) => {
    const written = writeChecked(given, profile(), { home, workspace: WORKSPACE });
    expectOwnRow("compact_summary")(
      given.trajectory,
      readSession(written.paths[0] ?? "").trajectory,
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
  await withScratch((home) => {
    const written = writeChecked(given, profile(), { home, workspace: WORKSPACE });
    const back = readSession(written.paths[0] ?? "").trajectory;
    expect(stepOf(back, [0, 8])?.content?.[1]?.extensions).toEqual({
      [NS]: { extras: { source: { label: "ok" } } },
    });
  });
});
