// The fixture side every claude-code test shares: the hand-authored home, the profile, and a scratch home that is
// removed however the test ends.

import { expect } from "bun:test";
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { mkdtempDisposable } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { rootTrajectory } from "../../../../src/atif/document/model.ts";
import { VERBATIM_EXTENSION_NAMESPACE } from "../../../../src/atif/document/records.ts";
import { parseAtifV2 } from "../../../../src/atif/v2/read.ts";
import { harness } from "../../../../src/harnesses/claude-code/harness/harness.ts";
import {
  isChainKind,
  type Row,
  SESSION_FILE_SUFFIX,
  type StoreRow,
} from "../../../../src/harnesses/claude-code/harness/records.ts";
import { writeRows, writeSession } from "../../../../src/harnesses/claude-code/session/write.ts";
import { readRows } from "../../../../src/harnesses/claude-code/store/rows.ts";
import type {
  Placement,
  SessionDocument,
  SessionFiles,
  SessionTarget,
} from "../../../../src/harnesses/contract/records.ts";
import {
  fillProfile,
  localDate,
  rendererOf,
  slotValues,
} from "../../../../src/profile/measure/slots.ts";
import type { Profile, SlotValues } from "../../../../src/profile/store/records.ts";
import type { JsonObject } from "../../../../src/shared/json.ts";
import { fixtureProfile } from "../../../helpers/profile/fixtures.ts";
import { contentViolationsOf, violationsOf } from "../store/invariants.ts";

const ROOT = resolve(import.meta.dir, "..", "..", "..", "fixtures", "sessions", "claude-code");

// The model the hand-authored fixture profile is keyed by, which its filled body names unless a test names another.
const PROBE_MODEL = "probe-model";

/** The example session id the full fixture uses. */
export const SESSION_ID = "11111111-1111-4111-8111-111111111111";

/** The example subagent id the full fixture uses. */
export const AGENT_ID = "aaaa000000000001";

/** The example workspace the full fixture's rows claim. */
export const WORKSPACE = "/home/example/project";

/** The hand-authored home holding one session with one sidechain. */
export const FULL_HOME = join(ROOT, "full", "home");

/** The session file inside the full home. */
export const FULL_SESSION = join(
  FULL_HOME,
  "projects",
  "-home-example-project",
  `${SESSION_ID}.jsonl`,
);

/** The sidechain transcript and its meta file inside the full home. */
export const FULL_SIDECHAIN = join(
  FULL_HOME,
  "projects",
  "-home-example-project",
  SESSION_ID,
  "subagents",
  `agent-${AGENT_ID}.jsonl`,
);

/** The example session id the several-block home uses. */
export const SEVERAL_BLOCK_SESSION_ID = "44444444-4444-4444-8444-444444444444";

/**
 * The hand-authored home whose responses are rows of several blocks, each its response's only row: a four-block
 * row (two thinkings, two calls), a two-block row (a thinking, a text), and a five-block row on the sidechain; a
 * real store holds such rows under a write path no probe drives (GAPS `several-block-row`).
 */
export const SEVERAL_BLOCK_HOME = join(ROOT, "several-block-rows", "home");

/** The session file inside the several-block home. */
export const SEVERAL_BLOCK_SESSION = join(
  SEVERAL_BLOCK_HOME,
  "projects",
  "-home-example-project",
  `${SEVERAL_BLOCK_SESSION_ID}.jsonl`,
);

/** The sidechain transcript inside the several-block home; its meta file sits beside it. */
export const SEVERAL_BLOCK_SIDECHAIN = join(
  SEVERAL_BLOCK_HOME,
  "projects",
  "-home-example-project",
  SEVERAL_BLOCK_SESSION_ID,
  "subagents",
  "agent-bbbb000000000001.jsonl",
);

/** A hand-authored ATIF document from another harness. */
export const FOREIGN_ATIF = join(ROOT, "foreign.atif.jsonl");

/** The foreign fixture's document as given, with no blobs, since it names no image. */
export function foreignDocument(): SessionDocument {
  return { trajectory: parseAtifV2(readFileSync(FOREIGN_ATIF, "utf8")).document, blobs: new Map() };
}

