// What agy would start outside the process for a conversation, as the derive reads it and refuses the first
// (`ExternalRunError`: the derive starts nothing outside the process): the hooks whose output enters the first
// model call, the MCP servers, and the plug-ins named by the customization folders of the workspace and of each
// directory above it to the repository root (`.agents`, and the three spellings the discovery page also
// recognizes), by the personal folder the repository's root `.gemini/config.json` names, and by the home's
// `.gemini/config` (the hooks, MCP, plug-ins and discovery pages, read 2026-12-31; no probe laid one). The home's two files are placement paths, so a live run meets them; the
// home's plug-in folder and its personal manifests stay unlaid and unread (GAPS `rule-locations`), so neither side
// activates them. Where a page leaves a shape open, the refusal fires on presence: an over-refusal is safe, a
// missed run is not.

import { readdirSync } from "node:fs";
import { basename, dirname, isAbsolute, join, normalize, relative, resolve } from "node:path";
import type { ErrorObject, SchemaObject } from "ajv";
import Ajv2020 from "ajv/dist/2020.js";
import { mapValues, memoize, uniq, uniqBy } from "es-toolkit";
import { deepestError } from "../../../shared/ajv.ts";
import {
  isDirectorySync,
  isFileSync,
  isMissing,
  isPresent,
  isUnderFile,
  repositoryDirectories,
} from "../../../shared/fs.ts";
import { isJsonObject, type JsonObject, loadedJson } from "../../../shared/json.ts";
import { type ExternalRun, ExternalRunError } from "../../contract/harness/harness.ts";
import { callerUser } from "../../contract/harness/launch.ts";
import {
  claimedHostPath,
  type HomePath,
  laidPath,
  type Placement,
} from "../../contract/records/records.ts";
import { fieldPath, spelledField } from "../../contract/walk/paths.ts";
import { REPOSITORY_MARKERS } from "./customizations.ts";

// The GAPS row every run names.
const ROW = "external-runs";

// The customization folders agy reads at each directory: `.agents`, and the three names the discovery page says it
// also recognizes.
const AGENTS_DIRS = [".agents", ".agent", "_agents", "_agent"];

// The home's own customization folder, whose hooks and MCP files are laid.
const CONFIG_DIR = join(".gemini", "config");

// The repository's own config at its root (the discovery page), naming the personal customization folder: a path
// from the root with `{user}` standing for the caller's account (`callerUser`, the fence handed the same), whose
// customization folder is read before the project's, its manifests' relative paths from the root.
const REPOSITORY_CONFIG = join(".gemini", "config.json");
const PERSONAL_DIR_KEY = "personal_customization_dir";
const USER_TOKEN = "{user}";

// The hooks file of a folder (the hooks page).
const HOOKS_FILE = "hooks.json";

// The MCP servers file of a folder (the MCP page).
const MCP_FILE = "mcp_config.json";

// The folder of plug-ins (the plug-ins page).
const PLUGINS_DIR = "plugins";

// The discovery manifest naming more plug-ins (the discovery page).
const PLUGINS_MANIFEST = "plugins.json";

// A plug-in's manifest, in the order a refusal names them: the `.antigravity-plugin` one takes precedence over the
// root one (the build-plugins page); the discovery page recognizes a `.gemini-plugin` folder too, its place against
// the other unmeasured.
const PLUGIN_MANIFESTS = [
  join(".antigravity-plugin", "plugin.json"),
  join(".gemini-plugin", "plugin.json"),
  "plugin.json",
];

// The folders those manifests sit in, which hold no plug-in of their own.
const MANIFEST_DIRS: ReadonlySet<string> = new Set(
  PLUGIN_MANIFESTS.map((manifest) => dirname(manifest)).filter((folder) => folder !== "."),
);

// The root map of an MCP file (the MCP page).
const MCP_SERVERS_KEY = "mcpServers";

// A server's switch off (the MCP page).
const DISABLED_KEY = "disabled";

