// What absence is on the file system: ENOENT alone. A parent that is a file, a permission refused, or any other
// failure is not a missing path and never reads as one, so a broken store never passes as an unwritten session.
import { statSync } from "node:fs";

/** Whether an error says the path is not there, and nothing else. */
export function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

/**
 * Whether a file or directory is there.
 *
 * @throws {Error} the lookup failed for any reason but absence
 */
export function isPresent(path: string): boolean {
  try {
    statSync(path);

    return true;
  } catch (error) {
    if (isMissing(error)) return false;

    throw error;
  }
}
