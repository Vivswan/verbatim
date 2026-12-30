// The settings files the harness reads for a request, as the placement holds them: the user file under the config
// directory, then the project and local files under the workspace's .claude directory. Their `env` blocks merge a
// variable at a time, a later file's value over an earlier one's (measured on 2.1.353; GAPS `settings-files`). The
// shape read is the measured set alone: the effort variable and its cap, the betas and task switches at their
// measured words, the deny rules, and the keys a capture showed moving nothing. Every other key the settings
// reference's index names, every variable the env-vars page documents but the four read, and every value outside
// the measured set refuses by name until a capture measures it: a derived request is exact or off, and nothing is
// classified from the pages alone (the census of both pages, read on 2026-12-29, is settings.test.ts under tests).
// A variable the page does not document, outside the harness's prefixes, is the user's own and rides along. A file
// that is not a JSON object, or whose read fails for any reason but absence, is refused by its path.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { SchemaObject, ValidateFunction } from "ajv";
import Ajv2020 from "ajv/dist/2020.js";
import { keyBy, mapValues } from "es-toolkit";
import { deepestError } from "../../../shared/ajv.ts";
import { messageOf } from "../../../shared/error.ts";
import { isMissing } from "../../../shared/fs.ts";
import { isJsonObject, type JsonObject } from "../../../shared/json.ts";
import type { Placement } from "../../contract/records.ts";
import { SETTINGS_FILE } from "../harness/records.ts";
import { faultText, spelledField } from "../store/schema.ts";

const WORKSPACE_SETTINGS_DIR = ".claude";
const LOCAL_SETTINGS_FILE = "settings.local.json";
const CAP_KEY = "maxEffortLevel";
const DENY_PATH = "permissions.deny";

// A deny rule is a bare tool name or `Tool(content)`, the permissions page's two forms. Measured: a bare built-in
// tool leaves the request, and a command pattern on Bash removes nothing; the derive takes a pattern on a tool it
// renders nothing for the same way. Unmeasured and refused: the whole-tool form `Tool(*)`, a glob in the tool's name
// (`*`, which the page shows, and `?` or `[`, which it does not), a pattern on a tool whose listing or reminder the
// derive renders (the permissions and skills pages: `Agent(name)` disables the subagent, `Skill(name)` blocks the
// skill), an MCP rule (no capture ran a server), a pattern with empty content, and a rule in neither form (a space
// or a parenthesis in the name), which the harness skips with a warning (the settings page).
const BARE_RULE = /^[A-Za-z][A-Za-z0-9_]*$/;
const PATTERN_RULE = /^([^()]*)\((.*)\)$/;
const GLOB = "*";
const GLOB_NAME = /^[A-Za-z0-9_*?[\]]+$/;

/** The prefix of an MCP server's tool names, which the deny rules and the withdrawals judge apart from the built-in tools. */
export const MCP_PREFIX = "mcp__";

const RENDERED_TOOLS = ["Agent", "Skill", "Read", "ToolSearch"];

// The variables the request follows, named as the env-vars page names them.
const EFFORT_VARIABLE = "CLAUDE_CODE_EFFORT_LEVEL";
const BETAS_VARIABLE = "CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS";
const TODO_TOOLS_VARIABLE = "CLAUDE_CODE_ENABLE_TODO_TOOLS";
const TASKS_VARIABLE = "CLAUDE_CODE_ENABLE_TASKS";
const READ_VARIABLES = [EFFORT_VARIABLE, BETAS_VARIABLE, TODO_TOOLS_VARIABLE, TASKS_VARIABLE];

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
// outside them: every one but the four read refuses by name, unmeasured; a variable outside the prefixes and the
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
  readonly permissions?: { readonly deny?: readonly string[] };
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

/** What the placement's settings files set that the request follows; each absent where no file sets it. */
export interface RequestSettings {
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
}

// What one settings file holds of the shape read.
interface FileSettings {
  readonly env: readonly Setting[];
  readonly denied: readonly Setting[];
  readonly cap: Setting | undefined;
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
export function refusedBy(setting: Setting): string {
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
  };
}

// The settings files the request reads, in the order their values merge: the user file, the project file, the local file.
function settingsFiles(placement: Placement): readonly string[] {
  return [
    join(placement.home, SETTINGS_FILE),
    join(placement.tree, WORKSPACE_SETTINGS_DIR, SETTINGS_FILE),
    join(placement.tree, WORKSPACE_SETTINGS_DIR, LOCAL_SETTINGS_FILE),
  ];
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

/**
 * What the placement's settings files set that the request follows.
 *
 * @throws {Error} a settings file cannot be read, is not a JSON object, or is outside the measured settings (a key,
 *   a variable, or a value no capture measured, a switch's spelling or a saved effort level among them); a deny rule
 *   takes a form other than a bare built-in name or a command pattern (a whole-tool, glob, MCP, empty, or malformed
 *   form, or a scoped rule on Agent, Skill, Read, or ToolSearch); or a cap stands where the derive cannot follow it
 */
export function requestSettings(placement: Placement): RequestSettings {
  const files = settingsFiles(placement).flatMap((file) => settingsOf(file) ?? []);
  // A later file's value wins per variable, the files in merge order.
  const merged = keyBy(
    files.flatMap((file) => file.env),
    (setting) => setting.name,
  );
  const betasOff = merged[BETAS_VARIABLE];
  const todoTools = merged[TODO_TOOLS_VARIABLE];
  const tasksOff = merged[TASKS_VARIABLE];
  const rules = files.flatMap((file) => file.denied);

  return {
    effort: merged[EFFORT_VARIABLE],
    cap: capOf(files),
    betasOff: isOn(betasOff) ? betasOff : undefined,
    todoTools: isOn(todoTools) ? todoTools : undefined,
    tasksOff: isOff(tasksOff) ? tasksOff : undefined,
    denied: { rules, names: new Set(rules.map((rule) => rule.value)) },
  };
}
