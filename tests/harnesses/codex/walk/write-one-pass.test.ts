// Compound edits where one rule's drop would have left another rule something to refuse on the document the
// first pass leaves, each pinned to one pass through runCase (the refusal is the walk's first pass, names nothing
// under a path refused whole, and names nothing on the reduced document): an output whose every part goes, an
// unspelled scalar a line cannot stand without, a part refused whole with a record or a key under it, a marked
// base part on a step that goes whole, a kept usage line that would attach to an uncounted response, and a kept
// turn whose steps all went. Apart from differential.test.ts, which holds the edit vocabulary, so that each file
// stays readable at its size.
import { expect, setDefaultTimeout, test } from "bun:test";

import { join } from "node:path";
import { setInUnsafe, updateInUnsafe } from "@thi.ng/paths";
import { omit } from "es-toolkit";
import { rootTrajectory } from "../../../../src/atif/document/model.ts";
import {
  type Action,
  type ContentPart,
  type OutputContentPart,
  type Step,
  VERBATIM_EXTENSION_NAMESPACE,
} from "../../../../src/atif/document/records.ts";
import { injectedOpening } from "../../../../src/harnesses/codex/harness/blocks.ts";
import type {
  ActionExtension,
  CompactionExtension,
  StepExtension,
} from "../../../../src/harnesses/codex/harness/records.ts";
import {
  ITEM_INDEX,
  ITEM_SHIFT,
  UNEXPRESSED_ITEM,
} from "../../../../src/harnesses/codex/session/assignments.ts";
import { read } from "../../../../src/harnesses/codex/session/read.ts";
import { extensionOf } from "../../../../src/harnesses/codex/store/util.ts";
import { EMPTY_PROVIDER, NO_TURN_LINE } from "../../../../src/harnesses/codex/walk/reasons.ts";
import { unsupportedFields } from "../../../../src/harnesses/codex/walk/walk.ts";
import type { SessionDocument } from "../../../../src/harnesses/contract/records/records.ts";
import { pathUnder } from "../../../../src/harnesses/contract/walk/paths.ts";
import { freshDocument } from "../../../../src/profile/probe/runner/run.ts";
import type { JsonObject } from "../../../../src/shared/json.ts";
import { expectOnePass } from "../../../helpers/contract/one-pass.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { planted } from "../../census/record-contract.ts";
import {
  basePart,
  baseStep,
  baseTextOf,
  FIXTURES,
  foreign,
  inserting,
  keptRecordIndex,
  type Line,
  linesOf,
  MIRROR_PATH,
  postTurnCompaction,
  readFixtureDocument,
  replacing,
  stepsOf,
  uncounted,
  WORKSPACE,
  withElementType,
  withHome,
  withModel,
  withSteps,
  writeInto,
  writeRollout,
} from "../harness/fixtures.ts";
import { runCase } from "./differential.ts";

setDefaultTimeout(STORE_CAP);

const ZERO_USAGE = {
  input_tokens: 0,
  cached_input_tokens: 0,
  cache_write_input_tokens: 0,
  output_tokens: 0,
  reasoning_output_tokens: 0,
  total_tokens: 0,
};

const UNSPELLED = "a\uD800b";

// The document with the root's base instructions set to `text`.
function withBase(document: SessionDocument, text: string): SessionDocument {
  return planted(document, MIRROR_PATH, text);
}

const ENVIRONMENT = `${injectedOpening("environment_context")}\n  <cwd>/home/example/project</cwd>\n</environment_context>`;

// A step keeping one message of `role` whose content is `elements`, on the kept line of the fixture's step at
// `from` with its retained source gone (a line the harness wrote), with `content` as its parts.
function keeping(
  document: SessionDocument,
  from: number,
  source: Step["source"],
  role: string,
  elements: readonly JsonObject[],
  content: readonly ContentPart[],
): Step {
  const line = extensionOf<StepExtension>(stepsOf(document)[from] as Step)?.items[0]?.line;
  if (line === undefined) throw new Error(`no kept line on step ${from}`);

  const metadata = line.metadata === undefined ? {} : omit(line.metadata, ["retained_source"]);

  return {
    source,
    content,
    extensions: {
      [VERBATIM_EXTENSION_NAMESPACE]: {
        items: [
          {
            line: { ...line, metadata },
            item: { type: "message", id: "msg_case_1", role, content: elements },
          },
        ],
      } as unknown as JsonObject,
    },
  };
}

// The document with the root's rollout record's context lines replaced.
function withLines(document: SessionDocument, lines: readonly JsonObject[]): SessionDocument {
  const kept = keptRecordIndex(document.trajectory);

  return planted(document, ["extensions", kept, "extension", "data", "rollout", "lines"], lines);
}

// A step's kept usage record as a context line of the rollout record, at its own ordinal, else at `ordinal`, under
// its own response id, else `responseId`.
function usageLineOf(
  document: SessionDocument,
  at: number,
  place: { readonly ordinal?: number; readonly responseId?: string } = {},
): JsonObject {
  const usage = extensionOf<StepExtension>(stepsOf(document)[at] as Step)?.usage;
  if (usage === undefined) throw new Error(`no usage record on step ${at}`);

  return {
    timestamp: usage.line.timestamp,
    ordinal: place.ordinal ?? usage.line.ordinal,
    type: "token_usage_record",
    payload: {
      ...usage.payload,
      response_id: place.responseId ?? usage.payload.response_id,
    } as unknown as JsonObject,
  };
}

// The document with `line` among its rollout record's context lines, in ordinal order, and the line's path.
function withLine(document: SessionDocument, line: JsonObject): [SessionDocument, string] {
  const kept = keptRecordIndex(document.trajectory);
  const record = document.trajectory.extensions[kept];
  if (record === undefined) throw new Error("no rollout record");

  const lines = [...((record.extension.data.rollout as JsonObject).lines as JsonObject[]), line];
  const sorted = lines.toSorted((a, b) => Number(a.ordinal) - Number(b.ordinal));
  const path = `extensions[${kept}].extension.data.rollout.lines[${sorted.indexOf(line)}]`;

  return [withLines(document, sorted), path];
}

// The document with the context line at `ordinal` moved to `moved`.
function withLineMoved(document: SessionDocument, ordinal: number, moved: number): SessionDocument {
  const kept = keptRecordIndex(document.trajectory);
  const record = document.trajectory.extensions[kept];
  if (record === undefined) throw new Error("no rollout record");

  const lines = ((record.extension.data.rollout as JsonObject).lines as JsonObject[]).map((line) =>
    line.ordinal === ordinal ? { ...line, ordinal: moved } : line,
  );

  return withLines(
    document,
    lines.toSorted((a, b) => Number(a.ordinal) - Number(b.ordinal)),
  );
}

// A kept step with the ordinals of its kept items and usage record moved: `items` by index, `usage` as given.
function withOrdinals(step: Step, items: Readonly<Record<number, number>>, usage?: number): Step {
  const record = extensionOf<StepExtension>(step);
  if (record === undefined) throw new Error("no step record");

  const moved = {
    ...record,
    items: record.items.map((kept, k) =>
      items[k] === undefined ? kept : { ...kept, line: { ...kept.line, ordinal: items[k] } },
    ),
    ...(usage === undefined || record.usage === undefined
      ? {}
      : { usage: { ...record.usage, line: { ...record.usage.line, ordinal: usage } } }),
  };

  return {
    ...step,
    extensions: {
      ...step.extensions,
      [VERBATIM_EXTENSION_NAMESPACE]: moved as unknown as JsonObject,
    },
  };
}

// A kept step with its first action's kept output moved to `ordinal`.
function withOutputOrdinal(step: Step, ordinal: number): Step {
  return setInUnsafe(
    step,
    ["actions", 0, "extensions", VERBATIM_EXTENSION_NAMESPACE, "output", "line", "ordinal"],
    ordinal,
  );
}

// The store tells two responses apart by the usage record or the output between them, and an output line
// carries a call's end: an output whose every part goes is no output, on the pass that drops the parts.
// The foreign fixture's session record declares the end and the rollup its own steps derive; a case that rewrites
// the steps moves both, so the shared derived rule names them beside what the case states.
const SESSION_MOVED = ["sessions[0].session.end_time", "sessions[0].session.final_metrics"];

test("an output whose every part goes is no output on the first pass: the response before another goes whole, and a call's end has no line", async () => {
  const document = await readFixtureDocument("tool-calls.jsonl");
  const steps = stepsOf(document);
  const at = steps.findIndex(
    (step, index) =>
      step.source === "agent" &&
      (step.actions ?? []).some((action) => action.output !== undefined) &&
      steps[index + 1]?.source === "agent",
  );
  const withOutput = (
    output: readonly OutputContentPart[],
    edit: (step: Step) => Step = (step) => step,
  ) => replacing(document, at, (step) => edit(setInUnsafe(step, ["actions", 0, "output"], output)));
  const data: OutputContentPart[] = [{ type: "data", data: { ok: true } }];
  const text: OutputContentPart[] = [{ type: "text", text: UNSPELLED }];
  const action = `steps[${at}].actions[0]`;
  const flag = steps[at]?.actions?.[0]?.errored === true ? [`${action}.errored`] : [];
  await withHome(async (home) => {
    await runCase(
      join(home, "apart"),
      withOutput(data, (step) => omit(step, ["metrics"])),
      [`steps[${at}]`],
    );
    // The retained output item rides on the output line, so with no line to carry it the record's output goes too.
    await runCase(join(home, "end"), withOutput(text), [
      `${action}.output`,
      `${action}.end_time`,
      `${action}.extensions["${VERBATIM_EXTENSION_NAMESPACE}"].output`,
      ...flag,
    ]);
  });
});

// A value JSON would give back changed is refused by its leaf, unless the line cannot stand without it: then the
// holder goes on the same pass, as it would once the leaf were gone.
test("an unspelled scalar a line cannot stand without takes its holder on the first pass: a retained custom call's input the call and its marker, a compaction's summary the step", async () => {
  const custom = await readFixtureDocument("reasoning-and-custom-tool.jsonl");
  const compaction = await readFixtureDocument("compaction.jsonl");
  const call = stepsOf(custom).findIndex((step) => (step.actions ?? []).length > 0);
  const marker = (stepsOf(custom)[call]?.content ?? []).findIndex((part) => part.type === "action");
  const compacted = stepsOf(compaction).findIndex((step) => step.compaction !== undefined);
  const input = replacing(custom, call, (step) => ({
    ...step,
    actions: (step.actions ?? []).map((action) => ({ ...action, arguments: { input: UNSPELLED } })),
  }));
  const summary = replacing(compaction, compacted, (step) => ({
    ...step,
    compaction: { summary: UNSPELLED },
  }));
  await withHome(async (home) => {
    // The call gone, the kept call item has nothing to express it and goes by its path too, and the reasoning item
    // left last carries no status for the step's `tools`.
    await runCase(join(home, "input"), input, [
      `steps[${call}].actions`,
      `steps[${call}].content[${marker}]`,
      `steps[${call}].extensions["${VERBATIM_EXTENSION_NAMESPACE}"].items[1]`,
      `steps[${call}].stop_reason`,
    ]);
    await runCase(join(home, "summary"), summary, [`steps[${compacted}]`]);
  });
});

// A part refused whole names nothing beneath it: not a record on a part the store has no form for, and not a key
// on a text that would read back as the base part.
test("a part refused whole names nothing under it: a record on a data part, a key on a text that reads back as the base part", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  const at = stepsOf(document).length;
  const baseText = baseTextOf(rootTrajectory(document.trajectory)) ?? "";
  const appended = (part: ContentPart): SessionDocument =>
    withSteps(document, (steps) => [
      ...steps,
      { source: "user", content: [{ type: "text", text: "Hello." }, part] },
    ]);
  const recorded = appended({
    type: "data",
    data: {},
    extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { item: "x" } },
  });
  const keyed = appended({ type: "text", text: baseText, note: "x" } as unknown as ContentPart);
  await withHome(async (home) => {
    await runCase(join(home, "record"), recorded, [`steps[${at}].content[1]`]);
    await runCase(join(home, "key"), keyed, [`steps[${at}].content[1]`]);
  });
});

// The base text the file carries is the first surviving marked part's, else the mirror: a marked part on a step
// that goes whole carries none, so the steps are judged by the text the surviving steps carry.
test("the base text is the surviving steps' own: a marked base part on a step that goes whole does not shield a later text that reads back as the base part", async () => {
  const given = withBase(foreign("text-turn.atif.jsonl"), "Base B");
  const marked: ContentPart = {
    type: "text",
    text: "Base A",
    extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { injected: { kind: "base_instructions" } } },
  };
  const block: ContentPart = {
    type: "text",
    text: `${injectedOpening("environment_context")}\n  <cwd>/home/example/project</cwd>\n</environment_context>`,
  };
  const counted: Step = {
    source: "agent",
    content: [{ type: "text", text: "Counted." }],
    metrics: { input_tokens: 3, output_tokens: 1 },
  };
  const victim: Step = { source: "user", content: [{ type: "text", text: "Base B" }] };
  const apart = withSteps(given, () => [{ source: "agent", content: [marked] }, counted, victim]);
  const byText = withSteps(given, () => [{ source: "user", content: [marked, block] }, victim]);
  await withHome(async (home) => {
    await runCase(join(home, "apart"), apart, ["steps[0]", "steps[2].content", ...SESSION_MOVED]);
    await runCase(join(home, "by-text"), byText, [
      "steps[0]",
      "steps[1].content",
      ...SESSION_MOVED,
    ]);
  });
});

// The reader gives a usage line to the response open before it when that response counts none, so a kept usage
// line of the rollout record that the written file places after an uncounted response would read back as that
// response's metrics and model: after a kept response made uncounted, or after a fresh response placed before
// the line (inside the turn before the line's own, where the writer lands a step appended after the kept ones).
test("a kept usage line that the file would place after an uncounted response is refused by its path; one after a counted response, or after none, stands", async () => {
  const textTurn = await readFixtureDocument("text-turn.jsonl");
  const secondTurn = await readFixtureDocument("second-turn.jsonl");
  const fresh: Step = { source: "agent", content: [{ type: "text", text: "Fresh." }] };
  // text-turn: its one response made uncounted, its own usage line left in the record at its place.
  const response = stepsOf(textTurn).findIndex((step) => step.source === "agent");
  const [attaches, attachesAt] = withLine(
    replacing(textTurn, response, uncounted),
    usageLineOf(textTurn, response),
  );
  // second-turn: the second turn's steps gone, its usage line left in the record; the second turn context, with
  // no item left to follow it, goes, and without it the first turn's tail runs to the line, so a fresh response
  // appended lands after the line, which stands.
  const second = stepsOf(secondTurn).findLastIndex((step) => step.source === "agent");
  const firstTurn = withSteps(secondTurn, (steps) => steps.slice(0, second - 1));
  const [stands] = withLine(firstTurn, usageLineOf(secondTurn, second));
  const [appended] = withLine(
    withSteps(firstTurn, (steps) => [...steps, fresh]),
    usageLineOf(secondTurn, second),
  );
  // The second turn's kept turn context has no item left to follow it, so the plan removes it: the line goes
  // by its path.
  const appendedRecord = keptRecordIndex(appended.trajectory);
  const appendedRollout = appended.trajectory.extensions[appendedRecord]?.extension.data.rollout as
    | JsonObject
    | undefined;
  const appendedLines = Array.isArray(appendedRollout?.lines)
    ? (appendedRollout.lines as JsonObject[])
    : [];
  const removedTurn = appendedLines.findLastIndex((line) => line.type === "turn_context");
  await withHome(async (home) => {
    await runCase(join(home, "attaches"), attaches, [attachesAt]);
    await runCase(join(home, "stands"), stands);
    await runCase(join(home, "appended"), appended, [
      `extensions[${appendedRecord}].extension.data.rollout.lines[${removedTurn}]`,
    ]);
  });
});

