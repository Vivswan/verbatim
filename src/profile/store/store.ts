// The profile cache on disk: one JSON file per harness version and model string under the contracts' paths. A
// write is staged and renamed into place, so a failed build leaves nothing; a read holds the file to the profile
// schema beside this module and to the rules a schema cannot say (the harness and model the file is read for,
// derived_exact against the open gaps, the unstable spans inside the prompt in order), refusing with the command
// that rebuilds it; a missing file names the command that creates it. A read is served from memory while the file's
// mtime and size are those it was parsed under, and the profile it returns is frozen through. The listings read the
// cache's folders by the names the contracts' paths write.
import type { Dirent } from "node:fs";
import { type FileHandle, mkdir, open, readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { Option, Order, String as Str } from "effect";
import { deepFreeze, isEqual, uniqWith, xor } from "es-toolkit";
import { compare, parse, type SemVer } from "semver";
import writeFileAtomic from "write-file-atomic";
import {
  type HarnessRef,
  parseHarnessRef,
  printHarnessRef,
} from "../../harnesses/contract/records/records.ts";
import type { HarnessId } from "../../request/records.ts";
import { deepestError } from "../../shared/ajv.ts";
import { isMissing } from "../../shared/fs.ts";
import profileSchema from "./profile.schema.json" with { type: "json" };
import {
  type CacheRoot,
  idsUnder,
  keptDir,
  keyOfFileName,
  type LabelRule,
  labelNotice,
  type ModelLabel,
  modelUnder,
  type Profile,
  type ProfileKey,
  printProfileKey,
  profileKeyOf,
  profilePath,
} from "./records.ts";

// Parsed versions first and ascending (Option.makeOrder puts a None first, so both orders are flipped), labels after.
const BY_PARSED: Order.Order<Option.Option<SemVer>> = Order.flip(
  Option.makeOrder(Order.flip(compare)),
);

// The spelling breaks every tie: two spellings of one version are two folders, labels read lexically among themselves.
const BY_VERSION: Order.Order<string> = Order.combine(
  Order.mapInput(BY_PARSED, (version: string) => Option.fromNullishOr(parse(version))),
  Order.String,
);

// The locale's order of two strings, as localeCompare gives it.
const LOCALE: Order.Order<string> = Order.make((self, that) => Str.localeCompare(that)(self));

// A key's place under its version: by model, then by provider.
const BY_KEY: Order.Order<ProfileKey> = Order.combine(
  Order.mapInput(LOCALE, (key: ProfileKey) => key.model),
  Order.mapInput(LOCALE, (key: ProfileKey) => key.provider ?? ""),
);

// The cache directories come from the contracts' path functions, asked for a key that names no file.
const ANY_KEY: ProfileKey = { harness: { name: "any", version: "0" }, model: "any" };

// What a profile file's name ends in under its version directory; a kept build's directory carries no suffix.
const PROFILE_SUFFIX = ".json";

// The tool union is told apart by its tag, so a refusal names the fault inside the branch the value meant.
const validateShape = addFormats(new Ajv2020({ allErrors: false, discriminator: true })).compile(
  profileSchema,
);

// The parsed profiles by path with the stat each was read under; es-toolkit's memoize has no validity hook for one.
const PARSED = new Map<string, ParsedProfile>();

/** A parsed, frozen profile with the mtime and size of the file it was parsed from. */
interface ParsedProfile {
  readonly mtimeMs: number;
  readonly size: number;
  readonly profile: Profile;
}

/** The command that creates or rebuilds the profile of a harness version under a model string and a provider. */
function buildCommand(key: ProfileKey, rebuild = false): string {
  return `verbatim profile build ${printProfileKey(key)}${rebuild ? " --rebuild" : ""}`;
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
    super(`no profile for ${describeKey(key)} at ${path}; run \`${buildCommand(key)}\``);
    this.name = "MissingProfileError";
    this.key = key;
    this.path = path;
  }
}

/** A file at a profile's path the current build does not read as the key's profile: not JSON, off the schema (an older build's shape), or another key's; the message names the file, why, and the command that rebuilds it. */
export class UnreadableProfileError extends Error {
  readonly key: ProfileKey;
  readonly path: string;

