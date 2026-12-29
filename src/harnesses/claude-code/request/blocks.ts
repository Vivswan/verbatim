// The two reminders that quote files, the project's CLAUDE.md and the auto-memory file, regenerated in the
// harness's own wording so a user's own files read as the harness would quote them. The slots of the profile's
// live request are the profile module's: it fills them before the derive sees the profile.

import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Placement } from "../../contract/records.ts";
import { PROJECTS_DIR } from "../harness/records.ts";
import { projectSlug } from "../session/locate.ts";

const REMINDER_OPEN = "<system-reminder>\n";
const REMINDER_CLOSE = "\n</system-reminder>";
const PROJECT_FILE = "CLAUDE.md";
const MEMORY_FILE = join("memory", "MEMORY.md");
const QUOTE = "> ";
const QUOTE_NOTE = `Each line's leading "${QUOTE.trim()} " was added here: leave it out of edits to the file.`;

// The harness loads the first 200 lines of the memory file or its first 25 KB, whichever comes first.
const MEMORY_LINE_CAP = 200;
const MEMORY_BYTE_CAP = 25 * 1024;

const FENCE = /^\s{0,3}(`{3,}|~{3,})(.*)$/;
const COMMENT_OPEN = /^\s*<!--/;
const COMMENT_START = "<!--";
const COMMENT_END = "-->";

/** What the request varies with beyond the slots: where the session runs, the model, and who the harness bills as. */
export interface Values {
  readonly placement: Placement;
  readonly model: string;
  readonly entrypoint: string;
}

/** A block as the harness wraps it when it rides in the user's message. */
export function reminder(text: string): string {
  return `${REMINDER_OPEN}${text}${REMINDER_CLOSE}`;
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

// Whether the comment closes on `line` at or after `from`; the text after the closer is kept when there is any.
function closesComment(line: string, from: number, kept: string[]): boolean {
  const at = line.indexOf(COMMENT_END, from);
  if (at === -1) return false;

  const after = line.slice(at + COMMENT_END.length).trimStart();
  if (after !== "") kept.push(after);

  return true;
}

// Block-level HTML comments go, as the memory page says; a comment inside a fenced code block stays. A comment
// opens where a line starts with `<!--` and closes wherever `-->` falls, the text after the closer kept.
function withoutBlockComments(text: string): string {
  const kept: string[] = [];
  let fence: Fence | undefined;
  let open = false;
  for (const line of text.split("\n")) {
    if (open) {
      open = !closesComment(line, 0, kept);
      continue;
    }

    if (fence !== undefined) {
      if (closesFence(line, fence)) fence = undefined;
      kept.push(line);
      continue;
    }

    fence = fenceOf(line);
    if (fence !== undefined || !COMMENT_OPEN.test(line)) {
      kept.push(line);
      continue;
    }

    open = !closesComment(line, line.indexOf(COMMENT_START) + COMMENT_START.length, kept);
  }

  return kept.join("\n");
}

// The lines the harness loads: up to the line cap, and up to the byte cap counting the newlines between them.
function loadedMemory(text: string): string[] {
  const kept: string[] = [];
  let bytes = 0;
  for (const line of text.split("\n")) {
    if (kept.length === MEMORY_LINE_CAP) break;

    const next = bytes + Buffer.byteLength(line) + (kept.length === 0 ? 0 : 1);
    if (next > MEMORY_BYTE_CAP) break;

    kept.push(line);
    bytes = next;
  }

  return kept;
}

/** The instruction-file reminder the first user message opens with, when the workspace has a CLAUDE.md. */
export function instructionsText(placement: Placement): string | undefined {
  const file = join(placement.workspace, PROJECT_FILE);
  if (!existsSync(file)) return undefined;

  return reminder(
    [
      "Codebase and user instructions are shown below. Be sure to adhere to these instructions. IMPORTANT: These instructions OVERRIDE any default behavior and you MUST follow them exactly as written.",
      "",
      `Contents of ${file} (project instructions, checked into the codebase):`,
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

  const quoted = loadedMemory(readFileSync(file, "utf8").trimEnd()).map((line) =>
    `${QUOTE}${line}`.trimEnd(),
  );

  return reminder(
    [
      "Auto-memory is shown below.",
      "",
      `Contents of ${file} (user's auto-memory, persists across conversations):`,
      "",
      QUOTE_NOTE,
      "",
      ...quoted,
    ].join("\n"),
  );
}
