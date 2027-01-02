// A temp root goes on every path: the normal and thrown ones through dispose, and a SIGINT, SIGTERM, or SIGHUP
// through the handler the first live root installs, under bun and under node alike, the process still ending by
// the signal. Node runs the .ts child by type stripping, on by default at Node 24, the package's floor and the
// unit job's node.
import { expect, setDefaultTimeout, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempDisposableSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import type { Subprocess } from "bun";
import { parseSync, Visitor } from "rolldown/utils";
import { isPresent, pathsUnder } from "../../src/shared/fs.ts";
import {
  isRunning,
  rootRelease,
  type TempRoot,
  tempRoot,
  tempRootUnder,
} from "../../src/shared/temp.ts";
import { CHILD_CAP, scaled } from "../helpers/host/constants.ts";
import { withVariable } from "../helpers/host/env.ts";
import {
  byteNamesTaken,
  listed,
  needsByteNames,
  SPELLINGS,
  type Spelling,
  spelledDirectory,
} from "../helpers/host/fs.ts";

setDefaultTimeout(CHILD_CAP);

const CHILD = resolve(import.meta.dir, "temp_child.ts");
const SRC = resolve(import.meta.dir, "..", "..", "src");
const TEMP_MODULE = "shared/temp.ts";
const PREFIX = "verbatim-temp-test-";
const RUNTIMES = ["bun", "node"] as const;
const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
// The states a signal finds a run in: a root alone; a second root and a registered child writing under the first,
// outside execa's own cleanup, so only the module's stop ends it; no root but a registered inner process of this
// module's own, with execa's cleanup on, holding a root of its own, as the sandbox's driver holds its harness.
const STATES = ["idle", "subprocess", "driver"] as const;
// A wait on a child's own event: a pid file left, a stopped process gone. A loaded box schedules the child late, so
// the deadline scales with the run's caps.
const POLL = { interval: 20, timeout: scaled(2000) };
const PIDFILE = "grandchild.pid";
// What a TMPDIR of each spelling gives: a root under the directory as the kernel resolves it, or a refusal, since a
// resolved name outside UTF-8 has no text for the consumers that join a root's path.
const OUTCOMES: Readonly<Record<Spelling, "placed" | "refused">> = {
  plain: "placed",
  "bytes through a link": "refused",
  "linked and `..`": "placed",
  "linked and `..` into bytes": "refused",
};
const BYTE_NAMES = byteNamesTaken();

/** The child started with TMPDIR at `scratch`; its first stdout line is the root it made. */
function start(
  runtime: string,
  scratch: string,
  mode: string,
): Subprocess<"ignore", "pipe", "pipe"> {
  return Bun.spawn([runtime, CHILD, mode], {
    env: { ...process.env, TMPDIR: scratch },
    stdout: "pipe",
    stderr: "pipe",
  });
}

async function readLines(stdout: ReadableStream<Uint8Array>, count: number): Promise<string[]> {
  const lines: string[] = [];
  for await (const line of createInterface({ input: Readable.from(stdout) })) {
    lines.push(line);
    if (lines.length === count) return lines;
  }

  throw new Error(`the child ended after ${lines.length} of ${count} lines`);
}

async function firstLine(stdout: ReadableStream<Uint8Array>): Promise<string> {
  const [line] = await readLines(stdout, 1);

  return line ?? "";
}

/** The grandchild's pid once the spawner has left it beside the roots. */
async function grandchildPid(scratch: string): Promise<number> {
  const file = join(scratch, PIDFILE);
  await expect.poll(() => existsSync(file), POLL).toBe(true);

  return pidOf(readFileSync(file, "utf8"));
}

// A process that may remove a file from a read-only directory (root) cannot be shown an unremovable root.
function canRemoveInReadOnlyDir(scratch: string): boolean {
  const held = join(scratch, "probe");
  mkdirSync(held);
  writeFileSync(join(held, "file"), "x");
  chmodSync(held, 0o555);
  try {
    rmSync(held, { recursive: true, force: true });

    return true;
  } catch {
    chmodSync(held, 0o755);
    rmSync(held, { recursive: true, force: true });

    return false;
  }
}

function pidOf(line: string | undefined): number {
  const pid = Number(line);
  expect(Number.isInteger(pid) && pid > 0).toBe(true);

  return pid;
}

/** The spellings of TMPDIR that give `outcome`. */
function spelled(outcome: "placed" | "refused"): Spelling[] {
  return SPELLINGS.filter((spelling) => OUTCOMES[spelling] === outcome);
}

/** The path a root under TMPDIR `directory` is made at, or the one the attempt named where the directory refused. */
function rootPathUnder(directory: string): Promise<string> {
  return withVariable("TMPDIR", directory, async () => {
    let root: TempRoot;
    try {
      root = tempRoot(PREFIX);
    } catch (error) {
      return (error as NodeJS.ErrnoException).path ?? "";
    }
    using made = root;

    return made.path;
  });
}

// Every identifier node and every whole string literal a module's code spells, comments excluded: an import's name
// under any alias, a member, a destructuring key, a callee, a computed member's string. A module that does not parse
// is refused by name.
function namesSpelled(file: string): string[] {
  const { program, errors } = parseSync(file, readFileSync(file, "utf8"));
  if (errors.length > 0) {
    throw new Error(`${file} does not parse: ${errors.map((error) => error.message).join("; ")}`);
  }

  const names: string[] = [];
  new Visitor({
    Identifier(node) {
      names.push(node.name);
    },
    Literal(node) {
      if (typeof node.value === "string") names.push(node.value);
    },
  }).visit(program);

  return names;
}

for (const runtime of RUNTIMES) {
  for (const state of STATES) {
    for (const signal of SIGNALS) {
      test(`under ${runtime}, ${signal} to the ${state} child removes every live root, ends what it registered, and the process ends by the signal`, async () => {
        using scratch = mkdtempDisposableSync(join(tmpdir(), PREFIX));
        await using child = start(runtime, scratch.path, state);
        const [root, registered] = await readLines(child.stdout, state === "idle" ? 1 : 2);
        expect(existsSync(root ?? "")).toBe(true);
        expect(readdirSync(scratch.path).length).toBe(state === "subprocess" ? 2 : 1);
        if (registered !== undefined) expect(isRunning(pidOf(registered))).toBe(true);

        child.kill(signal);
        await child.exited;

        expect(child.signalCode).toBe(signal);
        expect(child.exitCode).toBe(null);
        expect(readdirSync(scratch.path)).toEqual([]);
        if (registered !== undefined)
          await expect.poll(() => !isRunning(pidOf(registered)), POLL).toBe(true);
      });
    }
  }

  // A daemon mounts a run's overlay as root and the kernel makes its work directory root's, so the run registers a
  // release that frees it; a signal that removed the roots without running the release first would leave the root
  // behind, named on stderr. A process that may remove a read-only directory (root) cannot be shown the ordering.
  test(`under ${runtime}, a release registered with a root runs before the roots go on SIGTERM, so a root it makes removable is removed`, async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), PREFIX));
    if (canRemoveInReadOnlyDir(scratch.path)) return;
    await using child = start(runtime, scratch.path, "released");
    const root = await firstLine(child.stdout);
    expect(existsSync(root)).toBe(true);

    child.kill("SIGTERM");
    await child.exited;

    expect(child.signalCode).toBe("SIGTERM");
    expect(readdirSync(scratch.path)).toEqual([]);
  });

  // A signal queued behind a synchronous section is seen only at a poll, and the last listener's removal drops it;
  // from inside a poll callback, an immediate runs before the next one. One row per state the section ends in:
  //   sync-section   -> the root disposed before the loop turns, the section the process's last work
  //   locked-section -> proper-lockfile's listener on before the root, catching the module's re-raise for a turn
  //   bare-section   -> no root and no handler, the process util imported alone, which must install no listener
  test.each([
    [
      "sync-section",
      "the root disposed before the loop turns and the section the process's last work",
    ],
    ["locked-section", "proper-lockfile's own listener on before the root"],
    ["bare-section", "no root, the process util imported alone"],
  ])(
    `under ${runtime}, a signal during a synchronous section inside an I/O callback, %s (%s), still ends the process by the signal`,
    async (mode) => {
      using scratch = mkdtempDisposableSync(join(tmpdir(), PREFIX));
      await using child = start(runtime, scratch.path, mode);
      await firstLine(child.stdout);

      child.kill("SIGTERM");
      await child.exited;

      expect(child.signalCode).toBe("SIGTERM");
      expect(readdirSync(scratch.path)).toEqual([]);
    },
  );

  // The sandbox's own spawn with ownGroup: the command is a process group of its own, so the stop reaches a
  // grandchild of the command, not the command alone.
  test(`under ${runtime}, SIGTERM during a command run through runCollected as its own group stops the command's grandchild, removes the root, and the process ends by the signal`, async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), PREFIX));
    await using child = start(runtime, scratch.path, "collected");
    const root = await firstLine(child.stdout);
    const grandchild = await grandchildPid(scratch.path);
    expect(existsSync(root) && isRunning(grandchild)).toBe(true);

    child.kill("SIGTERM");
    await child.exited;

    expect(child.signalCode).toBe("SIGTERM");
    expect(readdirSync(scratch.path)).toEqual([PIDFILE]);
    await expect.poll(() => !isRunning(grandchild), POLL).toBe(true);
  });

  // A descendant that outlived its command would write on after the command's writer is forgotten. The stop's
  // signal lands when the grandchild is next scheduled, so its death is polled.
  test(`under ${runtime}, a grandchild that outlived its command is stopped when the command settles, so a signal before the root's disposal still removes the root`, async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), PREFIX));
    await using child = start(runtime, scratch.path, "outlived");
    const root = await firstLine(child.stdout);
    const grandchild = await grandchildPid(scratch.path);
    expect(existsSync(root)).toBe(true);
    await expect.poll(() => !isRunning(grandchild), POLL).toBe(true);

    child.kill("SIGTERM");
    await child.exited;

    expect(child.signalCode).toBe("SIGTERM");
    expect(readdirSync(scratch.path)).toEqual([PIDFILE]);
  });

  // A root nobody may remove is named on stderr and left; the next root still goes and the exit is the signal's.
  test(`under ${runtime}, an unremovable root is named on stderr and left, the root beside it goes, and the process ends by the signal`, async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), PREFIX));
    const privileged = canRemoveInReadOnlyDir(scratch.path);
    await using child = start(runtime, scratch.path, "unremovable");
    const [held = "", second = ""] = await readLines(child.stdout, 2);
    try {
      child.kill("SIGTERM");
      await child.exited;
      const stderr = await new Response(child.stderr).text();

      expect(child.signalCode).toBe("SIGTERM");
      expect(existsSync(second)).toBe(false);
      if (privileged) {
        expect(readdirSync(scratch.path)).toEqual([]);

        return;
      }

      expect(readdirSync(scratch.path)).toEqual([basename(held)]);
      expect(stderr).toContain(`temp root ${held} left behind`);
    } finally {
      // The held directory is made writable again whatever the assertions found, so the scratch goes.
      if (existsSync(join(held, "held"))) chmodSync(join(held, "held"), 0o755);
    }
  });

  // A teardown pending from an earlier lifetime must not take the handlers off a later one.
  test(`under ${runtime}, a signal queued inside a second lifetime begun while the first one's teardown is pending still ends the process by the signal`, async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), PREFIX));
    await using child = start(runtime, scratch.path, "successive");
    await firstLine(child.stdout);
    await child.exited;

    expect(child.signalCode).toBe("SIGTERM");
    expect(readdirSync(scratch.path)).toEqual([]);
  });

  // Node 24's own realpathSync collapses a `..` lexically before it resolves the link ahead of it, so a TMPDIR
  // spelled that way named a directory that is not there, or another directory. The scratch is canonical first,
  // since the root's path is the kernel's and a launcher's own TMPDIR may sit behind a link.
  for (const spelling of spelled("placed")) {
    test.skipIf(needsByteNames(spelling) && !BYTE_NAMES)(
      `under ${runtime}, a TMPDIR ${spelling} puts the root where the kernel puts the OS temp directory, names it by a path a consumer may join, and the signal removes it there`,
      async () => {
        using scratch = mkdtempDisposableSync(join(tmpdir(), PREFIX));
        const directory = spelledDirectory(realpathSync.native(scratch.path), spelling);
        await using child = start(runtime, directory.spelled, "idle");
        const root = await firstLine(child.stdout);

        expect(root).toStartWith(`${String(directory.physical)}/${PREFIX}`);
        expect(listed(directory.physical)).toEqual([basename(root)]);
        expect(listed(scratch.path)).toEqual([...directory.laid]);

        child.kill("SIGTERM");
        await child.exited;

        expect(child.signalCode).toBe("SIGTERM");
        expect(listed(directory.physical)).toEqual([]);
        expect(listed(scratch.path)).toEqual([...directory.laid]);
      },
    );
  }

  // A root's path is text the consumers join, so a resolved name outside UTF-8 is refused by name rather than kept
  // by its spelling: spelled through `..`, the spelling put the root in one directory and a join of its path the
  // children in another, which outlived the root.
  for (const spelling of spelled("refused")) {
    test.skipIf(needsByteNames(spelling) && !BYTE_NAMES)(
      `under ${runtime}, a TMPDIR ${spelling} is refused by name before any root is made`,
      async () => {
        using scratch = mkdtempDisposableSync(join(tmpdir(), PREFIX));
        const directory = spelledDirectory(realpathSync.native(scratch.path), spelling);
        await using child = start(runtime, directory.spelled, "idle");

        expect(await child.exited).toBe(1);
        expect(await new Response(child.stderr).text()).toContain(
          "resolves to a name outside UTF-8",
        );
        expect(await new Response(child.stdout).text()).toBe("");
        expect([listed(directory.physical), listed(scratch.path)]).toEqual([
          [],
          [...directory.laid],
        ]);
      },
    );
  }

  // The control: no handler sees SIGKILL, so the root stays.
  test(`under ${runtime}, SIGKILL reaches no handler and leaves the root: the control`, async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), PREFIX));
    await using child = start(runtime, scratch.path, "idle");
    const root = await firstLine(child.stdout);

    child.kill("SIGKILL");
    await child.exited;

    expect(child.signalCode).toBe("SIGKILL");
    expect(readdirSync(scratch.path)).toEqual([basename(root)]);
  });

  test(`under ${runtime}, a caller's own SIGINT listener, registered first, ends the process by process.exit with its code, and the exit handler removes the root`, async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), PREFIX));
    await using child = start(runtime, scratch.path, "own-listener");
    await firstLine(child.stdout);

    child.kill("SIGINT");
    await child.exited;

    expect(child.exitCode).toBe(7);
    expect(child.signalCode).toBe(null);
    expect(readdirSync(scratch.path)).toEqual([]);
  });

  // The process's JavaScript listeners are its own again once nothing is live: four counts, one per signal and exit.
  test(`under ${runtime}, the handlers go on with the first root or writer and off after the last, the listeners then as they were`, async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), PREFIX));
    await using child = start(runtime, scratch.path, "lifetime");
    const lines = await readLines(child.stdout, 6);
    const [, before = "", during = "", afterRoot = "", withWriter = "", after = ""] = lines;
    await child.exited;

    const plusOne = before
      .split(",")
      .map((count) => Number(count) + 1)
      .join(",");
    expect(during).toBe(plusOne);
    expect(afterRoot).toBe(before);
    expect(withWriter).toBe(plusOne);
    expect(after).toBe(before);
    expect(child.exitCode).toBe(0);
    expect(readdirSync(scratch.path)).toEqual([]);
  });
}

