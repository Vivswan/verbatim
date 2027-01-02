// Files as Codex reads them: one that is absent is nothing, and any other failure to read it is raised, as Codex
// raises it.

import { isUtf8 } from "node:buffer";
import { readFileSync } from "node:fs";
import { messageOf } from "../../../shared/error.ts";
import { isFileSync } from "../../../shared/fs.ts";
import { errorCode, isMissing } from "../../../shared/paths.ts";
import { type ResolvedPath, resolvePath, type View } from "../../contract/view/resolve.ts";

// Absent, or a directory where a file is read: Codex lists no skill for a SKILL.md that is a directory.
const ABSENT_CODES: ReadonlySet<string> = new Set(["ENOENT", "ENOTDIR", "EISDIR"]);

export function isAbsent(error: unknown): boolean {
  const code = errorCode(error);

  return code !== undefined && ABSENT_CODES.has(code);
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
 * A file's text where a regular file this user can read stands at the path and its bytes are UTF-8; nothing
 * otherwise, as the skills loader and the hooks discovery pass any other file over (a FIFO, an unreadable file,
 * bytes not UTF-8). `read_marker` reads whatever stands by `read_to_string`, and a laid home carries a regular
 * marker alone (placement.ts lays no FIFO), so the marker reads through this too.
 */
export function utf8Text(path: string): string | undefined {
  let bytes: Buffer;
  try {
    if (!isFileSync(path)) return undefined;
    bytes = readFileSync(path);
  } catch {
    return undefined;
  }

  return isUtf8(bytes) ? bytes.toString("utf8") : undefined;
}

/** The refusal of a file Codex needs whole that cannot be read, `code` the reason: Codex stops before any turn on it. */
export function unreadable(named: string, code: string, cause?: unknown): Error {
  return new Error(
    `${named} cannot be read (${code}), which stops Codex before any turn, so no request is sent`,
    cause === undefined ? undefined : { cause },
  );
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

    throw unreadable(named, errorCode(error) ?? messageOf(error), error);
  }
  if (!isUtf8(bytes)) {
    throw new Error(
      `${named} is not UTF-8, which stops Codex before any turn, so no request is sent`,
    );
  }

  return bytes.toString("utf8");
}

/**
 * A path walked in `view` as the kernel walks it, or nothing where this host refuses the lookup (EACCES, EIO, kept
 * with the file system's code): Codex, reading as the same user inside the fence, records such a failure and walks
 * on for what this reads (a layer folder, a skill's files, a hooks file), so the place is none.
 */
export function walkedOrNothing(path: string, view: View): ResolvedPath | undefined {
  try {
    return resolvePath(path, view);
  } catch (error) {
    if (errorCode(error) !== undefined) return undefined;

    throw error;
  }
}
