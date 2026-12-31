// The task store the writer derives from a trajectory's TaskCreate and TaskUpdate calls, held to what 2.1.353 keeps
// under tasks/<session id>/ and shows in the task reminder (GAPS `task-list`): the files byte for byte, the list
// text, the update rules the second probe measured, a rewrite replacing the folder, and a document with no task
// calls leaving none. A replay that drifted would lay a store the live run lists differently from what the derive shows.
import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { sessionOf } from "../../../../src/api/session/atif.ts";
import { rootTrajectory } from "../../../../src/atif/document/model.ts";
import type { Action, Step } from "../../../../src/atif/document/records.ts";
import { files, sessionPath } from "../../../../src/harnesses/claude-code/session/locate.ts";
import {
  replayTasks,
  type TaskRecord,
  type TaskStatus,
  taskList,
} from "../../../../src/harnesses/claude-code/store/tasks.ts";
import type { SessionDocument } from "../../../../src/harnesses/contract/records/records.ts";
import { withoutFields } from "../../../../src/harnesses/contract/walk/paths.ts";
import {
  agentStep,
  document as suiteDoc,
  toolAction,
  userStep,
} from "../../../../src/profile/probe/suite/util.ts";
import type { JsonObject } from "../../../../src/shared/json.ts";
import { profile, TASKS_ATIF, WORKSPACE, withScratch, writeChecked } from "../harness/fixtures.ts";

const TASKS_SESSION_ID = "44444444-4444-4444-8444-444444444444";
const SHAPES_SESSION_ID = "55555555-5555-4555-8555-555555555555";

// The files the writer owes for the fixture's calls, hand-written in the form 2.1.353 keeps (measured): two-space
// JSON, `owner` before `status` once set, no trailing newline; the deleted fourth task has none.
const TASK_FILES = {
  "1.json": `{
  "id": "1",
  "subject": "Write the parser",
  "description": "Parse the notes file into rows",
  "activeForm": "Writing the parser",
  "status": "in_progress",
  "blocks": [
    "3"
  ],
  "blockedBy": []
}`,
  "2.json": `{
  "id": "2",
  "subject": "Test the parser",
  "description": "Cover the empty file and the long line",
  "activeForm": "Testing the parser",
  "status": "completed",
  "blocks": [],
  "blockedBy": []
}`,
  "3.json": `{
  "id": "3",
  "subject": "Document the parser",
  "description": "One paragraph in the README",
  "activeForm": "Documenting the parser",
  "owner": "reviewer",
  "status": "pending",
  "blocks": [],
  "blockedBy": [
    "1"
  ]
}`,
} as const;
const HIGHWATERMARK = "4";
const LIST =
  "\n\nHere are the existing tasks:\n\n#1. [in_progress] Write the parser\n#2. [completed] Test the parser\n#3. [pending] Document the parser";

// A task file with nested metadata, in the measured form.
const TAGGED_FILE = `{
  "id": "2",
  "subject": "Tagged",
  "description": "With metadata",
  "activeForm": "Revising",
  "status": "pending",
  "blocks": [],
  "blockedBy": [
    "1"
  ],
  "metadata": {
    "kind": "probe",
    "n": 2
  }
}`;

function create(id: string, args: JsonObject, result: string): Action {
  return toolAction(id, "TaskCreate", args, result);
}

function update(id: string, args: JsonObject, result = "Updated task"): Action {
  return toolAction(id, "TaskUpdate", args, result);
}

// A document the writer takes, from the suite helper's steps under `id`: a person's row carries one time, so the
// user step's end the helper stamps goes.
function writable(id: string, steps: readonly Step[]): SessionDocument {
  return {
    trajectory: withoutFields(suiteDoc(id, steps), ["trajectories[0].steps[0].end_time"]),
    blobs: new Map(),
  };
}

function noTaskDocument(id: string): SessionDocument {
  return writable(id, [
    userStep("Read it."),
    agentStep("Reading.", [toolAction("call_r", "Read", { file_path: "/w/a" }, "line\t")]),
  ]);
}