// The reader gives a usage line to the response open before it while that response counts none, so a kept
// unclaimed line the written file places inside a response before its own usage record reads back as that
// response's metrics and model, or splits the response: at the same ordinal as the item that follows an uncounted
// response (a context line sorts before a body line at one ordinal), between a counted response's item and its
// usage record, or between two of its items.
test("a kept usage line placed inside a response before its usage record is refused by its path: beside the next step's item, between an item and the usage record, between two items", async () => {
  const secondTurn = await readFixtureDocument("second-turn.jsonl");
  const textTurn = await readFixtureDocument("text-turn.jsonl");
  const toolCalls = await readFixtureDocument("tool-calls.jsonl");
  const ordinalOf = (document: SessionDocument, at: number, item: number): number => {
    const ordinal = extensionOf<StepExtension>(stepsOf(document)[at] as Step)?.items[item]?.line
      .ordinal;
    if (ordinal === undefined) throw new Error(`no kept item ${item} on step ${at}`);

    return ordinal;
  };
  // second-turn: response 3 uncounted; the line at the ordinal of the next step's item (the model switch).
  const [beside, besideAt] = withLine(
    replacing(secondTurn, 3, uncounted),
    usageLineOf(secondTurn, 3, {
      ordinal: ordinalOf(secondTurn, 4, 0),
      responseId: "resp_collision",
    }),
  );
  // text-turn: response 3 counted, its usage record moved past the event line, the line at the record's old place.
  const own = usageLineOf(textTurn, 3);
  const [between, betweenAt] = withLine(
    replacing(textTurn, 3, (step) => withOrdinals(step, {}, Number(own.ordinal) + 1)),
    usageLineOf(textTurn, 3, { responseId: "resp_hijack" }),
  );
  // tool-calls: response 3's call item and usage record moved one up, the line at the call item's old place.
  const call = ordinalOf(toolCalls, 3, 1);
  const [split, splitAt] = withLine(
    replacing(toolCalls, 3, (step) => withOrdinals(step, { 1: call + 1 }, call + 2)),
    usageLineOf(toolCalls, 3, { ordinal: call, responseId: "resp_split" }),
  );
  await withHome(async (home) => {
    await runCase(join(home, "beside"), beside, [besideAt]);
    await runCase(join(home, "between"), between, [betweenAt]);
    await runCase(join(home, "split"), split, [splitAt]);
  });
});

// The base text follows each step that goes: once a step carrying the marked base part goes, the steps after it
// are judged by the text the standing steps carry (the mirror, with no marked part left).
test("a user step of blocks under a marked base part goes, and the next step, judged by the mirror, stands as the person's", async () => {
  const given = withBase(foreign("text-turn.atif.jsonl"), "Base B");
  const marked: ContentPart = {
    type: "text",
    text: "Base A",
    extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { injected: { kind: "base_instructions" } } },
  };
  const block: ContentPart = {
    type: "text",
    text: `${injectedOpening("environment_context")}\n  <cwd>/home/example/project</cwd>\n</environment_context>`,
  };
  const document = withSteps(given, () => [
    { source: "user", content: [marked, block] },
    { source: "user", content: [{ type: "text", text: "Base A" }, block] },
  ]);
  await withHome(async (home) => {
    await runCase(home, document, ["steps[0]", ...SESSION_MOVED]);
  });
});

// A kept turn context is written while any item follows it before the next turn context, a later item of a step
// that began before it included, so the model line is judged on every kept item, not the step's first: an
// uncounted kept response opens no turn of its own, and the turn context between its items alone names the model.
test("a kept turn context between two kept items of one step is written, and the agent's model stands", async () => {
  const document = await readFixtureDocument("tool-calls.jsonl");
  const steps = stepsOf(document);
  const response = steps.findIndex((step) => (step.actions ?? []).length > 0);
  const record = extensionOf<StepExtension>(steps[response] as Step);
  const second = record?.items[1]?.line.ordinal;
  if (second === undefined) throw new Error("no second kept item");
  const kept = keptRecordIndex(document.trajectory);
  const rollout = document.trajectory.extensions[kept]?.extension.data.rollout as
    | JsonObject
    | undefined;
  const turn = (rollout?.lines as JsonObject[] | undefined)?.find(
    (line) => line.type === "turn_context",
  );
  if (turn === undefined) throw new Error("no turn context");
  const alone = withSteps(document, () => [
    withOrdinals(uncounted(steps[response] as Step), { 1: second + 1 }),
  ]);
  const between = withLineMoved(alone, Number(turn.ordinal), second);
  const paths = unsupportedFields(between.trajectory, WORKSPACE, between.blobs).map(
    (field) => field.path,
  );

  expect(paths.filter((path) => pathUnder(path, "agent.model"))).toEqual([]);
  await withHome(async (home) => {
    await runCase(home, between);
  });
});

// The lines the writer places are the one plan of the reduced document: a fresh item lands after the cursor, before
// the step's first kept item; a kept item no part expresses is not written; kept lines out of their file order all
// land fresh; a call no part names lands after the content. The walk and the differential read that plan, so the
// usage lines the reader would attach and the turn contexts the writer removes are judged on it.
test("the walk judges usage lines and the model line on the plan: a fresh item before the first kept item, an unexpressed kept call, kept lines out of order, an unmarked call's kept output, a kept output beside a line", async () => {
  const textTurn = await readFixtureDocument("text-turn.jsonl");
  const toolCalls = await readFixtureDocument("tool-calls.jsonl");
  const response = stepsOf(textTurn).findIndex((step) => step.source === "agent");
  const called = stepsOf(toolCalls).findIndex((step) => (step.actions ?? []).length > 0);
  const calling = stepsOf(toolCalls)[called] as Step;
  const record = extensionOf<StepExtension>(calling);
  const messageAt = record?.items[0]?.line.ordinal;
  const callAt = record?.items[1]?.line.ordinal;
  const kept = keptRecordIndex(toolCalls.trajectory);
  const rollout = toolCalls.trajectory.extensions[kept]?.extension.data.rollout as
    | JsonObject
    | undefined;
  const turn = (rollout?.lines as JsonObject[] | undefined)?.find(
    (line) => line.type === "turn_context",
  );
  if (messageAt === undefined || callAt === undefined || turn === undefined) {
    throw new Error("no kept items or turn context");
  }
  const textOnly = (step: Step): Step => ({
    ...step,
    content: (step.content ?? []).filter((part) => part.type !== "action"),
  });
  const withoutRecord = (step: Step): Step => omit(step, ["extensions"]);
  // text-turn: a fresh reasoning part before the kept message; the line at the message's ordinal.
  const prefixed = replacing(textTurn, response, (step) => ({
    ...step,
    content: [{ type: "reasoning", reasoning: { text: "Thinking." } }, ...(step.content ?? [])],
  }));
  const messageOrdinal = extensionOf<StepExtension>(stepsOf(textTurn)[response] as Step)?.items[0]
    ?.line.ordinal;
  const [prefix, prefixAt] = withLine(
    prefixed,
    usageLineOf(textTurn, response, { ordinal: messageOrdinal, responseId: "resp_extra" }),
  );
  // tool-calls, the calling response alone: the call item kept but no action to express it, the turn context between the
  // message and the call.
  const unanswered = omit(uncounted(textOnly(calling)), ["actions"]);
  const omitted = withLineMoved(
    withSteps(toolCalls, () => [withOrdinals(unanswered, { 1: callAt + 1 })]),
    Number(turn.ordinal),
    callAt,
  );
  // tool-calls, the calling response alone: its output's ordinal before its call's, the turn context between the message and
  // the output's old place.
  const firstCall = calling.actions?.[0];
  const outputAt =
    firstCall === undefined
      ? undefined
      : extensionOf<ActionExtension>(firstCall)?.output?.line.ordinal;
  if (outputAt === undefined) throw new Error("no kept output");
  const disordered = withLineMoved(
    withSteps(toolCalls, () => [
      replacing(
        withSteps(toolCalls, () => [withOrdinals(uncounted(calling), { 1: outputAt + 1 })]),
        0,
        (step) => withOutputOrdinal(step, callAt + 1),
      ).trajectory.trajectories[0]?.steps[0] as Step,
    ]),
    Number(turn.ordinal),
    callAt,
  );
  // tool-calls, up to the calling response: that one uncounted with its marker gone, so its call lands after the content,
  // the call's kept output at an ordinal before the step landing fresh; the line right after the message stands.
  const [unmarkedOutput] = withLine(
    replacing(
      withSteps(toolCalls, (steps) => steps.slice(0, called + 1)),
      called,
      (step) => withOutputOrdinal(uncounted(textOnly(step)), 2),
    ),
    usageLineOf(toolCalls, called, { ordinal: messageAt + 1, responseId: "resp_x" }),
  );
  // tool-calls, the calling response alone without its step record: fresh items, a kept output, and a line at the output's
  // ordinal.
  const [beside] = withLine(
    withSteps(toolCalls, () => [withoutRecord(calling)]),
    usageLineOf(toolCalls, called, { ordinal: outputAt, responseId: "resp_y" }),
  );
  const refuses = (document: SessionDocument, path: string) =>
    unsupportedFields(document.trajectory, WORKSPACE, document.blobs).some(
      (field) => field.path === path,
    );

  expect(refuses(omitted, "agent.model.name")).toBe(true);
  expect(refuses(disordered, "agent.model.name")).toBe(true);
  await withHome(async (home) => {
    // The fresh reasoning item takes position 0, so the kept text's index is no longer the one the reader gives.
    await runCase(join(home, "prefix"), prefix, [
      prefixAt,
      `steps[${response}].content[1].extensions`,
    ]);
    await runCase(join(home, "omitted"), omitted);
    await runCase(join(home, "disordered"), disordered);
    await runCase(join(home, "unmarked-output"), unmarkedOutput, []);
    await runCase(join(home, "beside"), beside);
  });
});

// The base text is settled before any step is judged by it: the steps carrying marked base parts are judged first,
// each under its own text, and the text the standing ones carry (else the mirror) judges the rest.
test("a marked base step that goes by its own text does not take an earlier step with it: the earlier step is judged by the mirror", async () => {
  const given = withBase(foreign("text-turn.atif.jsonl"), "Base B");
  const marked: ContentPart = {
    type: "text",
    text: "Base A",
    extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { injected: { kind: "base_instructions" } } },
  };
  const block: ContentPart = {
    type: "text",
    text: `${injectedOpening("environment_context")}\n  <cwd>/home/example/project</cwd>\n</environment_context>`,
  };
  const document = withSteps(given, () => [
    { source: "user", content: [{ type: "text", text: "Base A" }, block] },
    { source: "user", content: [marked, block] },
  ]);
  await withHome(async (home) => {
    await runCase(home, document, ["steps[1]", ...SESSION_MOVED]);
  });
});

// A kept context usage line the reader would take is dropped, so it shields nothing: the next kept line after
// the same uncounted response, or before a counted response's own usage record, is taken too and named on the
// same pass; only the step's own usage record counts the response.
test("consecutive kept usage lines inside one response are all refused on the first pass, after an uncounted response and before a counted response's own record", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  const response = stepsOf(document).findIndex((step) => step.source === "agent");
  const own = Number(usageLineOf(document, response).ordinal);
  const twice = (base: SessionDocument): [SessionDocument, string[]] => {
    const [first, firstAt] = withLine(
      base,
      usageLineOf(document, response, { ordinal: own, responseId: "resp_10" }),
    );
    const [both, secondAt] = withLine(
      first,
      usageLineOf(document, response, { ordinal: own + 1, responseId: "resp_11" }),
    );

    return [both, [firstAt, secondAt]];
  };
  const [uncountedTwice, uncountedAt] = twice(replacing(document, response, uncounted));
  const [countedTwice, countedAt] = twice(
    replacing(document, response, (step) => withOrdinals(step, {}, own + 2)),
  );
  await withHome(async (home) => {
    await runCase(join(home, "uncounted"), uncountedTwice, uncountedAt);
    await runCase(join(home, "counted"), countedTwice, countedAt);
  });
});

// A record the pass refuses whole is read as none before the body is planned: a compaction whose record goes (its
// response id another record carries) is placed afresh, so a kept usage line its kept ordinal shielded is judged
// where the plan puts it.
test("a compaction whose record goes is planned afresh, and the kept usage line after the uncounted response before it is refused on the same pass", async () => {
  const document = await readFixtureDocument("compaction.jsonl");
  const steps = stepsOf(document);
  const compacted = steps.findIndex((step) => step.compaction !== undefined);
  const counted = steps.findIndex((step) => step.metrics?.response_id !== undefined);
  const last = steps.findLastIndex((step) => step.source === "agent");
  const taken = steps[counted]?.metrics?.response_id;
  if (taken === undefined) throw new Error("no response id");
  const lastRecord = extensionOf<StepExtension>(steps[last] as Step);
  const messageAt = lastRecord?.items[0]?.line.ordinal;
  const compactedRecord = extensionOf<CompactionExtension>(steps[compacted] as Step)?.compacted;
  if (messageAt === undefined || compactedRecord === undefined) throw new Error("no kept lines");
  const duplicate: Step = {
    ...(steps[compacted] as Step),
    extensions: {
      [VERBATIM_EXTENSION_NAMESPACE]: {
        compacted: {
          line: { ...compactedRecord.line, ordinal: messageAt },
          payload: { ...compactedRecord.payload, compaction_response_id: taken },
        },
      } as unknown as JsonObject,
    },
  };
  const edited = withSteps(document, (all) => [
    ...all.slice(0, compacted),
    withOrdinals(uncounted(all[last] as Step), { 0: messageAt - 1 }),
    duplicate,
  ]);
  const [withUsage, usageAt] = withLine(
    edited,
    usageLineOf(document, last, { ordinal: messageAt + 1 }),
  );
  await withHome(async (home) => {
    await runCase(home, withUsage, [`steps[${compacted + 1}].extensions`, usageAt]);
  });
});

