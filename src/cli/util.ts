// What every command shares: the one place a command's failure becomes a stderr line and an exit code, and the
// settling of a harness reference against the plug-ins and the installed binary.

import { mkdir, mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import type { Blobs } from "../atif/blobs.ts";
import { UnwritableDocumentError } from "../atif/model.ts";
import type { AtifFile } from "../atif/read.ts";
import type {
  AtifTrajectory,
  BlobReference,
  ContentPart,
  MediaPart,
  Modifiable,
  Sha256Urn,
} from "../atif/records.ts";
import { isMissing } from "../fs.ts";
import type { Placement, SessionDocument } from "../harnesses/records.ts";
import {
  type Binary,
  isDefaultLayout,
  type Harness as Plugin,
  parseHarnessRef,
  printHarnessRef,
} from "../harnesses/records.ts";
import { HARNESSES } from "../harnesses/registry.ts";
import { buildProfile } from "../profile/build.ts";
import { temporaryBinary } from "../profile/prefetch.ts";
import type { ProbeFile } from "../profile/probe/records.ts";
import { cacheRoot, type Profile } from "../profile/records.ts";
import { MissingProfileError, readProfile, writeProfile } from "../profile/store.ts";
import type { HarnessId } from "../request/records.ts";
import type { FenceChoice } from "../sandbox/fence/records.ts";
import type { HomeLayout } from "../sandbox/records.ts";
import { within } from "../sandbox/util.ts";
import { EXIT_DRIFT, EXIT_USAGE } from "./records.ts";

const FENCES: readonly FenceChoice[] = ["auto", "bwrap", "unshare", "container", "none"];
const ROOT_NAMES: Readonly<Record<keyof Placement, string>> = {
  home: "harness home",
  osHome: "OS home",
  workspace: "workspace",
};
const NOTICES_GIVEN = new Set<string>();

/** The option every runner takes. */
export const ISOLATE_OPTION = { isolate: { type: "string" } } as const;

/** A binary to run, released when done: the installed one (nothing to release) or one fetched for the call. */
export type HeldBinary = Binary & AsyncDisposable;

/** A reference settled: the plug-in, the version it means, and the installed binary when it is of that version. */
export interface ResolvedHarness {
  readonly plugin: Plugin;
  readonly harness: HarnessId;
  readonly binary?: Binary;
}

/**
 * Run a command's body; any error it throws is printed as `verbatim <name>: <message>`: a document no drop makes
 * writable exits as a refusal does, since the input is at fault, and any other error as a usage refusal.
 *
 * @returns the body's exit code, 1 after an unwritable document, or 2 after a refusal
 */
export async function runCommand(name: string, body: () => Promise<number>): Promise<number> {
  try {
    return await body();
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    process.stderr.write(`verbatim ${name}: ${error.message}\n`);
    return error instanceof UnwritableDocumentError ? EXIT_DRIFT : EXIT_USAGE;
  }
}

/**
 * The plug-in a harness name means.
 *
 * @throws {Error} no plug-in has the name
 */
export function pluginNamed(name: string): Plugin {
  const plugin = HARNESSES.find((candidate) => candidate.name === name);
  if (plugin === undefined) {
    throw new Error(`unknown harness ${JSON.stringify(name)}; \`verbatim harnesses\` lists them`);
  }

  return plugin;
}

/**
 * Settle a reference in the CLI grammar: no version means the installed binary's.
 *
 * @throws {Error} the reference is malformed, names no plug-in, names no version with no binary installed, or
 * names `latest`, which only `prefetch` settles
 */
export async function resolveHarness(text: string): Promise<ResolvedHarness> {
  const ref = parseHarnessRef(text);
  const plugin = pluginNamed(ref.name);
  const installed = await plugin.launch.binary();

  if (ref.version === undefined) {
    if (installed === undefined) {
      throw new Error(`no installed ${ref.name} binary; name a version as ${ref.name}@<version>`);
    }

    return { plugin, harness: { name: ref.name, version: installed.version }, binary: installed };
  }

  if (ref.version === "latest") {
    throw new Error(
      `@latest is settled by prefetch; run \`verbatim prefetch ${ref.name}@latest\`, then name the version it prints`,
    );
  }

  const harness = { name: ref.name, version: ref.version };

  return installed?.version === ref.version
    ? { plugin, harness, binary: installed }
    : { plugin, harness };
}

/** A notice line on stderr, prefixed as the tool's; a line already given in this process is not repeated. */
export function notice(line: string): void {
  if (NOTICES_GIVEN.has(line)) return;
  NOTICES_GIVEN.add(line);
  process.stderr.write(`verbatim: ${line}\n`);
}

/**
 * The fence `--isolate` names; `auto` when absent.
 *
 * @throws {Error} the value is not a fence name
 */
export function fenceChoice(value: string | undefined): FenceChoice {
  if (value === undefined) return "auto";
  const found = FENCES.find((fence) => fence === value);
  if (found === undefined)
    throw new Error(`--isolate takes one of ${FENCES.join(", ")}, not ${value}`);

  return found;
}

/** The installed binary of the resolved version, or one fetched into a temp directory for this call. */
export async function heldBinary(resolved: ResolvedHarness): Promise<HeldBinary> {
  if (resolved.binary !== undefined)
    return { ...resolved.binary, [Symbol.asyncDispose]: async () => {} };

  notice(`no installed ${printHarnessRef(resolved.harness)}; fetching it for this run`);
  return temporaryBinary(resolved.plugin, resolved.harness.version);
}

/**
 * The stored profile, built on first use when the binary is installed.
 *
 * @throws {MissingProfileError} no profile is stored and no binary of that version is installed
 */
export async function profileFor(resolved: ResolvedHarness, fence: FenceChoice): Promise<Profile> {
  const root = cacheRoot(process.env);
  try {
    return await readProfile(root, resolved.harness);
  } catch (error) {
    if (!(error instanceof MissingProfileError) || resolved.binary === undefined) throw error;
  }

  notice(`building the profile of ${printHarnessRef(resolved.harness)} on first use`);
  const profile = await buildProfile({
    plugin: resolved.plugin,
    binary: resolved.binary,
    fence,
    notice,
    env: process.env,
  });
  await writeProfile(root, profile);

  return profile;
}

// Every regular file under `dir`, as placement files of `root` by their paths under `base`.
async function filesUnder(root: keyof Placement, base: string, dir: string): Promise<ProbeFile[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  const files: ProbeFile[] = [];

  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    files.push({
      root,
      path: relative(base, path).split(sep).join("/"),
      text: await readFile(path, "utf8"),
    });
  }

  return files;
}

