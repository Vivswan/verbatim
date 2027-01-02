// A temp root: a directory under the OS temp directory, or under a parent the caller names, that goes on every
// path, and a staged path (a file or a directory) a write renames into place, which goes the same way until it is.
// Dispose removes it on the normal and thrown paths; a signal's default disposition unwinds nothing, so handlers for
// SIGINT, SIGTERM, SIGHUP, and exit are on while a root or a staged path is live or a writer registered, and the
// signal handler stops the writers, removes every live path, and re-raises the signal. SIGKILL cannot be caught, so a
// path is left behind under it.
import { mkdtempDisposableSync, readFileSync, rmSync, writeSync } from "node:fs";
import { rm } from "node:fs/promises";
import { constants, tmpdir } from "node:os";
import { join } from "node:path";
import { resolvedDirectory } from "./fs.ts";
import { errorCode } from "./paths.ts";

// The way out of a temp parent whose resolved name is no UTF-8, said by the refusal.
const TEMP_REMEDY = "set TMPDIR, or XDG_RUNTIME_DIR, to a directory whose resolved path is UTF-8";

// The signals the handler is on for while a root or a writer is live.
const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

// The file descriptor a root left behind is named on, written synchronously.
const STDERR = 2;

// The shell's status for a death by signal.
const SIGNAL_EXIT_BASE = 128;

// How long the writers get to end on SIGTERM before SIGKILL, an inner verbatim process's own bound inside it.
const STOP_MS = 500;

// How long the loop is held for another listener's turn on the re-raised signal.
const RERAISE_MS = 500;

// How often a stopped writer is looked for while the stop's bound runs.
const POLL_MS = 10;

// A write in flight when its writer was stopped lands after the first removal attempt, so removal tries again.

// How many tries a path's removal gets.
const REMOVAL_ATTEMPTS = 5;

// The pause between two tries, where rmSync's own retryDelay would sleep whole seconds on POSIX (node_file.cc).
const REMOVAL_PAUSE_MS = 20;

// The word the synchronous pauses wait on, which nothing notifies.
const SLEEPER = new Int32Array(new SharedArrayBuffer(4));

// The roots and staged paths on disk right now, each by the path it was made under.
const live = new Set<string>();

// The processes writing under the roots.
const writers = new Set<Writer>();

// The releases registered with the roots, each run before the roots go.
const releases = new Set<() => void>();

// Whether the signal and exit handlers are on.
let watching = false;

// Counts registrations, so a teardown scheduled before one stands down.
let epoch = 0;

/** A directory owned until disposed, under the OS temp directory or the parent its maker named; dispose, sync or async, removes it whole. */
export interface TempRoot extends Disposable, AsyncDisposable {
  /** The path the root was made under: its parent (the OS temp directory, or the one its maker named) as the kernel resolves it (resolvedDirectory), then the name mkdtemp chose. */
  readonly path: string;
}

/** A process that writes under a live root: a child process, execa's included. */
export interface Writer {
  readonly pid?: number | undefined;
  kill(signal: NodeJS.Signals): unknown;
}

/**
 * Whether a process is running: ESRCH alone says none has the pid, and a child of this process is reaped only when
 * the loop turns, so a dead one still answers kill(pid, 0) as a zombie, which /proc tells apart where it exists;
 * elsewhere, and under the is-running package, which asks kill(pid, 0) alone, a zombie reads as running.
 */
export function isRunning(pid: number | undefined): boolean {
  if (pid === undefined) return false;

  try {
    process.kill(pid, 0);
  } catch (error) {
    return errorCode(error) !== "ESRCH";
  }

  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");

    return stat[stat.lastIndexOf(")") + 2] !== "Z";
  } catch {
    return true;
  }
}

// Whether any process is left in the group `leader` led; the group's id stays reserved while one is.
function isGroupAlive(leader: number | undefined): boolean {
  if (leader === undefined) return false;

  try {
    process.kill(-leader, 0);

    return true;
  } catch (error) {
    return errorCode(error) !== "ESRCH";
  }
}

// Something to stop: a writer, signalled through its own kill, and whether it, or what it led, is still there.
interface Stop {
  signal(signal: NodeJS.Signals): void;
  alive(): boolean;
}

