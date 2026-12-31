// Files as Codex reads them: one that is absent is nothing, and any other failure to read it is raised, as Codex
// raises it.

import { isUtf8 } from "node:buffer";
import { readFileSync } from "node:fs";
import { messageOf } from "../../../shared/error.ts";
import { isMissing } from "../../../shared/fs.ts";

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

/**
 * A file's text as Codex reads one it needs whole (`read_to_string`, or the file system's `read_file_text`: a
 * strict UTF-8 read): nothing where `absent`
 * says the error is an absence (a missing path alone by default); any other failure to read it, a directory at
 * the path included, and bytes that are not UTF-8 are raised under `named`, since Codex stops before any turn on
 * them.
 *
 * @throws {Error} the file cannot be read for a reason that is no absence, or its bytes are not UTF-8
 */
export function strictText(
  path: string,
  named: string,
  absent: (error: unknown) => boolean = isMissing,
): string | undefined {
  let bytes: Buffer;
  try {
    bytes = readFileSync(path);
  } catch (error) {
    if (absent(error)) return undefined;

    const code = (error as NodeJS.ErrnoException).code;
    throw new Error(
      `${named} cannot be read (${code ?? messageOf(error)}), which stops Codex before any turn, so no request is sent`,
      { cause: error },
    );
  }
  if (!isUtf8(bytes)) {
    throw new Error(
      `${named} is not UTF-8, which stops Codex before any turn, so no request is sent`,
    );
  }

  return bytes.toString("utf8");
}
