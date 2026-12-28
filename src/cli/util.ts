// What every command shares: the one place a command's failure becomes a stderr line and an exit code, and the
// settling of a harness reference against the plug-ins and the installed binary.

import { mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import type { Blobs } from "../atif/blobs.ts";
import type { AtifFile } from "../atif/read.ts";
import type {
  AtifTrajectory,
  BlobReference,
  ContentPart,
  MediaPart,
  Modifiable,
  Sha256Urn,
} from "../atif/records.ts";
import type { Placement, SessionDocument } from "../harnesses/records.ts";
import {
  type Binary,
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
import { EXIT_USAGE } from "./records.ts";

const FENCES: readonly FenceChoice[] = ["auto", "bwrap", "unshare", "container", "none"];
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
 * Run a command's body; any error it throws is the command's refusal, printed as `verbatim <name>: <message>`.
 *
 * @returns the body's exit code, or 2 after a refusal
 */
export async function runCommand(name: string, body: () => Promise<number>): Promise<number> {
  try {
    return await body();
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    process.stderr.write(`verbatim ${name}: ${error.message}\n`);
    return EXIT_USAGE;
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

/** Every text file under a directory as placement files; none for an absent directory. */
export async function placementFiles(
  dir: string | undefined,
  root: ProbeFile["root"],
): Promise<ProbeFile[]> {
  if (dir === undefined) return [];
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  const files: ProbeFile[] = [];

  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    files.push({
      root,
      path: relative(dir, path).split(sep).join("/"),
      text: await readFile(path, "utf8"),
    });
  }

  return files;
}

/**
 * A placement the request claims: the directories given, or two empty temp directories that go when disposed. The
 * temp root's removal is registered the moment it exists, so a failure while laying it out leaves nothing.
 */
export async function placementOf(
  home: string | undefined,
  workspace: string | undefined,
): Promise<Placement & AsyncDisposable> {
  await using stack = new AsyncDisposableStack();
  let scratch: string | undefined;
  if (home === undefined || workspace === undefined) {
    const made = await mkdtemp(join(tmpdir(), "verbatim-request-"));
    stack.defer(() => rm(made, { recursive: true, force: true }));
    scratch = made;
  }

  const dirs = {
    home: home ?? join(scratch ?? "", "home"),
    workspace: workspace ?? join(scratch ?? "", "workspace"),
  };
  await mkdir(dirs.home, { recursive: true });
  await mkdir(dirs.workspace, { recursive: true });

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
