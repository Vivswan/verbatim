// The continuous history's own pieces, the ones the derive reads with no row of the harness's to go by: where it
// met the steps and the bodies it clones from, what a hand-written block or result takes from the process body,
// the refusals the history earns by name, and the task reminder's text (GAPS continuous-history).

import { omit } from "es-toolkit";
import type { Step, TrajectoryWithSteps } from "../../../atif/document/records.ts";
import type { LiveRequests, Profile } from "../../../profile/store/records.ts";
import type { SessionDocument, Turn } from "../../contract/records/records.ts";
import type { Block } from "../harness/records.ts";
import { BUILT_KEYS, responseBlocks } from "../store/parts.ts";
import { replayTasks, TASK_TOOLS, taskList } from "../store/tasks.ts";
import { type RequestSettings, refusedBy } from "./settings.ts";
import type { WireMessage } from "./wire.ts";

// The part kind a response block is read as, whose built keys (BUILT_KEYS) are the block's own; what the API puts
// beside them on a returned block (`citations` null on a text, a direct `caller` on a tool_use at 2.1.353) the
// process stores and replays, and the cache mark is the turn's.
const PART_KIND_OF_BLOCK: Readonly<Record<string, keyof typeof BUILT_KEYS>> = {
  text: "text",
  tool_use: "action",
  thinking: "reasoning",
};

const CACHE_KEY = "cache_control";

/** Where the harness met the steps: by its own rows, or, for steps it never wrote, at the turn (the resumed history) or at the first step (the continuous one). */
export type Opened = "rows" | "turn" | "first-step";

// Whether the harness's own row for a tool's result spells `is_error` false, by tool, as the process body shows
// (Bash's did, Read's and Edit's did not, at 2.1.353); a hand-written result of such a tool that errored not takes
// it under the continuous history, one that errored carrying its own.
export function returnedResultOf(
  messages: readonly WireMessage[],
): (block: Block, tool: string) => Block {
  const toolOf = new Map<string, string>();
  const spelled = new Set<string>();
  for (const message of messages) {
    for (const block of message.content) {
      if (
        block.type === "tool_use" &&
        typeof block.id === "string" &&
        typeof block.name === "string"
      ) {
        toolOf.set(block.id, block.name);
      }
      const tool =
        block.type === "tool_result" && typeof block.tool_use_id === "string"
          ? toolOf.get(block.tool_use_id)
          : undefined;
      if (tool !== undefined && block.is_error === false) spelled.add(tool);
    }
  }

  return (block, tool) =>
    block.type === "tool_result" && !("is_error" in block) && spelled.has(tool)
      ? { ...block, is_error: false }
      : block;
}

// What the API puts on a returned block beyond the block's own keys, by type, as the profile's turn body shows on
// the probe's own responses; a response a hand wrote takes them under the continuous history, since one process
// stored and replays them, its own keys winning where it spelled one.
export function returnedBlockOf(messages: readonly WireMessage[]): (block: Block) => Block {
  const shapes = new Map<string, Block>();
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    for (const block of message.content) {
      const type = String(block.type);
      if (shapes.has(type)) continue;
      const kind = PART_KIND_OF_BLOCK[type];
      const own = kind === undefined ? [] : BUILT_KEYS[kind];
      shapes.set(type, omit(block, ["type", ...own, CACHE_KEY]) as Block);
    }
  }

  return (block) => ({ ...shapes.get(String(block.type)), ...block });
}

// One process from the first step would have compacted on its own, writing a file-reference note per file read
// before the boundary, in an order that varied between the builds (GAPS `file-reference`), which no rule places.
export function refuseCompactedHistory(main: TrajectoryWithSteps): void {
  if (!main.steps.some((step) => step.compaction !== undefined)) return;

  throw new Error(
    "the history holds a compaction step and no rows of the harness's own: under the continuous history the " +
      "harness's own compaction writes a file-reference note per file read before it, in an order that varied " +
      "between builds (GAPS continuous-history); run under the resumed history",
  );
}

// The bodies the derive clones from under the history asked for: the resumed turn's under the resumed one; under
// the continuous one the later turn of the process the build drove, which differs from a resume in what the
// stream-json mode sends (`thinking.display`, a tool's description), so a profile without that body (built before
// the plug-in drove one) refuses, as does a compaction, which no process was driven through.
export function exemplarsOf(profile: Profile, opened: Opened, turn: Turn): LiveRequests {
  if (opened !== "first-step") return profile.request;
  if (turn.type === "compact") {
    throw new Error(
      "a compaction under the continuous history: no process was driven through one, so what it sends is unmeasured (GAPS continuous-history); run under the resumed history",
    );
  }

  const live = profile.request.process;
  if (live === null) {
    throw new Error(
      "the profile holds no process body: it was built before the plug-in drove one process through the probe (GAPS continuous-history); rebuild it with profile build --rebuild",
    );
  }

  return { ...profile.request, turn: live };
}

// The way out every refusal of the derive names, and the one that stands under the continuous history, which a
// live run cannot give (it opens the written session at the turn): the refusal is reworded to name that one.
const LIVE_WAY_OUT = "; run with --live";

const RESUMED_WAY_OUT = "; run under the resumed history";

export function withResumedWayOut(error: unknown): unknown {
  if (!(error instanceof Error) || !error.message.endsWith(LIVE_WAY_OUT)) return error;

  return new Error(`${error.message.slice(0, -LIVE_WAY_OUT.length)}${RESUMED_WAY_OUT}`);
}

// The count after a response: its blocks added, or the blocks after its last task call alone.
export function rowsAfterResponse(
  rows: number,
  step: Step,
  blobs: SessionDocument["blobs"],
): number {
  const blocks = responseBlocks(step, blobs);
  const lastTask = blocks.findLastIndex(
    (block) =>
      block.type === "tool_use" && typeof block.name === "string" && TASK_TOOLS.has(block.name),
  );

  return lastTask === -1 ? rows + blocks.length : blocks.length - lastTask - 1;
}

// Whether a response's results follow it: a call of its carries an output.
export function answersCalls(step: Step): boolean {
  return (step.actions ?? []).some((action) => action.output !== undefined);
}

// A settings file turned the task tools on under a string whose profile never drew the reminder, and it is due at
// `where`: this turn, or a place of the history the one process met before it.
export function refuseTaskWithoutText(
  todo: NonNullable<RequestSettings["todoTools"]>,
  where: string,
): never {
  throw new Error(
    `${refusedBy(todo)}, and the task reminder is due ${where} with a text the profile never drew (GAPS task-reminder); run with --live`,
  );
}

// The task reminder's text with the list of the tasks on file at a point of the history: the replay of the task
// calls among the steps before `upTo` (GAPS `task-list`).
export function taskTextAt(trajectory: TrajectoryWithSteps, text: string, upTo: number): string {
  return `${text}${taskList(replayTasks({ ...trajectory, steps: trajectory.steps.slice(0, upTo) }))}`;
}
