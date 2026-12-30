// The rules and skills agy reads for a conversation, found the way agy 1.6.5 finds them (measured inside the fence
// with one file at every location): the rule files of the home, then of each directory from the repository root
// down to the workspace, each rendered in agy's block; the skills of the home's roots and of those directories,
// one listing line each. A workspace outside any repository is its own root.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import { messageOf } from "../../../shared/error.ts";
import { repositoryDirectories } from "../../../shared/fs.ts";
import { isJsonObject } from "../../../shared/json.ts";
import { claimedPath, type HomePath, type Placement } from "../../contract/records.ts";

/** The rule files a directory holds at its top, in the order agy lists them. */
export const RULE_FILES: readonly string[] = ["AGENTS.md", "GEMINI.md"];

// The directory-scoped rule files and rule folders, by the directory, in listing order; `.agent` is the legacy spelling.
const SCOPED_RULE_FILES = [...RULE_FILES, ".agents/AGENTS.md", ".agents/GEMINI.md"];
const SCOPED_RULE_DIRS = [".agents/rules", ".agent/rules"];

// The home's rule files, listed first under one tag, and its rule folder, listed after every directory's.
const GLOBAL_RULE_FILES = [
  ".gemini/AGENTS.md",
  ".gemini/GEMINI.md",
  ".gemini/config/AGENTS.md",
  ".gemini/config/GEMINI.md",
];
const GLOBAL_RULE_DIR = ".gemini/config/rules";
const GLOBAL_RULE_TAG = "user_global";

// The skill roots by precedence when two skills share a name: the CLI's own roots under the home, the directories
// from the workspace up to the repository root, then the shared personal roots.
const CLI_SKILL_ROOTS = [".gemini/antigravity-cli/skills", ".gemini/skills"];
const SCOPED_SKILL_ROOTS = [".agents/skills", ".agent/skills"];
const PERSONAL_SKILL_ROOTS = [".gemini/config/skills", ".agents/skills"];

const SKILL_FILE = "SKILL.md";
const RULE_SUFFIX = ".md";
const FRONTMATTER = /^---\r?\n(?<head>[\s\S]*?)\r?\n---(?:\r?\n|$)/;
const ALWAYS_ON = "always_on";
const MODEL_DECISION = "model_decision";

// A rule file is cut to the whole lines that fit in 24,000 bytes, the rest counted in a marker line (measured).
const RULE_BYTE_CAP = 24_000;

const RULES_PREAMBLE =
  "The following are user-defined rules that you MUST ALWAYS FOLLOW WITHOUT ANY EXCEPTION. These rules take precedence over any other instructions.\n" +
  "Review them carefully and always take them into account when you generate responses and code:\n";
const CONDITIONAL_PREAMBLE =
  "The following are conditional rules, formatted as: - [absolute path]: [description].\n" +
  "The description provides conditions under which the rule applies. If you believe a rule should apply, view the file for further instructions.\n";

/** What agy reads under its home for a request: its rule files and folder, and its skill roots. */
export const HOME_PATHS: readonly HomePath[] = [
  ...GLOBAL_RULE_FILES,
  GLOBAL_RULE_DIR,
  ...CLI_SKILL_ROOTS,
  ...PERSONAL_SKILL_ROOTS,
].map((path) => ({ root: "home", path }));

/** One skill as the prompt lists it: the frontmatter's name and description, and the SKILL.md path. */
export interface Skill {
  readonly name: string;
  readonly path: string;
  readonly description: string;
}

/** One rule as agy renders it: the tag of its block and the text inside, or a conditional rule's path and description. */
interface Rule {
  readonly tag: string;
  readonly text: string;
}

interface ConditionalRule {
  readonly path: string;
  readonly description: string;
}

/** A rule folder's file once read: its trigger and description from the frontmatter, its body without it. */
interface ModularRule {
  readonly path: string;
  readonly trigger: string | undefined;
  readonly description: string;
  readonly body: string;
}

function frontmatterOf(
  path: string,
  text: string,
): { fields: Record<string, unknown>; body: string } {
  const match = FRONTMATTER.exec(text);
  if (match === null) return { fields: {}, body: text };

  let data: unknown;
  try {
    data = parseYaml(match.groups?.head ?? "");
  } catch (error) {
    throw new Error(`${path}: frontmatter is not YAML: ${messageOf(error)}`);
  }

  return { fields: isJsonObject(data) ? data : {}, body: text.slice(match[0].length) };
}

// The whole lines that fit the cap, then a marker counting what was cut; a file within the cap goes as it is.
function capped(text: string): string {
  const total = Buffer.byteLength(text);
  if (total <= RULE_BYTE_CAP) return text;

  const kept: string[] = [];
  let bytes = 0;
  for (const line of text.split("\n")) {
    const next = bytes + Buffer.byteLength(line) + (kept.length === 0 ? 0 : 1);
    if (next > RULE_BYTE_CAP) break;

    kept.push(line);
    bytes = next;
  }

  return `${kept.join("\n")}\n<truncated ${total - bytes} bytes>`;
}

function readRule(path: string): string | undefined {
  return existsSync(path) ? capped(readFileSync(path, "utf8")) : undefined;
}

