// A sandbox: the fence picked, the temp tree made and seeded outside it, then each run spawned through the fence
// as the inner program, which starts the recorder and drives the plug-in. Seeding happens before the fence because
// it may need the network; everything after it cannot reach one.

import { existsSync, realpathSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { packageDirectorySync } from "package-directory";
import { cacheRoot, type Fence } from "../../profile/store/records.ts";
import { messageOf } from "../../shared/error.ts";
import { isMissing, within } from "../../shared/fs.ts";
import { isJsonObject } from "../../shared/json.ts";
import { fenceHolds, parseNetworkCheck } from "../fence/control/network.ts";
import { pickFence } from "../fence/select/pick.ts";
import type { FenceBackend, FenceMounts, FenceProbe } from "../fence/select/records.ts";
import { makeHome, type SandboxHome } from "./home.ts";
import type {
  InsideInput,
  InsideRecorder,
  InsideResult,
  RunInput,
  SandboxOptions,
  SandboxPaths,
  SandboxRun,
} from "./records.ts";
import {
  type Collected,
  firstLine,
  packageRoot,
  runCollected,
  SANDBOX_SCRIPTS,
  shippedScript,
} from "./util.ts";

const RUNS_DIR = "runs";
const INPUT_FILE = "input.json";
const RESULT_FILE = "result.json";
const LOG_DIR = "recorder";

/** An open sandbox: its paths, the fence it runs through, and the runs it takes until disposed. */
export interface Sandbox extends SandboxPaths, AsyncDisposable {
  /** The fence every run goes through. */
  readonly fence: Fence;

  /** Every backend probed on the way to `fence`, with the reason each one that failed did. */
  readonly probes: readonly FenceProbe[];

  /** Take one turn inside the fence; a session the plug-in wrote under `home` is what it continues. */
  run(input: RunInput): Promise<SandboxRun>;
}

// What a fenced run reads the binary from, read-only: the npm package it sits in, whole, since a harness may find
// its tools and resources by its own path beside its executable, else its directory; nothing when a mount already
// covers it. A writable mount inside it (the cache, say) stays writable: docker and podman mount a parent before
// its children.
function binaryMount(binaryPath: string, mounted: readonly string[]): string | undefined {
  const dir = dirname(realpathSync(binaryPath));
  const root = packageDirectorySync({ cwd: dir }) ?? dir;

  return mounted.some((mount) => within(mount, root)) ? undefined : root;
}

/**
 * The mounts a container needs for a run of the binary at `binaryPath` over the sandbox `root`, every path
 * canonical and none mounted twice. Asked for only by a backend that mounts, so the cache root is read only then.
 */
export function mountsFor(root: string, binaryPath: string): FenceMounts {
  const cache = cacheRoot(process.env);
  const writable = (existsSync(cache) ? [root, cache] : [root]).map((path) => realpathSync(path));
  const readOnly = [packageRoot()];
  const binary = binaryMount(binaryPath, [...writable, ...readOnly]);
  if (binary !== undefined) readOnly.push(binary);

  return { writable, readOnly };
}

function parseRecorder(value: unknown): InsideRecorder | undefined {
  if (!isJsonObject(value) || typeof value.url !== "string" || typeof value.log !== "string") {
    return undefined;
  }

  if (value.check === undefined) return { url: value.url, log: value.log, check: undefined };

  const check = parseNetworkCheck(value.check);

  return check === undefined ? undefined : { url: value.url, log: value.log, check };
}

function parseResult(value: unknown): InsideResult | undefined {
  if (!isJsonObject(value) || typeof value.os !== "string") return undefined;

  const { outcome, os, failure } = value;
  const recorder = parseRecorder(value.recorder);
  if (outcome === "ran" && recorder !== undefined && failure === undefined) {
    return { outcome, os, recorder };
  }

  if (outcome === "stopped" && recorder !== undefined && typeof failure === "string") {
    return { outcome, os, recorder, failure };
  }

  if (outcome === "refused" && value.recorder === undefined && typeof failure === "string") {
    return { outcome, os, failure };
  }

  return undefined;
}

/**
 * The inner program's result as its file gives it back, checked against the fence the run went through: under a
 * fence the plug-in ran only after a passing control, under none it makes no claim.
 *
 * @throws {Error} the value is not a result, or its control does not fit the fence
 */
export function insideResultOf(value: unknown, fence: Fence): InsideResult {
  const result = parseResult(value);
  if (result === undefined) throw new Error("not a result the fenced run writes");
  if (result.outcome === "refused") return result;

  const { check } = result.recorder;
  if (fence === "none" && check !== undefined)
    throw new Error(`a run under ${fence} carrying a control`);
  if (fence !== "none" && (check === undefined || !fenceHolds(check))) {
    throw new Error(`a run under ${fence} without the control it needs`);
  }

  return result;
}

async function readResult(path: string, collected: Collected, fence: Fence): Promise<InsideResult> {
  if (!existsSync(path)) {
    throw new Error(
      `the fenced run wrote no result (exit ${collected.code}): ${firstLine(collected.stderr)}`,
    );
  }

  const text = await readFile(path, "utf8");
  try {
    return insideResultOf(JSON.parse(text), fence);
  } catch (error) {
    const reason = messageOf(error);
    throw new Error(`${path} (exit ${collected.code}): ${reason}: ${text}`);
  }
}

// The recorder writes one line per call it numbers, so a log's lines are what the next run's recorder continues from;
// a run that drew no call left no file.
async function callsLogged(log: string): Promise<number> {
  let text: string;
  try {
    text = await readFile(log, "utf8");
  } catch (error) {
    if (isMissing(error)) return 0;

    throw error;
  }

  return text.split("\n").filter((line) => line !== "").length;
}

async function runOnce(
  options: SandboxOptions,
  backend: FenceBackend,
  home: SandboxHome,
  runDir: string,
  input: RunInput,
  callsBefore: number,
): Promise<SandboxRun> {
  const paths: SandboxPaths = {
    root: home.root,
    osHome: home.osHome,
    home: home.home,
    configDir: home.configDir,
    workspace: home.workspace,
  };
  const inside: InsideInput = {
    harness: options.harness.name,
    binary: options.binary,
    model: options.model,
    fence: backend.name,
    paths,
    logDirectory: join(runDir, LOG_DIR),
    env: options.env,
    run: input,
    callsBefore,
  };
  await mkdir(runDir, { recursive: true });
  const inputPath = join(runDir, INPUT_FILE);
  const resultPath = join(runDir, RESULT_FILE);
  await writeFile(inputPath, JSON.stringify(inside));

  const argv = backend.wrap({
    script: shippedScript(SANDBOX_SCRIPTS.inside),
    args: [inputPath, resultPath],
    cwd: paths.workspace,
    mounts: () => mountsFor(paths.root, options.binary.path),
  });
  const collected = await runCollected(argv, {
    cwd: paths.workspace,
    env: process.env,
    ownGroup: true,
  });
  const result = await readResult(resultPath, collected, backend.name);
  if (result.outcome === "refused") throw new Error(result.failure);

  return {
    paths,
    fence: backend.name,
    os: result.os,
    recorderUrl: result.recorder.url,
    check: result.recorder.check,
    exitCode: collected.code,
    stdout: collected.stdout,
    stderr: collected.stderr,
    requestsLog: result.recorder.log,
  };
}

/**
 * Pick the fence, make and seed the temp tree, and hand back the sandbox to run turns in.
 *
 * @throws {Error} the named fence does not work here, the tree could not be made, or the plug-in's seed failed;
 *   nothing is left behind
 */
export async function openSandbox(options: SandboxOptions): Promise<Sandbox> {
  const binary = { ...options.binary, path: realpathSync(options.binary.path) };
  const canonical: SandboxOptions = { ...options, binary };
  const picked = await pickFence(options.fence, options.notice);
  await using stack = new AsyncDisposableStack();
  const home = stack.use(
    await makeHome(options.homeLayout, options.harness.launch.homeUnder, options.files),
  );
  await options.harness.launch.seed(home.home);

  const kept = stack.move();
  let runs = 0;
  let calls = 0;

  return {
    root: home.root,
    osHome: home.osHome,
    home: home.home,
    configDir: home.configDir,
    workspace: home.workspace,
    fence: picked.backend.name,
    probes: picked.probes,
    run: async (input) => {
      runs += 1;
      const run = await runOnce(
        canonical,
        picked.backend,
        home,
        join(home.root, RUNS_DIR, String(runs)),
        input,
        calls,
      );
      calls += await callsLogged(run.requestsLog);

      return run;
    },
    [Symbol.asyncDispose]: () => kept.disposeAsync(),
  };
}
