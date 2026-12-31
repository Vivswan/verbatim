// What agy would start outside the process for a conversation, as the derive reads it and refuses the first
// (`ExternalRunError`: the derive starts nothing outside the process): the hooks whose output enters the first
// model call, the MCP servers, and the plug-ins named by the customization folders of the workspace and of each
// directory above it to the repository root (`.agents`, and the three spellings the discovery page also
// recognizes) and by the home's `.gemini/config` (the hooks, MCP, plug-ins and discovery pages, read 2026-12-31;
// no probe laid one). The home's two files are placement paths, so a live run meets them; the
// home's plug-in folder and its personal manifests stay unlaid and unread (GAPS `rule-locations`), so neither side
// activates them. Where a page leaves a shape open, the refusal fires on presence: an over-refusal is safe, a
// missed run is not.

import { readdirSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import type { ErrorObject, SchemaObject } from "ajv";
import Ajv2020 from "ajv/dist/2020.js";
import { mapValues, memoize, uniq } from "es-toolkit";
import { deepestError } from "../../../shared/ajv.ts";
import { isDirectorySync, isPresent, repositoryDirectories } from "../../../shared/fs.ts";
import { isJsonObject, type JsonObject, jsonFileOf } from "../../../shared/json.ts";
import { type ExternalRun, ExternalRunError } from "../../contract/harness/harness.ts";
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

// A lookup under a file, where no path stands.
const NO_DIRECTORY_CODE = "ENOTDIR";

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

// The words a refusal gives a schema type.
const TYPE_WORDS: Readonly<Record<string, string>> = {
  array: "list",
  boolean: "boolean",
  object: "object",
  string: "string",
};

// Each file's validator (`checkedBy`, a declaration hoisted above these), compiled on first use.
const checkedHooks = checkedBy<JsonObject>(HOOKS_SCHEMA);
const checkedServers = checkedBy<JsonObject>(MCP_SCHEMA);
const checkedManifest = checkedBy<ManifestFile>(MANIFEST_SCHEMA);

/** The two files under the home a live run lays beside the rules and skills (`placementPaths`), each read here. */
export const CONFIG_PATHS: readonly HomePath[] = [HOOKS_FILE, MCP_FILE].map((file) => ({
  root: "home",
  path: join(CONFIG_DIR, file),
}));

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

/** Where a customization folder stands: the directory holding it, and the folder itself. */
interface AgentsFolder {
  readonly directory: string;
  readonly folder: string;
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

// The runs a hooks.json names: an injecting event at the top level, and under every object value a named hook set
// (the hooks page nests the events under a set's name; a set named like an event is read as a set too), a set with
// `enabled` false passed over, as the page says it disables the set without removing it.
function hookRuns({ path, named }: Named): ExternalRun[] {
  const read = jsonFileOf(path, named);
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
  const read = jsonFileOf(path, named);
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

// The manifest a plug-in folder holds, the first of the three locations; nothing for a folder with none, or for a
// path that is no directory.
function manifestOf(placement: Placement, folder: string): string | undefined {
  if (!isDirectorySync(folder)) return undefined;

  return PLUGIN_MANIFESTS.map((manifest) => join(folder, manifest)).find(
    (path) => jsonFileOf(path, claimedHostPath(placement, path)) !== undefined,
  );
}

// The folders one level under `dir`, by name, a link to a folder followed as the placement lays what it points at;
// none where `dir` is no directory.
function foldersUnder(dir: string): string[] {
  if (!isDirectorySync(dir)) return [];

  return readdirSync(dir)
    .sort()
    .map((name) => join(dir, name))
    .filter((path) => isDirectorySync(path));
}

// Whether a plug-in folder is among `names`, which match by folder name or by its path under the location
// (`database/migrate-schema`, the discovery page); the location itself, a single plug-in, has no path under it.
function among(folder: string, location: string, names: readonly string[]): boolean {
  const under = relative(location, folder);

  return names.includes(basename(folder)) || (under !== "" && names.includes(under));
}

// The plug-in manifests a location gives (the discovery page): the folder's own manifest where it carries one (a
// single plug-in), else the folders `include_only` names, nested ones included, or every folder one level under
// it; the entry's `exclude` hides a name under the entry and the manifest-wide `hidden` names in every location,
// but a name `include_only` lists stays, since the page settles no order between the two and a kept item refuses.
function manifestsAt(
  placement: Placement,
  entry: ManifestEntry,
  hidden: readonly string[],
): string[] {
  const own = manifestOf(placement, entry.path);
  const folders =
    own === undefined
      ? (entry.includeOnly?.map((name) => join(entry.path, name)) ?? foldersUnder(entry.path))
      : [entry.path];
  const listed = (folder: string): boolean =>
    entry.includeOnly !== undefined && among(folder, entry.path, entry.includeOnly);

  return folders.flatMap((folder) => {
    const excluded = among(folder, entry.path, entry.exclude) || among(folder, entry.path, hidden);
    if (excluded && !listed(folder)) return [];

    const manifest =
      own !== undefined && folder === entry.path ? own : manifestOf(placement, folder);

    return manifest === undefined ? [] : [manifest];
  });
}

// Whether anything stands at `path`, a file included; a path under a file stands nowhere.
function stands(path: string): boolean {
  try {
    return isPresent(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === NO_DIRECTORY_CODE) return false;

    throw error;
  }
}

// A manifest entry's path as agy resolves it (the discovery page): a leading `~` against the user home; an
// absolute path as given, a dot segment or a doubled separator resolved as the workspace resolves it; either where
// the tree stands for the workspace (`laidPath`); a relative one against the directory holding the customization
// folder where anything stands there, else against the repository root.
function resolvedEntry(
  path: string,
  holder: AgentsFolder,
  root: string,
  placement: Placement,
): string {
  if (path === HOME_PREFIX || path.startsWith(`${HOME_PREFIX}/`)) {
    return laidPath(placement, join(placement.userHome, path.slice(HOME_PREFIX.length)));
  }
  if (isAbsolute(path)) return laidPath(placement, resolve(path));

  const beside = join(holder.directory, path);

  return stands(beside) ? beside : join(root, path);
}

// A discovery manifest (`plugins.json`) as the reader takes it: nothing for a folder without one.
function manifestIn(
  holder: AgentsFolder,
  root: string,
  placement: Placement,
): Manifest | undefined {
  const path = join(holder.folder, PLUGINS_MANIFEST);
  const named = claimedHostPath(placement, path);
  const read = jsonFileOf(path, named);
  if (read === undefined) return undefined;

  const file = checkedManifest(named, read);

  return {
    entries: (file.entries ?? []).map((entry) => ({
      path: resolvedEntry(entry.path, holder, root, placement),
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
function pluginRuns(
  holders: readonly AgentsFolder[],
  root: string,
  placement: Placement,
): ExternalRun[] {
  const read = holders.map((holder) => ({ holder, manifest: manifestIn(holder, root, placement) }));
  const hidden = read.flatMap(({ manifest }) => manifest?.exclude ?? []);
  const inheriting = read.filter(({ manifest }) => manifest?.inherits === true);
  const found = read.flatMap(({ holder, manifest }) => {
    const standard: ManifestEntry = {
      path: join(holder.folder, PLUGINS_DIR),
      includeOnly: undefined,
      exclude: [],
    };

    return [standard, ...(manifest?.entries ?? [])].flatMap((entry) =>
      manifestsAt(placement, entry, hidden),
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

// The customization folders agy reads: under each directory from the repository root (a `.git` entry or a `.jj`
// directory, the discovery page) down to the workspace, each of the four names that is a directory.
function agentsFolders(directories: readonly string[]): AgentsFolder[] {
  return directories.flatMap((directory) =>
    AGENTS_DIRS.map((name) => ({ directory, folder: join(directory, name) })).filter((holder) =>
      isDirectorySync(holder.folder),
    ),
  );
}

/**
 * What the placement names that agy would start outside the process, in the order the derive refuses them: the
 * hooks under the injecting events of the home's and each customization folder's hooks.json, the MCP servers of the
 * home's and each folder's mcp_config.json, then the plug-ins; the folders are read under the tree and named under
 * the workspace, as the harness names them.
 *
 * @throws {Error} a file is not JSON, not a JSON object, or of another shape than the pages give, by the path the
 *   harness names it by
 */
export function externalRuns(placement: Placement): ExternalRun[] {
  const directories = repositoryDirectories(placement.tree, REPOSITORY_MARKERS);
  const root = directories[0] ?? placement.tree;
  const holders = agentsFolders(directories);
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
    ...pluginRuns(holders, root, placement),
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
