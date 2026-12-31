// The public surface, pinned from outside the repository: the package packed as npm would publish it, its tarball
// extracted into a scratch consumer where only TypeScript and Node's types sit beside it, imported under node with
// the expected values, typed and declaration-emitted under tsc (so a result type the entry forgot to export, or a
// type taken from any other package, fails there), and run on a fixture against the source's own answer.
import { expect, setDefaultTimeout, test } from "bun:test";
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempDisposableSync,
  readdirSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { extract } from "tar";
import * as api from "../../src/api/index.ts";
import { scaled } from "../helpers/host/constants.ts";

setDefaultTimeout(scaled(180_000));

const REPO_ROOT = resolve(import.meta.dir, "..", "..");
const BUILD = join(REPO_ROOT, "scripts", "build.ts");
const FIXTURE = join(REPO_ROOT, "tests", "fixtures", "atif", "text-turn.atif.jsonl");
const PACKED_FILES = [
  "package.json",
  "README.md",
  "LICENSE.md",
  "GAPS.md",
  "THIRD_PARTY_NOTICES.md",
];
// The shipped folder beside them, the gaps pages the index links, copied whole.
const PACKED_FOLDERS = ["gaps"];
const CONSUMER_DEPENDENCIES = ["typescript", join("@types", "node")];
const SURFACE = [
  "AtifError",
  "CalendarDayError",
  "ConcurrencyError",
  "DEFAULT_TURN",
  "InexactProfileError",
  "MismatchedHarnessError",
  "MissingModelError",
  "MissingProfileError",
  "NoFenceError",
  "PROBE_MODEL",
  "StaleProfileError",
  "TurnExitError",
  "UnsupportedFieldsError",
  "UnwritableDocumentError",
  "VERIFY_STEPS",
  "WriteAfterDropError",
  "calendarDay",
  "concurrencyOf",
  "droppedBefore",
  "from",
  "gapKinds",
  "harnesses",
  "inventory",
  "parseHarnessRef",
  "prefetch",
  "printHarnessRef",
  "printKeyModel",
  "printModel",
  "printProfileKey",
  "printUnstableRow",
  "profileCheck",
  "profileShow",
  "renderRequest",
  "request",
  "requestCheck",
  "requestMap",
  "resolveHarness",
  "serializeAtif",
  "to",
  "verifiedClause",
  "verifiedClauseFor",
  "verify",
  "withDropped",
  "writeAtif",
];
const TURN = { type: "user", text: "continue" } as const;

