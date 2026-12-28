// What the Codex writer would lose silently: a rollout read and written back that is not the same bytes (a key
// out of place, a one-part output list turned into a text, arguments the model wrote rewritten, a line out of
// order, a cwd rewritten where it was not asked to be), a foreign trajectory whose steps do not survive the
// round trip, an edit to a read trajectory ignored (an appended part, an edited reasoning text, an edited
// compaction summary, a step inserted between kept ones), a fresh file whose usage records carry blank
// identities or per-response totals as cumulative, a fresh compaction restarting the window chain, or a profile
// exemplar missing without a name in the refusal.
import { expect, test } from "bun:test";
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, relative, resolve } from "node:path";
import atifRecord from "../../../../src/atif/atif-record.schema.json" with { type: "json" };
import { sha256Urn } from "../../../../src/atif/blobs.ts";
import canonicalActions from "../../../../src/atif/canonical-actions.schema.json" with {
  type: "json",
};
import commonDefs from "../../../../src/atif/common-defs.schema.json" with { type: "json" };
import { readAtifFile } from "../../../../src/atif/read.ts";
import {
  type Action,
  type ContentPart,
  type MediaSource,
  type Step,
  type TrajectoryWithSteps,
  VERBATIM_EXTENSION_NAMESPACE,
} from "../../../../src/atif/records.ts";
import type {
  ActionExtension,
  CompactionExtension,
  KeptItem,
  PartExtension,
  StepExtension,
} from "../../../../src/harnesses/codex/records.ts";
import { deriveRequest } from "../../../../src/harnesses/codex/request.ts";
import { exemplars } from "../../../../src/harnesses/codex/session/exemplars.ts";
import { read } from "../../../../src/harnesses/codex/session/read.ts";
import { extensionOf } from "../../../../src/harnesses/codex/session/util.ts";
import { write } from "../../../../src/harnesses/codex/session/write.ts";
import type { SessionDocument } from "../../../../src/harnesses/records.ts";
import { isJsonObject, type JsonObject, type JsonValue } from "../../../../src/json.ts";
import type { Profile } from "../../../../src/profile/records.ts";
import { openaiResponses } from "../../../../src/request/dialects/openai-responses.ts";
import { brokenInvariants } from "./invariants.ts";

const FIXTURES = resolve(import.meta.dir, "../../../fixtures/sessions/codex");
const ATIF_FIXTURES = resolve(import.meta.dir, "../../../fixtures/atif");
const PROFILE = JSON.parse(readFileSync(join(FIXTURES, "profile.json"), "utf8")) as Profile;
const WORKSPACE = "/home/example/project";
const ROLLOUTS = [
  "text-turn.jsonl",
  "tool-calls.jsonl",
  "reasoning-and-custom-tool.jsonl",
  "second-turn.jsonl",
  "compaction.jsonl",
  "seeded.jsonl",
  "raw-arguments.jsonl",
  "two-answers.jsonl",
  "two-messages.jsonl",
];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

interface Line {
  readonly type: string;
  readonly ordinal: number;
  readonly payload: Record<string, unknown>;
  readonly metadata?: Record<string, unknown>;
}

interface Written {
  readonly path: string;
  readonly sessionId: string;
  readonly lines: Line[];
}

async function withHome<T>(run: (home: string) => Promise<T>): Promise<T> {
  const home = mkdtempSync(join(tmpdir(), "verbatim-codex-write-"));
  try {
    return await run(home);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

function linesOf(path: string): Line[] {
  return readFileSync(path, "utf8")
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line) as Line);
}

async function writeInto(
  home: string,
  document: SessionDocument,
  workspace = WORKSPACE,
  profile = PROFILE,
): Promise<Written> {
  const files = await write(document, profile, { home, workspace });
  const [path] = files.paths;
  if (path === undefined) throw new Error("nothing written");

  const lines = linesOf(path);
  const window =
    (lines[0]?.payload.context_window as { window_id?: string } | undefined)?.window_id ?? "";
  expect(brokenInvariants(lines, window)).toEqual([]);

  return { path, sessionId: files.sessionId, lines };
}

function foreign(name: string): SessionDocument {
  return { trajectory: readAtifFile(join(ATIF_FIXTURES, name)).document, blobs: new Map() };
}

/** The read document with its root trajectory's steps replaced, as a caller editing a trajectory would do. */
function withSteps(
  document: SessionDocument,
  edit: (steps: readonly Step[]) => Step[],
): SessionDocument {
  const [root, ...rest] = document.trajectory.trajectories;
  if (root === undefined) throw new Error("no trajectory");

  return {
    ...document,
    trajectory: {
      ...document.trajectory,
      trajectories: [{ ...root, steps: edit(root.steps) }, ...rest],
    },
  };
}

function items(lines: readonly Line[]): Record<string, unknown>[] {
  return lines.filter((line) => line.type === "response_item").map((line) => line.payload);
}

function firstText(item: Record<string, unknown> | undefined): string | undefined {
  const [part] = (item?.content as { text: string }[] | undefined) ?? [];

  return part?.text;
}

const STORE = "(the store's)";
const NEXT_TURN = { type: "user", text: "Next." } as const;
const PLACEMENT = { home: "/home/example/.codex", osHome: "/home/example", workspace: WORKSPACE };
// The derivation's slots are the caller's: the date the fixtures were recorded on, and one model, so the
// comparison is over what the document gives the request (the trajectory's own model fallback is pinned in
// request.test.ts).
const RECORDED = { date: "2026-03-04", model: "example-model" };

function bare(part: ContentPart): Record<string, unknown> {
  const { extensions: _extensions, ...rest } = part;

  return rest;
}

/** One line a read-back step came from: the action whose call or output it is, and a call's kind, when it is one. */
interface LineRole {
  readonly ordinal: number;
  readonly call?: number;
  readonly kind?: string;
  readonly output?: number;
}

/** The lines a read-back step came from, in file order, which is what the file tells about the step's times. */
function rolesOf(step: Step): LineRole[] {
  const compacted = extensionOf<CompactionExtension>(step)?.compacted;
  if (compacted !== undefined) return [{ ordinal: compacted.line.ordinal }];

  const own = extensionOf<StepExtension>(step);
  const actions = step.actions ?? [];
  const items = (own?.items ?? []).map((kept): LineRole => {
    const call = actions.findIndex((action) => action.action_id === kept.item.call_id);
    const ordinal = kept.line.ordinal;

    return call === -1 ? { ordinal } : { ordinal, call, kind: String(kept.item.type) };
  });
  const usage = own?.usage === undefined ? [] : [{ ordinal: own.usage.line.ordinal }];
  const outputs = actions.flatMap((action, output): LineRole[] => {
    const kept = extensionOf<ActionExtension>(action)?.output;

    return kept === undefined ? [] : [{ ordinal: kept.line.ordinal, output }];
  });

  return [...items, ...usage, ...outputs].toSorted((a, b) => a.ordinal - b.ordinal);
}

// The time each line of a step carries, from the trajectory's own times: one timestamp per line, a call its
// action's start and an output its action's end, otherwise the step's start on its first line and its end on
// its last; where no time of the trajectory names a line, the store's own (a kept timestamp, or now) stands,
// compared as STORE on both sides. This is the store's contract (GAPS `line-times`), stated here once more as
// the expectation.
function lineTimes(step: Step, roles: readonly LineRole[]): string[] {
  const named = (role: LineRole): string | undefined => {
    if (role.call !== undefined) return step.actions?.[role.call]?.start_time;

    return role.output === undefined ? undefined : step.actions?.[role.output]?.end_time;
  };
  const last = roles.length - 1;

  return roles.map((role, index) => {
    const own = named(role);
    if (index === 0 && index === last) return own ?? step.start_time ?? step.end_time ?? STORE;
    if (index === 0) return own ?? step.start_time ?? STORE;
    if (index === last) return own ?? step.end_time ?? STORE;

    return own ?? STORE;
  });
}

// The store's contract for a step's source, stated here without the writer's functions (GAPS `block-by-text`).
// A block is told by its opening; the AGENTS.md block has two heading forms, bare (the removal notice's) and naming
// the directory, each followed at once by the INSTRUCTIONS tag, and a heading that goes on any other way is a
// person's text; two of the four blocks are written with the user role.
const AGENTS_HEADING = "# AGENTS.md instructions";
const AGENTS_REMOVAL =
  "# AGENTS.md instructions\n\n<INSTRUCTIONS>\nThe previously provided AGENTS.md instructions no longer apply.\n</INSTRUCTIONS>";
const AGENTS_DIRECTORY_HEADING = "# AGENTS.md instructions for ";
const INSTRUCTIONS_TAG = "\n\n<INSTRUCTIONS>\n";
const AGENTS_CHECKLIST = "# AGENTS.md instructions checklist\n\n- keep it short";
const BLOCK_OPENINGS = [
  "<skills_instructions>",
  "<permissions instructions>",
  AGENTS_HEADING,
  "<environment_context>",
];
const USER_ROLE_OPENINGS = [AGENTS_HEADING, "<environment_context>"];

// The heading line is bare (the removal notice's) or names the directory, and the INSTRUCTIONS tag follows it at
// once, as Codex renders them.
function isAgentsBlock(text: string): boolean {
  const [heading = ""] = text.split("\n", 1);
  const known = heading === AGENTS_HEADING || heading.startsWith(AGENTS_DIRECTORY_HEADING);

  return known && text.startsWith(`${heading}${INSTRUCTIONS_TAG}`);
}

function opensBlock(text: string, openings: readonly string[]): boolean {
  return openings.some((opening) =>
    opening === AGENTS_HEADING ? isAgentsBlock(text) : text.startsWith(opening),
  );
}

function keptMessageOf(step: Step): KeptItem | undefined {
  return extensionOf<StepExtension>(step)?.items.find((own) => own.item.type === "message");
}

/** The trajectory's base instructions as the edit has them: the base part's text, else the agent's mirror. */
function baseTextOf(trajectory: TrajectoryWithSteps): string | undefined {
  const part = trajectory.steps
    .flatMap((step) => step.content ?? [])
    .find((own) => extensionOf<PartExtension>(own)?.injected?.kind === "base_instructions");

  return part?.type === "text" ? part.text : trajectory.trajectory.agent.system_instructions;
}

// The role a step's message is written with: the model's and the person's by source; the harness's is the
// developer's, except a user item the harness wrote (no retained source) or fresh parts opening a user-role block.
function writtenRole(step: Step): "assistant" | "user" | "developer" {
  if (step.source === "agent") return "assistant";
  if (step.source === "user") return "user";

  const kept = keptMessageOf(step);
  if (kept !== undefined) {
    return kept.item.role === "user" && kept.line.metadata.retained_source === undefined
      ? "user"
      : "developer";
  }

  const opensUserBlock = (step.content ?? []).some(
    (part) => part.type === "text" && opensBlock(part.text, USER_ROLE_OPENINGS),
  );

  return opensUserBlock ? "user" : "developer";
}

// The source a step reads back with, from the edit alone: a compaction is the harness's (a `compacted` line has
// no role); a developer item is the harness's; a user item is the harness's while its line retains no source and
// every part is a block by its opening (or the base text), else the person's.
function sourceReadBack(step: Step, baseText: string | undefined): string {
  if (step.compaction !== undefined) return "system";

  const role = writtenRole(step);
  if (role === "assistant") return "agent";
  if (role === "developer") return "system";

  const parts = step.content ?? [];
  const injected =
    keptMessageOf(step)?.line.metadata.retained_source === undefined &&
    parts.length > 0 &&
    parts.every(
      (part) =>
        part.type === "text" && (part.text === baseText || opensBlock(part.text, BLOCK_OPENINGS)),
    );

  return injected ? "system" : "user";
}

type Side = "expected" | "actual";

/**
 * The value one side shows: the actual side always what was read; the expected side what the edited step calls
 * for, or, where the store chooses the value (STORE), that some string was read.
 */
function sideValue(side: Side, actual: string | undefined, expected: string | undefined): unknown {
  if (side === "actual") return actual;

  return expected === STORE ? expect.any(String) : expected;
}

function heldActions(
  side: Side,
  step: Step,
  edited: Step,
  roles: readonly LineRole[],
): Record<string, unknown>[] | undefined {
  const times = lineTimes(edited, roles);
  const timeOf = (index: number) => (index === -1 ? undefined : times[index]);

  return step.actions?.map((action, k) => ({
    action_id: action.action_id,
    name: action.name,
    arguments:
      roles.find((role) => role.call === k)?.kind === "custom_tool_call"
        ? { input: action.arguments?.input ?? "" }
        : (action.arguments ?? {}),
    output: action.output?.map(bare),
    start_time: sideValue(
      side,
      action.start_time,
      timeOf(roles.findIndex((role) => role.call === k)) ?? STORE,
    ),
    end_time: sideValue(
      side,
      action.end_time,
      timeOf(roles.findIndex((role) => role.output === k)),
    ),
  }));
}