// A hook set's switch, false disabling the set without removing it (the hooks page).
const ENABLED_KEY = "enabled";

// A discovery manifest's list of locations (the discovery page).
const ENTRIES_KEY = "entries";

// A discovery manifest's list of the manifests it inherits (the discovery page).
const INHERITS_KEY = "inherits";

// An entry's folder path, and an inherited manifest's (the discovery page).
const PATH_KEY = "path";

// An entry's list of the names it keeps alone (the discovery page).
const INCLUDE_ONLY_KEY = "include_only";

// An entry's, or a manifest's, list of the names it hides (the discovery page).
const EXCLUDE_KEY = "exclude";

// A manifest path's home prefix, expanded against the OS home.
const HOME_PREFIX = "~";

// What a refusal says of a server entry.
const SERVER_EFFECT =
  "an MCP server entry, whose tools the MCP page says enter the request once the server is connected, a connection no derivation makes";

// What a refusal says of a plug-in manifest.
const PLUGIN_EFFECT =
  "a plug-in manifest, under which the plug-ins page lets a plug-in bundle skills, rules, MCP servers and hooks";

// What a refusal says of a manifest inheriting another.
const INHERITS_EFFECT =
  "a discovery manifest inheriting another, which the derive does not follow, so the plug-ins it names are unread (the discovery page)";

// The hook events whose stdout reaches the model at or before the first call of a turn (the hooks page):
// SessionStart injects steps once a session starts, PreInvocation before each model call, and UserPromptSubmit is
// the event a plug-in's compat hooks file names beside them. PreToolUse, PostToolUse, PostInvocation and Stop run
// after the first call, so the request depends on none of them and the derive proceeds past them.
const INJECTING_EVENTS: Readonly<Record<string, string>> = {
  SessionStart:
    "whose handlers the hooks page says inject steps once the session starts, before the first model call",
  PreInvocation: "whose handlers the hooks page says inject steps before each model call",
  UserPromptSubmit: "whose handlers the plug-ins page says run on a prompt, as a compat hook",
};

// The shapes the pages give of what is read, each held by one validator, a field of another shape refusing by name
// (`malformed`): a hooks file's injecting events hold handler lists, at the top level or under a set whose
// `enabled` is a switch (a set may carry an event's name); an MCP file's `mcpServers` maps names to entries, each
// with a `disabled` switch; a discovery manifest's `entries` name a path with its two name lists, its `exclude`
// names, and its `inherits` name paths. What is not read (another event, a handler's or a server's fields, an
// entry's other keys) goes unchecked.
const HANDLERS: SchemaObject = { type: "array" };
const NAMES: SchemaObject = { type: "array", items: { type: "string" } };
const INJECTING: Readonly<Record<string, SchemaObject>> = mapValues(
  INJECTING_EVENTS,
  () => HANDLERS,
);
const HOOK_SET: SchemaObject = {
  type: "object",
  properties: { ...INJECTING, [ENABLED_KEY]: { type: "boolean" } },
};
const HOOKS_SCHEMA: SchemaObject = {
  type: "object",
  properties: mapValues(INJECTING, (handlers) => ({ anyOf: [handlers, HOOK_SET] })),
  additionalProperties: { anyOf: [{ not: { type: "object" } }, HOOK_SET] },
};
const MCP_SCHEMA: SchemaObject = {
  type: "object",
  properties: {
    [MCP_SERVERS_KEY]: {
      type: "object",
      additionalProperties: { type: "object", properties: { [DISABLED_KEY]: { type: "boolean" } } },
    },
  },
};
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

// The words a refusal gives a schema type.
const TYPE_WORDS: Readonly<Record<string, string>> = {
  array: "list",
  boolean: "boolean",
  object: "object",
  string: "string",
};

