// The runtime the package ships for, and a child process a test drives under it: a reader on a FIFO, as one waiting
// on `--out`, a write of a path ended by SIGTERM while in flight, both halves of its handshake here, and a line on
// stderr for a child still there as its case's cap nears, which the preload turns on for every spawn of the run.
//
// The line is a measurement beside bun's "killed N dangling process", which names nothing. It is one reading, taken
// while the child's exit has not reached this process:
//   R, S or D       live when read; the line adds its thread count, its descriptors by kind (socket, pipe, file,
//                   anon inode) and its children, each with its state and command
//   Z (exit N)      exited, unreaped when read
//   no /proc entry  exited and reaped
// A live state says the child had not ended; the other two say it had, its exit not yet observed here. A listed
// child's state reads the same way, of that child. Off Linux there is no /proc to read, and the line carries no
// state.
//
// A synchronous spawn's child gets no line: the thread is blocked until it ends, so no timer runs.
//
// The case also keeps the children it spawned until they exit, so a test waiting on a reply one of them lost can end
// that child's tree by the handle it holds, never by a name.
import type { TestTask } from "bun:test";
import { AsyncLocalStorage } from "node:async_hooks";
import { existsSync, readdirSync, readFileSync, readlinkSync, statSync, writeSync } from "node:fs";
import { basename, dirname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { Subprocess } from "bun";
import { TimeoutError, withTimeout } from "es-toolkit";
import { errorCode } from "../../../src/shared/paths.ts";
import { CHILD_CAP } from "./constants.ts";

/** The runtime the package ships for, package.json's one engine: the `node` on PATH, which CI pins to the engines floor. */
export const SHIPPED_RUNTIME = "node";

// What fifoReader's node child runs: the FIFO at its argument piped to its stdout.
const FIFO_READER = `
  import { createReadStream } from "node:fs";
  createReadStream(process.argv[1]).pipe(process.stdout);
`;

/** The child's half of interruptedWrite's handshake, spliced into its script where the write is in flight. */
export const READY_THEN_HOLD = `
  process.stdout.write("ready\\n");
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);
`;

/** What the line on a child still there as its cap nears opens with. */
export const CHILD_LINE = "child near its cap:";

/** Whether /proc is there to read a process's state from: Linux. */
export const PROCFS = process.platform === "linux";

/** Whether this kernel lists a thread's children under /proc (CONFIG_PROC_CHILDREN); without it a tree reads as its root alone. */
export const PROC_CHILDREN = existsSync(`/proc/self/task/${process.pid}/children`);

// The file descriptor the line lands on, written synchronously so it stands before bun's report of the timeout.
const STDERR = 2;

// The part of a cap left when a child still there is named: room for a late timer on a loaded runner, at every cap.
const MARGIN_OF_CAP = 0.1;

// The waitpid-shaped exit status, proc(5)'s field 52, as an index into the fields after the command's parenthesis.
const EXIT_STATUS_FIELD = 49;

// The low bits of a waitpid status: the signal that ended the process, none for an exit.
const SIGNAL_BITS = 0x7f;

// Where an exit's code sits in a waitpid status, above the signal bits.
const EXIT_CODE_SHIFT = 8;

// How many characters of the command the line carries, once its whitespace runs are folded to one space each.
const COMMAND_CHARS = 120;

// The descriptor kinds in the order the line counts them.
const DESCRIPTOR_KINDS: readonly DescriptorKind[] = ["socket", "pipe", "file", "anon"];

// How /proc links an anonymous inode, which stats with no type bit.
const ANON_LINK = "anon_inode:";

// A state procState reads for a process still there: running, sleeping, or in an uninterruptible wait.
const LIVE = /^[RSD]\b/;

// How often a process ended by endTree is read until it has left the live states.
const END_POLL_MS = 10;

// The case under way in the current async context, so a spawn under a concurrent case reads its own case's cap.
const CASE = new AsyncLocalStorage<RunningCase>();

/** What a write ended by SIGTERM left: read when the child reported ready, and again once it had ended. */
export interface InterruptedWrite {
  /** The child's first line on stdout, "ready" once its write is in flight. */
  readonly ready: string;

  /** The destination's directory at ready: the destination and, staged, the sibling beside it. */
  readonly besideAtReady: readonly string[];

  /** How the child ended: its signal, and what it wrote on stderr. */
  readonly ended: readonly [signal: Subprocess["signalCode"], stderr: string];

  /** The destination's directory once the child ended. */
  readonly beside: readonly string[];

  /** The destination's content once the child ended. */
  readonly content: string;
}

// A case under way: its name as bun spells it (file, blocks, name), when a line for its children is due, never
// for a case with no cap, and the children it spawned that have not exited.
interface RunningCase {
  readonly name: string;
  readonly lineAt: number;
  readonly children: Set<Subprocess>;
}

// Bun.spawn's two call shapes, read for the command alone: the array first, or inside the options object.
type SpawnCall =
  [cmd: readonly string[], options?: object] | [options: { readonly cmd: readonly string[] }];

// What a descriptor's target is, by its kind in /proc: a socket; a pipe, anonymous or a FIFO; an anonymous inode
// (an epoll set, an eventfd, a pidfd); else a file, a regular one, a directory or a device.
type DescriptorKind = "socket" | "pipe" | "file" | "anon";

// The child's ready line, read to its newline: a chunk may carry part of it.
async function readyLine(stdout: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stdout.getReader();
  const decoder = new TextDecoder();
  let text = "";
  while (!text.includes("\n")) {
    const { value, done } = await reader.read();
    if (done) return text;

    text += decoder.decode(value, { stream: true });
  }

  return text;
}

/** A FIFO made at `path` and a node child reading it to its stdout until the writer closes it. */
export function fifoReader(path: string): Subprocess<"ignore", "pipe", "pipe"> {
  const made = Bun.spawnSync(["mkfifo", path]);
  if (made.exitCode !== 0) throw new Error(made.stderr.toString());

  return Bun.spawn([SHIPPED_RUNTIME, "--input-type=module", "-e", FIFO_READER, path], {
    stdout: "pipe",
    stderr: "pipe",
  });
}

/**
 * Runs `script` under node with `path` as its argument, a write of `path` that reports ready on stdout once the
 * write is in flight and then pauses, and ends it by SIGTERM in that pause.
 */
export async function interruptedWrite(script: string, path: string): Promise<InterruptedWrite> {
  await using child = Bun.spawn([SHIPPED_RUNTIME, "--input-type=module", "-e", script, path], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const ready = await readyLine(child.stdout);
  const besideAtReady = readdirSync(dirname(path));

  child.kill("SIGTERM");
  await child.exited;

  return {
    ready,
    besideAtReady,
    ended: [child.signalCode, await new Response(child.stderr).text()],
    beside: readdirSync(dirname(path)),
    content: readFileSync(path, "utf8"),
  };
}

// The kernel function a process waits in, as /proc/<pid>/wchan names it; "0" is a running process, or a kernel that
// names none.
function waitChannel(pid: number): string | undefined {
  try {
    const name = readFileSync(`/proc/${pid}/wchan`, "utf8").trim();

    return name === "" || name === "0" ? undefined : name;
  } catch {
    return undefined;
  }
}

/**
 * What /proc says of `pid`: R, S or D with the kernel function it waits in, Z with the exit code or the signal that
 * ended it, or the entry gone, which is a process exited and reaped; off Linux, that there is no /proc to read.
 */
export function procState(pid: number): string {
  if (!PROCFS) return "state unread (no /proc on this platform)";

  let stat: string;
  try {
    stat = readFileSync(`/proc/${pid}/stat`, "utf8");
  } catch {
    return "gone from /proc (exited and reaped)";
  }

  const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  const state = fields[0] ?? "?";
  if (state === "Z") {
    const status = Number(fields[EXIT_STATUS_FIELD]);
    const signal = status & SIGNAL_BITS;

    return signal === 0 ? `Z (exit ${status >> EXIT_CODE_SHIFT})` : `Z (signal ${signal})`;
  }

  const channel = waitChannel(pid);

  return channel === undefined ? state : `${state} (${channel})`;
}

// The readers below are the repository's own: the one procfs library kept up classifies a named FIFO as a file and
// reads neither a thread's children nor a zombie's exit code, the readings this line exists to give.

// The thread ids of `pid`, as /proc lists its tasks; none for a process gone.
function threadIds(pid: number): string[] {
  try {
    return readdirSync(`/proc/${pid}/task`);
  } catch {
    return [];
  }
}

// The kind of descriptor `fd` of `pid`: the link text names an anonymous inode, and the stat through the link tells
// a socket and a pipe apart; nothing for a descriptor closed between the listing and this read.
function descriptorKind(pid: number, fd: string): DescriptorKind | undefined {
  const entry = `/proc/${pid}/fd/${fd}`;
  try {
    if (readlinkSync(entry).startsWith(ANON_LINK)) return "anon";

    const stat = statSync(entry);
    if (stat.isSocket()) return "socket";

    return stat.isFIFO() ? "pipe" : "file";
  } catch {
    return undefined;
  }
}

// The descriptors of `pid` counted by kind, `fds 10 (socket 6, pipe 0, file 1, anon 3)`: zeros for an empty
// listing, unread for one /proc will not give.
function descriptorCounts(pid: number): string {
  let names: string[];
  try {
    names = readdirSync(`/proc/${pid}/fd`);
  } catch {
    return "fds unread";
  }

  const counts: Record<DescriptorKind, number> = { socket: 0, pipe: 0, file: 0, anon: 0 };
  let counted = 0;
  for (const fd of names) {
    const kind = descriptorKind(pid, fd);
    if (kind === undefined) continue;

    counts[kind] += 1;
    counted += 1;
  }

  return `fds ${counted} (${DESCRIPTOR_KINDS.map((kind) => `${kind} ${counts[kind]}`).join(", ")})`;
}

// The children of `pid` across `threads`, as the kernel lists them; nothing where it lists none for any thread
// (a kernel without CONFIG_PROC_CHILDREN), which is not the same as no child.
function childPids(pid: number, threads: readonly string[]): number[] | undefined {
  const listings = threads.map((task) => {
    try {
      return readFileSync(`/proc/${pid}/task/${task}/children`, "utf8");
    } catch {
      return undefined;
    }
  });
  if (listings.every((listing) => listing === undefined)) return undefined;

  return listings.flatMap((listing) =>
    (listing ?? "")
      .trim()
      .split(/\s+/)
      .filter((word) => word !== "")
      .map(Number),
  );
}

// The name of the command `pid` runs: the last part of its cmdline's first word, else the kernel's comm (a thread's
// name where the program set one), which a zombie keeps once its cmdline reads empty; "?" where /proc has neither.
function commandName(pid: number): string {
  try {
    const [first = ""] = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0");
    if (first !== "") return basename(first);

    const comm = readFileSync(`/proc/${pid}/comm`, "utf8").trim();

    return comm === "" ? "?" : comm;
  } catch {
    return "?";
  }
}

// The children of `pid` across `threads` as the line lists them: none, unread, or each with its state and command.
function childrenListing(pid: number, threads: readonly string[]): string {
  const pids = childPids(pid, threads);
  if (pids === undefined) return "children unread";
  if (pids.length === 0) return "children none";

  return `children [${pids.map((child) => `${child} ${procState(child)} ${commandName(child)}`).join(", ")}]`;
}

// What the line reads of `pid`: its state (procState) and, while it is live, its thread count, its descriptors by
// kind and its children; a process exited or reaped, or a platform without /proc, gives the state alone.
function procReading(pid: number): string {
  const state = procState(pid);
  if (!LIVE.test(state)) return state;

  const threads = threadIds(pid);

  return [
    state,
    `threads ${threads.length}`,
    descriptorCounts(pid),
    childrenListing(pid, threads),
  ].join(", ");
}

// When the line for a child spawned at `spawnedAt` is due, and what the child is under: the case in this async
// context, or the helper's own cap from the spawn for a spawn outside any case.
function lineDue(spawnedAt: number): { readonly at: number; readonly under: string } {
  const running = CASE.getStore();
  if (running === undefined) {
    return {
      at: spawnedAt + CHILD_CAP * (1 - MARGIN_OF_CAP),
      under: "no case (a hook or the module's top level)",
    };
  }

  return { at: running.lineAt, under: JSON.stringify(running.name) };
}

// Arms the line for `child` at its due instant, and disarms it when the child's exit reaches this process.
function hold(child: Subprocess, command: readonly string[]): void {
  const spawnedAt = Date.now();
  const { at, under } = lineDue(spawnedAt);
  if (at === Number.POSITIVE_INFINITY) return;

  const words = command.join(" ").replace(/\s+/g, " ").slice(0, COMMAND_CHARS);
  const timer = setTimeout(
    () => {
      const seconds = ((Date.now() - spawnedAt) / 1000).toFixed(1);
      const reading = procReading(child.pid);
      writeSync(
        STDERR,
        `${CHILD_LINE} pid ${child.pid} ${reading} after ${seconds} s, under ${under}, command ${words}\n`,
      );
    },
    Math.max(0, at - spawnedAt),
  );
  // An armed line never holds the process open past its last test.
  timer.unref();
  const disarm = (): void => clearTimeout(timer);
  child.exited.then(disarm, disarm);
}

// Keeps `child` among the running case's children until it exits; a spawn outside any case is kept nowhere.
function remember(child: Subprocess): void {
  const running = CASE.getStore();
  if (running === undefined) return;

  running.children.add(child);
  const forget = (): void => {
    running.children.delete(child);
  };
  child.exited.then(forget, forget);
}

/** The children spawned under the case under way that have not exited, in spawn order; none outside a case. */
export function liveChildren(): Subprocess[] {
  return [...(CASE.getStore()?.children ?? [])];
}

// The pids /proc lists under `pid` at any depth, each parent before its children; none where /proc lists none.
function descendants(pid: number): number[] {
  const found: number[] = [];
  // A queue walked as it grows: the iterator reads the length at each step.
  const pending = [pid];
  for (const parent of pending) {
    const children = childPids(parent, threadIds(parent)) ?? [];
    found.push(...children);
    pending.push(...children);
  }

  return found;
}

// Ends `pid` by SIGKILL; one gone since it was listed is ended all the same.
function endPid(pid: number): void {
  try {
    process.kill(pid, "SIGKILL");
  } catch (error) {
    if (errorCode(error) !== "ESRCH") throw error;
  }
}

// Resolves once `pid` has left the live states, exited and reaped or not yet; refuses one still live at `deadline`.
async function untilEnded(pid: number, deadline: number): Promise<void> {
  for (let state = procState(pid); LIVE.test(state); state = procState(pid)) {
    if (Date.now() >= deadline)
      throw new Error(`pid ${pid} is still ${state} at the deadline after SIGKILL`);
    await sleep(END_POLL_MS);
  }
}

/**
 * Ends `child` and every process /proc lists under it by SIGKILL, all listed before any is ended so none is orphaned
 * alive, and resolves once the child has exited and each descendant has left the live states, by `deadline` (a time
 * in ms since the epoch, one across every child a case ends). Returns the pids ended, the child's first; off Linux,
 * where /proc lists no descendants, the child's alone.
 *
 * @throws {Error} the child or a descendant still there at the deadline, by its pid: an uninterruptible wait outlasts SIGKILL
 */
export async function endTree(child: Subprocess, deadline: number): Promise<number[]> {
  const below = descendants(child.pid);
  child.kill("SIGKILL");
  for (const pid of below) endPid(pid);
  try {
    await withTimeout(() => child.exited, Math.max(0, deadline - Date.now()));
  } catch (error) {
    if (!(error instanceof TimeoutError)) throw error;
    throw new Error(`pid ${child.pid} has not exited at the deadline after SIGKILL`, {
      cause: error,
    });
  }
  for (const pid of below) await untilEnded(pid, deadline);

  return [child.pid, ...below];
}

// The command as Bun.spawn was given it, under either call shape.
function commandOf(call: SpawnCall): readonly string[] {
  const [first] = call;

  return "cmd" in first ? first.cmd : first;
}

/**
 * From here on, every child this process spawns, through Bun.spawn or through node's child_process and execa over
 * it, is kept by the case under way until it exits and named on stderr when it is still there as the case's cap nears.
 */
export function nameChildrenAtCap(): void {
  const spawn = Bun.spawn;
  const host: { spawn: typeof Bun.spawn } = Bun;
  host.spawn = ((...call: SpawnCall): Subprocess => {
    const child: Subprocess = Reflect.apply(spawn, Bun, call);
    remember(child);
    hold(child, commandOf(call));

    return child;
  }) as typeof Bun.spawn;
}

/** `run`, the body of `task`, in an async context that carries the task's cap, so a child spawned under it is held to that cap. */
export function underCase<T>(
  task: Pick<TestTask, "fullName" | "timeout">,
  run: () => Promise<T>,
): Promise<T> {
  const lineAt =
    task.timeout > 0 ? Date.now() + task.timeout * (1 - MARGIN_OF_CAP) : Number.POSITIVE_INFINITY;

  return CASE.run({ name: task.fullName, lineAt, children: new Set() }, run);
}