function stopOf(writer: Writer, alive: (pid: number | undefined) => boolean): Stop {
  return { signal: (signal) => void writer.kill(signal), alive: () => alive(writer.pid) };
}

// SIGTERM lets what is stopped end on its own terms (an inner verbatim process removes its roots and stops its
// writers), then SIGKILL ends what is left, the whole process group where the writer is one.
function escalate(stops: readonly Stop[]): void {
  for (const stop of stops) stop.signal("SIGTERM");
  const deadline = Date.now() + STOP_MS;
  while (Date.now() < deadline && stops.some((stop) => stop.alive())) {
    Atomics.wait(SLEEPER, 0, 0, POLL_MS);
  }
  for (const stop of stops) stop.signal("SIGKILL");
}

function stopWriters(): void {
  escalate([...writers].map((writer) => stopOf(writer, isRunning)));
  writers.clear();
}

function remove(path: string): void {
  for (let attempt = 1; ; attempt += 1) {
    try {
      rmSync(path, { recursive: true, force: true });

      return;
    } catch (error) {
      if (attempt === REMOVAL_ATTEMPTS) throw error;

      Atomics.wait(SLEEPER, 0, 0, REMOVAL_PAUSE_MS);
    }
  }
}

// Each release goes on its own too: one that fails is named on stderr and the root it served is removed as far as
// it goes, named in turn when it cannot be.
function runReleases(): void {
  for (const step of releases) {
    try {
      step();
    } catch (error) {
      writeSync(STDERR, `a temp root's release failed: ${String(error)}\n`);
    }
  }
  releases.clear();
}

// Each path goes on its own: one that will not (a tree a grandchild keeps writing, a directory nobody may write) is
// named on stderr, synchronously, and left, and the next still goes.
function cleanUp(): void {
  stopWriters();
  runReleases();
  for (const path of live) {
    try {
      remove(path);
      live.delete(path);
    } catch (error) {
      writeSync(STDERR, `temp root ${path} left behind: ${String(error)}\n`);
    }
  }
}

// The handler re-raises whatever else listens: a listener that acts only when alone (execa's around a subprocess)
// gets its turn, where each waiting on the other would swallow the signal; a persistent listener sees the signal
// twice and decides, PID 1 apart. A listener that calls process.exit first reaches the exit handler.
//
// Not signal-exit: its re-raise is process.kill(pid, signal), which PID 1 ignores, so the container's driver would
// outlive its SIGTERM. It also adds no exit listener, patching process.emit and process.reallyExit instead.
function onSignal(signal: NodeJS.Signals): void {
  unwatch();
  try {
    cleanUp();
  } finally {
    process.kill(process.pid, signal);
    // PID 1 (a container's driver) ignores a signal it has no handler for, so it exits with the signal's status.
    if (process.pid === 1) process.exit(SIGNAL_EXIT_BASE + constants.signals[signal]);
    // Another listener (a dependency's signal-exit, proper-lockfile's in a process that locked) caught the
    // re-raise, which now waits for a loop turn. A process with nothing else live would never take that turn, so
    // the timer holds the loop open for it. The listener decides, as above.
    setTimeout(() => {}, RERAISE_MS);
  }
}

function watch(): void {
  epoch += 1;
  if (watching) return;

  watching = true;
  for (const signal of SIGNALS) process.on(signal, onSignal);
  process.on("exit", cleanUp);
}

function unwatch(): void {
  watching = false;
  for (const signal of SIGNALS) process.off(signal, onSignal);
  process.off("exit", cleanUp);
}

// The handlers come off two loop turns after the last root or writer: removing the last listener drops a signal
// queued behind a synchronous section, and the second turn's poll sees it, where an immediate scheduled from a poll
// callback runs before any poll. A registration in between keeps them on. The process's JavaScript listeners are
// then as they were.
function settle(): void {
  if (live.size > 0 || writers.size > 0 || releases.size > 0) return;

  const seen = epoch;
  setImmediate(() =>
    setImmediate(() => {
      if (epoch === seen && live.size === 0 && writers.size === 0 && releases.size === 0) unwatch();
    }),
  );
}

/**
 * Stop what is left of the process group a command led once the command has ended, through the command's own kill
 * (execa's reaches the group after its leader exited): a descendant that outlived the command would write on,
 * forgotten with the command's writer. SIGTERM, the bound, then SIGKILL.
 */
