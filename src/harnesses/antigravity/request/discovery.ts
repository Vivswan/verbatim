// What agy discovers under a directory's customization folders, shared by the external-run reader (config.ts) and
// the rule and skill reader (customizations.ts): the folder spellings, the markers of the repository root, the
// repository's personal folder, and the discovery manifests (plugins.json, rules.json, skills.json), read as one
// shape and their entries resolved as the discovery page says (read 2026-12-31; the rule and skill manifests
// measured on 1.6.7 in the fence). Every path is agy's own spelling, placed in the view a fenced run reads
// (`fencedView`: the laid tree at the claim, a home laid apart at its own path, this host's and the fence's fresh
// directories above) and read on this host where the view says it stands; the home's own files are read in this
// host's view, under the home, whatever the claim (records.ts's `claimedPath`: the root a file is read under decides).

import { statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, normalize, relative, resolve, sep } from "node:path";
import type { ErrorObject, SchemaObject } from "ajv";
import Ajv2020 from "ajv/dist/2020.js";
import { up } from "empathic/walk";
import { memoize, trimEnd, uniq } from "es-toolkit";
import { deepestError } from "../../../shared/ajv.ts";
import { type JsonObject, loadedJson, spelledField } from "../../../shared/json.ts";
import {
  GIT_MARKER,
  isMissing,
  isUnderFile,
  type RepositoryMarker,
  within,
} from "../../../shared/paths.ts";
import { callerUser } from "../../contract/harness/launch.ts";
import { type Placement, spelledUnder } from "../../contract/records/records.ts";
import {
  fencedView,
  HOST_VIEW,
  isStanding,
  namesIn,
  type ResolvedPath,
  realOrSpelled,
  resolvePath,
  type View,
} from "../../contract/view/resolve.ts";

/** What marks the repository root agy walks up to: a `.git` entry (a directory or a linked worktree's file) or a `.jj` directory (measured on 1.6.5 and 1.6.6; a `.jj` file and an `.hg` directory are no root). */
export const REPOSITORY_MARKERS: readonly RepositoryMarker[] = [
  GIT_MARKER,
  { name: ".jj", directory: true },
];

// The customization folders agy reads at each directory: `.agents`, and the three names the discovery page says it
// also recognizes (the rule and skill manifests measured under `.agent` and `_agents` on 1.6.7).
const AGENTS_DIRS: readonly string[] = [".agents", ".agent", "_agents", "_agent"];

/** The discovery manifests, one per kind, each a `plugins.json`-shaped file in a customization folder. */
export const PLUGINS_MANIFEST = "plugins.json";
export const RULES_MANIFEST = "rules.json";
export const SKILLS_MANIFEST = "skills.json";

// The repository's own config at its root (the discovery page), naming the personal customization folder: a path
// from the root with `{user}` standing for the caller's account (`callerUser`, the fence handed the same).
const REPOSITORY_CONFIG = join(".gemini", "config.json");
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
 * Where a reader looks agy's spellings up: a view (a fenced run's of the placement, or this host's own for the
 * home's files), the claimed workspace as the session spells it (`given`, never normalized in an emitted path) and
 * resolved (`claim`, what the view reads), the homes laid apart under the claim, each its own path's, and the user
 * home a `~` expands against.
 */
export interface Reader {
  readonly view: View;
  readonly given: string;
  readonly claim: string;
  readonly apart: readonly string[];
  readonly userHome: string;
}

/**
 * What stands at a spelling in a reader's view. A file names where this host holds it. A directory names where
 * this host holds it, or nothing for one the fence makes fresh. Either says whether the spelling's own last name
 * is a link, which a listing of agy's does not follow.
 */
export type Stood =
  | { readonly kind: "file"; readonly hostPath: string; readonly linked: boolean }
  | { readonly kind: "directory"; readonly hostPath: string | undefined; readonly linked: boolean };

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
 * A configuration file as agy loads it (`loadedJson`) from `hostPath`, where this host holds it: nothing where agy
 * loads nothing, a file under a file counting as missing (agy itself leaves `mcp_config.json` empty in a fresh home
 * at its first start, seen on 1.6.6); a file this process cannot read refuses by `named`, the path agy spells; a
 * JSON object of another shape than the pages give refuses by its schema where the caller holds it to one.
 */
export function configuredJson(hostPath: string, named: string): JsonObject | undefined {
  return loadedJson(hostPath, named, (error) => isMissing(error) || isUnderFile(error));
}

