// An environment variable set for the span of one call (a fetch pointed at a loopback registry, a launcher's search
// at a folder), put back however the call ends. And a folder variable, TMPDIR or the cache's XDG_CACHE_HOME, pointed
// at a scratch folder for one test's scope: the scope puts back only a value still its own, and the preload puts
// both back after every test.
import { mkdtempDisposableSync, readdirSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

// The launcher's value of each variable a scope points at a folder, captured before any scope exists.
const LAUNCHER = {
  TMPDIR: tmpdir(),
  XDG_CACHE_HOME: process.env.XDG_CACHE_HOME,
};

/** A variable a scope points at a folder of one test's own; the preload puts each back after every test. */
export type FolderVariable = keyof typeof LAUNCHER;

/** A fresh folder `variable` points at until the scope ends, by the kernel's spelling of its path. */
export interface FolderScope extends Disposable {
  readonly path: string;
}

/** TMPDIR pointed at a fresh folder under the run's own; `leftovers` is what the code under test left there, sorted. */
export interface TmpdirScope extends FolderScope {
  leftovers(): string[];
}

/** `name` set to `value`, or unset for undefined. */
function assign(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

/** The variable set to `value`, or unset for undefined, while `run` runs; put back after, however `run` ends. */
export async function withVariable<T>(
  name: string,
  value: string | undefined,
  run: () => Promise<T>,
): Promise<T> {
  const previous = process.env[name];
  assign(name, value);
  try {
    return await run();
  } finally {
    assign(name, previous);
  }
}

/** PATH with `dir` first. */
export function pathWith(dir: string): string {
  return [dir, process.env.PATH ?? ""].filter((entry) => entry !== "").join(delimiter);
}

/** `look` with `path` as the PATH, the launcher's restored after, whatever `look` does. */
export function onPath<T>(path: string, look: () => Promise<T>): Promise<T> {
  return withVariable("PATH", path, look);
}

/** Every folder variable back at the launcher's value: what each test starts from, whatever the test before it left. */
export function launcherFoldersBack(): void {
  for (const [name, value] of Object.entries(LAUNCHER)) assign(name, value);
}

// Not vi.stubEnv: its one restore, unstubAllEnvs, strips every stub, so a timed-out test's late restore would take the
// next test's; this scope puts back only a value still its own.
// A scope opened inside another on the same variable puts the launcher's value back, not the outer scope's.
/** `variable` pointed at a fresh folder under the run's temp directory until the scope ends, then the launcher's value back and the folder removed. */
export function folderScope(variable: FolderVariable, prefix: string): FolderScope {
  const scratch = mkdtempDisposableSync(join(LAUNCHER.TMPDIR, prefix));
  // The kernel's spelling, since the launcher's TMPDIR may sit behind a link and the code under test resolves what
  // it is handed: a consumer compares those resolved paths against this one.
  const path = realpathSync.native(scratch.path);
  process.env[variable] = path;

  return {
    path,
    [Symbol.dispose]: () => {
      // A scope whose test timed out disposes late, beside the next test's live scope; only the live one puts the launcher's value back.
      if (process.env[variable] === path) assign(variable, LAUNCHER[variable]);

      scratch[Symbol.dispose]();
    },
  };
}

/** TMPDIR pointed at a fresh folder until the scope ends, then the run's directory back and the folder removed. */
export function tmpdirScope(prefix: string): TmpdirScope {
  const folder = folderScope("TMPDIR", prefix);

  return { ...folder, leftovers: () => readdirSync(folder.path).sort() };
}