/** A hand-authored ATIF document whose model created, updated, and deleted tasks, then read a file past the reminder's count. */
export const TASKS_ATIF = join(ROOT, "tasks.atif.jsonl");

/** The hand-authored profile for the fixture's store version, under the current probe digest so it reads as current. */
export function profile(): Profile {
  return fixtureProfile(harness);
}

/**
 * The fixture profile with its slots filled for `placement`, as the profile module hands it to the derive; the
 * caller's `fixed` values win, and the shell defaults where the environment names none.
 */
export function filledProfile(placement: Placement, fixed: SlotValues = {}): Profile {
  const env = { ...process.env, SHELL: process.env.SHELL ?? "/bin/bash" };
  const values = {
    ...slotValues({
      ...placement,
      model: fixed.model ?? PROBE_MODEL,
      date: fixed.date ?? localDate(),
      env,
    }),
    ...fixed,
  };

  return fillProfile(profile(), values, rendererOf(harness));
}

/** `value` with this plug-in's own extension namespace removed throughout, so what the reader exposes compares alone. */
export function withoutNamespace<T>(value: T): T {
  if (Array.isArray(value)) return value.map(withoutNamespace) as T;
  if (typeof value !== "object" || value === null) return value;

  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (key === "extensions" && !Array.isArray(item)) {
      const { [VERBATIM_EXTENSION_NAMESPACE]: _own, ...rest } = item as Record<string, unknown>;
      if (Object.keys(rest).length > 0) result[key] = rest;
    } else {
      result[key] = withoutNamespace(item);
    }
  }

  return result as T;
}

/** Runs `body` with a scratch directory that is removed on every path. */
export async function withScratch<T>(body: (dir: string) => T | Promise<T>): Promise<T> {
  await using scratch = await mkdtempDisposable(join(tmpdir(), "verbatim-claude-code-"));

  return await body(scratch.path);
}

/** The rows of a session file, through the store's own reader, so a row the store would refuse fails the test. */
export async function rowsOf<T>(path: string): Promise<T[]> {
  return (await readRows(path)).map(({ row }) => row as unknown as T);
}

/** Writes `document` and fails the test unless every file written holds together and carries the document. */
export async function writeChecked(
  document: SessionDocument,
  profile: Profile,
  target: SessionTarget,
): Promise<SessionFiles> {
  const written = await writeSession(document, profile, target);
  const files = written.paths.filter((file) => SESSION_FILE_SUFFIX.test(file));
  for (const path of files) {
    expect(violationsOf(path, written.paths[0])).toEqual([]);
  }

  // The writer puts the session's file first and each sidechain's after it in document order, wherever the
  // session sits in the document.
  const main = rootTrajectory(document.trajectory);
  const sidechains = files.slice(1);
  for (const trajectory of document.trajectory.trajectories) {
    const one = { ...document.trajectory, trajectories: [trajectory] };
    const file = trajectory === main ? files[0] : sidechains.shift();
    expect(contentViolationsOf(one, file ?? "")).toEqual([]);
  }
  expect(sidechains).toEqual([]);

  return written;
}

/** A row with the fields a chain of rows is linked by. */
export interface LinkedRow {
  readonly type: string;
  readonly uuid?: string;
  readonly parentUuid?: string | null;
}

/** `rows` with every chain row's parent set to the chain row before it, as the store links a file. */
export function chained<T extends LinkedRow>(rows: readonly T[]): T[] {
  let previous: string | null = null;

  return rows.map((row) => {
    if (!isChainKind(row.type)) return row;

    const linked = { ...row, parentUuid: previous };
    previous = row.uuid ?? null;

    return linked;
  });
}

function metaPathOf(transcript: string): string {
  return transcript.replace(SESSION_FILE_SUFFIX, ".meta.json");
}

/**
 * A home derived from the fixture under `home`: the main transcript and the sidechain's meta copied byte for byte,
 * the sidechain's rows as given; the main file's path comes back for the reader.
 */