  constructor(key: ProfileKey, path: string, why: string) {
    super(`${path} ${why}; run \`${buildCommand(key, true)}\``);
    this.name = "UnreadableProfileError";
    this.key = key;
    this.path = path;
  }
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

// The members `request.members` and `sessions.members` do not both name, as the schema holds `compact` to be null
// in both or in neither: a member's live request and its session come as one.
function unpairedMembers(profile: Profile): string[] {
  const requests = Object.keys(profile.request.members);
  const sessions = Object.keys(profile.sessions.members);

  return xor(requests, sessions).sort();
}

/**
 * Why a value is no profile, or nothing when it is one: a profile is this tool's own output, so the schema holds
 * its shape and the rules below reach across its fields. The reads refuse by this reason, and the registry census
 * holds every authored fixture profile to it.
 */
export function profileMalformation(value: unknown): string | undefined {
  if (!validateShape(value)) {
    const error = deepestError(validateShape.errors);
    const where = error?.instancePath === "" ? "" : ` at ${error?.instancePath}`;
    return `is not a profile${where}: ${error?.message ?? "schema"}`;
  }

  const profile = value as unknown as Profile;
  const unpaired = unpairedMembers(profile);
  if (unpaired.length > 0) {
    return `is not a profile at /sessions/members: ${unpaired.join(", ")} must be under request.members and sessions.members alike`;
  }
  if (profile.derived_exact !== (profile.gaps.open.length === 0)) {
    return "disagrees with itself on derived_exact";
  }

  return spansInOrder(profile)
    ? undefined
    : "has unstable spans outside the prompt or out of order";
}

// Two keys can name one path (a version spelled with a trailing slash), so the file's own fields decide which key
// it is read under, on a read from memory as on one from the file.
function mismatch(profile: Profile, key: ProfileKey): string | undefined {
  if (
    profile.harness.name !== key.harness.name ||
    profile.harness.version !== key.harness.version
  ) {
    return "holds a profile of another harness version";
  }

  if (profile.model !== key.model) return "holds a profile built under another model string";

  if (profile.provider !== key.provider) return "holds a profile built under another provider";

  return undefined;
}

// The file held open, so its stat and its text describe one open file, never the old file's stat beside the text of
// a write renamed into place between the two.
async function openProfile(path: string, key: ProfileKey): Promise<FileHandle> {
  try {
    return await open(path);
  } catch (error) {
    if (isMissing(error)) throw new MissingProfileError(key, path);
    throw error;
  }
}

// The text as a profile under the rules a read applies to the file alone, refusing with the command that rebuilds it.
function parsedProfile(text: string, path: string, key: ProfileKey): Profile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new UnreadableProfileError(key, path, "is not JSON");
  }

  const why = profileMalformation(parsed);
  if (why !== undefined) throw new UnreadableProfileError(key, path, why);

  return parsed as Profile;
}

// The file's profile: from memory while the file's mtime and size are those it was parsed under, else parsed afresh
// and frozen through, so no caller can change what the next read is served. Another process's write is seen once
// either moves; changed bytes under an unchanged mtime and size stay unseen, and a write here drops the path's entry.
async function heldProfile(path: string, handle: FileHandle, key: ProfileKey): Promise<Profile> {
  const { mtimeMs, size } = await handle.stat();
  const held = PARSED.get(path);
  if (held !== undefined && held.mtimeMs === mtimeMs && held.size === size) return held.profile;

  const profile = deepFreeze(parsedProfile(await handle.readFile("utf8"), path, key));
  PARSED.set(path, { mtimeMs, size, profile });

  return profile;
}

/**
 * Read the stored profile of a harness version under a model string: from memory while the file's mtime and size
 * are those it was parsed under, else from the file.
 *
 * @returns the profile, frozen through, so a caller cannot change what the next read is served
 * @throws {MissingProfileError} the cache holds no profile for it
 * @throws {UnreadableProfileError} the file is not a profile of that harness version and model
 */
export async function readProfile(root: CacheRoot, key: ProfileKey): Promise<Profile> {
  const path = profilePath(root, key);
  await using handle = await openProfile(path, key);
  const profile = await heldProfile(path, handle, key);

  const why = mismatch(profile, key);
  if (why !== undefined) throw new UnreadableProfileError(key, path, why);

  return profile;
}

/**
 * The stored profile of a harness version under a model string, or nothing when the cache holds none.
 *
 * @throws {UnreadableProfileError} the file is not a profile of that harness version and model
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
  const why = profileMalformation(JSON.parse(text));
  if (why !== undefined) throw new Error(`refusing to write ${path}: it ${why}`);

  await mkdir(dirname(path), { recursive: true });
  await writeFileAtomic(path, text);
  PARSED.delete(path);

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

/**
 * The versions of one harness under a folder of version directories, each a directory named by a reference of the
 * harness, sorted by semantic version (1.9.0 before 1.10.0; build metadata carries no precedence, so two builds of
 * one version sort by spelling), a label semver cannot parse after every one it can, lexically among its kind; a
 * stray entry beside them is not one.
 */
