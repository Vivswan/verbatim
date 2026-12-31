// The settings files the harness reads for a request, read against the profile's measured surface: the user file
// under the config directory, then the project and local files under the workspace's .claude directory, each leaf
// found in the profile's entries and applied as measured or refused by name (src/profile/settings/read/reader.ts). What
// the files name that the harness would start outside the process (a hook under a context-adding event, a plug-in
// switched on, an MCP server at a scope the rows cannot stand for) comes back as `externalRuns`, which the derive
// refuses by the first (the derive starts nothing outside the process) and the launch's shell rule reads past. The
// config file beside them holds the MCP servers the request's tool names resolve against and the device id its
// metadata carries. A file that is not a JSON object, or whose read fails for any reason but absence, is refused by
// its path (the shared reader); a workspace file is named under the claimed workspace, as the harness names it.

import { join } from "node:path";
import { keyBy } from "es-toolkit";
import {
  environmentOf,
  type OpsFill,
  type ScopedFile,
  scopedFilesOf,
} from "../../../profile/settings/read/reader.ts";
import type { SettingsProfile } from "../../../profile/settings/read/records.ts";
import {
  childrenOf,
  fieldPath,
  isJsonObject,
  type JsonObject,
  jsonFileOf,
} from "../../../shared/json.ts";
import type { ExternalRun } from "../../contract/harness/harness.ts";
import { claimedHostPath, type Placement } from "../../contract/records/records.ts";
import { configFileOf, ENV_KEY, SETTINGS_FILES } from "../harness/records.ts";

/** The prefix of an MCP tool's name, `mcp__<server>__<tool>` (the MCP page), the server's name in the form `MCP_NAME_FORM` leaves it. */
export const MCP_PREFIX = "mcp__";

/** The separator between the server and the tool; a server's name may hold one itself (`a__b` beside `a`, the changelog), so a configured tool's server is the one configured name that prefixes the rest, never the first separator. */
export const MCP_SEPARATOR = "__";

// A character of a server's name outside this set appears as `_` in its tools' names (the permissions and plugin
// sections of the MCP page), so a configured name is matched in that form and reported as the file spells it.
const MCP_NAME_FORM = /[^A-Za-z0-9_-]/g;

// A well-formed MCP name past the prefix: a server part, the separator, a tool part, each at least one character.
const MCP_NAME_PARTS = /^.+__.+$/;

// A plugin's server opens its name with this (the MCP page's `mcp__plugin_<plugin>_<server>__<tool>`), read on the
// segment before the first separator of a name no configured server prefixes; unmeasured.
const MCP_PLUGIN_SERVER_PREFIX = "plugin_";

// Where the harness reads its MCP servers (GAPS `mcp-row-tool`): the config file's user scope, measured in the
// fence with a stdio server there; the local scope, the config file's `projects` entry for the workspace with its
// servers and its per-project toggles, and the project scope, the workspace's `.mcp.json`, which `claude -p` loads
// without asking (the MCP page), unmeasured, so each is a run outside the process. The config file also holds the
// `userID` the request's `device_id` carries.
export const MCP_SERVERS_KEY = "mcpServers";
const USER_ID_KEY = "userID";
const PROJECTS_KEY = "projects";
const PROJECT_MCP_KEYS = ["mcpServers", "disabledMcpServers", "enabledMcpServers"];
const PROJECT_MCP_FILE = ".mcp.json";

/** The variable that picks the Bash tool's shell, read by the shell slot's rule (launch/shell.ts) off the files' environment block. */
export const SHELL_VARIABLE = "CLAUDE_CODE_SHELL";

// The GAPS rows an external run's refusal names: the settings files' for a hook or a plug-in, the MCP row for a server.
const SETTINGS_ROW = "settings-files";
const MCP_ROW = "mcp-row-tool";

// What the files name that the harness starts outside the process, which no probe of a laid file can stand for
// (the derive starts nothing): the hook events whose handlers' output the model sees, each with what a refusal says
// of it (SessionStart measured on 2.1.353 with a command hook, whose output led the environment message, while a
// silent hook moved nothing, which the derive cannot know without running it; the other three by the hooks page,
// read 2026-12-31), and the plug-ins a file switches on, whose hooks, skills, agents and MCP servers the plugins
// reference says join the session.
const HOOKS_KEY = "hooks";
const PLUGINS_KEY = "enabledPlugins";
const PLUGIN_EFFECT =
  "a plug-in the file enables, whose hooks, skills, agents and MCP servers the plugins reference says join the session, from the installed cache or in place from a local marketplace, neither of which the derive reads";
const HOOK_EVENTS: Readonly<Record<string, string>> = {
  SessionStart: "whose hook's output leads the environment message (a command hook measured)",
  UserPromptSubmit: "whose hook's output the hooks page says is added as context beside the prompt",
  UserPromptExpansion:
    "whose hook's output the hooks page says is added as context beside the expanded prompt",
  PostModelSwitch:
    "whose hook's output the hooks page says is added as context after a model switch",
};