/**
 * The reader of a placement's workspace. A workspace claimed at a path other than the tree's (their real paths
 * apart) is read in the fenced view: the tree at the claim, the claim's top-level entry remade fresh as the fence
 * remakes it (plan.ts), so nothing this host holds under that entry stands but the claim's chain, the claim and
 * the homes, which the sandbox binds back at their own paths (measured on 1.6.7: a `.git` above the claim reached
 * no live run). A claimless workspace is read in this host's own view, which the fence shows as it stands, no plan
 * laying anything. A home under the claim keeps its own spelling (records.ts's `laidPath`).
 */
export function readerOf(placement: Placement): Reader {
  const claim = resolve(placement.workspace);
  const homes = uniq([placement.home, placement.userHome].map((home) => resolve(home)));
  const apart = homes.filter((home) => home !== claim && within(claim, home));
  const claimed = realOrSpelled(claim) !== realOrSpelled(placement.tree);
  const entry = claim.split(sep)[1];
  const fresh = entry !== undefined && entry !== "" ? `${sep}${entry}` : undefined;

  return {
    view: claimed ? fencedView(placement.workspace, placement.tree, homes, fresh) : HOST_VIEW,
    given: placement.workspace,
    claim,
    apart,
    userHome: placement.userHome,
  };
}

/** The reader of a placement's homes: this host's own view, every path spelled as it stands, under which the home's files are read whatever the claim. */
export function homeReaderOf(placement: Placement): Reader {
  return { view: HOST_VIEW, given: sep, claim: sep, apart: [], userHome: placement.userHome };
}

/**
 * `spelling` as agy spells it: a path under the claimed workspace under the claim as the session spells it, one
 * under a home laid apart by the home's own path, any other resolved, as agy's own join cleans it.
 */
function named(reader: Reader, spelling: string): string {
  const clean = resolve(spelling);
  if (!within(reader.claim, clean) || reader.apart.some((home) => within(home, clean))) {
    return clean;
  }

  return spelledUnder(reader.given, relative(reader.claim, clean));
}

/** `path` joined under `base` as agy joins it (a lexical join, an absolute `path` under it like any other), spelled as agy spells the result (`named`). */
export function under(reader: Reader, base: string, ...path: string[]): string {
  return named(reader, join(base, ...path));
}

/**
 * Where the kernel places `spelling` in the reader's view, walked as a fenced run's lookup is (`resolvePath`, each
 * link read before it is followed).
 *
 * @throws {Error} the file system refuses a lookup on the way (a directory closed to this user, an I/O failure)
 */
export function placedAt(reader: Reader, spelling: string): ResolvedPath {
  return resolvePath(resolve(spelling), reader.view);
}

/**
 * Whether the last name of `spelling` is itself a link in the reader's view, which a listing of agy's does not
 * follow: judged at the name's own place, the parent walked first, so a link under a linked parent is one (its
 * input: `alias -> real` beside `real/rules/also.md -> ../../one.md`, asked as `alias/rules/also.md`); `placed` is
 * the walk of the spelling, which names the links it read.
 */
export function linkedAt(reader: Reader, spelling: string, placed: ResolvedPath): boolean {
  const clean = resolve(spelling);
  const parent = resolvePath(dirname(clean), reader.view);
  const own = parent.kind === "directory" ? join(parent.path, basename(clean)) : clean;

  return placed.links.some((link) => link.path === own);
}

/**
 * What stands at `spelling` in the reader's view; nothing for a missing or dangling name, a name under a file, a
 * path no walk opens, or what is never laid (a socket, a fifo, a device, under a home too, where the placement lays
 * regular files and directories alone).
 *
 * @throws {Error} as `placedAt`
 */
export function standing(reader: Reader, spelling: string): Stood | undefined {
  const clean = resolve(spelling);
  const placed = placedAt(reader, clean);
  if (!isStanding(placed)) return undefined;

  const linked = linkedAt(reader, clean, placed);
  // A place the fence makes fresh is a directory, nothing on this host standing for it.
  if (placed.layer === "fresh") return { kind: "directory", hostPath: undefined, linked };
  if (placed.kind === "directory") return { kind: "directory", hostPath: placed.hostPath, linked };

  return statSync(placed.hostPath).isFile()
    ? { kind: "file", hostPath: placed.hostPath, linked }
    : undefined;
}