// The consumer's one module, typed by tsc with declaration emit and run on the built entry.
//
// Typed, so a type the entry forgot to export on one of these paths fails the emit: a wrapper per operation naming
// its options type, helpers returning nested fields (the profile's prompt, tool-result framing, and live requests;
// a request's reasoning params and a message's role; a document's meta and a step; a field of each error type).
//
// Typed too: helpers naming every exported result record directly, each arm of a union a consumer narrows (a
// prefetch outcome on `built`), and the four operations that take a document in memory as `atif` given one.
//
// Run: one request on the fixture and placement named on its command line, the result printed for the comparison.
// The run is node's, the one a consumer has, which the unit job installs at the engines floor.
const CONSUMER_MODULE = `
import {
  type AtifError,
  type Binary,
  type CalendarDayError,
  type BinaryState,
  type ConcurrencyError,
  type DerivedRequestOptions,
  type DiffEntry,
  type Drift,
  type FirstTurnFraming,
  from,
  type FromOptions,
  harnesses,
  type HarnessStatus,
  type InexactProfileError,
  type Inventory,
  inventory,
  type MissingModelError,
  prefetch,
  type BuiltOutcome,
  type PrefetchOptions,
  type PrefetchOutcome,
  type PrefetchOutcomes,
  type StandingOutcome,
  profileCheck,
  type ProfileCheckOptions,
  profileShow,
  type ProfileShowOptions,
  renderRequest,
  type RenderRequestOptions,
  request,
  requestCheck,
  requestMap,
  type Alignment,
  type Remainder,
  type RequestCheckOptions,
  type RequestMapOptions,
  type RequestMapResult,
  type RequestOptions,
  type RequestResult,
  type ResolvedHarness,
  resolveHarness,
  type ResolveHarnessOptions,
  serializeAtif,
  type SerializeAtifOptions,
  type SessionDocument,
  to,
  type ToOptions,
  type ToResult,
  type TurnExitError,
  type UnsupportedField,
  verify,
  type VerifyLayout,
  type Verdict,
  type VerifyOptions,
  type VerifyResult,
  type VerifySteps,
  type Workspace,
  writeAtif,
  type WriteAtifOptions,
} from "@vivswan/verbatim";

export const wrapped = {
  to: (options: ToOptions) => to(options),
  from: (options: FromOptions) => from(options),
  request: (options: RequestOptions) => request(options),
  requestCheck: (options: RequestCheckOptions) => requestCheck(options),
  requestMap: (options: RequestMapOptions) => requestMap(options),
  renderRequest: (options: RenderRequestOptions) => renderRequest(options),
  prefetch: (options: PrefetchOptions) => prefetch(options),
  profileCheck: (options: ProfileCheckOptions) => profileCheck(options),
  profileShow: (options: ProfileShowOptions) => profileShow(options),
  resolveHarness: (options: ResolveHarnessOptions) => resolveHarness(options),
  harnesses: () => harnesses(),
  inventory: () => inventory(),
  serializeAtif: (options: SerializeAtifOptions) => serializeAtif(options),
  writeAtif: (options: WriteAtifOptions) => writeAtif(options),
  verify: (options: VerifyOptions) => verify(options),
};

export const nested = {
  prompt: async (options: ProfileShowOptions) => (await profileShow(options)).prompt,
  framing: async (options: ProfileShowOptions) => (await profileShow(options)).wrapping.tool_result,
  live: async (options: ProfileShowOptions) => (await profileShow(options)).request,
  reasoning: async (options: RequestOptions) => (await request(options)).request.params.reasoning,
  role: async (options: RequestOptions) => (await request(options)).request.messages?.[0]?.role,
  meta: async (options: FromOptions) => (await from(options)).trajectory.meta,
  step: async (options: FromOptions) => (await from(options)).trajectory.trajectories[0]?.steps[0],
  rule: (error: AtifError) => error.rule,
  text: (error: CalendarDayError) => error.text,
  nameless: (error: MissingModelError) => error.name,
  inexact: (error: InexactProfileError) => error.message,
  refused: (error: ConcurrencyError) => error.message,
  detail: (error: TurnExitError) => error.detail,
};

export const records = {
  settled: (options: ResolveHarnessOptions): Promise<ResolvedHarness> => resolveHarness(options),
  binary: async (options: ResolveHarnessOptions): Promise<Binary | undefined> =>
    (await resolveHarness(options)).binary,
  drift: (options: ProfileCheckOptions): Promise<Drift> => profileCheck(options),
  firstTurn: async (options: ProfileShowOptions): Promise<FirstTurnFraming> =>
    (await profileShow(options)).wrapping.first_turn,
  entry: async (options: ProfileCheckOptions): Promise<DiffEntry | undefined> =>
    (await profileCheck(options)).entries[0],
  remainder: (options: RequestCheckOptions): Promise<Remainder> => requestCheck(options),
  mapped: (options: RequestMapOptions): Promise<RequestMapResult> => requestMap(options),
  alignment: async (options: RequestMapOptions): Promise<Alignment> =>
    (await requestMap(options)).alignment,
  outcome: (options: PrefetchOptions): Promise<PrefetchOutcomes> => prefetch(options),
  built: (outcome: PrefetchOutcome): BuiltOutcome | undefined => (outcome.built ? outcome : undefined),
  standing: (outcome: PrefetchOutcome): StandingOutcome | undefined =>
    outcome.built ? undefined : outcome,
  kept: (outcome: PrefetchOutcome): string | undefined => (outcome.built ? outcome.kept : undefined),
  statuses: (): Promise<readonly HarnessStatus[]> => harnesses(),
  state: async (): Promise<BinaryState | undefined> => (await harnesses())[0]?.binary,
  cache: (): Promise<Inventory> => inventory(),
  written: (options: ToOptions): Promise<ToResult> => to(options),
  workspace: async (options: ToOptions): Promise<Workspace> => (await to(options)).workspace,
  dropped: async (options: ToOptions): Promise<UnsupportedField | undefined> =>
    (await to(options)).dropped[0],
  verified: (options: VerifyOptions): Promise<VerifyResult> => verify(options),
  verdict: async (options: VerifyOptions): Promise<Verdict<"lay">> => (await verify(options)).steps.lay,
  verdicts: async (options: VerifyOptions): Promise<VerifySteps> => (await verify(options)).steps,
  layout: async (options: VerifyOptions): Promise<VerifyLayout> => (await verify(options)).layout,
};

export const inMemory = {
  written: (document: SessionDocument, options: ToOptions): Promise<ToResult> =>
    to({ ...options, atif: document }),
  derived: (document: SessionDocument, options: DerivedRequestOptions): Promise<RequestResult> =>
    request({ ...options, atif: document }),
  checked: async (read: FromOptions, options: RequestCheckOptions): Promise<Remainder> =>
    requestCheck({ ...options, atif: await from(read) }),
  mapped: (document: SessionDocument, options: RequestMapOptions): Promise<RequestMapResult> =>
    requestMap({ ...options, atif: document }),
};

const [atif, home, workspace] = process.argv.slice(2) as [string, string, string];
const harness = await resolveHarness({ harness: { name: "example" } });
const result = await request({ harness, atif, turn: { type: "user", text: "continue" }, home, workspace });
process.stdout.write(JSON.stringify(result));
`;
const CONSUMER_TSCONFIG = {
  compilerOptions: {
    module: "nodenext",
    moduleResolution: "nodenext",
    target: "esnext",
    strict: true,
    declaration: true,
    emitDeclarationOnly: true,
    outDir: "out",
    types: ["node"],
  },
  files: ["main.ts"],
};

