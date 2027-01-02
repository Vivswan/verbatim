// The settings files the harness reads for a request, as the placement holds them: the user file under the config
// directory, then the project and local files under the workspace's .claude directory. Their `env` blocks merge a
// variable at a time, a later file's value over an earlier one's (measured on 2.1.353; GAPS `settings-files`). The
// shape read is the measured set alone, of three kinds: the keys the derive follows (the effort variable and its cap,
// the betas and task switches at their measured words, the shell override, the deny rules, the attribution strings,
// the workflows switch), the keys a capture showed moving nothing, each at the values measured, and the keys a
// capture showed moving the body in a way no profile renders, which the derive refuses by file naming the effect.
// A hook whose output the harness adds as context, and an MCP server at a scope the rows cannot stand for, come back
// as `externalRuns`, which the derive refuses by the first (the derive starts nothing outside the process) and the
// launch's shell rule reads past, since the live run leaves them to the harness.
// Every other key the settings reference's index names, every variable the env-vars page documents but those read,
// and every value outside the measured set refuses by name until a capture measures it: a derived request is exact
// or off, and nothing is classified from the pages alone (the census of both pages, read on 2026-12-29, is
// settings.test.ts under tests). A variable the page does not document, outside the harness's prefixes, is the
// user's own and rides along. A file that is not a JSON object, or whose read fails for any reason but absence, is
// refused by its path (the shared reader); a workspace file is named under the claimed workspace, as the harness
// names it.

import { isAbsolute, join, resolve } from "node:path";
import type { SchemaObject } from "ajv";
import Ajv2020 from "ajv/dist/2020.js";
import { compact, keyBy, mapValues, memoize, partition, uniq } from "es-toolkit";
import { deepestError } from "../../../shared/ajv.ts";
import {
  childrenOf,
  fieldPath,
  isJsonObject,
  type JsonObject,
  jsonObjectOf,
  spelledField,
} from "../../../shared/json.ts";
import { errorCode, isMissing, within } from "../../../shared/paths.ts";
import type { ExternalRun } from "../../contract/harness/harness.ts";
import { homeViewOf, readTextAt, type View } from "../../contract/placement/view.ts";
import type { Placement, ReadPath } from "../../contract/records/records.ts";
import { fencedView, resolvePath } from "../../contract/view/resolve.ts";
import { configFileOf, SETTINGS_FILE } from "../harness/records.ts";
import { errorFault, faultText } from "../store/schema.ts";

const WORKSPACE_SETTINGS_DIR = ".claude";
const LOCAL_SETTINGS_FILE = "settings.local.json";
const CAP_KEY = "maxEffortLevel";
const DENY_PATH = "permissions.deny";
const DIRECTORIES_KEY = "additionalDirectories";
const DIRECTORIES_PATH = `permissions.${DIRECTORIES_KEY}`;
// The automount root under which the errors page says the harness refuses a working directory without looking it
// up (`/net/<host>`), a link reaching one included, but for one under the same host's automount it was launched
// from; the walk halts on every path under it, stricter, and no capture measured it, so such an entry refuses by name.
const AUTOMOUNT_ROOT = "/net";
const NETWORK_PATH = `under ${AUTOMOUNT_ROOT}, a network path the harness refuses without looking it up`;
// Why the directories key is refused in each workspace file (the permissions page): the project file's entries
// wait for the workspace's trust, the local file's apply unless git tracks the file or `.claude` is a link, which
// the derive does not read; either is unmeasured.
const PROJECT_FILE_REASON = "whose entries wait for the workspace's trust";
const LOCAL_FILE_REASON =
  "whose entries apply unless git tracks the file or .claude is a link, which the derive does not read";

// A deny rule is a bare tool name or `Tool(content)`, the permissions page's two forms. Measured: a bare built-in
// tool leaves the request, a command pattern on Bash removes nothing, and an MCP tool's rule (`mcp__server__tool`,
// bare or with a pattern) removes nothing with no server configured (`DeniedTools.mcp` carries them, since a request
// holding an MCP tool is unmeasured); the derive takes a pattern on a tool it renders nothing for the same way.
// Unmeasured and refused: an MCP rule on a whole server (`mcp__server`, or a parameter rule on it, which the harness
// skips at load, the permissions page), an MCP name spelled with a hyphen (the MCP page shows one) or with an empty
// segment, the whole-tool form `Tool(*)`, a glob in the
// tool's name (`*`, which the page shows for MCP servers too, and `?` or `[`, which it does not), a pattern on a
// tool whose listing or reminder the derive renders (the permissions and skills pages: `Agent(name)` disables the
// subagent, `Skill(name)` blocks the skill), a pattern with empty content, and a rule in neither form (a space or a
// parenthesis in the name), which the harness skips with a warning (the settings page). The one published rule
// parser (`@dsh-cc/permission-rules`) reads `Bash()` and `Bash(*)` as the bare tool and `Web*` or `foo bar?` as a
// tool's name, so it cannot tell these forms apart; the forms are sorted here.
const BARE_RULE = /^[A-Za-z][A-Za-z0-9_]*$/;
const PATTERN_RULE = /^([^()]*)\((.*)\)$/;
const GLOB = "*";
const GLOB_NAME = /^[A-Za-z0-9_-]*[*?[\]][A-Za-z0-9_*?[\]-]*$/;
const RENDERED_TOOLS = ["Agent", "Skill", "Read", "ToolSearch"];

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

