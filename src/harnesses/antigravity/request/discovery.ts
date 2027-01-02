// What agy discovers under a directory's customization folders, shared by the external-run reader (config.ts) and
// the rule and skill reader (customizations.ts): the folder spellings, the markers of the repository root, the
// repository's personal folder, and the discovery manifests (plugins.json, rules.json, skills.json), read as one
// shape and their entries resolved as the discovery page says (read 2026-12-31; the rule and skill manifests
// measured on 1.6.7 in the fence). Every path is agy's own spelling, placed in the placement's view
// (src/harnesses/contract/placement/view.ts: the tree bound at the claim, the homes through a view of their own, this
// host's ancestors as far as they lead and the fence's fresh directories, or a fence's own table) and read on this
// host where the view says it stands, what a read reached outside the tree kept for the launch to declare; the
// home's own files are read in the home view, under the home, whatever the claim (records.ts's `claimedPath`: the
// root a file is read under decides).

import { isAbsolute, join, normalize, relative, resolve, sep } from "node:path";
import type { ErrorObject, SchemaObject } from "ajv";
import Ajv2020 from "ajv/dist/2020.js";
import { memoize, trimEnd } from "es-toolkit";
import { deepestError } from "../../../shared/ajv.ts";
import { type JsonObject, parsedObject, spelledField } from "../../../shared/json.ts";
import {
  errorCode,
  GIT_MARKER,
  isDenied,
  type RepositoryMarker,
  within,
} from "../../../shared/paths.ts";
import { callerUser } from "../../contract/harness/launch.ts";
import {
  FRESH,
  holdsIn,
  homeViewOf,
  isMissingCode,
  isUnresolved,
  lookupAt,
  lstatOf,
  readdirAt,
  readTextAt,
  repositoryDirectoriesIn,
  statOf,
  type View,
  viewOf,
} from "../../contract/placement/view.ts";
import { type Placement, spelledUnder } from "../../contract/records/records.ts";

/** What marks the repository root agy walks up to: a `.git` entry (a directory or a linked worktree's file) or a `.jj` directory (measured on 1.6.5 and 1.6.6; a `.jj` file and an `.hg` directory are no root). */
export const REPOSITORY_MARKERS: readonly RepositoryMarker[] = [
  GIT_MARKER,
  { name: ".jj", directory: true },
];

/** The customization folders agy reads at each directory: `.agents`, and the three names the discovery page says it also recognizes (the rule and skill manifests measured under `.agent` and `_agents` on 1.6.7). */
export const AGENTS_DIRS: readonly string[] = [".agents", ".agent", "_agents", "_agent"];

/** The discovery manifests, one per kind, each a `plugins.json`-shaped file in a customization folder. */
export const PLUGINS_MANIFEST = "plugins.json";
export const RULES_MANIFEST = "rules.json";
export const SKILLS_MANIFEST = "skills.json";

/** The repository's own config at its root (the discovery page), naming the personal customization folder: a path from the root with `{user}` standing for the caller's account (`callerUser`, the fence handed the same). */
export const REPOSITORY_CONFIG = join(".gemini", "config.json");
const PERSONAL_DIR_KEY = "personal_customization_dir";
const USER_TOKEN = "{user}";

// A discovery manifest's lists (the discovery page): the locations, the manifests it inherits, the names it hides.
const ENTRIES_KEY = "entries";
const INHERITS_KEY = "inherits";
const PATH_KEY = "path";
const INCLUDE_ONLY_KEY = "include_only";
const EXCLUDE_KEY = "exclude";

// A manifest path's home prefix, expanded against the OS home.
const HOME_PREFIX = "~";

// The words a refusal gives a schema type.
const TYPE_WORDS: Readonly<Record<string, string>> = {
  array: "list",
  boolean: "boolean",
  object: "object",
  string: "string",
};

