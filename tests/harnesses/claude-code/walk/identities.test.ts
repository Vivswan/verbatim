// The keys the store indexes, each written once (identities.ts): a key one file indexes (a response id, a row
// uuid, a sidechain file, a call's marker) written twice is refused by its path, and the two controls: a record's
// rows from another session, or a sidechain's rows lacking its id, take the id the writer gives every restored
// row. Every case asserts the typed refusal, the one-pass contract, and that the document less the refused paths
// writes and reads back as the rule claims (refusal-cases.ts); the other classes are refusals.test.ts and rows.test.ts.
import { expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { omit } from "es-toolkit";
import { validate, version } from "uuid";
import { UnwritableDocumentError } from "../../../../src/atif/document/model.ts";
import type { Step, TrajectoryWithSteps } from "../../../../src/atif/document/records.ts";
import { CHAIN_KINDS } from "../../../../src/harnesses/claude-code/harness/records.ts";
import { sessionIdOf } from "../../../../src/harnesses/claude-code/session/locate.ts";
import { readSession } from "../../../../src/harnesses/claude-code/session/read.ts";
import { unsupportedFields } from "../../../../src/harnesses/claude-code/walk/walk.ts";
import type { SessionDocument } from "../../../../src/harnesses/contract/records.ts";
import { UNSPELLED_ID } from "../../../../src/harnesses/contract/walk.ts";
import type { JsonObject } from "../../../../src/shared/json.ts";
import { withoutNamespace } from "../../census/record-contract.ts";
import {
  AGENT_ID,
  profile,
  rowsOf,
  SESSION_ID,
  sidechainPathOf,
  UNLINKED_SESSION,
  WORKSPACE,
  withScratch,
  writeChecked,
  writeUnder,
} from "../harness/fixtures.ts";
import {
  type Case,
  DUPLICATE_ROWS,
  type Edit,
  type Extended,
  entriesOf,
  expectIds,
  expectRefused,
  FROM_LAST_RESPONSE,
  fixture,
  markGone,
  NS,
  outOfShape,
  recordOf,
  recordPath,
  stepOf,
  wholeRecord,
  withAction,
  withHeader,
  withRecord,
  withRow,
  withStep,
  withTrajectory,
} from "../harness/refusal-cases.ts";

const DUPLICATE_FILE =
  "another sidechain writes the same transcript, or the meta file beside it, under the session folder; without the record the sidechain writes under its own id";
const NO_DESTINATION =
  "no record places its transcript, and its id carries a path separator, so it names none under the session folder's subagents/; the sidechain has no file";
const YIELDED_NO_DESTINATION =
  "another sidechain writes the same transcript under the session folder, and its own id names no transcript free for it; the sidechain has no file";
const DUPLICATE_ID =
  "another trajectory of the document carries its id, which names the sidechain's transcript; ATIF holds ids unique, so this one goes whole";
const META_LINK =
  "the meta file names the call that spawned the sidechain from parent_action_id, which the reader takes the link back from; this record names another, or none, so it goes whole";

const SECOND_ID = "aaaa000000000002";
const THIRD_ID = "aaaa000000000003";

// The session with a teammate and a forked-skill sidechain, whose meta files name no call (GAPS `unlinked-sidechain`).
const UNLINKED_DOCUMENT = await readSession(UNLINKED_SESSION);

// The sidechain again under another id: fresh, with no record of the first's rows, or as read, its records
// carrying the first's rows. Its header names nothing a shape row or an environment row answers for, since
// without the first's rows it has neither.
function sidechainAgain(document: SessionDocument, fresh: boolean): TrajectoryWithSteps {
  const side = document.trajectory.trajectories[1] as TrajectoryWithSteps;
  const header = omit(side.trajectory, ["extensions"]);
  const agent = omit(header.agent, ["system_instructions", "tools"]);
  const again = { ...side, trajectory_id: SECOND_ID, trajectory: header };
  const copy = fresh ? withoutNamespace(again, ["trajectories", 0]) : again;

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

const expectThreeTrajectories = expectIds([SESSION_ID, AGENT_ID, SECOND_ID]);

const IDENTITY_CASES: Case[] = [
  {
    name: "two fresh responses naming one response id",
    edit: (document) =>
      [7, 13].reduce(
        (edited, index) =>
          withStep(edited, index, (step) => ({
            ...withoutNamespace(step, ["steps", 0]),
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
    refused: [wholeRecord("steps[18]", DUPLICATE_ROWS)],
    same: [0, 18],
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
            file: `old-name/subagents/agent-${AGENT_ID}.jsonl`,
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
    back: expectIds([SESSION_ID, AGENT_ID]),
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
    back: expectIds([SESSION_ID, AGENT_ID]),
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
    back: expectIds([SESSION_ID, AGENT_ID, SECOND_ID, THIRD_ID]),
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
    back: expectIds([SESSION_ID, AGENT_ID, SECOND_ID, THIRD_ID]),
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
        recordedSidechain(document, SECOND_ID, `agent-${AGENT_ID}.jsonl.record`),
      ]),
    refused: [wholeRecord("trajectories[2]", DUPLICATE_FILE)],
    back: expectIds([SESSION_ID, AGENT_ID, SECOND_ID]),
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
    back: expectIds([SESSION_ID, AGENT_ID, "a/b"]),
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
    back: expectIds([SESSION_ID, AGENT_ID, SECOND_ID]),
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
    back: expectIds([SESSION_ID, AGENT_ID, "dup"]),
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
    back: expectIds([SESSION_ID, AGENT_ID, SECOND_ID, "a/b"]),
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
    back: expectIds([SESSION_ID, AGENT_ID, "dup"]),
  },
  {
    name: "a fresh sidechain under the session's id, beside a session agent model other than its last response's",
    edit: (document) => {
      const fresh = freshSidechain(document, SESSION_ID);
      const agent = omit(fresh.trajectory.agent, ["model"]);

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
    back: expectIds([SESSION_ID, AGENT_ID]),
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
          recordedSidechain(document, THIRD_ID, `agent-${AGENT_ID}.jsonl`),
          recordedSidechain(document, "a/b", `agent-${SECOND_ID}.jsonl`),
        ],
      ),
    refused: [
      { path: recordPath("trajectories[1]"), why: DUPLICATE_FILE },
      wholeRecord("trajectories[3]", DUPLICATE_FILE),
    ],
    back: expectIds([SESSION_ID, AGENT_ID, SECOND_ID, THIRD_ID, "a/b"]),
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
  // An unlinked meta names no call; given a parent action, the meta file written would name that call, so the
  // retained meta goes whole and the fresh one names the link.
  {
    name: "a retained meta naming no call, once its sidechain names a parent action",
    document: () => structuredClone(UNLINKED_DOCUMENT),
    edit: (document) =>
      withHeader(document, (header) => ({ ...header, parent_action_id: "toolu_902" }), 2),
    refused: [{ path: `${recordPath("trajectories[2]")}.meta`, why: META_LINK }],
    back: (_reduced, back) => {
      const forked = back.trajectories[2] as TrajectoryWithSteps;
      expect(forked.trajectory.parent_action_id).toBe("toolu_902");
      expect((recordOf(forked.trajectory).meta as JsonObject).toolUseId).toBe("toolu_902");
    },
  },
  // A result row written fresh goes at the last line the step's rows and recorded results reach, before a recorded
  // result at that line only by call order: here the first call's, ahead of the recorded second result, which
  // still carries the step's end.
  {
    name: "a result record whose row's uuid is its response's, so the result is written fresh before the recorded second",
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
    refused: [wholeRecord("trajectories[1].steps[3].actions[0]", DUPLICATE_ROWS)],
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
  // The call stands after the content, so its record is counted against the file's uuids as the step's is.
  {
    name: "a response appended without its marker, its record and its call's going as duplicates of the first copy's rows",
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
      wholeRecord("steps[18]", DUPLICATE_ROWS),
      wholeRecord("steps[18].actions[0]", DUPLICATE_ROWS),
      {
        path: "steps[18].metrics.response_id",
        why: "the reader folds rows into one response by this id, and another response of the file already carries it; without it the writer mints one",
      },
    ],
    back: (_reduced, back) => {
      const ids = [6, 18].map((index) => stepOf(back, [0, index])?.metrics?.response_id);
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
  await withScratch(async (home) => {
    const written = await writeChecked(given, profile(), {
      home,
      userHome: home,
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    const back = (await readSession(written.paths[0] ?? "")).trajectory;
    const row = entriesOf(recordOf(stepOf(back, [0, 8]) as Step))[0]?.row as JsonObject;
    expect([back.trajectories[0]?.trajectory_id, row.sessionId]).toEqual([SESSION_ID, SESSION_ID]);
  });
});

// The reader names a sidechain by its first row carrying an agentId, else by its file, so the writer gives every
// restored row the sidechain's id, as it gives every row the session's id and cwd.
test("a sidechain whose retained rows lack its id is written with it on every row", async () => {
  const given = withTrajectory(fixture(), 1, (side) =>
    withRows(side, (row) => omit(row, ["agentId"])),
  );
  await withScratch(async (home) => {
    const written = await writeChecked(given, profile(), {
      home,
      userHome: home,
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    const back = (await readSession(written.paths[0] ?? "")).trajectory;
    const ids = (await rowsOf<JsonObject>(sidechainPathOf(written.paths)))
      .filter((row) => (CHAIN_KINDS as readonly string[]).includes(String(row.type)))
      .map((row) => row.agentId);
    expect({
      trajectories: back.trajectories.map((trajectory) => trajectory.trajectory_id),
      rows: ids.length,
      agentIds: [...new Set(ids)],
    }).toEqual({ trajectories: [SESSION_ID, AGENT_ID], rows: 8, agentIds: [AGENT_ID] });
  });
});

// The session file is named by the trajectory id, hashed to a v5 UUID when it is none, and a fresh sidechain's
// file by its id: uuid v5 throws a URIError on a lone surrogate, which the walk admitted and the writer let
// escape before any file, and the disk gives a file so named back as U+FFFD, so two sidechain ids apart only
// there would share one file. The root's id is the writer's own error before any file; a fresh sidechain's takes
// the sidechain whole; a recorded sidechain keeps its recorded name, its rows carrying the id, and stands; a
// paired surrogate hashes.
test("a lone surrogate in the root's id is refused before anything is written, in a fresh sidechain's id takes the sidechain whole, a recorded sidechain stands, and a paired one is written under its hash", async () => {
  const lone = `${AGENT_ID}\ud800`;
  const renamedRoot = (suffix: string): SessionDocument =>
    withTrajectory(
      withTrajectory(fixture(), 0, (root) => ({
        ...root,
        trajectory_id: `${SESSION_ID}${suffix}`,
      })),
      1,
      (sidechain) => ({
        ...sidechain,
        trajectory: { ...sidechain.trajectory, parent_trajectory_id: `${SESSION_ID}${suffix}` },
      }),
    );
  const rootLone = renamedRoot("\ud800");
  const walk = (): unknown => unsupportedFields(rootLone.trajectory, WORKSPACE, rootLone.blobs);
  expect(walk).toThrow(UnwritableDocumentError);
  expect(walk).toThrow(`claude-code cannot write trajectory_id: ${UNSPELLED_ID}`);
  await withScratch(async (home) => {
    const thrown = await writeUnder(rootLone, profile(), {
      home,
      userHome: home,
      workspace: WORKSPACE,
      tree: WORKSPACE,
    }).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(thrown).toBeInstanceOf(UnwritableDocumentError);
    expect(readdirSync(home)).toEqual([]);

    const paired = renamedRoot("\u{1F600}");
    const written = await writeChecked(paired, profile(), {
      home,
      userHome: home,
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    const hashed = sessionIdOf(`${SESSION_ID}\u{1F600}`);
    expect([validate(hashed), version(hashed)]).toEqual([true, 5]);
    expect(basename(written.paths[0] ?? "")).toBe(`${hashed}.jsonl`);
    const back = (await readSession(written.paths[0] ?? "")).trajectory;
    expect(back.trajectories.map((entry) => entry.trajectory_id).toSorted()).toEqual(
      [AGENT_ID, hashed].toSorted(),
    );

    const recorded = withTrajectories(fixture(), [
      recordedSidechain(fixture(), lone, "agent-recorded.jsonl"),
    ]);
    const kept = await writeChecked(recorded, profile(), {
      home: join(home, "recorded"),
      userHome: join(home, "recorded"),
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    const keptBack = (await readSession(kept.paths[0] ?? "")).trajectory;
    expect(keptBack.trajectories.map((entry) => entry.trajectory_id).toSorted()).toEqual(
      [SESSION_ID, AGENT_ID, lone].toSorted(),
    );
  });
  await expectRefused({
    name: "a lone surrogate in a fresh sidechain's id",
    edit: (document) => withTrajectories(document, [freshSidechain(document, lone)]),
    refused: [{ path: "trajectories[2]", why: UNSPELLED_ID }],
    back: expectIds([SESSION_ID, AGENT_ID]),
  });
});

// A recorded transcript name holding a lone surrogate is one the disk spells as U+FFFD, so two records naming one
// such file would be one file; the name is no transcript's, and each sidechain is judged by its own id as a fresh
// one: the first's id is the U+FFFD spelling, so it writes fresh under it, and the second's holds the surrogate,
// so it goes whole. Before this rule the assignment kept the first record, and the second write took its file.
// The name is judged as given: under bun (the unit tier's runtime) node:path's resolve and join spell the
// surrogate as U+FFFD too, where node 24's keep it, so a resolved name would pass here and fail there.
test("two recorded sidechains naming one transcript file that is not well formed lose their records; the first writes fresh under its U+FFFD id, the other goes whole", async () => {
  const file = "agent-x\ud800.jsonl";
  await expectRefused({
    name: "two records on one file not well formed",
    edit: (document) =>
      withTrajectories(document, [
        recordedSidechain(document, "x\ufffd", file),
        recordedSidechain(document, "b\ud800", file),
      ]),
    refused: [
      wholeRecord(
        "trajectories[2]",
        outOfShape(
          "file: a transcript under the session folder's subagents/, with a transcript suffix and a well-formed name",
        ),
      ),
      { path: "trajectories[3]", why: UNSPELLED_ID },
    ],
    back: expectIds([SESSION_ID, AGENT_ID, "x\ufffd"]),
  });
});
