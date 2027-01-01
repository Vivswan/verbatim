// The child the signal test of the sandbox runs: a sandbox of the example harness opened under the none fence, its
// root printed, then one turn whose hook leaves its waiting process's pid in the marker and holds the run for the
// test's signal (`held`), or marks and returns at once (`finishing`, the control), the recorder's call count
// printed and the sandbox disposed on the way out. The binary comes as arguments, so the child builds nothing.
import { harness as example } from "../../../src/harnesses/example/harness/harness.ts";
import { HOOKS_FILE } from "../../../src/harnesses/example/harness/records.ts";
import { openSandbox } from "../../../src/sandbox/process/run.ts";
import {
  HOOK_MARKER,
  hooksText,
  MARKER_COMMAND,
  MODEL,
  textTurn,
} from "../../harnesses/example/harness/fixtures.ts";
import { SANDBOX_CAP } from "../../helpers/host/constants.ts";

const HELD = "held";
const FINISHING = "finishing";
// The held hook waits on a process that ends on its own at the sandbox cap, so a regression leaves none behind.
const HELD_COMMAND = `node -e "setTimeout(() => {}, ${SANDBOX_CAP})" & echo $! > ${HOOK_MARKER}; wait`;

const [mode, path, version] = process.argv.slice(2);
if ((mode !== HELD && mode !== FINISHING) || path === undefined || version === undefined) {
  throw new Error(`usage: run_child.ts <${HELD}|${FINISHING}> <binary path> <binary version>`);
}

const hooks = new TextEncoder().encode(hooksText(mode === HELD ? HELD_COMMAND : MARKER_COMMAND));
await using sandbox = await openSandbox({
  harness: example,
  homeLayout: "default",
  binary: { path, version },
  model: MODEL,
  workspace: {
    kind: "laid",
    files: () => [{ kind: "file", root: "home", path: HOOKS_FILE, bytes: hooks, mode: 0o644 }],
  },
  configured: [],
  fence: "none",
  notice: () => {},
});
process.stdout.write(`${sandbox.root}\n`);
const run = await sandbox.run({
  turn: { type: "user", text: "hello" },
  sessionId: "signal",
  turns: [textTurn("hello back")],
});
if (run.exitCode !== 0) throw new Error(`the turn exited ${run.exitCode}: ${run.stderr}`);
process.stdout.write(`calls=${run.calls.length}\n`);
