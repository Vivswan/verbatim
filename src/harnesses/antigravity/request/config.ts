// What agy would start outside the process for a conversation, as the derive reads it and refuses the first
// (`ExternalRunError`: the derive starts nothing outside the process): the hooks whose output enters the first
// model call, the MCP servers, and the plug-ins named by the customization folders of the workspace and of each
// directory above it to the repository root (`.agents`, and the three spellings the discovery page also
// recognizes), by the personal folder the repository's root `.gemini/config.json` names, and by the home's
// `.gemini/config` (the hooks, MCP, plug-ins and discovery pages, read 2026-12-31; no probe laid one). The home's two files are placement paths, so a live run meets them; the
// home's plug-in folder and its personal manifests stay unlaid and unread (GAPS `rule-locations`), so neither side
// activates them. Where a page leaves a shape open, the refusal fires on presence: an over-refusal is safe, a
// missed run is not. Every path is agy's own spelling, looked up in the view a fenced run reads (discovery.ts's
// `Reader`); the folders, the markers, the personal folder and the manifest reader are discovery.ts's, shared with
// the rule and skill reader.

import { basename, dirname, join, normalize, relative, resolve } from "node:path";
import type { SchemaObject } from "ajv";
import { mapValues, uniq, uniqBy } from "es-toolkit";
import { fieldPath, isJsonObject, type JsonObject } from "../../../shared/json.ts";
import { type ExternalRun, ExternalRunError } from "../../contract/harness/harness.ts";
import { holdsIn, identityOf, type View, viewOf } from "../../contract/placement/view.ts";
import type { HomePath, Placement, ReadPath, ReadPaths } from "../../contract/records/records.ts";
import { HOME_PATHS, manifestPaths, SCOPE_PATHS } from "./customizations.ts";
import {
  AGENTS_DIRS,
  type AgentsFolder,
  checkedBy,
  configuredJson,
  type Discovered,
  discoveredOf,
  foldersIn,
  homeReaderOf,
  isDirectoryAt,
  isFileAt,
  type ManifestEntry,
  manifestIn,
  namesUnder,
  PLUGINS_MANIFEST,
  placedUnder,
  REPOSITORY_CONFIG,
  type Reader,
  type ReadMode,
  RULES_MANIFEST,
  readerOf,
  resolvedEntry,
  SKILLS_MANIFEST,
  under,
} from "./discovery.ts";

// The GAPS row every run names.
const ROW = "external-runs";

// The home's own customization folder, whose hooks and MCP files are laid.
const CONFIG_DIR = join(".gemini", "config");

// The hooks file of a folder (the hooks page).
const HOOKS_FILE = "hooks.json";

// The MCP servers file of a folder (the MCP page).
const MCP_FILE = "mcp_config.json";

// The folder of plug-ins (the plug-ins page).
const PLUGINS_DIR = "plugins";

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

// A discovery manifest's list of the manifests it inherits (the discovery page), the key a refusal names.
const INHERITS_KEY = "inherits";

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
// Each file's validator, compiled on first use.
const checkedHooks = checkedBy<JsonObject>(HOOKS_SCHEMA);
const checkedServers = checkedBy<JsonObject>(MCP_SCHEMA);

/** The two files under the home a live run lays beside the rules and skills (`placementPaths`), each read here. */
const CONFIG_PATHS: readonly HomePath[] = [
  { root: "home", path: join(CONFIG_DIR, HOOKS_FILE), kind: "hook file" },
  { root: "home", path: join(CONFIG_DIR, MCP_FILE), kind: "config file" },
];

/** What agy reads under its home for a request: its rule files and folder, its skill roots, and its hooks and MCP files; the workspace's own are read whole. */
export function placementPaths(): readonly HomePath[] {
  return [...HOME_PATHS, ...CONFIG_PATHS];
}