export async function versionsUnder(folder: string, name: string): Promise<HarnessId[]> {
  const versions: HarnessId[] = [];
  for (const entry of await entriesUnder(folder)) {
    const ref = entry.isDirectory() ? refOf(entry.name) : undefined;
    if (ref?.name !== name || ref.version === undefined) continue;
    versions.push({ name, version: ref.version });
  }

  return versions.sort(Order.mapInput(BY_VERSION, (harness: HarnessId) => harness.version));
}

// The keys under each version directory of the harness, in versionsUnder's order, each directory's by model.
async function keysUnder(
  versions: string,
  name: string,
  suffix: string,
  isKind: (entry: Dirent) => boolean,
): Promise<ProfileKey[]> {
  const keys: ProfileKey[] = [];
  for (const harness of await versionsUnder(versions, name)) {
    const under = await keysIn(join(versions, printHarnessRef(harness)), harness, suffix, isKind);
    keys.push(...under.sort(BY_KEY));
  }

  return keys;
}

/** The keys of one harness the cache holds a profile file for, sorted by version (versionsUnder's order) and model. */
export async function storedProfiles(root: CacheRoot, name: string): Promise<ProfileKey[]> {
  return keysUnder(dirname(dirname(profilePath(root, ANY_KEY))), name, PROFILE_SUFFIX, (entry) =>
    entry.isFile(),
  );
}

/**
 * The names the harness shows model ids under at the version, as the cache holds them: the `model_labels` of every
 * stored profile of the version that reads as one, each row once, since every build at a version reads the one
 * listing; none where no profile of the version is stored. What a read of the store under an asked string resolves
 * a label through (`modelUnder`, `idsUnder`), the build having stored the profile under the id.
 */
export async function storedLabels(
  root: CacheRoot,
  harness: HarnessId,
): Promise<readonly ModelLabel[]> {
  const folder = dirname(profilePath(root, { harness, model: ANY_KEY.model }));
  const keys = await keysIn(folder, harness, PROFILE_SUFFIX, (entry) => entry.isFile());
  const rows: ModelLabel[] = [];
  for (const key of keys.sort(BY_KEY)) {
    try {
      rows.push(...(await readProfile(root, key)).model_labels);
    } catch (error) {
      if (!(error instanceof UnreadableProfileError)) throw error;
    }
  }

  return uniqWith(rows, isEqual);
}

/** The keys of one harness `profile build --keep` left evidence for, sorted by version (versionsUnder's order) and model. */
export async function keptProfiles(root: CacheRoot, name: string): Promise<ProfileKey[]> {
  return keysUnder(dirname(dirname(keptDir(root, ANY_KEY))), name, "", (entry) =>
    entry.isDirectory(),
  );
}

// The id a writer reads a label under: the first of its ids with a profile stored under `provider`, else the first.
// A file the current build does not read as a profile is none stored: the read under the id it ends at rebuilds or
// refuses it as it does for any key.
async function recordedUnder(
  root: CacheRoot,
  harness: HarnessId,
  ids: readonly [string, ...string[]],
  provider: string | undefined,
): Promise<string> {
  for (const model of ids) {
    const key = { harness, model, ...(provider === undefined ? {} : { provider }) };
    try {
      if ((await storedProfile(root, key)) !== undefined) return model;
    } catch (error) {
      if (!(error instanceof UnreadableProfileError)) throw error;
    }
  }

  return ids[0];
}

/**
 * The model string a read of the store under `asked` goes by: the string itself, or the id the version's stored
 * table shows it as a label of (`storedLabels`), under `rule` where the table shows several; `notice` hears where it
 * moved. With no profile of the version stored the string stands as asked, and a build the read then runs resolves
 * it through the binary's own listing under the same rule, so the profile comes back under the id either way. The
 * one resolver of a stored label: a read of the store and a build ahead of one go through it alike.
 *
 * @throws {AmbiguousLabelError} under `run`, the table shows several ids under the string
 */
export async function storedModel(
  root: CacheRoot,
  harness: HarnessId,
  asked: string,
  notice: (line: string) => void,
  rule: LabelRule,
  provider?: string,
): Promise<string> {
  const labels = await storedLabels(root, harness);
  const model =
    rule === "run"
      ? modelUnder(harness, labels, asked, rule)
      : await recordedUnder(root, harness, idsUnder(labels, asked), provider);
  if (model !== asked) notice(labelNotice(harness, asked, model));

  return model;
}
