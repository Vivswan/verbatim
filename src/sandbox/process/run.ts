// A sandbox: the fence picked, the temp tree made and seeded outside it, then each run spawned through the fence
// as the inner program, which starts the recorder and drives the plug-in. Seeding happens before the fence because
// it may need the network; everything after it cannot reach one. A run that claims a path for its workspace has
// the fence show the laid tree there, the pick having refused when no fence passes its placement control, which
// binds a scratch root and a scratch runtime directory where a run binds its own; a run claiming none keeps the
// workspace at its own path under the temp root.

import { existsSync, readFileSync, realpathSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, dirname, join } from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import { Option, Schema } from "effect";
import type { Binary } from "../../harnesses/contract/records/records.ts";
import { processZone } from "../../profile/measure/slots.ts";
import { cacheRoot, type Fence } from "../../profile/store/records.ts";
import { readLog } from "../../recorder/log.ts";
import { messageOf } from "../../shared/error.ts";
import { ancestorDirectories, isFileSync, isMissing, within } from "../../shared/fs.ts";
import { isJsonObject } from "../../shared/json.ts";
import { IMAGE_BIN_DIRS } from "../fence/backends/container.ts";
import { fenceHolds, parseNetworkCheck } from "../fence/control/network.ts";
import { pickFence } from "../fence/select/pick.ts";
import { planFor, treesFor } from "../fence/select/plan.ts";
import type {
  FenceBackend,
  FenceMounts,
  FenceProbe,
  NetworkCheck,
  PickedFence,
  Rebind,
  RootPlan,
} from "../fence/select/records.ts";
import { makeHome, runtimeRoot } from "./home.ts";
import type {
  CommandInput,
  CommandResult,
  CommandRun,
  CommandRunInput,
  InsideInput,
  InsideRecorder,
  InsideResult,
  PickedSandboxOptions,
  ProcessRun,
  ProcessRunInput,
  ProcessTurn,
  RunInput,
  SandboxOptions,
  SandboxPaths,
  SandboxRun,
  SlotReading,
} from "./records.ts";
import {
  type Collected,
  firstLine,
  packageRoot,
  runCollected,
  SANDBOX_SCRIPTS,
  shippedScript,
} from "./util.ts";

// The slot reading a result carries, held by the validator: the values as a record of strings, or the refusal;
// the compile is one-time, as the request module's calendar-day one.
const isSlotReading = new Ajv2020({ strict: true }).compile<SlotReading>({
  oneOf: [
    {
      type: "object",
      properties: { values: { type: "object", additionalProperties: { type: "string" } } },
      required: ["values"],
      additionalProperties: false,
    },
    {
      type: "object",
      properties: { refusal: { type: "string" } },
      required: ["refusal"],
      additionalProperties: false,
    },
  ],
});
const RUNS_DIR = "runs";
const INPUT_FILE = "input.json";
const RESULT_FILE = "result.json";
const LOG_DIR = "recorder";
const PACKAGE_DIR = "package";
const NODE_MODULES = "node_modules";
const BIN_LINKS = ".bin";
const PACKAGE_MANIFEST = "package.json";
const SCOPE_PREFIX = "@";

// The command program's result as its file spells it; the control inside is the repository's own reading.
const decodeCommandResult = Schema.decodeUnknownOption(
  Schema.Union([
    Schema.Struct({
      outcome: Schema.Literal("refused"),
      os: Schema.String,
      failure: Schema.String,
    }),
    Schema.Struct({
      outcome: Schema.Literal("ran"),
      os: Schema.String,
      check: Schema.optionalKey(Schema.Unknown),
      code: Schema.Int,
      stdout: Schema.String,
      stderr: Schema.String,
    }),
  ]),
);

/** An open sandbox: its paths, the fence it runs through, and the runs it takes until disposed. */
export interface Sandbox extends SandboxPaths, AsyncDisposable {
  /** The fence every run goes through. */
  readonly fence: Fence;

  /** Every backend probed on the way to `fence`, with the reason each one that failed did. */
  readonly probes: readonly FenceProbe[];

  /** Take one turn inside the fence; a session the plug-in wrote under `home` is what it continues. */
  run(input: RunInput): Promise<SandboxRun>;