// The expected side holds metrics only where the store does (an agent step with metrics); the actual side shows
// whatever the file read back has, so a record the store should not hold is seen.
function heldMetrics(side: Side, step: Step, edited: Step): Record<string, unknown> | undefined {
  const counted =
    edited.source === "agent" && edited.metrics !== undefined && edited.compaction === undefined;
  const expected = counted ? edited.metrics : undefined;
  const metrics = side === "expected" ? expected : step.metrics;
  if (metrics === undefined) return undefined;

  return {
    input_tokens: metrics.input_tokens ?? 0,
    output_tokens: metrics.output_tokens ?? 0,
    cache_read_tokens: metrics.cache_read_tokens ?? 0,
    cache_write_tokens: metrics.cache_write_tokens ?? 0,
    reasoning_tokens: metrics.reasoning_tokens ?? 0,
    response_id: sideValue(side, metrics.response_id, edited.metrics?.response_id ?? STORE),
    model: sideValue(side, step.model?.name, edited.model?.name ?? STORE),
  };
}

/**
 * What the store holds of a step, as the file read back must show it for the step as edited: `expected` from the
 * edited step, `actual` from the step read back, both against the edited step and the lines the file gave it
 * (rolesOf). Compared: source (sourceReadBack), content parts without their extensions, actions (id, name,
 * arguments, output parts, times), a compaction's summary, metrics (the five counts, the response id, the model),
 * the step's times; every other field has no Codex field (GAPS `atif-fields`, held to the ATIF schema below). The
 * store's limits inside the compared fields are named where they apply (heldMetrics, heldActions, storeOrdered,
 * lineTimes, sourceReadBack; a step without content and a compaction without a summary read back with an empty
 * one); STORE stands where the edited step leaves a value to the store.
 */
function held(
  side: Side,
  step: Step,
  edited: Step,
  roles: readonly LineRole[],
  baseText: string | undefined,
): Record<string, unknown> {
  const compacting = step.compaction !== undefined;
  const times = lineTimes(edited, roles);

  return {
    source: side === "expected" ? sourceReadBack(edited, baseText) : step.source,
    content: compacting ? undefined : (step.content ?? []).map(bare),
    actions: compacting ? undefined : heldActions(side, step, edited, roles),
    compaction: step.compaction === undefined ? undefined : (step.compaction.summary ?? ""),
    metrics: heldMetrics(side, step, edited),
    start_time: sideValue(side, step.start_time, times[0] ?? STORE),
    end_time: sideValue(side, step.end_time, times.at(-1) ?? STORE),
  };
}

function stepsOf(document: SessionDocument): readonly Step[] {
  return document.trajectory.trajectories[0]?.steps ?? [];
}

// The store has one order for a step's calls, its items': the actions its parts name in part order, then the
// rest in their own, which is the order they read back in; and every call item is a part, so an action no part
// names reads back with its marker last.
function storeOrdered(step: Step): Step {
  const named = (step.content ?? []).flatMap((part) =>
    part.type === "action" ? [part.action_id] : [],
  );
  const place = (action: Action, own: number) => {
    const index = named.indexOf(action.action_id);

    return index === -1 ? named.length + own : index;
  };
  const actions = step.actions
    ?.map((action, own) => ({ action, place: place(action, own) }))
    .toSorted((a, b) => a.place - b.place)
    .map(({ action }) => action);
  if (actions === undefined || step.compaction !== undefined) return step;

  const markers = actions
    .filter((action) => !named.includes(action.action_id))
    .map((action): ContentPart => ({ type: "action", action_id: action.action_id }));

  return { ...step, actions, content: [...(step.content ?? []), ...markers] };
}

/** The model of the last turn context the document kept for its root, which is the trajectory's model as read. */
function keptTurnModel(document: SessionDocument): string | undefined {
  const [root] = document.trajectory.trajectories;
  const record = document.trajectory.extensions.find(
    (entry) =>
      entry.trajectory_id === root?.trajectory_id &&
      entry.extension.namespace === VERBATIM_EXTENSION_NAMESPACE,
  );
  const data = record?.extension.data as
    | { rollout?: { lines?: { type: string; payload: { model?: string } }[] } }
    | undefined;
  const context = data?.rollout?.lines?.findLast((line) => line.type === "turn_context");

  return context?.payload.model;
}

/** The model of the last turn context of a written file, which is the trajectory's model as read back. */
function writtenTurnModel(lines: readonly Line[] | undefined): string | undefined {
  const context = lines?.findLast((line) => line.type === "turn_context");

  return context === undefined ? undefined : String(context.payload.model);
}

// What the store holds of the trajectory itself: its id (a fresh UUID when the edited id is no UUID), its start
// time (else the first step's), its provider and base instructions as edited (absent when deleted), and its model:
// the last turn context's, so an edited model (one that differs from the model as read) comes back as itself and
// an unedited one as whatever turn context the written file keeps last (a removed turn goes with its context).
function heldTrajectory(
  side: Side,
  trajectory: TrajectoryWithSteps,
  edited: TrajectoryWithSteps,
  context: { readModel: string | undefined; writtenModel: string | undefined },
): Record<string, unknown> {
  const name = edited.trajectory.agent.model?.name;
  const changed = name !== undefined && name !== context.readModel;
  const expectedModel = changed ? name : (context.writtenModel ?? STORE);

  return {
    trajectory_id: sideValue(
      side,
      trajectory.trajectory_id,
      UUID.test(edited.trajectory_id) ? edited.trajectory_id : STORE,
    ),
    start_time: sideValue(
      side,
      trajectory.trajectory.start_time,
      edited.trajectory.start_time ?? edited.steps[0]?.start_time ?? STORE,
    ),
    model: sideValue(side, trajectory.trajectory.agent.model?.name, expectedModel),
    provider:
      side === "expected"
        ? edited.trajectory.agent.model?.provider
        : trajectory.trajectory.agent.model?.provider,
    system_instructions:
      side === "expected" ? baseTextOf(edited) : trajectory.trajectory.agent.system_instructions,
  };
}

/** The file read back shows the trajectory and every step as edited, within what the store holds. */
function expectReadsBackAs(
  back: SessionDocument,
  edited: SessionDocument,
  written?: readonly Line[],
): void {
  const [root] = edited.trajectory.trajectories;
  const [readRoot] = back.trajectory.trajectories;
  if (root === undefined || readRoot === undefined) throw new Error("no trajectory");

  const context = { readModel: keptTurnModel(edited), writtenModel: writtenTurnModel(written) };
  expect(heldTrajectory("actual", readRoot, root, context)).toEqual(
    heldTrajectory("expected", root, root, context),
  );

  const baseText = baseTextOf(root);
  const expected = root.steps.map(storeOrdered);
  const actual = readRoot.steps;
  expect(actual).toHaveLength(expected.length);
  for (const [index, step] of expected.entries()) {
    const readBack = actual[index];
    if (readBack === undefined) throw new Error(`no step ${index} read back`);

    const roles = rolesOf(readBack);
    expect(held("actual", readBack, step, roles, baseText)).toEqual(
      held("expected", step, step, roles, baseText),
    );
  }
}

// The refusals the derivation documents (request.ts); any other error is a defect and propagates.
const KNOWN_REFUSALS = [
  /^base instructions differ/,
  /^the base instructions step carries parts past the base text/,
  /carries arguments that are not a JSON object/,
];
// The metadata keys the derivation mints per call, as Codex mints them per turn: the turn's ids, its metadata
// string, and the installation id of a home Codex has not written one into (the fixture placement has none).
const MINTED_METADATA = [
  "turn_id",
  "root_turn_id",
  "x-codex-installation-id",
  "x-codex-turn-metadata",
];

/** Every item id the document keeps: its steps' items, their outputs, and its compactions' histories. */
function keptIdsOf(document: SessionDocument): Set<string> {
  const ids = new Set<string>();
  for (const step of stepsOf(document)) {
    for (const kept of extensionOf<StepExtension>(step)?.items ?? []) ids.add(String(kept.item.id));
    for (const action of step.actions ?? []) {
      const output = extensionOf<ActionExtension>(action)?.output;
      if (output !== undefined) ids.add(String(output.item.id));
    }

    const history = extensionOf<CompactionExtension>(step)?.compacted?.payload.replacement_history;
    for (const item of history ?? []) ids.add(String(item.id));
  }

  return ids;
}

/**
 * The next-turn request a document derives, or the documented refusal. The `id` of an input item the edited
 * document does not keep is a minted one (a fresh item's, an injected block's, the turn item's); only those, at
 * those positions, and the minted metadata keys are reduced to a marker. A kept id must come through as it is,
 * and nothing else in the body is touched, so a retained id the writer changed shows.
 */
function derivation(
  document: SessionDocument,
  keptIds: ReadonlySet<string>,
): Record<string, unknown> {
  try {
    const request = deriveRequest(document, PROFILE, NEXT_TURN, PLACEMENT, RECORDED);
    const body = JSON.parse(JSON.stringify(openaiResponses.render(request))) as JsonObject;
    const input = Array.isArray(body.input) ? body.input : [];
    const items = input.map((item) =>
      isJsonObject(item) && typeof item.id === "string" && !keptIds.has(item.id)
        ? { ...item, id: "(minted)" }
        : item,
    );
    const metadata = isJsonObject(body.client_metadata)
      ? Object.fromEntries(
          Object.entries(body.client_metadata).map(([key, value]) => [
            key,
            MINTED_METADATA.includes(key) ? "(minted)" : value,
          ]),
        )
      : body.client_metadata;

    return { request: { ...body, input: items, client_metadata: metadata } };
  } catch (error) {
    const message = (error as Error).message;
    if (!KNOWN_REFUSALS.some((known) => known.test(message))) throw error;

    return { refusal: message };
  }
}

test.each(ROLLOUTS)(
  "to(from(%s)) is the same bytes when the target workspace is the recorded cwd",
  async (name) => {
    const document = await read(join(FIXTURES, name));
    await withHome(async (home) => {
      const written = await writeInto(home, document);

      expect(readFileSync(written.path, "utf8")).toBe(readFileSync(join(FIXTURES, name), "utf8"));
      expect(written.sessionId).toBe(document.trajectory.trajectories[0]?.trajectory_id ?? "");
    });
  },
);

test("a rollout read back goes under sessions/YYYY/MM/DD by its start time, named by its stamp and id", async () => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
  await withHome(async (home) => {
    const written = await writeInto(home, document);

    expect(relative(home, written.path)).toBe(
      "sessions/2026/03/04/rollout-2026-03-04T09-00-00-00000000-0000-4000-8000-000000000001.jsonl",
    );
  });
});

test("a rollout written for another workspace changes the cwd of session_meta, the root that was it, and every turn_context, nothing else", async () => {
  const document = await read(join(FIXTURES, "second-turn.jsonl"));
  await withHome(async (home) => {
    const { lines } = await writeInto(home, document, "/home/example/elsewhere");
    const original = linesOf(join(FIXTURES, "second-turn.jsonl"));

    expect(
      lines.filter((line) => line.type === "turn_context").map((line) => line.payload.cwd),
    ).toEqual(["/home/example/elsewhere", "/home/example/elsewhere"]);
    expect(lines[0]?.payload).toMatchObject({
      cwd: "/home/example/elsewhere",
      runtime_workspace_roots: ["/home/example/elsewhere", "/home/example/shared"],
    });
    expect(items(lines)).toEqual(items(original));
  });
});

test.each(["text-turn.atif.jsonl", "tool-action.atif.jsonl", "compaction-step.atif.jsonl"])(
  "from(to(%s)) keeps every step of a trajectory from elsewhere, built from the profile's exemplars",
  async (name) => {
    const document = foreign(name);
    await withHome(async (home) => {
      const written = await writeInto(home, document);
      const back = await read(written.path);

      expectReadsBackAs(back, document);
      expect(back.trajectory.trajectories[0]?.trajectory_id).toBe(written.sessionId);
      expect(written.sessionId).toMatch(UUID);
      expect(basename(written.path)).toContain(written.sessionId);
    });
  },
);