// Each file's validator (`checkedBy`, a declaration hoisted above these), compiled on first use.
const checkedRepositoryConfig = checkedBy<RepositoryConfig>(REPOSITORY_CONFIG_SCHEMA);
const checkedHooks = checkedBy<JsonObject>(HOOKS_SCHEMA);
const checkedServers = checkedBy<JsonObject>(MCP_SCHEMA);
const checkedManifest = checkedBy<ManifestFile>(MANIFEST_SCHEMA);

/** The two files under the home a live run lays beside the rules and skills (`placementPaths`), each read here. */
export const CONFIG_PATHS: readonly HomePath[] = [HOOKS_FILE, MCP_FILE].map((file) => ({
  root: "home",
  path: join(CONFIG_DIR, file),
}));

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

/** One location a discovery manifest's entry names: the folder, and the names it keeps or drops. */
interface ManifestEntry {
  readonly path: string;
  readonly includeOnly: readonly string[] | undefined;
  readonly exclude: readonly string[];
}

/** A file read under the tree: where it is read, and the path the harness names it by. */
interface Named {
  readonly path: string;
  readonly named: string;
}

/** A discovery manifest as the reader takes it: its entries, the names it hides in every location, and whether it inherits another. */
interface Manifest {
  readonly entries: readonly ManifestEntry[];
  readonly exclude: readonly string[];
  readonly inherits: boolean;
}