/** The MCP servers the config file names at the measured scope, each by the form its tools' names carry (`MCP_NAME_FORM`) to the key the file spells, and the file, which a refusal names. */
export interface McpServers {
  readonly file: string;
  readonly names: ReadonlyMap<string, string>;
}

declare const MCP_NAME: unique symbol;

/** A tool name that opens with the MCP prefix, so it names a server's tool or means to; isMcpName is the one way to one. */
export type McpName = string & { readonly [MCP_NAME]: true };

/** How an MCP tool's name resolves against the configured servers. */
export type McpToolServer =
  /** One configured server prefixes the name: its form, and the key the file spells. */
  | { readonly kind: "server"; readonly server: string; readonly key: string }
  /** A well-formed name no configured server prefixes, which no server serves at the launch. */
  | { readonly kind: "unserved" }
  /** No server and tool parts around a separator. */
  | { readonly kind: "malformed" }
  /** A plugin's server, by its name's opening. */
  | { readonly kind: "plugin" }
  /** Two configured servers or more prefix the name, each spelled as the file does. */
  | { readonly kind: "ambiguous"; readonly keys: readonly string[] };

/** What the config file holds for a request: the device id the metadata carries (empty where the file has none), the MCP servers of the user scope, and the servers named at the two scopes the rows cannot stand for. */
interface ConfigFile {
  readonly deviceId: string;
  readonly mcpServers: McpServers;
  readonly runs: readonly ExternalRun[];
}

/** What the placement's settings files set that the request follows. */
export interface RequestSettings {
  /** The files as read, in merge order, which `appliedUnder` reads against the profile's surface once the turn's situation is known. */
  readonly files: readonly ScopedFile[];

  /** The profile's measured settings surface, or none where the profile carries none. */
  readonly surface: SettingsProfile | null;

  /** How the surface's ops are filled for this request as a file applies them: the placement's slot values written into each op's text (`opsFill`). */
  readonly fill: OpsFill;

  /**
   * What the files name that the harness would start outside the process, in file order: each file's hook handlers
   * under the context-adding events, then the plug-ins the files leave switched on once merged, then the MCP
   * servers of the local and project scopes; the derive refuses by the first, the launch reads past them.
   */
  readonly externalRuns: readonly ExternalRun[];

  /** The MCP servers the config file's user scope names. */
  readonly mcpServers: McpServers;

  /** The config file's `userID`, the request's `device_id`; empty where the file has none. */
  readonly deviceId: string;
}

/** One `enabledPlugins` entry a settings file sets: the plug-in, its switch, and the file. */
interface PluginSwitch {
  readonly name: string;
  readonly on: boolean;
  readonly file: string;
}

/** Whether `name` opens with the MCP prefix, so it names a server's tool or means to. */
export function isMcpName(name: string): name is McpName {
  return name.startsWith(MCP_PREFIX);
}

/** The server segment of an MCP name no configured server prefixes: the rest before its first separator, which decides a plugin's server and groups a gone server's withdrawn names. */
export function mcpServerSegmentOf(name: string): string {
  const [segment = ""] = name.slice(MCP_PREFIX.length).split(MCP_SEPARATOR);

  return segment;
}

/**
 * The configured server an MCP tool's name belongs to (`mcp__<server>__<tool>`): the one configured name, in the
 * form its tools carry, that prefixes the rest with a tool part after it; a name two prefix is ambiguous. A name
 * none prefixes is a plugin's by the segment before its first separator, else unserved, else malformed.
 */
export function mcpToolServerOf(name: McpName, servers: McpServers): McpToolServer {
  const rest = name.slice(MCP_PREFIX.length);
  const matches = [...servers.names].filter(([form]) => {
    const head = `${form}${MCP_SEPARATOR}`;

    return rest.startsWith(head) && rest.length > head.length;
  });
  const [first, second] = matches;
  if (first !== undefined && second === undefined) {
    return { kind: "server", server: first[0], key: first[1] };
  }
  if (first !== undefined) return { kind: "ambiguous", keys: matches.map(([, key]) => key) };

  if (!MCP_NAME_PARTS.test(rest)) return { kind: "malformed" };

  return mcpServerSegmentOf(name).startsWith(MCP_PLUGIN_SERVER_PREFIX)
    ? { kind: "plugin" }
    : { kind: "unserved" };
}

// The hooks a settings file names under the context-adding events, one run per event whose groups hold a handler
// (an empty group or list starts nothing).
function hooksOf(file: string, settings: JsonObject): ExternalRun[] {
  const hooks = settings[HOOKS_KEY];
  if (!isJsonObject(hooks)) return [];

  return Object.entries(HOOK_EVENTS).flatMap(([event, effect]) => {
    const groups = hooks[event];
    const handled =
      Array.isArray(groups) &&
      groups.some((group) => isJsonObject(group) && childrenOf(group.hooks ?? null).length > 0);

    return handled
      ? [{ kind: "hook", file, key: fieldPath(HOOKS_KEY, event), effect, row: SETTINGS_ROW }]
      : [];
  });
}