test("a fresh file has the lines resume reads, in the order the harness writes them, usage identified and summed", async () => {
  await withHome(async (home) => {
    const { lines, sessionId } = await writeInto(home, foreign("tool-action.atif.jsonl"));
    const kinds = lines.map((line) =>
      [line.type, line.payload.type ?? "", line.payload.role ?? ""]
        .filter((part) => part !== "")
        .join("."),
    );
    const [turn] = lines.filter((line) => line.type === "turn_context");
    const usage = lines
      .filter((line) => line.type === "token_usage_record")
      .map((line) => line.payload);

    expect(kinds).toEqual([
      "session_meta",
      "turn_context",
      "response_item.message.user",
      "response_item.message.assistant",
      "response_item.function_call",
      "token_usage_record",
      "response_item.function_call_output",
      "response_item.message.assistant",
      "token_usage_record",
    ]);
    expect(lines.map((line) => line.ordinal)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
    expect(lines[0]?.payload).toMatchObject({
      id: sessionId,
      session_id: sessionId,
      cwd: WORKSPACE,
      cli_version: "0.179.0",
      timestamp: "2026-01-02T11:00:00Z",
    });
    expect(lines[0]?.payload.base_instructions).toBeUndefined();
    expect(turn?.payload).toMatchObject({ cwd: WORKSPACE, model: "example-model" });
    expect(String(turn?.payload.turn_id)).toMatch(UUID);
    expect(lines[4]?.payload).toMatchObject({
      name: "shell",
      arguments: '{"command":"ls"}',
      call_id: "call-1",
    });
    expect(lines[6]?.payload).toMatchObject({ call_id: "call-1", output: "README.md\n" });
    expect(usage[0]).toMatchObject({
      thread_id: sessionId,
      session_id: sessionId,
      turn_id: turn?.payload.turn_id,
      root_turn_id: turn?.payload.turn_id,
      usage: { input_tokens: 40, output_tokens: 9, total_tokens: 49 },
      turn_token_usage: { total_tokens: 49 },
      thread_token_usage: { total_tokens: 49 },
    });
    expect(usage[1]).toMatchObject({
      usage: { input_tokens: 60, output_tokens: 8, total_tokens: 68 },
      turn_token_usage: { input_tokens: 100, output_tokens: 17, total_tokens: 117 },
      thread_token_usage: { input_tokens: 100, output_tokens: 17, total_tokens: 117 },
    });
    expect(String(usage[0]?.response_id)).toMatch(/^resp_/);
    expect(
      lines.filter((line) => line.type === "response_item").map((line) => line.metadata),
    ).toEqual([
      { history_sequence: 1, sampled_through_sequence: 0, client_authored: false },
      { history_sequence: 2, sampled_through_sequence: 1, client_authored: false },
      { history_sequence: 3, sampled_through_sequence: 1, client_authored: false },
      { history_sequence: 4, sampled_through_sequence: 1, client_authored: false },
      { history_sequence: 5, sampled_through_sequence: 4, client_authored: false },
    ]);
  });
});

test("a step inserted between kept steps lands between them: order, sampling, and the usage sums of its turn", async () => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
  const inserted: Step[] = [
    { source: "user", content: [{ type: "text", text: "Wait, one thing." }] },
    {
      source: "agent",
      content: [{ type: "text", text: "Yes?" }],
      metrics: { input_tokens: 10, output_tokens: 2 },
    },
  ];
  await withHome(async (home) => {
    const { lines } = await writeInto(
      home,
      withSteps(document, (steps) => [...steps.slice(0, 4), ...inserted, ...steps.slice(4)]),
    );

    expect(items(lines).map(firstText).slice(3)).toEqual([
      "Say hello.",
      "Wait, one thing.",
      "Yes?",
      "Hello from the model.",
    ]);
    expect(lines.map((line) => line.ordinal)).toEqual(lines.map((_line, index) => index));

    const metadata = lines
      .filter((line) => line.type === "response_item")
      .map(
        (line) => line.metadata as { history_sequence: number; sampled_through_sequence: number },
      );
    expect(metadata.map((entry) => entry.history_sequence)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(metadata.map((entry) => entry.sampled_through_sequence)).toEqual([0, 0, 0, 0, 0, 5, 4]);

    const [fresh, kept] = lines
      .filter((line) => line.type === "token_usage_record")
      .map((line) => line.payload);
    expect(fresh).toMatchObject({
      turn_token_usage: { input_tokens: 10, output_tokens: 2 },
      thread_token_usage: { input_tokens: 10, output_tokens: 2 },
    });
    expect(kept).toMatchObject({
      response_id: "resp_0001",
      turn_id: fresh?.turn_id,
      usage: { input_tokens: 120, output_tokens: 8 },
      turn_token_usage: { input_tokens: 130, output_tokens: 10 },
      thread_token_usage: { input_tokens: 130, output_tokens: 10 },
    });
    expect(fresh?.turn_id).not.toBe("00000000-0000-4000-8000-0000000000b1");
    expect(String(fresh?.turn_id)).toMatch(UUID);
  });
});

test("a part appended to a read message changes that message: its identity stays, the kept part keeps its bytes, the new one renders plain", async () => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
  const appended = withSteps(document, (steps) =>
    steps.map((step, index) =>
      index === 4
        ? { ...step, content: [...(step.content ?? []), { type: "text", text: "And more." }] }
        : step,
    ),
  );
  await withHome(async (home) => {
    const { lines } = await writeInto(home, appended);
    const last = items(lines).at(-1);

    expect(last).toMatchObject({
      id: "msg_asst_1",
      role: "assistant",
      content: [
        { type: "output_text", text: "Hello from the model.", annotations: [] },
        { type: "output_text", text: "And more." },
      ],
    });
    const content = last?.content as unknown[] | undefined;
    expect(content?.[1]).toEqual({ type: "output_text", text: "And more." });
  });
});

test("an edited reasoning text renders from the text; an unchanged one keeps the summary list as it was", async () => {
  const document = await read(join(FIXTURES, "reasoning-and-custom-tool.jsonl"));
  const edited = withSteps(document, (steps) =>
    steps.map((step, index) =>
      index === 4
        ? {
            ...step,
            content: (step.content ?? []).map((part) =>
              part.type === "reasoning"
                ? { ...part, reasoning: { ...part.reasoning, text: "Edited thought." } }
                : part,
            ),
          }
        : step,
    ),
  );
  await withHome(async (home) => {
    const { lines } = await writeInto(home, edited);
    const reasoning = items(lines).find((item) => item.type === "reasoning");

    expect(reasoning).toMatchObject({
      summary: [{ type: "summary_text", text: "Edited thought." }],
      encrypted_content: "ZXhhbXBsZS1zaWduYXR1cmU=",
    });
    expect(reasoning?.content).toBeUndefined();
  });
});

test("an edited compaction summary rebuilds the replacement history; a fresh compaction after a kept one continues the window chain", async () => {
  const document = await read(join(FIXTURES, "compaction.jsonl"));
  const edited = withSteps(document, (steps) => [
    ...steps.map((step, index) =>
      index === 5 ? { ...step, compaction: { summary: "New summary." } } : step,
    ),
    { source: "system", compaction: { summary: "Second summary." } },
  ]);
  await withHome(async (home) => {
    const { lines } = await writeInto(home, edited);
    const [first, second] = lines
      .filter((line) => line.type === "compacted")
      .map((line) => line.payload);
    const history = (first?.replacement_history ?? []) as Record<string, unknown>[];

    expect(first?.message).toBe("New summary.");
    expect(history.map((item) => firstText(item)?.slice(0, 16))).toEqual([
      "<skills_instruct",
      "# AGENTS.md inst",
      "First question.",
      "New summary.",
    ]);
    expect(first?.replacement_history_metadata).toHaveLength(4);
    expect(second).toMatchObject({
      message: "Second summary.",
      window_number: 2,
      previous_window_id: "00000000-0000-4000-8000-0000000000a6",
    });
    expect(
      ((second?.replacement_history ?? []) as Record<string, unknown>[]).map((item) =>
        firstText(item)?.slice(0, 16),
      ),
    ).toEqual([
      "<skills_instruct",
      "# AGENTS.md inst",
      "First question.",
      "New summary.",
      "Second question.",
      "Second summary.",
    ]);
  });
});

test("fresh steps appended to a read rollout land after its trailing context lines, so its last step keeps its usage", async () => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
  const appended = withSteps(document, (steps) => [
    ...steps,
    { source: "user", content: [{ type: "text", text: "One more." }] },
    {
      source: "agent",
      content: [{ type: "text", text: "Sure." }],
      metrics: { input_tokens: 5, output_tokens: 1 },
    },
  ]);
  await withHome(async (home) => {
    const { lines, path } = await writeInto(home, appended);
    const tail = lines
      .slice(-6)
      .map((line) => `${line.type}${line.payload.type ? `.${String(line.payload.type)}` : ""}`);
    const back = await read(path);

    expect(tail).toEqual([
      "event_msg.token_count",
      "event_msg.task_complete",
      "turn_context",
      "response_item.message",
      "response_item.message",
      "token_usage_record",
    ]);
    expect(back.trajectory.trajectories[0]?.steps[4]?.metrics?.response_id).toBe("resp_0001");
    expect(back.trajectory.trajectories[0]?.steps[6]?.metrics?.input_tokens).toBe(5);
  });
});

test("a fresh step prepended before the first kept step lands first, right after session_meta", async () => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
  const prepended = withSteps(document, (steps) => [
    { source: "user", content: [{ type: "text", text: "Before anything." }] },
    ...steps,
  ]);
  await withHome(async (home) => {
    const { lines } = await writeInto(home, prepended);

    expect(lines.slice(0, 3).map((line) => line.type)).toEqual([
      "session_meta",
      "turn_context",
      "response_item",
    ]);
    expect(firstText(lines[2]?.payload)).toBe("Before anything.");
    expect(lines.map((line) => line.ordinal)).toEqual(lines.map((_line, index) => index));
  });
});

test("a fresh turn context and usage record name the trajectory's model, as the derivation does", async () => {
  const document = foreign("text-turn.atif.jsonl");
  const model = document.trajectory.trajectories[0]?.trajectory.agent.model?.name;
  await withHome(async (home) => {
    const { lines } = await writeInto(home, document);

    expect(model).toBeDefined();
    expect(lines.find((line) => line.type === "turn_context")?.payload.model).toBe(model);
    expect(lines.find((line) => line.type === "token_usage_record")?.payload.model).toBe(model);
  });
});

test("an agent step whose actions have no marker in its content still writes every call and output", async () => {
  const document = withSteps(foreign("text-turn.atif.jsonl"), (steps) => [
    ...steps,
    {
      source: "agent",
      content: [{ type: "text", text: "Checking." }],
      actions: [
        {
          action_id: "call-9",
          name: "shell",
          arguments: { command: "pwd" },
          output: [{ type: "text", text: "/tmp\n" }],
        },
      ],
    },
  ]);
  await withHome(async (home) => {
    const { lines } = await writeInto(home, document);
    const kinds = items(lines)
      .slice(-3)
      .map((item) => item.type);

    expect(kinds).toEqual(["message", "function_call", "function_call_output"]);
    expect(items(lines).at(-2)).toMatchObject({
      call_id: "call-9",
      arguments: '{"command":"pwd"}',
    });
  });
});

test("a fresh compaction carries the thread's first window and its last usage record, not the exemplar's blanks", async () => {
  const document = await read(join(FIXTURES, "compaction.jsonl"));
  const extended = withSteps(document, (steps) => [
    ...steps,
    { source: "system", compaction: { summary: "Second summary." } },
  ]);
  await withHome(async (home) => {
    const { lines } = await writeInto(home, extended);
    const fresh = lines.filter((line) => line.type === "compacted").at(-1)?.payload;

    expect(fresh).toMatchObject({
      first_window_id: "00000000-0000-4000-8000-0000000000a5",
      latest_token_usage_record: { response_id: "resp_0003" },
    });
  });
});

test("a profile whose exemplars came from exemplars() over hand-authored rollouts writes a foreign trajectory that reads back", async () => {
  const profile = {
    ...PROFILE,
    exemplars: await exemplars({
      sessionId: "",
      paths: ROLLOUTS.map((name) => join(FIXTURES, name)),
    }),
  };
  const document = foreign("tool-action.atif.jsonl");
  await withHome(async (home) => {
    const written = await writeInto(home, document, WORKSPACE, profile);

    expectReadsBackAs(await read(written.path), document);
  });
});

test("an action output part the store has no form for is refused, not dropped", async () => {
  const document = withSteps(foreign("text-turn.atif.jsonl"), (steps) => [
    ...steps,
    {
      source: "agent",
      content: [{ type: "action", action_id: "call-7" }],
      actions: [
        {
          action_id: "call-7",
          name: "shell",
          arguments: {},
          output: [{ type: "data", data: { ok: true } }],
        },
      ],
    },
  ]);
  await withHome(async (home) => {
    await expect(write(document, PROFILE, { home, workspace: WORKSPACE })).rejects.toThrow(
      'the output of call "call-7" holds a "data" part, which has no Codex form',
    );
  });
});

test("a fresh user inserted before a kept response renumbers the kept compaction's history after it, with no number twice", async () => {
  const document = await read(join(FIXTURES, "compaction.jsonl"));
  const inserted = withSteps(document, (steps) => [
    ...steps.slice(0, 4),
    { source: "user", content: [{ type: "text", text: "Inserted." }] },
    ...steps.slice(4),
  ]);
  await withHome(async (home) => {
    const { lines } = await writeInto(home, inserted);
    const numbers = lines
      .filter((line) => line.type === "response_item")
      .map((line) => (line.metadata as { history_sequence: number }).history_sequence);
    const compacted = lines.find((line) => line.type === "compacted")?.payload;
    const history = (compacted?.replacement_history_metadata ?? []) as {
      history_sequence: number;
    }[];

    expect(numbers).toEqual([1, 2, 3, 4, 5, 6, 8, 9]);
    expect(history.map((entry) => entry.history_sequence)).toEqual([2, 3, 4, 5, 7]);
  });
});