// The second probe's calls, hand-authored: a create without an active form, one with metadata, an edge each way,
// an edge to a task not on file, a metadata merge with a key taken off, a create without a description, a refused
// status, a repeated edge, a delete, an update of a task not on file, the repaired spellings, a renaming update.
function shapesDocument(): SessionDocument {
  return writable(SHAPES_SESSION_ID, [
    userStep("Plan it."),
    agentStep("Planning.", [
      create(
        "c1",
        { subject: "Bare", description: "No active form" },
        "Task #1 created successfully: Bare",
      ),
      create(
        "c2",
        {
          subject: "Tagged",
          description: "With metadata",
          activeForm: "Tagging",
          metadata: { kind: "probe", n: 1 },
        },
        "Task #2 created successfully: Tagged",
      ),
      create(
        "c3",
        { subject: "Blocker", description: "Blocks the bare one", activeForm: "Blocking" },
        "Task #3 created successfully: Blocker",
      ),
    ]),
    agentStep("Linking.", [
      update("c4", { taskId: "3", addBlocks: ["1"] }, "Updated task #3 blocks"),
      update("c4b", { taskId: "1", addBlocks: ["2"] }, "Updated task #1 blocks"),
      update("c5", { taskId: "2", addBlockedBy: ["9"] }, "Updated task #2 \n\nNo dependency added"),
      update("c6", { taskId: "2", metadata: { n: 2, extra: true } }, "Updated task #2 metadata"),
      update("c6b", { taskId: "2", metadata: { extra: null } }, "Updated task #2 metadata"),
      create("c7", { subject: "No description" }, "Task #4 created successfully: No description"),
      {
        action_id: "c8",
        name: "TaskUpdate",
        arguments: { taskId: "1", status: "bogus" },
        errored: true,
        output: [{ type: "text", text: "InputValidationError" }],
      },
      update("c9", { taskId: "3", addBlocks: ["1"] }, "Updated task #3"),
      update("c10", { taskId: "3", status: "deleted" }, "Updated task #3 deleted"),
      update("c11", { taskId: "7", status: "completed" }, "Task not found"),
      update("c12", { task_id: "1", status: "in_progress" }, "Updated task #1 status"),
      update("c13", { id: "2", active_form: "Revising" }, "Updated task #2 activeForm"),
      create(
        "c14",
        { subject: "Snake", description: "Snake case active form", active_form: "Snaking" },
        "Task #5 created successfully: Snake",
      ),
      update(
        "c15",
        {
          taskId: "1",
          subject: "Bare, renamed",
          description: "Renamed too",
          activeForm: "Renaming",
        },
        "Updated task #1 subject, description, activeForm",
      ),
    ]),
    agentStep("Done.", []),
  ]);
}