// A step's line times are judged on the lines the final plan gives it: a text that would read back as the base
// part goes before the lines are counted, so a step left with its one kept item carries its start alone.
test("line times are judged after the base-text drops: a harness step whose only text goes keeps one line, and its end has none to ride on", async () => {
  const document = await readFixtureDocument("tool-calls.jsonl");
  const steps = stepsOf(document);
  const user = steps.findIndex((step) => step.source === "user");
  const item = extensionOf<StepExtension>(steps[user] as Step)?.items[0];
  const baseText = baseTextOf(rootTrajectory(document.trajectory));
  if (item === undefined || baseText === undefined) throw new Error("no kept item or base text");
  const start = steps[user]?.start_time ?? "";
  const later = new Date(new Date(start).getTime() + 5000).toISOString();
  const edited = replacing(document, user, (step) => ({
    ...step,
    source: "system",
    content: [{ type: "text", text: baseText }],
    end_time: later,
    extensions: {
      [VERBATIM_EXTENSION_NAMESPACE]: {
        items: [
          {
            line: item.line,
            item: { type: "additional_tools", id: item.item.id, role: "developer", tools: [] },
          },
        ],
      } as unknown as JsonObject,
    },
  }));
  await withHome(async (home) => {
    await runCase(home, edited, [`steps[${user}].content`, `steps[${user}].end_time`]);
  });
});

// A marked uncounted response is judged against the response that would follow it once the steps its own text
// dooms are gone: a user step of blocks alone, or of one marked copy of that text, reads back as the harness's
// under it, so it does not keep the two responses apart; the marked step goes, and the steps before are judged by
// the mirror: a person's text "Base A" stands, a harness step's copy of the mirror goes by its path while its
// record stands.
test("a marked uncounted response goes by the response that would follow it once the steps its text dooms are gone, and the other steps are judged by the mirror", async () => {
  const given = withBase(foreign("text-turn.atif.jsonl"), "Base B");
  const marked: ContentPart = {
    type: "text",
    text: "Base A",
    extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { injected: { kind: "base_instructions" } } },
  };
  const block: ContentPart = {
    type: "text",
    text: `${injectedOpening("environment_context")}\n  <cwd>/home/example/project</cwd>\n</environment_context>`,
  };
  const counted: Step = {
    source: "agent",
    content: [{ type: "text", text: "Counted." }],
    metrics: { input_tokens: 3, output_tokens: 1 },
  };
  const tail: Step[] = [
    { source: "agent", content: [marked] },
    { source: "user", content: [block] },
    counted,
  ];
  const userFirst = withSteps(given, () => [
    { source: "user", content: [{ type: "text", text: "Base A" }, block] },
    ...tail,
  ]);
  const toolsRecord = {
    items: [
      {
        line: {
          timestamp: "2026-01-02T10:00:00Z",
          ordinal: 1,
          metadata: { history_sequence: 1, sampled_through_sequence: 0, client_authored: false },
        },
        item: { type: "additional_tools", role: "developer", tools: [] },
      },
    ],
  } as unknown as JsonObject;
  const systemFirst = withSteps(given, () => [
    {
      source: "system",
      content: [{ type: "text", text: "Base B" }],
      extensions: { [VERBATIM_EXTENSION_NAMESPACE]: toolsRecord },
    },
    ...tail,
  ]);
  // The separator doomed only under the marked step's own text: a user step of one marked copy of it, which reads
  // back as the base part under that text and under its own; a cloned [unmarked copy, block] separator is doomed
  // under no text the standing steps carry once the marked step goes, so it stands.
  const markedSeparator = withSteps(given, () => [
    { source: "user", content: [{ type: "text", text: "Base A" }, block] },
    { source: "agent", content: [marked] },
    { source: "user", content: [marked] },
    counted,
  ]);
  const clonedSeparator = withSteps(given, () => [
    { source: "user", content: [{ type: "text", text: "Base A" }, block] },
    { source: "agent", content: [marked] },
    { source: "user", content: [{ type: "text", text: "Base A" }, block] },
    counted,
  ]);
  const markedBlock: ContentPart = {
    ...block,
    extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { injected: { kind: "environment_context" } } },
  };
  const markedBlockSeparator = withSteps(given, () => [
    { source: "user", content: [{ type: "text", text: "Base A" }, block] },
    { source: "agent", content: [marked] },
    { source: "user", content: [markedBlock] },
    counted,
  ]);
  await withHome(async (home) => {
    await runCase(join(home, "marked-separator"), markedSeparator, [
      "steps[1]",
      "steps[2]",
      ...SESSION_MOVED,
    ]);
    await runCase(join(home, "marked-block-separator"), markedBlockSeparator, [
      "steps[1]",
      "steps[2]",
      ...SESSION_MOVED,
    ]);
    // The cloned separator stands under the mirror and keeps the two responses apart; the marked part on the
    // model's step goes by its path, since an assistant message is never marked on read.
    await runCase(join(home, "cloned-separator"), clonedSeparator, [
      "steps[1].content[0].extensions",
      ...SESSION_MOVED,
    ]);
    await runCase(join(home, "user-first"), userFirst, ["steps[1]", "steps[2]", ...SESSION_MOVED]);
    // The harness step's unmarked copy of the mirror reads back as the base part, so it goes by its path; the
    // step and its additional_tools record stand.
    await runCase(join(home, "system-first"), systemFirst, [
      "steps[0].content",
      "steps[1]",
      ...SESSION_MOVED,
      "steps[2]",
    ]);
  });
});

// An empty extensions map is absence no store carries, refused wherever it sits (the shared law); the
// expectation model holds the same.
test("an empty extensions map on a step or on the document's header is refused by its path", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  const user = stepsOf(document).findIndex((step) => step.source === "user");
  const emptied = replacing(document, user, (step) => ({ ...step, extensions: {} }));
  const header: SessionDocument = {
    ...document,
    trajectory: { ...document.trajectory, meta: { ...document.trajectory.meta, extensions: {} } },
  };
  await withHome(async (home) => {
    await runCase(join(home, "step"), emptied, [`steps[${user}].extensions`]);
    await runCase(join(home, "header"), header, ["meta.extensions"]);
  });
});

// The base text the file carries is one text; a marked base part of another text is written as a plain message
// and reads back without its mark, so it goes by its path; one of the same text keeps its mark.
test("a marked base part whose text is not the settled base text is refused by its path, and one of the same text stands", async () => {
  const given = withBase(foreign("text-turn.atif.jsonl"), "Base A");
  const counted: Step = {
    source: "agent",
    content: [{ type: "text", text: "Counted." }],
    metrics: { input_tokens: 3, output_tokens: 1 },
  };
  const other = withSteps(given, () => [baseStep("Base A"), baseStep("Base X"), counted]);
  const same = withSteps(given, () => [baseStep("Base A"), baseStep("Base A"), counted]);
  await withHome(async (home) => {
    await runCase(join(home, "other"), other, ["steps[1].content[0].extensions", ...SESSION_MOVED]);
    await runCase(join(home, "same"), same, SESSION_MOVED);
  });
});

// A step's times are judged on the document every other drop leaves: a start no line can carry as given (a lone
// surrogate, a text the file name cannot spell) goes by its own path, and the end that was judged against it
// stands; a call's unspelled start goes alone, not the step's start it would have named.
test("line times are judged after the encoding and start drops: an unspelled or unnameable start goes alone, the times judged against it stand", async () => {
  const textTurn = await readFixtureDocument("text-turn.jsonl");
  const toolCalls = await readFixtureDocument("tool-calls.jsonl");
  const user = stepsOf(textTurn).findIndex((step) => step.source === "user");
  const unspelled = replacing(textTurn, user, (step) => ({ ...step, start_time: UNSPELLED }));
  const [root, ...rest] = textTurn.trajectory.trajectories;
  if (root === undefined) throw new Error("no trajectory");
  const header = omit(root.trajectory, ["start_time"]);
  const unnameable = replacing(
    {
      ...textTurn,
      trajectory: {
        ...textTurn.trajectory,
        trajectories: [{ ...root, trajectory: header }, ...rest],
      },
    },
    0,
    (step) => ({ ...step, start_time: "not-a-date" }),
  );
  const marker = stepsOf(toolCalls).findIndex((step) => step.content?.[0]?.type === "action");
  const callStart = replacing(toolCalls, marker, (step) =>
    setInUnsafe(step, ["actions", 0, "start_time"], UNSPELLED),
  );
  await withHome(async (home) => {
    await runCase(join(home, "unspelled"), unspelled, [`steps[${user}].start_time`]);
    await runCase(join(home, "unnameable"), unnameable, ["steps[0].start_time"]);
    await runCase(join(home, "call"), callStart, [`steps[${marker}].actions[0].start_time`]);
  });
});

// The plan reads the context lines the drops leave: a kept usage line refused for the id it carries is gone from
// the plan, and the lines after it keep their own paths.
test("a kept usage line refused for its id is planned away, and a later kept line after a counted response stands under its own path", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  const steps = stepsOf(document);
  const response = steps.findIndex((step) => step.source === "agent");
  const taken = steps[response]?.metrics?.response_id;
  const own = Number(usageLineOf(document, response).ordinal);
  if (taken === undefined) throw new Error("no response id");
  const [withDuplicate, duplicateAt] = withLine(
    document,
    usageLineOf(document, response, { ordinal: own - 2, responseId: taken }),
  );
  const [both] = withLine(
    withDuplicate,
    usageLineOf(document, response, { ordinal: own + 1, responseId: "resp_later" }),
  );
  await withHome(async (home) => {
    await runCase(home, both, [duplicateAt]);
  });
});

// A marked base part on the model's step is written as an assistant message, which the reader marks never, so
// it goes by its path like a marked part of another text, and it is no source of the base text the file carries.
test("a base mark the writer cannot write as the base goes by the mark's path, its part standing: on the model's step, on a retained line, on an image, on a marker", async () => {
  const given = withBase(foreign("text-turn.atif.jsonl"), "Base B");
  const marked: ContentPart = {
    type: "text",
    text: "Base A",
    extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { injected: { kind: "base_instructions" } } },
  };
  const block: ContentPart = {
    type: "text",
    text: `${injectedOpening("environment_context")}\n  <cwd>/home/example/project</cwd>\n</environment_context>`,
  };
  const beforeDoomed = withSteps(given, () => [
    { source: "agent", content: [marked] },
    { source: "user", content: [block] },
  ]);
  const alone = withSteps(given, () => [{ source: "agent", content: [marked] }]);
  const beside = withSteps(given, () => [
    {
      source: "agent",
      content: [marked, { type: "text", text: "Answer." }],
      metrics: { input_tokens: 3, output_tokens: 1 },
    },
  ]);
  // A kept person's line retaining its source is never marked on read, nor is a part that is no text.
  const textTurn = await readFixtureDocument("text-turn.jsonl");
  const user = stepsOf(textTurn).findIndex((step) => step.source === "user");
  const baseText = baseTextOf(rootTrajectory(textTurn.trajectory)) ?? "";
  const retained = replacing(textTurn, user, (step) => ({
    ...step,
    content: [{ ...marked, text: baseText }],
  }));
  const image: ContentPart = {
    type: "image",
    source: { media_type: "image/png", uri: "data:image/png;base64,AAAA" },
    extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { injected: { kind: "base_instructions" } } },
  };
  const counted: Step = {
    source: "agent",
    content: [{ type: "text", text: "Counted." }],
    metrics: { input_tokens: 3, output_tokens: 1 },
  };
  const pictured = withSteps(withBase(foreign("text-turn.atif.jsonl"), "Base A"), () => [
    { source: "system", content: [marked] },
    { source: "system", content: [image] },
    counted,
  ]);
  // A base mark on an action marker: the mark goes, the marker stands and keeps its call.
  const toolCalls = await readFixtureDocument("tool-calls.jsonl");
  const called = stepsOf(toolCalls).findIndex((step) => (step.actions ?? []).length > 0);
  const markerAt = (stepsOf(toolCalls)[called]?.content ?? []).findIndex(
    (part) => part.type === "action",
  );
  const markedMarker = replacing(toolCalls, called, (step) =>
    setInUnsafe(step, ["content", markerAt, "extensions"], {
      [VERBATIM_EXTENSION_NAMESPACE]: { injected: { kind: "base_instructions" } },
    }),
  );
  await withHome(async (home) => {
    // The mark goes by its path: the record held one key under the one namespace, so the fold names `extensions`.
    await runCase(join(home, "before-doomed"), beforeDoomed, [
      "steps[0].content[0].extensions",
      "steps[1]",
      ...SESSION_MOVED,
    ]);
    await runCase(join(home, "alone"), alone, ["steps[0].content[0].extensions", ...SESSION_MOVED]);
    await runCase(join(home, "beside"), beside, [
      "steps[0].content[0].extensions",
      ...SESSION_MOVED,
    ]);
    // The retained mark rides on the fixture's own steps, so the record's end and rollup still derive.
    await runCase(join(home, "retained"), retained, [`steps[${user}].content[0].extensions`]);
    await runCase(join(home, "pictured"), pictured, [
      "steps[1].content[0].extensions",
      ...SESSION_MOVED,
    ]);
    await runCase(join(home, "marker"), markedMarker, [
      `steps[${called}].content[${markerAt}].extensions`,
    ]);
  });
});

// A checkpoint's one line carries its start, else its end: a start no line can carry goes alone, and the end
// stands, judged once the encoding drops are made as every other step's times are.
test("a compaction with an unspelled start keeps its end: the start goes alone", async () => {
  const document = await readFixtureDocument("compaction.jsonl");
  const compacted = stepsOf(document).findIndex((step) => step.compaction !== undefined);
  const edited = replacing(document, compacted, (step) => ({ ...step, start_time: UNSPELLED }));
  await withHome(async (home) => {
    await runCase(home, edited, [`steps[${compacted}].start_time`]);
  });
});