test("a fresh turn prepended to a kept rollout lands whole before the first kept line, its usage under its own turn", async () => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
  const prepended = withSteps(document, (steps) => [
    { source: "user", content: [{ type: "text", text: "Before anything." }] },
    {
      source: "agent",
      content: [{ type: "text", text: "Early." }],
      metrics: { input_tokens: 3, output_tokens: 1 },
    },
    ...steps,
  ]);
  await withHome(async (home) => {
    const { lines } = await writeInto(home, prepended);
    const head = lines.slice(0, 5);
    const turnId = head[1]?.payload.turn_id;

    expect(head.map((line) => line.type)).toEqual([
      "session_meta",
      "turn_context",
      "response_item",
      "response_item",
      "token_usage_record",
    ]);
    expect(head[4]?.payload).toMatchObject({ turn_id: turnId, root_turn_id: turnId });
    expect(lines[5]?.payload.type).toBe("task_started");
  });
});

test("a fresh agent step inside a kept turn takes that turn's id on its usage record, not the last turn's", async () => {
  const document = await read(join(FIXTURES, "second-turn.jsonl"));
  const inserted = withSteps(document, (steps) => [
    ...steps.slice(0, 5),
    {
      source: "agent",
      content: [{ type: "text", text: "More on the first." }],
      metrics: { input_tokens: 7, output_tokens: 1 },
    },
    ...steps.slice(5),
  ]);
  await withHome(async (home) => {
    const { lines } = await writeInto(home, inserted);
    const fresh = lines
      .filter((line) => line.type === "token_usage_record")
      .map((line) => line.payload)[1];

    expect(fresh).toMatchObject({
      usage: { input_tokens: 7 },
      turn_id: "00000000-0000-4000-8000-0000000000b4",
      root_turn_id: "00000000-0000-4000-8000-0000000000b4",
      turn_token_usage: { input_tokens: 57, output_tokens: 4 },
      thread_token_usage: { input_tokens: 57, output_tokens: 4 },
    });
  });
});

test("a fresh compaction inserted before a kept one takes the chain's first place, and the kept one follows it", async () => {
  const document = await read(join(FIXTURES, "compaction.jsonl"));
  const inserted = withSteps(document, (steps) => [
    ...steps.slice(0, 5),
    { source: "system", compaction: { summary: "Early summary." } },
    ...steps.slice(5),
  ]);
  await withHome(async (home) => {
    const { lines } = await writeInto(home, inserted);
    const [early, kept] = lines
      .filter((line) => line.type === "compacted")
      .map((line) => line.payload);

    expect(early).toMatchObject({
      window_number: 1,
      first_window_id: "00000000-0000-4000-8000-0000000000a5",
      previous_window_id: "00000000-0000-4000-8000-0000000000a5",
    });
    expect(kept).toMatchObject({
      window_number: 2,
      first_window_id: "00000000-0000-4000-8000-0000000000a5",
      previous_window_id: early?.window_id,
      window_id: "00000000-0000-4000-8000-0000000000a6",
    });
  });
});

// The differential: every edit the ATIF step shape allows, applied alone to every fixture at every place it
// applies, and after each: the file holds the invariants, from(to(x)) is x as edited within what the store holds,
// and the next-turn request derives the same from the edited document and from the file read back (or both refuse
// by the same documented name). The edits are the vocabulary below, by family; a family is held to yield cases
// for every fixture that has the shape it edits.
const EDITED_PIXEL = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
const METRIC_COUNTS = [
  "input_tokens",
  "output_tokens",
  "cache_read_tokens",
  "cache_write_tokens",
  "reasoning_tokens",
] as const;

interface Case {
  readonly name: string;
  readonly document: SessionDocument;
}

type Edit = (step: Step) => Step;

function replacing(document: SessionDocument, at: number, edit: Edit): SessionDocument {
  return withSteps(document, (steps) =>
    steps.map((step, index) => (index === at ? edit(step) : step)),
  );
}

function inserting(document: SessionDocument, at: number, step: Step): SessionDocument {
  return withSteps(document, (steps) => [...steps.slice(0, at), step, ...steps.slice(at)]);
}

function without(step: Step, key: Exclude<keyof Step, "source">): Step {
  const { [key]: _dropped, ...rest } = step;

  return rest;
}

/** The document with one more blob, for a part whose source the edit points at it. */
function withPixel(document: SessionDocument): {
  readonly document: SessionDocument;
  readonly source: MediaSource;
} {
  const digest = sha256Urn(EDITED_PIXEL);
  const blobs = new Map(document.blobs);
  blobs.set(digest, EDITED_PIXEL);

  return {
    document: { ...document, blobs },
    source: { digest, media_type: "image/png", size_bytes: EDITED_PIXEL.byteLength },
  };
}

function replacedPart<P extends ContentPart>(
  document: SessionDocument,
  part: P,
): { readonly part: P; readonly document: SessionDocument } | undefined {
  if (part.type === "text") return { part: { ...part, text: "Edited text." }, document };
  if (part.type === "reasoning") {
    return {
      part: { ...part, reasoning: { ...part.reasoning, text: "Edited reasoning." } },
      document,
    };
  }

  if (part.type !== "image") return undefined;

  const pixel = withPixel(document);

  return { part: { ...part, source: pixel.source }, document: pixel.document };
}

/** An image part with its media type alone changed, the bytes as they were. */
function retypedPart(part: ContentPart): ContentPart | undefined {
  if (part.type !== "image") return undefined;

  return { ...part, source: { ...part.source, media_type: "image/jpeg" } };
}

/** A base-instructions part edited: the step is the source, so the mirror on the agent goes with it. */
function withoutMirror(document: SessionDocument, part: ContentPart): SessionDocument {
  if (extensionOf<PartExtension>(part)?.injected?.kind !== "base_instructions") return document;

  const [root, ...rest] = document.trajectory.trajectories;
  if (root === undefined) throw new Error("no trajectory");

  const { system_instructions: _mirror, ...agent } = root.trajectory.agent;

  return {
    ...document,
    trajectory: {
      ...document.trajectory,
      trajectories: [{ ...root, trajectory: { ...root.trajectory, agent } }, ...rest],
    },
  };
}

// The sources a step can be flipped to alone: a person's and the harness's step to the other; an agent step
// without actions to the person's (its calls have no place in a user message).
function sourceFlips(step: Step): Step["source"][] {
  if (step.source !== "agent") return [step.source === "user" ? "system" : "user"];

  return (step.actions ?? []).length === 0 ? ["user"] : [];
}

function scalarCases(document: SessionDocument, at: number, step: Step): Case[] {
  const set = (name: string, edit: Edit): Case => ({
    name: `step ${at}: set ${name}`,
    document: replacing(document, at, edit),
  });
  const drop = (key: Exclude<keyof Step, "source">): Case[] =>
    step[key] === undefined
      ? []
      : [
          {
            name: `step ${at}: delete ${key}`,
            document: replacing(document, at, (s) => without(s, key)),
          },
        ];

  const sources = sourceFlips(step);

  return [
    ...sources.map((source) => set(`source to ${source}`, (s) => ({ ...s, source }))),
    set("start_time", (s) => ({ ...s, start_time: "2026-03-05T01:00:00.000Z" })),
    ...drop("start_time"),
    set("end_time", (s) => ({ ...s, end_time: "2026-03-05T01:00:09.000Z" })),
    ...drop("end_time"),
    set("model", (s) => ({ ...s, model: { name: "other-model" } })),
    ...drop("model"),
    set("stop_reason", (s) => ({ ...s, stop_reason: "end_turn" })),
    ...drop("stop_reason"),
    set("error", (s) => ({ ...s, error: { message: "it broke" } })),
    ...drop("error"),
  ];
}

function metricsCases(document: SessionDocument, at: number, step: Step): Case[] {
  const metrics = step.metrics;
  if (metrics === undefined) {
    return [
      {
        name: `step ${at}: set metrics`,
        document: replacing(document, at, (s) => ({
          ...s,
          metrics: { input_tokens: 5, output_tokens: 2 },
        })),
      },
    ];
  }

  const field = (key: keyof typeof metrics, value: number | string): Case[] => [
    {
      name: `step ${at}: set metrics.${key}`,
      document: replacing(document, at, (s) => ({ ...s, metrics: { ...s.metrics, [key]: value } })),
    },
    ...(metrics[key] === undefined
      ? []
      : [
          {
            name: `step ${at}: delete metrics.${key}`,
            document: replacing(document, at, (s) => {
              const { [key]: _dropped, ...rest } = s.metrics ?? {};

              return { ...s, metrics: rest };
            }),
          },
        ]),
  ];

  return [
    ...METRIC_COUNTS.flatMap((key) => field(key, 77)),
    ...field("response_id", "resp_edited"),
    {
      name: `step ${at}: delete metrics`,
      document: replacing(document, at, (s) => without(s, "metrics")),
    },
  ];
}

function partCases(document: SessionDocument, at: number, step: Step): Case[] {
  const parts = step.content ?? [];
  if (step.compaction !== undefined) return [];

  const replaced = parts.flatMap((part, j) => {
    const edit = replacedPart(document, part);
    if (edit === undefined) return [];

    return [
      {
        name: `step ${at}: replace part ${j}'s ${part.type === "image" ? "source" : "text"}`,
        document: replacing(withoutMirror(edit.document, part), at, (s) => ({
          ...s,
          content: (s.content ?? []).map((own, index) => (index === j ? edit.part : own)),
        })),
      },
    ];
  });
  const retyped = parts.flatMap((part, j) => {
    const edit = retypedPart(part);

    return edit === undefined
      ? []
      : [
          {
            name: `step ${at}: replace part ${j}'s media type`,
            document: replacing(document, at, (s) => ({
              ...s,
              content: (s.content ?? []).map((own, index) => (index === j ? edit : own)),
            })),
          },
        ];
  });
  const [first] = parts;
  const freshContent =
    parts.length === 0
      ? []
      : [
          {
            name: `step ${at}: replace the content with a fresh part`,
            document: replacing(withoutMirror(document, first as ContentPart), at, (s) => ({
              ...s,
              content: [{ type: "text", text: "Fresh content." }],
            })),
          },
        ];

  return [
    ...replaced,
    ...retyped,
    ...freshContent,
    ...(parts.length < 2
      ? []
      : [
          {
            name: `step ${at}: reverse the parts`,
            document: replacing(document, at, (s) => ({
              ...s,
              content: [...(s.content ?? [])].reverse(),
            })),
          },
        ]),
    ...(first === undefined
      ? []
      : [
          {
            name: `step ${at}: remove the first part`,
            document: replacing(withoutMirror(document, first), at, (s) => ({
              ...s,
              content: (s.content ?? []).slice(1),
            })),
          },
        ]),
    {
      name: `step ${at}: append a part`,
      document: replacing(document, at, (s) => ({
        ...s,
        content: [...(s.content ?? []), { type: "text", text: "Appended." }],
      })),
    },
  ];
}

function actionCases(document: SessionDocument, at: number, step: Step): Case[] {
  const actions = step.compaction === undefined ? (step.actions ?? []) : [];
  const action = (
    k: number,
    name: string,
    edit: (own: Action) => Action,
    doc = document,
  ): Case => ({
    name: `step ${at}: action ${k}: ${name}`,
    document: replacing(doc, at, (s) => ({
      ...s,
      actions: (s.actions ?? []).map((own, index) => (index === k ? edit(own) : own)),
    })),
  });

  const renamed = (k: number): Case => ({
    name: `step ${at}: action ${k}: rename the action`,
    document: replacing(document, at, (s) => {
      const id = s.actions?.[k]?.action_id;

      return {
        ...s,
        content: (s.content ?? []).map((part) =>
          part.type === "action" && part.action_id === id
            ? { ...part, action_id: `${id}-renamed` }
            : part,
        ),
        actions: (s.actions ?? []).map((a, index) =>
          index === k ? { ...a, action_id: `${id}-renamed` } : a,
        ),
      };
    }),
  });

  return actions.flatMap((own, k) => [
    renamed(k),
    action(k, "rename the tool", (a) => ({ ...a, name: `${a.name}_renamed` })),
    ...(own.output === undefined
      ? []
      : [
          action(k, "remove the output", (a) => {
            const { output: _output, ...rest } = a;

            return rest;
          }),
        ]),
    action(k, "edit the arguments", (a): Action => {
      const input = a.arguments?.input;

      return typeof input === "string"
        ? { ...a, arguments: { input: `${input}\nedited` } }
        : { ...a, arguments: { ...a.arguments, edited: true } };
    }),
    ...(own.output ?? []).flatMap((part, m) => {
      const edit = replacedPart(document, part);
      if (edit === undefined) return [];

      return [
        action(
          k,
          `replace output part ${m}`,
          (a) => ({
            ...a,
            output: (a.output ?? []).map((p, index) => (index === m ? edit.part : p)),
          }),
          edit.document,
        ),
      ];
    }),
  ]);
}

