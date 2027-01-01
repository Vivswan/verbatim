// The child the signal tests run under bun and under node: a temp root made, its path printed, then an idle wait for
// the test's signal, bounded so a regression leaves no process behind; each mode below says beside its branch what
// state it puts the process in.
import { spawn } from "node:child_process";
import { chmodSync, mkdirSync, readdirSync, readFile, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execa } from "execa";
import { runCollected } from "../../src/sandbox/process/util.ts";
import { rootRelease, rootWriter, tempRoot } from "../../src/shared/temp.ts";

const IDLE = "idle";
const SUBPROCESS = "subprocess";
const DRIVER = "driver";
const OWN_LISTENER = "own-listener";
const SYNC_SECTION = "sync-section";
const LOCKED_SECTION = "locked-section";
const BARE_SECTION = "bare-section";
const SUCCESSIVE = "successive";
const LIFETIME = "lifetime";
const COLLECTED = "collected";
const OUTLIVED = "outlived";
const UNREMOVABLE = "unremovable";
const RELEASED = "released";
const SPAWNER = "spawner";
const GRANDCHILD = "grandchild";
const MODES = [
  IDLE,
  SUBPROCESS,
  DRIVER,
  OWN_LISTENER,
  SYNC_SECTION,
  LOCKED_SECTION,
  BARE_SECTION,
  SUCCESSIVE,
  LIFETIME,
  COLLECTED,
  OUTLIVED,
  UNREMOVABLE,
  RELEASED,
  SPAWNER,
  GRANDCHILD,
];
const STAY = "stay";
const HELD_DIR = "held";
const READ_ONLY = 0o555;
const WRITABLE = 0o755;
// Where the spawner leaves its grandchild's pid for the test: beside the roots, never under one.
const PIDFILE = join(tmpdir(), "grandchild.pid");
const PREFIX = "verbatim-temp-test-";
const OWN_EXIT_CODE = 7;
// The launcher's resolved VERBATIM_TEST_CAP_SCALE, as the test process has it (tests/helpers/host/constants.ts), read
// directly with the helper's floor of one whole millisecond: the helper's import would load effect into every child.
const SCALE = Number(process.env.VERBATIM_TEST_CAP_SCALE || 1);
const SYNC_SECTION_MS = Math.max(1, Math.round(1000 * SCALE));
const LIFE_MS = Math.max(1, Math.round(10_000 * SCALE));
const WATCHED = ["SIGINT", "SIGTERM", "SIGHUP", "exit"] as const;
// Writes under ROOT every millisecond, says so after the first write that landed, survives a missing parent, and
// ends on its own after LIFE_MS, so only a stop ends it sooner.
const WRITER = [
  'const { writeFileSync } = require("node:fs");',
  "let n = 0;",
  "setInterval(() => {",
  "  try {",
  '    writeFileSync(process.env.ROOT + "/" + n, "x");',
  '    if (n === 0) console.log("written");',
  "    n += 1;",
  "  } catch {}",
  "}, 1);",
  `setTimeout(() => process.exit(0), ${LIFE_MS});`,
].join(" ");

const mode = process.argv[2];
const script = process.argv[1] ?? "";
if (mode === undefined || !MODES.includes(mode)) {
  throw new Error(`the mode is one of ${MODES.join(", ")}, not ${JSON.stringify(mode)}`);
}

function say(line: string): void {
  process.stdout.write(`${line}\n`);
}

function counts(): string {
  return WATCHED.map((event) => process.listenerCount(event)).join(",");
}

function idle(): void {
  setTimeout(() => {}, LIFE_MS);
}

// Runs `probe` once a teardown begun in this turn has settled. The module takes the handlers off two loop turns on
// (settle in src/shared/temp.ts); under node and bun, immediates ran first in, first out and a nested one on the next
// turn, so this pair, queued after the module's, runs behind it. A timer ran ahead of the second turn under load.
function settled(probe: () => void): void {
  setImmediate(() => setImmediate(probe));
}

