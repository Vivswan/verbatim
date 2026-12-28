// Every field the reader exposes is written from the ATIF, the record supplying only what ATIF omits: for each
// trajectory of the fixture session and each of its steps, each present field is changed alone and deleted alone,
// and each structural change is made alone; whole steps and prefixes of steps are removed; then the document is
// written, read back, and compared step for step and as the conversation the harness would send. The field list
// comes from the read step itself, so a field the reader starts exposing is covered the day it appears. A writer
// that restored a field from its record instead of the step, or left a reference on a row that is gone, would show
// here.
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Action, Step, TrajectoryWithSteps } from "../../../../src/atif/records.ts";
import { VERBATIM_EXTENSION_NAMESPACE } from "../../../../src/atif/records.ts";
import type { StoreRow } from "../../../../src/harnesses/claude-code/records.ts";
import { composeMessages } from "../../../../src/harnesses/claude-code/request/wire.ts";
import { readSession } from "../../../../src/harnesses/claude-code/session/read.ts";
import { writeSession } from "../../../../src/harnesses/claude-code/session/write.ts";
import type { SessionDocument } from "../../../../src/harnesses/records.ts";
import {
  chained,
  derivedSession,
  FULL_SESSION,
  FULL_SIDECHAIN,
  profile,
  rowsOf,
  WORKSPACE,
  withoutNamespace,
  withScratch,
  writeChecked,
} from "../fixtures.ts";

type Json = Record<string, unknown>;
type Path = readonly (string | number)[];

// What is structure, not a value: a part's or step's kind, a call's id, a blob's identity.
const STRUCTURE = new Set(["type", "source", "action_id", "digest", "size_bytes"]);

// A time as ATIF writes it, so a change moves it by a second rather than appending text.
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T/;

// The call that spawned the fixture's sidechain.
const SPAWNING_CALL = "toolu_004";

// Another call of the main trajectory, for the sidechain's link to move to.
const OTHER_CALL = "toolu_001";

// The step fields whose deletion the store answers by rule: a null stop reason, a time taken from the row before.
const TIMED = new Set(["stop_reason", "start_time", "end_time"]);

/** One change to one document, named for the failure message, with what the read-back must then equal. */
interface Mutation {
  readonly name: string;
  readonly apply: (document: SessionDocument) => SessionDocument;
  /** The step list the read-back must show for each trajectory; by default the mutated document's own. */
  readonly expected?: (mutated: SessionDocument, original: SessionDocument) => SessionDocument;
  /** The refusal the write must give instead, where the change leaves a reference nothing can satisfy. */
  readonly refusal?: RegExp;
}

// A scalar changed in its own kind: text grows, a number steps, a time moves a second, a boolean flips.
function changed(value: unknown): unknown {
  if (typeof value === "number") return value + 1;
  if (typeof value === "boolean") return !value;
  if (typeof value !== "string") return value;
  if (ISO_TIME.test(value)) return new Date(Date.parse(value) + 1000).toISOString();

  return `${value} edited`;
}

function valueAt(object: unknown, path: Path): unknown {
  return path.reduce<unknown>((value, key) => (value as Json)[key], object);
}

function setAt(object: unknown, path: Path, value: unknown): unknown {
  const [head, ...rest] = path;
  if (head === undefined) return value;

  if (Array.isArray(object)) {
    const copy = [...object];
    copy[head as number] = setAt(copy[head as number], rest, value);

    return copy;
  }

  const record = object as Json;
  if (rest.length === 0 && value === undefined) {
    const { [head]: _gone, ...kept } = record;

    return kept;
  }

  return { ...record, [head]: setAt(record[head], rest, value) };
}

// Every scalar the step carries, by path, except structure.
function scalarPaths(value: unknown, path: Path = []): Path[] {
  if (Array.isArray(value))
    return value.flatMap((item, index) => scalarPaths(item, [...path, index]));
  if (typeof value === "object" && value !== null) {
    return Object.entries(value as Json)
      .filter(([key]) => key !== "extensions")
      .flatMap(([key, item]) => scalarPaths(item, [...path, key]));
  }

  return STRUCTURE.has(String(path.at(-1))) ? [] : [path];
}