  /** Drive one process of the plug-in's continuous run through every segment inside the fence, on a session that holds nothing yet. */
  drive(input: ProcessRunInput): Promise<ProcessRun>;

  /** Run the sandbox's binary once inside the fence with `args`, from the workspace, after the control, under the plug-in's variables over the sandbox's environment; no recorder listens. */
  command(input: CommandRunInput): Promise<CommandRun>;
}

// The npm package `dir` sits in, by path alone: the innermost node_modules entry above it, scoped or not. Nothing
// outside a node_modules tree, so a package.json above a bare binary (a home's, a project's) never makes it a package.
function npmPackageOf(dir: string): string | undefined {
  return ancestorDirectories(dir).find((current) => {
    const parent = dirname(current);
    const scoped = basename(parent).startsWith(SCOPE_PREFIX);

    return basename(scoped ? dirname(parent) : parent) === NODE_MODULES;
  });
}

// The platform package an npm launcher runs: npm installs the one of its optional dependencies built for this
// machine beside it, or hoisted above it, and the launcher resolves its package.json by name, so each one present
// is mounted at the first of node's search directories holding that manifest as a file, by that path, a link
// included. A package without a manifest declares none.
function installedOptionalDependencies(pkg: string): string[] {
  const manifest = join(pkg, PACKAGE_MANIFEST);
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(manifest, "utf8"));
  } catch (error) {
    if (isMissing(error)) return [];

    throw error;
  }

  const declared = isJsonObject(parsed) ? parsed.optionalDependencies : undefined;
  const names = isJsonObject(declared) ? Object.keys(declared) : [];
  const { resolve } = createRequire(manifest);

  return names.flatMap((name) => {
    const found = (resolve.paths(name) ?? [])
      .map((dir) => join(dir, name))
      .find((candidate) => isFileSync(join(candidate, PACKAGE_MANIFEST)));

    return found === undefined ? [] : [found];
  });
}

// What a fenced run reads the binary from, read-only, by the layout its real path `real` sits in. In one of the
// image's own bin directories the file alone, since the host's directory mounted over it would hide the image's
// node. A writable mount inside a read-only one (the cache, say) stays writable: docker and podman mount a parent
// before its children.
function binaryMounts(binary: Binary, real: string): string[] {
  if (binary.root !== undefined) return [realpathSync(binary.root)];

  const dir = dirname(real);
  const pkg = npmPackageOf(dir);
  // pnpm's command shim in node_modules/.bin is a script, no link: the node_modules it runs its launcher from, whole.
  if (pkg !== undefined && basename(pkg) === BIN_LINKS) return [dirname(pkg)];
  if (pkg !== undefined) return [pkg, ...installedOptionalDependencies(pkg)];

  return IMAGE_BIN_DIRS.has(dir) ? [real] : [dir];
}

/**
 * The mount table of a fenced run of `binary` over the sandbox's `root` and `runtimeDir`: the trees it must see
 * where they are (what a container binds at its own paths, and what a plan keeps under a fresh entry), none twice
 * and every path canonical but an npm launcher's platform package, mounted at the path the launcher resolves; the
 * launch's configured paths, shown at their spelling as the launcher resolved them; and the bundle, the package
 * root verbatim runs from, at a path of its own under the root, where verbatim's own scripts run from.
 *
 * A claim over the package root is fenced while the binary lives outside it. A binary that is a file of the bundle
 * (a plug-in's script shipped in the package, a launcher installed under the checkout) runs from its own path like
 * every binary, so the package root stands at its host path too and such a claim refuses by its name.
 *
 * A checkout holds its own node_modules, since its scripts run from the bundle's own mount; one borrowing an
 * ancestor's fails loudly, ERR_MODULE_NOT_FOUND from the control. The placement control's two scratch directories
 * stand in for the sandbox's, under the same parents, so the plan's verdict on a claim is the control's.
 */
