// The public surface, pinned from outside the repository: the package packed as npm would publish it, its tarball
// extracted into a scratch consumer where only TypeScript and Node's types sit beside it, typed and
// declaration-emitted under tsc (so a result type the entry forgot to export, or a type taken from any other
// package, fails there), and run under node on a fixture against the source's own answer.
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
import { join } from "node:path";
import { extract } from "tar";
import { REPO_ROOT } from "../../../scripts/bundle_entries.ts";
import * as api from "../../../src/api/entry/index.ts";
import { type Collected, runCollectedSync } from "../../../src/sandbox/process/util.ts";
import { SHIPPED_RUNTIME } from "../../helpers/host/child.ts";
import { withVariable } from "../../helpers/host/env.ts";
import { BUILD_CAP } from "../../helpers/profile/constants.ts";
import { builtDist, PACKAGE_BUILD_CAP } from "../../helpers/repo/build.ts";

// The first use packs the package, then builds the fenced example profile, so one test holds both caps.
setDefaultTimeout(PACKAGE_BUILD_CAP + BUILD_CAP);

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
const TURN = { type: "user", text: "continue" } as const;

// The consumer's one module, typed by tsc with declaration emit and run on the built entry.
//
// Typed, so a type the entry forgot to export on one of these paths fails the emit: a wrapper per operation naming
// its options type, helpers returning nested fields (the profile's prompt, tool-result framing, and live requests;
// a request's reasoning params and a message's role; a document's meta and a step; a field of each error type).
//
// Typed too: helpers naming every exported result record directly, each arm of a union a consumer narrows (a
// build outcome on `built`), the four operations that take a document in memory as `atif` given one, a diff
// entry's keys with the type inferred, so a field declared through an unexported name fails the emit, and a
// reading's two unions.
//
// Run: one request on the fixture and placement named on its command line, the result printed for the comparison.
// The run is node's, the one a consumer has, which the unit job installs at the engines floor.
const CONSUMER_MODULE = `
import {
  type AtifError,
  type Binary,
  type CalendarDayError,
  type BinaryState,
  type CheckVerdict,
  type ConcurrencyError,
  type ContinuousHistoryError,
  type ContinuousLiveError,
  type DerivedRequestOptions,
  type DiffEntry,
  type Drift,
  type FirstTurnFraming,
  from,
  type FromOptions,
  harnesses,
  type HarnessStatus,
  HISTORIES,
  type History,
  type HomeOwnedCount,
  type InexactProfileError,
  type Inventory,
  inventory,
  type LauncherLeaf,
  type LiftedMessage,
  type LiftedPlace,
  type MissingModelError,
  type MemberName,
  type OpenGap,
  openUnder,
  profileBuild,
  type BuiltOutcome,
  type ProfileBuildOptions,
  type ProfileBuildOutcome,
  type ProfileBuildOutcomes,
  type StoredOutcome,
  profileCheck,
  type ProfileCheckOptions,
  profileShow,
  type ProfileShowOptions,
  printSetAside,
  type Reading,
  type ReadingHome,
  type ReadingKind,
  readings,
  type ReadingsOptions,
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
  sessionDocumentOf,
  type SessionDocument,
  type SetAsideClasses,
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
  type RequestKeys,
  type UndeclaredSiteGap,
  UNDECLARED_SITE_KIND,
  type UnverifiedGap,
  type WireLeaf,
  type WireLeafPath,
} from "@vivswan/verbatim";

export const rows = {
  site: (gap: UnverifiedGap): gap is UndeclaredSiteGap => gap.kind === UNDECLARED_SITE_KIND,
  wire: (gap: UnverifiedGap): WireLeaf | undefined => gap.wire,
  leaf: (wire: WireLeaf): WireLeafPath => wire.leaf,
  keys: (wire: WireLeaf): RequestKeys => wire.request,
  member: (wire: WireLeaf): MemberName | undefined =>
    wire.request[0] === "members" ? wire.request[1] : undefined,
};

export const wrapped = {
  to: (options: ToOptions) => to(options),
  from: (options: FromOptions) => from(options),
  request: (options: RequestOptions) => request(options),
  requestCheck: (options: RequestCheckOptions) => requestCheck(options),
  requestMap: (options: RequestMapOptions) => requestMap(options),
  renderRequest: (options: RenderRequestOptions) => renderRequest(options),
  profileBuild: (options: ProfileBuildOptions) => profileBuild(options),
  profileCheck: (options: ProfileCheckOptions) => profileCheck(options),
  profileShow: (options: ProfileShowOptions) => profileShow(options),
  resolveHarness: (options: ResolveHarnessOptions) => resolveHarness(options),
  harnesses: () => harnesses(),
  inventory: () => inventory(),
  serializeAtif: (options: SerializeAtifOptions) => serializeAtif(options),
  writeAtif: (options: WriteAtifOptions) => writeAtif(options),
  verify: (options: VerifyOptions) => verify(options),
  printSetAside: (classes: SetAsideClasses) => printSetAside(classes),
  readings: (options: ReadingsOptions) => readings(options),
};

export const nested = {
  prompt: async (options: ProfileShowOptions) => (await profileShow(options)).prompt,
  framing: async (options: ProfileShowOptions) => (await profileShow(options)).wrapping.tool_result,
  live: async (options: ProfileShowOptions) => (await profileShow(options)).request,
  reasoning: async (options: RequestOptions) => (await request(options)).request.params.reasoning,
  role: async (options: RequestOptions) => (await request(options)).request.messages?.[0]?.role,
  meta: async (options: FromOptions) => (await sessionDocumentOf(await from(options))).trajectory.meta,
  step: async (options: FromOptions) => (await sessionDocumentOf(await from(options))).trajectory.trajectories[0]?.steps[0],
  rule: (error: AtifError) => error.rule,
  text: (error: CalendarDayError) => error.text,
  nameless: (error: MissingModelError) => error.name,
  inexact: (error: InexactProfileError) => error.message,
  refused: (error: ConcurrencyError) => error.message,
  resumedOnly: (error: ContinuousHistoryError) => error.message,
  liveResumed: (error: ContinuousLiveError) => error.message,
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
  leafKeys: (entry: DiffEntry) => entry.keys,
  remainder: (options: RequestCheckOptions): Promise<Remainder> => requestCheck(options),
  mapped: (options: RequestMapOptions): Promise<RequestMapResult> => requestMap(options),
  alignment: async (options: RequestMapOptions): Promise<Alignment> =>
    (await requestMap(options)).alignment,
  outcome: (options: ProfileBuildOptions): Promise<ProfileBuildOutcomes> => profileBuild(options),
  built: (outcome: ProfileBuildOutcome): BuiltOutcome | undefined => (outcome.built ? outcome : undefined),
  standing: (outcome: ProfileBuildOutcome): StoredOutcome | undefined =>
    outcome.built ? undefined : outcome,
  kept: (outcome: ProfileBuildOutcome): string | undefined => (outcome.built ? outcome.kept : undefined),
  statuses: (): Promise<readonly HarnessStatus[]> => harnesses(),
  state: async (): Promise<BinaryState | undefined> => (await harnesses())[0]?.binary,
  cache: (): Promise<Inventory> => inventory(),
  histories: (): readonly History[] => HISTORIES,
  open: async (options: ProfileShowOptions, history: History): Promise<readonly OpenGap[]> =>
    openUnder(await profileShow(options), history),
  written: (options: ToOptions): Promise<ToResult> => to(options),
  workspace: async (options: ToOptions): Promise<Workspace> => (await to(options)).workspace,
  dropped: async (options: ToOptions): Promise<UnsupportedField | undefined> =>
    (await to(options)).dropped[0],
  verified: (options: VerifyOptions): Promise<VerifyResult> => verify(options),
  verdict: async (options: VerifyOptions): Promise<Verdict<"lay">> => (await verify(options)).steps.lay,
  verdicts: async (options: VerifyOptions): Promise<VerifySteps> => (await verify(options)).steps,
  check: async (options: VerifyOptions): Promise<CheckVerdict> => (await verify(options)).steps.check,
  owned: async (options: VerifyOptions): Promise<readonly HomeOwnedCount[]> => {
    const check = (await verify(options)).steps.check;

    return check.outcome === "skipped" ? [] : check.homeOwned;
  },
  launcherOwned: async (options: VerifyOptions): Promise<readonly LauncherLeaf[]> => {
    const check = (await verify(options)).steps.check;

    return check.outcome === "skipped" ? [] : check.launcherOwned;
  },
  lifted: async (options: VerifyOptions): Promise<readonly LiftedPlace[]> => {
    const check = (await verify(options)).steps.check;

    return check.outcome === "skipped" ? [] : check.lifted;
  },
  liftedMessages: async (options: RequestCheckOptions): Promise<readonly LiftedMessage[]> =>
    (await requestCheck(options)).lifted,
  layout: async (options: VerifyOptions): Promise<VerifyLayout> => (await verify(options)).layout,
  read: (options: ReadingsOptions): readonly Reading[] => readings(options),
  readUnder: (reading: Reading): ReadingHome => reading.home,
  readAs: (reading: Reading): ReadingKind => reading.kind,
};

export const inMemory = {
  written: (document: SessionDocument, options: ToOptions): Promise<ToResult> =>
    to({ ...options, atif: document }),
  derived: (document: SessionDocument, options: DerivedRequestOptions): Promise<RequestResult> =>
    request({ ...options, atif: document }),
  checked: async (read: FromOptions, options: RequestCheckOptions): Promise<Remainder> =>
    requestCheck({ ...options, atif: await sessionDocumentOf(await from(read)) }),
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

/** Empty for a clean exit, else the exit code with the child's stderr. */
function failure(run: Collected): string {
  return run.code === 0 ? "" : `exit ${run.code}: ${run.stderr}`;
}

// A child in this process's environment with `env` over it, its streams collected.
function run(
  argv: readonly string[],
  cwd: string,
  env: Readonly<Record<string, string>>,
): Collected {
  return runCollectedSync(argv, { cwd, env: { ...process.env, ...env } });
}

// The package as it would be published: the repository's own manifest and shipped pages beside a copy of the run's
// one build, packed by bun into the tarball npm would publish.
async function packedTarball(root: string): Promise<string> {
  const pkg = join(root, "pkg");
  mkdirSync(pkg);
  for (const file of PACKED_FILES) copyFileSync(join(REPO_ROOT, file), join(pkg, file));
  for (const folder of PACKED_FOLDERS) {
    cpSync(join(REPO_ROOT, folder), join(pkg, folder), { recursive: true });
  }
  cpSync(await builtDist(), join(pkg, "dist"), { recursive: true });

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

test("from a package outside the repository, the built entry types under tsc and gives the request under node the source gives", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-package-test-"));
  const consumer = await consumerPackage(scratch.path, await packedTarball(scratch.path));
  const tsc = join(consumer, "node_modules", "typescript", "bin", "tsc");
  const cache = join(scratch.path, "cache");
  const home = join(scratch.path, "home");
  const workspace = join(scratch.path, "workspace");
  mkdirSync(home);
  mkdirSync(workspace);

  const typed = run([process.execPath, tsc, "-p", join(consumer, "tsconfig.json")], consumer, {});
  const ran = run(
    [SHIPPED_RUNTIME, join(consumer, "main.ts"), FIXTURE, home, workspace],
    consumer,
    {
      XDG_CACHE_HOME: cache,
    },
  );

  // A failed child names itself by its stderr; a clean one may print warnings there, which are not read.
  expect(`${typed.stdout}${typed.stderr}`).toBe("");
  expect(typed.code).toBe(0);
  expect(failure(ran)).toBe("");

  // The source reads the profile the built entry wrote into the scratch cache, so the two answers share one profile.
  const source = await withVariable("XDG_CACHE_HOME", cache, async () =>
    api.request({
      harness: await api.resolveHarness({ harness: { name: "example" } }),
      atif: FIXTURE,
      turn: TURN,
      home,
      workspace,
    }),
  );
  expect(JSON.parse(ran.stdout)).toEqual(JSON.parse(JSON.stringify(source)));
});