// The plug-in switches a settings file sets, as given.
function pluginsOf(file: string, settings: JsonObject): PluginSwitch[] {
  const plugins = settings[PLUGINS_KEY];
  if (!isJsonObject(plugins)) return [];

  return Object.entries(plugins).map(([name, on]) => ({ name, on: on === true, file }));
}

// The plug-ins the files leave switched on once merged in their order (a later file's switch stands over an
// earlier one's, as the settings merge), each a run named by the file whose switch stands.
function pluginRuns(files: readonly ScopedFile[]): ExternalRun[] {
  const standing = keyBy(
    files.flatMap((file) => pluginsOf(file.file, file.settings)),
    (plugin) => plugin.name,
  );

  return Object.values(standing)
    .filter((plugin) => plugin.on)
    .map((plugin) => ({
      kind: "plug-in",
      file: plugin.file,
      key: fieldPath(PLUGINS_KEY, plugin.name),
      effect: PLUGIN_EFFECT,
      row: SETTINGS_ROW,
    }));
}

// The config file as a request reads it, in one read: the device id, and the MCP servers the file names at the
// user scope (GAPS `mcp-row-tool`), which the session's rows stand for; the local scope's entry for the workspace
// and the workspace's project file, unmeasured and starting servers no row stands for, come back as external runs.
function configOf(placement: Placement): ConfigFile {
  const { root, path } = configFileOf(placement);
  const file = join(placement[root], path);
  const config = jsonFileOf(file);
  const servers = config?.[MCP_SERVERS_KEY];
  if (servers !== undefined && !isJsonObject(servers)) {
    throw new Error(
      `${file} sets ${MCP_SERVERS_KEY} to no object, a shape outside the MCP page's servers by name, unmeasured (GAPS mcp-row-tool); run with --live`,
    );
  }
  const names = new Map<string, string>();
  for (const key of Object.keys(servers ?? {})) {
    const form = key.replace(MCP_NAME_FORM, "_");
    const other = names.get(form);
    if (other !== undefined) {
      throw new Error(
        `${file} names the MCP servers ${other} and ${key}, whose tools would share the name form ${form}, which no capture measured (GAPS mcp-row-tool); run with --live`,
      );
    }
    names.set(form, key);
  }

  const runs: ExternalRun[] = [];
  const projects = config?.[PROJECTS_KEY];
  const project = isJsonObject(projects) ? projects[placement.workspace] : undefined;
  const local = isJsonObject(project)
    ? PROJECT_MCP_KEYS.find((key) => childrenOf(project[key] ?? null).length > 0)
    : undefined;
  if (local !== undefined) {
    runs.push({
      kind: "server",
      file,
      key: fieldPath(PROJECTS_KEY, placement.workspace, local),
      effect:
        "the local scope, whose servers and toggles the harness follows at the next turn and no capture measured",
      row: MCP_ROW,
    });
  }

  const projectFile = join(placement.tree, PROJECT_MCP_FILE);
  const projectNamed = claimedHostPath(placement, projectFile);
  if (childrenOf(jsonFileOf(projectFile, projectNamed)?.[MCP_SERVERS_KEY] ?? null).length > 0) {
    runs.push({
      kind: "server",
      file: projectNamed,
      key: MCP_SERVERS_KEY,
      effect:
        "the project scope, which the harness loads without asking under -p (the MCP page) and no capture measured",
      row: MCP_ROW,
    });
  }

  const userId = config?.[USER_ID_KEY];

  return {
    deviceId: typeof userId === "string" ? userId : "",
    mcpServers: { file, names },
    runs,
  };
}

/** The environment block the placement's settings files set, merged as the harness merges it: what the launch's slot rules read. */
export function settingsEnvironmentOf(placement: Placement): Readonly<Record<string, string>> {
  return environmentOf(scopedFilesOf(SETTINGS_FILES, placement), ENV_KEY);
}

/**
 * What the placement's settings files set that the request follows, the files kept for `appliedUnder` against
 * `surface`, the profile's measured settings.
 *
 * @throws {Error} a settings file cannot be read or is not a JSON object; or the config file's `mcpServers` is no
 *   object, or two of its names share a form. A hook, a plug-in, or a server the harness would start comes back in
 *   `externalRuns`, never thrown here, since the launch's shell rule reads through the files too.
 */
export function requestSettings(
  placement: Placement,
  surface: SettingsProfile | null,
  fill: OpsFill,
): RequestSettings {
  const files = scopedFilesOf(SETTINGS_FILES, placement);
  const config = configOf(placement);

  return {
    files,
    surface,
    fill,
    externalRuns: [
      ...files.flatMap((file) => hooksOf(file.file, file.settings)),
      ...pluginRuns(files),
      ...config.runs,
    ],
    mcpServers: config.mcpServers,
    deviceId: config.deviceId,
  };
}