export async function derivedSession(home: string, rows: readonly StoreRow[]): Promise<string> {
  const main = join(home, relative(FULL_HOME, FULL_SESSION));
  const sidechain = join(home, relative(FULL_HOME, FULL_SIDECHAIN));
  await writeRows(sidechain, rows);
  copyFileSync(FULL_SESSION, main);
  copyFileSync(metaPathOf(FULL_SIDECHAIN), metaPathOf(sidechain));

  return main;
}

// The row among `rows` holding the call a result answers, which the result's source field names.
function callRowOf(rows: readonly Row[], callId: unknown): Row | undefined {
  return rows.find(
    (row) =>
      row.type === "assistant" &&
      row.message.content.some((block) => block.type === "tool_use" && block.id === callId),
  );
}

/**
 * `rows` in the measured one-block form, the control for a session of several-block response rows: each
 * assistant row's blocks one row apiece at their index, the uuid suffixed past the first, the chain relinked, and
 * every result's source the row that now holds its call.
 */
export function oneBlockRows(rows: readonly Row[]): Row[] {
  const split = chained(
    rows.flatMap((row): Row[] => {
      if (row.type !== "assistant") return [row];

      return row.message.content.map((block, index) => ({
        ...row,
        message: { ...row.message, content: [block] },
        apiBlockIndex: index,
        uuid: index === 0 ? row.uuid : `${row.uuid}-${index}`,
      }));
    }),
  );

  return split.map((row) => {
    if (row.type !== "user" || typeof row.message.content === "string") return row;

    const [block] = row.message.content;
    if (block?.type !== "tool_result") return row;

    return { ...row, sourceToolAssistantUUID: callRowOf(split, block.tool_use_id)?.uuid };
  });
}

/**
 * The several-block home's session in the one-block form (oneBlockRows), written under `home` with its sidechain
 * and the sidechain's meta file; the main file's path comes back for the reader.
 */
export async function oneBlockSession(home: string): Promise<string> {
  const main = join(home, relative(SEVERAL_BLOCK_HOME, SEVERAL_BLOCK_SESSION));
  const sidechain = join(home, relative(SEVERAL_BLOCK_HOME, SEVERAL_BLOCK_SIDECHAIN));
  await writeRows(main, oneBlockRows(await rowsOf<Row>(SEVERAL_BLOCK_SESSION)));
  await writeRows(sidechain, oneBlockRows(await rowsOf<Row>(SEVERAL_BLOCK_SIDECHAIN)));
  copyFileSync(metaPathOf(SEVERAL_BLOCK_SIDECHAIN), metaPathOf(sidechain));

  return main;
}

/** The sidechain transcript among the paths a write returned. */
export function sidechainPathOf(paths: readonly string[]): string {
  return paths.find((path) => /subagents\/agent-[^/]+\.jsonl$/.test(path)) ?? "";
}

/** A placement under a scratch directory with the three settings files the request reads, and a writer for any of them. */
export interface SettingsPlacement {
  readonly placement: Placement;

  /** The user file under the config directory, the project and local files under the workspace's `.claude`. */
  readonly files: { readonly user: string; readonly project: string; readonly local: string };

  /** Writes `settings` to `file` as JSON, a string as it is, or removes the file for nothing. */
  readonly set: (file: string, settings: JsonObject | string | undefined) => void;
}

/** The settings placement under `scratch`: a config directory and a workspace of its own, nothing in them yet. */
export function settingsPlacement(scratch: string): SettingsPlacement {
  const home = join(scratch, "cfg");
  const workspace = join(scratch, "work");
  mkdirSync(home, { recursive: true });
  mkdirSync(workspace, { recursive: true });

  return {
    placement: { home, osHome: scratch, workspace, tree: workspace },
    files: {
      user: join(home, "settings.json"),
      project: join(workspace, ".claude", "settings.json"),
      local: join(workspace, ".claude", "settings.local.json"),
    },
    set: (file, settings) => {
      if (settings === undefined) {
        rmSync(file, { force: true });
        return;
      }
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, typeof settings === "string" ? settings : JSON.stringify(settings));
    },
  };
}
