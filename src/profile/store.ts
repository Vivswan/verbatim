// The profile cache on disk: one JSON file per harness version under the contracts' paths. A write is staged and
// renamed into place, so a failed build leaves nothing; a read holds the file to the profile schema beside this
// module and to the rules a schema cannot say (the harness the file is read for, derived_exact against the open
// gaps, the unstable spans inside the prompt in order), refusing with the command that rebuilds it; a missing file
// names the command that creates it.
import type { Dirent } from "node:fs";
import { mkdir, readdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import writeFileAtomic from "write-file-atomic";
import { type HarnessRef, parseHarnessRef, printHarnessRef } from "../harnesses/records.ts";
import type { HarnessId } from "../request/records.ts";
import profileSchema from "./profile.schema.json" with { type: "json" };
import { type CacheRoot, keptDir, type Profile, profilePath } from "./records.ts";

// The cache directories come from the contracts' path functions, asked for a reference that names no file.
const ANY_REF = { name: "any", version: "0" } as const;
const validateShape = new Ajv2020({ allErrors: false }).compile(profileSchema);

/** The command that creates or rebuilds the profile of a harness version. */
export function prefetchCommand(harness: HarnessId, rebuild = false): string {
  return `verbatim prefetch ${printHarnessRef(harness)}${rebuild ? " --rebuild" : ""}`;
}

/** A profile the cache does not hold; the message names the path looked at and the command that builds it. */
export class MissingProfileError extends Error {
  readonly harness: HarnessId;
  readonly path: string;

  constructor(harness: HarnessId, path: string) {
    super(
      `no profile for ${printHarnessRef(harness)} at ${path}; run \`${prefetchCommand(harness)}\``,
    );
    this.name = "MissingProfileError";
    this.harness = harness;
    this.path = path;
  }
}

function refusal(path: string, harness: HarnessId, why: string): Error {
  return new Error(`${path} ${why}; run \`${prefetchCommand(harness, true)}\``);
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

// Spans lie inside the text, in order, without overlap: what a JSON Schema cannot say of them.
function spansInOrder(profile: Profile): boolean {
  let last = 0;
  for (const span of profile.prompt.unstable) {
    if (span.start < last || span.end < span.start || span.end > profile.prompt.text.length)
      return false;
    last = span.end;
  }

  return true;
}

// A profile is this tool's own output: the schema holds its shape, and the rules below reach across fields.
function invalidity(value: unknown, harness: HarnessId): string | undefined {
  if (!validateShape(value)) {
    const [first] = validateShape.errors ?? [];
    const where = first?.instancePath === "" ? "" : ` at ${first?.instancePath}`;
    return `is not a profile${where}: ${first?.message ?? "schema"}`;
  }

  const profile = value as unknown as Profile;
  if (profile.harness.name !== harness.name || profile.harness.version !== harness.version) {
    return "holds a profile of another harness version";
  }

  if (profile.derived_exact !== (profile.gaps.open.length === 0)) {
    return "disagrees with itself on derived_exact";
  }

  return spansInOrder(profile)
    ? undefined
    : "has unstable spans outside the prompt or out of order";
}

/**
 * Read the stored profile of a harness version.
 *
 * @throws {MissingProfileError} the cache holds no profile for it
 * @throws {Error} the file is not a profile of that harness version
 */
export async function readProfile(root: CacheRoot, harness: HarnessId): Promise<Profile> {
  const path = profilePath(root, harness);
  let text: string;

  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (isMissing(error)) throw new MissingProfileError(harness, path);
    throw error;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw refusal(path, harness, "is not JSON");
  }

  const why = invalidity(parsed, harness);
  if (why !== undefined) throw refusal(path, harness, why);

  return parsed as Profile;
}

/** Whether the cache holds a profile file for a harness version; what `harnesses` lists. */
export async function hasProfile(root: CacheRoot, harness: HarnessId): Promise<boolean> {
  try {
    await readProfile(root, harness);
    return true;
  } catch (error) {
    if (error instanceof MissingProfileError) return false;
    throw error;
  }
}

/**
 * Write a profile under its cache path, staged and renamed into place, after the same rules a read applies, so an
 * invalid profile never reaches the disk.
 *
 * @returns the path written
 * @throws {Error} the profile breaks the schema or a cross-field rule; nothing is written
 */
export async function writeProfile(root: CacheRoot, profile: Profile): Promise<string> {
  const path = profilePath(root, profile.harness);
  const text = `${JSON.stringify(profile, null, 2)}\n`;
  const why = invalidity(JSON.parse(text), profile.harness);
  if (why !== undefined) throw new Error(`refusing to write ${path}: it ${why}`);

  await mkdir(dirname(path), { recursive: true });
  await writeFileAtomic(path, text);

  return path;
}

async function entriesUnder(dir: string): Promise<Dirent[]> {
  try {
    return await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (isMissing(error)) return [];
    throw error;
  }
}

// Only names in the reference grammar are versions; a stray file beside them is not.
function refOf(name: string): HarnessRef | undefined {
  try {
    return parseHarnessRef(name);
  } catch {
    return undefined;
  }
}

// A version is an entry of the kind the cache writes there, a file for a profile and a directory for a kept
// version, whose name is a reference with that suffix.
function versionsOf(
  entries: readonly Dirent[],
  name: string,
  suffix: string,
  isKind: (entry: Dirent) => boolean,
): string[] {
  const versions: string[] = [];

  for (const entry of entries) {
    if (!isKind(entry) || !entry.name.endsWith(suffix)) continue;
    const ref = refOf(entry.name.slice(0, entry.name.length - suffix.length));
    if (ref?.name === name && ref.version !== undefined) versions.push(ref.version);
  }

  return versions.sort();
}

/** The versions of one harness the cache holds a profile file for, sorted. */
export async function storedVersions(root: CacheRoot, name: string): Promise<string[]> {
  const entries = await entriesUnder(dirname(profilePath(root, ANY_REF)));

  return versionsOf(entries, name, ".json", (entry) => entry.isFile());
}

/** The versions of one harness `prefetch --keep` left a binary and evidence for, sorted. */
export async function keptVersions(root: CacheRoot, name: string): Promise<string[]> {
  const entries = await entriesUnder(dirname(keptDir(root, ANY_REF)));

  return versionsOf(entries, name, "", (entry) => entry.isDirectory());
}
