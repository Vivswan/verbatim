// The task store the harness keeps per session under its config directory, derived from the trajectory: every
// TaskCreate and TaskUpdate call the model made, replayed in call order into the records 2.1.353 holds, the files
// it lays them in, and the list the task reminder appends (GAPS `task-list`). The writer lays the files so a live
// turn reads them, and the derive renders the same replay, so both sides show one list.

import { join } from "node:path";
import type { Action, TrajectoryWithSteps } from "../../../atif/document/records.ts";
import type { Mutable } from "../../../atif/document/util.ts";
import { textOf } from "../../../atif/document/util.ts";
import { isJsonObject, type JsonObject, ownValue } from "../../../shared/json.ts";
import { TASKS_DIR } from "../harness/records.ts";

const CREATE_TOOL = "TaskCreate";
const UPDATE_TOOL = "TaskUpdate";
const HIGHWATERMARK_FILE = ".highwatermark";
const TASK_FILE_SUFFIX = ".json";
const JSON_INDENT = 2;
const LIST_HEADING = "\n\nHere are the existing tasks:\n\n";
const DELETED = "deleted";

/** The task tools: their calls fill the store, and their rows restart the task reminder's count. */
export const TASK_TOOLS: ReadonlySet<string> = new Set([CREATE_TOOL, UPDATE_TOOL]);

// The result a create answers with, the form the binary itself matches results by; the id it names is the task's.
const CREATED_RESULT = /^Task #([1-9]\d*) created successfully/;

// The statuses a task on file has, a new task's first; `deleted` is the update that takes a task off the file.
const TASK_STATUSES = ["pending", "in_progress", "completed"] as const;

// The fields an update sets as given, each a string.
const TEXT_FIELDS = ["subject", "description", "activeForm", "owner"] as const;

// The spellings the harness repairs to a field: its snake case, and `id` for the task's (measured for the first three).
const SPELLINGS: Readonly<Record<string, readonly string[]>> = {
  taskId: ["task_id", "id"],
  activeForm: ["active_form"],
  addBlocks: ["add_blocks"],
  addBlockedBy: ["add_blocked_by"],
};

/** A status a task on file has. */
export type TaskStatus = (typeof TASK_STATUSES)[number];

/** One task as the store files it, keys in the writer's order; a key the harness never set is absent. */
export interface TaskRecord {
  readonly id: string;
  readonly subject: string;
  readonly description: string;
  readonly activeForm?: string | undefined;
  readonly owner?: string | undefined;
  readonly status: TaskStatus;
  readonly blocks: readonly string[];
  readonly blockedBy: readonly string[];
  readonly metadata?: JsonObject | undefined;
}

/** The store after the trajectory: the tasks on file in id order, and the highest id a delete took off the file (the `.highwatermark` the harness writes then), 0 with none. */
export interface TaskStore {
  readonly tasks: readonly TaskRecord[];
  readonly highwatermark: number;
}

/** One file of the store: where it goes under the home, and its bytes. */
export interface TaskFile {
  readonly path: string;
  readonly text: string;
}

/**
 * A task under replay: the record's fields writable, its edges as sets. A graph library (graphlib) is the wrong
 * fit: it makes a node for an edge toward a task not on file, which the harness refuses, and lists neighbours in
 * key order where the file keeps insertion order.
 */
type Task = Omit<Mutable<TaskRecord>, "blocks" | "blockedBy"> & {
  readonly blocks: Set<string>;
  readonly blockedBy: Set<string>;
};

/** The replay's running state: the tasks on file, the highest id a delete took off, and the highest id issued. */
interface Replay {
  readonly tasks: Map<string, Task>;
  highwatermark: number;
  issued: number;
}

// A field of the call's input, under its name or a spelling the harness repairs to it.
function field(args: JsonObject, name: string): unknown {
  const spellings = [name, ...(SPELLINGS[name] ?? [])];
  const spelled = spellings.find((spelling) => ownValue(args, spelling) !== undefined);

  return spelled === undefined ? undefined : ownValue(args, spelled);
}

function isStatus(value: unknown): value is TaskStatus {
  return typeof value === "string" && (TASK_STATUSES as readonly string[]).includes(value);
}

/** The strings among `value`'s items; none for anything but an array. */
export function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

// The id a create's result names, or none for a result of another form (a trajectory from elsewhere).
function reportedId(action: Action): number | undefined {
  const digits = CREATED_RESULT.exec(textOf(action.output))?.[1];

  return digits === undefined ? undefined : Number(digits);
}

// A new task: its description the subject where none is given, as the harness fills it.
function created(args: JsonObject, id: number): Task | undefined {
  if (typeof args.subject !== "string") return undefined;

  const activeForm = field(args, "activeForm");
  const task: Task = {
    id: String(id),
    subject: args.subject,
    description: typeof args.description === "string" ? args.description : args.subject,
    status: TASK_STATUSES[0],
    blocks: new Set(),
    blockedBy: new Set(),
  };
  if (typeof activeForm === "string") task.activeForm = activeForm;
  if (isJsonObject(args.metadata)) task.metadata = args.metadata;

  return task;
}

// Metadata as the tool merges it: the keys given over the task's, a null value taking its key off (the tool's own
// description; the merge measured key by key, GAPS `task-list`). Not json-merge-patch's apply, which recurses
// (RFC 7396): `{a: {b: 1}}` patched with `{a: {c: 2}}` keeps `b` under apply, where this puts the given value in
// the key's place.
function merged(current: JsonObject | undefined, given: JsonObject): JsonObject {
  const entries = new Map(Object.entries(current ?? {}));
  for (const [key, value] of Object.entries(given)) {
    if (value === null) entries.delete(key);
    else entries.set(key, value);
  }

  return Object.fromEntries(entries);
}

