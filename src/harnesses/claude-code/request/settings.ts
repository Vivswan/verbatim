// The settings files the harness reads for a request, as the placement holds them: the user file under the config
// directory, then the project and local files under the workspace's .claude directory. Their `env` blocks merge a
// variable at a time, a later file's value over an earlier one's (measured on 2.1.353; GAPS `settings-files`). The
// shape read is the measured set alone: the effort variable and its cap, the betas and task switches at their
// measured words, the shell override, the deny rules, the additional working directories, and the keys a capture showed moving nothing. Every other key the settings
// reference's index names, every variable the env-vars page documents but those read, and every value outside
// the measured set refuses by name until a capture measures it: a derived request is exact or off, and nothing is
// classified from the pages alone (the census of both pages, read on 2026-12-29, is settings.test.ts under tests).
// A variable the page does not document, outside the harness's prefixes, is the user's own and rides along. A file
// that is not a JSON object, or whose read fails for any reason but absence, is refused by its path.

import { readFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import type { SchemaObject, ValidateFunction } from "ajv";
import Ajv2020 from "ajv/dist/2020.js";
import { compact, keyBy, mapValues, uniq } from "es-toolkit";
import { deepestError } from "../../../shared/ajv.ts";
import { messageOf } from "../../../shared/error.ts";
import { isMissing, walkedPath, within } from "../../../shared/fs.ts";
import { childrenOf, isJsonObject, type JsonObject } from "../../../shared/json.ts";
import { laidPath, type Placement } from "../../contract/records.ts";
import { configFileOf, SETTINGS_FILE } from "../harness/records.ts";
import { faultText, spelledField } from "../store/schema.ts";

const WORKSPACE_SETTINGS_DIR = ".claude";
const LOCAL_SETTINGS_FILE = "settings.local.json";
const CAP_KEY = "maxEffortLevel";
const DENY_PATH = "permissions.deny";
const DIRECTORIES_KEY = "additionalDirectories";
const DIRECTORIES_PATH = `permissions.${DIRECTORIES_KEY}`;
// The automount root under which the errors page says the harness refuses a working directory without looking it
// up (`/net/<host>`), a link reaching one included; no capture measured it, so such an entry refuses by name.
const AUTOMOUNT_ROOT = "/net";
const NETWORK_PATH = `under ${AUTOMOUNT_ROOT}, a network path the harness refuses without looking it up`;
// Why the directories key is refused in each workspace file (the permissions page): the project file's entries
// wait for the workspace's trust, the local file's apply unless git tracks the file or `.claude` is a link, which
// the derive does not read; either is unmeasured.
const PROJECT_FILE_REASON = "whose entries wait for the workspace's trust";
const LOCAL_FILE_REASON =
  "whose entries apply unless git tracks the file or .claude is a link, which the derive does not read";

// A deny rule is a bare tool name or `Tool(content)`, the permissions page's two forms. Measured: a bare built-in
// tool leaves the request, and a command pattern on Bash removes nothing; the derive takes a pattern on a tool it
// renders nothing for the same way. Unmeasured and refused: the whole-tool form `Tool(*)`, a glob in the tool's name
// (`*`, which the page shows, and `?` or `[`, which it does not), a pattern on a tool whose listing or reminder the
// derive renders (the permissions and skills pages: `Agent(name)` disables the subagent, `Skill(name)` blocks the
// skill), an MCP rule (unmeasured), a pattern with empty content, and a rule in neither form (a space
// or a parenthesis in the name), which the harness skips with a warning (the settings page).
const BARE_RULE = /^[A-Za-z][A-Za-z0-9_]*$/;
const PATTERN_RULE = /^([^()]*)\((.*)\)$/;
const GLOB = "*";
const GLOB_NAME = /^[A-Za-z0-9_*?[\]]+$/;
const RENDERED_TOOLS = ["Agent", "Skill", "Read", "ToolSearch"];

// The prefix of an MCP tool's name, `mcp__<server>__<tool>` (the MCP page), the server's name in the form `MCP_NAME_FORM` leaves it.
const MCP_PREFIX = "mcp__";

// The separator between the server and the tool; a server's name may hold one itself (`a__b` beside `a`, the
// changelog), so a tool's server is the one configured name that prefixes the rest, never the first separator.
const MCP_SEPARATOR = "__";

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
// without asking (the MCP page), unmeasured, so each refuses by file where it names a server. The config file also
// holds the `userID` the request's `device_id` carries.
const MCP_SERVERS_KEY = "mcpServers";
const USER_ID_KEY = "userID";
const PROJECTS_KEY = "projects";
const PROJECT_MCP_KEYS = ["mcpServers", "disabledMcpServers", "enabledMcpServers"];
const PROJECT_MCP_FILE = ".mcp.json";

// The variables the request follows, named as the env-vars page names them; the shell override is read by the
// shell slot's rule (launch/shell.ts), at any value.
const EFFORT_VARIABLE = "CLAUDE_CODE_EFFORT_LEVEL";
const BETAS_VARIABLE = "CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS";
const TODO_TOOLS_VARIABLE = "CLAUDE_CODE_ENABLE_TODO_TOOLS";
const TASKS_VARIABLE = "CLAUDE_CODE_ENABLE_TASKS";
/** The variable that picks the Bash tool's shell, read by the shell slot's rule (launch/shell.ts). */
export const SHELL_VARIABLE = "CLAUDE_CODE_SHELL";
const READ_VARIABLES = [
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

// The default mode a capture showed moving nothing under the launcher's flag; the other words are unmeasured.
const MEASURED_DEFAULT_MODE = "acceptEdits";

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

const STRING: SchemaObject = { type: "string" };
const STRINGS: SchemaObject = { type: "array", items: STRING };

function words(...values: readonly string[]): SchemaObject {
  return { type: "string", enum: values };
}

function closed(properties: Readonly<Record<string, SchemaObject>>): SchemaObject {
  return { type: "object", properties, additionalProperties: false };
}

// The shape read: the measured set, closed. `$schema`, the allow and ask rules, and `acceptEdits` as the default
// mode moved nothing beside a deny rule; `effortLevel` and a model's `effortLevel` moved nothing in a headless run,
// where the launcher's flag names the effort. The allow and ask rules are not read, so their syntax goes unchecked:
// the settings page skips a malformed rule with a warning and keeps the file.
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
      },
      additionalProperties: STRING,
    },
    permissions: closed({
      deny: STRINGS,
      allow: STRINGS,
      ask: STRINGS,
      defaultMode: words(MEASURED_DEFAULT_MODE),
      [DIRECTORIES_KEY]: STRINGS,
    }),
    [CAP_KEY]: words(...EFFORT_ORDER),
    modelSettings: {
      type: "object",
      additionalProperties: closed({ effortLevel: words(...SAVED_EFFORT) }),
    },
    effortLevel: words(...SAVED_EFFORT),
  },
  additionalProperties: false,
};