// What agy reads in one directory it walks, `directory` as the reader spells it: the rules' and skills' side
// (customizations.ts) and the four customization folders, probed whether or not anything stands, and in each
// folder that stands (as `foldersIn` takes them) the three manifests, the hooks and MCP files, and the plug-ins
// folder.
function directoryPaths(reader: Reader, directory: string): ReadPath[] {
  const folders = AGENTS_DIRS.flatMap((folder): ReadPath[] => {
    const own: ReadPath = { path: folder, kind: "config file" };
    if (!isDirectoryAt(reader, under(reader, directory, folder))) return [own];

    return [
      own,
      ...[RULES_MANIFEST, SKILLS_MANIFEST, PLUGINS_MANIFEST, MCP_FILE].map(
        (file): ReadPath => ({ path: join(folder, file), kind: "config file" }),
      ),
      { path: join(folder, HOOKS_FILE), kind: "hook file" },
      { path: join(folder, PLUGINS_DIR), kind: "config file" },
    ];
  });

  return [...SCOPE_PATHS, ...folders].map((entry) => ({
    ...entry,
    path: under(reader, directory, entry.path),
  }));
}

// The customization folders the external-run reader walks: the personal folder's first, then each repository
// directory's from the root down, a folder reached twice once.
function holdersOf({ reader, directories, root, personal }: Discovered): AgentsFolder[] {
  return uniqBy(
    [
      ...(personal === undefined ? [] : foldersIn(reader, personal, undefined, root)),
      ...directories.flatMap((directory) =>
        foldersIn(reader, directory, directory === root ? undefined : directory, root),
      ),
    ],
    (holder) => identityOf(reader.view, holder.folder),
  );
}

/**
 * What agy reads for a request: its home's entries (`placementPaths`) and, beyond them, the repository root where
 * the workspace is one: the root's own files and folders (`directoryPaths`), the repository config that names a
 * personal folder, that folder's own where the config names one that is not the root itself (wherever it stands),
 * the locations the rule and skill manifests name, and the locations and every manifest path probed of the plug-ins
 * the customization folders name; each path as agy spells it, the workspace discovered once for every list
 * (`discoveredOf`).
 *
 * @throws {Error} as `discoveredOf`, `manifestPaths` and `pluginRuns`
 */
export function readPaths(placement: Placement): ReadPaths {
  const laid = placementPaths();
  const view = viewOf(placement, laid);
  const discovered = discoveredOf(readerOf(placement, view));
  const { reader, personal } = discovered;
  const own = personal !== undefined && resolve(personal) !== reader.claim;
  const plugins = pluginManifests(holdersOf(discovered), reader);

  return {
    laid,
    unlaid: [
      ...directoryPaths(reader, reader.claim),
      { path: under(reader, reader.claim, REPOSITORY_CONFIG), kind: "config file" },
      ...(own ? directoryPaths(reader, personal) : []),
      ...manifestPaths(placement, view, discovered),
      ...[...plugins.locations, ...plugins.probed].map(
        (path): ReadPath => ({ path, kind: "config file" }),
      ),
    ],
  };
}