function listCases(document: SessionDocument, count: number): Case[] {
  const inserted: readonly (readonly [string, Step])[] = [
    [
      "a user step",
      {
        source: "user",
        content: [{ type: "text", text: "Inserted." }],
        start_time: "2026-03-04T23:00:00.000Z",
        end_time: "2026-03-04T23:00:00.000Z",
      },
    ],
    [
      "an agent step with metrics",
      {
        source: "agent",
        content: [{ type: "text", text: "Answered." }],
        metrics: { input_tokens: 11, output_tokens: 3 },
        start_time: "2026-03-04T23:00:01.000Z",
        end_time: "2026-03-04T23:00:01.000Z",
      },
    ],
    [
      "an agent step without metrics",
      {
        source: "agent",
        content: [{ type: "text", text: "Uncounted." }],
        start_time: "2026-03-04T23:00:01.000Z",
        end_time: "2026-03-04T23:00:01.000Z",
      },
    ],
    [
      "a compaction",
      {
        source: "system",
        compaction: { summary: "Inserted summary." },
        start_time: "2026-03-04T23:00:02.000Z",
        end_time: "2026-03-04T23:00:02.000Z",
      },
    ],
    [
      "a system step carrying the AGENTS.md removal notice, a block whose heading names no directory",
      {
        source: "system",
        content: [{ type: "text", text: AGENTS_REMOVAL }],
        start_time: "2026-03-04T23:00:03.000Z",
        end_time: "2026-03-04T23:00:03.000Z",
      },
    ],
    [
      "a system step carrying an AGENTS.md block whose heading names the directory",
      {
        source: "system",
        content: [
          {
            type: "text",
            text: `${AGENTS_DIRECTORY_HEADING}/home/example/project${INSTRUCTIONS_TAG}# Project\n\nBe brief.\n</INSTRUCTIONS>`,
          },
        ],
        start_time: "2026-03-04T23:00:04.000Z",
        end_time: "2026-03-04T23:00:04.000Z",
      },
    ],
    // A heading that goes on past Codex's two forms is a person's text, whichever side it comes from.
    [
      "a user step whose text opens with the AGENTS.md heading and goes on",
      {
        source: "user",
        content: [{ type: "text", text: AGENTS_CHECKLIST }],
        start_time: "2026-03-04T23:00:05.000Z",
        end_time: "2026-03-04T23:00:05.000Z",
      },
    ],
    [
      "a system step whose text opens with the AGENTS.md heading and goes on",
      {
        source: "system",
        content: [{ type: "text", text: AGENTS_CHECKLIST }],
        start_time: "2026-03-04T23:00:06.000Z",
        end_time: "2026-03-04T23:00:06.000Z",
      },
    ],
  ];

  return [
    ...Array.from({ length: count }, (_value, at) => ({
      name: `remove step ${at}`,
      document: withSteps(document, (steps) => steps.filter((_step, index) => index !== at)),
    })),
    ...Array.from({ length: Math.max(0, count - 1) }, (_value, at) => ({
      name: `remove steps ${at} and ${at + 1}`,
      document: withSteps(document, (steps) =>
        steps.filter((_step, index) => index !== at && index !== at + 1),
      ),
    })),
    ...Array.from({ length: Math.max(0, count - 1) }, (_value, at) => ({
      name: `swap steps ${at} and ${at + 1}`,
      document: withSteps(document, (steps) =>
        steps.map((step, index) => {
          if (index === at) return steps[at + 1] ?? step;

          return index === at + 1 ? (steps[at] ?? step) : step;
        }),
      ),
    })),
    ...Array.from({ length: count + 1 }, (_value, at) =>
      inserted.map(([what, step]) => ({
        name: `insert ${what} before ${at}`,
        document: inserting(document, at, step),
      })),
    ).flat(),
  ];
}

function withRoot(
  document: SessionDocument,
  edit: (root: TrajectoryWithSteps) => TrajectoryWithSteps,
): SessionDocument {
  const [root, ...rest] = document.trajectory.trajectories;
  if (root === undefined) throw new Error("no trajectory");

  return {
    ...document,
    trajectory: { ...document.trajectory, trajectories: [edit(root), ...rest] },
  };
}

// The trajectory's own fields and the agent's, each optional one deleted alone, the base instructions deleted
// as a whole (the part and the mirror; the step and the mirror), and the kept rollout extension dropped.
function trajectoryCases(document: SessionDocument): Case[] {
  const [root] = document.trajectory.trajectories;
  if (root === undefined) return [];

  const { trajectory } = root;
  const baseAt = root.steps.findIndex((step) =>
    (step.content ?? []).some(
      (part) => extensionOf<PartExtension>(part)?.injected?.kind === "base_instructions",
    ),
  );
  const withoutMirrorOf = (doc: SessionDocument) =>
    withRoot(doc, (own) => {
      const { system_instructions: _mirror, ...agent } = own.trajectory.agent;

      return { ...own, trajectory: { ...own.trajectory, agent } };
    });
  const fields = Object.keys(trajectory).filter((key) => key !== "agent" && key !== "extensions");
  const agentFields = Object.keys(trajectory.agent);

  return [
    ...fields.map((key) => ({
      name: `trajectory: delete ${key}`,
      document: withRoot(document, (own) => {
        const { [key]: _dropped, ...rest } = own.trajectory as unknown as Record<string, unknown>;

        return { ...own, trajectory: rest as unknown as TrajectoryWithSteps["trajectory"] };
      }),
    })),
    {
      name: "trajectory: set trajectory_id",
      document: ((renamed: SessionDocument) => ({
        ...renamed,
        trajectory: {
          ...renamed.trajectory,
          extensions: renamed.trajectory.extensions.map((entry) =>
            entry.trajectory_id === root.trajectory_id
              ? { ...entry, trajectory_id: "00000000-0000-4000-8000-00000000ffff" }
              : entry,
          ),
        },
      }))(
        withRoot(document, (own) => ({
          ...own,
          trajectory_id: "00000000-0000-4000-8000-00000000ffff",
        })),
      ),
    },
    ...agentFields.map((key) => ({
      name: `agent: delete ${key}`,
      document: withRoot(document, (own) => {
        const { [key]: _dropped, ...agent } = own.trajectory.agent as unknown as Record<
          string,
          unknown
        >;

        return {
          ...own,
          trajectory: {
            ...own.trajectory,
            agent: agent as unknown as TrajectoryWithSteps["trajectory"]["agent"],
          },
        };
      }),
    })),
    {
      name: "agent: set model",
      document: withRoot(document, (own) => ({
        ...own,
        trajectory: {
          ...own.trajectory,
          agent: { ...own.trajectory.agent, model: { name: "other-model" } },
        },
      })),
    },
    {
      name: "agent: set system_instructions",
      document: withRoot(document, (own) => ({
        ...own,
        trajectory: {
          ...own.trajectory,
          agent: { ...own.trajectory.agent, system_instructions: "Other instructions." },
        },
      })),
    },
    ...(baseAt === -1
      ? []
      : [
          {
            name: "trajectory: delete the base instructions (the part and the mirror)",
            document: withoutMirrorOf(replacing(document, baseAt, (s) => ({ ...s, content: [] }))),
          },
          {
            name: "trajectory: delete the base instructions (the step and the mirror)",
            document: withoutMirrorOf(
              withSteps(document, (steps) => steps.filter((_step, index) => index !== baseAt)),
            ),
          },
        ]),
    {
      name: "trajectory: drop the kept rollout extension",
      document: { ...document, trajectory: { ...document.trajectory, extensions: [] } },
    },
  ];
}

// --- The ATIF schema drives a family of its own: every optional property of a step, an action, the trajectory,
// and the agent, and every leaf of the objects the store holds in part (metrics, model, compaction), set to a
// schema-shaped value and deleted alone, whether or not a fixture carries it. ATIF_FIELDS classifies each as
// stored (the projection compares it), omitted (GAPS `atif-fields` names it), or refused (the writer refuses by
// name); the tests below hold the table to the schema, the projection, and GAPS both ways.

interface AtifNode {
  readonly $ref?: string;
  readonly type?: string | readonly string[];
  readonly properties?: Record<string, AtifNode>;
  readonly required?: readonly string[];
  readonly items?: AtifNode;
  readonly enum?: readonly JsonValue[];
  readonly const?: JsonValue;
  readonly oneOf?: readonly AtifNode[];
  readonly anyOf?: readonly AtifNode[];
  readonly allOf?: readonly AtifNode[];
  readonly additionalProperties?: AtifNode | boolean;
  readonly format?: string;
}

const ATIF_SCHEMAS: Readonly<Record<string, { readonly $defs: Record<string, AtifNode> }>> = {
  "atif-record.schema.json": atifRecord as unknown as { $defs: Record<string, AtifNode> },
  "common-defs.schema.json": commonDefs as unknown as { $defs: Record<string, AtifNode> },
  "canonical-actions.schema.json": canonicalActions as unknown as {
    $defs: Record<string, AtifNode>;
  },
};
const ISO_TIME = "2026-03-05T02:00:00.000Z";
// Shapes the walk does not build: a part is a text part, bytes a digest, maps one example entry.
const SHAPED_REFS: Readonly<Record<string, JsonValue>> = {
  Timestamp: ISO_TIME,
  Sha256Urn: `urn:sha256:${"0".repeat(64)}`,
  ContentPart: { type: "text", text: "example" },
  OutputContentPart: { type: "text", text: "example" },
  JsonObject: { example: "value" },
  Extensions: { "com.example.vendor": { example: true } },
};

function atifDef(ref: string, from: string): [AtifNode, string] {
  const [file = "", hash = ""] = ref.split("#");
  const source = file === "" ? from : file;
  const node = ATIF_SCHEMAS[source]?.$defs[hash.replace("/$defs/", "")];
  if (node === undefined) throw new Error(`no ATIF definition ${ref}`);

  return [node, source];
}

/**
 * A definition's properties through $ref and every composition (a property under any branch is one the shape
 * may carry), each with the file it came from, and the names allOf requires.
 */
function atifProperties(
  node: AtifNode,
  from: string,
): { properties: Record<string, [AtifNode, string]>; required: string[] } {
  if (node.$ref !== undefined) {
    const [target, source] = atifDef(node.$ref, from);

    return atifProperties(target, source);
  }

  const properties: Record<string, [AtifNode, string]> = {};
  for (const [name, child] of Object.entries(node.properties ?? {}))
    properties[name] = [child, from];
  const required = [...(node.required ?? [])];
  for (const branch of [...(node.allOf ?? []), ...(node.anyOf ?? []), ...(node.oneOf ?? [])]) {
    const inner = atifProperties(branch, from);
    for (const [name, entry] of Object.entries(inner.properties)) properties[name] = entry;
    if (node.allOf?.includes(branch)) required.push(...inner.required);
  }

  return { properties, required };
}

/** A value of a scalar or list node: strings by format, numbers one, lists of one element, maps of one entry. */
function shapedScalar(node: AtifNode, from: string, depth: number): JsonValue {
  const type = Array.isArray(node.type) ? node.type[0] : node.type;
  if (type === "string") return node.format === "date-time" ? ISO_TIME : "example";
  if (type === "integer" || type === "number") return 1;
  if (type === "boolean") return true;
  if (type === "array")
    return node.items === undefined ? [] : [shaped(node.items, from, depth + 1)];
  if (typeof node.additionalProperties === "object")
    return { example: shaped(node.additionalProperties, from, depth + 1) };

  return {};
}

/** A value of the node's shape: every property at the top, the required ones below, one element per list. */
function shaped(node: AtifNode, from: string, depth = 0): JsonValue {
  if (node.$ref !== undefined) {
    const known = SHAPED_REFS[node.$ref.slice(node.$ref.lastIndexOf("/") + 1)];
    if (known !== undefined) return known;

    const [target, source] = atifDef(node.$ref, from);

    return shaped(target, source, depth);
  }

  if (node.const !== undefined) return node.const;
  if (node.enum !== undefined) return node.enum[0] ?? "example";
  const first = node.oneOf?.[0] ?? node.anyOf?.[0];
  if (first !== undefined) return shaped(first, from, depth);
  if (node.allOf === undefined && node.properties === undefined)
    return shapedScalar(node, from, depth);

  const { properties, required } = atifProperties(node, from);
  const out: Record<string, JsonValue> = {};
  for (const [name, [child, source]] of Object.entries(properties)) {
    if (depth === 0 || required.includes(name)) out[name] = shaped(child, source, depth + 1);
  }

  return out;
}

type AtifShape = "step" | "action" | "trajectory" | "agent";

/** The shapes the family edits: the definition and the names left out (required, or wire-only). */
const ATIF_SHAPES: Readonly<Record<AtifShape, { ref: string; skip: readonly string[] }>> = {
  step: { ref: "atif-record.schema.json#/$defs/Step", skip: ["step_id", "source"] },
  action: { ref: "atif-record.schema.json#/$defs/Action", skip: ["action_id", "name"] },
  trajectory: {
    ref: "atif-record.schema.json#/$defs/TrajectoryProperties",
    skip: ["agent", "step_count"],
  },
  agent: { ref: "common-defs.schema.json#/$defs/AgentMetadata", skip: ["name"] },
};
/** The objects the store holds in part, edited and classified leaf by leaf. */
const ATIF_LEAVES: Readonly<Record<string, string>> = {
  "step.metrics": "common-defs.schema.json#/$defs/StepMetrics",
  "step.model": "common-defs.schema.json#/$defs/ModelMetadata",
  "step.compaction": "common-defs.schema.json#/$defs/CompactionInfo",
  "agent.model": "common-defs.schema.json#/$defs/ModelMetadata",
};