function withStep(
  document: SessionDocument,
  at: number,
  index: number,
  edit: (step: Step) => Step,
): SessionDocument {
  const trajectories = document.trajectory.trajectories.map((trajectory, position) =>
    position === at
      ? {
          ...trajectory,
          steps: trajectory.steps.map((step, i) => (i === index ? edit(step) : step)),
        }
      : trajectory,
  );

  return { ...document, trajectory: { ...document.trajectory, trajectories } };
}

function withSteps(
  document: SessionDocument,
  at: number,
  edit: (steps: readonly Step[]) => Step[],
): SessionDocument {
  const trajectories = document.trajectory.trajectories.map((trajectory, position) =>
    position === at ? { ...trajectory, steps: edit(trajectory.steps) } : trajectory,
  );

  return { ...document, trajectory: { ...document.trajectory, trajectories } };
}

// Every present scalar changed alone, and deleted alone where the store answers a deletion: a count or a
// compaction field the store always writes is refused by name, the response id comes back from the record, and
// every other deletion reads back deleted.
function fieldMutations(step: Step, at: number, index: number): Mutation[] {
  const where = `trajectory ${at + 1} step ${index + 1}`;
  const paths = scalarPaths(step);
  const omit = (path: Path): Mutation => ({
    name: `${where}: omit ${path.join(".")}`,
    apply: (document) =>
      withStep(document, at, index, (target) => setAt(target, path, undefined) as Step),
  });
  const required = /a compaction step names its trigger, tokens_before, and tokens_after/;

  return [
    ...paths.map(
      (path): Mutation => ({
        name: `${where}: set ${path.join(".")}`,
        apply: (document) =>
          withStep(
            document,
            at,
            index,
            (target) => setAt(target, path, changed(valueAt(target, path))) as Step,
          ),
      }),
    ),
    ...paths
      .filter((path) => path[0] === "metrics")
      .map((path): Mutation => {
        const count = String(path[1]);
        if (count === "response_id") {
          return { ...omit(path), expected: (_mutated, original) => original };
        }

        return count === "input_tokens" || count === "output_tokens"
          ? { ...omit(path), refusal: new RegExp(`an agent step cannot drop ${count}`) }
          : omit(path);
      }),
    ...paths
      .filter((path) => path[0] === "compaction")
      .map(
        (path): Mutation =>
          path[1] === "summary" ? omit(path) : { ...omit(path), refusal: required },
      ),
    ...paths.filter((path) => path[0] === "actions" && path[2] === "errored").map(omit),
    ...paths.filter((path) => path.length === 1 && TIMED.has(String(path[0]))).map(omit),
    ...paths.filter((path) => path[0] === "actions" && path[2] === "end_time").map(omit),
  ];
}

function structuralMutations(step: Step, at: number, index: number): Mutation[] {
  const where = `trajectory ${at + 1} step ${index + 1}`;
  const content = step.content ?? [];
  const mutations: Mutation[] = [];
  const edit = (name: string, change: (target: Step) => Step): void => {
    mutations.push({
      name: `${where}: ${name}`,
      apply: (document) => withStep(document, at, index, change),
    });
  };
  if (step.compaction === undefined && (step.source !== "system" || content.length > 0)) {
    edit("append a text part", (target) => ({
      ...target,
      content: [...(target.content ?? []), { type: "text", text: "Appended." }],
    }));
  }

  if (content.length > 1) {
    edit("remove the first part", (target) => ({
      ...target,
      content: (target.content ?? []).slice(1),
    }));
    edit("reorder the parts", (target) => ({
      ...target,
      content: [...(target.content ?? [])].reverse(),
    }));
  }

  if (step.compaction === undefined && content.length > 0 && step.source !== "agent") {
    edit("flip the source", (target) => ({
      ...target,
      source: target.source === "user" ? "system" : "user",
    }));
  }

  if (step.source === "agent" && content.some((part) => part.type === "text")) {
    edit("swap a text for a tool use at equal count", (target) => ({
      ...target,
      content: (target.content ?? []).map((part) =>
        part.type === "text" ? { type: "action", action_id: "toolu_swapped" } : part,
      ),
      actions: [
        ...(target.actions ?? []),
        { action_id: "toolu_swapped", name: "Bash", arguments: { command: "true" } },
      ],
    }));
  }

  return mutations;
}

