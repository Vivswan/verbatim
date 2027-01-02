// Files as Codex reads them, over the placement's view: one that is absent is nothing, and any other failure to
// read it is raised, as Codex raises it.

import { isUtf8 } from "node:buffer";
import { messageOf } from "../../../shared/error.ts";
import { errorCode, isMissing } from "../../../shared/paths.ts";
import { FRESH, readFileAt, statOf, type View } from "../../contract/placement/view.ts";

// Absent, or a directory where a file is read: Codex lists no skill for a SKILL.md that is a directory.
const ABSENT_CODES: ReadonlySet<string> = new Set(["ENOENT", "ENOTDIR", "EISDIR"]);

export function isAbsent(error: unknown): boolean {
  const code = errorCode(error);

  return code !== undefined && ABSENT_CODES.has(code);
}

// A file that is not there is nothing; any other failure to read it is raised, as Codex raises it.
export function fileBytes(view: View, path: string): Buffer | undefined {
  try {
    return readFileAt(view, path);
  } catch (error) {
    if (isAbsent(error)) return undefined;

    throw error;
  }
}

export function fileText(view: View, path: string): string | undefined {
  return fileBytes(view, path)?.toString("utf8");
}

/**
 * A file's text where a regular file this user can read stands at `path` of `view` and its bytes are UTF-8; nothing
 * otherwise, as the skills loader and the hooks discovery pass any other file over (a FIFO, an unreadable file, a
 * lookup this host refuses, bytes not UTF-8). `read_marker` reads whatever stands by `read_to_string`, and a laid
 * home carries a regular marker alone (placement.ts lays no FIFO), so the marker reads through this too.
 */
export function utf8Text(view: View, path: string): string | undefined {
  let bytes: Buffer;
  try {
    const entry = statOf(view, path);
    if (entry === FRESH || !entry.stats.isFile()) return undefined;
    bytes = readFileAt(view, path);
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
 * strict UTF-8 read) at `path` of `view`: nothing where `absent` says the error is an absence (a missing path alone
 * by default); any other failure to read it, a directory at the path included, and bytes that are not UTF-8 are
 * raised under `named`, since Codex stops before any turn on them.
 *
 * @throws {Error} the file cannot be read for a reason that is no absence, or its bytes are not UTF-8
 */
export function strictText(
  view: View,
  path: string,
  named: string,
  absent: (error: unknown) => boolean = isMissing,
): string | undefined {
  let bytes: Buffer;
  try {
    bytes = readFileAt(view, path);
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