const NAMES: SchemaObject = { type: "array", items: { type: "string" } };
const PATHED: SchemaObject = {
  type: "object",
  properties: { [PATH_KEY]: { type: "string" } },
  required: [PATH_KEY],
};
const MANIFEST_SCHEMA: SchemaObject = {
  type: "object",
  properties: {
    [ENTRIES_KEY]: {
      type: "array",
      items: {
        ...PATHED,
        properties: { ...PATHED.properties, [INCLUDE_ONLY_KEY]: NAMES, [EXCLUDE_KEY]: NAMES },
      },
    },
    [EXCLUDE_KEY]: NAMES,
    [INHERITS_KEY]: { type: "array", items: PATHED },
  },
};
const REPOSITORY_CONFIG_SCHEMA: SchemaObject = {
  type: "object",
  properties: { [PERSONAL_DIR_KEY]: { type: "string" } },
};

// Each file's validator (`checkedBy`, a function declaration below), compiled on first use.
const checkedRepositoryConfig = checkedBy<RepositoryConfig>(REPOSITORY_CONFIG_SCHEMA);
const checkedManifest = checkedBy<ManifestFile>(MANIFEST_SCHEMA);

/** The repository's root config as its schema holds it. */
interface RepositoryConfig {
  readonly personal_customization_dir?: string;
}

/** A discovery manifest as its schema holds it. */
interface ManifestFile {
  readonly entries?: readonly {
    readonly path: string;
    readonly include_only?: readonly string[];
    readonly exclude?: readonly string[];
  }[];
  readonly exclude?: readonly string[];
  readonly inherits?: readonly { readonly path: string }[];
}

/** One location a discovery manifest's entry names: the folder or file, as configured, the names or nested paths it keeps alone where it lists any, and those it drops, each cleaned as a path is. */
export interface ManifestEntry {
  readonly path: string;
  readonly includeOnly: readonly string[] | undefined;
  readonly exclude: readonly string[];
}

/** A discovery manifest as the readers take it: its entries, the names it hides in every location, and whether it inherits another. */
export interface Manifest {
  readonly entries: readonly ManifestEntry[];
  readonly exclude: readonly string[];
  readonly inherits: boolean;
}

/**
 * Where a customization folder stands, as agy spells it, and where its manifests' relative paths are tried. A
 * path is tried beside the folder's own directory first, where it has one, then from the repository root. The
 * personal folder's paths are tried from the root alone. The order is the discovery page's.
 */
export interface AgentsFolder {
  readonly folder: string;
  readonly beside: string | undefined;
  readonly root: string;
}

/**
 * Where a reader looks agy's spellings up: the placement's view (src/harnesses/contract/placement/view.ts, the one
 * mount table a derive and a launch read, or the home view for the home's files, whose identities are the laid
 * entries'), and the claimed workspace as the session spells it (`given`, never normalized in an emitted path) and
 * resolved (`claim`, what the view reads).
 */
export interface Reader {
  readonly view: View;
  readonly given: string;
  readonly claim: string;
  /** What the reads are for: the derive, which refuses what it cannot render (an inherited manifest, a shape the pages do not give, an unmeasured channel), or the launch, which reaches the same files to declare them and refuses none of that. */
  readonly mode: ReadMode;
  /** Whether a listing's linked entry is read through its link (the home's folders, the 1.6.1 release notes) or passed over (the workspace's, measured on 1.6.7). */
  readonly followsLinks: boolean;
}

/** The two readings of a placement: the derive's, which refuses, and the launch's, which declares. */
export type ReadMode = "derive" | "launch";

/** What stands at a spelling in a reader's view, a file or a directory (one the fence makes fresh included), and whether the spelling's own last name is a link, which a listing of agy's does not follow. */
export interface Stood {
  readonly kind: "file" | "directory";
  readonly linked: boolean;
}