// The plan reads the rollout record the drops leave by its identity, not by the index it had: a record refused
// whole before it moves it, and the attached usage line keeps its given path.
test("an unsupported extension record before the rollout record moves it, and the usage line the plan names keeps its given path", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  const response = stepsOf(document).findIndex((step) => step.source === "agent");
  const id = rootTrajectory(document.trajectory).trajectory_id;
  const prefixed = replacing(document, response, (step) => ({
    ...step,
    content: [{ type: "reasoning", reasoning: { text: "Thinking." } }, ...(step.content ?? [])],
  }));
  const shifted: SessionDocument = {
    ...prefixed,
    trajectory: {
      ...prefixed.trajectory,
      extensions: [
        {
          type: "extension",
          trajectory_id: id,
          extension: { namespace: "com.example.other", data: {} },
        },
        ...prefixed.trajectory.extensions,
      ],
    },
  };
  const messageOrdinal = extensionOf<StepExtension>(stepsOf(document)[response] as Step)?.items[0]
    ?.line.ordinal;
  const [edited, usageAt] = withLine(
    shifted,
    usageLineOf(document, response, { ordinal: messageOrdinal, responseId: "resp_extra" }),
  );
  await withHome(async (home) => {
    // The fresh reasoning item takes position 0, so the kept text's index is no longer the one the reader gives.
    await runCase(home, edited, [
      "extensions[0]",
      usageAt,
      `steps[${response}].content[1].extensions`,
    ]);
  });
});

// An empty payload under verbatim's namespace is no record the reader wrote: on a step and an action the record
// schema names it, on a part the record's fit (a content part's record names its item); each goes by its path on
// the first pass, the reduced document writes, and the read-back carries the reader's own record in its place.
test("an empty payload under verbatim's namespace on a fresh step, a part, or an action is refused by its path, and the reader's record takes its place on read back", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  const at = stepsOf(document).length;
  const empty = { [VERBATIM_EXTENSION_NAMESPACE]: {} };
  const step = withSteps(document, (steps) => [
    ...steps,
    { source: "user", content: [{ type: "text", text: "Fresh." }], extensions: empty },
  ]);
  const part = withSteps(document, (steps) => [
    ...steps,
    { source: "user", content: [{ type: "text", text: "Fresh.", extensions: empty }] },
  ]);
  const action = withSteps(document, (steps) => [
    ...steps,
    {
      source: "agent",
      content: [{ type: "action", action_id: "call-e" }],
      actions: [
        {
          action_id: "call-e",
          name: "shell",
          arguments: { command: "x" },
          output: [{ type: "text", text: "ok" }],
          extensions: empty,
        },
      ],
    },
  ]);
  await withHome(async (home) => {
    const cases: ["step" | "part" | "action", SessionDocument, string][] = [
      ["step", step, `steps[${at}].extensions`],
      ["part", part, `steps[${at}].content[0].extensions`],
      ["action", action, `steps[${at}].actions[0].extensions`],
    ];
    for (const [name, edited, path] of cases) {
      await runCase(join(home, name), edited, [path]);
      const { reduced } = expectOnePass(
        (current) => unsupportedFields(current, WORKSPACE, edited.blobs),
        edited.trajectory,
        name,
      );
      const written = await writeInto(join(home, name, "again"), {
        ...edited,
        trajectory: reduced,
      });
      const back = stepsOf(await read(written.path))[at];
      const holders = { step: back, part: back?.content?.[0], action: back?.actions?.[0] };
      const record = extensionOf<Record<string, unknown>>(holders[name] ?? {});
      expect([name, record !== undefined && Object.keys(record).length > 0]).toEqual([name, true]);
    }
  });
});

// The role a step is written with follows the parts as the mark drop leaves them: a base mark on a text that opens
// a user-role block goes, and the step is then judged as the user-role message the writer renders, beside its
// plain text, on the same pass.
test("a step whose dropped base mark uncovers a user-role block is judged as that message on the first pass", async () => {
  const given = withBase(foreign("text-turn.atif.jsonl"), "Base A");
  const block = `${injectedOpening("environment_context")}\n  <cwd>/home/example/project</cwd>\n</environment_context>`;
  const document = withSteps(given, () => [
    baseStep("Base A"),
    { source: "system", content: [basePart(block), { type: "text", text: "extra" }] },
    { source: "user", content: [{ type: "text", text: "Hi" }] },
  ]);
  await withHome(async (home) => {
    await runCase(home, document, ["steps[1]", ...SESSION_MOVED]);
  });
});

// A block mark the reader will not give back on that step kind goes by the mark's path: the reader marks a block
// by the text's opening on the harness's or the person's message alone, never on the model's; a mark the opening
// bears out stands.
test("an injected mark the reader would not give back goes by the mark's path: a block mark on the model's text, a block mark on a text that does not open it; a borne-out mark stands", async () => {
  const given = foreign("text-turn.atif.jsonl");
  const markedAs = (kind: string, text: string): ContentPart => ({
    type: "text",
    text,
    extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { injected: { kind } } },
  });
  const block = `${injectedOpening("environment_context")}\n  <cwd>/home/example/project</cwd>\n</environment_context>`;
  const onModel = withSteps(given, () => [
    { source: "user", content: [{ type: "text", text: "Hi" }] },
    { source: "agent", content: [markedAs("agents_md", "reply")] },
  ]);
  const unopened = withSteps(given, () => [
    { source: "system", content: [markedAs("agents_md", "hello")] },
    { source: "user", content: [{ type: "text", text: "Hi" }] },
  ]);
  const borneOut = withSteps(given, () => [
    { source: "system", content: [markedAs("environment_context", block)] },
    { source: "user", content: [{ type: "text", text: "Hi" }] },
  ]);
  await withHome(async (home) => {
    await runCase(join(home, "on-model"), onModel, [
      "steps[1].content[0].extensions",
      ...SESSION_MOVED,
    ]);
    await runCase(join(home, "unopened"), unopened, [
      "steps[0].content[0].extensions",
      ...SESSION_MOVED,
    ]);
    await runCase(join(home, "borne-out"), borneOut, SESSION_MOVED);
  });
});

// An output given as an empty list is an answered call: the writer writes an output item with no parts at the
// call's end, which reads back as the empty list, so the end stands and the response is told from the next.
test("an output of no parts answers its call: the end stands, and the response is told apart from the next", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  const answered: Step = {
    source: "agent",
    content: [{ type: "action", action_id: "call-empty" }],
    actions: [
      {
        action_id: "call-empty",
        name: "shell",
        arguments: { command: "true" },
        output: [],
        end_time: "2026-03-04T10:00:03.000Z",
      },
    ],
  };
  const counted: Step = {
    source: "agent",
    content: [{ type: "text", text: "Done." }],
    metrics: { input_tokens: 3, output_tokens: 1 },
  };
  await withHome(async (home) => {
    await runCase(
      home,
      withSteps(document, (steps) => [...steps, answered, counted]),
      [],
    );
  });
});

// The reader derives a block from an input_text element alone: a kept user-role message whose elements are
// output_text keeps them as written, so its blocks come back as a person's text, and the harness step goes whole.
test("a harness step retaining a user-role message of output_text elements reads back as the person's, so it goes whole", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  const steps = stepsOf(document);
  const blocks = steps.findIndex((step) => {
    const record = extensionOf<StepExtension>(step);

    return (
      step.source === "system" &&
      record?.items[0]?.item.role === "user" &&
      record.items[0].line.metadata?.retained_source === undefined
    );
  });
  const asOutput = replacing(document, blocks, (step) => withElementType(step, "output_text"));
  await withHome(async (home) => {
    await runCase(home, asOutput, [`steps[${blocks}]`]);
  });
});

// The text-turn lines with the first developer item's content replaced by the base text in the given element type,
// since Codex stores no base developer item on its ordinary route and the rule for one kept needs a rollout.
function withBaseLine(type: "input_text" | "output_text"): Line[] {
  const lines = linesOf(join(FIXTURES, "text-turn.jsonl"));
  const base = (lines[0]?.payload.base_instructions as { text?: string } | undefined)?.text;
  const developer = lines.find(
    (line) => line.type === "response_item" && line.payload.role === "developer",
  );
  if (base === undefined || developer === undefined)
    throw new Error("no base text or developer item");

  developer.payload.content = [{ type, text: base }];

  return lines;
}

// The read-then-write law: a rollout read back and written again refuses nothing. The reader derives a mark from an
// input_text element alone, so a developer message whose base text is an output_text element reads as a system
// step with an unmarked text; written again under the mirror that text matches, it is no base part read by its
// text, since the writer keeps the element as it is.
test("a rollout whose developer base message is an output_text element reads and writes again refusing nothing", async () => {
  await withHome(async (home) => {
    const document = await read(writeRollout(join(home, "rollout"), withBaseLine("output_text")));
    const [first] = stepsOf(document);

    // The reader's own reading: the base text stands unmarked on a system step.
    expect(first?.source).toBe("system");
    expect(first?.content?.[0]?.extensions?.[VERBATIM_EXTENSION_NAMESPACE]).toEqual({ item: 0 });
    await runCase(join(home, "again"), document, []);
  });
});

// A post-turn compaction records no summary item, its usage record alone under the completed turn, and writes
// that turn's context again after the `compacted` line, the next turn's right behind it (compact.rs and turn.rs at
// rust-v0.180.0, unmeasured; GAPS `compaction-usage`).
test("a compaction that recorded its usage record alone round-trips as read: the record a context line under the completed turn, the compaction's turn context kept, a later response naming the pair's id the duplicate", async () => {
  const postTurn = postTurnCompaction(linesOf(join(FIXTURES, "compaction.jsonl")));
  const completed = postTurn.find((line) => line.type === "turn_context")?.payload.turn_id;
  await withHome(async (home) => {
    const document = await read(writeRollout(join(home, "rollout"), postTurn));
    const steps = stepsOf(document);
    const compacted = steps.findIndex((step) => step.compaction !== undefined);
    const kept = document.trajectory.extensions[keptRecordIndex(document.trajectory)];
    const context = (kept?.extension.data.rollout as JsonObject | undefined)?.lines as JsonObject[];
    const usage = context.find((line) => line.type === "token_usage_record");

    expect(steps.map((step) => step.source)).toEqual([
      "system",
      "system",
      "user",
      "agent",
      "system",
      "user",
      "agent",
    ]);
    expect(usage).toMatchObject({
      ordinal: 9,
      payload: { response_id: "resp_0002", turn_id: completed, root_turn_id: completed },
    });
    expect(
      context.filter((line) => line.type === "turn_context").map((line) => line.ordinal),
    ).toEqual([3, 13, 14]);
    expect(
      extensionOf<CompactionExtension>(steps[compacted] as Step)?.compacted.payload
        .compaction_response_id,
    ).toBe("resp_0002");
    await runCase(join(home, "again"), document, []);
    const { lines: written } = await writeInto(join(home, "written"), document);
    expect(written).toEqual(postTurn);

    // The completed turn's total holds the compaction's usage; the next turn counts its own alone.
    const records = written.filter((line) => line.type === "token_usage_record");
    expect(records.map((line) => [line.payload.turn_id, line.payload.turn_token_usage])).toEqual([
      [completed, { ...ZERO_USAGE, input_tokens: 1900, output_tokens: 100, total_tokens: 2000 }],
      [completed, { ...ZERO_USAGE, input_tokens: 3400, output_tokens: 160, total_tokens: 3560 }],
      [
        postTurn.at(-1)?.payload.turn_id,
        { ...ZERO_USAGE, input_tokens: 300, output_tokens: 4, total_tokens: 304 },
      ],
    ]);

    const later = steps.findLastIndex((step) => step.source === "agent");
    const duplicate = replacing(document, later, (step) => ({
      ...step,
      metrics: { ...step.metrics, response_id: "resp_0002" },
    }));
    await runCase(join(home, "later"), duplicate, [`steps[${later}].metrics.response_id`]);

    // The compaction kept alone: the two turns' contexts go with their emptied turns, while the record before the
    // compacted line takes its ids from the compaction's own context and stands, the compacted line naming it.
    const alone = withSteps(document, (all) => [all[compacted] as Step]);
    const record = keptRecordIndex(document.trajectory);
    const line = (j: number) => `extensions[${record}].extension.data.rollout.lines[${j}]`;
    const aloneBack = await runCase(join(home, "alone"), alone, [line(1), line(7)]);
    const { lines: aloneWritten } = await writeInto(join(home, "alone-written"), aloneBack);
    const aloneCompacted = aloneWritten.find((written) => written.type === "compacted");

    expect(
      aloneWritten
        .filter((written) => written.type === "token_usage_record")
        .map((written) => [written.payload.response_id, written.payload.turn_id]),
    ).toEqual([["resp_0002", completed]]);
    expect(
      (aloneCompacted?.payload.latest_token_usage_record as JsonObject | undefined)?.response_id,
    ).toBe("resp_0002");
  });
});

// A step the trajectory puts right after a compaction lands after the turn context Codex wrote with the compaction
// (the plan's tails reach over it): a user turn appended behind a post-turn compaction opens after the completed
// turn's saved context, which stays, and the compaction's record keeps that turn's cumulative total; an agent
// step inserted behind an inline compaction lands in the turn the compaction opened.
test("a step right behind a compaction lands after the compaction's own turn context: a user turn appended behind a post-turn compaction, an agent step inserted behind an inline one", async () => {
  const lines = postTurnCompaction(linesOf(join(FIXTURES, "compaction.jsonl")));
  const compactedAt = lines.findIndex((line) => line.type === "compacted");
  const saved = lines.findIndex(
    (line, index) => index > compactedAt && line.type === "turn_context",
  );
  const completed = lines[saved]?.payload.turn_id;
  const inline = await readFixtureDocument("compaction.jsonl");
  const compacted = stepsOf(inline).findIndex((step) => step.compaction !== undefined);
  const counts = (written: readonly Line[]) =>
    written
      .filter((line) => line.type === "token_usage_record")
      .map((line) => [
        line.payload.turn_id,
        (line.payload.turn_token_usage as JsonObject).total_tokens,
      ]);
  await withHome(async (home) => {
    const ended = await read(writeRollout(join(home, "rollout"), lines.slice(0, saved + 1)));
    const appended = withSteps(ended, (steps) => [
      ...steps,
      { source: "user", content: [{ type: "text", text: "Third question." }] },
    ]);
    await runCase(join(home, "appended"), appended, []);
    const { lines: written } = await writeInto(join(home, "appended-written"), appended);
    const kinds = written
      .slice(written.findIndex((line) => line.type === "compacted"))
      .map((line) => line.type);

    expect(kinds).toEqual([
      "compacted",
      "world_state",
      "turn_context",
      "turn_context",
      "response_item",
    ]);
    expect(counts(written)).toEqual([
      [completed, 2000],
      [completed, 3560],
    ]);

    const inserted = inserting(inline, compacted + 1, {
      source: "agent",
      content: [{ type: "text", text: "Inserted." }],
      metrics: { input_tokens: 9, output_tokens: 2 },
    });
    await runCase(join(home, "inserted"), inserted, []);
    const { lines: after } = await writeInto(join(home, "inserted-written"), inserted);
    const opened = after.find((line) => line.type === "compacted");
    const openedTurn = after
      .slice(after.indexOf(opened as Line) + 1)
      .find((line) => line.type === "turn_context")?.payload.turn_id;

    expect(counts(after)).toEqual([
      [lines[3]?.payload.turn_id, 2000],
      [openedTurn, 1560],
      [openedTurn, 1571],
      [openedTurn, 1875],
    ]);
  });
});