// The sidechain's link to the call that spawned it: dropped, the meta file has no call to name and the write refuses;
// moved to another call, the read-back names that call and the step holding it.
function linkMutations(document: SessionDocument): Mutation[] {
  return document.trajectory.trajectories.flatMap((trajectory, at): Mutation[] => {
    if (trajectory.trajectory.parent_action_id === undefined) return [];

    const withLink = (
      target: SessionDocument,
      link: (fields: TrajectoryWithSteps["trajectory"]) => TrajectoryWithSteps["trajectory"],
    ): SessionDocument => ({
      ...target,
      trajectory: {
        ...target.trajectory,
        trajectories: target.trajectory.trajectories.map((item, position) =>
          position === at ? { ...item, trajectory: link(item.trajectory) } : item,
        ),
      },
    });

    return [
      {
        name: `trajectory ${at + 1}: omit parent_action_id`,
        apply: (target) => withLink(target, ({ parent_action_id: _gone, ...rest }) => rest),
        refusal: /names no parent action/,
      },
      {
        name: `trajectory ${at + 1}: set parent_action_id to ${OTHER_CALL}`,
        apply: (target) =>
          withLink(target, (fields) => ({ ...fields, parent_action_id: OTHER_CALL })),
      },
    ];
  });
}

// Each trajectory's link as the reader exposes it: the parent action, and the step that holds it, which the reader
// derives from the main trajectory rather than stores.
function linksOf(document: SessionDocument, derived: boolean): (string | number | undefined)[][] {
  const [main] = document.trajectory.trajectories;

  return document.trajectory.trajectories.map(({ trajectory }) => {
    const call = trajectory.parent_action_id;
    const holder = main?.steps.findIndex((step) =>
      (step.actions ?? []).some((action) => action.action_id === call),
    );
    const held = holder === undefined || holder < 0 ? undefined : holder + 1;
    const step = derived ? held : trajectory.parent_step_id;

    return [call, step];
  });
}

function drop(step: Step, key: "start_time" | "end_time"): Step {
  const { [key]: _gone, ...rest } = step;

  return rest as Step;
}

// The step's start moved while the next step's is dropped, and both dropped: the next step reads back from the
// time the row before it was given.
function pairMutations(at: number, index: number): Mutation[] {
  const where = `trajectory ${at + 1} step ${index + 1}`;

  return [
    {
      name: `${where}: set start_time and omit the next step's start_time`,
      apply: (document) =>
        withSteps(document, at, (steps) =>
          steps.map((item, i) => {
            if (i === index) return { ...item, start_time: changed(item.start_time) as string };

            return i === index + 1 ? drop(item, "start_time") : item;
          }),
        ),
    },
    {
      name: `${where}: omit start_time on this step and the next`,
      apply: (document) =>
        withSteps(document, at, (steps) =>
          steps.map((item, i) =>
            i === index || i === index + 1 ? drop(item, "start_time") : item,
          ),
        ),
    },
  ];
}

// A response's start moved with its end, an action's end, and the next step's start dropped: the result sits at
// the moved start, the response ends there, and the next step follows from the row that reads back last.
function specimenMutation(at: number, index: number, answered: number): Mutation {
  return {
    name: `trajectory ${at + 1} step ${index + 1}: set start_time, omit end_time, an action's end_time, and the next step's start_time`,
    apply: (document) =>
      withSteps(document, at, (steps) =>
        steps.map((item, i) => {
          if (i === index + 1) return drop(item, "start_time");
          if (i !== index) return item;

          return {
            ...drop(item, "end_time"),
            start_time: changed(item.start_time) as string,
            actions: (item.actions ?? []).map((action, position) => {
              if (position !== answered) return action;

              const { end_time: _gone, ...rest } = action;

              return rest;
            }),
          };
        }),
      ),
  };
}

// A response's start dropped with its parts reordered; its start and end dropped; the specimen where its start
// moves while its end, an action's end, and the next start drop.
function responseMutations(step: Step, at: number, index: number, chainable: boolean): Mutation[] {
  const where = `trajectory ${at + 1} step ${index + 1}`;
  const mutations: Mutation[] = [];
  if ((step.content ?? []).length > 1 && step.start_time !== undefined) {
    mutations.push({
      name: `${where}: omit start_time and reorder the parts`,
      apply: (document) =>
        withStep(document, at, index, (target) => ({
          ...drop(target, "start_time"),
          content: [...(target.content ?? [])].reverse(),
        })),
    });
  }

  const answered = (step.actions ?? []).findIndex((action) => action.output !== undefined);
  if (answered !== -1 && chainable) mutations.push(specimenMutation(at, index, answered));
  if (step.start_time !== undefined && step.end_time !== undefined) {
    mutations.push({
      name: `${where}: omit start_time and end_time`,
      apply: (document) =>
        withStep(document, at, index, (target) => drop(drop(target, "start_time"), "end_time")),
    });
  }

  return mutations;
}