// A field of another shape than the pages give refuses by name, the file named as the harness names it: a missing
// field by what lacks it, one of the wrong type by the type the page gives; a derive never guesses what agy makes
// of it.
function malformed(named: string, error: ErrorObject, file: JsonObject): Error {
  const field = spelledField(error, file);
  const fault =
    error.keyword === "required"
      ? `leaves ${field} unset`
      : `sets ${field} to no ${TYPE_WORDS[String(error.params.type)] ?? error.keyword}`;

  return new Error(
    `${named} ${fault}, a shape the pages do not give and the derive does not guess; run with --live, under which agy reads it`,
  );
}

/** A file held to `schema`, compiled on first use so the CLI starts without it; a file of another shape refuses. */
export function checkedBy<T>(
  schema: SchemaObject,
): (named: string, file: JsonObject) => JsonObject & T {
  const validator = memoize(() => new Ajv2020({ strict: true }).compile<T>(schema));

  return (named, file) => {
    const validate = validator();
    if (validate(file)) return file;

    const error = deepestError(validate.errors);
    if (error === undefined) throw new Error("the validator refused and named no error");

    throw malformed(named, error, file);
  };
}

/**
 * The JSON object the file at `spelling` of the reader's view holds, which agy loads as one: nothing for a file
 * that is missing, under a file, or whose text is empty or no JSON object (agy loads nothing from it); a read the
 * kernel refuses otherwise refuses by `spelling`, the name agy gives the file.
 */
export function configuredJson(reader: Reader, spelling: string): JsonObject | undefined {
  let text: string;
  try {
    text = readTextAt(reader.view, resolve(spelling));
  } catch (error) {
    if (isMissingCode(error)) return undefined;

    throw new Error(`${spelling} cannot be read (${errorCode(error)})`, { cause: error });
  }

  return parsedObject(text);
}

/**
 * The reader of a placement's workspace, over `view`, the placement's own by default (`viewOf`: this host's table
 * for a workspace at its own place, the laid tree under the claim's parent for one claimed elsewhere, a fence's own
 * table for a sandbox placement). What a read reaches outside the tree the view keeps,
 * for the launch to declare (`reachedBinds`), so a marker or a file above the claim the derive read is bound where
 * it stands and the fenced run reads it too. A home under the claim keeps its own spelling.
 */
export function readerOf(
  placement: Placement,
  view: View = viewOf(placement),
  mode: ReadMode = "derive",
): Reader {
  return {
    view,
    given: placement.workspace,
    claim: resolve(placement.workspace),
    mode,
    followsLinks: false,
  };
}

/** The reader of a placement's homes: the home view (`homeViewOf`: this host's own for a host placement), every path spelled as it stands, under which the home's files are read whatever the claim. */
export function homeReaderOf(
  placement: Placement,
  view: View = viewOf(placement),
  mode: ReadMode = "derive",
): Reader {
  return {
    view: homeViewOf(view, placement),
    given: sep,
    claim: sep,
    mode,
    followsLinks: true,
  };
}

/**
 * `spelling` as agy spells it: a path under the claimed workspace under the claim as the session spells it, any
 * other resolved, as agy's own join cleans it; a spelling rule over the text, which is why it compares the cleaned
 * spelling with the claim lexically, never identities.
 */
function named(reader: Reader, spelling: string): string {
  const clean = resolve(spelling);
  if (!within(reader.claim, clean)) return clean;

  return spelledUnder(reader.given, relative(reader.claim, clean));
}

/** `path` joined under `base` as agy joins it (a lexical join, an absolute `path` under it like any other), spelled as agy spells the result (`named`). */
export function under(reader: Reader, base: string, ...path: string[]): string {
  return named(reader, join(base, ...path));
}

/** What the kernel finds at `spelling` in the reader's view, every link followed: a directory, a regular file, or nothing (a missing or dangling name, a name under a file, a loop, anything else). */
export type Placed = "directory" | "file" | "missing";

/**
 * What the kernel places at `spelling` in the reader's view, walked as a fenced run's lookup is (each link read
 * before it is followed), what stands there declared, since the caller keeps whatever kind it finds (`versionOf`
 * reads a package's `stable` entry by its kind).
 *
 * @throws {Error} the file system refuses a lookup on the way (a directory closed to this user, an I/O failure)
 */