export function mountsFor(
  root: string,
  runtimeDir: string,
  binary: Binary,
  configured: readonly Rebind[],
): FenceMounts {
  const cache = cacheRoot(process.env);
  const canonical = realpathSync(root);
  const beside = existsSync(cache) ? [runtimeDir, cache] : [runtimeDir];
  const writable = [canonical, ...beside.map((path) => realpathSync(path))];
  const bundle = { from: packageRoot(), at: join(canonical, PACKAGE_DIR) };
  const real = realpathSync(binary.path);
  const readOnly = within(bundle.from, real) ? [bundle.from] : [];
  for (const mount of binaryMounts(binary, real)) {
    const covered = [...writable, ...readOnly].some((covering) => within(covering, mount));
    if (!covered) readOnly.push(mount);
  }

  return { writable, readOnly, configured, bundle };
}

function parseRecorder(value: unknown): InsideRecorder | undefined {
  if (!isJsonObject(value) || typeof value.url !== "string" || typeof value.log !== "string") {
    return undefined;
  }

  if (value.check === undefined) return { url: value.url, log: value.log, check: undefined };

  const check = parseNetworkCheck(value.check);

  return check === undefined ? undefined : { url: value.url, log: value.log, check };
}

// The slot reading a result carries, as the inner program read it where the harness ran.
function parseSlots(value: unknown): SlotReading | undefined {
  return isSlotReading(value) ? value : undefined;
}

// A process run's turns as the result file carries them; none where the run took one turn; a malformed list is no result.
function parseTurns(value: unknown): readonly ProcessTurn[] | undefined | null {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) return null;

  const turns: ProcessTurn[] = [];
  for (const turn of value) {
    if (
      !isJsonObject(turn) ||
      typeof turn.calls !== "number" ||
      typeof turn.sessionHome !== "string"
    ) {
      return null;
    }
    turns.push({ calls: turn.calls, sessionHome: turn.sessionHome });
  }

  return turns;
}

function parseResult(value: unknown): InsideResult | undefined {
  if (!isJsonObject(value) || typeof value.os !== "string") return undefined;

  const { outcome, os, failure } = value;
  const recorder = parseRecorder(value.recorder);
  const slots = parseSlots(value.slots);
  const turns = parseTurns(value.turns);
  if (turns === null) return undefined;

  const onRecord = turns === undefined ? {} : { turns };
  if (outcome === "ran" && recorder !== undefined && slots !== undefined && failure === undefined) {
    return { outcome, os, recorder, slots, ...onRecord };
  }

  if (
    outcome === "stopped" &&
    recorder !== undefined &&
    slots !== undefined &&
    typeof failure === "string"
  ) {
    return { outcome, os, recorder, failure, slots, ...onRecord };
  }

  if (outcome === "refused" && value.recorder === undefined && typeof failure === "string") {
    return { outcome, os, failure };
  }

  return undefined;
}

// A control fits its fence when a fenced run carries a passing one and an unfenced run carries none.
function fittingCheck(check: NetworkCheck | undefined, fence: Fence): void {
  if (fence === "none" && check !== undefined)
    throw new Error(`a run under ${fence} carrying a control`);
  if (fence !== "none" && (check === undefined || !fenceHolds(check))) {
    throw new Error(`a run under ${fence} without the control it needs`);
  }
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
  fittingCheck(result.recorder.check, fence);

  return result;
}

function parseCommandResult(value: unknown): CommandResult | undefined {
  const decoded = decodeCommandResult(value);
  if (Option.isNone(decoded)) return undefined;
  const result = decoded.value;
  if (result.outcome === "refused") return result;

  const check = result.check === undefined ? undefined : parseNetworkCheck(result.check);
  if (result.check !== undefined && check === undefined) return undefined;
  const { check: _raw, ...ran } = result;

  return { ...ran, check };
}

/**
 * The command program's result as its file gives it back, checked against the fence the command went through, as
 * the inner program's is.
 *
 * @throws {Error} the value is not a result, or its control does not fit the fence
 */
export function commandResultOf(value: unknown, fence: Fence): CommandResult {
  const result = parseCommandResult(value);
  if (result === undefined) throw new Error("not a result the fenced command writes");
  if (result.outcome === "refused") return result;
  fittingCheck(result.check, fence);

  return result;
}

// The result file a fenced program wrote, read through `parse`; a program that wrote none ended before its own
// exit paths, so the outer spawn's exit and stderr are the evidence.
async function readResult<Result>(
  path: string,
  collected: Collected,
  parse: (value: unknown) => Result,
): Promise<Result> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (!isMissing(error)) throw error;

    throw new Error(
      `the fenced run wrote no result (exit ${collected.code}): ${firstLine(collected.stderr)}`,
    );
  }

  try {
    return parse(JSON.parse(text));
  } catch (error) {
    const reason = messageOf(error);
    throw new Error(`${path} (exit ${collected.code}): ${reason}: ${text}`);
  }
}

