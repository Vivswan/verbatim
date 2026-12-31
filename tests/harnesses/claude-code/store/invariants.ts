// What every session file this store accepts has, whatever rows were kept, rendered, or added, as a list of
// violations by name: every reference the store's schema lists names a row the file holds, every chain link names
// a row before it (a branch the harness left hangs from an earlier row too, GAPS forked-chain), a result sits with
// its call before the next boundary, a sidechain's rows are marked, and what the writer took from the document is
// in the rows. Tool input and text are opaque, as the schema says. A writer that
// regenerated some rows and not the references to them would pass every content test and fail here;
// invariants.test.ts beside this file sees each check fail by name.

import { existsSync, readFileSync } from "node:fs";
import { getInUnsafe } from "@thi.ng/paths";
import { maxBy } from "es-toolkit";
import type { AtifTrajectory, Step } from "../../../../src/atif/document/records.ts";
import type { ReferenceField } from "../../../../src/harnesses/claude-code/harness/records.ts";
import {
  COMPACT_BOUNDARY,
  isChainKind,
  isSyntheticRow,
  RESULT_CALL_FIELD,
  RESULT_SOURCE_FIELD,
  referencesOf,
} from "../../../../src/harnesses/claude-code/harness/records.ts";
import { deadLinesOf } from "../../../../src/harnesses/claude-code/store/chain.ts";
import {
  callIdsOf,
  recordedBlocksOf,
} from "../../../../src/harnesses/claude-code/store/retained.ts";
import { isJsonObject } from "../../../../src/shared/json.ts";
import { metaPathOf } from "../../../helpers/sessions/claude_code.ts";

// The chain row kind that carries each block kind; a wire message a side row carries is not a row of the chain.
const BLOCK_ROWS = { tool_use: "assistant", tool_result: "user" } as const;

// The one field of a sidechain's meta file that names the call that spawned it.
const META_CALL_FIELD = "toolUseId";

type Json = Record<string, unknown>;

interface Row extends Json {
  readonly type: string;
  readonly uuid?: string;
  readonly parentUuid?: string | null;
  readonly logicalParentUuid?: string;
  readonly isSidechain?: boolean;
  readonly agentId?: string;
  readonly message?: Json;
}

interface Block extends Json {
  readonly type?: string;
  readonly id?: string;
  readonly text?: string;
}

// The file's lines, each its own row; a blank line is named, since the store never writes one and a writer that
// did would be the defect. Bun.JSONL.parseChunk parses such a file too, but skips an interior blank line, which
// is the one input this checker exists to name, so the lines are split here.
function rowsOf(path: string): { readonly rows: Row[]; readonly blank: string[] } {
  const rows: Row[] = [];
  const blank: string[] = [];
  const lines = readFileSync(path, "utf8").split("\n");
  if (lines.at(-1) === "") lines.pop();
  for (const [index, line] of lines.entries()) {
    if (line.trim() === "") blank.push(`line ${index + 1}: blank line`);
    else rows.push(JSON.parse(line) as Row);
  }

  return { rows, blank };
}

// The blocks of one kind a row carries on the chain, for the rules that read a row's calls or results; a file's call
// ids come from callIdsOf.
function chainBlocksOf(row: Row, kind: keyof typeof BLOCK_ROWS): readonly Block[] {
  if (row.type !== BLOCK_ROWS[kind]) return [];

  return (recordedBlocksOf(row) as readonly Block[]).filter((block) => block.type === kind);
}

function isBoundary(row: Row): boolean {
  return row.type === "system" && row.subtype === COMPACT_BOUNDARY;
}

// Where a link points: at a row before it in the file (the chain the harness resumes, or a branch it left, both
// hang backward), at a row after it, or at no row of the file.
function linkedBefore(
  link: string | null,
  known: ReadonlySet<string>,
  earlier: ReadonlySet<string>,
  field: string,
): string | undefined {
  if (link === null || earlier.has(link)) return undefined;

  return known.has(link) ? `${field} names a row after it` : `${field} names no row`;
}