export function placedAt(reader: Reader, spelling: string): Placed {
  try {
    const entry = statOf(reader.view, resolve(spelling));
    if (entry === FRESH || entry.stats.isDirectory()) return "directory";

    return entry.stats.isFile() ? "file" : "missing";
  } catch (cause) {
    if (isUnresolved(cause) && !isDenied(cause)) return "missing";

    throw cause;
  }
}

/** The entry at `spelling`, which a reader keeps, declared for the launch where it stands (`statOf`): the fence binds it read-only where its own fresh tree would hide it. */
export function declared(reader: Reader, spelling: string): void {
  statOf(reader.view, resolve(spelling));
}

/**
 * Whether the last name of `spelling` is itself a link in the reader's view, which a listing of agy's does not
 * follow: judged at the name's own place, the parent walked first (`lstatOf`), so a link under a linked parent is
 * one (its input: `alias -> real` beside `real/rules/also.md -> ../../one.md`, asked as `alias/rules/also.md`).
 */
export function linkedAt(reader: Reader, spelling: string): boolean {
  try {
    const entry = lstatOf(reader.view, resolve(spelling));

    return entry !== FRESH && entry.stats.isSymbolicLink();
  } catch (cause) {
    if (isUnresolved(cause) && !isDenied(cause)) return false;

    throw cause;
  }
}

/**
 * What stands at `spelling` in the reader's view; nothing for a missing or dangling name, a name under a file, a
 * path no walk opens, or what is never laid (a socket, a fifo, a device, under a home too, where the placement lays
 * regular files and directories alone). Declared for nothing (`lookupAt`, the view's lookup that records nothing):
 * a caller that keeps the entry declares it (`declared`), so a link agy passes over or an entry of the wrong kind
 * binds nothing.
 *
 * @throws {Error} as `placedAt`
 */
export function standing(reader: Reader, spelling: string): Stood | undefined {
  const clean = resolve(spelling);
  let entry: ReturnType<typeof lookupAt>;
  try {
    entry = lookupAt(reader.view, clean);
  } catch (cause) {
    if (isUnresolved(cause) && !isDenied(cause)) return undefined;

    throw cause;
  }
  const linked = linkedAt(reader, clean);
  // A place the fence makes fresh is a directory.
  if (entry === FRESH || entry.stats.isDirectory()) return { kind: "directory", linked };

  return entry.stats.isFile() ? { kind: "file", linked } : undefined;
}

/** Whether a directory stands at `spelling` in the reader's view, a link to one followed; one found is declared. */
export function isDirectoryAt(reader: Reader, spelling: string): boolean {
  if (standing(reader, spelling)?.kind !== "directory") return false;

  declared(reader, spelling);
  return true;
}

/** Whether a regular file stands at `spelling` in the reader's view, a link followed; one found is declared. */
export function isFileAt(reader: Reader, spelling: string): boolean {
  if (standing(reader, spelling)?.kind !== "file") return false;

  declared(reader, spelling);
  return true;
}

/** The names the directory at `spelling` holds in the reader's view, in name order, as agy lists them (a link by its own name, unfollowed); none where no directory stands there. */
export function namesUnder(reader: Reader, spelling: string): string[] {
  try {
    return readdirAt(reader.view, resolve(spelling))
      .map((entry) => entry.name)
      .sort();
  } catch (cause) {
    if (isUnresolved(cause) && !isDenied(cause)) return [];

    throw cause;
  }
}

// The directories agy reads from the repository root down to the workspace, each as agy spells it: the root is the
// nearest of the workspace and its ancestors in the reader's view holding a marker (`REPOSITORY_MARKERS`,
// `repositoryDirectoriesIn`), the workspace alone without one. The ancestors are the view's: this host's as far as
// they lead, a marker probed above the claim declared for the launch, which binds it where it stands, so a fenced
// run climbs to the same root; a fence's own table holds its fresh chain, with no marker.
function repositoryDirectories(reader: Reader): string[] {
  return repositoryDirectoriesIn(reader.view, reader.claim, REPOSITORY_MARKERS).map((directory) =>
    named(reader, directory),
  );
}