// One usage record identifies one compaction, the one written after it (usageBeforeCompactions): a second kept
// `compacted` line right behind the first has no record of its own before it.
test("a second kept compacted line right behind the first pairs with nothing: naming the pair's response it goes whole, naming its own it stands in order", async () => {
  const lines = linesOf(join(FIXTURES, "compaction.jsonl"));
  const at = lines.findIndex((line) => line.type === "compacted");
  const first = lines[at];
  if (first === undefined) throw new Error("no compacted line");

  const doubled = (responseId: string): Line[] => {
    const second = structuredClone(first);
    Object.assign(second.payload, {
      message: "Again.",
      compaction_response_id: responseId,
      window_id: "00000000-0000-4000-8000-0000000000a7",
      previous_window_id: first.payload.window_id,
      window_number: 2,
    });
    const history = second.payload.replacement_history as Record<string, unknown>[];
    history[history.length - 1] = { ...history[history.length - 1], id: "msg_sum_2" };

    return [...lines.slice(0, at + 1), second, ...lines.slice(at + 1)].map((line, ordinal) => ({
      ...line,
      ordinal,
    }));
  };
  await withHome(async (home) => {
    const samePair = await read(writeRollout(join(home, "same-rollout"), doubled("resp_0002")));
    const second = stepsOf(samePair).findIndex((step) => step.compaction !== undefined) + 1;
    await runCase(join(home, "same"), samePair, [`steps[${second}].extensions`]);

    const own = await read(writeRollout(join(home, "own-rollout"), doubled("resp_0009")));
    await runCase(join(home, "own"), own, []);
    const { lines: written } = await writeInto(join(home, "own-written"), own);
    const compactions = written
      .filter((line) => line.type === "compacted")
      .map((line) => [line.ordinal, line.payload.compaction_response_id]);

    expect(compactions).toEqual([
      [at, "resp_0002"],
      [at + 1, "resp_0009"],
    ]);
  });
});

// A base mark on a text written as an output_text element is one the reader would not derive: it goes by its path
// on the one pass, and the text stands unmarked under the mirror it matches, no base part read by its text.
test("a kept developer base message retyped output_text, its part marked: the mark alone goes", async () => {
  await withHome(async (home) => {
    const document = await read(writeRollout(join(home, "rollout"), withBaseLine("input_text")));
    const edited = replacing(document, 0, (step) => withElementType(step, "output_text"));
    await runCase(join(home, "case"), edited, [
      `steps[0].content[0].extensions["${VERBATIM_EXTENSION_NAMESPACE}"].injected`,
    ]);
  });
});

// A person's kept message written as an output_text element reads back as the person's text whatever it says: a
// base mark on it goes by its path on the one pass, and the text, the base text itself under the mirror, stands.
test("a user step keeping an output_text of the base text, marked, under the matching mirror: the mark alone goes, the text stands", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  const step = keeping(
    document,
    3,
    "user",
    "user",
    [{ type: "output_text", text: "abc" }],
    [
      {
        type: "text",
        text: "abc",
        extensions: {
          [VERBATIM_EXTENSION_NAMESPACE]: { item: 0, injected: { kind: "base_instructions" } },
        },
      },
    ],
  );
  const edited = withBase(
    withSteps(document, () => [step]),
    "abc",
  );
  await withHome(async (home) => {
    await runCase(home, edited, [
      `steps[0].content[0].extensions["${VERBATIM_EXTENSION_NAMESPACE}"].injected`,
    ]);
  });
});

// The element a part is written as is the one at its place: a kept user-role message of an input_text and an
// output_text of one block text, both parts marked, keeps the output_text as it is, which the reader reads as the
// person's text, so the harness step reads back as the person's and goes whole on the one pass.
test("a harness step keeping an input_text and an output_text of one block text, both marked: the step goes whole", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  const mark = {
    [VERBATIM_EXTENSION_NAMESPACE]: { item: 0, injected: { kind: "environment_context" } },
  };
  const step = keeping(
    document,
    3,
    "system",
    "user",
    [
      { type: "input_text", text: ENVIRONMENT },
      { type: "output_text", text: ENVIRONMENT },
    ],
    [
      { type: "text", text: ENVIRONMENT, extensions: mark },
      { type: "text", text: ENVIRONMENT, extensions: mark },
    ],
  );
  const edited = replacing(document, 2, () => step);
  await withHome(async (home) => {
    await runCase(home, edited, ["steps[2]"]);
  });
});

// A role that changed renders every part anew, a text as the input_text the role gives: a person's step keeping an
// assistant-role message of an output_text block reads back as the harness's block, so it goes whole on the one
// pass.
test("a user step keeping an assistant-role output_text of a block text, unmarked: the step goes whole", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  const step = keeping(
    document,
    3,
    "user",
    "assistant",
    [{ type: "output_text", text: ENVIRONMENT }],
    [
      {
        type: "text",
        text: ENVIRONMENT,
        extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { item: 0 } },
      },
    ],
  );
  const edited = replacing(document, 3, () => step);
  await withHome(async (home) => {
    await runCase(home, edited, ["steps[3]"]);
  });
});

// A base mark the reader would not derive settles no base text: a system step keeping a developer output_text
// marked as the base, before a fresh system text marked as the base under the mirror of that text, loses the
// first mark alone, the fresh text being the base the file carries.
test("a base mark on an output_text settles no base text: the fresh marked text after it is the base, and the first mark alone goes", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  const first = keeping(
    document,
    3,
    "system",
    "developer",
    [{ type: "output_text", text: "abc" }],
    [
      {
        type: "text",
        text: "abc",
        extensions: {
          [VERBATIM_EXTENSION_NAMESPACE]: { item: 0, injected: { kind: "base_instructions" } },
        },
      },
    ],
  );
  const fresh: Step = {
    source: "system",
    content: [
      {
        type: "text",
        text: "def",
        extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { injected: { kind: "base_instructions" } } },
      },
    ],
  };
  const edited = withBase(
    withSteps(document, () => [first, fresh]),
    "def",
  );
  await withHome(async (home) => {
    await runCase(home, edited, [
      `steps[0].content[0].extensions["${VERBATIM_EXTENSION_NAMESPACE}"].injected`,
    ]);
  });
});

// The usage record's counts are the six the reader reads: a key beside them has no field, and the writer renders
// the counts anew without it, so the record is not one the reader wrote and goes whole on the one pass.
test("an unknown key among the retained usage record's counts: the record is not the reader's and goes whole", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  const response = stepsOf(document).findIndex((step) => step.source === "agent");
  const edited = replacing(document, response, (step) => {
    const record = extensionOf<StepExtension>(step);
    if (record?.usage === undefined) throw new Error("no usage record");

    const payload = {
      ...record.usage.payload,
      usage: { ...record.usage.payload.usage, extra: 42 },
    };

    return {
      ...step,
      extensions: {
        ...step.extensions,
        [VERBATIM_EXTENSION_NAMESPACE]: {
          ...record,
          usage: { ...record.usage, payload },
        } as unknown as JsonObject,
      },
    };
  });
  await withHome(async (home) => {
    // The record was all the step's extensions, so the map it empties is named whole.
    await runCase(home, edited, [`steps[${response}].extensions`]);
  });
});

// A retained usage record rides on the usage line: a response whose metrics went writes none, so the record
// goes by its path with them.
test("a retained usage record on a response that writes no usage line is refused by its path", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  const response = stepsOf(document).findIndex((step) => step.source === "agent");
  const edited = replacing(document, response, (step) =>
    omit(step, ["metrics", "model", "end_time"]),
  );
  await withHome(async (home) => {
    await runCase(home, edited, [
      `steps[${response}].extensions["${VERBATIM_EXTENSION_NAMESPACE}"].usage`,
    ]);
  });
});

// Codex fills an empty provider with its default, so an empty one would not read back: the walk refuses it by its
// path under a turn context, and beside the name on a stepless document (the differential holds the fold whole).
test("an empty provider is refused by its path, under a turn context and beside a refused name", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  const emptied = planted(
    document,
    ["trajectories", 0, "trajectory", "agent", "model", "provider"],
    "",
  );
  const modelPaths = (given: SessionDocument) =>
    unsupportedFields(given.trajectory, WORKSPACE, given.blobs)
      .filter((field) => pathUnder(field.path, "agent.model"))
      .map((field) => [field.path, field.why]);

  expect(modelPaths(emptied)).toEqual([["agent.model.provider", EMPTY_PROVIDER]]);
  expect(modelPaths(withSteps(emptied, () => []))).toEqual([
    ["agent.model.name", NO_TURN_LINE],
    ["agent.model.provider", EMPTY_PROVIDER],
  ]);
  // Through the one pass under the turn context: the provider goes by its path and the kept session_meta's
  // model_provider with it (checkKeptProvider), the name standing, and the file reads back as the drops leave it.
  await withHome(async (home) => {
    await runCase(join(home, "emptied"), emptied);
  });
});

// A document whose every kept turn is emptied, and that opens none, writes no turn context, so its agent's model
// name is refused by its path and the file reads back naming none; a stepless document (the probe runner's fresh
// one among them) is the same case, session_meta carrying the provider alone, and one with no provider anywhere
// (the foreign fixture, stepless) loses the record whole. A kept compaction alone is the exception: the turn
// context the compaction wrote after its line stays (the plan's afterCompaction) and names the model, while the
// emptied first turn's context goes by its path.
test("every kept turn emptied and none opened: the agent's model name is refused by its path, and the file reads back without one; a kept compaction alone keeps its own turn context, which names the model", async () => {
  const secondTurn = await readFixtureDocument("second-turn.jsonl");
  const compaction = await readFixtureDocument("compaction.jsonl");
  const textTurn = await readFixtureDocument("text-turn.jsonl");
  const compacted = stepsOf(compaction).findIndex((step) => step.compaction !== undefined);
  const alone = withSteps(compaction, (steps) => [steps[compacted] as Step]);
  const alonePaths = unsupportedFields(alone.trajectory, WORKSPACE, alone.blobs).map(
    (field) => field.path,
  );
  const firstTurn = `extensions[${keptRecordIndex(compaction.trajectory)}].extension.data.rollout.lines[1]`;

  expect(alonePaths).toEqual([firstTurn]);
  await withHome(async (home) => {
    const back = await runCase(join(home, "alone"), alone, [firstTurn]);

    expect(rootTrajectory(back.trajectory).trajectory.agent.model?.name).toBe("example-model");
  });
  // Each with whether a provider stands beside the refused name; where none does, the record emptied folds whole
  // in the refusal (refusalOf, through runCase), the walk's own pass naming the name.
  const trimmed: [string, SessionDocument, boolean][] = [
    ["blocks", withSteps(secondTurn, (steps) => steps.slice(0, 1)), true],
    ["none", withSteps(textTurn, () => []), true],
    ["fresh", freshDocument("00000000-0000-4000-8000-00000000aa01", "codex", "m", "openai"), true],
    [
      "providerless",
      withModel(
        withSteps(foreign("text-turn.atif.jsonl"), () => []),
        "m",
      ),
      false,
    ],
  ];
  await withHome(async (home) => {
    for (const [name, document, providerStands] of trimmed) {
      const paths = unsupportedFields(document.trajectory, WORKSPACE, document.blobs).map(
        (field) => field.path,
      );
      expect([name, paths]).toEqual([name, expect.arrayContaining(["agent.model.name"])]);
      // runCase reads the written file back: heldTrajectory holds the model name absent there, key by key, so the
      // record gone whole is held here: the reader gives no model, never an empty record (gaps/codex.md: a model
      // record none of whose keys has a field goes whole).
      const back = await runCase(join(home, name), document);
      if (!providerStands) {
        expect([name, rootTrajectory(back.trajectory).trajectory.agent.model]).toEqual([
          name,
          undefined,
        ]);
      }
    }
  });
});

// A retained record the reader never wrote is read as none before anything is placed: an output record of no
// shape on an action neither throws in the placement nor moves the step by its ordinal, so the model line is
// judged on the records that survive and the reduced document still names its model.
test("a retained output record of no shape is refused whole and read as none: the step keeps its place in its turn, and the agent's model stands", async () => {
  const document = await readFixtureDocument("tool-calls.jsonl");
  const steps = stepsOf(document);
  const response = steps.findIndex((step) =>
    (step.actions ?? []).some((action) => action.output !== undefined),
  );
  const alone = withSteps(document, () => [uncounted(steps[response] as Step)]);
  const moved = replacing(alone, 0, (step) =>
    updateInUnsafe(
      step,
      ["actions", 0, "extensions", VERBATIM_EXTENSION_NAMESPACE, "output"],
      (output: { readonly line?: JsonObject } | undefined) => ({
        line: { ...output?.line, ordinal: 2 },
        item: { type: "message", role: "user", id: "msg_moved", content: [] },
      }),
    ),
  );
  const paths = unsupportedFields(moved.trajectory, WORKSPACE, moved.blobs).map(
    (field) => field.path,
  );

  expect(paths.filter((path) => path.startsWith("steps[0].actions[0].extensions"))).toHaveLength(1);
  expect(paths.filter((path) => pathUnder(path, "agent.model"))).toEqual([]);
  await withHome(async (home) => {
    await runCase(home, moved);
  });
});

// The plan binds a text to a kept element by its content and its place, not by identity, so a drop re-pairs the
// rest: the walk takes the parts that read back as the base part until none is left, and names them on the one
// pass. Two texts of one base text over an input_text and an output_text, the first reading back as the base
// part: unmarked both, the second alone takes the input_text and does too, so the content goes whole; the second
// marked, it takes the input_text and its mark is one the reader derives, so it stands as the base part; on a
// harness step keeping a user-role message the harness wrote, with both texts gone the step reads back as the
// person's and goes whole.
const REPEATED_BASE: readonly (readonly [
  name: string,
  from: number,
  role: string,
  secondMarked: boolean,
  refused: readonly string[],
])[] = [
  [
    "two unmarked texts on a developer message: the content goes whole",
    0,
    "developer",
    false,
    ["steps[0].content"],
  ],
  [
    "the second marked on a developer message: the first alone goes",
    0,
    "developer",
    true,
    ["steps[0].content[0]"],
  ],
  [
    "two unmarked texts on a user-role harness message: the step goes whole",
    2,
    "user",
    false,
    ["steps[2]"],
  ],
];