const before = counts();
// A caller's own listener, registered before the root, ends the process by process.exit.
if (mode === OWN_LISTENER) process.on("SIGINT", () => process.exit(OWN_EXIT_CODE));
if (mode === DRIVER) {
  // No root of its own, as the sandbox's driver. The inner is this script's idle mode, a registered child in its own
  // process group, its end by a signal an outcome and never a throw, as the sandbox's spawn has it. The inner's root
  // line is forwarded, then its pid.
  const inner = execa(process.execPath, [script, IDLE], { killDescendants: true, reject: false });
  rootWriter(inner);
  inner.stdout?.once("data", (chunk: Buffer) => {
    process.stdout.write(chunk);
    say(String(inner.pid));
  });
  idle();
} else if (mode === SPAWNER) {
  // The command runCollected runs: a grandchild in its group; once it has written under ROOT, its pid is left for
  // the test and the command stays or leaves.
  const grandchild = spawn(process.execPath, [script, GRANDCHILD], { stdio: "ignore" });
  const deadline = Date.now() + LIFE_MS;
  while (readdirSync(process.env.ROOT ?? "").length === 0) {
    if (Date.now() > deadline) process.exit(1);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
  }
  writeFileSync(PIDFILE, String(grandchild.pid));
  if (process.argv[3] === STAY) idle();
  else grandchild.unref();
} else if (mode === GRANDCHILD) {
  // Writes under ROOT every millisecond, surviving a missing parent, and ends on its own after LIFE_MS.
  let n = 0;
  setInterval(() => {
    try {
      writeFileSync(join(process.env.ROOT ?? "", String(n++)), "x");
    } catch {}
  }, 1);
  setTimeout(() => process.exit(0), LIFE_MS);
} else if (mode === BARE_SECTION) {
  // No root and no handler of ours, the process util's import alone. A listener a dependency installed at load would
  // catch the signal, and a process with nothing live after the section exits 0 before a turn comes for it.
  section("no root", () => {});
} else if (mode === LOCKED_SECTION) {
  // proper-lockfile's signal-exit listener goes on before the root, as in a process that took a lock. That listener
  // catches the module's re-raise, which then waits for a loop turn. The section is the sync-section's.
  await import("proper-lockfile");
  withRoot();
} else {
  withRoot();
}

// A stretch of synchronous work inside an I/O callback, `line` said first, `after` run last and nothing further: the
// test's signal lands in the work.
function section(line: string, after: () => void): void {
  readFile(script, () => {
    say(line);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, SYNC_SECTION_MS);
    after();
  });
}

// The command's run through the sandbox's own spawn, as a process group of its own.
function collected(root: string, stance: string): Promise<unknown> {
  return runCollected([process.execPath, script, SPAWNER, stance], {
    cwd: root,
    env: { ...process.env, ROOT: root },
    ownGroup: true,
  });
}

function withRoot(): void {
  const root = tempRoot(PREFIX);
  if (mode === SUBPROCESS) {
    // A second root, and a registered writer under the first, outside execa's own cleanup; its pid once it has written.
    tempRoot(PREFIX);
    const writer = execa("node", ["-e", WRITER], { env: { ROOT: root.path }, cleanup: false });
    rootWriter(writer);
    say(root.path);
    writer.stdout?.once("data", () => say(String(writer.pid)));
    idle();
  } else if (mode === SYNC_SECTION || mode === LOCKED_SECTION) {
    // The root live through the work and disposed before the loop turns.
    section(root.path, () => root[Symbol.dispose]());
  } else if (mode === SUCCESSIVE) {
    // A lifetime ended, then a second one begun and ended inside one message callback with SIGTERM queued between,
    // while the first lifetime's teardown is still pending.
    root[Symbol.dispose]();
    setImmediate(() => {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => {
        const second = tempRoot(PREFIX);
        say(second.path);
        process.kill(process.pid, "SIGTERM");
        second[Symbol.dispose]();
        channel.port1.close();
        idle();
      };
      channel.port2.postMessage(0);
    });
  } else if (mode === COLLECTED) {
    // A command of the sandbox's own spawn, in its group, with a grandchild writing under the root; the signal
    // lands while the command runs.
    say(root.path);
    void collected(root.path, STAY);
  } else if (mode === OUTLIVED) {
    // The command left, its grandchild writing on under the root; the signal lands after the command settled and
    // before the root is disposed.
    void collected(root.path, "leave").then(() => {
      say(root.path);
      idle();
    });
  } else if (mode === UNREMOVABLE) {
    // The first root holds a read-only directory with a file, so nobody may remove it; a second root beside it.
    const held = join(root.path, HELD_DIR);
    mkdirSync(held);
    writeFileSync(join(held, "file"), "x");
    chmodSync(held, READ_ONLY);
    const second = tempRoot(PREFIX);
    say(root.path);
    say(second.path);
    idle();
  } else if (mode === RELEASED) {
    // The root holds a read-only directory with a file, which the registered release makes writable, as the
    // sandbox's release frees what a daemon left root's: the root goes only when the release ran before it.
    const held = join(root.path, HELD_DIR);
    mkdirSync(held);
    writeFileSync(join(held, "file"), "x");
    chmodSync(held, READ_ONLY);
    rootRelease(() => chmodSync(held, WRITABLE));
    say(root.path);
    idle();
  } else if (mode === LIFETIME) {
    // The four listener counts: before the root, with it, once its teardown has settled, with a writer registered
    // alone, and once that teardown has settled.
    const during = counts();
    root[Symbol.dispose]();
    say(root.path);
    settled(() => {
      const afterRoot = counts();
      const writer = rootWriter({ kill() {} });
      const withWriter = counts();
      writer[Symbol.dispose]();
      settled(() => {
        for (const line of [before, during, afterRoot, withWriter, counts()]) say(line);
      });
    });
  } else {
    say(root.path);
    idle();
  }
}
