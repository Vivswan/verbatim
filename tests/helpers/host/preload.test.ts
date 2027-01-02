// The preload is what refuses a run that skipped the launcher or got a broken one: a bare `bun test`, a temp
// directory outside the scratch HOME, a tier the launcher did not name, a harness within the unit tier's reach.
// Every real run passes all four, so only a run arranged to trip each shows the refusal still fires and says why.
// It is also what names a child still there as its case's cap nears, which only a case arranged to outlive a short
// cap shows: the line stands before bun's report of the timeout, and a child that exited gets none.
import { expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runCollectedSync } from "../../../src/sandbox/process/util.ts";
import { isRunning } from "../../../src/shared/temp.ts";
import { CHILD_LINE, PROCFS, procState, SHIPPED_RUNTIME } from "./child.ts";
import { CAP_SCALE, CLI_CAP, SCALE_VARIABLE, scaled } from "./constants.ts";
import { pathWith } from "./env.ts";

setDefaultTimeout(CLI_CAP);

// The preload under test.
const PRELOAD = resolve(import.meta.dir, "preload.ts");

// The cap module a held run's file sets its cap from.
const CONSTANTS = resolve(import.meta.dir, "constants.ts");

// The harness the reach case plants on PATH.
const PLANTED_HARNESS = "codex";

// What the planted harness prints: the version line codex's `binary` parses.
const PLANTED_SCRIPT = "#!/bin/sh\necho codex-cli 0.0.0\n";

// The scale a held run's caps shrink under, a tenth of this run's, so its one case times out well inside this file's cap.
const HELD_SCALE = String(CAP_SCALE / 10);

// How long the TERM sent to the parent holder's shell has to reach its child through the trap: well under what is
// left of the child's own timer, so a shell that forwarded nothing reads here as a child still running.
const TRAP_CAP = scaled(2_000);

// A node child that exits at once.
const EXITING = "";

// The case of a held run that outlives the cap, as bun spells its name under the file the run plants.
const HELD_CASE = "held past the cap";

// The case of a held run beside the held one, under a longer cap, whose child it ends in time.
const LONGER_CASE = "under a longer cap beside it";

// The word the bare holder spawned through node's child_process ends its command with.
const DIRECT_ROUTE = "node:child_process";

// The word the bare holder spawned through Bun.spawn ends its command with.
const BUN_ROUTE = "Bun.spawn";

// The word the holder that opened the FIFO before becoming node, through node's child_process, ends its command with.
const FIFO_HOLDER = "node:child_process+fifo";

// The word the shell whose child holds, through Bun.spawn, ends its command with.
const PARENT_HOLDER = "Bun.spawn+child";

// Every holder's word, in the order the lines sort to.
const HOLDERS = [BUN_ROUTE, PARENT_HOLDER, DIRECT_ROUTE, FIFO_HOLDER].toSorted();

// The FIFO the held run makes in its own directory, a name short enough to keep its holder's command whole under the
// line's cut, its word last.
const HELD_FIFO = "held.fifo";

// The FIFO holder's shell: the FIFO open read-write on a descriptor, then the runtime in the shell's place; every
// value comes in as an argument, none spliced into the script.
const FIFO_SCRIPT = 'exec 3<>"$1"; exec "$2" -e "$3" "$4"';

// The parent holder's shell: the runtime as its child, TERM forwarded so the child ends with the shell, and a wait,
// so no shell runs the child in its own place.
const PARENT_SCRIPT = 'trap \'kill $!\' TERM; "$1" -e "$2" "$3" & wait';

// Whether this kernel lists a thread's children under /proc (CONFIG_PROC_CHILDREN); without it the line reads unread.
const PROC_CHILDREN = existsSync(`/proc/self/task/${process.pid}/children`);

// The holding script as the line shows it, its timer's length the held run's own.
const HOLDING_PATTERN = "setTimeout\\(\\(\\) => \\{\\}, \\d+\\)";