test.each(REPEATED_BASE)(
  "the base text over an input_text and an output_text, %s, on the one pass",
  async (_name, from, role, secondMarked, refused) => {
    const document = await readFixtureDocument("text-turn.jsonl");
    const base = baseTextOf(rootTrajectory(document.trajectory)) ?? "";
    const mark: JsonObject = secondMarked ? { injected: { kind: "base_instructions" } } : {};
    const step = keeping(
      document,
      from,
      "system",
      role,
      [
        { type: "input_text", text: base },
        { type: "output_text", text: base },
      ],
      [
        { type: "text", text: base, extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { item: 0 } } },
        {
          type: "text",
          text: base,
          extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { item: 0, ...mark } },
        },
      ],
    );
    await withHome(async (home) => {
      await runCase(
        home,
        replacing(document, from, () => step),
        refused,
      );
    });
  },
);

// A reasoning part holds a record under verbatim's namespace alone, as every holder does: another namespace on
// it is refused by its path.
test("a namespace beside verbatim's on a reasoning part is refused by its path", async () => {
  const document = await readFixtureDocument("reasoning-and-custom-tool.jsonl");
  const response = stepsOf(document).findIndex((step) =>
    (step.content ?? []).some((part) => part.type === "reasoning"),
  );
  const edited = replacing(document, response, (step) => ({
    ...step,
    content: (step.content ?? []).map((part) =>
      part.type === "reasoning"
        ? { ...part, extensions: { ...part.extensions, "com.example.other": { note: 1 } } }
        : part,
    ),
  }));
  await withHome(async (home) => {
    await runCase(home, edited, [`steps[${response}].content[0].extensions["com.example.other"]`]);
  });
});

// The reader numbers a step's items by their place in the file, which is the plan's order, so a part's index is
// the position of the item the plan writes it into; the first misplaced index alone goes and the plan is read
// again, since the part then joins another run, until it settles. A clone of the first text appended, naming
// message 0 again: the plan writes message 2 second and the clone into the empty message after it, so the second
// text's index goes first; without it the texts join message 0, where the clone's index stands, and message 2,
// which no part names any more, goes by its path; the key on it goes with it.
test("a cloned text naming the first message again: the misplaced index goes, the message no part names goes by its path, on the one pass", async () => {
  const document = await readFixtureDocument("two-messages.jsonl");
  const response = stepsOf(document).findIndex(
    (step) => step.source === "agent" && (step.content ?? []).length === 2,
  );
  const edited = replacing(document, response, (step) => {
    const record = extensionOf<StepExtension>(step);
    if (record === undefined) throw new Error("no record");

    return {
      ...step,
      content: [...(step.content ?? []), structuredClone((step.content ?? [])[0] as ContentPart)],
      extensions: {
        [VERBATIM_EXTENSION_NAMESPACE]: {
          ...record,
          items: setInUnsafe(record.items, [2, "item", "note"], "kept"),
        } as unknown as JsonObject,
      },
    };
  });
  await withHome(async (home) => {
    await runCase(home, edited, [
      `steps[${response}].content[1].extensions`,
      `steps[${response}].extensions["${VERBATIM_EXTENSION_NAMESPACE}"].items[2]`,
    ]);
  });
});

// A response whose every part goes writes its kept message empty, rendered anew; the kept item's keys ride on it
// as on every item rendered anew, so nothing beside the content is named, on the one pass.
test("a response whose one part goes keeps its message's keys: the content alone is named, and the key reads back", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  const response = stepsOf(document).findIndex((step) => step.source === "agent");
  const withNote = replacing(document, response, (step) => {
    const record = extensionOf<StepExtension>(step);
    if (record === undefined) throw new Error("no record");

    return {
      ...step,
      extensions: {
        [VERBATIM_EXTENSION_NAMESPACE]: {
          ...record,
          items: record.items.map((kept) => ({
            ...kept,
            item: { ...kept.item, note: "kept" },
          })),
        } as unknown as JsonObject,
      },
    };
  });
  const dataOnly = replacing(withNote, response, (step) => ({
    ...step,
    content: [{ type: "data", data: {} }],
  }));
  const emptied = replacing(withNote, response, (step) => omit(step, ["content"]));
  await withHome(async (home) => {
    await runCase(join(home, "data"), dataOnly, [`steps[${response}].content`]);
    await runCase(join(home, "emptied"), emptied, []);
    const written = await writeInto(join(home, "again"), emptied);
    const back = await read(written.path);
    const item = extensionOf<StepExtension>(stepsOf(back)[response] as Step)?.items[0]?.item;

    expect(item?.note).toBe("kept");
  });
});

// A nonempty kept message no surviving part names has no item to go back as: the writer writes none, so it goes
// by its path (the last kept item, so no index after it shifts).
test("a kept message no part names goes by its path", async () => {
  const document = await readFixtureDocument("two-messages.jsonl");
  const response = stepsOf(document).findIndex(
    (step) => step.source === "agent" && (step.content ?? []).length === 2,
  );
  const edited = replacing(document, response, (step) => {
    const record = extensionOf<StepExtension>(step);
    if (record === undefined) throw new Error("no record");

    return {
      ...step,
      content: (step.content ?? []).slice(0, 1),
      extensions: {
        [VERBATIM_EXTENSION_NAMESPACE]: {
          ...record,
          items: setInUnsafe(record.items, [2, "item", "extra"], 1),
        } as unknown as JsonObject,
      },
    };
  });
  await withHome(async (home) => {
    await runCase(home, edited, [
      `steps[${response}].extensions["${VERBATIM_EXTENSION_NAMESPACE}"].items[2]`,
    ]);
  });
});

// The two texts of a response reversed: the plan writes the empty kept message first, then the messages in the
// parts' order, so neither index is the position the reader gives back; the first by position, the second text's,
// goes alone, and without it both texts join message 0, where the first text's index stands; message 2 goes by
// its path.
test("a response's texts reversed: the first misplaced index goes, and the message left unnamed goes by its path", async () => {
  const document = await readFixtureDocument("two-messages.jsonl");
  const response = stepsOf(document).findIndex(
    (step) => step.source === "agent" && (step.content ?? []).length === 2,
  );
  const reversed = replacing(document, response, (step) => ({
    ...step,
    content: [...(step.content ?? [])].reverse(),
  }));
  await withHome(async (home) => {
    await runCase(home, reversed, [
      `steps[${response}].content[0].extensions`,
      `steps[${response}].extensions["${VERBATIM_EXTENSION_NAMESPACE}"].items[2]`,
    ]);
  });
});

// A kept turn context no item follows goes with the empty turn (the plan's): the line goes by its own path, every
// key of it.
test("a kept turn context the plan removes is refused by its line's path", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  const kept = keptRecordIndex(document.trajectory);
  const rollout = document.trajectory.extensions[kept]?.extension.data.rollout as
    | JsonObject
    | undefined;
  const lines = Array.isArray(rollout?.lines) ? (rollout.lines as JsonObject[]) : [];
  const turn = lines.find((line) => line.type === "turn_context");
  if (turn === undefined) throw new Error("no turn context");

  const [edited, path] = withLine(document, { ...turn, ordinal: 99 });
  await withHome(async (home) => {
    await runCase(home, edited, [path]);
  });
});

// A part's index names the kept item the plan writes the part into, at the position the plan gives it: one
// naming a kept item of another kind (a reasoning item) is not that item, though the plan's message may sit at
// the very position, so it goes on the one pass, with the kept item no part names; else the item's drop would
// shift the next kept item under the index and name it on a second pass.
test("a text naming a kept reasoning item at the position of the message the plan writes it into: the index and the unnamed item go on the one pass", async () => {
  const document = await readFixtureDocument("two-messages.jsonl");
  const response = stepsOf(document).findIndex(
    (step) => step.source === "agent" && (step.content ?? []).length === 2,
  );
  const edited = replacing(document, response, (step) => {
    const record = extensionOf<StepExtension>(step);
    const [first, empty] = record?.items ?? [];
    if (first === undefined || empty === undefined) throw new Error("no kept items");

    return {
      ...step,
      content: [
        { type: "reasoning", reasoning: { text: "Thinking." } },
        {
          type: "text",
          text: "First part.",
          extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { item: 1 } },
        },
      ],
      extensions: {
        [VERBATIM_EXTENSION_NAMESPACE]: {
          ...record,
          items: [
            first,
            { line: empty.line, item: { type: "reasoning", id: "rs_e", summary: [] } },
            { ...empty, line: { ...empty.line, ordinal: empty.line.ordinal + 1 } },
          ],
        } as unknown as JsonObject,
      },
    };
  });
  await withHome(async (home) => {
    await runCase(home, edited, [
      `steps[${response}].content[1].extensions`,
      `steps[${response}].extensions["${VERBATIM_EXTENSION_NAMESPACE}"].items[1]`,
    ]);
  });
});

// The plan is read again without the kept turn contexts it removes, so the placement the walk judges is the one
// the reduced document gets. The sole turn context moved past every item is removed, and with the file then
// keeping no turn context the kept user step opens a fresh turn, which carries the model: the line alone goes,
// and the reduced document writes.
test("the sole kept turn context moved past every item goes alone: the user step opens a fresh turn, and the model stands", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  const response = stepsOf(document).findIndex((step) => step.source === "agent");
  const kept = keptRecordIndex(document.trajectory);
  const rollout = document.trajectory.extensions[kept]?.extension.data.rollout as
    | JsonObject
    | undefined;
  const lines = Array.isArray(rollout?.lines) ? (rollout.lines as JsonObject[]) : [];
  const turn = lines.find((line) => line.type === "turn_context");
  if (turn === undefined) throw new Error("no turn context");

  const edited = withLineMoved(
    withSteps(document, (steps) => steps.filter((_step, i) => i !== response)),
    Number(turn.ordinal),
    99,
  );
  const movedAt = lines.length - 1;
  await withHome(async (home) => {
    await runCase(home, edited, [`extensions[${kept}].extension.data.rollout.lines[${movedAt}]`]);
  });
});

// The same reading settles a usage line the drop of an empty turn would move a fresh step past: the response
// uncounted and a fresh user step appended, a turn context copied after every kept line and the response's usage
// line after that, the copied turn goes as empty, and without it the fresh user step lands after the usage line,
// which then attaches to the uncounted response: both go on the one pass.
test("an empty turn copy and the usage line a fresh step would otherwise shield go together on the one pass", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  const response = stepsOf(document).findIndex((step) => step.source === "agent");
  const kept = keptRecordIndex(document.trajectory);
  const rollout = document.trajectory.extensions[kept]?.extension.data.rollout as
    | JsonObject
    | undefined;
  const lines = Array.isArray(rollout?.lines) ? (rollout.lines as JsonObject[]) : [];
  const turn = lines.find((line) => line.type === "turn_context");
  if (turn === undefined) throw new Error("no turn context");

  const uncountedResponse = replacing(document, response, (step) => {
    const bare = uncounted(step);

    return { ...bare, end_time: bare.start_time };
  });
  const appended = withSteps(uncountedResponse, (steps) => [
    ...steps,
    { source: "user", content: [{ type: "text", text: "And then?" }] },
  ]);
  const [withTurn, turnAt] = withLine(appended, { ...turn, ordinal: 13 });
  const [edited, usageAt] = withLine(withTurn, usageLineOf(document, response, { ordinal: 14 }));
  await withHome(async (home) => {
    await runCase(home, edited, [turnAt, usageAt]);
  });
});

// A kept usage record no turn context precedes in the plan has no turn to carry its ids (the writer settles a
// record's turn ids from the turn active at its place), so it goes by its path. The first turn's steps alone
// kept, a fresh response appended, and a usage line past every kept ordinal: both kept turns go as empty, the
// fresh response opens its turn after the line (the first turn's tail runs to it), and the line goes; the
// reduced document writes with the fresh turn standing.
test("a kept usage line no turn context precedes in the plan goes by its path, with the empty turns, on the one pass", async () => {
  const document = await readFixtureDocument("second-turn.jsonl");
  const second = stepsOf(document).findLastIndex((step) => step.source === "agent");
  const kept = keptRecordIndex(document.trajectory);
  const blocks = withSteps(document, (steps) => steps.slice(0, 1));
  const turns = (own: SessionDocument) => {
    const rollout = own.trajectory.extensions[kept]?.extension.data.rollout as
      | JsonObject
      | undefined;
    const lines = Array.isArray(rollout?.lines) ? (rollout.lines as JsonObject[]) : [];

    return lines.flatMap((line, j) =>
      line.type === "turn_context"
        ? [`extensions[${kept}].extension.data.rollout.lines[${j}]`]
        : [],
    );
  };
  const [withResponse, responseUsageAt] = withLine(
    withSteps(blocks, (steps) => [
      ...steps,
      { source: "agent", content: [{ type: "text", text: "Fresh." }] },
    ]),
    usageLineOf(document, second),
  );
  const [alone, aloneUsageAt] = withLine(blocks, usageLineOf(document, second));
  await withHome(async (home) => {
    await runCase(join(home, "response"), withResponse, [...turns(withResponse), responseUsageAt]);
    // Without any step to open a turn, no turn context is written, and the agent's model name goes with it; the
    // provider stands, session_meta carrying it, so the kept record's model_provider stands with it.
    await runCase(join(home, "alone"), alone, [...turns(alone), aloneUsageAt, "agent.model.name"]);
  });
});

// The fixed point refuses the smallest set: the first misplaced index goes, the plan is read again, and only what
// is still misplaced follows. Three kept messages a, b, c and texts indexed [0, 1, 0, 2]: the second index 0
// (a copy of a's text) names a message another run took, so the plan writes it into c's place and c's text past
// it; that index alone goes, and with it gone c's text keeps c, nothing else named.
test("a repeated index among three kept messages: the repeat alone goes, and the later message keeps its identity", async () => {
  const document = await readFixtureDocument("two-messages.jsonl");
  const response = stepsOf(document).findIndex(
    (step) => step.source === "agent" && (step.content ?? []).length === 2,
  );
  // The repeat as a copy, and as the same part object placed twice: the walk judges by position, never identity.
  const repeated = (again: (part: ContentPart) => ContentPart) =>
    replacing(document, response, (step) => {
      const record = extensionOf<StepExtension>(step);
      const [a, b, c] = record?.items ?? [];
      const [first, second] = step.content ?? [];
      if (a === undefined || b === undefined || c === undefined) throw new Error("no kept items");
      if (first === undefined || second === undefined) throw new Error("no parts");

      return {
        ...step,
        content: [
          first,
          {
            type: "text",
            text: "Middle.",
            extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { item: 1 } },
          },
          again(first),
          second,
        ],
        extensions: {
          [VERBATIM_EXTENSION_NAMESPACE]: {
            ...record,
            items: [
              a,
              { ...b, item: { ...b.item, content: [{ type: "output_text", text: "Middle." }] } },
              c,
            ],
          } as unknown as JsonObject,
        },
      };
    });
  await withHome(async (home) => {
    const expected = [`steps[${response}].content[2].extensions`];
    await runCase(join(home, "cloned"), repeated(structuredClone), expected);
    await runCase(
      join(home, "reused"),
      repeated((part) => part),
      expected,
    );
  });
});