// The plan that shows the tree at the workspace the run claims, nothing when the workspace is the tree. The pick
// held the same plan over a scratch root, so a refusal here is a defect, named.
function planOf(
  paths: SandboxPaths,
  backend: FenceBackend,
  mounts: FenceMounts,
): RootPlan | undefined {
  if (paths.workspace === paths.tree) return undefined;

  const planned = planFor({
    at: paths.workspace,
    tree: paths.tree,
    root: paths.root,
    ...treesFor(backend.name, mounts),
  });
  if ("refused" in planned) {
    throw new Error(`no plan shows the workspace at ${paths.workspace}: ${planned.refused}`);
  }

  return planned;
}

// One shipped program to spawn through the fence: the script, its input, the run directory the input and the result
// go to, and how the result is read.
interface FencedSpawn<Result> {
  readonly script: string;
  readonly input: unknown;
  readonly runDir: string;
  readonly parse: (value: unknown) => Result;
}

// One shipped program spawned through the fence over the sandbox's mounts, its input written to the run directory
// and its result read back from there through `parse`.
async function spawnInside<Result>(
  options: PickedSandboxOptions,
  backend: FenceBackend,
  paths: SandboxPaths,
  spawn: FencedSpawn<Result>,
): Promise<{ readonly collected: Collected; readonly result: Result }> {
  const { script, input, runDir, parse } = spawn;
  const mounts = mountsFor(paths.root, paths.runtimeDir, options.binary, options.configured);
  await mkdir(runDir, { recursive: true });
  // The bundle's mount point is made here, under the temp root, so no fence makes one on this host.
  await mkdir(mounts.bundle.at, { recursive: true });
  const inputPath = join(runDir, INPUT_FILE);
  const resultPath = join(runDir, RESULT_FILE);
  await writeFile(inputPath, JSON.stringify(input));

  // The outer spawn starts in the tree, which stands on this host; the fence moves the program onto the claim.
  const plan = planOf(paths, backend, mounts);
  const argv = backend.wrap({
    script: shippedScript(script),
    args: [inputPath, resultPath],
    cwd: paths.workspace,
    ...(plan === undefined ? {} : { plan }),
    mounts,
  });
  const collected = await runCollected(argv, {
    cwd: paths.tree,
    env: process.env,
    ownGroup: true,
  });

  return { collected, result: await readResult(resultPath, collected, parse) };
}

async function runOnce(
  options: PickedSandboxOptions,
  backend: FenceBackend,
  paths: SandboxPaths,
  runDir: string,
  input: RunInput | ProcessRunInput,
  callsBefore: number,
): Promise<SandboxRun & { readonly turns?: readonly ProcessTurn[] }> {
  const inside: InsideInput = {
    harness: options.harness.name,
    binary: options.binary,
    model: options.model,
    ...(options.provider === undefined ? {} : { provider: options.provider }),
    fence: backend.name,
    paths,
    logDirectory: join(runDir, LOG_DIR),
    run: input,
    callsBefore,
    zone: processZone(),
  };
  const { collected, result } = await spawnInside(options, backend, paths, {
    script: SANDBOX_SCRIPTS.inside,
    input: inside,
    runDir,
    parse: (value) => insideResultOf(value, backend.name),
  });
  if (result.outcome === "refused") throw new Error(result.failure);

  return {
    paths,
    fence: backend.name,
    os: result.os,
    recorderUrl: result.recorder.url,
    check: result.recorder.check,
    calls: await readLog(result.recorder.log),
    slots: result.slots,
    exitCode: collected.code,
    stdout: collected.stdout,
    stderr: collected.stderr,
    requestsLog: result.recorder.log,
    ...(result.turns === undefined ? {} : { turns: result.turns }),
  };
}

// The binary by its real path, which the mounts and the inner program both take, resolved once per sandbox.
function withCanonicalBinary<O extends PickedSandboxOptions>(options: O): O {
  return { ...options, binary: { ...options.binary, path: realpathSync(options.binary.path) } };
}