/**
 * The customization folders agy reads under `directory`: each of the four names that is a directory, its
 * manifests' relative paths tried `beside` where that is given, then from `root`.
 */
export function foldersIn(
  reader: Reader,
  directory: string,
  beside: string | undefined,
  root: string,
): AgentsFolder[] {
  return AGENTS_DIRS.map((name) => ({
    folder: under(reader, directory, name),
    beside,
    root,
  })).filter((holder) => isDirectoryAt(reader, holder.folder));
}

// Whether an entry path is home-relative, which untildify expands against os.homedir(), the running user's home.
function isHomeRelative(path: string): boolean {
  return path === HOME_PREFIX || path.startsWith(`${HOME_PREFIX}/`);
}

// Whether a path agy spells lies inside the repository as agy sees it where both really stand in the reader's view
// (`holdsIn`: a workspace opened through a linked parent stands where its real parent puts it, the 1.6.4 release
// notes; an entry or a nested item reaching outside the repository, a link out of it included, contributed nothing,
// measured on 1.6.7 by spelling and blocked by the notes through a link).
function insideRepository(reader: Reader, root: string, spelling: string): boolean {
  return holdsIn(reader.view, root, spelling);
}

/**
 * The path `item` joined under the directory `dir` as agy would join it (`under`), held to the repository as agy
 * sees it (`root`): nothing for one leaving the repository, through the laid tree's host spelling too where the
 * view shows it nowhere.
 */
export function placedUnder(
  reader: Reader,
  dir: string,
  item: string,
  root: string,
): string | undefined {
  const spelled = under(reader, dir, item);

  return insideRepository(reader, root, spelled) ? spelled : undefined;
}

/**
 * A manifest entry's path as agy resolves it (the discovery page): a leading `~` against the user home, an absolute
 * path as given, either a spelling agy's own, kept when it lies inside the repository as agy sees it, and nothing
 * otherwise (measured on 1.6.7: an entry under the home or elsewhere outside contributed nothing); a relative one
 * beside the holder's own directory where it has one and anything stands there, else from the repository root,
 * each joined as agy joins it (`placedUnder`), and nothing where it climbs out of the repository (measured on 1.6.7
 * for rules, skills and plug-ins alike). A dot segment, a doubled or a trailing separator is cleaned away as agy
 * cleans it (measured on 1.6.7 on relative entries). What stands at the spelling is the caller's to ask.
 */
export function resolvedEntry(
  reader: Reader,
  path: string,
  holder: AgentsFolder,
): string | undefined {
  // A home-relative entry stands where the fence lays the home, under the sandbox's root, which no repository
  // holds, so it names nothing, as an entry outside the repository does (measured on 1.6.7), and nothing lays it.
  if (isHomeRelative(path)) return undefined;
  if (isAbsolute(path)) {
    const own = named(reader, path);

    return insideRepository(reader, holder.root, own) ? own : undefined;
  }

  const beside =
    holder.beside === undefined ? undefined : placedUnder(reader, holder.beside, path, holder.root);

  return beside !== undefined && standing(reader, beside) !== undefined
    ? beside
    : placedUnder(reader, holder.root, path, holder.root);
}

/**
 * The discovery manifest `file` of a customization folder, as the readers take it, its entries' paths as
 * configured: nothing for a folder without one.
 *
 * @throws {Error} the file holds a JSON object of another shape than the discovery page gives, named as the
 *   harness names it
 */