// A kept custom_tool_call behind a kept item the drops leave unexpressed is shifted: its record goes and the call
// renders as a fresh function_call, which carries its arguments whole, so the custom rules (the input alone; a
// call with no input going whole with its marker) are judged after the assignments settle, not before: with the
// reasoning part gone, the call's record goes, the step's record with it (no kept item is named any more), and
// the step's start, the reasoning line's, sits on no line left; the extra argument stands, input or none.
test("a shifted custom call keeps its arguments: the custom rules are judged after the assignments settle, on the one pass", async () => {
  const document = await readFixtureDocument("reasoning-and-custom-tool.jsonl");
  const response = stepsOf(document).findIndex((step) => step.actions !== undefined);
  const input = stepsOf(document)[response]?.actions?.[0]?.arguments?.input;
  if (typeof input !== "string") throw new Error("no custom input");

  const shifted = (args: JsonObject) =>
    replacing(document, response, (step) => ({
      ...setInUnsafe(step, ["actions", 0, "arguments"], args),
      content: (step.content ?? []).filter((part) => part.type !== "reasoning"),
    }));
  const expected = [
    `steps[${response}].actions[0].extensions`,
    `steps[${response}].extensions`,
    `steps[${response}].start_time`,
  ];
  await withHome(async (home) => {
    await runCase(join(home, "extra"), shifted({ input, extra: 1 }), expected);
    await runCase(join(home, "no-input"), shifted({ extra: 1 }), expected);
  });
});

// The apart rule (GAPS `responses-apart`) is judged on the calls the records' settlement leaves: the same shifted
// custom call on a response with no metrics, model, or usage record would read as a call the custom rules take,
// and the response as one the store could not tell from the next, were the apart rule read before the shift; the
// shift restores the call as a fresh function_call, its output tells the responses apart, and the response stands
// less the call's record, its own record, and its start. Control: with the call's output gone too, nothing tells
// the two responses apart, and the response goes whole.
test("an uncounted response whose retained custom call the shift restores stands, its output telling it from the next response; with that output gone it goes whole", async () => {
  const document = await readFixtureDocument("reasoning-and-custom-tool.jsonl");
  const response = stepsOf(document).findIndex((step) => step.actions !== undefined);
  const restored = replacing(document, response, (step) => ({
    ...setInUnsafe(uncounted(step), ["actions", 0, "arguments"], { extra: 1 }),
    content: (step.content ?? []).filter((part) => part.type !== "reasoning"),
  }));
  const unanswered = replacing(restored, response, (step) => ({
    ...step,
    actions: (step.actions ?? []).map((action) => omit(action, ["output", "end_time"])),
  }));
  await withHome(async (home) => {
    await runCase(join(home, "restored"), restored, [
      `steps[${response}].actions[0].extensions`,
      `steps[${response}].extensions`,
      `steps[${response}].start_time`,
    ]);
    await runCase(join(home, "unanswered"), unanswered, [`steps[${response}]`]);
  });
});

// The record drops run to their fixed point before the apart rule: kept [custom A, custom B, reasoning, function
// C], the reasoning part gone, A and B without input (the custom rules take both), B alone answered. The first
// reading shifts C past the reasoning item; only the next, with A gone, shifts B past A's item and renders it
// anew with its output, which tells the response from the next. Judged between the two readings, the response
// went whole. Control: B unanswered too, and the response goes whole.
test("a response whose answered custom call shifts on the second reading stands: the record drops settle before the apart rule", async () => {
  const document = await readFixtureDocument("reasoning-and-custom-tool.jsonl");
  const response = stepsOf(document).findIndex((step) => step.actions !== undefined);
  const step = stepsOf(document)[response];
  const record = extensionOf<StepExtension>(step as Step);
  const [reasoning, customA] = record?.items ?? [];
  const [, markerA] = step?.content ?? [];
  const [callA] = step?.actions ?? [];
  if (
    step === undefined ||
    record === undefined ||
    reasoning === undefined ||
    customA === undefined ||
    markerA === undefined ||
    callA === undefined
  )
    throw new Error("no custom call");

  const customB = {
    line: { timestamp: "2026-03-04T11:00:01.150Z", ordinal: 8 },
    item: { ...customA.item, id: "ctc_0002", call_id: "call_b", input: "patch b" },
  };
  const functionC = {
    line: { timestamp: "2026-03-04T11:00:01.250Z", ordinal: 10 },
    item: {
      type: "function_call",
      status: "completed",
      id: "fc_0009",
      name: "example_tool",
      arguments: '{"q":1}',
      call_id: "call_c",
    },
  };
  const unanswered = omit(callA, ["output", "end_time"]);
  const call = (
    action_id: string,
    name: string,
    item: number,
    output?: Action["output"],
  ): Action => ({
    ...unanswered,
    action_id,
    name,
    arguments: { extra: 1 },
    ...(output === undefined ? {} : { output, end_time: "2026-03-04T11:00:01.300Z" }),
    extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { item } },
  });
  const built = (answered: Action["output"] | undefined) =>
    replacing(document, response, () =>
      uncounted({
        ...step,
        content: [
          markerA,
          { type: "action", action_id: "call_b" },
          { type: "action", action_id: "call_c" },
        ],
        actions: [
          call("call_1", "apply_patch", 0),
          call("call_b", "apply_patch", 1, answered),
          call("call_c", "example_tool", 3),
        ],
        extensions: {
          [VERBATIM_EXTENSION_NAMESPACE]: {
            ...record,
            items: [customA, customB, reasoning, functionC],
          } as unknown as JsonObject,
        },
      }),
    );
  const at = `steps[${response}]`;
  await withHome(async (home) => {
    await runCase(join(home, "restored"), built([{ type: "text", text: "Done." }]), [
      `${at}.content[0]`,
      `${at}.actions[0]`,
      `${at}.actions[1].extensions`,
      `${at}.actions[2].extensions`,
      `${at}.extensions`,
      `${at}.start_time`,
    ]);
    await runCase(join(home, "unanswered"), built(undefined), [at]);
  });
});

// The shifts' refusals come in the order the readings found them, which a later action can lead. Kept [reasoning,
// call A, reasoning, call B], the reasoning part behind a fresh text, A naming item 1 and B item 3.
//
// The first reading finds no part for the second reasoning item: B shifts. The misplaced reasoning index goes, the
// next reading finds none for the first item: A shifts, after B. Pinned here since differential.ts sorts paths.
test("a call shifted on a later reading is refused after one shifted on an earlier reading, whatever their indices", async () => {
  const document = await readFixtureDocument("reasoning-and-custom-tool.jsonl");
  const response = stepsOf(document).findIndex((step) => step.actions !== undefined);
  const step = stepsOf(document)[response];
  const record = extensionOf<StepExtension>(step as Step);
  const [reasoning] = record?.items ?? [];
  const [reasoningPart] = step?.content ?? [];
  const [callA] = step?.actions ?? [];
  if (
    step === undefined ||
    record === undefined ||
    reasoning === undefined ||
    reasoningPart === undefined ||
    callA === undefined
  )
    throw new Error("no reasoning call");

  const functionCall = (ordinal: number, timestamp: string, id: string, call_id: string) => ({
    line: { timestamp, ordinal },
    item: {
      type: "function_call",
      status: "completed",
      id,
      name: "example_tool",
      arguments: '{"q":1}',
      call_id,
    },
  });
  const later = {
    line: { timestamp: "2026-03-04T11:00:01.200Z", ordinal: 9 },
    item: { ...reasoning.item, id: "rs_0002" },
  };
  const usage = { ...record.usage, line: { timestamp: "2026-03-04T11:00:01.400Z", ordinal: 11 } };
  const bare = omit(callA, ["output", "end_time"]);
  const call = (action_id: string, item: number): Action => ({
    ...bare,
    action_id,
    name: "example_tool",
    arguments: { q: 1 },
    extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { item } },
  });
  const built = replacing(document, response, () => ({
    ...step,
    content: [{ type: "text", text: "Fresh." }, reasoningPart],
    actions: [call("call_a", 1), call("call_b", 3)],
    extensions: {
      [VERBATIM_EXTENSION_NAMESPACE]: {
        ...record,
        usage,
        items: [
          reasoning,
          functionCall(8, "2026-03-04T11:00:01.100Z", "fc_a", "call_a"),
          later,
          functionCall(10, "2026-03-04T11:00:01.300Z", "fc_b", "call_b"),
        ],
      } as unknown as JsonObject,
    },
  }));
  const at = `steps[${response}]`;
  expect(unsupportedFields(built.trajectory, WORKSPACE, built.blobs)).toEqual([
    { path: `${at}.actions[1].extensions["${VERBATIM_EXTENSION_NAMESPACE}"]`, why: ITEM_SHIFT },
    { path: `${at}.actions[0].extensions["${VERBATIM_EXTENSION_NAMESPACE}"]`, why: ITEM_SHIFT },
    {
      path: `${at}.content[1].extensions["${VERBATIM_EXTENSION_NAMESPACE}"].item`,
      why: ITEM_INDEX,
    },
    { path: `${at}.extensions["${VERBATIM_EXTENSION_NAMESPACE}"]`, why: UNEXPRESSED_ITEM },
  ]);
});

// A kept step a line before it reached is displaced: one whose kept item shares its ordinal with the kept step
// before it, or sits at ordinal 0 behind a fresh step, is placed by the cursor, after the turn the plan opens for
// it, so its usage record carries the turn's ids, the steps read back in their order, and nothing is refused.
test("a kept step whose first kept line a step before it reached is placed by the cursor: nothing is refused", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  const steps = stepsOf(document);
  const response = steps.findIndex((step) => step.source === "agent");
  const [first] = steps;
  const agent = steps[response];
  const firstAt = extensionOf<StepExtension>(first as Step)?.items[0]?.line.ordinal;
  if (first === undefined || agent === undefined || firstAt === undefined)
    throw new Error("no kept steps");

  const shared = withLines(
    withSteps(document, () => [first, withOrdinals(agent, { 0: firstAt }, 10)]),
    [],
  );
  const behindFresh = withLines(
    withSteps(document, () => [
      { source: "user", content: [{ type: "text", text: "Fresh." }] },
      withOrdinals(agent, { 0: 0 }, 1),
    ]),
    [],
  );
  await withHome(async (home) => {
    await runCase(join(home, "shared"), shared, []);
    await runCase(join(home, "behind-fresh"), behindFresh, []);
  });
});

// The shift is a fixed point over the custom rules: a call the custom rules alone took stands for the first
// reading, so that it can shift and render anew; once none shifts so, the calls past the item of a call they took
// shift too. On the reasoning fixture's response: kept [reasoning, custom call_a without input, function_call
// call_b]; kept [custom call_a without input, custom call_b with input and an extra argument]; the same with
// call_b inputless. Call_a goes whole with its marker, call_b's record goes and the call renders anew, its
// arguments whole; the kept items no call names any more go by their paths, the record whole when none is named.
test("the calls past a custom call the custom rules took shift once those rules settle, on the one pass", async () => {
  const document = await readFixtureDocument("reasoning-and-custom-tool.jsonl");
  const response = stepsOf(document).findIndex((step) => step.actions !== undefined);
  const step = stepsOf(document)[response];
  const record = extensionOf<StepExtension>(step as Step);
  const [reasoning, customA] = record?.items ?? [];
  const [reasoningPart, markerA] = step?.content ?? [];
  const [callA] = step?.actions ?? [];
  const output = extensionOf<ActionExtension>(callA as Action)?.output;
  if (
    step === undefined ||
    record === undefined ||
    reasoning === undefined ||
    customA === undefined ||
    reasoningPart === undefined ||
    markerA === undefined ||
    callA === undefined ||
    output === undefined
  )
    throw new Error("no custom call");

  const lineB = { timestamp: "2026-03-04T11:00:01.150Z", ordinal: 8 };
  const functionB = {
    type: "function_call",
    status: "completed",
    id: "fc_0009",
    name: "example_tool",
    arguments: '{"q":1}',
    call_id: "call_b",
  };
  const customB = {
    type: "custom_tool_call",
    status: "completed",
    id: "ctc_0002",
    call_id: "call_b",
    name: "apply_patch",
    input: "patch b",
  };
  // Call_a without its input, its output line moved past call_b's line; call_b retained from item `item`.
  const inputless = (item: number): Action => ({
    ...callA,
    arguments: { extra: 1 },
    extensions: {
      [VERBATIM_EXTENSION_NAMESPACE]: {
        item,
        output: { ...output, line: { ...output.line, ordinal: 10 } },
      } as unknown as JsonObject,
    },
  });
  const callB = (item: number, args: JsonObject): Action => ({
    action_id: "call_b",
    name: "example_tool",
    arguments: args,
    start_time: lineB.timestamp,
    extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { item } },
  });
  const markerB: ContentPart = { type: "action", action_id: "call_b" };
  const built = (items: unknown[], content: ContentPart[], actions: Action[]) =>
    replacing(document, response, () =>
      withOrdinals(
        {
          ...step,
          content,
          actions,
          extensions: {
            [VERBATIM_EXTENSION_NAMESPACE]: { ...record, items } as unknown as JsonObject,
          },
        },
        {},
        9,
      ),
    );
  const at = `steps[${response}]`;
  const shiftedB = `${at}.actions[1].extensions`;
  const withReasoning = built(
    [reasoning, customA, { line: lineB, item: functionB }],
    [reasoningPart, markerA, markerB],
    [inputless(1), callB(2, { q: 1 })],
  );
  const twoCustom = (args: JsonObject) =>
    built(
      [customA, { line: lineB, item: customB }],
      [markerA, markerB],
      [inputless(0), callB(1, args)],
    );
  await withHome(async (home) => {
    await runCase(join(home, "function"), withReasoning, [
      `${at}.content[1]`,
      `${at}.actions[0]`,
      shiftedB,
      `${at}.extensions["${VERBATIM_EXTENSION_NAMESPACE}"].items[1]`,
      `${at}.extensions["${VERBATIM_EXTENSION_NAMESPACE}"].items[2]`,
    ]);
    const whole = [
      `${at}.content[0]`,
      `${at}.actions[0]`,
      shiftedB,
      `${at}.extensions`,
      `${at}.start_time`,
    ];
    await runCase(join(home, "input"), twoCustom({ input: "patch b", extra: 1 }), whole);
    await runCase(join(home, "inputless"), twoCustom({ extra: 1 }), whole);
  });
});