// One dependency, on both tasks and only between tasks on file: the harness adds none toward a task it cannot read.
function linked(tasks: Map<string, Task>, blocker: string, blocked: string): void {
  const from = tasks.get(blocker);
  const to = tasks.get(blocked);
  if (from === undefined || to === undefined) return;

  from.blocks.add(blocked);
  to.blockedBy.add(blocker);
}

// The edges an update adds, each input field naming the other end in its direction.
function edged(tasks: Map<string, Task>, task: Task, args: JsonObject): void {
  for (const other of strings(field(args, "addBlockedBy"))) linked(tasks, other, task.id);
  for (const other of strings(field(args, "addBlocks"))) linked(tasks, task.id, other);
}

// A deletion takes the task off the file and its id out of every other task's edges.
function deleted(tasks: Map<string, Task>, id: string): void {
  tasks.delete(id);
  for (const other of tasks.values()) {
    other.blocks.delete(id);
    other.blockedBy.delete(id);
  }
}

// An update as the harness applies it to a task on file: a status the tool's input refuses leaves the call
// unapplied, `deleted` takes the task off the file, else the fields given are set. The deleted id comes back.
function updated(tasks: Map<string, Task>, args: JsonObject): string | undefined {
  const taskId = field(args, "taskId");
  const task = typeof taskId === "string" ? tasks.get(taskId) : undefined;
  if (task === undefined) return undefined;

  const status = args.status;
  if (status === DELETED) {
    deleted(tasks, task.id);
    return task.id;
  }
  if (status !== undefined && !isStatus(status)) return undefined;

  for (const name of TEXT_FIELDS) {
    const value = field(args, name);
    if (typeof value === "string") task[name] = value;
  }
  if (status !== undefined) task.status = status;
  if (isJsonObject(args.metadata)) task.metadata = merged(task.metadata, args.metadata);
  edged(tasks, task, args);

  return undefined;
}

// One call into the store: a call the harness refused (`errored`), never answered (no output), or short of its
// tool's input changes nothing; an update edits a task on file, a delete raising the mark to the id it took off;
// a create takes the id its result names, else one past the highest issued (the highest on file or in the mark,
// as the harness counts), and under an id on file it replaces that task, its edges cleared.
function applied(replay: Replay, action: Action): void {
  if (action.errored === true || action.output === undefined) return;
  if (action.arguments === undefined) return;

  if (action.name === UPDATE_TOOL) {
    const removed = updated(replay.tasks, action.arguments);
    if (removed !== undefined)
      replay.highwatermark = Math.max(replay.highwatermark, Number(removed));
    return;
  }

  const id = reportedId(action) ?? replay.issued + 1;
  const task = created(action.arguments, id);
  if (task === undefined) return;

  if (replay.tasks.has(task.id)) deleted(replay.tasks, task.id);
  replay.tasks.set(task.id, task);
  replay.issued = Math.max(replay.issued, id);
}

// The record's keys in the writer's order; JSON leaves an undefined one out.
function recordOf(task: Task): TaskRecord {
  return {
    id: task.id,
    subject: task.subject,
    description: task.description,
    activeForm: task.activeForm,
    owner: task.owner,
    status: task.status,
    blocks: [...task.blocks],
    blockedBy: [...task.blockedBy],
    metadata: task.metadata,
  };
}

/**
 * The store the trajectory leaves: the main trajectory's task calls replayed in the order of their rows, which the
 * walk holds a response's calls to; a sidechain's calls are not read (GAPS `task-list`).
 */
export function replayTasks(trajectory: TrajectoryWithSteps): TaskStore {
  const replay: Replay = { tasks: new Map(), highwatermark: 0, issued: 0 };
  for (const step of trajectory.steps) {
    for (const action of step.actions ?? []) {
      if (TASK_TOOLS.has(action.name)) applied(replay, action);
    }
  }
  const byId = [...replay.tasks.values()].sort((a, b) => Number(a.id) - Number(b.id));

  return { tasks: byId.map(recordOf), highwatermark: replay.highwatermark };
}

/** The folder the harness keeps the session's task store in under `home`. */
export function taskDirectory(home: string, sessionId: string): string {
  return join(home, TASKS_DIR, sessionId);
}

/** The files of the store under `home`: the highwatermark where a delete set one, then one file per task on file. */
export function taskFiles(home: string, sessionId: string, store: TaskStore): TaskFile[] {
  const dir = taskDirectory(home, sessionId);
  const files = store.tasks.map((task) => ({
    path: join(dir, `${task.id}${TASK_FILE_SUFFIX}`),
    text: JSON.stringify(task, null, JSON_INDENT),
  }));
  if (store.highwatermark > 0) {
    files.unshift({ path: join(dir, HIGHWATERMARK_FILE), text: String(store.highwatermark) });
  }

  return files;
}

/** What the task reminder carries after its text with tasks on file: the heading, then `#<id>. [<status>] <subject>` per task; nothing with none. */
export function taskList(store: TaskStore): string {
  if (store.tasks.length === 0) return "";

  const lines = store.tasks.map((task) => `#${task.id}. [${task.status}] ${task.subject}`);

  return `${LIST_HEADING}${lines.join("\n")}`;
}