type AtifClass = "stored" | "omitted" | "refused";

/** Every path the family edits, classified; the tests hold it to the schema, the projection, and GAPS. */
const ATIF_FIELDS: Readonly<Record<string, AtifClass>> = {
  "step.event_ids": "omitted",
  "step.original_trajectory_id": "omitted",
  "step.original_trajectory_reason": "omitted",
  "step.agent_name": "omitted",
  "step.start_time": "stored",
  "step.end_time": "stored",
  "step.content": "stored",
  "step.actions": "stored",
  "step.citations": "omitted",
  "step.error": "omitted",
  "step.stop_reason": "omitted",
  "step.modified_fields": "omitted",
  "step.extensions": "omitted",
  "step.metrics.input_tokens": "stored",
  "step.metrics.output_tokens": "stored",
  "step.metrics.cache_read_tokens": "stored",
  "step.metrics.cache_write_tokens": "stored",
  "step.metrics.reasoning_tokens": "stored",
  "step.metrics.response_id": "stored",
  "step.metrics.cost_usd": "omitted",
  "step.metrics.cost_source": "omitted",
  "step.metrics.retry_count": "omitted",
  "step.metrics.time_to_first_token_ms": "omitted",
  "step.metrics.duration_ms": "omitted",
  "step.metrics.prompt_token_ids": "omitted",
  "step.metrics.completion_token_ids": "omitted",
  "step.metrics.logprobs": "omitted",
  "step.metrics.granular": "omitted",
  "step.metrics.extensions": "omitted",
  "step.model.name": "stored",
  "step.model.provider": "refused",
  "step.model.version": "refused",
  "step.model.reasoning_effort": "refused",
  "step.model.reasoning_budget": "refused",
  "step.model.context_window_tokens": "refused",
  "step.model.supported_modalities": "refused",
  "step.model.parameters": "refused",
  "step.model.identifier": "refused",
  "step.model.extensions": "refused",
  "step.compaction.trigger": "omitted",
  "step.compaction.boundary": "omitted",
  "step.compaction.event_id_start": "omitted",
  "step.compaction.event_id_end": "omitted",
  "step.compaction.step_id_start": "omitted",
  "step.compaction.step_id_end": "omitted",
  "step.compaction.summary": "stored",
  "step.compaction.tokens_before": "omitted",
  "step.compaction.tokens_after": "omitted",
  "step.compaction.compaction_trajectory_id": "omitted",
  "step.compaction.extensions": "omitted",
  "action.event_ids": "omitted",
  "action.type": "omitted",
  "action.parent_action_id": "omitted",
  "action.executor": "omitted",
  "action.environment_name": "omitted",
  "action.task_id": "omitted",
  "action.task_detached": "omitted",
  "action.errored": "omitted",
  "action.error": "omitted",
  "action.uri": "omitted",
  "action.arguments": "stored",
  "action.approval": "omitted",
  "action.output": "stored",
  "action.canonical": "omitted",
  "action.model": "omitted",
  "action.metrics": "omitted",
  "action.start_time": "stored",
  "action.end_time": "stored",
  "action.modified_fields": "omitted",
  "action.extensions": "omitted",
  "trajectory.parent_trajectory_id": "omitted",
  "trajectory.parent_reason": "omitted",
  "trajectory.parent_event_id": "omitted",
  "trajectory.parent_action_id": "omitted",
  "trajectory.parent_step_id": "omitted",
  "trajectory.parent_steps_excluded": "omitted",
  "trajectory.ancestor_trajectory_ids": "omitted",
  "trajectory.child_trajectory_ids": "omitted",
  "trajectory.trajectory_depth": "omitted",
  "trajectory.version": "omitted",
  "trajectory.title": "omitted",
  "trajectory.principal": "omitted",
  "trajectory.status": "omitted",
  "trajectory.error": "omitted",
  "trajectory.start_time": "stored",
  "trajectory.end_time": "omitted",
  "trajectory.environments": "omitted",
  "trajectory.first_step_id": "omitted",
  "trajectory.final_metrics": "omitted",
  "trajectory.tags": "omitted",
  "trajectory.notes": "omitted",
  "trajectory.modified_fields": "omitted",
  "trajectory.extensions": "omitted",
  "agent.version": "omitted",
  "agent.role": "omitted",
  "agent.identifier": "omitted",
  "agent.system_instructions": "stored",
  "agent.skills": "omitted",
  "agent.mcp_servers": "omitted",
  "agent.subagents": "omitted",
  "agent.tools": "omitted",
  "agent.modified_fields": "omitted",
  "agent.extensions": "omitted",
  "agent.model.name": "stored",
  "agent.model.provider": "stored",
  "agent.model.version": "refused",
  "agent.model.reasoning_effort": "refused",
  "agent.model.reasoning_budget": "refused",
  "agent.model.context_window_tokens": "refused",
  "agent.model.supported_modalities": "refused",
  "agent.model.parameters": "refused",
  "agent.model.identifier": "refused",
  "agent.model.extensions": "refused",
};

/** One editable path of the schema: where it sits, its keys from the shape, and the node that shapes its value. */
interface AtifPath {
  readonly path: string;
  readonly shape: AtifShape;
  readonly keys: readonly string[];
  readonly node: AtifNode;
  readonly from: string;
}

/** Every path the schema offers the family, as ATIF_FIELDS must name them. */
function atifPaths(): AtifPath[] {
  const paths: AtifPath[] = [];
  for (const [shape, { ref, skip }] of Object.entries(ATIF_SHAPES) as [
    AtifShape,
    { ref: string; skip: readonly string[] },
  ][]) {
    const [node, from] = atifDef(ref, "atif-record.schema.json");
    for (const [leaf, [child, source]] of Object.entries(atifProperties(node, from).properties)) {
      if (skip.includes(leaf) || `${shape}.${leaf}` in ATIF_LEAVES) continue;

      paths.push({ path: `${shape}.${leaf}`, shape, keys: [leaf], node: child, from: source });
    }
  }

  for (const [object, ref] of Object.entries(ATIF_LEAVES)) {
    const [node, from] = atifDef(ref, "atif-record.schema.json");
    const [shape, field = ""] = object.split(".") as [AtifShape, string];
    for (const [leaf, [child, source]] of Object.entries(atifProperties(node, from).properties)) {
      paths.push({
        path: `${object}.${leaf}`,
        shape,
        keys: [field, leaf],
        node: child,
        from: source,
      });
    }
  }

  return paths;
}

function getAt(record: unknown, keys: readonly string[]): unknown {
  return keys.reduce<unknown>(
    (value, key) =>
      typeof value === "object" && value !== null
        ? (value as Record<string, unknown>)[key]
        : undefined,
    record,
  );
}

/** The record with the value at `keys` set, or deleted when `value` is undefined. */
function setAt(
  record: JsonObject,
  keys: readonly string[],
  value: JsonValue | undefined,
): JsonObject {
  const [head, ...rest] = keys;
  if (head === undefined) return record;
  if (rest.length === 0) {
    const { [head]: _dropped, ...kept } = record;

    return value === undefined ? kept : { ...kept, [head]: value };
  }

  const inner = record[head];

  return { ...record, [head]: setAt(isJsonObject(inner) ? inner : {}, rest, value) };
}

/** A document edited at one path of one shape: the step at `at`, its first action, the trajectory, or the agent. */
function editedAt(
  document: SessionDocument,
  shape: AtifShape,
  at: number,
  keys: readonly string[],
  value: JsonValue | undefined,
): SessionDocument {
  if (shape === "trajectory") {
    return withRoot(document, (own) => ({
      ...own,
      trajectory: setAt(
        own.trajectory as unknown as JsonObject,
        keys,
        value,
      ) as unknown as typeof own.trajectory,
    }));
  }

  if (shape === "agent") {
    return withRoot(document, (own) => ({
      ...own,
      trajectory: {
        ...own.trajectory,
        agent: setAt(
          own.trajectory.agent as unknown as JsonObject,
          keys,
          value,
        ) as unknown as typeof own.trajectory.agent,
      },
    }));
  }

  if (shape === "action") {
    return replacing(document, at, (step) => ({
      ...step,
      actions: (step.actions ?? []).map((action, index) =>
        index === 0
          ? (setAt(action as unknown as JsonObject, keys, value) as unknown as Action)
          : action,
      ),
    }));
  }

  return replacing(
    document,
    at,
    (step) => setAt(step as unknown as JsonObject, keys, value) as unknown as Step,
  );
}

/** Where a shape's paths are edited in a fixture, and which of those sites take a set (a step's two positions). */
interface AtifSites {
  readonly all: readonly number[];
  readonly set: readonly number[];
}

// A step path is set on the last agent step and the first user step and deleted on every step that has it; an
// action path on the first action of the first step with one; the trajectory's and the agent's once.
function atifSites(steps: readonly Step[], shape: AtifShape, keys: readonly string[]): AtifSites {
  if (shape === "trajectory" || shape === "agent") return { all: [0], set: [0] };
  if (shape === "action") {
    const acting = steps.findIndex((step) => (step.actions?.length ?? 0) > 0);

    return acting === -1 ? { all: [], set: [] } : { all: [acting], set: [acting] };
  }

  const positions = [
    steps.findLastIndex((step) => step.source === "agent"),
    steps.findIndex((step) => step.source === "user"),
  ].filter((index) => index !== -1);
  const holding = steps.flatMap((step, at) => (getAt(step, keys) === undefined ? [] : [at]));

  return { all: [...new Set([...positions, ...holding])], set: positions };
}

function atifHolder(document: SessionDocument, shape: AtifShape, at: number): unknown {
  const [root] = document.trajectory.trajectories;
  if (shape === "trajectory") return root?.trajectory;
  if (shape === "agent") return root?.trajectory.agent;

  const step = stepsOf(document)[at];

  return shape === "action" ? step?.actions?.[0] : step;
}

function atifCases(document: SessionDocument): Case[] {
  const steps = stepsOf(document);
  const cases: Case[] = [];
  for (const { path, shape, keys, node, from } of atifPaths()) {
    const sites = atifSites(steps, shape, keys);
    for (const at of sites.all) {
      const where = shape === "trajectory" || shape === "agent" ? path : `step ${at}: ${path}`;
      if (sites.set.includes(at)) {
        const value = shaped(node, from);
        cases.push({ name: `set ${where}`, document: editedAt(document, shape, at, keys, value) });
      }

      if (getAt(atifHolder(document, shape, at), keys) !== undefined) {
        cases.push({
          name: `delete ${where}`,
          document: editedAt(document, shape, at, keys, undefined),
        });
      }
    }
  }

  return cases;
}

test("ATIF_FIELDS names every optional property the ATIF schema gives a step, an action, the trajectory, and the agent, and nothing else", () => {
  const offered = atifPaths().map((entry) => entry.path);

  expect(offered.filter((path) => !(path in ATIF_FIELDS))).toEqual([]);
  expect(Object.keys(ATIF_FIELDS).filter((path) => !offered.includes(path))).toEqual([]);
});

// The projection compares exactly the stored paths: its keys, mapped to the table's paths, are the stored set.
const HELD_TO_PATH: Readonly<Record<string, string>> = {
  content: "step.content",
  actions: "step.actions",
  compaction: "step.compaction.summary",
  "metrics.input_tokens": "step.metrics.input_tokens",
  "metrics.output_tokens": "step.metrics.output_tokens",
  "metrics.cache_read_tokens": "step.metrics.cache_read_tokens",
  "metrics.cache_write_tokens": "step.metrics.cache_write_tokens",
  "metrics.reasoning_tokens": "step.metrics.reasoning_tokens",
  "metrics.response_id": "step.metrics.response_id",
  "metrics.model": "step.model.name",
  start_time: "step.start_time",
  end_time: "step.end_time",
  "actions.arguments": "action.arguments",
  "actions.output": "action.output",
  "actions.start_time": "action.start_time",
  "actions.end_time": "action.end_time",
  "trajectory.start_time": "trajectory.start_time",
  "trajectory.model": "agent.model.name",
  "trajectory.provider": "agent.model.provider",
  "trajectory.system_instructions": "agent.system_instructions",
};

test("the projection compares every stored path and no other", () => {
  const [stepNode, stepFrom] = atifDef(ATIF_SHAPES.step.ref, "atif-record.schema.json");
  const full = {
    ...(shaped(stepNode, stepFrom) as JsonObject),
    source: "agent",
  } as unknown as Step;
  const { compaction: _compaction, ...response } = full;
  const projected = held(
    "expected",
    response,
    response,
    [{ ordinal: 0, call: 0, kind: "function_call" }],
    undefined,
  );
  const metrics = Object.keys(projected.metrics as JsonObject).map((key) => `metrics.${key}`);
  const actions = Object.keys((projected.actions as JsonObject[])[0] ?? {})
    .filter((key) => key !== "action_id" && key !== "name")
    .map((key) => `actions.${key}`);
  const top = Object.keys(projected).filter((key) => key !== "source" && key !== "metrics");
  const bare = {
    trajectory_id: "",
    trajectory: { agent: { name: "x" } },
    steps: [],
  } as unknown as TrajectoryWithSteps;
  const trajectory = Object.keys(
    heldTrajectory("expected", bare, bare, { readModel: undefined, writtenModel: undefined }),
  )
    .filter((key) => key !== "trajectory_id")
    .map((key) => `trajectory.${key}`);
  const compared = [...top, ...metrics, ...actions, ...trajectory].map((key) => {
    const path = HELD_TO_PATH[key];
    if (path === undefined)
      throw new Error(`the projection compares ${key}, which maps to no ATIF path`);

    return path;
  });
  const stored = Object.entries(ATIF_FIELDS)
    .filter(([, kind]) => kind === "stored")
    .map(([path]) => path);

  expect(compared.toSorted()).toEqual(stored.toSorted());
});

