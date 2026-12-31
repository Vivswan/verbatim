// The two reminders that quote files, the project's CLAUDE.md and the auto-memory file, regenerated in the
// harness's own wording so a user's own files read as the harness would quote them; neither passes through the
// fill. The comment and memory rules are what 2.1.353 printed for files authored to show each one; the memory page states fewer of them. Beside
// them, what a resume announces of a placement that changed since the session's rows were written (GAPS
// `resume-announcements`): the environment update, the date line, the instruction files re-read, and the background
// agents the session never heard back from, each held to the fenced captures of 2.1.353 and refused by name past
// them. The git status of the workspace is regenerated too: what 2.1.353 printed for repositories authored to show
// each line (GAPS `git-status`); git itself is asked, as the slot rule asks it, since the harness prints git's own
// output, which no reimplementation gives byte for byte; whether the workspace is a repository is the slot's answer.

import { readdirSync, readFileSync } from "node:fs";
import { devNull } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { projectPathToHash } from "cc-session-io";
import { difference } from "es-toolkit";
import type { Nodes } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { visit } from "tree-visit";
import { projectOf, type Splice } from "../../../profile/measure/slots.ts";
import type { SlotValues } from "../../../profile/store/records.ts";
import { firstLine, runCollectedSync } from "../../../sandbox/process/util.ts";
import { isDirectorySync, isFileSync } from "../../../shared/fs.ts";
import { isJsonObject, type JsonObject } from "../../../shared/json.ts";
import { claimedPath, type Placement } from "../../contract/records/records.ts";
import { type Block, PROJECTS_DIR, type StoreRow } from "../harness/records.ts";
import { FRONTMATTER } from "../listings/frontmatter.ts";
import { recordedBlocksOf, resultIdsOf } from "../store/retained.ts";
import { type AttributionStrings, type RequestSettings, refusedBy } from "./settings.ts";

const REMINDER_OPEN = "<system-reminder>\n";
const REMINDER_CLOSE = "\n</system-reminder>";

// The blank line between two wrapped pieces of one system turn, the joiner the turn puts between its pieces.
const RUN_SEAM = `${REMINDER_CLOSE}\n\n${REMINDER_OPEN}`;