// A chain row on the chain the reader takes hangs from a row before it, or from none; a boundary hangs from nothing
// and names a row before it as its logical parent, or none when it opens the file. A row off the chain
// (store/chain.ts) keeps the link it was read with, whatever that names.
function linkViolation(
  row: Row,
  known: ReadonlySet<string>,
  earlier: ReadonlySet<string>,
): string | undefined {
  const parent = row.parentUuid ?? null;
  if (!isBoundary(row)) return linkedBefore(parent, known, earlier, "parentUuid");
  if (parent !== null) return "boundary parentUuid is not null";

  return linkedBefore(row.logicalParentUuid ?? null, known, earlier, "logicalParentUuid");
}

function linkViolations(rows: readonly Row[]): string[] {
  const violations: string[] = [];
  const known = new Set(
    rows.flatMap((row) => (isChainKind(row.type) && row.uuid !== undefined ? [row.uuid] : [])),
  );
  const dead = deadLinesOf(rows);
  const earlier = new Set<string>();
  for (const [index, row] of rows.entries()) {
    if (!isChainKind(row.type)) continue;

    if (typeof row.uuid !== "string") violations.push(`row ${index + 1}: no uuid`);
    if (earlier.has(row.uuid ?? ""))
      violations.push(`row ${index + 1}: duplicate uuid ${row.uuid}`);
    const violation = dead.has(index + 1) ? undefined : linkViolation(row, known, earlier);
    if (violation !== undefined) violations.push(`row ${index + 1}: ${violation}`);
    earlier.add(row.uuid ?? "");
  }

  return violations;
}

/** What the file holds for references to name: its chain rows by uuid, its requests by id, and where each row sits. */
interface Named {
  readonly chain: ReadonlySet<string>;
  readonly requests: ReadonlySet<string>;
  readonly calls: ReadonlySet<string>;
  readonly position: ReadonlyMap<string, number>;
}

function namedIn(rows: readonly Row[]): Named {
  return {
    chain: new Set(rows.filter((row) => isChainKind(row.type)).map((row) => row.uuid ?? "")),
    requests: new Set(
      rows.filter((row) => row.type === "api-request").map((row) => String(row.id)),
    ),
    calls: new Set(rows.flatMap(callIdsOf)),
    position: new Map(rows.map((row, index) => [row.uuid ?? "", index])),
  };
}

function valuesOf(value: unknown, list: boolean | undefined): unknown[] {
  if (list !== true) return [value];

  return Array.isArray(value) ? value : [];
}

function holderOf(target: ReferenceField["target"], known: Named): ReadonlySet<string> {
  if (target === "request") return known.requests;

  return target === "call" ? known.calls : known.chain;
}

// One reference: it names a row or request the file holds, and a preserved row sits before its boundary.
function referenceViolation(
  field: ReferenceField,
  named: unknown,
  index: number,
  known: Named,
): string | undefined {
  if (named === undefined || named === null) return undefined;

  const target = String(named);
  if (!holderOf(field.target, known).has(target)) return `${field.path} names no ${field.target}`;
  if (field.before === true && (known.position.get(target) ?? Infinity) > index) {
    return `preserved ${target} sits after the boundary`;
  }

  return undefined;
}

// The reference fields another rule owns: the chain links are the link rule's, and the source link of a result row
// off the chain the reader takes (deadLinesOf) is the one it was read with, which may name no row of the file, as
// its parent link may.
function ownedElsewhere(
  field: { readonly path: string },
  line: number,
  dead: ReadonlySet<number>,
): boolean {
  if (field.path === "parentUuid" || field.path === "logicalParentUuid") return true;

  return field.path === RESULT_SOURCE_FIELD && dead.has(line);
}

// Every reference field the schema lists for the row's kind; payloads the schema does not list are opaque.
function referenceViolations(rows: readonly Row[]): string[] {
  const violations: string[] = [];
  const known = namedIn(rows);
  const dead = deadLinesOf(rows);
  for (const [index, row] of rows.entries()) {
    for (const field of referencesOf(row.type)) {
      if (ownedElsewhere(field, index + 1, dead)) continue;

      for (const named of valuesOf(getInUnsafe<unknown>(row, field.path), field.list)) {
        const violation = referenceViolation(field, named, index, known);
        if (violation !== undefined) violations.push(`row ${index + 1}: ${violation}`);
      }
    }
  }

  return violations;
}

/** Where a call was made: the count of boundaries passed before it. */
type CallSites = Map<string, number>;