// Two edits at once, where the second reads the first's effect: a start moved on one step and dropped on the
// next; two consecutive starts dropped; and, on a response, a start dropped with the parts reordered, both times
// dropped, or the start moved while the end, an action's end, and the next start drop.
function combinedMutations(trajectory: TrajectoryWithSteps, at: number): Mutation[] {
  return trajectory.steps.flatMap((step, index) => {
    const next = trajectory.steps[index + 1];
    const chainable = step.start_time !== undefined && next?.start_time !== undefined;

    return [
      ...(chainable ? pairMutations(at, index) : []),
      ...(step.source === "agent" ? responseMutations(step, at, index, chainable) : []),
    ];
  });
}

// Removing the step that spawned the sidechain leaves the sidechain naming a call the session no longer has.
function removalMutations(trajectory: TrajectoryWithSteps, at: number): Mutation[] {
  const spawning = trajectory.steps.findIndex((step) =>
    (step.actions ?? []).some((action) => action.action_id === SPAWNING_CALL),
  );
  const refusal = /names call toolu_004 that the session no longer has/;
  const mutations: Mutation[] = [];
  trajectory.steps.forEach((_step, index) => {
    mutations.push({
      name: `trajectory ${at + 1}: remove step ${index + 1}`,
      apply: (document) => withSteps(document, at, (steps) => steps.filter((_s, i) => i !== index)),
      ...(at === 0 && index === spawning ? { refusal } : {}),
    });
    if (index === 0) return;

    mutations.push({
      name: `trajectory ${at + 1}: remove the first ${index} steps`,
      apply: (document) => withSteps(document, at, (steps) => steps.slice(index)),
      ...(at === 0 && spawning < index ? { refusal } : {}),
    });
  });

  return mutations;
}

function withoutFalseError(action: Action): Action {
  if (action.errored !== false) return action;

  const { errored: _flag, ...rest } = action;

  return rest;
}

// What the reader derives rather than stores, so a change on one side shows on the other: a step's end is the time
// of its row that reads back last, or its own start when it is one row or has no end; an action that did not error
// carries no flag; actions come back in the order their parts have in the content, the unnamed ones last.
function normalized(step: Step): Step {
  if (step.source !== "agent") return step;

  const named = step.content ?? [];
  const order = new Map(
    named.flatMap((part, index) =>
      part.type === "action" ? [[part.action_id, index] as const] : [],
    ),
  );
  // An action no part names still has its block in the store, after the parts, so the reader shows a part for it.
  const unnamed = (step.actions ?? []).filter((action) => !order.has(action.action_id));
  const parts = [
    ...named,
    ...unnamed.map((action) => ({ type: "action" as const, action_id: action.action_id })),
  ];
  const rank = (action: Action): number => order.get(action.action_id) ?? named.length;
  // A result without an end sits at the end of the result before it, in the order the actions are given, or at
  // the step's start.
  let last = step.start_time;
  const timedActions = (step.actions ?? []).map((action) => {
    if (action.output === undefined) return action;

    last = action.end_time ?? last;

    return last === undefined ? action : { ...action, end_time: last };
  });
  const actions = timedActions.map(withoutFalseError).sort((a, b) => rank(a) - rank(b));
  // The reader takes the end from the row that reads back last: a response row's time where one follows every
  // result in the file, otherwise the end of the result that sits last, by its recorded line, a result without a
  // line after every recorded one in the actions' order. A response of one row carries its start on that row.
  const lineOf = (action: Action): number =>
    Math.max(...(recordBehind(action)?.entries.map((entry) => entry.line) ?? [Infinity]));
  const lastResult = timedActions
    .map((action, sequence) => ({ action, sequence }))
    .filter(({ action }) => action.output !== undefined)
    .sort((a, b) => lineOf(a.action) - lineOf(b.action) || a.sequence - b.sequence)
    .at(-1)?.action;
  const single = parts.length <= 1 ? step.start_time : (step.end_time ?? step.start_time);
  const end = endsOnResponseRow(step) ? single : (lastResult?.end_time ?? single);

  return {
    ...step,
    ...(parts.length === 0 ? {} : { content: parts }),
    ...(actions.length === 0 ? {} : { actions }),
    ...(end === undefined ? {} : { end_time: end }),
  };
}