export function manifestIn(
  reader: Reader,
  holder: AgentsFolder,
  file: string,
): Manifest | undefined {
  const spelling = under(reader, holder.folder, file);
  const read = isFileAt(reader, spelling) ? configuredJson(reader, spelling) : undefined;
  if (read === undefined) return undefined;

  // The launch declares the file it reached whatever its shape; the derive refuses a shape the pages do not give.
  let parsed: ReturnType<typeof checkedManifest>;
  try {
    parsed = checkedManifest(spelling, read);
  } catch (error) {
    if (reader.mode === "launch") return undefined;

    throw error;
  }

  // An empty `include_only` keeps everything, as an absent one does (measured on 1.6.7 with rules and skills).
  return {
    entries: (parsed.entries ?? []).map((entry) => ({
      path: entry.path,
      includeOnly:
        (entry.include_only ?? []).length === 0 ? undefined : names(entry.include_only ?? []),
      exclude: names(entry.exclude ?? []),
    })),
    exclude: names(parsed.exclude ?? []),
    inherits: (parsed.inherits ?? []).length > 0,
  };
}

// The names a manifest's list gives, each cleaned as agy cleans an entry's path: a dot segment, a doubled or a
// trailing separator spelled away, so one spelling names what another does; one left as `.`, `..` or nothing names
// nothing and goes (measured on 1.6.7: a `.` or `..` item listed nothing), a list of such names keeping nothing.
function names(list: readonly string[]): string[] {
  return list
    .map((name) => trimEnd(normalize(name), sep))
    .filter((name) => name !== "" && name !== "." && name !== "..");
}

// `directory` with `{user}` filled where it stands, the account resolved once and only then, since a host whose
// account has no name (`callerUser`) refuses only a folder that asks for one, by the file that asks.
function personalPath(directory: string, named: string): string {
  if (!directory.includes(USER_TOKEN)) return directory;

  const user = callerUser();
  if (user === undefined) {
    throw new Error(
      `${named} names ${USER_TOKEN} in ${PERSONAL_DIR_KEY}, which no USER and no account name fills`,
    );
  }

  return directory.replaceAll(USER_TOKEN, () => user);
}

// The repository's personal customization folder, where its root config names one (the discovery page): the path
// from the root, joined as agy joins it, `{user}` replaced by this process's user where the token stands (an empty
// USER read as unset, GAPS `external-runs`); nothing without the file or the key, a `.gemini` that is no directory
// included, nothing where the folder named is no directory, and nothing for an absolute path, inside the
// repository or out of it (measured on 1.6.7: neither folder's files were read). The derive refuses a config of
// another shape than the page gives, or one naming `{user}` on a host with no account name; the launch reads none.
function personalDirectory(reader: Reader, root: string): string | undefined {
  const config = under(reader, root, REPOSITORY_CONFIG);
  const read = isFileAt(reader, config) ? configuredJson(reader, config) : undefined;
  if (read === undefined) return undefined;

  // The launch declares the file it reached whatever its shape; the derive refuses a shape the pages do not give,
  // and a `{user}` no account fills.
  let directory: string | undefined;
  let personal: string;
  try {
    directory = checkedRepositoryConfig(config, read)[PERSONAL_DIR_KEY];
    if (directory === undefined) return undefined;

    personal = personalPath(directory, config);
  } catch (error) {
    if (reader.mode === "launch") return undefined;

    throw error;
  }
  if (isAbsolute(personal)) return undefined;

  const spelled = under(reader, root, personal);

  return isDirectoryAt(reader, spelled) ? spelled : undefined;
}

/**
 * What a reader finds of its workspace before any scope is read, once per operation: the repository directories
 * from the root down (`repositoryDirectories`), the root itself (the given workspace where none is walked), and
 * the personal folder the root's config names (`personalDirectory`), the config read once for every reader of it.
 */
export interface Discovered {
  readonly reader: Reader;
  readonly directories: readonly string[];
  readonly root: string;
  readonly personal: string | undefined;
}

/**
 * `reader`'s workspace discovered (`Discovered`).
 *
 * @throws {Error} as `personalDirectory`
 */
export function discoveredOf(reader: Reader): Discovered {
  const directories = repositoryDirectories(reader);
  const root = directories[0] ?? reader.given;

  return { reader, directories, root, personal: personalDirectory(reader, root) };
}