/** Whether a directory stands at `spelling` in the reader's view, a link to one followed. */
export function isDirectoryAt(reader: Reader, spelling: string): boolean {
  return standing(reader, spelling)?.kind === "directory";
}

/** Where this host holds the regular file standing at `spelling` in the reader's view, a link followed; nothing for anything else there. */
export function fileAt(reader: Reader, spelling: string): string | undefined {
  const stood = standing(reader, spelling);

  return stood?.kind === "file" ? stood.hostPath : undefined;
}

/** The names the directory at `spelling` holds in the reader's view, in name order, as agy lists them; none where no directory stands there. */
export function namesUnder(reader: Reader, spelling: string): string[] {
  return (namesIn(resolve(spelling), reader.view) ?? []).sort();
}

// Whether `marker` stands in the directory `spelling` names in the reader's view: an entry by name, a directory
// where the marker asks one (as shared/fs.ts's root walk reads this host).
function marks(reader: Reader, spelling: string, marker: RepositoryMarker): boolean {
  const stood = standing(reader, under(reader, spelling, marker.name));

  return stood !== undefined && (marker.directory !== true || stood.kind === "directory");
}

/**
 * The directories agy reads from the repository root down to the workspace, each as agy spells it: the root is the
 * nearest of the workspace and its ancestors in the reader's view holding a marker (`REPOSITORY_MARKERS`), the
 * workspace alone without one. A claimless run's ancestors are this host's, which the fence shows as they are; a
 * claimed run's are the fresh chain the fence remakes, holding no marker, so the claim is its own root (measured on
 * 1.6.7: a `.git` above the claim on this host reached no live run).
 */
export function repositoryDirectories(reader: Reader): string[] {
  const root = up(reader.claim).find((candidate) =>
    REPOSITORY_MARKERS.some((marker) => marks(reader, candidate, marker)),
  );
  const directories =
    root === undefined ? [reader.claim] : up(reader.claim, { last: root }).reverse();

  return directories.map((directory) => named(reader, directory));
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

// An entry path agy spells on its own: a home-relative one against the user home, an absolute one as given;
// nothing for a relative one, which the holder's directories resolve. untildify expands `~` against os.homedir(),
// the running user's, never the placement's user home.
function ownSpelling(reader: Reader, path: string): string | undefined {
  if (path === HOME_PREFIX || path.startsWith(`${HOME_PREFIX}/`)) {
    return under(reader, reader.userHome, path.slice(HOME_PREFIX.length));
  }

  return isAbsolute(path) ? named(reader, path) : undefined;
}

// Whether a path agy spells lies inside the repository as agy sees it: under the repository root's spelling, both
// cleaned as agy's join cleans them (measured on 1.6.7: an entry or a nested item reaching outside the repository
// contributed nothing).
function insideRepository(root: string, spelling: string): boolean {
  return within(resolve(root), resolve(spelling));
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

  return insideRepository(root, spelled) ? spelled : undefined;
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
  const own = ownSpelling(reader, path);
  if (own !== undefined) return insideRepository(holder.root, own) ? own : undefined;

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
  const hostPath = standing(reader, spelling)?.hostPath;
  const read = hostPath === undefined ? undefined : configuredJson(hostPath, spelling);
  if (read === undefined) return undefined;

  const parsed = checkedManifest(spelling, read);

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

/**
 * The repository's personal customization folder, where its root config names one (the discovery page): the path
 * from the root, joined as agy joins it, `{user}` replaced by this process's user where the token stands (an empty
 * USER read as unset, GAPS `external-runs`); nothing without the file or the key, a `.gemini` that is no directory
 * included, nothing where the folder named is no directory, and nothing for an absolute path, inside the
 * repository or out of it (measured on 1.6.7: neither folder's files were read).
 *
 * @throws {Error} the config holds a JSON object of another shape than the page gives, or names `{user}` on a host
 *   with no account name
 */
export function personalDirectory(reader: Reader, root: string): string | undefined {
  const config = under(reader, root, REPOSITORY_CONFIG);
  const hostPath = standing(reader, config)?.hostPath;
  const read = hostPath === undefined ? undefined : configuredJson(hostPath, config);
  const directory =
    read === undefined ? undefined : checkedRepositoryConfig(config, read)[PERSONAL_DIR_KEY];
  if (directory === undefined) return undefined;

  const personal = personalPath(directory, config);
  if (isAbsolute(personal)) return undefined;

  const spelled = under(reader, root, personal);

  return isDirectoryAt(reader, spelled) ? spelled : undefined;
}