// What the reader exposed, as it is; the store's derivation rules apply to the expected side alone.
function exposedOf(document: SessionDocument): Step[][] {
  return document.trajectory.trajectories.map((trajectory) =>
    withoutNamespace([...trajectory.steps]),
  );
}

// A step whose start was dropped starts where the row before it ended, as the writer times a row from elsewhere,
// and the first step where the trajectory does; the store's other derivations follow from that start.
function expectedOf(document: SessionDocument): Step[][] {
  return document.trajectory.trajectories.map(({ steps, trajectory }) => {
    let clock = trajectory.start_time;

    return steps.map((step) => {
      const start = step.start_time ?? clock;
      const timedStep = normalized({
        ...step,
        ...(start === undefined ? {} : { start_time: start }),
      });
      clock = timedStep.end_time ?? timedStep.start_time ?? clock;

      return withoutNamespace(timedStep);
    });
  });
}

// A recorded response row stands for a block by identity: a call by its id, another block by its kind and rank.
// A row whose block is gone is a new row to the writer, so a boundary that preserved it no longer does; the
// expected conversation applies the same rule to the mutated document's records before composing it.
function identityOf(block: { type?: unknown; id?: unknown }, ranks: Map<string, number>): string {
  const type = String(block.type);
  if (type === "tool_use" && typeof block.id === "string") return `call:${block.id}`;

  const rank = ranks.get(type) ?? 0;
  ranks.set(type, rank + 1);

  return `${type}#${rank}`;
}

type RecordLike = {
  entries: {
    line: number;
    row: Json & { apiBlockIndex?: number; message?: { content?: unknown } };
  }[];
};

function recordBehind(item: Step | Action): RecordLike | undefined {
  return item.extensions?.[VERBATIM_EXTENSION_NAMESPACE]?.record as RecordLike | undefined;
}

// The identities of a step's blocks as the writer sees them: its parts in order, then a tool_use for every action no
// part names.
function liveIdentities(step: Step): string[] {
  const parts = step.content ?? [];
  const named = new Set(parts.flatMap((part) => (part.type === "action" ? [part.action_id] : [])));
  const blocks = [
    ...parts.map((part) =>
      part.type === "action"
        ? { type: "tool_use", id: part.action_id }
        : { type: part.type === "reasoning" ? "thinking" : part.type },
    ),
    ...(step.actions ?? [])
      .filter((action) => !named.has(action.action_id))
      .map((action) => ({ type: "tool_use", id: action.action_id })),
  ];
  const ranks = new Map<string, number>();

  return blocks.map((block) => identityOf(block, ranks));
}

// The identities of the recorded rows' blocks, in block order.
function recordedIdentities(record: RecordLike): string[] {
  const ranks = new Map<string, number>();

  return [...record.entries]
    .sort((a, b) => (a.row.apiBlockIndex ?? 0) - (b.row.apiBlockIndex ?? 0))
    .map((entry) => {
      const [block] = Array.isArray(entry.row.message?.content)
        ? (entry.row.message.content as Json[])
        : [];

      return block === undefined ? "" : identityOf(block, ranks);
    });
}

function restoredAsRecorded(step: Step, record: RecordLike): boolean {
  const live = liveIdentities(step);
  const recorded = recordedIdentities(record);

  return live.length === recorded.length && live.every((identity, at) => identity === recorded[at]);
}

// Whether the step's last row in the file is a response row: its record's last line past every result's, with the
// response restored as recorded; a rendered response is one group at its first line, so every result follows it.
function endsOnResponseRow(step: Step): boolean {
  const record = recordBehind(step);
  if (record === undefined || !restoredAsRecorded(step, record)) return false;

  const responseLast = Math.max(...record.entries.map((entry) => entry.line));
  const resultLast = Math.max(
    -1,
    ...(step.actions ?? []).flatMap(
      (action) => recordBehind(action)?.entries.map((entry) => entry.line) ?? [],
    ),
  );

  return responseLast > resultLast;
}