test("the fixture's calls replay to the list 2.1.353's reminder showed and the store it kept under tasks/<session id>/, no .lock, which files() lists", async () => {
  await withScratch(async (home) => {
    const document = await sessionOf(TASKS_ATIF);
    expect(taskList(replayTasks(rootTrajectory(document.trajectory)))).toBe(LIST);

    const written = await writeChecked(document, profile(), {
      home,
      userHome: home,
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    const dir = join(home, "tasks", TASKS_SESSION_ID);

    expect(written.sessionId).toBe(TASKS_SESSION_ID);
    expect(written.paths).toEqual([
      sessionPath(home, WORKSPACE, TASKS_SESSION_ID),
      join(dir, ".highwatermark"),
      ...Object.keys(TASK_FILES).map((name) => join(dir, name)),
    ]);
    expect(files(home, TASKS_SESSION_ID)).toEqual([...written.paths].sort());
    for (const [name, text] of Object.entries(TASK_FILES)) {
      expect(readFileSync(join(dir, name), "utf8")).toBe(text);
    }
    expect(readFileSync(join(dir, ".highwatermark"), "utf8")).toBe(HIGHWATERMARK);
    expect(existsSync(join(dir, ".lock"))).toBe(false);
  });
});

// Measured in the second probe: a missing description takes the subject; `active_form`, `task_id`, and `id` are
// repaired to their fields; metadata merges (a null taking its key off, as the tool says); an edge lands on both
// tasks and not at all toward a task not on file; a delete clears the task's id from the others' edges and sets the
// highwatermark to the id taken off, so the next id is one past the highest on file or in the mark.
test("the replay applies the update rules 2.1.353 showed: defaults, repaired spellings, merged metadata, edges only between tasks on file, a delete's mark and edge cleanup", async () => {
  await withScratch(async (home) => {
    const document = shapesDocument();
    const store = replayTasks(rootTrajectory(document.trajectory));
    const task = (
      record: Omit<TaskRecord, "status" | "blocks" | "blockedBy"> &
        Partial<Pick<TaskRecord, "status" | "blocks" | "blockedBy">>,
    ): TaskRecord => ({ status: "pending", blocks: [], blockedBy: [], ...record });

    expect(store).toEqual({
      highwatermark: 3,
      tasks: [
        task({
          id: "1",
          subject: "Bare, renamed",
          description: "Renamed too",
          activeForm: "Renaming",
          status: "in_progress",
          blocks: ["2"],
        }),
        task({
          id: "2",
          subject: "Tagged",
          description: "With metadata",
          activeForm: "Revising",
          blockedBy: ["1"],
          metadata: { kind: "probe", n: 2 },
        }),
        task({ id: "4", subject: "No description", description: "No description" }),
        task({
          id: "5",
          subject: "Snake",
          description: "Snake case active form",
          activeForm: "Snaking",
        }),
      ],
    });

    const written = await writeChecked(document, profile(), {
      home,
      userHome: home,
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    const dir = join(home, "tasks", SHAPES_SESSION_ID);
    expect(written.paths.slice(1)).toEqual(
      [".highwatermark", "1.json", "2.json", "4.json", "5.json"].map((name) => join(dir, name)),
    );
    expect(readFileSync(join(dir, ".highwatermark"), "utf8")).toBe("3");
    expect(readFileSync(join(dir, "2.json"), "utf8")).toBe(TAGGED_FILE);
  });
});

// The store is the replay's alone, as the harness's own folder is the calls' alone: a session written again into a
// home that holds its earlier folder gets the new replay, the earlier files gone.
test("a rewrite of the session into the same home replaces its task folder, gone when the trajectory has no task calls", async () => {
  await withScratch(async (home) => {
    await writeChecked(await sessionOf(TASKS_ATIF), profile(), {
      home,
      userHome: home,
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    const dir = join(home, "tasks", TASKS_SESSION_ID);
    expect(existsSync(join(dir, "3.json"))).toBe(true);

    const written = await writeChecked(noTaskDocument(TASKS_SESSION_ID), profile(), {
      home,
      userHome: home,
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });

    expect(written.paths).toHaveLength(1);
    expect(existsSync(dir)).toBe(false);
    expect(files(home, TASKS_SESSION_ID)).toEqual(written.paths);
  });
});

// A call the harness refused (errored) or never answered (no output, a dangling call) issues no id, so the next
// create without a reported id takes the one after; an update naming a task not on file or naming none changes
// nothing; a create takes the id its result names (the harness's own form), replacing a task on file under it;
// no delete leaves no highwatermark.
test("the replay skips an errored or unanswered create and an update of an unknown or unnamed task, takes a created id from the result, and counts past both", () => {
  const steps = [
    userStep("Track it."),
    agentStep("Planning.", [
      create(
        "call_a",
        { subject: "Keep", description: "Kept" },
        "Task #1 created successfully: Keep",
      ),
      toolAction("call_b", "TaskCreate", { subject: "Lost", description: "Lost" }, "refused", {
        message: "refused",
      }),
      {
        action_id: "call_u",
        name: "TaskCreate",
        arguments: { subject: "Cut", description: "Cut" },
      },
    ]),
    agentStep("Updating.", [
      update("call_c", { taskId: "9", status: "completed" }, "Task 9 not found"),
      update("call_d", { status: "completed" }, "no task named"),
      create("call_e", { subject: "Plain", description: "No id in its result" }, "ok"),
    ]),
    agentStep("Later.", [
      create(
        "call_f",
        { subject: "Late", description: "Named by its result" },
        "Task #4 created successfully: Late",
      ),
      update(
        "call_g",
        { taskId: "4", status: "completed", addBlocks: ["2"] },
        "Updated task #4 status, blocks",
      ),
      create("call_h", { subject: "Last", description: "Past the highest issued" }, "ok"),
      create(
        "call_i",
        { subject: "Again", description: "Under an id on file" },
        "Task #2 created successfully: Again",
      ),
    ]),
  ];
  const store = replayTasks(rootTrajectory(suiteDoc("tasks-edges", steps)));
  const task = (
    id: string,
    subject: string,
    description: string,
    status: TaskStatus = "pending",
  ): TaskRecord => ({ id, subject, description, status, blocks: [], blockedBy: [] });

  expect(store).toEqual({
    highwatermark: 0,
    tasks: [
      task("1", "Keep", "Kept"),
      task("2", "Again", "Under an id on file"),
      task("4", "Late", "Named by its result", "completed"),
      task("5", "Last", "Past the highest issued"),
    ],
  });
});

test("a document with no task calls writes no tasks folder, lists no task file, and appends no list", async () => {
  await withScratch(async (home) => {
    const document = noTaskDocument("no-tasks");
    const written = await writeChecked(document, profile(), {
      home,
      userHome: home,
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });

    expect(written.paths).toHaveLength(1);
    expect(files(home, written.sessionId)).toEqual(written.paths);
    expect(existsSync(join(home, "tasks"))).toBe(false);
    expect(taskList(replayTasks(rootTrajectory(document.trajectory)))).toBe("");
  });
});