// The validator is compiled on the first settings file read, so the CLI starts without it.
let validate: ValidateFunction<Settings> | undefined;

/** A settings file as the shape read has it. */
interface Settings {
  readonly $schema?: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly permissions?: {
    readonly deny?: readonly string[];
    readonly additionalDirectories?: readonly string[];
  };
  readonly maxEffortLevel?: string;
  readonly modelSettings?: Readonly<Record<string, { readonly effortLevel?: string }>>;
  readonly effortLevel?: string;
}

/** One value a settings file set: the key or variable, its value, and the file. */
export interface Setting {
  readonly name: string;
  readonly value: string;
  readonly file: string;
}

/** The deny rules naming a bare tool: one setting per rule, its value the tool's name, and the names as a set. */
export interface DeniedTools {
  readonly rules: readonly Setting[];
  readonly names: ReadonlySet<string>;
}

/** The MCP servers the config file names at the measured scope, each by the form its tools' names carry (`MCP_NAME_FORM`) to the key the file spells, and the file, which a refusal names. */
export interface McpServers {
  readonly file: string;
  readonly names: ReadonlyMap<string, string>;
}

/** How an MCP tool's name resolves against the configured servers. */
export type McpToolServer =
  /** One configured server prefixes the name: its form, and the key the file spells. */
  | { readonly kind: "server"; readonly server: string; readonly key: string }
  /** A well-formed name no configured server prefixes, which the resume drops. */
  | { readonly kind: "unserved" }
  /** No server and tool parts around a separator. */
  | { readonly kind: "malformed" }
  /** A plugin's server, by its name's opening. */
  | { readonly kind: "plugin" }
  /** Two configured servers or more prefix the name, each spelled as the file does. */
  | { readonly kind: "ambiguous"; readonly keys: readonly string[] };