// The same fixed point on the tool-calls fixture: the first retained call and its output made a custom call and
// its output (the recorded arguments as the input), the ATIF arguments left as they are (no input), so the custom
// rules take the call with its marker; the later retained call's index then names an item past one no call
// names, and its record goes on the one pass, the call rendered anew.
test("a later retained call behind a custom call the custom rules took shifts on the one pass", async () => {
  const document = await readFixtureDocument("tool-calls.jsonl");
  const response = stepsOf(document).findIndex((step) => step.actions?.[0]?.action_id === "call_3");
  const edited = replacing(document, response, (step) => {
    const record = extensionOf<StepExtension>(step);
    const [first, ...rest] = record?.items ?? [];
    const [callA, ...others] = step.actions ?? [];
    const own = callA === undefined ? undefined : extensionOf<ActionExtension>(callA);
    if (
      record === undefined ||
      first === undefined ||
      callA === undefined ||
      own?.output === undefined
    )
      throw new Error("no retained call");

    const { arguments: recorded, ...item } = first.item as unknown as JsonObject;
    const outputItem = omit(own.output.item as unknown as JsonObject, ["id"]);

    return {
      ...step,
      actions: [
        {
          ...callA,
          extensions: {
            [VERBATIM_EXTENSION_NAMESPACE]: {
              ...own,
              output: {
                ...own.output,
                item: { ...outputItem, type: "custom_tool_call_output" },
              },
            } as unknown as JsonObject,
          },
        },
        ...others,
      ],
      extensions: {
        [VERBATIM_EXTENSION_NAMESPACE]: {
          ...record,
          items: [
            { ...first, item: { ...item, type: "custom_tool_call", input: recorded } },
            ...rest,
          ],
        } as unknown as JsonObject,
      },
    };
  });
  const at = `steps[${response}]`;
  await withHome(async (home) => {
    await runCase(home, edited, [
      `${at}.content[0]`,
      `${at}.actions[0]`,
      `${at}.actions[1].extensions`,
      `${at}.extensions`,
      `${at}.start_time`,
    ]);
  });
});

// A counted kept step the cursor passed (an earlier step's kept lines reach past its own, so the cursor moved
// beyond its first kept line) is placed by the cursor like a displaced one, after the turn the plan opens for it:
// the turn precedes its lines whatever the cursor did, its usage record carries the turn's ids, nothing is refused.
test("a counted kept step the cursor passed is placed after the turn the plan opens for it", async () => {
  const document = await readFixtureDocument("reasoning-and-custom-tool.jsonl");
  const steps = stepsOf(document);
  const user = steps.findIndex((step) => step.source === "user");
  const first = steps.findIndex((step) => step.actions !== undefined);
  const edited = withLines(
    withSteps(document, (all) =>
      all.flatMap((step, index) => {
        if (index === user) return [];
        if (index !== first) return [step];

        return [withOrdinals(omit(uncounted(step), ["model"]), { 0: 12 })];
      }),
    ),
    [],
  );
  await withHome(async (home) => {
    await runCase(home, edited, []);
  });
});

// One judgment per holder through the shift: three retained calls, custom a, function b, custom c at items 0, 1,
// 2, the markers ordered [a, c, b], a and c without input. The custom rules take a; b and c then shift, c
// renders anew, and b's marker now sits after c's, so b goes whole for its marker's order: the call whole alone,
// its shifted record folded under it, never named beside it.
test("a shifted call that then goes whole for its marker's order is named whole alone, on the one pass", async () => {
  const document = await readFixtureDocument("reasoning-and-custom-tool.jsonl");
  const response = stepsOf(document).findIndex((step) => step.actions !== undefined);
  const step = stepsOf(document)[response];
  const record = extensionOf<StepExtension>(step as Step);
  const custom = record?.items[1];
  const [, markerA] = step?.content ?? [];
  const [callA] = step?.actions ?? [];
  const output = extensionOf<ActionExtension>(callA as Action)?.output;
  if (
    step === undefined ||
    record === undefined ||
    custom === undefined ||
    markerA === undefined ||
    callA === undefined ||
    output === undefined
  )
    throw new Error("no custom call");

  const keptAt = (ordinal: number, item: JsonObject) => ({
    line: { timestamp: `2026-03-04T11:00:01.${100 + ordinal}Z`, ordinal },
    item,
  });
  const retained = (
    id: string,
    name: string,
    item: number,
    args: JsonObject,
    start: string,
  ): Action => ({
    action_id: id,
    name,
    arguments: args,
    start_time: start,
    extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { item } },
  });
  const edited = replacing(document, response, () =>
    withOrdinals(
      {
        ...step,
        content: [
          markerA,
          { type: "action", action_id: "call_c" },
          { type: "action", action_id: "call_b" },
        ],
        actions: [
          {
            ...callA,
            arguments: { extra: 1 },
            extensions: {
              [VERBATIM_EXTENSION_NAMESPACE]: {
                item: 0,
                output: { ...output, line: { ...output.line, ordinal: 11 } },
              } as unknown as JsonObject,
            },
          },
          retained("call_b", "example_tool", 1, { q: 1 }, "2026-03-04T11:00:01.108Z"),
          retained("call_c", "apply_patch", 2, { extra: 1 }, "2026-03-04T11:00:01.109Z"),
        ],
        extensions: {
          [VERBATIM_EXTENSION_NAMESPACE]: {
            ...record,
            items: [
              custom,
              keptAt(8, {
                type: "function_call",
                status: "completed",
                id: "fc_0009",
                name: "example_tool",
                arguments: '{"q":1}',
                call_id: "call_b",
              }),
              keptAt(9, {
                type: "custom_tool_call",
                status: "completed",
                id: "ctc_0003",
                call_id: "call_c",
                name: "apply_patch",
                input: "patch c",
              }),
            ],
          } as unknown as JsonObject,
        },
      },
      {},
      10,
    ),
  );
  const at = `steps[${response}]`;
  await withHome(async (home) => {
    await runCase(home, edited, [
      `${at}.content[0]`,
      `${at}.content[2]`,
      `${at}.actions[0]`,
      `${at}.actions[1]`,
      `${at}.actions[2].extensions`,
      `${at}.extensions`,
      `${at}.start_time`,
    ]);
  });
});

// Marks are judged by position, never by identity: one text part object carrying the AGENTS.md mark, placed
// twice on the model's step (whose texts derive no mark), is two mismarked parts, each named where it stands, both
// on the one pass.
test("a marked part object placed twice is judged at both positions on the one pass", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  const response = stepsOf(document).findIndex((step) => step.source === "agent");
  const marked: ContentPart = {
    type: "text",
    text: "Said.",
    extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { injected: { kind: "agents_md" } } },
  };
  const edited = replacing(document, response, (step) => ({ ...step, content: [marked, marked] }));
  await withHome(async (home) => {
    await runCase(home, edited, [
      `steps[${response}].content[0].extensions`,
      `steps[${response}].content[1].extensions`,
    ]);
  });
});

// The thread's start is the first candidate for the first line's time that stands, in the writer's order (a call's
// own time, the step's start, an end alone, a kept line's own, then the instant of the write): each candidate before
// it that fails goes by its own field, all in one pass, and a field that merely spells the same instant stands.
test("the start candidates before the one that stands go by their own fields in one pass: a call's start before the step's, a kept line's own before the write instant", async () => {
  const early = "1960-01-01T00:00:00Z";
  const firstStep = (step: Step): SessionDocument => ({
    blobs: new Map(),
    trajectory: {
      meta: { schema_version: "ATIF-v2.0", document_type: "trajectories" },
      sessions: [{ type: "session", session_id: "s", session: {} }],
      trajectories: [
        {
          type: "trajectory",
          trajectory_id: "00000000-0000-4000-8000-00000000000f",
          session_id: "s",
          trajectory: {
            agent: { name: "codex", model: { name: "example-model", provider: "verbatim" } },
          },
          steps: [step],
        },
      ],
      extensions: [],
    },
  });
  const calling = (times: Partial<Pick<Step, "start_time" | "end_time">>): Step => ({
    source: "agent",
    ...times,
    content: [{ type: "action", action_id: "call-1" }],
    actions: [
      {
        action_id: "call-1",
        name: "shell",
        arguments: { command: "true" },
        start_time: early,
        end_time: early,
        output: [{ type: "text", text: "" }],
      },
    ],
  });
  await withHome(async (home) => {
    // The call's own start names the file; the end spelling the same instant stands on the output line.
    await runCase(join(home, "twin-end"), firstStep(calling({ end_time: early })), [
      "steps[0].actions[0].start_time",
    ]);
    // The call's start and then the step's start would each name it, so both go at once.
    await runCase(
      join(home, "twin-start"),
      firstStep(calling({ start_time: early, end_time: early })),
      ["steps[0].actions[0].start_time", "steps[0].start_time"],
    );
    // The call is named at its place on the document given: a call before it that goes whole (no marker names
    // it) does not move the name.
    const unmarked = { action_id: "call-0", name: "shell", arguments: { command: "true" } };
    const shifted = calling({ end_time: early });
    await runCase(
      join(home, "shifted"),
      firstStep({ ...shifted, actions: [unmarked, ...(shifted.actions ?? [])] }),
      ["steps[0].actions[0]", "steps[0].actions[1].start_time"],
    );
  });

  // A kept line's own timestamp is one Codex stamped, or the record is no reading of its file and goes in the
  // record walk (its extensions whole, the record being their only member), its dependents with it; the start
  // then falls to the step's own times: on a one-line step an end spelling the same instant goes too. The fixture's
  // session record declares nothing the drops would move.
  const far = "9999-12-31T23:59:59-02:00";
  const textTurn = await readFixtureDocument("text-turn.jsonl");
  const [root] = textTurn.trajectory.trajectories;
  if (root === undefined) throw new Error("the fixture has no trajectory");
  const headerless: SessionDocument = {
    ...textTurn,
    trajectory: {
      ...textTurn.trajectory,
      trajectories: [{ ...root, trajectory: omit(root.trajectory, ["start_time"]) }],
    },
  };
  const keptFar = (step: Step): Step => {
    const own = extensionOf<StepExtension>(step);
    if (own === undefined) throw new Error("the fixture's first step keeps no record");

    return {
      ...omit(step, ["start_time", "end_time"]),
      extensions: {
        ...step.extensions,
        [VERBATIM_EXTENSION_NAMESPACE]: {
          ...own,
          items: setInUnsafe(own.items, [0, "line", "timestamp"], far),
        } as unknown as JsonObject,
      },
    };
  };
  await withHome(async (home) => {
    await runCase(join(home, "kept"), replacing(headerless, 0, keptFar), ["steps[0].extensions"]);
    await runCase(
      join(home, "kept-end"),
      replacing(headerless, 0, (step) => ({ ...keptFar(step), end_time: far })),
      ["steps[0].end_time", "steps[0].extensions"],
    );
  });

  // The record goes with what depends on it, in the one pass: a call's record naming an item of the gone record,
  // and, where a kept turn context held the step's line alone, the body the fresh step writes instead (a turn
  // context needing the model, the kept provider, the emptied kept line).
  const toolCalls = await readFixtureDocument("tool-calls.jsonl");
  const callStep = stepsOf(toolCalls).find((step) => (step.actions?.length ?? 0) > 0);
  if (callStep === undefined) throw new Error("the fixture has no call step");
  const keptEarly = (step: Step): Step => {
    const own = extensionOf<StepExtension>(step);
    if (own === undefined) throw new Error("the step keeps no record");

    return {
      ...omit(step, ["start_time", "end_time"]),
      actions: step.actions?.map((action) => omit(action, ["start_time"])),
      extensions: {
        ...step.extensions,
        [VERBATIM_EXTENSION_NAMESPACE]: {
          ...own,
          items: setInUnsafe(own.items, [0, "line", "timestamp"], early),
        } as unknown as JsonObject,
      },
    };
  };
  const [callRoot] = toolCalls.trajectory.trajectories;
  if (callRoot === undefined) throw new Error("the fixture has no trajectory");
  const recordless: SessionDocument = {
    ...toolCalls,
    trajectory: {
      ...toolCalls.trajectory,
      extensions: [],
      trajectories: [
        {
          ...callRoot,
          trajectory: omit(callRoot.trajectory, ["start_time"]),
          steps: [keptEarly(callStep)],
        },
      ],
    },
  };
  const inTurn: SessionDocument = {
    ...textTurn,
    trajectory: {
      ...textTurn.trajectory,
      trajectories: [
        {
          ...root,
          trajectory: omit(root.trajectory, ["start_time"]),
          steps: [keptFar(root.steps[0] as Step)],
        },
      ],
    },
  };
  // A leap second is a timestamp Codex could have stamped (the repository's parser reads it), so a kept line
  // carrying one stands; a second call's record naming the kept call item a first call's record fell from (its
  // output line unstamped) claims it unopposed, so the first record alone goes.
  const leap = replacing(textTurn, 0, (step) => {
    const own = extensionOf<StepExtension>(step);
    if (own === undefined) throw new Error("the fixture's first step keeps no record");

    return {
      ...step,
      extensions: {
        ...step.extensions,
        [VERBATIM_EXTENSION_NAMESPACE]: {
          ...own,
          items: setInUnsafe(own.items, [0, "line", "timestamp"], "2026-01-01T23:59:60Z"),
        } as unknown as JsonObject,
      },
    };
  });
  const callAt = stepsOf(toolCalls).indexOf(callStep);
  const reclaimed = replacing(toolCalls, callAt, (step) => {
    const [first] = step.actions ?? [];
    const own = first === undefined ? undefined : extensionOf<ActionExtension>(first);
    if (first === undefined || own?.output === undefined)
      throw new Error("the call keeps no output record");

    const unstamped: Action = {
      ...first,
      extensions: {
        ...first.extensions,
        [VERBATIM_EXTENSION_NAMESPACE]: {
          ...own,
          output: { ...own.output, line: { ...own.output.line, timestamp: early } },
        } as unknown as JsonObject,
      },
    };
    const second: Action = {
      action_id: "call-second",
      name: first.name,
      arguments: first.arguments,
      output: [{ type: "text", text: "" }],
      extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { item: own.item } as unknown as JsonObject },
    };

    return {
      ...step,
      content: [...(step.content ?? []), { type: "action", action_id: "call-second" }],
      actions: [unstamped, second],
    };
  });
  await withHome(async (home) => {
    await runCase(join(home, "leap"), leap, []);
    await runCase(join(home, "reclaimed"), reclaimed, [`steps[${callAt}].actions[0].extensions`]);
    // With the rollout record gone too, no end event settles the status, and the fresh call-ending response reads
    // back `tools`, so the declared status goes with the derivation.
    await runCase(join(home, "recordless"), recordless, [
      "steps[0].extensions",
      "steps[0].actions[0].extensions",
      "status",
    ]);
    await runCase(join(home, "in-turn"), inTurn, [
      "steps[0].extensions",
      "agent.model.name",
      "extensions[0].extension.data.rollout.lines[2]",
    ]);
  });
});