export function stopGroup(command: Writer): void {
  escalate([stopOf(command, isGroupAlive)]);
}

/**
 * Register a step that frees what a run left under a live root that this process's user cannot remove (a mount a
 * daemon made as root), run once before the roots go: on dispose, or by the signal and exit handlers first, where
 * dispose then finds it done. A step that throws on dispose throws there; one that throws on a signal is named on
 * stderr and the root's removal goes on.
 */
export function rootRelease(step: () => void): Disposable {
  releases.add(step);
  watch();

  return {
    [Symbol.dispose]() {
      try {
        if (releases.delete(step)) step();
      } finally {
        settle();
      }
    },
  };
}

/** Register a process that writes under a live root, stopped before the roots go; dispose forgets it. */
export function rootWriter(writer: Writer): Disposable {
  writers.add(writer);
  watch();

  return {
    [Symbol.dispose]() {
      writers.delete(writer);
      settle();
    },
  };
}

/**
 * Own `path`, the file or directory a write stages beside its destination before renaming it into place, until
 * dispose, which removes whatever is still there: the destination, under its own name by then, is not. The path
 * stays as given, for the kernel to resolve: a canonical form is a string, and an ancestor's name with a byte
 * outside UTF-8 does not survive one.
 */
export function stagedPath(path: string): Disposable {
  live.add(path);
  watch();

  return {
    [Symbol.dispose]() {
      try {
        rmSync(path, { recursive: true, force: true });
      } finally {
        live.delete(path);
        settle();
      }
    },
  };
}

/**
 * Make a temp root whose name starts with `prefix` under `parent` as the kernel resolves it, for a path with a
 * length budget (a Unix socket's) that the OS temp directory would spend; the parent is resolved before the root
 * is made, so the root is owned the moment it exists.
 *
 * @throws {Error} the directory could not be made, or the parent resolves to a name outside UTF-8
 */
export function tempRootUnder(parent: string, prefix: string): TempRoot {
  // The parent as the kernel resolves it, so the root's path holds no link and no `..` for a consumer's join to
  // collapse; join over it, since under `/` itself a joined prefix spells with one slash, where a concatenated one
  // spelled `//` and a consumer's within() read the root as another directory.
  const directory = resolvedDirectory(parent, TEMP_REMEDY);
  // node's disposable maker: its remove is the sync dispose, over the path it keeps absolute. The signal and exit
  // handlers remove the root too (live), which no maker's dispose reaches, and the promise maker's remove comes only
  // with a directory of its own, so the async dispose removes through rm.
  const made = mkdtempDisposableSync(join(directory, prefix));
  const { path } = made;
  live.add(path);
  watch();

  return {
    path,
    [Symbol.dispose]() {
      made.remove();
      live.delete(path);
      settle();
    },
    async [Symbol.asyncDispose]() {
      await rm(path, { recursive: true, force: true });
      live.delete(path);
      settle();
    },
  };
}

/**
 * Make a temp root whose name starts with `prefix`, under the OS temp directory as the kernel resolves it.
 *
 * @throws {Error} the directory could not be made, or the OS temp directory resolves to a name outside UTF-8
 */
export function tempRoot(prefix: string): TempRoot {
  return tempRootUnder(tmpdir(), prefix);
}

/** Where `tempRoot` makes a root: the OS temp directory as the kernel resolves it, under which a root's path is its prefix and the name mkdtemp chose. */
export function tempParent(): string {
  return resolvedDirectory(tmpdir(), TEMP_REMEDY);
}

/** The OS temp directory as node reads it (TMPDIR, else TMP, else TEMP, else /tmp on POSIX, a trailing separator dropped): what a derived request fills the temp slot with; a harness that resolves it does so at its own site. */
export function osTempDir(): string {
  return tmpdir();
}

/**
 * The temp directory variable in its three spellings, and bun's own, every one at `path`: what a child process reads
 * its temp directory from. A bun-built binary extracts its native modules under BUN_TMPDIR before the platform's
 * temp directory (bun's resolver, tmpdir_path), so an inherited one would carry the scratch elsewhere.
 */
export function tempVariables(path: string): Record<string, string> {
  return { TMPDIR: path, TMP: path, TEMP: path, BUN_TMPDIR: path };
}