// A root under `/` itself: a prefix concatenated to the resolved directory spelled `//verbatim-...`, which mkdtemp
// kept and a consumer's within() read as another directory. The attempt's path shows the spelling where the root
// refuses this user, the made root where it does not; the plain scratch is the control.
test("a TMPDIR resolving to the root gives a root under one slash", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), PREFIX));
  symlinkSync("/", join(scratch.path, "root"));

  expect(await rootPathUnder(join(scratch.path, "root"))).toStartWith(`/${PREFIX}`);
  expect(await rootPathUnder(scratch.path)).toStartWith(
    `${realpathSync.native(scratch.path)}/${PREFIX}`,
  );
});

// The release's dispose runs the step and forgets it, so a second dispose, or the exit handler after it, runs
// nothing twice; a step that throws on dispose throws there.
test("a release registered with the roots runs once on dispose, never twice, and a throwing step throws on dispose", () => {
  let runs = 0;
  const release = rootRelease(() => {
    runs += 1;
  });

  release[Symbol.dispose]();
  release[Symbol.dispose]();
  expect(runs).toBe(1);

  const failing = rootRelease(() => {
    throw new Error("the daemon is down");
  });
  expect(() => failing[Symbol.dispose]()).toThrow("the daemon is down");
});

test("dispose, sync or async, removes the root, a throw inside its scope too, and a root under a named parent; a second root adds no listener", async () => {
  let firstPath = "";
  let secondPath = "";
  {
    using first = tempRoot(PREFIX);
    const watching = process.listenerCount("SIGTERM");
    await using second = tempRoot(PREFIX);
    firstPath = first.path;
    secondPath = second.path;
    expect(process.listenerCount("SIGTERM")).toBe(watching);
    expect(isPresent(firstPath) && isPresent(secondPath)).toBe(true);
  }
  expect(isPresent(firstPath)).toBe(false);
  expect(isPresent(secondPath)).toBe(false);

  let thrownPath = "";
  const thrown = async (): Promise<void> => {
    await using root = tempRoot(PREFIX);
    thrownPath = root.path;
    expect(isPresent(thrownPath)).toBe(true);
    throw new Error("the run failed");
  };
  await expect(thrown()).rejects.toThrow("the run failed");
  expect(isPresent(thrownPath)).toBe(false);

  using parent = mkdtempDisposableSync(join(tmpdir(), PREFIX));
  let underPath = "";
  {
    using under = tempRootUnder(parent.path, PREFIX);
    underPath = under.path;
    expect(dirname(underPath)).toBe(realpathSync(parent.path));
  }
  expect(isPresent(underPath)).toBe(false);
});

// A root made anywhere else would be removed by dispose alone, the leak this module closes: the OS temp directory is
// read here alone, and the one other maker of a temp directory, the binary store's staging sibling, registers it
// through stagedPath (its own test holds the sibling gone after a failed fetch).
//
// Every mkdtemp form is a maker, the disposable ones included: their root goes on dispose alone, not on a signal.
test("src reads the OS temp directory in src/shared/temp.ts alone, and makes a temp directory there and in the binary store alone, wherever the code spells a maker's name", () => {
  const sources = pathsUnder(SRC, (entry) => entry.isFile() && entry.name.endsWith(".ts"));
  const spelled = sources.map((file) => ({ file, names: namesSpelled(join(SRC, file)) }));
  const spelling = (named: (name: string) => boolean): string[] =>
    spelled
      .filter((module) => module.names.some(named))
      .map((module) => module.file)
      .toSorted();

  expect(spelling((name) => name === "tmpdir")).toEqual([TEMP_MODULE]);
  expect(spelling((name) => name.startsWith("mkdtemp"))).toEqual([
    "profile/store/binaries.ts",
    TEMP_MODULE,
  ]);
});