// A rule folder's `.md` files, in name order; one without a trigger agy recognizes is nothing (measured: a bare
// file, a `manual` and a `glob` rule left no trace).
function modularRules(dir: string): ModularRule[] {
  if (!existsSync(dir)) return [];

  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(RULE_SUFFIX))
    .map((entry) => entry.name)
    .sort()
    .map((name) => {
      const path = join(dir, name);
      const { fields, body } = frontmatterOf(path, readFileSync(path, "utf8"));

      return {
        path,
        trigger: typeof fields.trigger === "string" ? fields.trigger : undefined,
        description: typeof fields.description === "string" ? fields.description : "",
        body: capped(body),
      };
    });
}

function ruleBlock(rule: Rule): string {
  return `<RULE[${rule.tag}]>\n${rule.text}\n</RULE[${rule.tag}]>\n`;
}

// The home's files under one tag, then each directory's files from the repository root down.
function standaloneRules(home: string, directories: readonly string[]): Rule[] {
  const rules: Rule[] = [];
  for (const file of GLOBAL_RULE_FILES) {
    const text = readRule(join(home, file));
    if (text !== undefined) rules.push({ tag: GLOBAL_RULE_TAG, text });
  }
  for (const dir of directories) {
    for (const file of SCOPED_RULE_FILES) {
      const path = join(dir, file);
      const text = readRule(path);
      if (text !== undefined) rules.push({ tag: path, text });
    }
  }

  return rules;
}

// Each directory's rule folders from the repository root down, then the home's: the always-on rules as blocks,
// the model-decision rules for the conditional list.
function folderRules(
  home: string,
  directories: readonly string[],
): { readonly always: Rule[]; readonly conditional: ConditionalRule[] } {
  const folders = [
    ...directories.flatMap((dir) => SCOPED_RULE_DIRS.map((folder) => join(dir, folder))),
    join(home, GLOBAL_RULE_DIR),
  ];
  const always: Rule[] = [];
  const conditional: ConditionalRule[] = [];
  for (const rule of folders.flatMap(modularRules)) {
    if (rule.trigger === ALWAYS_ON) always.push({ tag: rule.path, text: rule.body });
    if (rule.trigger === MODEL_DECISION) {
      conditional.push({ path: rule.path, description: rule.description });
    }
  }

  return { always, conditional };
}

/**
 * The `user_rules` block agy puts after its skills block, or none when the placement holds no rule: the home's
 * files under one tag, each directory's files from the repository root down, each directory's always-on folder
 * rules, the home's folder rules, then the model-decision rules as a conditional list.
 */
export function rulesBlock(placement: Placement): string | undefined {
  const home = resolve(placement.home);
  const directories = repositoryDirectories(placement.tree);
  const folder = folderRules(home, directories);
  const rules = [...standaloneRules(home, directories), ...folder.always];
  if (rules.length === 0 && folder.conditional.length === 0) return undefined;

  // The files are read under the tree and named as the harness names them, under the workspace.
  const named = (path: string): string => claimedPath(placement, path);
  const listed = folder.conditional.map(
    (rule) => `- file://${named(rule.path)}: ${rule.description}\n`,
  );
  const tail = listed.length === 0 ? "" : `${CONDITIONAL_PREAMBLE}${listed.join("")}\n`;
  const blocks = rules.map((rule) => ruleBlock({ ...rule, tag: named(rule.tag) })).join("");

  return `<user_rules>\n${RULES_PREAMBLE}${blocks}${tail}</user_rules>\n`;
}

// A skill's name and description are its SKILL.md frontmatter; a missing name falls back to the folder, a missing
// description is listed empty (measured).
function skillOf(dir: string, path: string): Skill {
  const { fields } = frontmatterOf(path, readFileSync(path, "utf8"));

  return {
    name: typeof fields.name === "string" ? fields.name : dir,
    path,
    description: typeof fields.description === "string" ? fields.description : "",
  };
}

// The skill folders one level under a root, each with its SKILL.md.
function skillsUnder(root: string): Skill[] {
  if (!existsSync(root)) return [];

  const skills: Skill[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, entry.name, SKILL_FILE);
    if (entry.isDirectory() && existsSync(path)) skills.push(skillOf(entry.name, path));
  }

  return skills;
}

/**
 * The skill roots of a placement in precedence order: the CLI's roots under the home, the workspace's and its
 * ancestors' up to the repository root, then the personal roots under the home.
 */
export function skillRoots(placement: Placement): string[] {
  const home = resolve(placement.home);

  return [
    ...CLI_SKILL_ROOTS.map((root) => join(home, root)),
    ...repositoryDirectories(placement.tree)
      .reverse()
      .flatMap((dir) => SCOPED_SKILL_ROOTS.map((root) => join(dir, root))),
    ...PERSONAL_SKILL_ROOTS.map((root) => join(home, root)),
  ];
}

/** The skills the placement holds, one per name, the first root in precedence keeping a shared name. */
export function placementSkills(placement: Placement): Skill[] {
  const byName = new Map<string, Skill>();
  for (const skill of skillRoots(placement).flatMap(skillsUnder)) {
    if (!byName.has(skill.name)) byName.set(skill.name, skill);
  }

  return [...byName.values()];
}