// The deny rule shapes measured: a hyphenated name refuses as an unmeasured spelling; a tool's rule has a server part
// and a tool part of word characters with single underscores inside.
const HYPHENATED_MCP_NAME = /^mcp__[A-Za-z0-9_-]*-[A-Za-z0-9_-]*$/;
const MCP_SEGMENT = "[A-Za-z0-9]+(?:_[A-Za-z0-9]+)*";
const MCP_TOOL = new RegExp(`^mcp__${MCP_SEGMENT}__${MCP_SEGMENT}$`);

// Where the harness reads its MCP servers (GAPS `mcp-row-tool`): the config file's user scope, measured in the
// fence with a stdio server there; the local scope, the config file's `projects` entry for the workspace with its
// servers and its per-project toggles, and the project scope, the workspace's `.mcp.json`, which `claude -p` loads
// without asking (the MCP page), unmeasured, so each refuses by file where it names a server. The config file also
// holds the `userID` the request's `device_id` carries.
export const MCP_SERVERS_KEY = "mcpServers";
const USER_ID_KEY = "userID";
const PROJECTS_KEY = "projects";
const PROJECT_MCP_KEYS = ["mcpServers", "disabledMcpServers", "enabledMcpServers"];
const PROJECT_MCP_FILE = ".mcp.json";
/** The paths under the workspace the settings reads: the project and local settings files, and the project MCP file. */
export const WORKSPACE_SETTINGS_PATHS: readonly ReadPath[] = [
  { path: join(WORKSPACE_SETTINGS_DIR, SETTINGS_FILE), kind: "settings file" },
  { path: join(WORKSPACE_SETTINGS_DIR, LOCAL_SETTINGS_FILE), kind: "settings file" },
  { path: PROJECT_MCP_FILE, kind: "config file" },
];

// The variables the request follows, named as the env-vars page names them; the shell override is read by the
// shell slot's rule (launch/shell.ts), at any value.
const EFFORT_VARIABLE = "CLAUDE_CODE_EFFORT_LEVEL";
const BETAS_VARIABLE = "CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS";
const TODO_TOOLS_VARIABLE = "CLAUDE_CODE_ENABLE_TODO_TOOLS";
const TASKS_VARIABLE = "CLAUDE_CODE_ENABLE_TASKS";
/** The variable that picks the Bash tool's shell, read by the shell slot's rule (launch/shell.ts). */
export const SHELL_VARIABLE = "CLAUDE_CODE_SHELL";
const FOLLOWED_VARIABLES = [
  EFFORT_VARIABLE,
  BETAS_VARIABLE,
  TODO_TOOLS_VARIABLE,
  TASKS_VARIABLE,
  SHELL_VARIABLE,
];

// The switch values a capture measured: the betas switch on at `1` and `true` and off at `0`, the todo switch on at
// `1`, the tasks switch off at `0`. The page's other spellings (`yes`, `on`, `false`, `no`, `off`) are unmeasured
// and refuse by field.
const SWITCH_WORDS: Readonly<Record<string, readonly string[]>> = {
  [BETAS_VARIABLE]: ["1", "true", "0"],
  [TODO_TOOLS_VARIABLE]: ["1"],
  [TASKS_VARIABLE]: ["0"],
};
const OFF_WORD = "0";

// The agent-teams switch, measured at `1` alone: three properties join the Agent tool's schema (`unrenderable`).
const TEAMS_VARIABLE = "CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS";

// The two alias-target variables read, each with the alias it resolves, and the model aliases the model-config
// page lists (the page spells them in lower case and puts `[1m]` after two in its table; the test ignores case and
// takes the suffix after any, an over-refusal at worst): under a request
// naming a full model id a target moved nothing, while under a request naming its alias the body followed the
// target (measured under `sonnet`: the target's layout and `max_tokens`), which no profile of the alias serves;
// another alias beside a target is unmeasured. Either pair refuses by name.
const ALIAS_TARGETS: Readonly<Record<string, string>> = {
  ANTHROPIC_DEFAULT_HAIKU_MODEL: "haiku",
  ANTHROPIC_DEFAULT_SONNET_MODEL: "sonnet",
};
const MODEL_ALIASES = new Set(["default", "best", "fable", "sonnet", "opus", "haiku", "opusplan"]);
const LONG_CONTEXT_SUFFIX = "[1m]";

// The GAPS rows an external run's refusal names: the settings files' for a hook, the MCP row for a server.
const SETTINGS_ROW = "settings-files";
const MCP_ROW = "mcp-row-tool";

// The hook events whose hook output the harness adds as context the model sees, each with what a refusal says of
// it: SessionStart measured on 2.1.353 with a command hook (its output leads the environment message; a silent hook
// moved nothing, which the derive cannot know without running it), the other three by the hooks page (read
// 2026-12-31). A handler of any of the page's five types under them (a command, an HTTP endpoint, an MCP tool, a
// prompt, a subagent) is a run outside the process the derive never makes, so a handler's fields go unread; every
// other event stays outside the shape read, unmeasured.
const HOOKS_KEY = "hooks";

// The plug-ins a settings file enables (the settings reference's `enabledPlugins`: a map of `name@marketplace` to
// a switch), each a run outside the process: the plugins reference says a plug-in bundles hooks, skills, agents and
// MCP servers, which join the session from the installed cache, or in place for a relative-path plug-in of a
// marketplace added from a local path (the loading page); the derive reads neither, and an entry switched off
// enables nothing.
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