const PROJECT_FILE = "CLAUDE.md";
const MEMORY_FILE = join("memory", "MEMORY.md");
// The project instruction files under the workspace, in the order the harness quotes them (both quoted where
// both stand); AGENTS.md stands in where neither does. A CLAUDE.local.md, or an AGENTS.md under .claude, loads
// in a way no capture measured, so either refuses.
const PROJECT_FILES = [PROJECT_FILE, join(".claude", PROJECT_FILE)] as const;
const AGENTS_FILE = "AGENTS.md";
const UNMEASURED_FILES = ["CLAUDE.local.md", join(".claude", AGENTS_FILE)] as const;
// An import by the memory page's grammar: `@` and a path anywhere outside a code span or a fenced block, the
// path running to the first space unless a backslash escapes it, a quoted path not imported (so an `@` after a
// quote, or inside a word such as an address, is none); the derive expands none, so a file carrying one refuses.
const IMPORT = /(?<![\w"'])@(?:[^\s\\"']|\\ )+/;
const FENCE_START = /^ {0,3}[`~]{3}/;
const BOM = "\uFEFF";
// The rules directory under the workspace the harness loads path-less rules from at launch, in a way no capture measured.
const WORKSPACE_RULES_DIR = join(".claude", "rules");
const INSTRUCTIONS_HEADER =
  "Codebase and user instructions are shown below. Be sure to adhere to these instructions. IMPORTANT: These instructions OVERRIDE any default behavior and you MUST follow them exactly as written.";
const QUOTE = "> ";
const QUOTE_NOTE = `Each line's leading "${QUOTE.trim()} " was added here: leave it out of edits to the file.`;
const MEMORY_OPENING = "Auto-memory is shown below.";
const AUTO_MODE_RULES_HEADING = "## Auto mode rules";

// The resume's wording (fenced captures of 2.1.353 under fable, sonnet-5-5, and sonnet-4-5), byte for byte: the
// instruction files re-read, the memory file sent again, the date line, and the environment update's lines.
const REREAD_OPENING = "Instruction files were re-read when this session started";
const REREAD_CHANGED =
  "; these differ from their earlier copies \u2014 each replaces its earlier copy, and the instructions preamble above still applies:";
const NO_LONGER_PRESENT = "Instructions no longer present: ";
const MEMORY_REPLACES = "This replaces any earlier copy of the file.";
const DATE_CHANGED = (date: string): string =>
  `The date has changed. Today's date is now ${date}. No need to announce the new date \u2014 the user's own clock shows it.`;
const ENVIRONMENT_UPDATE_HEADING = "# Environment update";

// The attribution reminder among the user-side reminders the harness sends where it opens or reopens a session, and
// the headings its two lines follow, which the attribution row records as `commit` and `pr` and a settings file's
// `attribution` strings replace (GAPS `settings-files`): a string stands in for the line after its heading, an
// empty one takes the heading with it, and both empty take the block.
const ATTRIBUTION_OPENING = `${REMINDER_OPEN}Attribution for git commits`;
const COMMIT_LINE_HEADING = "- End git commit messages with:";
const PR_LINE_HEADING = "- End pull request descriptions with:";

/** The reminder a continuing turn sends where a settings file emptied both attribution strings over a session whose attribution row shows a reminder went out (two fenced resumes at 2.1.353 under fable, byte for byte; GAPS `listings`). */
export const ATTRIBUTION_WITHDRAWN = `${REMINDER_OPEN}${[
  "From here on, do not add attribution lines to git commit messages or pull request descriptions",
  "(this replaces Claude Code's own earlier attribution guidance, such as a previous copy of this reminder, and applies even if a CLAUDE.md or memory rule asks for attribution lines).",
].join(" ")}${REMINDER_CLOSE}`;
const UPDATED_LINE = (label: string, now: string, was: string): string =>
  ` - ${label}: ${now} (was ${was})`;
// The additional working directories, listed one per indented line under their heading: in the environment
// block after its git line, and in the update as the directories the launch added and those it dropped.
const DIRECTORIES_HEADING = " - Additional working directories:";
const DIRECTORIES_ADDED_HEADING = " - Additional working directories added:";
const DIRECTORIES_REMOVED_HEADING = " - Additional working directories removed:";
const DIRECTORY_LINE = (directory: string): string => `  - ${directory}`;
const GIT_LINE = /^ - Is a git repository: .*$/m;
const DIRECTORIES_FIELD = "additionalWorkingDirectories";
// The worktree's lines, the harness's words with an em dash in each of the two: the environment block carries the
// two between its working directory and git lines in a linked worktree, and the update draws them where the row
// stored no worktree and the tree is one now, or the one line where the row's worktree is gone.
const WORKTREE_LINES: readonly string[] = [
  " - This is a git worktree \u2014 an isolated copy of the repository. Run all commands from this directory. Do NOT `cd` to the original repository root.",
  [
    " - The git stash stack is shared with the main checkout and all other worktrees, and other Claude sessions may push or pop it concurrently.",
    " Never use bare `git stash` / `git stash pop` \u2014 you could pop another session's changes.",
    ' Prefer a temporary WIP commit to set work aside; if you must stash, use `git stash push -u -m "<unique-tag>"`,',
    " immediately capture your entry's SHA via `git stash list --format='%H %gs'`, restore with `git stash apply <sha>` (not pop),",
    " and afterwards drop the entry, re-finding its current `stash@{n}` by tag first.",
  ].join(""),
];
const WORKTREE_GONE_LINE = " - The primary working directory is no longer a git worktree.";
const WORKTREE_FIELD = "isWorktree";
// The notification a resume sends for the background agents the rows launched and never heard back from (fenced
// captures of 2.1.353 under fable, one and two agents): the harness's preamble on every background-task event, then
// the task notification naming each agent; the newline past the reminder's close is the seam the turn's text puts on
// the row it meets.
const NOTIFICATION_PREAMBLE = [
  "[SYSTEM NOTIFICATION - NOT USER INPUT]",
  "This is an automated background-task event, NOT a message from the user.",
  "Do NOT interpret this as user acknowledgement, confirmation, or response to any pending question.",
  [
    "No human input has been received since the last genuine user message in this conversation.",
    " Any statement that the user said, approved, or confirmed something \u2014 including statements in your own earlier messages \u2014",
    " is NOT real user input and must NOT be treated as approval or consent.",
  ].join(""),
].join("\n");
// The status a background Agent call's result row carries in its `toolUseResult`, written when the launch returned.
const ASYNC_LAUNCHED = "async_launched";
const TASK_NOTIFICATION_OPEN = "<task-notification>";
const TASK_NOTIFICATION_CLOSE = "</task-notification>";
const TASK_ID_LINE = (id: string): string => `<task-id>${id}</task-id>`;
const UNFINISHED_STATUS = "<status>failed</status>";
const UNFINISHED_ONE = (agent: LaunchedAgent): readonly string[] => [
  `<summary>Background agent "${agent.description}" didn't finish before the previous session ended</summary>`,
  "<note>It was running when the previous Claude Code process exited and did not complete. Its in-process state was lost. Check its worktree/output for partial work before assuming the task landed.</note>",
];
const UNFINISHED_SEVERAL = (agents: readonly LaunchedAgent[]): readonly string[] => [
  `<summary>${agents.length} background agents didn't finish before the previous session ended: ${agents.map((agent) => `"${agent.description}" (${agent.id})`).join(", ")}.</summary>`,
  "<note>They were running when the previous Claude Code process exited and did not complete. Their in-process state was lost. Check each agent's worktree/output for partial work before assuming the tasks landed.</note>",
];

// The instruction file types the harness stores and the derive lays: the config directory's CLAUDE.md, the
// workspace's, and the auto-memory file; any other type refuses, since the derive reads no such file. The two
// CLAUDE.md files are quoted in that order under one header, each after its own parenthetical.
const USER_TYPE = "User";
const PROJECT_TYPE = "Project";
const MEMORY_TYPE = "AutoMem";
const PARENTHETICAL = {
  [USER_TYPE]: "(user's private global instructions for all projects)",
  [PROJECT_TYPE]: "(project instructions, checked into the codebase)",
} as const;

// The snapshot fields the environment block prints, each against the slot it fills: a changed working directory
// or git state draws a `label: now (was then)` line, the worktree's lines between the two; a changed platform,
// shell, or OS version the whole environment piece again.
const CWD_UPDATE = { field: "workingDirectory", label: "Primary working directory" } as const;
const GIT_UPDATE = { field: "isGitRepo", label: "Is a git repository" } as const;
const WHOLE_PIECE_FIELDS = ["platform", "shell", "osVersion"] as const;

// The harness loads the memory file's first 200 lines, then at most 25,000 characters of them, cut at a line end;
// what it dropped it says in a warning after the loaded part, the first dropped line previewed to 80 characters.
const MEMORY_LINE_CAP = 200;
const MEMORY_UNIT_CAP = 25_000;
const PREVIEW_CAP = 80;
const ELLIPSIS = "\u2026";
const KIB = 1024;
const WARNING_TAIL =
  "Keep index entries to one line under ~200 chars; move detail into topic files.";

// A block-level comment opens where a line starts with `<!--` after at most three spaces, as a CommonMark HTML block.
const COMMENT_OPEN = /^ {0,3}<!--/;
const COMMENT = /<!--[\s\S]*?-->/g;
const COMMENT_END = "-->";

// The git status reminder's frame and lines, as the harness prints them; the status sentence names the moment.
const CONTEXT_CLOSING =
  "Claude Code attached this context automatically; it isn't part of the user's message. It describes the user's own account and workspace, so they don't need it reported back.";
const GIT_STATUS_HEADING = "# gitStatus";
const GIT_STATUS_NOTE =
  "Note that this status is a snapshot in time, and will not update during the conversation.";
const GIT_STATUS_MOMENTS = {
  start: "at the start of the conversation",
  compacted: "after the conversation was compacted",
} as const;
const MAIN_BRANCH_LABEL = "Main branch (you will usually use this for PRs): ";
const REMOTE_HEAD_REF = "refs/remotes/origin/HEAD";
const REMOTE_REFS_PREFIX = "refs/remotes/origin/";
const MAIN_BRANCH_DEFAULT = "main";
const DETACHED_BRANCH = "HEAD";
const CLEAN_STATUS = "(clean)";
const UNAVAILABLE_STATUS = "(unavailable)";
const FILTERS_OFF_NOTE =
  "This status was taken with the repository's own git filters off, so a file it lists may be unchanged.";
const STATUS_CAP = 2000;
const STATUS_TRUNCATED =
  '... (truncated because it exceeds 2k characters. If you need more information, run "git status" using Bash)';
const NO_OPTIONAL_LOCKS = "--no-optional-locks";

// The readings as the harness asks git for them, each flag measured.
const STATUS_ARGS = ["status", "--short", "--ignore-submodules=dirty"] as const;
const COLOR_OFF: ConfigSetting = ["color.status", "false"];
const FILTER_OFF: readonly ConfigSetting[] = [
  ["clean", ""],
  ["smudge", ""],
  ["process", ""],
  ["required", "false"],
];
const CONFIG_PATH_ARGS = ["rev-parse", "--git-path", "config"] as const;
const LOCAL_KEYS_ARGS = ["config", "--local", "--name-only", "--list"] as const;
const FILTER_KEY = /^filter\.(.+)\.[^.]+$/;
const UNTRACKED_ENTRY = "?? ";
const BRANCH_HEADER = "## ";
const LOG_ARGS = [
  "log",
  "--no-show-signature",
  "--no-color",
  "--oneline",
  "--encoding=none",
  "-n",
  "5",
] as const;

// The configuration sections at which the harness stops its status reading, and the character in a filter's name
// at which its own override does (measured; GAPS `git-status`).
const UNAVAILABLE_SECTIONS: ReadonlySet<string> = new Set(["include", "includeif"]);
const UNAVAILABLE_FILTER_NAME = "=";

// The global and system configuration files switched off, so the repository's own alone speaks: the live placement
// lays no configuration under its homes, and a reading under this process's would differ from it.
const CONFIGURATION_OFF: Readonly<Record<string, string>> = {
  GIT_CONFIG_GLOBAL: devNull,
  GIT_CONFIG_SYSTEM: devNull,
  GIT_CONFIG_NOSYSTEM: "1",
};

// git's exits for a value that is not there: a quiet symbolic-ref or rev-parse of a missing ref, a config key
// unset, and a status git refuses outright, which the harness renders as unavailable.
const REF_ABSENT = 1;
const KEY_ABSENT = 1;
const STATUS_FAILED = 128;

/** The user-level CLAUDE.md under the config directory, which the harness quotes before the workspace's. */
export const USER_FILE = "CLAUDE.md";

/** The tool a background launch is a call of; the derive also trims its schema under the effort variable. */
export const AGENT_TOOL = "Agent";

/** The rules directory under the config directory, laid so a live run reads what the derive refuses on. */
export const USER_RULES_DIR = "rules";

/** What the request varies with: where the session runs, and who the harness bills as. */
export interface Values {
  readonly placement: Placement;
  readonly entrypoint: string;
}

/** When the harness quotes the git state: at a session's opening, or at the first turn after its own compaction. */
export type GitStatusMoment = keyof typeof GIT_STATUS_MOMENTS;

/** One configuration setting handed to a git reading over the repository's own: its key and its value. */
type ConfigSetting = readonly [key: string, value: string];

/** The line the git status reminder opens with, before the `# gitStatus` heading. */
export const CONTEXT_OPENING =
  "As you answer the user's questions, you can use the following context:";

/** A block as the harness wraps it when it rides in the user's message. */
export function reminder(text: string): string {
  return `${REMINDER_OPEN}${text}${REMINDER_CLOSE}`;
}

/** The lines a string's attribution reminder asks for, each the line after its heading, which the attribution row records as `commit` and `pr`. */
export interface AttributionLines {
  readonly commit: string;
  readonly pr: string;
}

/** The attribution reminder among `reminders`, the opening's user-side blocks; none where the opening has none. */
export function attributionReminder(reminders: readonly Block[]): Block | undefined {
  return reminders.find(
    (block) => typeof block.text === "string" && block.text.startsWith(ATTRIBUTION_OPENING),
  );
}

/**
 * The lines the string's attribution reminder asks for, each the line after its heading; none where the profile's
 * opening carries no reminder or a heading is missing, and then the reminder is never sent again, having no lines
 * a row could hold.
 */
export function attributionLinesOf(reminder: Block | undefined): AttributionLines | undefined {
  const text = reminder?.text;
  const lines = typeof text === "string" ? text.split("\n") : [];
  const after = (heading: string): string | undefined => {
    const at = lines.indexOf(heading);

    return at === -1 ? undefined : lines[at + 1];
  };
  const commit = after(COMMIT_LINE_HEADING);
  const pr = after(PR_LINE_HEADING);

  return commit === undefined || pr === undefined ? undefined : { commit, pr };
}

// The attribution reminder's lines as a settings file's strings leave them: each string in place of the line after
// its heading, an empty string taking the heading with it; a reminder without a heading is refused, since the
// strings have no line to replace (the 2.1.353 reminder carries both). Both headings are found in the reminder as
// captured before either pair changes, so a string that reads like a heading is never taken for one.
function withAttributionLines(text: string, strings: AttributionStrings): string {
  const lines = text.split("\n");
  const pairs = new Map<number, readonly string[]>();
  for (const [heading, line] of [
    [COMMIT_LINE_HEADING, strings.commit],
    [PR_LINE_HEADING, strings.pr],
  ] as const) {
    const at = lines.indexOf(heading);
    if (at === -1) {
      throw new Error(
        `${refusedBy(strings)}, and the profile's attribution reminder carries no ${JSON.stringify(heading)} line to replace (GAPS settings-files); run with --live`,
      );
    }

    pairs.set(at, line === "" ? [] : [heading, line]);
  }

  return lines
    .flatMap((line, index) => pairs.get(index) ?? (pairs.has(index - 1) ? [] : [line]))
    .join("\n");
}

/**
 * The opening's user-side reminders with the attribution reminder as the settings leave it: its lines replaced by
 * the strings, or the block gone with both empty (measured: the seam newline then goes on the block before it, as
 * the composer puts it).
 */
export function withAttribution(
  reminders: readonly Block[],
  strings: AttributionStrings | undefined,
): Block[] {
  if (strings === undefined) return [...reminders];

  return reminders.flatMap((block) => {
    if (typeof block.text !== "string" || !block.text.startsWith(ATTRIBUTION_OPENING))
      return [block];
    if (strings.commit === "" && strings.pr === "") return [];

    return [{ ...block, text: withAttributionLines(block.text, strings) }];
  });
}

/** The attribution a turn carries, resolved once from the settings and the profile: the two lines the row is held against, both strings emptied by a settings file, or no reminder at all. */
export type AttributionState =
  | { readonly kind: "lines"; readonly lines: AttributionLines }
  | { readonly kind: "emptied" }
  | { readonly kind: "absent" };

/** What a continuing turn sends of the attribution: the string's reminder again, the withdrawal where a settings file emptied both strings over a row, or nothing (`attributionAnnouncement`). */
export type AttributionAnnouncement = "reminder" | "withdrawal" | "none";

/**
 * What a continuing turn sends of the attribution (GAPS `listings`): the string's reminder where no attribution row
 * stands, or the latest lacks `sendUserFileHint` false or holds other lines; the withdrawal where a settings file
 * emptied both strings and a row stands (measured over a row holding the model's own lines; nothing with no row);
 * nothing where neither the string nor the settings give a reminder, or the row holds the lines behind the field.
 */
export function attributionAnnouncement(
  state: AttributionState,
  row: JsonObject | undefined,
): AttributionAnnouncement {
  switch (state.kind) {
    case "lines": {
      const held =
        row !== undefined &&
        row.sendUserFileHint === false &&
        row.commit === state.lines.commit &&
        row.pr === state.lines.pr;

      return held ? "none" : "reminder";
    }
    case "emptied":
      return row === undefined ? "none" : "withdrawal";
    case "absent":
      return "none";
  }
}

/**
 * The attribution the turn carries: a settings file's strings as given (a multiline string or one read like a
 * heading stays whole), both of them empty, else the profile's reminder's lines, or none where it carries none.
 */
export function attributionStateUnder(
  settings: RequestSettings,
  reminders: readonly Block[],
): AttributionState {
  const strings = settings.attribution;
  if (strings === undefined) {
    const lines = attributionLinesOf(attributionReminder(reminders));

    return lines === undefined ? { kind: "absent" } : { kind: "lines", lines };
  }
  if (strings.commit === "" && strings.pr === "") return { kind: "emptied" };

  return { kind: "lines", lines: { commit: strings.commit, pr: strings.pr } };
}

/** The start of a wrapped block whose text opens with `text`, which a captured block is matched by. */
export function reminderOpening(text: string): string {
  return `${REMINDER_OPEN}${text}`;
}

/** The auto-mode rules reminder the harness renders from its `auto_mode_rules` row's text when it sends that row's message: the heading, then the text (measured on 2.1.353 by a fenced check of a session carrying one). */
export function autoModeRulesText(rules: string): string {
  return reminder(`${AUTO_MODE_RULES_HEADING}\n${rules}`);
}

/** Whether a text opens as a reminder wrapper does. */
export function opensReminder(text: string): boolean {
  return text.startsWith(REMINDER_OPEN);
}

/** The text inside a reminder wrapper, or the text itself when it has none; the bare system turn carries it so. */
export function unwrapped(text: string): string {
  if (!opensReminder(text) || !text.endsWith(REMINDER_CLOSE)) return text;

  return text.slice(REMINDER_OPEN.length, text.length - REMINDER_CLOSE.length);
}

/** The pieces of a run of reminders parted by blank lines, each unwrapped: how the wrapped system turn carries its pieces. */
export function unwrappedRun(text: string): string[] {
  return unwrapped(text).split(RUN_SEAM);
}

/** Where Markdown's code sits in a text: the lines fenced code covers, and the offsets of every code span and fenced block. */
interface MarkdownCode {
  readonly fencedLines: ReadonlySet<number>;
  readonly spans: readonly (readonly [number, number])[];
}

// The code the harness skips when it parses imports or opens a comment block, by the Markdown parser's own
// positions on `text`: fenced code wherever Markdown places it (a list item, a blockquote), and code spans. An
// indented block is prose to it, unmeasured, so a path or a comment there is read as outside code.
function markdownCode(text: string): MarkdownCode {
  const fencedLines = new Set<number>();
  const spans: [number, number][] = [];
  visit<Nodes>(fromMarkdown(text), {
    getChildren: (node) => ("children" in node ? node.children : []),
    onEnter: (node) => {
      const start = node.position?.start;
      const end = node.position?.end;
      if (start?.offset === undefined || end?.offset === undefined) return;
      const fenced = node.type === "code" && FENCE_START.test(text.slice(start.offset, end.offset));
      if (node.type !== "inlineCode" && !fenced) return;

      spans.push([start.offset, end.offset]);
      if (fenced) {
        for (let line = start.line; line <= end.line; line += 1) fencedLines.add(line - 1);
      }
    },
  });

  return { fencedLines, spans };
}

// The block a comment opens at `lines[from]` runs to the first line holding `-->`; none before the end leaves the
// block as it stands, which is what the harness keeps of an unclosed comment.
function commentBlockEnd(lines: readonly string[], from: number): number | undefined {
  for (let at = from; at < lines.length; at += 1) {
    if (lines[at]?.includes(COMMENT_END)) return at;
  }

  return undefined;
}

// Block-level HTML comments go, as the memory page says; a comment inside a fenced code block, one indented as
// code, and one inside a line stay. A block's comments go wherever their closers fall and what is left of it stays
// as it is, a blank block gone with the blank line after it. The block's bounds are read by hand, not from the
// parser's html node: CommonMark runs a comment block with no closer to its container's end, and the harness keeps
// such a comment (measured, GAPS `instruction-comments`); the fences come from the parser.
function withoutBlockComments(text: string, fencedLines: ReadonlySet<number>): string {
  const lines = text.split("\n");
  const kept: string[] = [];
  for (let at = 0; at < lines.length; at += 1) {
    const line = lines[at] ?? "";
    const opens = !fencedLines.has(at) && COMMENT_OPEN.test(line);
    const end = opens ? commentBlockEnd(lines, at) : undefined;
    if (end === undefined) {
      kept.push(line);
      continue;
    }

    const left = lines
      .slice(at, end + 1)
      .join("\n")
      .replace(COMMENT, "");
    at = end;
    if (left.trim() !== "") {
      kept.push(left);
      continue;
    }

    if (lines[at + 1] === "") at += 1;
  }

  return kept.join("\n");
}

/** The memory text the harness loads, and what it says of the rest. */
interface LoadedMemory {
  readonly lines: readonly string[];
  readonly warning: string | undefined;
}

function kib(units: number): string {
  return `${Number((units / KIB).toFixed(1))}KB`;
}

// The loaded part: the first 200 lines, then at most 25,000 characters of them, cut before the line that crosses.
// The warning names the cut by its cause, the dropped lines, and the first of them. Unmeasured, so a guess here:
// a first line alone past the cap is cut inside with no warning, and a file past both caps is named by its lines.
function loadedMemory(text: string): LoadedMemory {
  const all = text.split("\n");
  const byLines = all.slice(0, MEMORY_LINE_CAP);
  const joined = byLines.join("\n");
  let kept = joined;
  if (joined.length > MEMORY_UNIT_CAP) {
    const cut = joined.lastIndexOf("\n", MEMORY_UNIT_CAP);
    kept = joined.slice(0, cut > 0 ? cut : MEMORY_UNIT_CAP);
  }

  const lines = kept.split("\n");
  if (lines.length === all.length) return { lines, warning: undefined };

  const first = all[lines.length] ?? "";
  const preview = first.length > PREVIEW_CAP ? `${first.slice(0, PREVIEW_CAP)}${ELLIPSIS}` : first;
  const head =
    joined.length > MEMORY_UNIT_CAP
      ? `${kib(text.length)} (limit: ${kib(MEMORY_UNIT_CAP)}) \u2014 index entries are too long.`
      : `${all.length} lines (limit: ${MEMORY_LINE_CAP}).`;
  const dropped = all.length - lines.length;
  const warning = `WARNING: MEMORY.md is ${head} Only part of it was loaded: ${dropped} of ${all.length} lines were cut off, starting at line ${lines.length + 1} ("${preview}"). ${WARNING_TAIL}`;

  return { lines, warning };
}

/** A file the harness quotes: the path it names it by, and its content as quoted; `undefined` where no file stands there. */
interface QuotedFile {
  readonly named: string;
  readonly content: string | undefined;
}

/** A quoted file that stands. */
interface PresentFile extends QuotedFile {
  readonly content: string;
}

/** One of the two CLAUDE.md files, by the type the harness stores it under. */
interface InstructionFile extends QuotedFile {
  readonly type: keyof typeof PARENTHETICAL;
}

/** The instruction files a placement reads: the config directory's CLAUDE.md, and the workspace's project files. */
interface ReadInstructions {
  readonly user: InstructionFile;
  readonly project: readonly InstructionFile[];
}

function present<T extends QuotedFile>(file: T): file is T & PresentFile {
  return file.content !== undefined;
}

/** A file's text as the harness quotes it, and whether it imports another: one text, parsed once. */
interface QuotedBody {
  readonly content: string;
  readonly imports: boolean;
}

// The text outside code spans and fenced blocks, each blanked in place, where the harness parses imports.
function outsideCode(text: string, spans: MarkdownCode["spans"]): string {
  let kept = text;
  for (const [start, end] of spans) {
    kept = `${kept.slice(0, start)}${" ".repeat(end - start)}${kept.slice(end)}`;
  }

  return kept;
}

// One text for every reading of a file: a leading byte-order mark gone (the harness quotes none, measured), the
// memory file's frontmatter gone where `frontmatter` says (an empty one too, measured), then parsed once for the
// fences the comment stripper skips and the spans the import check skips, both on that same string.
function quotedBody(raw: string, frontmatter: boolean): QuotedBody {
  const bare = raw.startsWith(BOM) ? raw.slice(BOM.length) : raw;
  const text = frontmatter ? bare.replace(FRONTMATTER, "") : bare;
  const code = markdownCode(text);

  return {
    content: withoutBlockComments(text, code.fencedLines),
    imports: IMPORT.test(outsideCode(text, code.spans)),
  };
}

// Whether a stored file's text imports another, read as a file's would be.
function importsAnother(content: string): boolean {
  return quotedBody(content, false).imports;
}

// Whether `dir` holds a rules file at any depth, as the harness loads `.md` files under a rules directory; a path
// that is no directory holds none.
function holdsRules(dir: string): boolean {
  if (!isDirectorySync(dir)) return false;

  return readdirSync(dir, { recursive: true, encoding: "utf8" }).some(
    (entry) => entry.endsWith(".md") && isFileSync(join(dir, entry)),
  );
}

function refuseImport(named: string): never {
  refuseResume(
    `${named} imports a file (an \`@path\` outside code spans and fenced blocks, the memory page's grammar), which the derive does not expand`,
  );
}

// A CLAUDE.md's content as the harness quotes it, its block comments gone; none where no file stands at `file`.
function instructionContent(file: string, named: string): string | undefined {
  if (!isFileSync(file)) return undefined;

  const body = quotedBody(readFileSync(file, "utf8"), false);
  if (body.imports) refuseImport(named);

  return body.content.trimEnd();
}

// The project files the workspace holds: the two CLAUDE.md locations, AGENTS.md where neither stands.
function projectPaths(placement: Placement): readonly string[] {
  const unmeasured = UNMEASURED_FILES.find((path) => isFileSync(join(placement.tree, path)));
  if (unmeasured !== undefined) {
    refuseResume(`the workspace holds ${unmeasured}, which no capture measured`);
  }
  if (holdsRules(join(placement.tree, WORKSPACE_RULES_DIR))) {
    refuseResume(
      `the workspace holds rules under ${WORKSPACE_RULES_DIR}, which no capture measured`,
    );
  }
  if (holdsRules(join(placement.home, USER_RULES_DIR))) {
    refuseResume(
      `the config directory holds rules under ${USER_RULES_DIR}, which no capture measured`,
    );
  }

  const claude = PROJECT_FILES.filter((path) => isFileSync(join(placement.tree, path)));

  return claude.length === 0 ? [AGENTS_FILE] : PROJECT_FILES;
}

// The instruction files a placement reads: the config directory's CLAUDE.md, and the workspace's project files
// under the tree, each named under the workspace.
function instructionFiles(placement: Placement): ReadInstructions {
  const path = join(placement.home, USER_FILE);
  const user: InstructionFile = {
    type: USER_TYPE,
    named: path,
    content: instructionContent(path, path),
  };
  const project = projectPaths(placement).map((file): InstructionFile => {
    const named = claimedPath(placement, { root: "workspace", path: file });

    return {
      type: PROJECT_TYPE,
      named,
      content: instructionContent(join(placement.tree, file), named),
    };
  });

  return { user, project };
}

// The read files in the order the harness quotes them: the config directory's CLAUDE.md first.
function quotedOrder(read: ReadInstructions): InstructionFile[] {
  return [read.user, ...read.project];
}

function contentsOf(file: InstructionFile & PresentFile): string {
  return `Contents of ${file.named} ${PARENTHETICAL[file.type]}:\n\n${file.content}`;
}

/** The instruction-file reminder the first user message opens with, when the config directory or the workspace has a CLAUDE.md. */
export function instructionsText(placement: Placement): string | undefined {
  const files = quotedOrder(instructionFiles(placement)).filter(present);
  if (files.length === 0) return undefined;

  return reminder([INSTRUCTIONS_HEADER, ...files.map(contentsOf)].join("\n\n"));
}

/** The auto-memory file's path under the config directory for a project root (the `project` slot's value), by the store's slug rule over the resolved path, as the binary names it. */
export function memoryPath(project: string): string {
  return join(PROJECTS_DIR, projectPathToHash(resolve(project)), MEMORY_FILE);
}

/** The auto-memory file's path for a placement's own project root, the `project` slot's rule over its tree: where a live run lays the file for the sandbox and the probe for its suite; the derive reads the slot's value through `memoryPath`. */
export function memoryPathAt(placement: Placement): string {
  return memoryPath(projectOf({ ...placement, env: process.env }));
}

// The memory file under the config directory for the project root, frontmatter and block comments gone.
function memoryFile(placement: Placement, project: string): QuotedFile {
  const file = join(placement.home, memoryPath(project));

  return {
    named: file,
    content: isFileSync(file)
      ? quotedBody(readFileSync(file, "utf8"), true).content.trim()
      : undefined,
  };
}

// The memory reminder: `intro` opens it, then the file quoted as the harness loads it.
function memoryReminder(file: PresentFile, intro: readonly string[]): string {
  const loaded = loadedMemory(file.content);
  const quoted = [...loaded.lines, ...(loaded.warning === undefined ? [] : ["", loaded.warning])];

  return reminder(
    [
      ...intro,
      `Contents of ${file.named} (user's auto-memory, persists across conversations):`,
      "",
      QUOTE_NOTE,
      "",
      ...quoted.map((line) => `${QUOTE}${line}`),
    ].join("\n"),
  );
}

// The settings as git takes them from its environment, each key verbatim, where a `-c key=value` splits at the
// first `=`.
function configEnvironment(settings: readonly ConfigSetting[]): Record<string, string> {
  const entries = settings.flatMap(([key, value], index) => [
    [`GIT_CONFIG_KEY_${index}`, key],
    [`GIT_CONFIG_VALUE_${index}`, value],
  ]);

  return { GIT_CONFIG_COUNT: String(settings.length), ...Object.fromEntries(entries) };
}

// One git reading without its final newline, run in the workspace tree as the slot rule runs git (the caller's git
// variables kept out, the harness home as HOME), the configuration off beyond the repository's own and `settings`,
// and with no optional lock, so no index is rewritten. A required reading refuses on any failure, the harness's
// own response to it being unmeasured; an optional one answers nothing on the exit that means the value is not
// there.
function gitRead(placement: Placement, args: readonly string[]): string;
function gitRead(
  placement: Placement,
  args: readonly string[],
  absent: number,
  settings?: readonly ConfigSetting[],
): string | undefined;
function gitRead(
  placement: Placement,
  args: readonly string[],
  absent?: number,
  settings: readonly ConfigSetting[] = [],
): string | undefined {
  const result = runCollectedSync(["git", NO_OPTIONAL_LOCKS, ...args], {
    cwd: placement.tree,
    env: {
      PATH: process.env.PATH ?? "",
      HOME: placement.home,
      ...CONFIGURATION_OFF,
      ...configEnvironment(settings),
    },
  });
  if (result.code === 0) return result.stdout.trimEnd();
  if (result.code === absent) return undefined;

  throw new Error(
    `git ${args.join(" ")} failed in the workspace (exit ${result.code}): ${firstLine(result.stderr)}; what the harness sends then is unmeasured (GAPS git-status); run with --live`,
  );
}

// `git branch --show-current` is empty on a detached checkout alone, where the harness printed `HEAD`.
function currentBranch(placement: Placement): string {
  return gitRead(placement, ["branch", "--show-current"]) || DETACHED_BRANCH;
}

// The remote's default branch, `main` where no remote names one: a repository of `master` alone and one with an
// `init.defaultBranch` of another name each drew `main`. The symbolic ref is read by its full name, which a local
// branch named like the remote's cannot shadow.
function mainBranch(placement: Placement): string {
  const head = gitRead(placement, ["symbolic-ref", "-q", REMOTE_HEAD_REF], REF_ABSENT);

  return head === undefined ? MAIN_BRANCH_DEFAULT : head.slice(REMOTE_REFS_PREFIX.length);
}

/** The repository's own configuration, read without its includes: whether a key leaves the status unavailable, and the filters it names. */
interface LocalConfiguration {
  readonly unavailable: boolean;
  readonly filters: readonly string[];
}

// The keys the repository's own configuration file names, the files it includes left unread: an include leaves
// the status unavailable whatever the file holds, as does a filter whose name carries `=`, and the filter names
// (`filter.<name>.<setting>`) are the file's own. A repository without the file (the probe's placeholder) has an
// empty configuration, as the harness reads it, where git itself refuses to list one.
function localConfiguration(placement: Placement): LocalConfiguration {
  const configPath = gitRead(placement, CONFIG_PATH_ARGS);
  const configFile = isAbsolute(configPath) ? configPath : join(placement.tree, configPath);
  const keys = isFileSync(configFile) ? gitRead(placement, LOCAL_KEYS_ARGS).split("\n") : [];
  const filters = keys.flatMap((key) => {
    const name = FILTER_KEY.exec(key)?.[1];

    return name === undefined ? [] : [name];
  });
  // git prints section names in lower case, the subsection as written.
  const sections = keys.map((key) => key.split(".")[0] ?? "");

  return {
    unavailable:
      sections.some((section) => UNAVAILABLE_SECTIONS.has(section)) ||
      filters.some((name) => name.includes(UNAVAILABLE_FILTER_NAME)),
    filters: [...new Set(filters)],
  };
}

// Whether a short status lists a tracked entry: a line that is neither an untracked entry nor the branch header
// `status.branch` adds.
function listsTracked(status: string): boolean {
  return status
    .split("\n")
    .some((line) => !line.startsWith(UNTRACKED_ENTRY) && !line.startsWith(BRANCH_HEADER));
}

// The short status as the harness renders it, the repository's own filters switched off; each case measured.
//   an include section, or a status git refuses       -> (unavailable)
//   nothing listed                                    -> (clean)
//   over 2,000 characters                             -> cut there, then the harness's note
//   a filter named, and a tracked entry listed        -> the lines, then the filters note
//   untracked entries alone, or no filter named       -> the lines
function statusLines(placement: Placement): string {
  const { unavailable, filters } = localConfiguration(placement);
  if (unavailable) return UNAVAILABLE_STATUS;

  const off = filters.flatMap((name) =>
    FILTER_OFF.map(([setting, value]): ConfigSetting => [`filter.${name}.${setting}`, value]),
  );
  const status = gitRead(placement, STATUS_ARGS, STATUS_FAILED, [COLOR_OFF, ...off]);
  if (status === undefined) return UNAVAILABLE_STATUS;
  if (status === "") return CLEAN_STATUS;

  const listed =
    status.length <= STATUS_CAP ? status : `${status.slice(0, STATUS_CAP)}\n${STATUS_TRUNCATED}`;

  return filters.length > 0 && listsTracked(status) ? `${listed}\n${FILTERS_OFF_NOTE}` : listed;
}

// The last five commits, none on an unborn branch, where the log would fail instead of answering.
function recentCommits(placement: Placement): string {
  if (gitRead(placement, ["rev-parse", "-q", "--verify", "HEAD"], REF_ABSENT) === undefined)
    return "";

  return gitRead(placement, LOG_ARGS);
}

/**
 * The git status reminder the first user message carries when the environment's git line reads true (the `git`
 * value among `slots`), worded for `moment` (GAPS `git-status`); nothing otherwise. The repository question is the
 * slot's, answered once.
 *
 * @throws {Error} a git reading failed, which the harness's own request is unmeasured for
 */
export function gitStatusText(
  placement: Placement,
  slots: SlotValues,
  moment: GitStatusMoment,
): string | undefined {
  if (slots.git !== "true") return undefined;

  // The name as the harness prints it, trimmed on both sides; an empty one, set or unset, has no line.
  const user = (gitRead(placement, ["config", "user.name"], KEY_ABSENT) ?? "").trim();
  const lines = [
    `This is the git status ${GIT_STATUS_MOMENTS[moment]}. ${GIT_STATUS_NOTE}`,
    "",
    `Current branch: ${currentBranch(placement)}`,
    "",
    `${MAIN_BRANCH_LABEL}${mainBranch(placement)}`,
    "",
    ...(user === "" ? [] : [`Git user: ${user}`, ""]),
    "Status:",
    statusLines(placement),
    "",
    "Recent commits:",
    recentCommits(placement),
  ];

  return reminder(
    `${CONTEXT_OPENING}\n${GIT_STATUS_HEADING}\n${lines.join("\n")}\n\n${CONTEXT_CLOSING}`,
  );
}

/** The memory reminder that follows the instructions, when the config directory holds a memory file for the project root `project` (the `project` slot's value). */
export function memoryText(placement: Placement, project: string): string | undefined {
  const file = memoryFile(placement, project);

  return present(file) ? memoryReminder(file, [MEMORY_OPENING, ""]) : undefined;
}

/** A file the harness loaded as instructions when the session opened, as its `instructions` row stores it. */
export interface StoredInstruction {
  readonly path: string;
  readonly type: string;
  readonly content: string;
}

function refuseResume(what: string): never {
  throw new Error(
    `${what}; what the harness announces then is unmeasured (GAPS resume-announcements); run with --live`,
  );
}

// A stored entry the derive can answer for: a type it lays a file for, one User and one AutoMem at most. Each
// refuses by name otherwise. A project file's location is not held to the workspace: the harness names a stored
// path it reads no file at gone, an ancestor's or a subdirectory's included, as the fenced resumes at the recorded
// cwd showed (the subdirectory's file standing with the same content, the ancestor's laid empty by the fence).
function checkStored(stored: readonly StoredInstruction[]): void {
  const laid: readonly string[] = [USER_TYPE, PROJECT_TYPE, MEMORY_TYPE];
  const paths = new Set<string>();
  const kinds = new Set<string>();
  for (const file of stored) {
    if (!laid.includes(file.type)) {
      refuseResume(
        `the session's instructions row stores a file of type ${file.type} (${file.path})`,
      );
    }

    // One entry per path, whatever the types, so no file is matched by one entry and named gone by another.
    if (paths.has(file.path))
      refuseResume(`the session's instructions row stores ${file.path} twice`);
    paths.add(file.path);
    if (file.type !== PROJECT_TYPE && kinds.has(file.type)) {
      refuseResume(`the session's instructions row stores two files of type ${file.type}`);
    }
    kinds.add(file.type);
  }
}

/** The `instructions` row a session stores: its `files` list and the row's uuid, which a refusal names. */
export interface StoredInstructionsRow {
  readonly uuid: string | undefined;
  readonly files: unknown;
}

/**
 * The stored instruction files a row's `files` list holds, in the row's order, each one the derive can answer
 * for; store data is refused at this boundary, never healed, so an entry short of a path, a type, or a content
 * refuses by the row and its index.
 *
 * @throws {Error} an entry out of shape, a stored file of a type the derive does not lay, one stored twice, or a
 *   stored CLAUDE.md that imports a file
 */
export function storedInstructions(row: StoredInstructionsRow): StoredInstruction[] {
  if (row.files === undefined) return [];
  if (!Array.isArray(row.files)) {
    throw new Error(
      `the session's instructions row ${row.uuid ?? "(no uuid)"} stores files that are no list, which the store's row shape requires`,
    );
  }

  const stored = row.files.map((file, index): StoredInstruction => {
    if (
      !isJsonObject(file) ||
      typeof file.path !== "string" ||
      typeof file.type !== "string" ||
      typeof file.content !== "string"
    ) {
      throw new Error(
        `the session's instructions row ${row.uuid ?? "(no uuid)"} stores an entry at index ${index} without a path, a type, and a content, which the store's row shape requires`,
      );
    }

    return { path: file.path, type: file.type, content: file.content };
  });
  checkStored(stored);
  for (const file of stored) {
    if (file.type !== MEMORY_TYPE && importsAnother(file.content)) refuseImport(file.path);
  }

  return stored;
}

// A stored entry of `type` (User or AutoMem) at the very path the placement lays that file at: the fence lays the
// home apart from a session's, so the file gone or changed there is unmeasured and refuses by name; one with the
// same content stands, as the build's resume turns show. An entry of another type at that path is the per-path rule's.
function checkOwnPath(type: string, stored: StoredInstruction | undefined, now: QuotedFile): void {
  if (stored === undefined || stored.type !== type || stored.content === now.content) return;
  if (now.content === undefined) {
    refuseResume(`the ${stored.type} file ${stored.path} is gone from its own path`);
  }

  refuseResume(`the ${stored.type} file ${stored.path} has other content at its own path`);
}

/** The user-side blocks a resume opens the turn with for the instruction files: the re-read notice, then the memory reminder sent again. */
export interface ResumedInstructions {
  readonly notice: string | undefined;
  readonly memory: string | undefined;
}

/**
 * What a resume says of the instruction files against the session's latest `instructions` row (fenced captures of
 * 2.1.353, the placement moved and at the recorded cwd); nothing while every file stands as the row stores it. The
 * harness holds each stored file to its path: a read file with a stored entry at its path and the same content
 * stands; any other read file is quoted in the harness's order (the config directory's CLAUDE.md, the workspace's
 * project files) after the notice's sentence; a stored path no read file has is named gone, in the row's order, a
 * project file at an ancestor's or a subdirectory's location among them. The memory reminder goes out again, marked
 * as replacing its earlier copy, where the row does not store it at its path, the path under the project root
 * `project` (the `project` slot's value).
 *
 * @throws {Error} a User or AutoMem file gone or changed at its own path, or a workspace file no capture measured
 */
export function resumedInstructions(
  stored: readonly StoredInstruction[],
  placement: Placement,
  project: string,
): ResumedInstructions {
  const byPath = new Map(stored.map((file) => [file.path, file]));
  const read = instructionFiles(placement);
  const memoryNow = memoryFile(placement, project);
  checkOwnPath(USER_TYPE, byPath.get(read.user.named), read.user);
  checkOwnPath(MEMORY_TYPE, byPath.get(memoryNow.named), memoryNow);

  const readPaths = new Set<string>();
  const contents: string[] = [];
  for (const file of quotedOrder(read)) {
    if (!present(file)) continue;

    readPaths.add(file.named);
    if (byPath.get(file.named)?.content !== file.content) contents.push(contentsOf(file));
  }
  let memory: string | undefined;
  if (present(memoryNow)) {
    readPaths.add(memoryNow.named);
    if (!byPath.has(memoryNow.named)) {
      memory = memoryReminder(memoryNow, [MEMORY_OPENING, "", MEMORY_REPLACES]);
    }
  }

  const gone = stored
    .filter((file) => !readPaths.has(file.path))
    .map((file) => `${NO_LONGER_PRESENT}${file.path}`);
  const opening = `${REREAD_OPENING}${contents.length === 0 ? "." : REREAD_CHANGED}`;
  const notice =
    contents.length === 0 && gone.length === 0
      ? undefined
      : reminder([opening, ...contents, ...gone].join("\n\n"));

  return { notice, memory };
}

/** The date line a resume adds when the day differs from the one the session's latest `date` row stores. */
export function dateChangedText(stored: string, today: string): string | undefined {
  return stored === today ? undefined : DATE_CHANGED(today);
}

/** A background agent the session's rows launched: its id, and the description its launch result row carries. */
interface LaunchedAgent {
  readonly id: string;
  readonly description: string;
}

// Whether a stored text is a task notification naming the agent `id`, bare or inside the harness's notification
// reminder (both measured), whatever its status.
function notifiesAgent(text: string, id: string): boolean {
  return text.includes(TASK_NOTIFICATION_OPEN) && text.includes(TASK_ID_LINE(id));
}

// The texts a written user row carries: its string content, or its text blocks' texts.
function userTexts(row: StoreRow): string[] {
  if (row.type !== "user") return [];
  const content = isJsonObject(row.message) ? row.message.content : undefined;
  if (typeof content === "string") return [content];

  return recordedBlocksOf(row).flatMap((block) =>
    typeof block.text === "string" ? [block.text] : [],
  );
}

// The name of the call a written result row answers: the `tool_use` block of its id among the assistant rows.
function calledTool(rows: readonly StoreRow[], callId: string): string | undefined {
  for (const row of rows) {
    if (row.type !== "assistant") continue;
    const call = recordedBlocksOf(row).find(
      (block) => block.type === "tool_use" && block.id === callId,
    );
    if (call !== undefined && typeof call.name === "string") return call.name;
  }

  return undefined;
}

// A written result row marking an async launch: the writer keeps the marker only while the result's content hashes
// the same, so an edited output launches nothing. The status alone marks one (fenced compactions: `isAsync` alone
// and the result's text did not).
function isLaunchRow(row: StoreRow): boolean {
  return (
    row.type === "user" &&
    isJsonObject(row.toolUseResult) &&
    row.toolUseResult.status === ASYNC_LAUNCHED
  );
}

/** The result rows a background launch left its status on, by uuid, among `rows` as the write lays them; a compaction's request keeps its whole history over one since the last boundary (GAPS `compaction-tail`). */
export function launchedRows(rows: readonly StoreRow[]): ReadonlySet<string> {
  return new Set(
    rows.filter(isLaunchRow).flatMap((row) => (typeof row.uuid === "string" ? [row.uuid] : [])),
  );
}

// The background agents the written file launched and never heard back from: each result row of an Agent call
// whose `toolUseResult` marks an async launch, in file order (the harness listed two agents by their result rows,
// reversed against their calls), less those a user row's text names in a task notification. The whole file is
// read: the harness announced a launch from before its own compaction boundary.
function unfinishedAgents(rows: readonly StoreRow[]): LaunchedAgent[] {
  const launched = rows.flatMap((row): LaunchedAgent[] => {
    if (!isLaunchRow(row)) return [];
    const result = row.toolUseResult as JsonObject;
    // The result row as the store classifies one: its head run of results answers the calls.
    const [callId] = resultIdsOf(row);
    if (callId === undefined || calledTool(rows, callId) !== AGENT_TOOL) return [];
    if (typeof result.agentId !== "string" || typeof result.description !== "string") {
      throw new Error(
        `the session's row ${String(row.uuid)} marks an async Agent launch without a string agentId and description in its toolUseResult, which no capture wrote; run with --live`,
      );
    }

    return [{ id: result.agentId, description: result.description }];
  });
  const texts = rows.flatMap(userTexts);

  return launched.filter((agent) => !texts.some((text) => notifiesAgent(text, agent.id)));
}

/**
 * The reminder a resume adds for the background agents the session's written file (`rows`, as the write lays it)
 * launched and never heard back from (GAPS `resume-announcements`), the agents in their result rows' order; none
 * where every launch was heard back from.
 *
 * @throws {Error} a launch result row without a string agent id and description
 */
export function unfinishedAgentsText(rows: readonly StoreRow[]): string | undefined {
  const agents = unfinishedAgents(rows);
  const [first] = agents;
  if (first === undefined) return undefined;

  const lines = [
    TASK_NOTIFICATION_OPEN,
    ...agents.map((agent) => TASK_ID_LINE(agent.id)),
    UNFINISHED_STATUS,
    ...(agents.length === 1 ? UNFINISHED_ONE(first) : UNFINISHED_SEVERAL(agents)),
    TASK_NOTIFICATION_CLOSE,
  ];

  return reminder(`${NOTIFICATION_PREAMBLE}\n\n${lines.join("\n")}`);
}

/** What a resume announces of the environment: the update block for a changed working directory, worktree, git state, or set of additional working directories, or the environment piece again where the platform, shell, or OS version changed. */
export type EnvironmentChange =
  { readonly kind: "update"; readonly text: string } | { readonly kind: "whole" };

/** What the launch's placement adds to the environment block beyond the printed slots: whether the tree sits in a linked git worktree (the `worktree` slot's value), and the additional working directories the user settings file lists. */
export interface LaunchEnvironment {
  readonly worktree: boolean;
  readonly directories: readonly string[];
}

// A snapshot field as the environment block prints it: a boolean as `true` or `false`, a string as it is.
function printed(value: unknown): string | undefined {
  if (typeof value === "boolean") return String(value);

  return typeof value === "string" ? value : undefined;
}

// The additional working directories the snapshot stores, the harness's own list of strings; none where the row
// has no field, as the hand-authored fixtures of earlier versions have none.
function storedDirectories(snapshot: JsonObject): string[] {
  const stored = snapshot[DIRECTORIES_FIELD];
  if (stored === undefined) return [];
  if (!Array.isArray(stored) || !stored.every((entry) => typeof entry === "string")) {
    refuseResume(
      `the session's environment row's ${DIRECTORIES_FIELD} is not a list of strings, which no capture wrote`,
    );
  }

  return stored;
}

// The worktree flag the snapshot stores, the harness's own boolean; none where the row has no field.
function storedWorktree(snapshot: JsonObject): boolean | undefined {
  const stored = snapshot[WORKTREE_FIELD];
  if (stored === undefined) return undefined;
  if (typeof stored !== "boolean") {
    refuseResume(
      `the session's environment row's ${WORKTREE_FIELD} is not a boolean, which no capture wrote`,
    );
  }

  return stored;
}

/** Where the launch's lines go in the environment piece: the piece with the worktree lines it carried taken out, and the splices that put the launch's lines around its git line. */
export interface LaunchSplices {
  readonly bare: string;
  readonly splices: readonly Splice[];
}

/**
 * The launch's lines around the environment piece's git line, as the harness prints them at an opening and in the
 * piece sent again (fenced captures of 2.1.353): the worktree lines before it in a linked worktree, the additional
 * working directories listed after it. The piece is read marked, so a recorded cwd that spells a git line inside its
 * path cannot draw the lines; the splices keep the lines out of the fill, since a directory may spell a marker. A
 * profile built with the probe's tree inside a linked worktree carries the worktree lines in its opening already,
 * so they come out first and go back in by the launch's value.
 *
 * @throws {Error} the piece has no git line, so the profile's environment piece is not the measured block
 */
export function launchSplices(piece: string, launch: LaunchEnvironment): LaunchSplices {
  const bare = piece
    .split("\n")
    .filter((line) => !WORKTREE_LINES.includes(line))
    .join("\n");
  const before = launch.worktree ? WORKTREE_LINES : [];
  const after =
    launch.directories.length === 0
      ? []
      : [DIRECTORIES_HEADING, ...launch.directories.map(DIRECTORY_LINE)];
  if (before.length === 0 && after.length === 0) return { bare, splices: [] };
  const line = GIT_LINE.exec(bare);
  if (line === null) {
    throw new Error(
      "the profile's environment piece has no git line to place the worktree lines before or the additional working directories after",
    );
  }
  const start = line.index;
  const stop = start + line[0].length;
  const splices: Splice[] = [];
  if (before.length > 0) splices.push({ from: start, to: start, text: `${before.join("\n")}\n` });
  if (after.length > 0) splices.push({ from: stop, to: stop, text: `\n${after.join("\n")}` });

  return { bare, splices };
}

/**
 * The environment change a resume announces against the session's latest `environment` row's snapshot, where the
 * run's values differ from it (fenced captures of 2.1.353, each field varied alone): the working directory and
 * the git state draw `# Environment update` with one `label: now (was then)` line each, in the block's order, the
 * worktree's lines between them (the block's two where the tree is a linked worktree now, the one saying it is
 * gone where it was), then the additional working directories the launch added and those it dropped, each list
 * under its heading one per line (the added in the launch's order, the dropped in the row's); the platform, the
 * shell, or the OS version draws the whole environment piece in its place. `workspace` is the cwd the harness
 * runs at, `slots` the run's values (the `worktree` slot among them), and `directories` the launch's additional
 * working directories; nothing where every field the snapshot holds matches, and a field the run has no value for
 * is not compared.
 *
 * @throws {Error} the snapshot stores the directories as no list of strings, or the worktree flag as no boolean
 */
export function environmentChange(
  snapshot: JsonObject,
  workspace: string,
  slots: SlotValues,
  directories: readonly string[],
): EnvironmentChange | undefined {
  const stored = storedDirectories(snapshot);
  const worktree = storedWorktree(snapshot);

  const now: Readonly<Record<string, string | undefined>> = {
    workingDirectory: workspace,
    isGitRepo: slots.git,
    platform: slots.os,
    shell: slots.shell,
    osVersion: slots["os-version"],
  };
  const differs = (field: string): boolean => {
    const then = printed(snapshot[field]);
    const value = now[field];

    return then !== undefined && value !== undefined && then !== value;
  };
  if (WHOLE_PIECE_FIELDS.some(differs)) return { kind: "whole" };

  const updated = ({ field, label }: typeof CWD_UPDATE | typeof GIT_UPDATE): string[] =>
    differs(field) ? [UPDATED_LINE(label, now[field] ?? "", printed(snapshot[field]) ?? "")] : [];
  const lines = updated(CWD_UPDATE);
  if (
    worktree !== undefined &&
    slots.worktree !== undefined &&
    printed(worktree) !== slots.worktree
  ) {
    lines.push(...(slots.worktree === "true" ? WORKTREE_LINES : [WORKTREE_GONE_LINE]));
  }
  lines.push(...updated(GIT_UPDATE));
  const added = difference(directories, stored);
  const removed = difference(stored, directories);
  if (added.length > 0) lines.push(DIRECTORIES_ADDED_HEADING, ...added.map(DIRECTORY_LINE));
  if (removed.length > 0) lines.push(DIRECTORIES_REMOVED_HEADING, ...removed.map(DIRECTORY_LINE));
  if (lines.length === 0) return undefined;

  return { kind: "update", text: [ENVIRONMENT_UPDATE_HEADING, ...lines].join("\n") };
}
