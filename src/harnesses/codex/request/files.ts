// Files as Codex reads them: one that is absent is nothing, and any other failure to read it is raised, as Codex
// raises it.

import { readFileSync } from "node:fs";

// Absent, or a directory where a file is read: Codex lists no skill for a SKILL.md that is a directory.
const ABSENT_CODES: ReadonlySet<string> = new Set(["ENOENT", "ENOTDIR", "EISDIR"]);

export function isAbsent(error: unknown): boolean {
  return ABSENT_CODES.has(String((error as NodeJS.ErrnoException).code));
}

// A file that is not there is nothing; any other failure to read it is raised, as Codex raises it.
export function fileBytes(path: string): Buffer | undefined {
  try {
    return readFileSync(path);
  } catch (error) {
    if (isAbsent(error)) return undefined;

    throw error;
  }
}

export function fileText(path: string): string | undefined {
  return fileBytes(path)?.toString("utf8");
}