// Each holder's command whole, as the line shows it, built from what the held run spawns with and ending in the
// holder's word; a command that lost its executable or its script matches none.
const COMMANDS: readonly string[] = [
  `${SHIPPED_RUNTIME} -e ${HOLDING_PATTERN} ${RegExp.escape(DIRECT_ROUTE)}`,
  `${SHIPPED_RUNTIME} -e ${HOLDING_PATTERN} ${RegExp.escape(BUN_ROUTE)}`,
  `sh -c ${RegExp.escape(FIFO_SCRIPT)} sh ${RegExp.escape(HELD_FIFO)} ${SHIPPED_RUNTIME} ${HOLDING_PATTERN} ${RegExp.escape(FIFO_HOLDER)}`,
  `sh -c ${RegExp.escape(PARENT_SCRIPT)} sh ${SHIPPED_RUNTIME} ${HOLDING_PATTERN} ${RegExp.escape(PARENT_HOLDER)}`,
];

// A holder's line whole: its pid, a live state with the kernel function it waits in where /proc names one, its
// threads, its descriptors with the pipe count, its children, the held case, and its command, read whole.
const HELD_LINE = new RegExp(
  [
    `^${CHILD_LINE} pid (\\d+) [RSD](?: \\([\\w.]+\\))?, threads \\d+, `,
    "fds \\d+ \\(socket \\d+, pipe (\\d+), file \\d+, anon \\d+\\), children (none|unread|\\[[^\\]]+\\]) ",
    `after \\d+\\.\\d s, under "tests/planted[.]test[.]ts > ${HELD_CASE}", command (.+)$`,
  ].join(""),
);

// The parent holder's child as its line lists it where the kernel lists children: the pid, a live state, the runtime.
const LISTED_CHILD = new RegExp(`^\\[(\\d+) [RSD](?: \\([\\w.]+\\))? ${SHIPPED_RUNTIME}\\]$`);

// The pause between two readings of an unreaped child.
const POLL_MS = 10;

// The file of a held run: a case holding four children past its cap beside two that exit, and a longer-capped
// case. Each holder's command ends in its word: the bare holder through each spawn route, the holder that opened
// the FIFO before becoming node, and the shell whose child holds.
const HELD_TEST = `import { setDefaultTimeout, test } from "bun:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { CHILD_CAP } from ${JSON.stringify(CONSTANTS)};

setDefaultTimeout(CHILD_CAP);

// A holder's timer runs twice the cap, so it ends on its own at any scale.
const HOLDING = \`setTimeout(() => {}, \${2 * CHILD_CAP})\`;

// The FIFO one holder opens, made in this run's own directory.
Bun.spawnSync(["mkfifo", ${JSON.stringify(HELD_FIFO)}]);

// A direct holder inherits no stderr, so the run's end never waits on it.
test.concurrent(${JSON.stringify(HELD_CASE)}, async () => {
  spawn(${JSON.stringify(SHIPPED_RUNTIME)}, ["-e", HOLDING, ${JSON.stringify(DIRECT_ROUTE)}]);
  Bun.spawn([${JSON.stringify(SHIPPED_RUNTIME)}, "-e", HOLDING, ${JSON.stringify(BUN_ROUTE)}], { stderr: "ignore" });
  spawn("sh", ["-c", ${JSON.stringify(FIFO_SCRIPT)}, "sh", ${JSON.stringify(HELD_FIFO)}, ${JSON.stringify(SHIPPED_RUNTIME)}, HOLDING, ${JSON.stringify(FIFO_HOLDER)}]);
  Bun.spawn(["sh", "-c", ${JSON.stringify(PARENT_SCRIPT)}, "sh", ${JSON.stringify(SHIPPED_RUNTIME)}, HOLDING, ${JSON.stringify(PARENT_HOLDER)}], { stderr: "ignore" });
  await once(spawn(${JSON.stringify(SHIPPED_RUNTIME)}, ["-e", ${JSON.stringify(EXITING)}]), "exit");
  await Bun.spawn([${JSON.stringify(SHIPPED_RUNTIME)}, "-e", ${JSON.stringify(EXITING)}]).exited;
  await new Promise(() => {});
});

test.concurrent(${JSON.stringify(LONGER_CASE)}, async () => {
  const child = Bun.spawn([${JSON.stringify(SHIPPED_RUNTIME)}, "-e", HOLDING], { stderr: "ignore" });
  await Bun.sleep(CHILD_CAP);
  child.kill();
  await child.exited;
}, 3 * CHILD_CAP);
`;

type Env = Readonly<Record<string, string | undefined>>;

// What a bare run under the preload ends with: its exit code, its stderr, and whether its one test's body ran.
interface BareRun {
  readonly code: number;
  readonly stderr: string;
  readonly ran: boolean;
}