/** What the config file holds for a request: the device id the metadata carries (empty where the file has none), and the MCP servers. */
interface ConfigFile {
  readonly deviceId: string;
  readonly mcpServers: McpServers;
}

/** What the placement's settings files set that the request follows; each absent where no file sets it. */
export interface RequestSettings {
  /** Every variable the files set, merged as the harness merges them, a later file's value over an earlier one's; measured: a variable set here wins over the same one in the harness's own environment. */
  readonly environment: Readonly<Record<string, string>>;

  /** The effort the new turn runs at, over the session's own and the launcher's flag. */
  readonly effort: Setting | undefined;

  /** The cap on every effort, present where a file sets one below `max`. */
  readonly cap: Setting | undefined;

  /** The switch that turns the pre-release capabilities off, present only where it is on. */
  readonly betasOff: Setting | undefined;

  /** The switch that turns the task tools on under every model, present only where it is on. */
  readonly todoTools: Setting | undefined;

  /** The switch that selects TodoWrite over the four Task tools, present only where it is off. */
  readonly tasksOff: Setting | undefined;

  /** The tools the files' deny rules remove. */
  readonly denied: DeniedTools;

  /** The MCP servers the config file's user scope names. */
  readonly mcpServers: McpServers;

  /** The config file's `userID`, the request's `device_id`; empty where the file has none. */
  readonly deviceId: string;

  /** The additional working directories the user file lists, as the environment block prints them. */
  readonly directories: readonly string[];
}

// What one settings file holds of the shape read.
interface FileSettings {
  readonly env: readonly Setting[];
  readonly denied: readonly Setting[];
  readonly cap: Setting | undefined;

  /** The additional directories key as the file sets it, with the file; absent where the file has no key. */
  readonly directories: DirectoriesSetting | undefined;
}

/** The `permissions.additionalDirectories` list one settings file sets, as given. */
interface DirectoriesSetting {
  readonly file: string;
  readonly entries: readonly string[];
}

/** Whether `name` opens with the MCP prefix, so it names a server's tool or means to. */
export function isMcpName(name: string): boolean {
  return name.startsWith(MCP_PREFIX);
}

/**
 * The configured server an MCP tool's name belongs to (`mcp__<server>__<tool>`): the one configured name, in the
 * form its tools carry, that prefixes the rest with a tool part after it; a name two prefix is ambiguous. A name
 * none prefixes is a plugin's by the segment before its first separator, else unserved, else malformed.
 *
 * @throws {Error} `name` does not open with the MCP prefix
 */
export function mcpToolServerOf(name: string, servers: McpServers): McpToolServer {
  if (!isMcpName(name)) throw new Error(`${name} is no MCP tool's name`);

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
  const [segment = ""] = rest.split(MCP_SEPARATOR);

  return segment.startsWith(MCP_PLUGIN_SERVER_PREFIX) ? { kind: "plugin" } : { kind: "unserved" };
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

/** The start of a refusal that names the file and the key or variable behind `setting`. */
export function refusedBy(setting: Pick<Setting, "file" | "name">): string {
  return `${setting.file} sets ${setting.name}`;
}

/**
 * The JSON object the file at `path` holds, or nothing for a file that is not there.
 *
 * @throws {Error} the read fails for any reason but absence, or the text is not a JSON object
 */
export function jsonFileOf(path: string): JsonObject | undefined {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if (isMissing(error)) return undefined;

    throw error;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`${path} is not JSON: ${messageOf(error)}`);
  }
  if (!isJsonObject(parsed)) throw new Error(`${path} is not a JSON object`);

  return parsed;
}