const STRING: SchemaObject = { type: "string" };
const STRINGS: SchemaObject = { type: "array", items: STRING };
const BOOLEAN: SchemaObject = { type: "boolean" };

function words(...values: readonly string[]): SchemaObject {
  return { type: "string", enum: values };
}

function numbers(...values: readonly number[]): SchemaObject {
  return { type: "number", enum: values };
}

function closed(
  properties: Readonly<Record<string, SchemaObject>>,
  required: readonly string[] = [],
): SchemaObject {
  return { type: "object", properties, required, additionalProperties: false };
}

function listOf(items: SchemaObject): SchemaObject {
  return { type: "array", items };
}

// An event's hook groups as the shape reads them: each group's `hooks` list of handlers, every handler an object
// whose fields go unread since its presence refuses (one group of one command hook measured, as were an empty group
// and an empty list, which moved nothing); a `matcher` is outside the shape.
const HOOK_GROUPS = listOf(closed({ hooks: listOf({ type: "object" }) }, ["hooks"]));

// The variables a capture showed moving nothing in a user file. The base URL, the two key variables, the custom
// headers, and the binary's temp directory pass at any string: the launcher's `--settings` pin outranks the three
// files (launch/launch.ts), and a managed file, which it does not outrank, the launcher refuses. Every other one
// passes at the words measured: the switches at `1` and `0`, or at `1` alone, the two limits at two numbers, the two
// alias targets at two strings under a request naming a full model id. One name the env-vars page does not document
// is among them (the advisor switch).
const PASSED_VARIABLES: Readonly<Record<string, SchemaObject>> = {
  ANTHROPIC_API_KEY: STRING,
  ANTHROPIC_AUTH_TOKEN: STRING,
  ANTHROPIC_BASE_URL: STRING,
  ANTHROPIC_CUSTOM_HEADERS: STRING,
  ANTHROPIC_DEFAULT_HAIKU_MODEL: STRING,
  ANTHROPIC_DEFAULT_SONNET_MODEL: STRING,
  CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY: words("1", "0"),
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: words("1"),
  CLAUDE_CODE_ENABLE_EXPERIMENTAL_ADVISOR_TOOL: words("1"),
  CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: words("1"),
  CLAUDE_CODE_IDE_SKIP_AUTO_INSTALL: words("1", "0"),
  CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS: words("8", "16"),
  CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH: words("1", "2"),
  CLAUDE_CODE_NO_FLICKER: words("1", "0"),
  CLAUDE_CODE_TMPDIR: STRING,
  DISABLE_ERROR_REPORTING: words("1", "0"),
  DISABLE_FEEDBACK_COMMAND: words("1", "0"),
  DISABLE_TELEMETRY: words("1", "0"),
};
const READ_VARIABLES = [...FOLLOWED_VARIABLES, TEAMS_VARIABLE, ...Object.keys(PASSED_VARIABLES)];

// The prefixes under which the env-vars page documents the harness's variables, and the twelve documented names
// outside them: every one but those read refuses by name, unmeasured; a variable outside the prefixes and the
// names rides along (the census test holds the page's list).
const HARNESS_PREFIXES =
  "^(CLAUDE|ANTHROPIC_|DISABLE_|MCP_|OTEL_|VERTEX_REGION_|API_|BASH_|ENABLE_|FORCE_|MAX_)";
const HARNESS_NAMES = [
  "AWS_BEARER_TOKEN_BEDROCK",
  "BETA_TRACING_ENDPOINT",
  "CCR_FORCE_BUNDLE",
  "DEBUG",
  "DO_NOT_TRACK",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "IS_DEMO",
  "NO_PROXY",
  "SLASH_COMMAND_TOOL_CHAR_BUDGET",
  "TASK_MAX_OUTPUT_LENGTH",
  "USE_BUILTIN_RIPGREP",
];

// The default modes a capture showed moving nothing under the launcher's flag; the other words are unmeasured.
const MEASURED_DEFAULT_MODES = ["acceptEdits", "bypassPermissions"];

// The keys a capture showed moving nothing in a user file, each at the values measured: a boolean at both, a word
// list at the words probed, a number at two values, a free string (a model, a helper's command line, a status
// line's command) at any non-empty string; `statusLine` requires its `type` and `command` (the published schema
// asks a character of the helper's command alone). One key the index does not name (`skipWorkflowUsageWarning`) left the file read.
const PASSED_KEYS: Readonly<Record<string, SchemaObject>> = {
  model: { type: "string", minLength: 1 },
  apiKeyHelper: { type: "string", minLength: 1 },
  autoCompactWindow: numbers(500_000, 200_000),
  autoUpdatesChannel: words("latest", "stable"),
  cleanupPeriodDays: numbers(20, 3650),
  editorMode: words("normal", "vim"),
  preferredNotifChannel: words("auto", "terminal_bell", "notifications_disabled"),
  skipDangerousModePermissionPrompt: BOOLEAN,
  skipWebFetchPreflight: BOOLEAN,
  skipWorkflowUsageWarning: BOOLEAN,
  statusLine: closed(
    { type: words("command"), command: { type: "string", minLength: 1 }, padding: numbers(2) },
    ["type", "command"],
  ),
  teammateMode: words("in-process", "auto"),
  theme: words("dark", "light"),
  useAutoModeDuringPlan: BOOLEAN,
};

