// What a reader knows of a path without asking this host: how two paths relate (`within`, `rebased`, the ancestors
// of one, the component a sibling replaces), what marks a repository root by name, and what the kernel's errno says
// when a lookup failed (absence is ENOENT alone: a parent that is a file, a permission refused, or any other failure
// is not a missing path and never reads as one, so a broken store never passes as an unwritten session). Nothing here
// touches the file system, so a module that reads this host through one view alone (src/harnesses/contract/
// placement/view.ts) imports this freely, where src/shared/fs.ts, which reads this host by path, is banned to it.
import { format, join, parse, relative, resolve, sep } from "node:path";
import { up } from "empathic/walk";

// What parse reads as the base of a path that names no entry of its own: nothing, or a dot segment.
const NO_NAME = new Set(["", ".", ".."]);

/** What marks a repository root: an entry by name, a directory alone where `directory` is set (a `.git` entry may be a linked worktree's file). */
export interface RepositoryMarker {
  readonly name: string;
  readonly directory?: boolean;
}

/** The `.git` entry, a directory or a linked worktree's file. */
export const GIT_MARKER: RepositoryMarker = { name: ".git" };

/** The errno code the runtime put on a failed call, or nothing: a refusal of the program's own carries none. */
export function errorCode(error: unknown): string | undefined {
  const code = error instanceof Error && "code" in error ? error.code : undefined;

  return typeof code === "string" ? code : undefined;
}

/** Whether an error says the path is not there, and nothing else. */
export function isMissing(error: unknown): boolean {
  return errorCode(error) === "ENOENT";
}

// The errors that say a path reaches nothing through its links: no target, a file where a directory was needed, a
// loop of links.
const UNREACHED: ReadonlySet<string> = new Set(["ENOENT", "ENOTDIR", "ELOOP"]);

/** Whether an error says a path reaches nothing through its links: no target (ENOENT), a file on the way (ENOTDIR), or a loop of links (ELOOP). */
export function isUnreached(error: unknown): boolean {
  return UNREACHED.has(errorCode(error) ?? "");
}

/** Whether an error says a name on the path is a file, not a directory (ENOTDIR), so nothing stands under it. */
export function isUnderFile(error: unknown): boolean {
  return errorCode(error) === "ENOTDIR";
}

/** Whether the kernel refused a lookup (EACCES, EPERM): a directory the process may not search, which a harness reads nothing from and goes on. */
export function isDenied(error: unknown): boolean {
  const code = errorCode(error);

  return code === "EACCES" || code === "EPERM";
}

/** True when `path` is `ancestor` or sits under it; the root is the ancestor of every absolute path. */
export function within(ancestor: string, path: string): boolean {
  if (ancestor === sep) return path.startsWith(sep);

  return path === ancestor || path.startsWith(ancestor + sep);
}

/** `path` rebased from `from` onto `to`: the same path under `to` for one `from` holds, and any other path as it is. */
export function rebased(path: string, from: string, to: string): string {
  return within(from, path) ? join(to, relative(from, path)) : path;
}

/**
 * Every directory from `start` upward, nearest first, through `stop`, the file system's root when none is given.
 *
 * @throws {Error} `stop` is neither `start` nor one of its ancestors, where the walk would pass it and run to the root
 */
export function ancestorDirectories(start: string, stop?: string): string[] {
  const from = resolve(start);
  if (stop === undefined) return up(from);

  const end = resolve(stop);
  if (!within(end, from)) throw new Error(`${stop} is not ${start} or a directory above it`);

  return up(from, { last: end });
}

/**
 * Whether `path` ends in a component a sibling can replace: a name, not `.`, `..`, or a trailing separator (`/`, or
 * the platform's own). What comes before it is the kernel's to walk.
 */
export function hasLastComponent(path: string): boolean {
  const end = path.at(-1);

  return !NO_NAME.has(parse(path).base) && end !== "/" && end !== sep;
}

/**
 * The path of `name` beside `path`: `path` as spelled, its last component replaced, so the kernel reaches one
 * directory for both. parse and format keep the directory as spelled, so a `..` after a linked directory is walked
 * by the kernel and a name outside UTF-8 kept, where join would collapse the `..` lexically into another directory.
 * `path` has a last component (hasLastComponent); a caller refuses one without before calling.
 */
export function beside(path: string, name: string): string {
  return format({ ...parse(path), base: name });
}

/** `text` with its ASCII letters lowered and no other letter touched, as git's case folding of a path reads it (tolower, strncasecmp). */
export function asciiFolded(text: string): string {
  return text.replace(/[A-Z]+/g, (upper) => upper.toLowerCase());
}