// A result answers a call already written, within the same stretch between boundaries.
function resultViolation(block: Block, calls: CallSites, boundaries: number): string | undefined {
  const id = String(block[RESULT_CALL_FIELD] ?? "");
  const site = calls.get(id);
  if (site === undefined) return `tool_result ${id} answers no earlier call`;

  return site === boundaries ? undefined : `tool_result ${id} sits past a boundary after its call`;
}

// A result row's source is named, and it is the assistant row that made its call, not any row.
function sourceViolation(row: Row, block: Block, rows: readonly Row[]): string | undefined {
  const source = row[RESULT_SOURCE_FIELD];
  if (typeof source !== "string") {
    return `tool_result ${String(block[RESULT_CALL_FIELD])} names no source row`;
  }

  const made = rows.find((candidate) => candidate.uuid === source);
  const carries =
    made !== undefined &&
    chainBlocksOf(made, "tool_use").some((own) => own.id === block[RESULT_CALL_FIELD]);

  return carries
    ? undefined
    : `${RESULT_SOURCE_FIELD} does not carry call ${String(block[RESULT_CALL_FIELD])}`;
}

function resultRowViolations(
  row: Row,
  block: Block,
  rows: readonly Row[],
  calls: CallSites,
  boundaries: number,
): string[] {
  return [resultViolation(block, calls, boundaries), sourceViolation(row, block, rows)].flatMap(
    (violation) => (violation === undefined ? [] : [violation]),
  );
}

// One row's result violations: every result answers an earlier call within its stretch, and the row's source
// names the row holding its first result's call (a row of several results names one: GAPS
// several-block-result-row).
function rowResultViolations(
  row: Row,
  rows: readonly Row[],
  calls: CallSites,
  boundaries: number,
  sourced: boolean,
): string[] {
  return chainBlocksOf(row, "tool_result").flatMap((result, rank) =>
    rank === 0 && sourced
      ? resultRowViolations(row, result, rows, calls, boundaries)
      : (resultViolation(result, calls, boundaries) ?? []),
  );
}

// A result row off the chain the reader takes (deadLinesOf) keeps the source link it was read with, which may name
// no row of the file, as it keeps its parent link; the chain's own rows name the row holding their call.
function resultViolations(rows: readonly Row[]): string[] {
  const violations: string[] = [];
  const calls: CallSites = new Map();
  const dead = deadLinesOf(rows);
  let boundaries = 0;
  for (const [index, row] of rows.entries()) {
    if (isBoundary(row)) boundaries += 1;
    for (const call of chainBlocksOf(row, "tool_use")) {
      if (call.id !== undefined) calls.set(call.id, boundaries);
    }
    const sourced = !dead.has(index + 1);
    for (const violation of rowResultViolations(row, rows, calls, boundaries, sourced)) {
      violations.push(`row ${index + 1}: ${violation}`);
    }
  }

  return violations;
}

function sidechainViolations(rows: readonly Row[], sidechain: boolean): string[] {
  const violations: string[] = [];
  for (const [index, row] of rows.entries()) {
    if (!isChainKind(row.type)) continue;

    if (row.isSidechain !== sidechain)
      violations.push(`row ${index + 1}: isSidechain is not ${sidechain}`);
    if (sidechain && typeof row.agentId !== "string")
      violations.push(`row ${index + 1}: no agentId`);
  }

  return violations;
}

// A sidechain's meta file names the call that spawned it under this field; an unlinked one (an in-process
// teammate's, a forked skill's; GAPS `unlinked-sidechain`) has no key for it, and anything else there is the store's fault.
function metaViolations(path: string, mainRows: readonly Row[]): string[] {
  const metaPath = metaPathOf(path);
  if (!existsSync(metaPath)) return [];

  let meta: unknown;
  try {
    meta = JSON.parse(readFileSync(metaPath, "utf8"));
  } catch {
    return ["meta: not JSON"];
  }
  if (!isJsonObject(meta)) return ["meta: not a JSON object"];
  if (!(META_CALL_FIELD in meta)) return [];

  const call = meta[META_CALL_FIELD];
  if (typeof call !== "string") return [`meta: ${META_CALL_FIELD} is no string`];

  const calls = new Set(mainRows.flatMap(callIdsOf));

  return calls.has(call) ? [] : [`meta: ${META_CALL_FIELD} ${call} names no call of the session`];
}

/**
 * Every way the file at `path` fails to hold together, by name; empty when it holds. A sidechain's meta file is
 * checked against `mainPath`, the session it belongs to.
 */