// What the derive's refusal names for each setting whose measured effect no profile renders.
const BETAS_EFFECT = "which loads the deferred tools' schemas the profile does not keep";
const TEAMS_EFFECT =
  "which adds the mode, name, and team_name properties to the Agent tool's schema, text no profile keeps";
const ATTRIBUTION_KEY = "attribution";
const WORKFLOWS_KEY = "enableWorkflows";
const OFF_WORKFLOWS = "false";

// The words that turn a switch on, in any casing, the env-vars page's list; a settings file's switch reaches here
// at its measured words alone, while a skill frontmatter's string forms use the whole list.
const ON_WORDS = new Set(["1", "true", "yes", "on"]);

// The effort ladder, lowest first, the order a cap reads it in. The body was seen to carry `low` (through the
// variable) and `xhigh` (through the launcher's flag) as given; `max` is the harness's highest level, which no
// capture sent; `auto` and `unset` make it send none. A cap of `max` is no cap. A saved level, top-level or under
// `modelSettings`, takes the settings reference's four words.
const EFFORT_ORDER = ["low", "medium", "high", "xhigh", "max"];
const MAX_EFFORT = "max";
const NO_CAP = MAX_EFFORT;
const SAVED_EFFORT = ["low", "medium", "high", "xhigh"];

// The keywords by which a fault names a key or variable the shape does not read.
const REFUSING_KEYWORDS = new Set(["additionalProperties", "propertyNames"]);

// The shape read: the measured set, closed. `$schema`, the allow and ask rules, and the two default modes moved
// nothing beside a deny rule; `effortLevel` and a model's `effortLevel` moved nothing in a headless run, where the
// launcher's flag names the effort. The allow and ask rules are not read, so their syntax goes unchecked: the
// settings page skips a malformed rule with a warning and keeps the file. The additional directories are read by
// `directoriesOf`. The last three keys are read for their effects: `attribution` at its two strings, both required
// (a partial object is unmeasured), `hooks` as the context-adding events' groups of handlers (`HOOK_EVENTS`),
// `enableWorkflows` at both values, of which `true` moved nothing.
const SETTINGS_SCHEMA: SchemaObject = {
  type: "object",
  properties: {
    $schema: STRING,
    env: {
      type: "object",
      propertyNames: {
        type: "string",
        anyOf: [
          words(...READ_VARIABLES),
          {
            type: "string",
            not: {
              anyOf: [{ type: "string", pattern: HARNESS_PREFIXES }, words(...HARNESS_NAMES)],
            },
          },
        ],
      },
      properties: {
        [EFFORT_VARIABLE]: words(...EFFORT_ORDER),
        ...mapValues(SWITCH_WORDS, (values) => words(...values)),
        [TEAMS_VARIABLE]: words("1"),
        ...PASSED_VARIABLES,
      },
      additionalProperties: STRING,
    },
    permissions: closed({
      deny: STRINGS,
      allow: STRINGS,
      ask: STRINGS,
      defaultMode: words(...MEASURED_DEFAULT_MODES),
      [DIRECTORIES_KEY]: STRINGS,
    }),
    [CAP_KEY]: words(...EFFORT_ORDER),
    modelSettings: {
      type: "object",
      additionalProperties: closed({ effortLevel: words(...SAVED_EFFORT) }),
    },
    effortLevel: words(...SAVED_EFFORT),
    ...PASSED_KEYS,
    [ATTRIBUTION_KEY]: closed({ commit: STRING, pr: STRING }, ["commit", "pr"]),
    [HOOKS_KEY]: closed(mapValues(HOOK_EVENTS, () => HOOK_GROUPS)),
    [PLUGINS_KEY]: { type: "object", additionalProperties: BOOLEAN },
    [WORKFLOWS_KEY]: BOOLEAN,
  },
  additionalProperties: false,
};

// The validator is compiled on the first settings file read, so the CLI starts without it.
const settingsValidator = memoize(() =>
  new Ajv2020({ strict: true }).compile<Settings>(SETTINGS_SCHEMA),
);

/** A settings file as the shape read has it, the keys the derive reads nothing from left out. */
interface Settings {
  readonly env?: Readonly<Record<string, string>>;
  readonly permissions?: {
    readonly deny?: readonly string[];
    readonly additionalDirectories?: readonly string[];
  };
  readonly maxEffortLevel?: string;
  readonly attribution?: { readonly commit: string; readonly pr: string };
  readonly hooks?: Readonly<Record<string, readonly { readonly hooks: readonly unknown[] }[]>>;
  readonly enabledPlugins?: Readonly<Record<string, boolean>>;
  readonly enableWorkflows?: boolean;
}

/** One value a settings file set: the key or variable, its value, and the file. */
export interface Setting {
  readonly name: string;
  readonly value: string;
  readonly file: string;
}

/** A setting the derive refuses by file: one whose measured effect no profile renders, or a pair no capture measured; `effect` is the reason the refusal names. */
interface Unrenderable extends Setting {
  readonly effect: string;
}

/** The `attribution` setting of the one file that sets it: the commit line and the PR line the attribution reminder carries in place of the model's own, either empty to drop its pair. */
export interface AttributionStrings extends Setting {
  readonly commit: string;
  readonly pr: string;
}

/** A key one file alone may set for the derive to follow: the one file's setting, none, or several files' settings, a combination no capture measured (`refusal` names the last file beside the others). */
type Single<T extends Setting> =
  | { readonly kind: "one"; readonly setting: T }
  | { readonly kind: "none" }
  | { readonly kind: "several"; readonly refusal: Unrenderable };