/** Where a customization folder stands, and where its manifests' relative paths are tried (the discovery page): beside the folder's own directory, where it has one to try, then from the repository root; the personal folder's from the root alone. */
interface AgentsFolder {
  readonly folder: string;
  readonly beside: string | undefined;
  readonly root: string;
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

// A file held to `schema`, compiled on first use so the CLI starts without it; a file of another shape refuses.
function checkedBy<T>(schema: SchemaObject): (named: string, file: JsonObject) => JsonObject & T {
  const validator = memoize(() => new Ajv2020({ strict: true }).compile<T>(schema));

  return (named, file) => {
    const validate = validator();
    if (validate(file)) return file;

    const error = deepestError(validate.errors);
    if (error === undefined) throw new Error("the validator refused and named no error");

    throw malformed(named, error, file);
  };
}

// The injecting events of one hook set whose list holds a handler, each a run named under the set's key.
function injectingEvents(
  set: string | undefined,
  events: JsonObject,
  named: string,
): ExternalRun[] {
  return Object.entries(INJECTING_EVENTS).flatMap(([event, effect]) => {
    const handlers = events[event];
    if (!Array.isArray(handlers) || handlers.length === 0) return [];

    const key = set === undefined ? fieldPath(event) : fieldPath(set, event);

    return [{ kind: "hook", file: named, key, effect, row: ROW }];
  });
}

// A configuration file as agy loads it (`loadedJson`): nothing where agy loads nothing, a file under a file counting
// as missing (agy itself leaves `mcp_config.json` empty in a fresh home at its first start, seen on 1.6.6); a file
// this process cannot read refuses by name; a JSON object of another shape than the pages give refuses by its schema.
function configuredJson(path: string, named: string): JsonObject | undefined {
  return loadedJson(path, named, (error) => isMissing(error) || isUnderFile(error));
}

// The runs a hooks.json names: an injecting event at the top level, and under every object value a named hook set
// (the hooks page nests the events under a set's name; a set named like an event is read as a set too), a set with
// `enabled` false passed over, as the page says it disables the set without removing it.
function hookRuns({ path, named }: Named): ExternalRun[] {
  const read = configuredJson(path, named);
  if (read === undefined) return [];

  const file = checkedHooks(named, read);
  const nested = Object.entries(file).flatMap(([set, events]) =>
    isJsonObject(events) && events[ENABLED_KEY] !== false
      ? injectingEvents(set, events, named)
      : [],
  );

  return [...injectingEvents(undefined, file, named), ...nested];
}

// The servers an mcp_config.json names under its root `mcpServers` map (the MCP page), those not `disabled`.
function serverRuns({ path, named }: Named): ExternalRun[] {
  const read = configuredJson(path, named);
  if (read === undefined) return [];

  const servers = checkedServers(named, read)[MCP_SERVERS_KEY];
  if (!isJsonObject(servers)) return [];

  return Object.entries(servers).flatMap(([name, server]) =>
    isJsonObject(server) && server[DISABLED_KEY] === true
      ? []
      : [
          {
            kind: "server",
            file: named,
            key: fieldPath(MCP_SERVERS_KEY, name),
            effect: SERVER_EFFECT,
            row: ROW,
          },
        ],
  );
}

// The manifest a plug-in folder holds: the first of the three locations that is a file holding a JSON object, the
// nested one taking precedence (the build-plugins page); a directory in a location's place, or a manifest agy
// cannot load, leaves the next location to name the plug-in; nothing for a folder with none, or for a path that is
// no directory. A file this process cannot read refuses by name.
function manifestOf(placement: Placement, folder: string): string | undefined {
  if (!isDirectorySync(folder)) return undefined;

  return PLUGIN_MANIFESTS.map((manifest) => join(folder, manifest)).find(
    (path) =>
      isFileSync(path) && configuredJson(path, claimedHostPath(placement, path)) !== undefined,
  );
}

// The paths one level under `dir`, by name, files among them, since a hidden name is passed over before anything is
// asked of it and `manifestOf` takes no manifest from a file; a manifest's own metadata folder passed over (it
// holds a manifest, it is no plug-in); none where `dir` is no directory.
function pathsUnder(dir: string): string[] {
  if (!isDirectorySync(dir)) return [];

  return readdirSync(dir)
    .sort()
    .filter((name) => !MANIFEST_DIRS.has(name))
    .map((name) => join(dir, name));
}

// Whether a plug-in folder is among `names`, which match by folder name or by its path under the location
// (`database/migrate-schema`, the discovery page); the location itself, a single plug-in, has no path under it.
function among(folder: string, location: string, names: readonly string[]): boolean {
  const under = relative(location, folder);

  return names.includes(basename(folder)) || (under !== "" && names.includes(under));
}

// Whether an entry is hidden under `spelling`, one spelling of its own location: named by its `exclude` or by the
// manifest-wide `hidden` names and not by its `include_only`, which stays, since the page settles no order between
// the two and a kept item refuses. A location has no path under itself, so its name alone decides; `manifestsAt`
// hides a single plug-in so named and scans a collection.
function hiddenEntry(entry: ManifestEntry, hidden: readonly string[], spelling: string): boolean {
  const name = basename(spelling);

  return (
    (entry.exclude.includes(name) || hidden.includes(name)) &&
    !(entry.includeOnly?.includes(name) ?? false)
  );
}

// Whether `folder`, a child of the entry's location, is hidden there: named by the entry's `exclude` or by the
// manifest-wide `hidden` names, by its folder name or its path under the location, but not by `include_only`, whose
// name stays, since the page settles no order between the two and a kept item refuses. The location's own name is
// `hiddenEntry`'s.
function hiddenUnder(entry: ManifestEntry, hidden: readonly string[], folder: string): boolean {
  const listed = entry.includeOnly !== undefined && among(folder, entry.path, entry.includeOnly);

  return (among(folder, entry.path, entry.exclude) || among(folder, entry.path, hidden)) && !listed;
}

// The plug-in manifests a location gives (the discovery page): the folder's own manifest where it holds one it can
// load (a single plug-in), none where the location is hidden under its own name (`ownNameHidden`, its manifest read
// to tell the plug-in from a collection), else the folders `include_only` names, nested ones included, or whatever
// stands one level under it, a hidden name passed over before anything is asked of it, so a hidden folder's
// manifest is never read and its shape never refuses.
function manifestsAt(
  placement: Placement,
  entry: ManifestEntry,
  hidden: readonly string[],
  ownNameHidden: boolean,
): string[] {
  const own = manifestOf(placement, entry.path);
  if (own !== undefined) return ownNameHidden ? [] : [own];

  const children =
    entry.includeOnly?.map((name) => join(entry.path, name)) ?? pathsUnder(entry.path);

  return children.flatMap((folder) => {
    if (hiddenUnder(entry, hidden, folder)) return [];

    const manifest = manifestOf(placement, folder);

    return manifest === undefined ? [] : [manifest];
  });
}

// Whether anything stands at `path`, a file included; a path under a file stands nowhere.
function stands(path: string): boolean {
  try {
    return isPresent(path);
  } catch (error) {
    if (isUnderFile(error)) return false;

    throw error;
  }
}

// A manifest entry's path as agy resolves it (the discovery page): a leading `~` against the user home; an
// absolute path as given, a dot segment or a doubled separator resolved as the workspace resolves it; either where
// the tree stands for the workspace (`laidPath`); a relative one beside the holder's own directory where it has one
// and anything stands there, else from the repository root.
//
// untildify expands `~` against os.homedir(), the running user's, never the placement's user home.
function resolvedEntry(path: string, holder: AgentsFolder, placement: Placement): string {
  if (path === HOME_PREFIX || path.startsWith(`${HOME_PREFIX}/`)) {
    return laidPath(placement, join(placement.userHome, path.slice(HOME_PREFIX.length)));
  }
  if (isAbsolute(path)) return laidPath(placement, resolve(path));

  const beside = holder.beside === undefined ? undefined : join(holder.beside, path);

  return beside !== undefined && stands(beside) ? beside : join(holder.root, path);
}

// A discovery manifest (`plugins.json`) as the reader takes it, its entries' paths as configured: nothing for a
// folder without one.
function manifestIn(holder: AgentsFolder, placement: Placement): Manifest | undefined {
  const path = join(holder.folder, PLUGINS_MANIFEST);
  const named = claimedHostPath(placement, path);
  const read = configuredJson(path, named);
  if (read === undefined) return undefined;

  const file = checkedManifest(named, read);

  return {
    entries: (file.entries ?? []).map((entry) => ({
      path: entry.path,
      includeOnly: entry.include_only,
      exclude: entry.exclude ?? [],
    })),
    exclude: file.exclude ?? [],
    inherits: (file.inherits ?? []).length > 0,
  };
}

// The plug-ins the workspace activates, each by its manifest, or a discovery manifest inheriting another by its
// key: the folders under each customization folder's `plugins`, then the locations its `plugins.json` names, every
// manifest's `exclude` hiding a name in every location; a manifest reached twice counts once.
function pluginRuns(holders: readonly AgentsFolder[], placement: Placement): ExternalRun[] {
  const read = holders.map((holder) => ({ holder, manifest: manifestIn(holder, placement) }));
  const hidden = read.flatMap(({ manifest }) => manifest?.exclude ?? []);
  const inheriting = read.filter(({ manifest }) => manifest?.inherits === true);
  const found = read.flatMap(({ holder, manifest }) => {
    const standard: ManifestEntry = {
      path: join(holder.folder, PLUGINS_DIR),
      includeOnly: undefined,
      exclude: [],
    };

    // A configured entry's own name is checked by its configured spelling, normalized, and by the spelling the
    // harness sees of the located path (the claim, not the laid directory); `manifestsAt` says what a hidden name
    // gives. The standard directory is no entry: a manifest-wide name hides its plug-in folders alone.
    const located = (manifest?.entries ?? []).map((entry) => {
      const at = { ...entry, path: resolvedEntry(entry.path, holder, placement) };
      const ownNameHidden =
        hiddenEntry(entry, hidden, normalize(entry.path)) ||
        hiddenEntry(entry, hidden, claimedHostPath(placement, at.path));

      return { entry: at, ownNameHidden };
    });

    return [{ entry: standard, ownNameHidden: false }, ...located].flatMap(
      ({ entry, ownNameHidden }) => manifestsAt(placement, entry, hidden, ownNameHidden),
    );
  });
  const named = (path: string): string => claimedHostPath(placement, path);

  return [
    ...uniq(found).map(
      (manifest): ExternalRun => ({
        kind: "plug-in",
        file: named(manifest),
        effect: PLUGIN_EFFECT,
        row: ROW,
      }),
    ),
    ...inheriting.map(
      ({ holder }): ExternalRun => ({
        kind: "plug-in",
        file: named(join(holder.folder, PLUGINS_MANIFEST)),
        key: INHERITS_KEY,
        effect: INHERITS_EFFECT,
        row: ROW,
      }),
    ),
  ];
}

// The customization folders agy reads under `directory`: each of the four names that is a directory, its
// manifests' relative paths tried `beside` where that is given, then from `root`.
function foldersIn(directory: string, beside: string | undefined, root: string): AgentsFolder[] {
  return AGENTS_DIRS.map((name) => ({ folder: join(directory, name), beside, root })).filter(
    (holder) => isDirectorySync(holder.folder),
  );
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
// from the root, an absolute one where the tree stands for the workspace (`laidPath`), `{user}` replaced by this
// process's user where the token stands (an empty USER read as unset, GAPS `external-runs`); nothing without the
// file or the key, a `.gemini` that is no directory included.
function personalDirectory(root: string, placement: Placement): string | undefined {
  const path = join(root, REPOSITORY_CONFIG);
  if (!stands(path)) return undefined;

  const named = claimedHostPath(placement, path);
  const read = configuredJson(path, named);
  const directory =
    read === undefined ? undefined : checkedRepositoryConfig(named, read)[PERSONAL_DIR_KEY];
  if (directory === undefined) return undefined;

  const personal = personalPath(directory, named);

  return isAbsolute(personal) ? laidPath(placement, resolve(personal)) : resolve(root, personal);
}

/**
 * What the placement names that agy would start outside the process, in the order the derive refuses them: the
 * hooks under the injecting events of the home's and each customization folder's hooks.json (the repository's
 * personal folder first, which takes priority, then each directory's from the repository root down to the
 * workspace), the MCP servers of the home's and each folder's mcp_config.json, then the plug-ins; the folders are
 * read under the tree and named under the workspace, as the harness names them.
 *
 * @throws {Error} a file cannot be read for a reason other than its absence, or holds a JSON object of another
 *   shape than the pages give, by the path the harness names it by; one that is empty or not a JSON object holds
 *   nothing (`configuredJson`)
 */
export function externalRuns(placement: Placement): ExternalRun[] {
  const directories = repositoryDirectories(placement.tree, REPOSITORY_MARKERS);
  const root = directories[0] ?? placement.tree;
  const personal = personalDirectory(root, placement);
  // The personal folder first, as it takes priority; a folder reached twice (a personal directory that is the root
  // or a walked directory) counts once, as the personal one.
  const holders = uniqBy(
    [
      ...(personal === undefined ? [] : foldersIn(personal, undefined, root)),
      ...directories.flatMap((directory) =>
        foldersIn(directory, directory === root ? undefined : directory, root),
      ),
    ],
    (holder) => holder.folder,
  );
  // The home's file is named as read; a folder's under the claimed workspace.
  const files = (file: string): Named[] => {
    const home = join(placement.home, CONFIG_DIR, file);

    return [
      { path: home, named: home },
      ...holders.map(({ folder }) => {
        const path = join(folder, file);

        return { path, named: claimedHostPath(placement, path) };
      }),
    ];
  };

  return [
    ...files(HOOKS_FILE).flatMap(hookRuns),
    ...files(MCP_FILE).flatMap(serverRuns),
    ...pluginRuns(holders, placement),
  ];
}

/**
 * Nothing the placement names is started: the first hook, server or plug-in agy would start refuses the derive.
 *
 * @throws {ExternalRunError} the first run `externalRuns` finds
 * @throws {Error} as `externalRuns`
 */
export function refuseExternalRuns(placement: Placement): void {
  const [run] = externalRuns(placement);
  if (run !== undefined) throw new ExternalRunError(run);
}