export function violationsOf(path: string, mainPath?: string): string[] {
  const { rows, blank } = rowsOf(path);
  const sidechain = path.includes("/subagents/");
  if (sidechain && mainPath !== undefined) {
    const meta = metaViolations(path, rowsOf(mainPath).rows);

    return [...blank, ...violationsOfRows(rows, true), ...meta];
  }

  return [...blank, ...violationsOfRows(rows, sidechain)];
}

function violationsOfRows(rows: readonly Row[], sidechain: boolean): string[] {
  return [
    ...linkViolations(rows),
    ...referenceViolations(rows),
    ...resultViolations(rows),
    ...sidechainViolations(rows, sidechain),
  ];
}

function usageOf(row: Row): Json {
  const usage = row.message?.usage;

  return isJsonObject(usage) ? usage : {};
}

function number(value: unknown): number {
  return typeof value === "number" ? value : 0;
}

// The row of a response the reader takes the counts from: the one with the highest block index (the reader
// refuses a repeated index), each row of a response carrying its own usage.
function lastRowOf(group: readonly Row[]): Row | undefined {
  return maxBy(group, (row) => number(row.apiBlockIndex));
}

// The output a usage stands for: the thinking tokens the row counts apart are inside it (session/counts.ts), so
// a step below its row's raw output, or below the thinking count, is still a violation.
function outputOf(usage: Record<string, unknown>): number {
  const details = isJsonObject(usage.output_tokens_details) ? usage.output_tokens_details : {};

  return Math.max(number(usage.output_tokens), number(details.thinking_tokens));
}

// The agent steps of the trajectory against the response rows on the chain the reader takes (store/chain.ts; a
// response on a branch the harness left is no step, nor is the harness's own synthetic row), in order: the counts
// the step speaks for and the text of every text part are in the rows.
function contentViolations(steps: readonly Step[], rows: readonly Row[]): string[] {
  const violations: string[] = [];
  const responses: Row[][] = [];
  const dead = deadLinesOf(rows);
  for (const [index, row] of rows.entries()) {
    if (row.type !== "assistant" || isSyntheticRow(row) || dead.has(index + 1)) continue;

    const last = responses.at(-1);
    if (last !== undefined && last[0]?.message?.id === row.message?.id) last.push(row);
    else responses.push([row]);
  }

  const agents = steps.filter((step) => step.source === "agent");
  if (agents.length !== responses.length) {
    return [`${agents.length} agent steps against ${responses.length} responses`];
  }

  agents.forEach((step, index) => {
    const group = responses[index] ?? [];
    const usage = usageOf(lastRowOf(group) ?? { type: "assistant" });
    const metrics = step.metrics;
    const total =
      number(usage.input_tokens) +
      number(usage.cache_read_input_tokens) +
      number(usage.cache_creation_input_tokens);
    const checks: [string, number | undefined, number][] = [
      ["input_tokens", metrics?.input_tokens, total],
      ["output_tokens", metrics?.output_tokens, outputOf(usage)],
      ["cache_read_tokens", metrics?.cache_read_tokens, number(usage.cache_read_input_tokens)],
      [
        "cache_write_tokens",
        metrics?.cache_write_tokens,
        number(usage.cache_creation_input_tokens),
      ],
    ];
    for (const [name, spoken, written] of checks) {
      if (spoken !== undefined && spoken !== written) {
        violations.push(`agent step ${index + 1}: ${name} ${spoken} written as ${written}`);
      }
    }

    const texts = group
      .flatMap((row) => recordedBlocksOf(row) as readonly Block[])
      .flatMap((block) => (block.type === "text" ? [block.text] : []));
    for (const part of step.content ?? []) {
      if (part.type === "text" && !texts.includes(part.text)) {
        violations.push(
          `agent step ${index + 1}: text ${JSON.stringify(part.text.slice(0, 40))} is not in its rows`,
        );
      }
    }
  });

  return violations;
}

/** The main trajectory's steps, none for a trajectory without one. */
export function mainSteps(trajectory: AtifTrajectory): readonly Step[] {
  return trajectory.trajectories[0]?.steps ?? [];
}

/** Every way the main file at `path` fails to carry what `document`'s main trajectory says, by name. */
export function contentViolationsOf(document: AtifTrajectory, path: string): string[] {
  return contentViolations(mainSteps(document), rowsOf(path).rows);
}