function withLiveRecords(step: Step): Step {
  const record = recordBehind(step);
  if (step.source !== "agent" || record === undefined) return step;

  const live = new Set(liveIdentities(step));
  const recordedRanks = new Map<string, number>();
  const entries = [...record.entries]
    .sort((a, b) => (a.row.apiBlockIndex ?? 0) - (b.row.apiBlockIndex ?? 0))
    .map((entry) => {
      const [block] = Array.isArray(entry.row.message?.content)
        ? (entry.row.message.content as Json[])
        : [];
      const identity = block === undefined ? "" : identityOf(block, recordedRanks);

      return live.has(identity)
        ? entry
        : { ...entry, row: { ...entry.row, uuid: `gone-${String(entry.row.uuid)}` } };
    });

  return {
    ...step,
    extensions: {
      [VERBATIM_EXTENSION_NAMESPACE]: { record: { ...record, entries } as unknown as Json },
    },
  } as Step;
}

function conversationOf(document: SessionDocument, live = false): unknown {
  const [main] = document.trajectory.trajectories;
  if (main === undefined) throw new Error("no main trajectory");

  const steps = live ? main.steps.map(withLiveRecords) : main.steps;

  return composeMessages({ ...main, steps }, document.blobs).messages;
}

interface SideRow {
  readonly type: string;
  readonly uuid?: string;
  readonly parentUuid?: string | null;
  readonly timestamp?: string;
  readonly apiBlockIndex?: number;
  readonly toolInputStreamMs?: number;
  readonly message?: { readonly id?: string; readonly content?: unknown };
}

// A response whose text row follows its result in the file, derived from the sidechain's two-call response: the
// reader takes that response's end from the text row, so the writer gives that row the end and chains from it. The
// derived home is read into memory and removed at once.
function interleavedDocument(): SessionDocument {
  const rows = rowsOf<SideRow>(FULL_SIDECHAIN);
  const at = rows.findIndex((row) => row.message?.id === "msg_102");
  const [call, other, result] = rows.slice(at, at + 3);
  if (call === undefined || other === undefined || result === undefined) {
    throw new Error("no two-call response with its results");
  }

  const { toolInputStreamMs: _measured, ...text } = other;
  const file = chained([
    ...rows.slice(0, at),
    call,
    result,
    {
      ...text,
      message: { ...other.message, content: [{ type: "text", text: "Counting." }] },
      apiBlockIndex: 1,
      timestamp: "2026-03-04T09:00:09.500Z",
    },
    ...rows.slice(at + 4),
  ]);
  const home = mkdtempSync(join(tmpdir(), "verbatim-claude-code-interleaved-"));
  try {
    return readSession(derivedSession(home, file as unknown as StoreRow[]));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

/** One mutation on the document it applies to. */
interface Case {
  readonly name: string;
  readonly mutation: Mutation;
  readonly base: SessionDocument;
}

const read = readSession(FULL_SESSION);
const interleaved = interleavedDocument();
const cases: Case[] = [
  ...read.trajectory.trajectories.flatMap((trajectory, at) => [
    ...trajectory.steps.flatMap((step, index) => [
      ...fieldMutations(step, at, index),
      ...structuralMutations(step, at, index),
    ]),
    ...combinedMutations(trajectory, at),
    ...removalMutations(trajectory, at),
  ]),
  ...linkMutations(read),
].map((mutation) => ({ name: mutation.name, mutation, base: read }));
cases.push(
  ...interleaved.trajectory.trajectories
    .flatMap((trajectory, at) => combinedMutations(trajectory, at))
    .map((mutation) => ({ name: `interleaved: ${mutation.name}`, mutation, base: interleaved })),
);

test.each(cases.map((item) => [item.name, item] as const))(
  "%s: written from the ATIF and read back equal",
  async (_name, { mutation, base }) => {
    const document = mutation.apply(base);
    const expected = mutation.expected?.(document, base) ?? document;
    await withScratch((home) => {
      if (mutation.refusal !== undefined) {
        expect(() => writeSession(document, profile(), { home, workspace: WORKSPACE })).toThrow(
          mutation.refusal,
        );
        return;
      }

      const written = writeChecked(document, profile(), { home, workspace: WORKSPACE });
      const back = readSession(written.paths[0] ?? "");
      expect(exposedOf(back)).toEqual(expectedOf(expected));
      expect(linksOf(back, false)).toEqual(linksOf(expected, true));
      expect(conversationOf(back)).toEqual(conversationOf(expected, true));
    });
  },
);