// A holder as its line reads: its pid, its pipe count, its children field and its word; a line off the shape
// stands as itself in every text field, so the failure shows the line.
interface Holder {
  readonly pid: string;
  readonly pipes: number;
  readonly children: string;
  readonly word: string;
}

// After Env, whose shape its type names: each refusal as the variables that trip it, laid over a sound
// environment, and the words it must say.
const REFUSALS: readonly [string, (root: string) => Env, (root: string) => string][] = [
  [
    "a run without the launcher's mark",
    () => ({ VERBATIM_TEST_LAUNCHER: undefined }),
    () => "tests run only through `bun run test`",
  ],
  [
    "a temp directory outside HOME",
    (root) => ({ TMPDIR: root, TMP: root, TEMP: root }),
    () => "must point the temp directory inside HOME",
  ],
  [
    "a tier the launcher did not name",
    () => ({ VERBATIM_TEST_TIER: "nope" }),
    () => "must name the tier as unit or release",
  ],
  [
    "a harness within the unit tier's reach",
    (root) => ({ PATH: pathWith(join(root, "bin")) }),
    (root) => `the unit tier can reach ${PLANTED_HARNESS}: ${join(root, "bin", PLANTED_HARNESS)}`,
  ],
];

// The one test a bare run holds: it leaves a marker where it ran, so a refusal shows as the marker's absence.
function markingTest(marker: string): string {
  return `import { test } from "bun:test";
import { writeFileSync } from "node:fs";

test("marks that it ran", () => {
  writeFileSync(${JSON.stringify(marker)}, "ran\\n");
});
`;
}

// HOME under the root with the temp directory inside it, the unit tier, the mark, and this run's own PATH, which
// the launcher confined already.
function soundEnv(root: string): Env {
  const home = join(root, "home");
  const tmp = join(home, "tmp");
  mkdirSync(tmp, { recursive: true });

  return {
    ...process.env,
    HOME: home,
    TMPDIR: tmp,
    TMP: tmp,
    TEMP: tmp,
    VERBATIM_TEST_LAUNCHER: "1",
    VERBATIM_TEST_TIER: "unit",
  };
}

// The empty bunfig.toml in the child's cwd is the one bun reads, whatever its search of the ancestors, so the only
// preload is the command line's. The file under test is the marking one unless `source` names another.
function bareRun(root: string, overrides: Env, source = markingTest): BareRun {
  const work = join(root, "work");
  const marker = join(root, "ran");
  mkdirSync(join(work, "tests"), { recursive: true });
  writeFileSync(join(work, "bunfig.toml"), "");
  writeFileSync(join(work, "tests", "planted.test.ts"), source(marker));
  mkdirSync(join(root, "bin"));
  writeFileSync(join(root, "bin", PLANTED_HARNESS), PLANTED_SCRIPT, { mode: 0o755 });

  const run = runCollectedSync([process.execPath, "test", "--preload", PRELOAD], {
    cwd: work,
    env: { ...soundEnv(root), ...overrides },
  });

  return { code: run.code, stderr: run.stderr, ran: existsSync(marker) };
}

// The holder `line` names, read through HELD_LINE: its word is the last word of a command that matches one holder's
// whole (COMMANDS); a line off the shape, or a command off every pattern, leaves the line as the word.
function holderOf(line: string): Holder {
  const [pid = line, pipes = "", children = line, command = line] =
    HELD_LINE.exec(line)?.slice(1) ?? [];
  const matched = COMMANDS.some((pattern) => new RegExp(`^${pattern}$`).test(command));
  const word = matched ? command.slice(command.lastIndexOf(" ") + 1) : line;

  return { pid, pipes: Number(pipes), children, word };
}

// The state of `pid` once it is no longer live, or its live state at `cap`: nothing here reaps it, so a child of
// this process reads as its zombie until the caller awaits it.
function stateOnceEnded(pid: number, cap: number): string {
  const bound = Date.now() + cap;
  let state = procState(pid);
  while (/^[RSD]\b/.test(state) && Date.now() < bound) {
    Bun.sleepSync(POLL_MS);
    state = procState(pid);
  }

  return state;
}

// The parent of `pid`, proc(5)'s fourth field, read after the command's parenthesis; none once the entry is gone.
function parentOf(pid: number): number | undefined {
  let stat: string;
  try {
    stat = readFileSync(`/proc/${pid}/stat`, "utf8");
  } catch {
    return undefined;
  }

  return Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
}