/** A configuration file read: where this host holds it, and the path the harness names it by. */
interface Named {
  readonly named: string;
  readonly reader: Reader;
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
function hookRuns({ named, reader }: Named): ExternalRun[] {
  const read = configuredJson(reader, named);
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
function serverRuns({ named, reader }: Named): ExternalRun[] {
  const read = configuredJson(reader, named);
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

// The manifest a plug-in folder holds, as agy spells it: the first of the three locations that is a file holding a
// JSON object, the nested one taking precedence (the build-plugins page); a directory in a location's place, or a
// manifest agy cannot load, leaves the next location to name the plug-in; nothing for a folder with none, or for a
// path that is no directory. A file this process cannot read refuses by name.
function manifestOf(
  reader: Reader,
  folder: string,
  root: string,
  probed?: Set<string>,
): string | undefined {
  if (!confined(reader, folder, root) || !isDirectoryAt(reader, folder)) return undefined;

  return PLUGIN_MANIFESTS.map((manifest) => under(reader, folder, manifest)).find((named) => {
    if (!confined(reader, named, root)) return false;

    probed?.add(named);
    return isFileAt(reader, named) && configuredJson(reader, named) !== undefined;
  });
}

// Whether `spelling` stands inside `root` where both really stand in the reader's view, every link followed on
// either side (a workspace opened through a linked parent stands where its real parent puts it, as the 1.6.4
// release notes have agy open it): a plug-in folder or manifest reached through a link leading out of its allowed
// root is ignored, as agy ignores it (the 1.6.1 and 1.6.4 release notes); a spelling the view cannot settle stands
// where it is spelled.
function confined(reader: Reader, spelling: string, root: string): boolean {
  return holdsIn(reader.view, root, spelling);
}

// The paths one level under `dir`, by name, files among them, since a hidden name is passed over before anything is
// asked of it and `manifestOf` takes no manifest from a file; a manifest's own metadata folder passed over (it
// holds a manifest, it is no plug-in); none where `dir` is no directory.
function pathsUnder(reader: Reader, dir: string): string[] {
  return namesUnder(reader, dir)
    .filter((name) => !MANIFEST_DIRS.has(name))
    .map((name) => under(reader, dir, name));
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
  const name = basename(normalize(spelling));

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
  // The names compare by the spellings agy sees, resolved, so a folder reached across the bound tree keeps the name
  // `include_only` gave it.
  const [spelledFolder, location] = [resolve(folder), resolve(entry.path)];
  const listed =
    entry.includeOnly !== undefined && among(spelledFolder, location, entry.includeOnly);

  return (
    (among(spelledFolder, location, entry.exclude) || among(spelledFolder, location, hidden)) &&
    !listed
  );
}

// The plug-in manifests a location gives (the discovery page): the folder's own manifest where it holds one it can
// load (a single plug-in), none where the location is hidden under its own name (`ownNameHidden`, its manifest read
// to tell the plug-in from a collection), else the folders `include_only` names, nested ones included and one
// climbing out of the repository `root` passed over (measured on 1.6.7), or whatever stands one level under it, a
// hidden name passed over before anything is asked of it, so a hidden folder's manifest is never read and its
// shape never refuses.
function manifestsAt(
  reader: Reader,
  root: string,
  entry: ManifestEntry,
  hidden: readonly string[],
  ownNameHidden: boolean,
  probed?: Set<string>,
): string[] {
  // An `include_only` whose names all cleaned away keeps nothing, the location's own manifest included.
  if (entry.includeOnly !== undefined && entry.includeOnly.length === 0) return [];

  const own = manifestOf(reader, entry.path, root, probed);
  if (own !== undefined) return ownNameHidden ? [] : [own];
  if (!isDirectoryAt(reader, entry.path)) return [];

  const children =
    entry.includeOnly?.flatMap((name) => placedUnder(reader, entry.path, name, root) ?? []) ??
    pathsUnder(reader, entry.path);

  return children.flatMap((folder) => {
    if (hiddenUnder(entry, hidden, folder)) return [];

    const manifest = manifestOf(reader, folder, root, probed);

    return manifest === undefined ? [] : [manifest];
  });
}

/**
 * The plug-in manifests the customization folders name, each once, the locations their `plugins.json` entries
 * resolve to, every manifest path probed on the way (under a location and under each folder one level below it),
 * and the folders whose `plugins.json` inherits another manifest.
 */
interface PluginManifests {
  readonly found: string[];
  readonly locations: string[];
  readonly probed: string[];
  readonly inheriting: AgentsFolder[];
}

// The plug-ins the workspace activates, each by its manifest: the folders under each customization folder's
// `plugins`, then the locations its `plugins.json` names, every manifest's `exclude` hiding a name in every
// location; a manifest reached twice counts once.
function pluginManifests(holders: readonly AgentsFolder[], reader: Reader): PluginManifests {
  const read = holders.map((holder) => ({
    holder,
    manifest: manifestIn(reader, holder, PLUGINS_MANIFEST),
  }));
  const hidden = read.flatMap(({ manifest }) => manifest?.exclude ?? []);
  const inheriting = read.filter(({ manifest }) => manifest?.inherits === true);
  const locations: string[] = [];
  const probed = new Set<string>();
  const found = read.flatMap(({ holder, manifest }) => {
    const standard: ManifestEntry = {
      path: under(reader, holder.folder, PLUGINS_DIR),
      includeOnly: undefined,
      exclude: [],
    };

    // A configured entry's own name is checked by its configured spelling, normalized, and by the spelling the
    // harness sees of the located path (the claim, not the laid directory); `manifestsAt` says what a hidden name
    // gives. The standard directory is no entry: a manifest-wide name hides its plug-in folders alone.
    const located = (manifest?.entries ?? []).flatMap((entry) => {
      const path = resolvedEntry(reader, entry.path, holder);
      if (path === undefined) return [];

      const ownNameHidden =
        hiddenEntry(entry, hidden, normalize(entry.path)) || hiddenEntry(entry, hidden, path);
      locations.push(path);

      return [{ entry: { ...entry, path }, ownNameHidden }];
    });

    return [{ entry: standard, ownNameHidden: false }, ...located].flatMap(
      ({ entry, ownNameHidden }) =>
        manifestsAt(reader, holder.root, entry, hidden, ownNameHidden, probed),
    );
  });

  return {
    found: uniq(found),
    locations: uniq(locations),
    probed: [...probed],
    inheriting: inheriting.map(({ holder }) => holder),
  };
}

// The runs the plug-in manifests name, then a discovery manifest inheriting another by its key.
function pluginRuns(holders: readonly AgentsFolder[], reader: Reader): ExternalRun[] {
  const { found, inheriting } = pluginManifests(holders, reader);

  return [
    ...found.map(
      (manifest): ExternalRun => ({
        kind: "plug-in",
        file: manifest,
        effect: PLUGIN_EFFECT,
        row: ROW,
      }),
    ),
    ...inheriting.map(
      (holder): ExternalRun => ({
        kind: "plug-in",
        file: under(reader, holder.folder, PLUGINS_MANIFEST),
        key: INHERITS_KEY,
        effect: INHERITS_EFFECT,
        row: ROW,
      }),
    ),
  ];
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
export function externalRuns(
  placement: Placement,
  view: View = viewOf(placement, placementPaths()),
  mode: ReadMode = "derive",
): ExternalRun[] {
  const discovered = discoveredOf(readerOf(placement, view, mode));
  const { reader } = discovered;
  // The personal folder first, as it takes priority; a folder reached twice (a personal directory that is the root
  // or a walked directory) counts once, as the personal one.
  const holders = holdersOf(discovered);
  // The home's file is read under the home in this host's view, a regular file alone, as the placement lays it,
  // and named as read, whatever the claim (the placement contract); a folder's where the fenced view holds it,
  // named as agy spells it.
  const homeReader = homeReaderOf(placement, view, mode);
  const files = (file: string): Named[] => {
    const home = join(placement.home, CONFIG_DIR, file);

    return [
      ...(isFileAt(homeReader, home) ? [{ named: home, reader: homeReader }] : []),
      ...holders.flatMap(({ folder }) => {
        const named = under(reader, folder, file);

        return isFileAt(reader, named) ? [{ named, reader }] : [];
      }),
    ];
  };

  const hooks = files(HOOKS_FILE);
  const servers = files(MCP_FILE);
  const plugins = pluginRuns(holders, reader);
  // The launch has reached and declared every file; what each would start, or a shape the pages do not give, is
  // the derive's to refuse.
  if (mode === "launch") return [];

  return [...hooks.flatMap(hookRuns), ...servers.flatMap(serverRuns), ...plugins];
}

/**
 * Nothing the placement names is started: the first hook, server or plug-in agy would start refuses the derive.
 *
 * @throws {ExternalRunError} the first run `externalRuns` finds
 * @throws {Error} as `externalRuns`
 */
export function refuseExternalRuns(placement: Placement, view?: View): void {
  const [run] = externalRuns(placement, view);
  if (run !== undefined) throw new ExternalRunError(run);
}