// What stands at a path: its stat, or nothing when the path or one of its parents is missing.
async function statOrNothing(path: string): Promise<Awaited<ReturnType<typeof stat>> | undefined> {
  try {
    return await stat(path);
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
}

/** One file read under a plug-in's placement path: which entry of the list it came from, and where under that entry. */
interface ReadEntry {
  readonly index: number;
  readonly within: string;
  readonly text: string;
}

async function readEntry(
  index: number,
  root: keyof Placement,
  base: string,
  path: string,
): Promise<ReadEntry[]> {
  const target = join(base, path);
  const info = await statOrNothing(target);
  if (info === undefined) return [];
  if (!info.isDirectory()) return [{ index, within: "", text: await readFile(target, "utf8") }];

  const files = await filesUnder(root, target, target);

  return files.map((file) => ({ index, within: file.path, text: file.text }));
}

/**
 * Where the sandbox lays a caller's harness home: the default layout when it is the plug-in's own place under the
 * caller's OS home, so the binary runs as a default install does, else apart from the OS home's default tree.
 */
export function layoutOf(plugin: Plugin, placement: Placement): HomeLayout {
  return isDefaultLayout(placement, plugin.launch.homeUnder) ? "default" : "apart";
}

/**
 * What a live run lays from a caller's placement, as a function of the sandbox's: the workspace whole, and under
 * the homes only the paths the plug-in reads, a file as it is and a directory whole, each read at the caller's
 * placement and laid at the same entry of the sandbox's, since a path the plug-in derives from the workspace (a
 * memory file under its slug) moves with it. A path that is not there lays nothing, and nothing else under a home
 * is opened.
 *
 * @throws {Error} the plug-in's list differs in shape between the two placements
 */
export async function placementLayout(
  plugin: Plugin,
  source: Placement,
): Promise<(destination: Placement) => ProbeFile[]> {
  const workspace = await filesUnder("workspace", source.workspace, source.workspace);
  const read: ReadEntry[] = [];
  for (const [index, { root, path }] of plugin.placementPaths(source).entries()) {
    read.push(...(await readEntry(index, root, source[root], path)));
  }

  return (destination) => {
    const laid = plugin.placementPaths(destination);
    const files = read.map(({ index, within, text }): ProbeFile => {
      const at = laid[index];
      if (at === undefined) {
        throw new Error(
          `${plugin.name} lists ${laid.length} placement paths for one placement and more for another`,
        );
      }

      return { root: at.root, path: within === "" ? at.path : `${at.path}/${within}`, text };
    });

    return [...workspace, ...files];
  };
}

// A caller's directory is read as it is: one that is missing or not a directory is refused by its root's name.
async function checkGiven(root: keyof Placement, dir: string): Promise<void> {
  const info = await statOrNothing(dir);
  if (info === undefined) throw new Error(`the ${ROOT_NAMES[root]} ${dir} does not exist`);
  if (!info.isDirectory()) throw new Error(`the ${ROOT_NAMES[root]} ${dir} is not a directory`);
}

/**
 * A placement for a request, every root resolved to an absolute path: each root the caller named, read as it is;
 * for the rest, an empty temp OS home or workspace that goes when disposed, and the harness home where the plug-in
 * lays it under the OS home. Only a directory under the temp root is made; the plug-in's default under a caller's
 * OS home is read as it is. The temp root's removal is registered the moment it exists, so a failure while laying it
 * out leaves nothing.
 *
 * @throws {Error} a directory the caller named is missing or not a directory
 */
export async function placementOf(
  plugin: Plugin,
  given: Partial<Record<keyof Placement, string>>,
): Promise<Placement & AsyncDisposable> {
  for (const root of Object.keys(ROOT_NAMES) as (keyof Placement)[]) {
    const dir = given[root];
    if (dir !== undefined) await checkGiven(root, dir);
  }

  await using stack = new AsyncDisposableStack();
  let scratch: string | undefined;
  if (given.osHome === undefined || given.workspace === undefined) {
    const made = await mkdtemp(join(tmpdir(), "verbatim-request-"));
    stack.defer(() => rm(made, { recursive: true, force: true }));
    scratch = made;
  }

  const osHome = resolve(given.osHome ?? join(scratch ?? "", "os-home"));
  const dirs: Placement = {
    osHome,
    home: resolve(given.home ?? plugin.launch.homeUnder(osHome)),
    workspace: resolve(given.workspace ?? join(scratch ?? "", "workspace")),
  };
  for (const dir of [dirs.osHome, dirs.home, dirs.workspace]) {
    if (scratch !== undefined && within(scratch, dir)) await mkdir(dir, { recursive: true });
  }

  const kept = stack.move();

  return { ...dirs, [Symbol.asyncDispose]: () => kept.disposeAsync() };
}

// Every record of a document that extends Modifiable, in one list: a truncation under any of their modified fields
// may name a blob. The list is the schema's: trajectory, agent, subagents, steps, their parts, actions, and the
// actions' output parts.
function modifiables(document: AtifTrajectory): Modifiable[] {
  const owners: Modifiable[] = [];
  for (const { trajectory, steps } of document.trajectories) {
    owners.push(trajectory, trajectory.agent, ...(trajectory.agent.subagents ?? []));
    for (const step of steps) {
      owners.push(step, ...(step.content ?? []));
      for (const action of step.actions ?? []) owners.push(action, ...(action.output ?? []));
    }
  }

  return owners;
}

function referenced(reference: BlobReference | undefined, out: Set<Sha256Urn>): void {
  if (reference?.digest !== undefined) out.add(reference.digest);
}

function isMedia(part: ContentPart): part is MediaPart {
  return (
    part.type === "image" ||
    part.type === "audio" ||
    part.type === "video" ||
    part.type === "document"
  );
}

// Every content part of a document: the steps' own and the actions' outputs.
function parts(document: AtifTrajectory): ContentPart[] {
  return document.trajectories.flatMap(({ steps }) =>
    steps.flatMap((step) => [
      ...(step.content ?? []),
      ...(step.actions ?? []).flatMap((action) => action.output ?? []),
    ]),
  );
}

// The fields of the ATIF records that reference a blob: a truncation's blob under any modified field of any
// Modifiable, a media part's source, a skill's source, and an environment's VCS diff. Tool arguments and extension
// payloads are opaque JSON and never read.
function documentBlobs(document: AtifTrajectory): Set<Sha256Urn> {
  const out = new Set<Sha256Urn>();
  for (const owner of modifiables(document)) {
    for (const field of Object.values(owner.modified_fields ?? {}))
      referenced(field.truncation?.blob, out);
  }
  for (const part of parts(document)) if (isMedia(part)) referenced(part.source, out);
  for (const { trajectory } of document.trajectories) {
    for (const skill of trajectory.agent.skills ?? []) referenced(skill.source, out);
    for (const environment of trajectory.environments ?? []) referenced(environment.vcs?.diff, out);
  }

  return out;
}

/** The ATIF file's document with every blob it names by digest that its store holds. */
export function sessionOf(file: AtifFile): SessionDocument {
  const blobs = new Map<Sha256Urn, Uint8Array>();
  for (const digest of documentBlobs(file.document)) {
    const bytes = file.blobs.get(digest);
    if (bytes !== undefined) blobs.set(digest, bytes);
  }

  return { trajectory: file.document, blobs: blobs satisfies Blobs };
}