// GAPS `atif-fields` names every omitted path under its shape's bullet and every refused one under its own, and
// names nothing the schema no longer has (both ways, per shape).
test("GAPS atif-fields names exactly the omitted and refused paths", () => {
  const gaps = readFileSync(resolve(import.meta.dir, "../../../../GAPS.md"), "utf8");
  const start = gaps.indexOf("- `atif-fields`");
  const end = gaps.indexOf("\n- `", start + 1);
  const bullets = gaps.slice(start, end).split("\n  - ").slice(1);
  const named = (bullet: string) =>
    [...bullet.matchAll(/`([a-z_]+)`/g)].map((match) => match[1] ?? "");
  const shapes: Record<string, string> = {
    "on a step:": "step.",
    "on an action:": "action.",
    "on metrics:": "step.metrics.",
    "on a compaction:": "step.compaction.",
    "on a trajectory:": "trajectory.",
    "on the agent:": "agent.",
  };
  const byKind = (kind: AtifClass) =>
    Object.entries(ATIF_FIELDS)
      .filter(([, own]) => own === kind)
      .map(([path]) => path);
  for (const [opening, prefix] of Object.entries(shapes)) {
    const bullet = bullets.find((own) => own.startsWith(opening));
    if (bullet === undefined) throw new Error(`no atif-fields bullet ${opening}`);

    const names = named(bullet);
    const ours = byKind("omitted")
      .filter((path) => path.startsWith(prefix) && !path.slice(prefix.length).includes("."))
      .map((path) => path.slice(prefix.length));
    expect([opening, names.filter((name) => !ours.includes(name))]).toEqual([opening, []]);
    expect([opening, ours.filter((name) => !names.includes(name))]).toEqual([opening, []]);
  }

  const refusedShapes: Record<string, string> = {
    "refused by name, on a step's model:": "step.model.",
    "refused by name, on the agent's model:": "agent.model.",
  };
  for (const [opening, prefix] of Object.entries(refusedShapes)) {
    const bullet = bullets.find((own) => own.startsWith(opening));
    if (bullet === undefined) throw new Error(`no atif-fields bullet ${opening}`);

    const names = named(bullet);
    const ours = byKind("refused")
      .filter((path) => path.startsWith(prefix) && !path.slice(prefix.length).includes("."))
      .map((path) => path.slice(prefix.length));
    expect([opening, names.filter((name) => !ours.includes(name))]).toEqual([opening, []]);
    expect([opening, ours.filter((name) => !names.includes(name))]).toEqual([opening, []]);
  }
});

/** Every case the vocabulary yields for one fixture, by family. */
function casesOf(document: SessionDocument): Record<string, Case[]> {
  const steps = stepsOf(document);

  return {
    scalars: steps.flatMap((step, at) => scalarCases(document, at, step)),
    metrics: steps.flatMap((step, at) => metricsCases(document, at, step)),
    parts: steps.flatMap((step, at) => partCases(document, at, step)),
    actions: steps.flatMap((step, at) => actionCases(document, at, step)),
    list: listCases(document, steps.length),
    trajectory: trajectoryCases(document),
    atif: atifCases(document),
  };
}

// The store tells two responses apart by the usage record or the output between them (GAPS `responses-apart`):
// an agent step without either, followed by another agent step (every agent step writes at least one item, an
// empty message when it has nothing else), is refused rather than written.
function responsesApart(steps: readonly Step[]): boolean {
  return steps.some(
    (step, index) =>
      step.source === "agent" &&
      step.metrics === undefined &&
      !(step.actions ?? []).some((action) => action.output !== undefined) &&
      steps[index + 1]?.source === "agent",
  );
}

// A base part whose text the agent's mirror contradicts is refused by both the writer and the derivation.
function mirrorContradicts(document: SessionDocument): boolean {
  const [root] = document.trajectory.trajectories;
  if (root === undefined) return false;

  const part = root.steps
    .flatMap((step) => step.content ?? [])
    .find((own) => extensionOf<PartExtension>(own)?.injected?.kind === "base_instructions");
  const mirror = root.trajectory.agent.system_instructions;

  return part?.type === "text" && mirror !== undefined && part.text !== mirror;
}

// What the writer refuses by name: a model field past the name (past the provider on the trajectory's), actions
// on a step that is neither the model's nor a compaction, an action part naming no action, and a kept usage
// record whose step dropped its model or response id.
function unrepresentable(document: SessionDocument): string | undefined {
  const [root] = document.trajectory.trajectories;
  const agentExtra = Object.keys(root?.trajectory.agent.model ?? {}).filter(
    (key) => key !== "name" && key !== "provider",
  );
  if (agentExtra.length > 0) return `the trajectory's agent carries model.${agentExtra[0]}`;

  for (const [index, step] of stepsOf(document).entries()) {
    const refused = unrepresentableStep(step, index);
    if (refused !== undefined) return refused;
  }

  return undefined;
}

function unrepresentableStep(step: Step, index: number): string | undefined {
  const extra = Object.keys(step.model ?? {}).filter((key) => key !== "name");
  if (extra.length > 0) return `step ${index} carries model.${extra[0]}`;

  const acting = (step.actions?.length ?? 0) > 0;
  if (step.source !== "agent" && step.compaction === undefined && acting)
    return `step ${index} is not the model's and carries actions`;

  const unnamed = (step.content ?? []).find(
    (part) =>
      part.type === "action" && !(step.actions ?? []).some((a) => a.action_id === part.action_id),
  );
  if (unnamed?.type === "action")
    return `action part "${unnamed.action_id}" names no action of its step`;

  const keptUsage = extensionOf<StepExtension>(step)?.usage !== undefined;
  const dropped = step.model?.name === undefined || step.metrics?.response_id === undefined;

  return step.source === "agent" && step.metrics !== undefined && keptUsage && dropped
    ? "needs the step's metrics.response_id and model.name"
    : undefined;
}

/** The refusal the writer owes an edited document, when it owes one. */
function expectedRefusal(edited: SessionDocument): string | undefined {
  if (mirrorContradicts(edited)) return "base instructions differ";

  const refused = unrepresentable(edited);
  if (refused !== undefined) return refused;

  return responsesApart(stepsOf(edited))
    ? "two agent steps in a row where the first has no metrics and no tool output"
    : undefined;
}

async function runCase(home: string, edited: SessionDocument): Promise<void> {
  const refusal = expectedRefusal(edited);
  if (refusal !== undefined) {
    await expect(write(edited, PROFILE, { home, workspace: WORKSPACE })).rejects.toThrow(refusal);
    return;
  }

  const written = await writeInto(home, edited);
  const back = await read(written.path);
  expectReadsBackAs(back, edited, written.lines);
  const keptIds = keptIdsOf(edited);
  expect(derivation(back, keptIds)).toEqual(derivation(edited, keptIds));
}

const DOCUMENTS = new Map(
  await Promise.all(
    ROLLOUTS.map(async (name) => [name, await read(join(FIXTURES, name))] as const),
  ),
);
const VOCABULARY = [...DOCUMENTS].map(([name, document]) => [name, casesOf(document)] as const);

test("every family yields cases for every fixture that has the shape it edits", () => {
  for (const [name, families] of VOCABULARY) {
    const document = DOCUMENTS.get(name);
    if (document === undefined) throw new Error(`no document for ${name}`);

    const steps = stepsOf(document);
    const has = {
      scalars: steps.length > 0,
      metrics: steps.some((step) => step.source === "agent"),
      parts: steps.some((step) => (step.content?.length ?? 0) > 0),
      actions: steps.some((step) => (step.actions?.length ?? 0) > 0),
      list: true,
      trajectory: true,
      atif: true,
    };
    for (const [family, cases] of Object.entries(families)) {
      expect([name, family, cases.length > 0]).toEqual([
        name,
        family,
        has[family as keyof typeof has],
      ]);
    }
  }
});

for (const [name, families] of VOCABULARY) {
  for (const [family, cases] of Object.entries(families)) {
    test(`${name}: every ${family} edit alone writes a file that holds the invariants, reads back as edited, and derives the same request`, async () => {
      await withHome(async (home) => {
        for (const [index, { name: caseName, document }] of cases.entries()) {
          try {
            await runCase(join(home, String(index)), document);
          } catch (error) {
            throw new Error(`${caseName}: ${(error as Error).message}`, { cause: error });
          }
        }
      });
    });
  }
}

/** The ids of a file's items, in file order. */
function itemIds(lines: readonly Line[]): string[] {
  return items(lines).flatMap((item) => (typeof item.id === "string" ? [item.id] : []));
}

/** The string under `key` of each line of `type`, in file order; a line without one is a defect of the file. */
function idsOf(lines: readonly Line[], type: string, key: string): string[] {
  return lines
    .filter((line) => line.type === type)
    .map((line) => {
      const id = line.payload[key];
      if (typeof id !== "string") throw new Error(`a ${type} line without a string ${key}`);

      return id;
    });
}

// The writer's ids are a function of a step's place, so a step inserted before a retained one would mint the id
// that retained one took at the earlier write; the retained ids are reserved first, and the minted one moves on.
test("a fresh step inserted before a retained one takes an id of its own, and the retained ids stand in their order", async () => {
  const given = foreign("text-turn.atif.jsonl");
  await withHome(async (home) => {
    const first = await writeInto(join(home, "1"), given);
    const readBack = await read(first.path);
    const edited = inserting(readBack, 0, {
      source: "user",
      content: [{ type: "text", text: "Before all." }],
    });
    const second = await writeInto(join(home, "2"), edited);
    const before = itemIds(first.lines);
    const after = itemIds(second.lines);

    expect(after.slice(1)).toEqual(before);
    expect(before).not.toContain(after[0]);
  });
});

// The writer mints a usage record's response id and a compaction's response id by the step's place too, so a
// step inserted before a retained one would mint the id that retained one took; those ids are reserved as well.
test("a usage record or a compaction inserted before a retained one takes a response id of its own, and the retained one keeps its id at its new place", async () => {
  const given = foreign("text-turn.atif.jsonl");
  const counted = (text: string): Step => ({
    source: "agent",
    content: [{ type: "text", text }],
    metrics: { input_tokens: 7, output_tokens: 2 },
  });
  const compaction = (summary: string): Step => ({ source: "system", compaction: { summary } });
  const base = withSteps(given, (steps) => [
    ...steps.filter((step) => step.source === "user").slice(0, 1),
    counted("First count."),
    compaction("First summary."),
  ]);
  await withHome(async (home) => {
    const first = await writeInto(join(home, "1"), base);
    const readBack = await read(first.path);
    // The inserted count takes the retained count's place (1) and the inserted compaction the retained
    // compaction's (2): each would mint the id the retained one took at the first write.
    const edited = inserting(
      inserting(readBack, 1, counted("Inserted count.")),
      2,
      compaction("Inserted summary."),
    );
    const second = await writeInto(join(home, "2"), edited);
    const [retainedResponse] = idsOf(first.lines, "token_usage_record", "response_id");
    const [retainedCompaction] = idsOf(first.lines, "compacted", "compaction_response_id");
    const responses = idsOf(second.lines, "token_usage_record", "response_id");
    const compactions = idsOf(second.lines, "compacted", "compaction_response_id");

    expect(responses).toHaveLength(2);
    expect(responses[1]).toBe(retainedResponse ?? "");
    expect(responses[0]).not.toBe(retainedResponse);
    expect(compactions).toHaveLength(2);
    expect(compactions[1]).toBe(retainedCompaction ?? "");
    expect(compactions[0]).not.toBe(retainedCompaction);
  });
});

// A step's own `metrics.response_id` is written as given, so a fresh counted step before it would mint that very
// id; the given ids are reserved like the ones read from a rollout.
test("a fresh counted step before a step that names the response id the fresh one would mint takes another id, and the named one stands", async () => {
  const given = foreign("text-turn.atif.jsonl");
  const user = withSteps(given, (steps) =>
    steps.filter((step) => step.source === "user").slice(0, 1),
  );
  const counted = (text: string, responseId?: string): Step => ({
    source: "agent",
    content: [{ type: "text", text }],
    metrics: {
      input_tokens: 7,
      output_tokens: 2,
      ...(responseId === undefined ? {} : { response_id: responseId }),
    },
  });
  await withHome(async (home) => {
    const alone = await writeInto(
      join(home, "1"),
      withSteps(user, (steps) => [...steps, counted("Fresh.")]),
    );
    const [minted] = idsOf(alone.lines, "token_usage_record", "response_id");
    if (minted === undefined) throw new Error("no usage record");
    const both = await writeInto(
      join(home, "2"),
      withSteps(user, (steps) => [...steps, counted("Fresh."), counted("Given.", minted)]),
    );
    const ids = idsOf(both.lines, "token_usage_record", "response_id");

    expect(ids).toHaveLength(2);
    expect(ids[1]).toBe(minted);
    expect(ids[0]).not.toBe(minted);
  });
});

