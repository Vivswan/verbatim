// The two reminders that quote files, the project's CLAUDE.md and the auto-memory file, regenerated in the
// harness's own wording so a user's own files read as the harness would quote them. The slots of the profile's
// live request are the profile module's: it fills them before the derive sees the profile. The comment and memory
// rules are what 2.1.353 printed for files authored to show each one; the memory page states fewer of them.

import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { claimedPath, type Placement } from "../../contract/records.ts";
import { PROJECTS_DIR } from "../harness/records.ts";
import { projectSlug } from "../session/locate.ts";

const REMINDER_OPEN = "<system-reminder>\n";
const REMINDER_CLOSE = "\n</system-reminder>";
const PROJECT_FILE = "CLAUDE.md";
const MEMORY_FILE = join("memory", "MEMORY.md");
const QUOTE = "> ";
const QUOTE_NOTE = `Each line's leading "${QUOTE.trim()} " was added here: leave it out of edits to the file.`;
const AUTO_MODE_RULES_HEADING = "## Auto mode rules";

// The harness loads the memory file's first 200 lines, then at most 25,000 characters of them, cut at a line end;
// what it dropped it says in a warning after the loaded part, the first dropped line previewed to 80 characters.
const MEMORY_LINE_CAP = 200;
const MEMORY_UNIT_CAP = 25_000;
const PREVIEW_CAP = 80;
const ELLIPSIS = "\u2026";
const KIB = 1024;
const WARNING_TAIL =
  "Keep index entries to one line under ~200 chars; move detail into topic files.";
const FRONTMATTER = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/;

const FENCE = /^\s{0,3}(`{3,}|~{3,})(.*)$/;
// A block-level comment opens where a line starts with `<!--` after at most three spaces, as a CommonMark HTML block.
const COMMENT_OPEN = /^ {0,3}<!--/;
const COMMENT = /<!--[\s\S]*?-->/g;
const COMMENT_END = "-->";

/** What the request varies with beyond the slots: where the session runs and who the harness bills as. */
export interface Values {
  readonly placement: Placement;
  readonly entrypoint: string;
}

/** A block as the harness wraps it when it rides in the user's message. */
export function reminder(text: string): string {
  return `${REMINDER_OPEN}${text}${REMINDER_CLOSE}`;
}

/** The auto-mode rules reminder the harness renders from its `auto_mode_rules` row's text when it sends that row's message: the heading, then the text (measured on 2.1.353 by a fenced check of a session carrying one). */
export function autoModeRulesText(rules: string): string {
  return reminder(`${AUTO_MODE_RULES_HEADING}\n${rules}`);
}

/** The text inside a reminder wrapper, or the text itself when it has none; the system turn carries it bare. */
export function unwrapped(text: string): string {
  if (!text.startsWith(REMINDER_OPEN) || !text.endsWith(REMINDER_CLOSE)) return text;

  return text.slice(REMINDER_OPEN.length, text.length - REMINDER_CLOSE.length);
}

/** A fence still unclosed: the fence that closes it matches its character and reaches its length, bare. */
interface Fence {
  readonly mark: string;
  readonly length: number;
}

function fenceOf(line: string): Fence | undefined {
  const match = FENCE.exec(line);
  if (match === null) return undefined;

  const marks = match[1] ?? "";

  return { mark: marks.charAt(0), length: marks.length };
}

function closesFence(line: string, open: Fence): boolean {
  const match = FENCE.exec(line);
  if (match === null) return false;

  const marks = match[1] ?? "";

  return (
    marks.charAt(0) === open.mark && marks.length >= open.length && (match[2] ?? "").trim() === ""
  );
}

// The block a comment opens at `lines[from]` runs to the first line holding `-->`; none before the end leaves the
// block as it stands, which is what the harness keeps of an unclosed comment.
function commentBlockEnd(lines: readonly string[], from: number): number | undefined {
  for (let at = from; at < lines.length; at += 1) {
    if (lines[at]?.includes(COMMENT_END)) return at;
  }

  return undefined;
}

// The fence state after a line: closed by its closer, opened by a fence line, else as it was.
function fenceAfter(line: string, open: Fence | undefined): Fence | undefined {
  if (open !== undefined) return closesFence(line, open) ? undefined : open;

  return fenceOf(line);
}

// Block-level HTML comments go, as the memory page says; a comment inside a fenced code block, one indented as
// code, and one inside a line stay. A block's comments go wherever their closers fall and what is left of it stays
// as it is, a blank block gone with the blank line after it.
function withoutBlockComments(text: string): string {
  const lines = text.split("\n");
  const kept: string[] = [];
  let fence: Fence | undefined;
  for (let at = 0; at < lines.length; at += 1) {
    const line = lines[at] ?? "";
    const inside = fence !== undefined;
    fence = fenceAfter(line, fence);
    const opensComment = !inside && fence === undefined && COMMENT_OPEN.test(line);
    const end = opensComment ? commentBlockEnd(lines, at) : undefined;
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

/** The instruction-file reminder the first user message opens with, when the workspace has a CLAUDE.md. */
export function instructionsText(placement: Placement): string | undefined {
  const file = join(placement.tree, PROJECT_FILE);
  if (!existsSync(file)) return undefined;

  return reminder(
    [
      "Codebase and user instructions are shown below. Be sure to adhere to these instructions. IMPORTANT: These instructions OVERRIDE any default behavior and you MUST follow them exactly as written.",
      "",
      `Contents of ${claimedPath(placement, file)} (project instructions, checked into the codebase):`,
      "",
      withoutBlockComments(readFileSync(file, "utf8")).trimEnd(),
    ].join("\n"),
  );
}

/** The auto-memory file's path under the config directory for a workspace, by the store's slug rule over the resolved path, as the binary names its cwd. */
export function memoryPath(workspace: string): string {
  return join(PROJECTS_DIR, projectSlug(resolve(workspace)), MEMORY_FILE);
}

/** The memory reminder that follows the instructions, when the config directory holds a memory file for the workspace. */
export function memoryText(placement: Placement): string | undefined {
  const file = join(placement.home, memoryPath(placement.workspace));
  if (!existsSync(file)) return undefined;

  const content = withoutBlockComments(readFileSync(file, "utf8").replace(FRONTMATTER, "")).trim();
  const loaded = loadedMemory(content);
  const quoted = [...loaded.lines, ...(loaded.warning === undefined ? [] : ["", loaded.warning])];

  return reminder(
    [
      "Auto-memory is shown below.",
      "",
      `Contents of ${file} (user's auto-memory, persists across conversations):`,
      "",
      QUOTE_NOTE,
      "",
      ...quoted.map((line) => `${QUOTE}${line}`),
    ].join("\n"),
  );
}