interface Run {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** Empty for a clean exit, else the exit code with the child's stderr. */
function failure(run: Run): string {
  return run.code === 0 ? "" : `exit ${run.code}: ${run.stderr}`;
}

function run(argv: readonly string[], cwd: string, env: Readonly<Record<string, string>>): Run {
  const child = Bun.spawnSync([...argv], {
    cwd,
    env: { ...process.env, ...env },
    stdout: "pipe",
    stderr: "pipe",
  });

  return {
    code: child.exitCode ?? -1,
    stdout: child.stdout.toString(),
    stderr: child.stderr.toString(),
  };
}

// The package as it would be published: the repository's own manifest and shipped pages beside a fresh dist/,
// packed by bun into the tarball npm would publish.
function packedTarball(root: string): string {
  const pkg = join(root, "pkg");
  mkdirSync(pkg);
  for (const file of PACKED_FILES) copyFileSync(join(REPO_ROOT, file), join(pkg, file));
  for (const folder of PACKED_FOLDERS) {
    cpSync(join(REPO_ROOT, folder), join(pkg, folder), { recursive: true });
  }
  const build = run([process.execPath, BUILD, join(pkg, "dist")], REPO_ROOT, {});
  if (build.code !== 0) throw new Error(`build exited ${build.code}: ${build.stderr}`);

  const pack = run([process.execPath, "pm", "pack", "--destination", root], pkg, {});
  if (pack.code !== 0) throw new Error(`pack exited ${pack.code}: ${pack.stderr}`);
  const tarball = readdirSync(root).find((entry) => entry.endsWith(".tgz"));
  if (tarball === undefined) throw new Error(`no tarball under ${root}: ${pack.stdout}`);

  return join(root, tarball);
}

// A package of its own: the tarball extracted where an install would put it, and the repository's own typescript
// and @types/node linked beside it (the two a TypeScript consumer adds), nothing else, so the runtime dependencies
// the bundle inlines are absent and a type the declarations take from any other package fails here.
async function consumerPackage(root: string, tarball: string): Promise<string> {
  const consumer = join(root, "consumer");
  const installed = join(consumer, "node_modules", "@vivswan", "verbatim");
  mkdirSync(installed, { recursive: true });
  await extract({ file: tarball, cwd: installed, strip: 1 });
  for (const dependency of CONSUMER_DEPENDENCIES) {
    const target = join(consumer, "node_modules", dependency);
    mkdirSync(join(target, ".."), { recursive: true });
    symlinkSync(join(REPO_ROOT, "node_modules", dependency), target);
  }
  writeFileSync(
    join(consumer, "package.json"),
    JSON.stringify({ name: "consumer", type: "module" }),
  );
  writeFileSync(join(consumer, "tsconfig.json"), JSON.stringify(CONSUMER_TSCONFIG));
  writeFileSync(join(consumer, "main.ts"), CONSUMER_MODULE);

  return consumer;
}

test("from a package outside the repository, the built entry imports under node with the surface, types under tsc, and gives the request the source gives", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-package-test-"));
  const consumer = await consumerPackage(scratch.path, packedTarball(scratch.path));
  const tsc = join(consumer, "node_modules", "typescript", "bin", "tsc");
  const cache = join(scratch.path, "cache");
  const home = join(scratch.path, "home");
  const workspace = join(scratch.path, "workspace");
  mkdirSync(home);
  mkdirSync(workspace);

  const imported = run(
    [
      "node",
      "-e",
      'import("@vivswan/verbatim").then((m) => process.stdout.write(JSON.stringify(Object.keys(m).sort())))',
    ],
    consumer,
    {},
  );
  const typed = run([process.execPath, tsc, "-p", join(consumer, "tsconfig.json")], consumer, {});
  const ran = run(["node", join(consumer, "main.ts"), FIXTURE, home, workspace], consumer, {
    XDG_CACHE_HOME: cache,
  });

  // A failed child names itself by its stderr; a clean one may print warnings there, which are not read.
  expect(failure(imported)).toBe("");
  expect(JSON.parse(imported.stdout)).toEqual(SURFACE);
  expect(`${typed.stdout}${typed.stderr}`).toBe("");
  expect(typed.code).toBe(0);
  expect(failure(ran)).toBe("");

  // The source reads the profile the built entry wrote into the scratch cache, so the two answers share one profile.
  const previous = process.env.XDG_CACHE_HOME;
  process.env.XDG_CACHE_HOME = cache;
  try {
    const source = await api.request({
      harness: await api.resolveHarness({ harness: { name: "example" } }),
      atif: FIXTURE,
      turn: TURN,
      home,
      workspace,
    });
    expect(JSON.parse(ran.stdout)).toEqual(JSON.parse(JSON.stringify(source)));
  } finally {
    if (previous === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = previous;
  }
});