// A usage record no response claimed stays a context line the writer writes back as read; it may carry the very
// id a fresh counted step at its place would mint, so the context lines' ids are reserved like the steps'.
test("a kept usage record no response claimed keeps its response id, and a fresh counted step at its place takes another", async () => {
  const given = foreign("text-turn.atif.jsonl");
  const user = withSteps(given, (steps) =>
    steps.filter((step) => step.source === "user").slice(0, 1),
  );
  const counted: Step = {
    source: "agent",
    content: [{ type: "text", text: "Fresh." }],
    metrics: { input_tokens: 7, output_tokens: 2 },
  };
  await withHome(async (home) => {
    const learned = await writeInto(
      join(home, "1"),
      withSteps(user, (steps) => [...steps, counted]),
    );
    const record = learned.lines.find((line) => line.type === "token_usage_record");
    const minted = record?.payload.response_id;
    if (record === undefined || typeof minted !== "string") throw new Error("no usage record");
    const alone = await writeInto(join(home, "2"), user);
    const last = alone.lines.at(-1);
    if (last === undefined) throw new Error("an empty file");
    // Appended after the user message, the record finds no open response and reads back as a context line.
    appendFileSync(alone.path, `${JSON.stringify({ ...record, ordinal: last.ordinal + 1 })}\n`);
    const readBack = await read(alone.path);
    const both = await writeInto(join(home, "3"), inserting(readBack, 1, counted));
    const ids = idsOf(both.lines, "token_usage_record", "response_id");

    expect(ids).toHaveLength(2);
    expect(ids.filter((id) => id === minted)).toHaveLength(1);
    expect(new Set(ids).size).toBe(2);
  });
});

// A changed message is the ATIF's rendering under its retained id: the original's status and passthrough described
// the content as it was, and a profile's exemplar from a live rollout carries the one that described its own.
test("an edited or emptied message is written from the ATIF under its retained id alone, the passthrough of the original and of the exemplar left behind, while an untouched message keeps its own", async () => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
  const generated = {
    ...PROFILE,
    exemplars: await exemplars({
      sessionId: "",
      paths: ROLLOUTS.map((name) => join(FIXTURES, name)),
    }),
  };
  const agentEdited = (edit: (step: Step) => Step) =>
    withSteps(document, (steps) =>
      steps.map((step) => (step.source === "agent" ? edit(step) : step)),
    );
  const retexted = agentEdited((step) => ({
    ...step,
    content: (step.content ?? []).map((part) =>
      part.type === "text" ? { ...part, text: "Hello from the edit." } : part,
    ),
  }));
  const emptied = agentEdited((step) => ({ ...step, content: [] }));
  const assistant = (lines: readonly Line[]) =>
    items(lines).find((item) => item.role === "assistant");
  const rendered = (content: unknown[]) => ({
    type: "message",
    status: "completed",
    id: "msg_asst_1",
    role: "assistant",
    content,
  });
  await withHome(async (home) => {
    for (const [name, profile] of [
      ["fixture", PROFILE],
      ["generated", generated],
    ] as const) {
      const same = await writeInto(join(home, name, "1"), document, WORKSPACE, profile);
      const changed = await writeInto(join(home, name, "2"), retexted, WORKSPACE, profile);
      const cleared = await writeInto(join(home, name, "3"), emptied, WORKSPACE, profile);

      expect([name, assistant(same.lines)]).toEqual([
        name,
        expect.objectContaining({
          id: "msg_asst_1",
          internal_chat_message_metadata_passthrough: expect.objectContaining({
            content_item_kinds: ["unknown"],
          }),
        }),
      ]);
      expect([name, assistant(changed.lines)]).toEqual([
        name,
        rendered([{ type: "output_text", text: "Hello from the edit." }]),
      ]);
      expect([name, assistant(cleared.lines)]).toEqual([name, rendered([])]);
    }
  });
});

test("one document with a start time written twice gives the same file, and is the same document after", async () => {
  const document = await read(join(FIXTURES, "compaction.jsonl"));
  const edited = inserting(document, 4, {
    source: "agent",
    content: [{ type: "text", text: "Counted first." }],
    metrics: { input_tokens: 9, output_tokens: 2 },
    start_time: "2026-03-04T13:00:00.500Z",
    end_time: "2026-03-04T13:00:00.600Z",
  });
  const before = JSON.stringify(edited.trajectory);
  const uuids = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
  await withHome(async (home) => {
    const first = await writeInto(join(home, "1"), edited);
    const second = await writeInto(join(home, "2"), edited);

    expect(readFileSync(second.path, "utf8").replace(uuids, "(uuid)")).toBe(
      readFileSync(first.path, "utf8").replace(uuids, "(uuid)"),
    );
    expect(JSON.stringify(edited.trajectory)).toBe(before);
  });
});

test("a part prepended before the base instructions part leaves session_meta's base instructions the base text", async () => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
  const prepended = replacing(document, 0, (step) => ({
    ...step,
    content: [{ type: "text", text: "A note before." }, ...(step.content ?? [])],
  }));
  await withHome(async (home) => {
    const { lines } = await writeInto(home, prepended);

    expect(lines[0]?.payload.base_instructions).toMatchObject({
      text: "You are an example coding agent.",
    });
    expect(items(lines)[0]?.content).toEqual([
      { type: "input_text", text: "A note before." },
      { type: "input_text", text: "You are an example coding agent." },
    ]);
  });
});

test("a reasoning part that says nothing about being a summary is the full text: written as content, read back as such", async () => {
  const document = withSteps(foreign("text-turn.atif.jsonl"), (steps) => [
    ...steps,
    {
      source: "agent",
      content: [
        { type: "reasoning", reasoning: { text: "Full thought." } },
        { type: "text", text: "Said." },
      ],
      metrics: { input_tokens: 4, output_tokens: 1 },
      start_time: "2026-01-02T10:00:04Z",
      end_time: "2026-01-02T10:00:04Z",
    },
  ]);
  await withHome(async (home) => {
    const written = await writeInto(home, document);
    const reasoning = items(written.lines).find((item) => item.type === "reasoning");
    const back = await read(written.path);
    const part = back.trajectory.trajectories[0]?.steps.at(-1)?.content?.[0];

    expect(reasoning).toMatchObject({
      summary: [],
      content: [{ type: "reasoning_text", text: "Full thought." }],
    });
    expect(part).toMatchObject({ type: "reasoning", reasoning: { text: "Full thought." } });
    expect((part as { reasoning: { summarized?: boolean } }).reasoning.summarized).toBeUndefined();
  });
});

test("a changed trajectory id reaches the file name, session_meta, and every kept line that names the thread", async () => {
  const document = await read(join(FIXTURES, "tool-calls.jsonl"));
  const [root] = document.trajectory.trajectories;
  if (root === undefined) throw new Error("no trajectory");

  const id = "00000000-0000-4000-8000-00000000ffff";
  const renamed: SessionDocument = {
    ...document,
    trajectory: {
      ...document.trajectory,
      trajectories: [{ ...root, trajectory_id: id }],
      extensions: document.trajectory.extensions.map((entry) => ({ ...entry, trajectory_id: id })),
    },
  };
  await withHome(async (home) => {
    const written = await writeInto(home, renamed);
    const named = written.lines.flatMap((line) => {
      const payload = line.payload;
      const item = payload.item as Record<string, unknown> | undefined;

      return [payload.thread_id, payload.session_id, item?.thread_id].filter(
        (value) => value !== undefined,
      );
    });

    expect(written.sessionId).toBe(id);
    expect(basename(written.path)).toContain(id);
    expect(written.lines[0]?.payload).toMatchObject({ id, session_id: id });
    expect(named.length).toBeGreaterThan(3);
    expect(new Set(named)).toEqual(new Set([id]));
  });
});

test("metrics removed from the last response write no usage record; removed from one followed by another response, the file is refused", async () => {
  const document = await read(join(FIXTURES, "two-answers.jsonl"));
  const without = (at: number) =>
    withSteps(document, (steps) =>
      steps.map((step, index) => {
        if (index !== at) return step;

        const { metrics: _metrics, ...rest } = step;

        return rest;
      }),
    );
  await withHome(async (home) => {
    const { lines } = await writeInto(home, without(4));
    const records = lines
      .filter((line) => line.type === "token_usage_record")
      .map((line) => line.payload.response_id);

    expect(records).toEqual(["resp_0001"]);
    await expect(
      write(without(3), PROFILE, { home: join(home, "refused"), workspace: WORKSPACE }),
    ).rejects.toThrow("two agent steps in a row where the first has no metrics and no tool output");
  });
});

test("a part the store has no form for, and a profile without the exemplar a step needs, are refused by name", async () => {
  const document = foreign("text-turn.atif.jsonl");
  const { exemplars: _exemplars, ...rest } = PROFILE;
  const withoutExemplars = { ...rest, exemplars: {} } as Profile;
  const withData = withSteps(document, (steps) => [
    ...steps,
    { source: "agent", content: [{ type: "data", data: { answer: 42 } }] },
  ]);
  await withHome(async (home) => {
    await expect(write(document, withoutExemplars, { home, workspace: WORKSPACE })).rejects.toThrow(
      'no exemplar "session_meta"',
    );
    await expect(write(withData, PROFILE, { home, workspace: WORKSPACE })).rejects.toThrow(
      'a "data" part has no Codex item',
    );
    await expect(
      write({ ...document, trajectory: { ...document.trajectory, trajectories: [] } }, PROFILE, {
        home,
        workspace: WORKSPACE,
      }),
    ).rejects.toThrow("the document holds no trajectory");
  });
});

/** The step with its first kept item's id blanked. */
function withBlankItemId(step: Step): Step {
  const own = extensionOf<StepExtension>(step);
  const [kept, ...rest] = own?.items ?? [];
  if (own === undefined || kept === undefined) throw new Error("the step keeps an item");

  const items = [{ ...kept, item: { ...kept.item, id: "" } }, ...rest];

  return {
    ...step,
    extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { ...own, items } as unknown as JsonObject },
  };
}

/** The compaction step with its summary entry's id blanked. */
function withBlankSummaryId(step: Step): Step {
  const compacted = extensionOf<CompactionExtension>(step)?.compacted;
  const history = compacted?.payload.replacement_history ?? [];
  const summary = history.at(-1);
  if (compacted === undefined || summary === undefined) throw new Error("the step is a compaction");

  const payload = {
    ...compacted.payload,
    replacement_history: [...history.slice(0, -1), { ...summary, id: "" }],
  };

  return {
    ...step,
    extensions: {
      [VERBATIM_EXTENSION_NAMESPACE]: {
        compacted: { ...compacted, payload },
      } as unknown as JsonObject,
    },
  };
}

// The base item (outside every history) gets an empty id, and so does the summary entry: with the lookup keyed on
// the string alone the summary would inherit the base item's number 1; keyed on a non-empty id it takes the next.
test("an empty id retains nothing: a summary entry with an empty id takes a new number, never a blank line's", async () => {
  const document = await read(join(FIXTURES, "compaction.jsonl"));
  const blanked = withSteps(document, (steps) =>
    steps.map((step, index) => {
      if (index === 0) return withBlankItemId(step);

      return index === 5 ? withBlankSummaryId(step) : step;
    }),
  );
  await withHome(async (home) => {
    const { lines } = await writeInto(home, blanked);
    const entries = lines.find((line) => line.type === "compacted")?.payload
      .replacement_history_metadata as { history_sequence: number }[];

    expect(lines[1]?.payload.id).toBe("");
    expect(entries.map((entry) => entry.history_sequence)).toEqual([2, 3, 4, 6]);
  });
});

test("a kept call that sits after its step's usage line is no longer in file order: the step writes by the cursor and reads back as one", async () => {
  const document = await read(join(FIXTURES, "tool-calls.jsonl"));
  const moved = withSteps(document, (steps) =>
    steps.map((step, index) => {
      if (index !== 4) return step;

      const own = extensionOf<StepExtension>(step);
      const usage = own?.usage?.line.ordinal;
      if (own === undefined || usage === undefined) throw new Error("step 4 keeps a usage record");

      const items = own.items.map((kept, i) =>
        i === own.items.length - 1 ? { ...kept, line: { ...kept.line, ordinal: usage + 1 } } : kept,
      );

      return {
        ...step,
        extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { ...own, items } as unknown as JsonObject },
      };
    }),
  );
  await withHome(async (home) => {
    const written = await writeInto(home, moved);
    const back = await read(written.path);

    expectReadsBackAs(back, moved);
    expect(stepsOf(back)).toHaveLength(stepsOf(document).length);
  });
});