// `settings` held to the shape read, or the refusal. A key or variable outside the list is refused by its name: the
// deepest fault names it, since the validator reports an unknown key before its value. Any other fault is refused
// by its field, the value being outside the measured set.
function checkShape(file: string, settings: unknown): Settings {
  validate ??= new Ajv2020({ strict: true }).compile<Settings>(SETTINGS_SCHEMA);
  if (validate(settings)) return settings;

  const error = deepestError(validate.errors);
  if (error === undefined) throw new Error("the validator refused and named no error");
  if (REFUSING_KEYWORDS.has(error.keyword)) {
    throw new Error(
      `${file} sets ${spelledField(error, settings)}, which is outside the measured settings (GAPS settings-files); run with --live`,
    );
  }

  throw new Error(
    `${file}: ${faultText(error, settings)}, a value outside the measured settings (GAPS settings-files); run with --live`,
  );
}

// The tool a deny rule removes from a request: a bare built-in name. A pattern on a tool the derive renders nothing
// for removes nothing; every other form is unmeasured and refused, the tool's name judged before the content.
function deniedToolOf(rule: string, file: string): Setting | undefined {
  const setting = { name: DENY_PATH, value: rule, file };
  const refusal = (form: string): Error =>
    new Error(
      `${refusedBy(setting)} with ${JSON.stringify(rule)}, ${form} (GAPS settings-files); run with --live`,
    );
  if (rule.startsWith(MCP_PREFIX)) throw refusal("an MCP rule no capture measured");

  const pattern = PATTERN_RULE.exec(rule);
  const tool = pattern === null ? rule : (pattern[1] ?? "");
  if (!BARE_RULE.test(tool)) {
    throw refusal(
      GLOB_NAME.test(tool)
        ? "a glob in the tool's name, which no capture covered"
        : "a rule in neither documented form, which the harness skips",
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

  return undefined;
}

// What the settings file at `file` holds of the shape read; nothing for a missing file.
function settingsOf(file: string): FileSettings | undefined {
  const parsed = jsonFileOf(file);
  if (parsed === undefined) return undefined;

  const settings = checkShape(file, parsed);
  const cap = settings.maxEffortLevel;

  return {
    env: Object.entries(settings.env ?? {}).map(([name, value]) => ({ name, value, file })),
    denied: (settings.permissions?.deny ?? []).flatMap((rule) => {
      const denied = deniedToolOf(rule, file);

      return denied === undefined ? [] : [denied];
    }),
    cap: cap === undefined || cap === NO_CAP ? undefined : { name: CAP_KEY, value: cap, file },
    directories:
      settings.permissions?.additionalDirectories === undefined
        ? undefined
        : { file, entries: settings.permissions.additionalDirectories },
  };
}

// The config file as a request reads it, in one read: the device id, and the MCP servers the file names at the
// user scope (GAPS `mcp-row-tool`); the local scope's entry for the workspace and the workspace's project file
// refuse by file where they hold an entry, unmeasured.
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

  const projects = config?.[PROJECTS_KEY];
  const project = isJsonObject(projects) ? projects[placement.workspace] : undefined;
  const local = isJsonObject(project)
    ? PROJECT_MCP_KEYS.find((key) => childrenOf(project[key] ?? null).length > 0)
    : undefined;
  if (local !== undefined) {
    throw new Error(
      `${file} sets ${local} under ${PROJECTS_KEY} for this workspace, the local scope, whose servers and toggles no capture measured (GAPS mcp-row-tool); run with --live`,
    );
  }

  const projectFile = join(placement.tree, PROJECT_MCP_FILE);
  if (childrenOf(jsonFileOf(projectFile)?.[MCP_SERVERS_KEY] ?? null).length > 0) {
    throw new Error(
      `${projectFile} names MCP servers, the project scope, which the harness loads without asking under -p (the MCP page) and no capture measured (GAPS mcp-row-tool); run with --live`,
    );
  }

  const userId = config?.[USER_ID_KEY];

  return {
    deviceId: typeof userId === "string" ? userId : "",
    mcpServers: { file, names },
  };
}

/** The three settings files the request reads, by kind, in the order their values merge: the user file, the project file, the local file. */
interface SettingsFiles<T> {
  readonly user: T;
  readonly project: T;
  readonly local: T;
}

// The settings files the request reads, as the placement holds them.
function settingsFiles(placement: Placement): SettingsFiles<string> {
  return {
    user: join(placement.home, SETTINGS_FILE),
    project: join(placement.tree, WORKSPACE_SETTINGS_DIR, SETTINGS_FILE),
    local: join(placement.tree, WORKSPACE_SETTINGS_DIR, LOCAL_SETTINGS_FILE),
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

// What the harness prints of one resolved entry, by what stands where the derive reads it, the placement's tree
// for one under the workspace (fenced openings of 2.1.353, one shape per capture): a directory as the entry, a
// path missing anywhere nothing. The configured path and every name the walk reads are held off the automount
// root, each link read before it is followed; what no capture measured refuses by name: a network path, a
// dangling link (its target missing or under a file), a loop of links, or a file at the path.
function printedDirectory(
  setting: DirectoriesSetting,
  placement: Placement,
  entry: string,
): string | undefined {
  const refused = (what: string): Error =>
    new Error(
      `${refusedDirectory(setting, entry)}, ${what}, unmeasured (GAPS settings-files); run with --live`,
    );
  if (within(AUTOMOUNT_ROOT, entry)) throw refused(NETWORK_PATH);

  const placed = walkedPath(laidPath(placement, entry), (real) => within(AUTOMOUNT_ROOT, real));
  if (placed === undefined) throw refused("a path the kernel cannot walk");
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

/**
 * What the placement's settings files set that the request follows.
 *
 * @throws {Error} a settings file cannot be read, is not a JSON object, or is outside the measured settings (a key,
 *   a variable, or a value no capture measured, a switch's spelling or a saved effort level among them); a deny rule
 *   takes a form other than a bare built-in name or a command pattern (a whole-tool, glob, MCP, empty, or malformed
 *   form, or a scoped rule on Agent, Skill, Read, or ToolSearch); a cap stands where the derive cannot follow it;
 *   or an MCP server is named at an unmeasured scope (the config file's entry for the workspace, the workspace's
 *   `.mcp.json`), or the config file's `mcpServers` is no object; or an additional directory is relative, under
 *   the automount root, a link reaching no directory, a file, or listed by a project or local file
 */
export function requestSettings(placement: Placement): RequestSettings {
  const read = mapValues(settingsFiles(placement), (file) => settingsOf(file));
  const files = compact([read.user, read.project, read.local]);
  const merged = mergedEnvironment(files);
  const betasOff = merged[BETAS_VARIABLE];
  const todoTools = merged[TODO_TOOLS_VARIABLE];
  const tasksOff = merged[TASKS_VARIABLE];
  const rules = files.flatMap((file) => file.denied);
  const config = configOf(placement);

  return {
    environment: mapValues(merged, (setting) => setting.value),
    effort: merged[EFFORT_VARIABLE],
    cap: capOf(files),
    betasOff: isOn(betasOff) ? betasOff : undefined,
    todoTools: isOn(todoTools) ? todoTools : undefined,
    tasksOff: isOff(tasksOff) ? tasksOff : undefined,
    denied: { rules, names: new Set(rules.map((rule) => rule.value)) },
    mcpServers: config.mcpServers,
    deviceId: config.deviceId,
    directories: directoriesOf(placement, read),
  };
}