/** The deny rules naming tools: the bare built-in rules with their names as a set, and the MCP rules, which remove nothing where no MCP tool stands. */
interface DeniedTools {
  readonly rules: readonly Setting[];
  readonly names: ReadonlySet<string>;
  readonly mcp: readonly Setting[];
}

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

/** What the placement's settings files set that the request follows; each absent where no file sets it. */
export interface RequestSettings {
  /** Every variable the files set, merged as the harness merges them, a later file's value over an earlier one's; measured: a variable set here wins over the same one in the harness's own environment. */
  readonly environment: Readonly<Record<string, string>>;

  /** The effort the new turn runs at, over the session's own and the launcher's flag. */
  readonly effort: Setting | undefined;

  /** The cap on every effort, present where a file sets one below `max`. */
  readonly cap: Setting | undefined;

  /** The switch that turns the task tools on under every model, present only where it is on. */
  readonly todoTools: Setting | undefined;

  /** The switch that selects TodoWrite over the four Task tools, present only where it is off. */
  readonly tasksOff: Setting | undefined;

  /** The tools the files' deny rules remove. */
  readonly denied: DeniedTools;

  /** The attribution strings the reminder's two lines follow where the harness opens or reopens a session, and the lines a continuing turn's announcement holds the stored attribution row against; present where one file sets them. */
  readonly attribution: AttributionStrings | undefined;

  /** The workflows switch, present where one file turns it off: the Workflow tool leaves the request where the harness opens or reopens a session and stays on a continued one, while its skill's entry leaves every listing a turn sends. */
  readonly workflowsOff: Setting | undefined;

  /** The settings the derive refuses by file, the first named with its reason: a single-value key set in several files, the merged switches (effects no profile renders), an alias target (pairs no capture measured). */
  readonly unrenderable: readonly Unrenderable[];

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

  /** The additional working directories the user file lists, as the environment block prints them. */
  readonly directories: readonly string[];
}

/** One `enabledPlugins` entry a settings file sets: the plug-in, its switch, and the file. */
interface PluginSwitch {
  readonly name: string;
  readonly on: boolean;
  readonly file: string;
}

// What one settings file holds of the shape read: the single-value keys read for their effects as settings, judged
// across the files.
interface FileSettings {
  readonly env: readonly Setting[];
  readonly denied: readonly Setting[];
  readonly mcp: readonly Setting[];
  readonly cap: Setting | undefined;
  readonly hooks: readonly ExternalRun[];
  readonly plugins: readonly PluginSwitch[];
  readonly attribution: AttributionStrings | undefined;
  readonly workflows: Setting | undefined;

  /** The additional directories key as the file sets it, with the file; absent where the file has no key. */
  readonly directories: DirectoriesSetting | undefined;
}

/** The `permissions.additionalDirectories` list one settings file sets, as given. */
interface DirectoriesSetting {
  readonly file: string;
  readonly entries: readonly string[];
}

/** The three settings files the request reads, by kind, in the order their values merge: the user file, the project file, the local file. */
interface SettingsFiles<T> {
  readonly user: T;
  readonly project: T;
  readonly local: T;
}

/** Whether `text` is one of the harness's on-words (`1`, `true`, `yes`, `on`, in any casing), the env-vars page's list, which a skill frontmatter's string forms share. */
export function isSetWord(text: string): boolean {
  return ON_WORDS.has(text.toLowerCase());
}

function isOn(setting: Setting | undefined): setting is Setting {
  return setting !== undefined && isSetWord(setting.value);
}

function isOff(setting: Setting | undefined): setting is Setting {
  return setting !== undefined && setting.value === OFF_WORD;
}

/** Whether `level` sits above the cap on the effort ladder; a level off the ladder never does. */
export function exceedsCap(level: string, cap: Setting): boolean {
  return EFFORT_ORDER.indexOf(level) > EFFORT_ORDER.indexOf(cap.value);
}

/** `level` brought down to the cap where it sits above it, else as it is. */
export function cappedEffort(level: string, cap: Setting): string {
  return exceedsCap(level, cap) ? cap.value : level;
}

/** Whether `level` is the harness's highest, which no capture sent as given. */
export function isMaxEffort(level: string): boolean {
  return level === MAX_EFFORT;
}

// `model` in lower case without the long-context suffix, the form the alias list is kept in.
function aliasOf(model: string): string {
  const name = model.toLowerCase();

  return name.endsWith(LONG_CONTEXT_SUFFIX) ? name.slice(0, -LONG_CONTEXT_SUFFIX.length) : name;
}