test.each(REFUSALS)("the preload refuses %s, says why, and runs no test", (_name, trip, says) => {
  using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-preload-test-"));
  const run = bareRun(root.path, trip(root.path));

  expect({ failed: run.code !== 0, ran: run.ran }).toEqual({ failed: true, ran: false });
  expect(run.stderr).toContain(says(root.path));
});

test("a run shaped as the launcher shapes it passes the preload and runs its test", () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-preload-test-"));
  const run = bareRun(root.path, {});

  expect({ code: run.code, ran: run.ran }).toEqual({ code: 0, ran: true });
});

test.skipIf(!PROCFS)(
  "a child still there as its case's cap nears is named on stderr before the timeout with its state, threads, descriptors and children, one line per holder; one that exited, or one under a concurrent case with a longer cap, is not",
  () => {
    using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-preload-test-"));
    const run = bareRun(root.path, { [SCALE_VARIABLE]: HELD_SCALE }, () => HELD_TEST);
    const lines = run.stderr.split("\n").filter((line) => line.startsWith(CHILD_LINE));
    const holders = lines.map(holderOf).toSorted((a, b) => a.word.localeCompare(b.word));
    const holder = (word: string): Holder | undefined => holders.find((h) => h.word === word);
    const shell = holder(PARENT_HOLDER);
    const listed = LISTED_CHILD.exec(shell?.children ?? "")?.[1];
    const child = listed === undefined ? undefined : Number(listed);
    // The listed child as it stands before any signal, the control behind its end below: live, under the shell.
    const before =
      child === undefined ? "unlisted" : `${procState(child)} under ${parentOf(child)}`;
    // bun 1.5.0 kills a timed-out plain case's children at the file's end, a concurrent case's not (measured); the
    // named holders are ended here by pid, none of them the parent holder's child, which only its shell's trap ends.
    for (const line of lines) {
      const pid = Number(/ pid (\d+) /.exec(line)?.[1]);
      if (isRunning(pid)) process.kill(pid);
    }
    const after = child === undefined ? "unlisted" : stateOnceEnded(child, TRAP_CAP);

    expect(run.code).toBe(1);
    expect(Bun.stripANSI(run.stderr)).toMatch(/\n 1 pass\n/);
    // One line per holder, each its own process.
    expect(holders.map(({ word }) => word)).toEqual(HOLDERS);
    expect(new Set(holders.map(({ pid }) => pid)).size).toBe(HOLDERS.length);
    // The FIFO is the one pipe between the two node holders through node's spawn: node's own pipes are alike in
    // both, so a reader that called a FIFO a file would read them equal.
    expect(holder(FIFO_HOLDER)?.pipes).toBe((holder(DIRECT_ROUTE)?.pipes ?? 0) + 1);
    expect(holder(FIFO_HOLDER)?.children).toBe(PROC_CHILDREN ? "none" : "unread");
    // The shell's child, listed with its state and command where the kernel lists children: live under the shell
    // before the signal, and ended by the TERM its shell forwarded, within the cap, dead of that signal or already
    // reaped. A shell that forwarded nothing leaves it running to its timer's end, past the cap.
    expect(shell?.children).toMatch(PROC_CHILDREN ? LISTED_CHILD : /^unread$/);
    expect(before).toMatch(
      PROC_CHILDREN ? new RegExp(`^[RSD](?: \\([\\w.]+\\))? under ${shell?.pid}$`) : /^unlisted$/,
    );
    expect(after).toMatch(
      PROC_CHILDREN ? /^(Z \(signal 15\)|gone from \/proc \(exited and reaped\))$/ : /^unlisted$/,
    );
    expect(run.stderr.lastIndexOf(CHILD_LINE)).toBeLessThan(run.stderr.indexOf("timed out after"));
  },
);

test.skipIf(!PROCFS)(
  "a child exited before the runner reaped it reads Z with its exit code, the shape a lost exit notification leaves, and reaped it reads gone",
  async () => {
    const child = Bun.spawn([SHIPPED_RUNTIME, "-e", "process.exit(3)"], {
      stdout: "ignore",
      stderr: "ignore",
    });
    // Nothing awaits the child before the reading, so the first state past a live one is the zombie's.
    expect(stateOnceEnded(child.pid, CLI_CAP)).toBe("Z (exit 3)");
    await child.exited;
    expect(procState(child.pid)).toBe("gone from /proc (exited and reaped)");
  },
);
