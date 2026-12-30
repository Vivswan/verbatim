// The profile cache on disk: one JSON file per harness version and model string under the contracts' paths. A
// write is staged and renamed into place, so a failed build leaves nothing; a read holds the file to the profile
// schema beside this module and to the rules a schema cannot say (the harness and model the file is read for,
// derived_exact against the open gaps, the unstable spans inside the prompt in order), refusing with the command
// that rebuilds it; a missing file names the command that creates it.
import type { Dirent } from "node:fs";
import { mkdir, readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import writeFileAtomic from "write-file-atomic";
import {
  type HarnessRef,
  parseHarnessRef,
  printHarnessRef,
} from "../../harnesses/contract/records.ts";
import type { HarnessId } from "../../request/records.ts";
import { deepestError } from "../../shared/ajv.ts";
import { isMissing } from "../../shared/fs.ts";
import profileSchema from "./profile.schema.json" with { type: "json" };
import {
  type CacheRoot,
  keptDir,
  keyOfFileName,
  type Profile,
  type ProfileKey,
  printProfileKey,
  profileKeyOf,
  profilePath,
} from "./records.ts";

// The cache directories come from the contracts' path functions, asked for a key that names no file.
const ANY_KEY: ProfileKey = { harness: { name: "any", version: "0" }, model: "any" };
const PROFILE_SUFFIX = ".json";
// The tool union is told apart by its tag, so a refusal names the fault inside the branch the value meant.
const validateShape = new Ajv2020({ allErrors: false, discriminator: true }).compile(profileSchema);

/** The command that creates or rebuilds the profile of a harness version under a model string and a provider. */
export function prefetchCommand(key: ProfileKey, rebuild = false): string {
  return `verbatim prefetch ${printProfileKey(key)}${rebuild ? " --rebuild" : ""}`;
}

/** A key as a refusal names it: the version, the model string, and the provider where the key has one. */
export function describeKey(key: ProfileKey): string {
  const provider = key.provider === undefined ? "" : ` under the provider ${key.provider}`;

  return `${printHarnessRef(key.harness)} under the model ${key.model}${provider}`;
}

/** A profile the cache does not hold; the message names the path looked at and the command that builds it. */
export class MissingProfileError extends Error {
  readonly key: ProfileKey;
  readonly path: string;

  constructor(key: ProfileKey, path: string) {
    super(`no profile for ${describeKey(key)} at ${path}; run \`${prefetchCommand(key)}\``);
    this.name = "MissingProfileError";
    this.key = key;
    this.path = path;
  }
}

/** A stored profile built under other probe suites or slot rules than the current ones, so unproven under them; the message names the cause and the command that rebuilds it. */
export class StaleProfileError extends Error {
  readonly key: ProfileKey;
  readonly path: string;

  constructor(key: ProfileKey, path: string) {
    super(
      `the probe suites or slot rules changed since the profile for ${describeKey(key)} at ${path} was built; run \`${prefetchCommand(key, true)}\``,
    );
    this.name = "StaleProfileError";
    this.key = key;
    this.path = path;
  }
}

function refusal(path: string, key: ProfileKey, why: string): Error {
  return new Error(`${path} ${why}; run \`${prefetchCommand(key, true)}\``);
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
function invalidity(value: unknown, key: ProfileKey): string | undefined {
  if (!validateShape(value)) {
    const error = deepestError(validateShape.errors);
    const where = error?.instancePath === "" ? "" : ` at ${error?.instancePath}`;
    return `is not a profile${where}: ${error?.message ?? "schema"}`;
  }

  const profile = value as unknown as Profile;
  if (
    profile.harness.name !== key.harness.name ||
    profile.harness.version !== key.harness.version
  ) {
    return "holds a profile of another harness version";
  }

  if (profile.model !== key.model) return "holds a profile built under another model string";

  if (profile.provider !== key.provider) return "holds a profile built under another provider";

  if (profile.derived_exact !== (profile.gaps.open.length === 0)) {
    return "disagrees with itself on derived_exact";
  }

  return spansInOrder(profile)
    ? undefined
    : "has unstable spans outside the prompt or out of order";
}

/**
 * Read the stored profile of a harness version under a model string.
 *
 * @throws {MissingProfileError} the cache holds no profile for it
 * @throws {Error} the file is not a profile of that harness version and model
 */
export async function readProfile(root: CacheRoot, key: ProfileKey): Promise<Profile> {
  const path = profilePath(root, key);
  let text: string;

  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (isMissing(error)) throw new MissingProfileError(key, path);
    throw error;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw refusal(path, key, "is not JSON");
  }

  const why = invalidity(parsed, key);
  if (why !== undefined) throw refusal(path, key, why);

  return parsed as Profile;
}

/**
 * The stored profile of a harness version under a model string, or nothing when the cache holds none.
 *
 * @throws {Error} the file is not a profile of that harness version and model
 */
export async function storedProfile(
  root: CacheRoot,
  key: ProfileKey,
): Promise<Profile | undefined> {
  try {
    return await readProfile(root, key);
  } catch (error) {
    if (error instanceof MissingProfileError) return undefined;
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
  const key = profileKeyOf(profile);
  const path = profilePath(root, key);
  const text = `${JSON.stringify(profile, null, 2)}\n`;
  const why = invalidity(JSON.parse(text), key);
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

// Only names in the reference grammar are versions; a stray entry beside them is not.
function refOf(name: string): HarnessRef | undefined {
  try {
    return parseHarnessRef(name);
  } catch {
    return undefined;
  }
}

// Only a name `keyFileName` wrote is a key; a stray entry beside one is not.
function keyOf(harness: HarnessId, name: string): ProfileKey | undefined {
  try {
    return keyOfFileName(harness, name);
  } catch {
    return undefined;
  }
}

// Under one version's directory, a key is an entry of the kind the cache writes there, a file for a profile and a
// directory for a kept build, named by the model and the provider with that suffix.
async function keysIn(
  directory: string,
  harness: HarnessId,
  suffix: string,
  isKind: (entry: Dirent) => boolean,
): Promise<ProfileKey[]> {
  const keys: ProfileKey[] = [];
  for (const entry of await entriesUnder(directory)) {
    if (!isKind(entry) || !entry.name.endsWith(suffix)) continue;
    const key = keyOf(harness, entry.name.slice(0, entry.name.length - suffix.length));
    if (key !== undefined && key.model !== "") keys.push(key);
  }

  return keys;
}

// A version is a directory named by a reference of the harness. Sorted by version, then by model.
async function keysUnder(
  versions: string,
  name: string,
  suffix: string,
  isKind: (entry: Dirent) => boolean,
): Promise<ProfileKey[]> {
  const keys: ProfileKey[] = [];
  for (const entry of await entriesUnder(versions)) {
    const ref = entry.isDirectory() ? refOf(entry.name) : undefined;
    if (ref?.name !== name || ref.version === undefined) continue;

    const harness = { name, version: ref.version };
    keys.push(...(await keysIn(join(versions, entry.name), harness, suffix, isKind)));
  }

  return keys.sort(
    (a, b) =>
      a.harness.version.localeCompare(b.harness.version) ||
      a.model.localeCompare(b.model) ||
      (a.provider ?? "").localeCompare(b.provider ?? ""),
  );
}

/** The keys of one harness the cache holds a profile file for, sorted by version and model. */
export async function storedProfiles(root: CacheRoot, name: string): Promise<ProfileKey[]> {
  return keysUnder(dirname(dirname(profilePath(root, ANY_KEY))), name, PROFILE_SUFFIX, (entry) =>
    entry.isFile(),
  );
}

/** The keys of one harness `prefetch --keep` left a binary and evidence for, sorted by version and model. */
export async function keptProfiles(root: CacheRoot, name: string): Promise<ProfileKey[]> {
  return keysUnder(dirname(dirname(keptDir(root, ANY_KEY))), name, "", (entry) =>
    entry.isDirectory(),
  );
}