// The pick's placement control over a claim, its runtime directory a scratch one of the sandbox's kind, gone with
// the pick.
async function pickOver(
  options: SandboxOptions,
  binary: Binary,
): Promise<Awaited<ReturnType<typeof pickFence>>> {
  if (options.workspaceAt === undefined) return pickFence(options.fence, options.notice);

  using runtime = runtimeRoot();
  const at = options.workspaceAt;
  const mounts = (scratch: string) => mountsFor(scratch, runtime.path, binary, options.configured);

  return await pickFence(options.fence, options.notice, { at, mounts });
}

// The temp tree made and seeded under the picked fence, with the binary already canonical; `claim` is the path the
// pick was asked to show the tree at, which the workspace is then laid for, and none where no run claimed one.
async function openCanonicalSandbox(
  picked: PickedFence,
  canonical: PickedSandboxOptions,
  claim: string | undefined,
): Promise<Sandbox> {
  await using stack = new AsyncDisposableStack();
  const home = stack.use(
    await makeHome(
      canonical.homeLayout,
      canonical.harness.launch.homeUnder,
      canonical.files,
      claim,
    ),
  );
  const { paths } = home;
  await canonical.harness.launch.seed(paths.home);

  const kept = stack.move();
  let runs = 0;
  let calls = 0;
  // Every run, a turn's or a process's, takes the next run directory; the recorder numbers every call it logs, so
  // the next run's recorder continues from this run's.
  const next = async (input: RunInput | ProcessRunInput) => {
    runs += 1;
    const run = await runOnce(
      canonical,
      picked.backend,
      paths,
      join(paths.root, RUNS_DIR, String(runs)),
      input,
      calls,
    );
    calls += run.calls.length;

    return run;
  };

  // A command takes a run directory of its own too; it logs no call, so the count stands. The binary is spawned by
  // its canonical path, the one the mounts bind: an installed launcher may be a link the fence never shows.
  const command = async (input: CommandRunInput): Promise<CommandRun> => {
    runs += 1;
    const { backend } = picked;
    const { args, ...rest } = input;
    const handed: CommandInput = {
      ...rest,
      argv: [canonical.binary.path, ...args],
      fence: backend.name,
      paths,
      zone: processZone(),
    };
    const { result } = await spawnInside(canonical, backend, paths, {
      script: SANDBOX_SCRIPTS.command,
      input: handed,
      runDir: join(paths.root, RUNS_DIR, String(runs)),
      parse: (value) => commandResultOf(value, backend.name),
    });
    if (result.outcome === "refused") throw new Error(result.failure);

    const { outcome: _outcome, ...ran } = result;

    return { fence: backend.name, ...ran };
  };

  return {
    ...paths,
    fence: picked.backend.name,
    probes: picked.probes,
    run: (input) => next(input),
    drive: async (input): Promise<ProcessRun> => {
      const { turns, ...run } = await next(input);

      return { ...run, turns: turns ?? [] };
    },
    command,
    [Symbol.asyncDispose]: () => kept.disposeAsync(),
  };
}

/**
 * Make and seed the temp tree under a fence already picked with no path claimed, and hand back the sandbox to run
 * turns in; the workspace sits at its own path under the temp root.
 *
 * @throws {Error} the tree could not be made, or the plug-in's seed failed; nothing is left behind
 */
export function openPickedSandbox(
  picked: PickedFence,
  options: PickedSandboxOptions,
): Promise<Sandbox> {
  return openCanonicalSandbox(picked, withCanonicalBinary(options), undefined);
}

/**
 * Pick the fence, make and seed the temp tree, and hand back the sandbox to run turns in. A `workspaceAt` is asked
 * of the pick, which refuses when no fence shows the tree there; the workspace is then laid for that path.
 *
 * @throws {Error} the named fence does not work here, no fence shows the tree at `workspaceAt`, the tree could not
 *   be made, or the plug-in's seed failed; nothing is left behind
 */
export async function openSandbox(options: SandboxOptions): Promise<Sandbox> {
  const canonical = withCanonicalBinary(options);
  const picked = await pickOver(options, canonical.binary);

  return openCanonicalSandbox(picked, canonical, options.workspaceAt);
}