// Whether `model` names one of the harness's model aliases, in any case, with or without the long-context suffix.
function isModelAlias(model: string): boolean {
  return MODEL_ALIASES.has(aliasOf(model));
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

/** The start of a refusal that names the file and the key or variable behind `setting`. */
export function refusedBy(setting: Pick<Setting, "file" | "name">): string {
  return `${setting.file} sets ${setting.name}`;
}

/**
 * The JSON object the file at `path` of the view holds, or nothing for a file that is not there, as the request
 * reads a settings file through the placement's view; a refusal names the path, which is the harness's own.
 *
 * @throws {Error} a read that fails for any reason but absence (by its code, the cause kept), or a text that is
 *   not a JSON object, by its path
 */
export function jsonFileAt(view: View, path: string): JsonObject | undefined {
  let text: string;
  try {
    text = readTextAt(view, path);
  } catch (error) {
    if (isMissing(error)) return undefined;

    throw new Error(`${path} cannot be read (${errorCode(error)})`, { cause: error });
  }

  return jsonObjectOf(text, path);
}

// `settings` held to the shape read, or the refusal. A key or variable outside the list is refused by its name: the
// deepest fault names it, since the validator reports an unknown key before its value. Any other fault is refused
// by its field, the value being outside the measured set.
function checkShape(file: string, settings: unknown): Settings {
  const validate = settingsValidator();
  if (validate(settings)) return settings;

  const error = deepestError(validate.errors);
  if (error !== undefined && REFUSING_KEYWORDS.has(error.keyword)) {
    throw new Error(
      `${file} sets ${spelledField(error, settings)}, which is outside the measured settings (GAPS settings-files); run with --live`,
    );
  }

  const fault =
    error === undefined ? "is not of the shape read" : faultText(errorFault(error, settings));
  throw new Error(
    `${file}: ${fault}, a value outside the measured settings (GAPS settings-files); run with --live`,
  );
}

// The refusal for a tool name in no measured form: a hyphenated MCP name, a glob, or neither documented form.
function nameRefusal(tool: string): string {
  if (HYPHENATED_MCP_NAME.test(tool))
    return "an MCP name spelled with a hyphen, which no capture measured";

  return GLOB_NAME.test(tool)
    ? "a glob in the tool's name, which no capture covered"
    : "a rule in neither documented form, which the harness skips";
}

// The deny rule as a setting where the derive reads it: a bare built-in name (the tool leaves), an MCP tool's name
// bare or with a pattern (kept apart, refused only beside an MCP tool); nothing for a pattern on another tool the
// derive renders nothing for; every other form is unmeasured and refused, the tool's name judged before the content.
function denyRuleOf(rule: string, file: string): Setting | undefined {
  const setting = { name: DENY_PATH, value: rule, file };
  const refusal = (form: string): Error =>
    new Error(
      `${refusedBy(setting)} with ${JSON.stringify(rule)}, ${form} (GAPS settings-files); run with --live`,
    );
  const pattern = PATTERN_RULE.exec(rule);
  const tool = pattern === null ? rule : (pattern[1] ?? "");
  if (!BARE_RULE.test(tool)) throw refusal(nameRefusal(tool));

  const mcp = isMcpName(tool);
  if (mcp && !MCP_TOOL.test(tool)) {
    throw refusal(
      "an MCP rule outside the measured mcp__server__tool shape (a whole server, an empty or a third segment), which no capture measured",
    );
  }
  if (pattern === null) return setting;

  const uses = pattern[2] ?? "";
  if (uses === GLOB) throw refusal("a whole-tool form no capture measured");
  if (uses === "") throw refusal("a pattern with empty content, which no capture measured");
  if (RENDERED_TOOLS.includes(tool)) {
    throw refusal(
      `a scoped rule on ${tool}, whose listing or reminder the derive renders, unmeasured`,
    );
  }

  return mcp ? setting : undefined;
}

// The hooks a settings file names under the context-adding events, one run per event whose list holds a handler
// (an empty group or list moved nothing and counts for nothing).
function hooksOf(file: string, settings: Settings): ExternalRun[] {
  return Object.entries(HOOK_EVENTS).flatMap(([event, effect]) => {
    const groups = settings.hooks?.[event] ?? [];
    if (!groups.some((group) => group.hooks.length > 0)) return [];

    return [{ kind: "hook", file, key: fieldPath(HOOKS_KEY, event), effect, row: SETTINGS_ROW }];
  });
}

// The plug-in switches a settings file sets, as given.
function pluginsOf(file: string, settings: Settings): PluginSwitch[] {
  return Object.entries(settings.enabledPlugins ?? {}).map(([name, on]) => ({ name, on, file }));
}

// The plug-ins the files leave switched on once merged in their order (a later file's switch stands over an
// earlier one's, as the settings merge), each a run named by the file whose switch stands.
function pluginRuns(files: readonly FileSettings[]): ExternalRun[] {
  const standing = keyBy(
    files.flatMap((file) => file.plugins),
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

// What the settings file at `file` of the view holds of the shape read, every setting and refusal naming that path,
// the harness's own (a workspace file under the claimed workspace); nothing for a missing file.
function settingsOf(view: View, file: string): FileSettings | undefined {
  const parsed = jsonFileAt(view, file);
  if (parsed === undefined) return undefined;

  const settings = checkShape(file, parsed);
  const cap = settings.maxEffortLevel;
  const [mcp, denied] = partition(
    (settings.permissions?.deny ?? []).flatMap((rule) => denyRuleOf(rule, file) ?? []),
    (rule) => isMcpName(rule.value),
  );
  const { attribution, enableWorkflows } = settings;

  return {
    env: Object.entries(settings.env ?? {}).map(([name, value]) => ({ name, value, file })),
    denied,
    mcp,
    cap: cap === undefined || cap === NO_CAP ? undefined : { name: CAP_KEY, value: cap, file },
    hooks: hooksOf(file, settings),
    plugins: pluginsOf(file, settings),
    attribution:
      attribution === undefined
        ? undefined
        : { name: ATTRIBUTION_KEY, value: JSON.stringify(attribution), file, ...attribution },
    workflows:
      enableWorkflows === undefined
        ? undefined
        : { name: WORKFLOWS_KEY, value: String(enableWorkflows), file },
    directories:
      settings.permissions?.additionalDirectories === undefined
        ? undefined
        : { file, entries: settings.permissions.additionalDirectories },
  };
}

// The config file as a request reads it, in one read: the device id, and the MCP servers the file names at the
// user scope (GAPS `mcp-row-tool`), which the session's rows stand for; the local scope's entry for the workspace
// and the workspace's project file, unmeasured and starting servers no row stands for, come back as external runs.
function configOf(view: View, placement: Placement): ConfigFile {
  const { root, path } = configFileOf(placement);
  const file = join(placement[root], path);
  const config = jsonFileAt(homeViewOf(view, placement), file);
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

  const projectFile = join(view.claim, PROJECT_MCP_FILE);
  if (childrenOf(jsonFileAt(view, projectFile)?.[MCP_SERVERS_KEY] ?? null).length > 0) {
    runs.push({
      kind: "server",
      file: projectFile,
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

/**
 * The reads of the workspace's settings files and its `.mcp.json` the derive makes over `view`, refusing nothing and
 * parsing nothing, so the launch declares for the fence what the reads reached (`reachedBinds`): the target of a link
 * one of them makes out of the workspace. The user file is the laid home's and reaches nothing.
 */
export function settingsReaches(view: View, placement: Placement): void {
  const { project, local } = settingsFiles(view, placement);
  for (const file of [project, local, join(view.claim, PROJECT_MCP_FILE)]) {
    try {
      readTextAt(view, file);
    } catch (cause) {
      // Any failure of the kernel's (a missing file, a file where a directory was needed, a directory in the file's
      // place, a denied lookup) is the live run's to meet where it stands; the derive refuses on its own side.
      if (errorCode(cause) === undefined) throw cause;
    }
  }
}

// The settings files the request reads, as the placement holds them: the workspace's under the claim, where the
// view shows the tree.
function settingsFiles(view: View, placement: Placement): SettingsFiles<string> {
  return {
    user: join(placement.home, SETTINGS_FILE),
    project: join(view.claim, WORKSPACE_SETTINGS_DIR, SETTINGS_FILE),
    local: join(view.claim, WORKSPACE_SETTINGS_DIR, LOCAL_SETTINGS_FILE),
  };
}

// The one cap the files set, where the derive can follow it. The settings page says the lowest of several caps
// applies; no capture measured that, so a second cap refuses.
function capOf(files: readonly FileSettings[]): Setting | undefined {
  const [cap, second] = files.flatMap((file) => (file.cap === undefined ? [] : [file.cap]));
  if (cap !== undefined && second !== undefined) {
    throw new Error(
      `${refusedBy(second)} beside ${cap.file}, and the lowest of several caps is unmeasured (GAPS settings-files); run with --live`,
    );
  }

  return cap;
}

// The start of a refusal naming the file and the directories key, with the entry at fault.
function refusedDirectory(setting: DirectoriesSetting, entry: string): string {
  return `${refusedBy({ name: DIRECTORIES_PATH, file: setting.file })} with ${JSON.stringify(entry)}`;
}

/** Whether a path lies under the automount root, where no name is looked up (the walk halts, the reader refuses). */
export function underAutomount(path: string): boolean {
  return within(AUTOMOUNT_ROOT, path);
}

// What the harness prints of one resolved entry, by what stands where the fenced harness's lookup lands (the
// placement's tree under the workspace, this host elsewhere; fenced openings of 2.1.353, one shape per capture): a
// directory as the entry, a path missing anywhere nothing. The configured path and every name the walk reads are
// held off the automount root, each link read before it is followed; what no capture measured refuses by name: a
// network path, a dangling link (its target missing or under a file), a file at the path, or a path no walk opens
// (a loop of links, an empty spelling, a NUL byte).
function printedDirectory(
  setting: DirectoriesSetting,
  placement: Placement,
  entry: string,
): string | undefined {
  const refused = (what: string): Error =>
    new Error(
      `${refusedDirectory(setting, entry)}, ${what}, unmeasured (GAPS settings-files); run with --live`,
    );
  const placed = resolvePath(
    entry,
    fencedView(placement.workspace, placement.tree),
    underAutomount,
  );
  switch (placed.kind) {
    case "directory":
      return entry;
    case "missing":
      return undefined;
    case "halted":
      throw refused(NETWORK_PATH);
    case "dangling":
      throw refused("a dangling link, its target missing or under a file");
    case "file":
      throw refused("a file where a directory was named");
    case "unopenable":
      throw refused("a path no walk opens (a loop of links, an empty spelling, a NUL byte)");
  }
}

// The user file's additional working directories as the harness prints them: each entry resolved, so a trailing
// separator goes, a repeated path once, and what stands at each judged where the derive reads it. A relative entry
// is unmeasured (the one capture printed nothing) and refuses; so does the key in a project or local file, an
// empty list included.
function directoriesOf(
  placement: Placement,
  { user, project, local }: SettingsFiles<FileSettings | undefined>,
): string[] {
  for (const [file, reason] of [
    [project?.directories, PROJECT_FILE_REASON],
    [local?.directories, LOCAL_FILE_REASON],
  ] as const) {
    if (file === undefined) continue;

    const named = { name: DIRECTORIES_PATH, file: file.file };
    throw new Error(
      `${refusedBy(named)}, ${reason}, unmeasured (GAPS settings-files); run with --live`,
    );
  }

  const setting = user?.directories;
  if (setting === undefined) return [];

  const relative = setting.entries.find((entry) => !isAbsolute(entry));
  if (relative !== undefined) {
    throw new Error(
      `${refusedDirectory(setting, relative)}, a relative path, unmeasured (GAPS settings-files); run with --live`,
    );
  }

  return uniq(setting.entries.map((entry) => resolve(entry))).flatMap(
    (entry) => printedDirectory(setting, placement, entry) ?? [],
  );
}

// A later file's value wins per variable, the files in merge order.
function mergedEnvironment(files: readonly FileSettings[]): Readonly<Record<string, Setting>> {
  return keyBy(
    files.flatMap((file) => file.env),
    (setting) => setting.name,
  );
}

// A single-value key across the files: the one file's setting; set in several, the last file's setting (the
// settings page's precedence puts the later file over the earlier) beside the others, a combination no capture
// measured.
function singleOf<T extends Setting>(
  files: readonly FileSettings[],
  pick: (file: FileSettings) => T | undefined,
): Single<T> {
  const settings = files.flatMap((file) => pick(file) ?? []);
  const last = settings.at(-1);
  if (last === undefined) return { kind: "none" };
  if (settings.length === 1) return { kind: "one", setting: last };

  const others = settings.slice(0, -1).map((setting) => setting.file);

  return {
    kind: "several",
    refusal: {
      ...last,
      effect: `beside ${others.join(" and ")}, a combination the settings page's precedence orders and no capture measured`,
    },
  };
}

// The settings whose measured effect no profile renders: a single-value key set in several files, then the merged
// switches (the betas switch at an on-word, the teams switch), then an alias target under a request naming an alias.
function unrenderableOf(
  singles: readonly Single<Setting>[],
  merged: Readonly<Record<string, Setting>>,
  model: string | undefined,
): Unrenderable[] {
  const effects: Unrenderable[] = [];
  for (const single of singles) {
    if (single.kind === "several") effects.push(single.refusal);
  }

  const betas = merged[BETAS_VARIABLE];
  if (isOn(betas)) effects.push({ ...betas, effect: BETAS_EFFECT });

  const teams = merged[TEAMS_VARIABLE];
  if (teams !== undefined) effects.push({ ...teams, effect: TEAMS_EFFECT });

  if (model !== undefined && isModelAlias(model)) {
    for (const [name, alias] of Object.entries(ALIAS_TARGETS)) {
      const target = merged[name];
      if (target === undefined) continue;

      effects.push({
        ...target,
        effect:
          aliasOf(model) === alias
            ? `which names the model the alias ${model} resolves to, whose body the request takes and no profile of the alias serves`
            : `beside a request naming the alias ${model}, a pair no capture measured`,
      });
    }
  }

  return effects;
}

/**
 * What the placement's settings files set that the request follows; `model` is the model string the request names,
 * where the caller has one, so a file's alias target under an alias request is refused.
 *
 * @throws {Error} a settings file cannot be read, is not a JSON object, or is outside the measured settings (a key,
 *   a variable, or a value no capture measured, a switch's spelling or a saved effort level among them); a deny rule
 *   takes a form other than a bare name or a command pattern (a hyphenated MCP name, a whole-tool, glob, empty, or
 *   malformed form, or a scoped rule on Agent, Skill, Read, or ToolSearch); or a cap stands where the derive cannot
 *   follow it; or the config file's `mcpServers` is no object, or two of its names share a form; or an additional
 *   directory is relative, under the automount root, a link reaching no directory, a file, or listed by a project
 *   or local file. A hook, a plug-in, or a server the harness would start comes back in `externalRuns`, never
 *   thrown here,
 *   since the launch's shell rule reads through this function too.
 */
export function requestSettings(view: View, placement: Placement, model?: string): RequestSettings {
  // The user file is the home's, read as the home is; the two workspace files are the tree's at the claim.
  const homes = homeViewOf(view, placement);
  const read = mapValues(settingsFiles(view, placement), (file, kind) =>
    settingsOf(kind === "user" ? homes : view, file),
  );
  const files = compact([read.user, read.project, read.local]);
  const merged = mergedEnvironment(files);
  const todoTools = merged[TODO_TOOLS_VARIABLE];
  const tasksOff = merged[TASKS_VARIABLE];
  const rules = files.flatMap((file) => file.denied);
  const config = configOf(view, placement);
  const attribution = singleOf(files, (file) => file.attribution);
  const workflows = singleOf(files, (file) => file.workflows);

  return {
    environment: mapValues(merged, (setting) => setting.value),
    effort: merged[EFFORT_VARIABLE],
    cap: capOf(files),
    todoTools: isOn(todoTools) ? todoTools : undefined,
    tasksOff: isOff(tasksOff) ? tasksOff : undefined,
    denied: {
      rules,
      names: new Set(rules.map((rule) => rule.value)),
      mcp: files.flatMap((file) => file.mcp),
    },
    attribution: attribution.kind === "one" ? attribution.setting : undefined,
    workflowsOff:
      workflows.kind === "one" && workflows.setting.value === OFF_WORKFLOWS
        ? workflows.setting
        : undefined,
    unrenderable: unrenderableOf([attribution, workflows], merged, model),
    externalRuns: [...files.flatMap((file) => file.hooks), ...pluginRuns(files), ...config.runs],
    mcpServers: config.mcpServers,
    deviceId: config.deviceId,
    directories: directoriesOf(placement, read),
  };
}
