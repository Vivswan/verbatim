// `request` through the library: the model defaults to the trajectory's and a caller's wins, the body is the request
// rendered through the plug-in's dialect, `requestCheck` names the version beside the remainder, every path refuses
// what the store refuses as `to` does or drops and lists it when asked, a document in memory gives its file's
// request on every path, and a date exists only as `calendarDay` parses it.
import {
  afterAll,
  beforeAll,
  expect,
  onTestFinished,
  setDefaultTimeout,
  setSystemTime,
  spyOn,
  test,
  vi,
} from "bun:test";
import {
  cpSync,
  existsSync,
  mkdtempDisposableSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { mkdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { setIn, setInUnsafe, updateIn } from "@thi.ng/paths";
import { escapeRegExp, omit } from "es-toolkit";
import { outputJson, readJson, writeJson } from "fs-extra/esm";
import { split } from "shlex";
import {
  CalendarDayError,
  ContinuousLiveError,
  calendarDay,
  from,
  InexactProfileError,
  MissingModelError,
  NoFenceError,
  profileBuild,
  type ResolvedHarness,
  renderRequest,
  request,
  requestCheck,
  requestMap,
  resolveHarness,
  TurnExitError,
  to,
  UnsupportedFieldsError,
  UnwritableDocumentError,
  writeAtif,
} from "../../../src/api/entry/index.ts";
import { callerCoordinates } from "../../../src/api/profile/harnesses.ts";
import {
  callerAlignmentOf,
  callerOrigin,
  callerPlaced,
  callerText,
} from "../../../src/api/request/request.ts";
import { modelOf, rootTrajectory, stepIdAt } from "../../../src/atif/document/model.ts";
import {
  ATIF_SCHEMA_VERSION,
  type AtifTrajectory,
  type ContentPart,
  type ModelMetadata,
  type Step,
  VERBATIM_EXTENSION_NAMESPACE,
} from "../../../src/atif/document/records.ts";
import { readAtifFile } from "../../../src/atif/v2/read.ts";
import { writeAtifFile } from "../../../src/atif/v2/write.ts";
import { harness as claudeCodeHarness } from "../../../src/harnesses/claude-code/harness/harness.ts";
import { readSession as readClaudeCodeSession } from "../../../src/harnesses/claude-code/session/read.ts";
import {
  droppedBefore,
  ExternalRunError,
} from "../../../src/harnesses/contract/harness/harness.ts";
import { HARNESSES } from "../../../src/harnesses/contract/harness/registry.ts";
import { sessionDocumentOf } from "../../../src/harnesses/contract/records/stream.ts";
import {
  pathUnder,
  stripFields,
  withoutFields,
} from "../../../src/harnesses/contract/walk/paths.ts";
import { harness as exampleHarness } from "../../../src/harnesses/example/harness/harness.ts";
import {
  HOOK_EVENT,
  HOOKS_FILE,
  MODEL_VAR,
} from "../../../src/harnesses/example/harness/records.ts";
import { CONFIG_PATH, OWN_PROVIDER } from "../../../src/harnesses/opencode/harness/provider.ts";
import { buildProfile } from "../../../src/profile/build/build.ts";
import { localDate } from "../../../src/profile/measure/slots.ts";
import {
  agentStep,
  childTrajectory,
  document,
  toolAction,
  underModel,
  userStep,
} from "../../../src/profile/probe/suite/util.ts";
import { cachedBinary } from "../../../src/profile/store/binaries.ts";
import {
  binaryDir,
  cacheRoot,
  type Profile,
  profileOf,
} from "../../../src/profile/store/records.ts";
import { readProfile, storedProfile, writeProfile } from "../../../src/profile/store/store.ts";
import {
  type History,
  type Origin,
  type Request,
  systemText,
  toolNames,
} from "../../../src/request/records.ts";
import { messageOf } from "../../../src/shared/error.ts";
import { isPresent, pathsUnder } from "../../../src/shared/fs.ts";
import { NPM_REGISTRY_VARIABLE } from "../../../src/shared/npm.ts";
import * as temp from "../../../src/shared/temp.ts";
import {
  beforeCompaction,
  FOREIGN_ATIF,
  FULL_TREE,
  MCP_TOOLS_LOADED,
  MCP_TOOLS_OWN,
  MCP_TOOLS_ROW,
  MCP_TOOLS_SESSION,
  mcpToolsProfile,
  SESSION_ID,
} from "../../harnesses/claude-code/harness/fixtures.ts";
import {
  PROFILE as CODEX_PROFILE,
  readFixtureDocument as readCodexFixture,
} from "../../harnesses/codex/harness/fixtures.ts";
import { keptRollout } from "../../harnesses/codex/request/helpers.ts";
import {
  FAILING_COMMAND,
  FAILING_TAIL,
  HOME_TOOL,
  HOOK_COMMAND,
  HOOK_OUTPUT,
  hooksText,
  withRecordedCwd,
  writeHooksFile,
  writeToolsFile,
} from "../../harnesses/example/harness/fixtures.ts";
import { endedDocument } from "../../harnesses/opencode/harness/refusals.ts";
import {
  buildStore,
  PROFILE as OPENCODE_PROFILE,
  fixture as opencodeFixture,
  profileUnder,
} from "../../harnesses/opencode/harness/store.ts";
import { atifText } from "../../helpers/atif/text.ts";
import { STORE_CAP, scaled } from "../../helpers/host/constants.ts";
import { tmpdirScope, withVariable } from "../../helpers/host/env.ts";
import { listed, spelledDirectory } from "../../helpers/host/fs.ts";
import { unreachableRegistry } from "../../helpers/host/npm.ts";
import { cacheScope } from "../../helpers/profile/cache.ts";
import { BUILD_CAP } from "../../helpers/profile/constants.ts";
import {
  buildInput,
  builtExample,
  builtProfile,
  datedBinary,
  declaringTools,
  EXAMPLE_KEY,
  exampleBinary,
  exampleProfile,
  type SuiteFixture,
} from "../../helpers/profile/example.ts";
import { fixtureProfile } from "../../helpers/profile/fixtures.ts";
import { CLAIM, claimingAtif, failedAs, measuredClaim } from "../../sandbox/process/fixtures.ts";

const TURN = { type: "user", text: "Next." } as const;
// The one field of the after-compaction member the example's store has no place for.
const COMPACTION_COUNT = "steps[7].compaction.tokens_before";
// The claude-code fixture profile's version, settled with no binary: its profile is exact, so a request derives.
const CLAUDE_CODE: ResolvedHarness = {
  ...fixtureProfile(claudeCodeHarness).harness,
  binary: undefined,
};
// The opencode fixture profile's version, settled with no binary: its store drops a system step without a compaction,
// and its derive refuses a compaction turn whose history ends on a completed compaction, by that step's path.
const OPENCODE: ResolvedHarness = { ...OPENCODE_PROFILE.harness, binary: undefined };
// Most cases plant a profile in a cache of their own or write a session, so the file, its in-memory tests included,
// runs under the store cap.
setDefaultTimeout(STORE_CAP);

// The last second of the day before `now`'s in this process's zone, the zone the sandbox hands the harness as TZ.
function lastSecondOfDayBefore(now: Date): Date {
  const instant = new Date(now);
  instant.setDate(instant.getDate() - 1);
  instant.setHours(23, 59, 59, 0);
  if (localDate(instant) === localDate(now)) throw new Error("the day before is this day");

  return instant;
}

// The dated example's line under its prompt, the one leaf of its request a day moves.
function dayLine(day: string): string {
  return `\nToday: ${day}`;
}

// `request` with its prompt's date line moved from the day `from` to the day `to`.
function withDayLine(request: Request, from: string, to: string): Request {
  const system = request.system?.map((block) => ({
    ...block,
    text: block.text.replace(dayLine(from), dayLine(to)),
  }));

  return system === undefined ? request : { ...request, system };
}

// Every compaction count a document holds, in step order.
function tokenCounts(document: AtifTrajectory): number[] {
  return document.trajectories
    .flatMap((entry) => entry.steps ?? [])
    .flatMap((step) => step.compaction?.tokens_before ?? []);
}

let fx: SuiteFixture;
let example: ResolvedHarness;
let exact: Profile;

// An opencode root written as `name`: the steps under the agent `header` gives, naming `model` where given, every
// step's end_time left off (the store has no field for a user step's). The agent is set past the type, since some
// cases name one the walk refuses.
async function opencodeRoot(
  name: string,
  steps: readonly Step[],
  model?: ModelMetadata,
  header: { readonly name?: string; readonly version?: string } = {
    name: "verbatim-probe",
    version: "0",
  },
): Promise<string> {
  const atif = join(fx.work, `${name}.atif.jsonl`);
  const agent = { ...header, ...(model === undefined ? {} : { model }) };
  const built = document(name, steps);
  const untimed = setInUnsafe(
    built,
    ["trajectories", 0, "steps"],
    (built.trajectories[0]?.steps ?? []).map((step) => omit(step, ["end_time"])),
  );
  const trajectory = setInUnsafe(untimed, ["trajectories", 0, "trajectory", "agent"], agent);
  await writeFile(atif, atifText(trajectory));

  return atif;
}

beforeAll(async () => {
  fx = await builtExample();
  example = await resolveHarness({ harness: { name: "example" } });
  exact = await builtProfile();
}, BUILD_CAP);

afterAll(async () => {
  await fx[Symbol.asyncDispose]();
});

test(
  "derived: the model is the trajectory's unless given, over a model variable set in this process, and the body is the request through the example's anthropic dialect; a model the cache holds no profile for is built under it on first use",
  async () => {
    using cache = cacheScope();
    await writeProfile(cache.root, exact);

    const key = { ...EXAMPLE_KEY, model: "other-model" };
    expect(await storedProfile(cache.root, key)).toBeUndefined();
    // The launch hands the binary the model asked for as its variable, so one set here names nothing the request asks.
    vi.stubEnv(MODEL_VAR, "host-model");
    onTestFinished(() => vi.unstubAllEnvs());

    const derived = await request({ harness: example, atif: fx.atif("fresh"), turn: TURN });
    const fixed = await request({
      harness: example,
      atif: fx.atif("fresh"),
      turn: TURN,
      model: "other-model",
    });

    expect(derived.harness).toEqual({ name: "example", version: "1.0.0" });
    expect(derived.request.model).toBe("probe-model");
    expect(JSON.parse(derived.body)).toEqual(
      renderRequest({ request: derived.request, dialect: "anthropic" }).body,
    );
    expect(fixed.request.model).toBe("other-model");
    expect((await readProfile(cache.root, key)).model).toBe("other-model");
  },
  BUILD_CAP,
);

test(
  "requestCheck names the version beside an empty remainder for the example",
  async () => {
    const remainder = await requestCheck({ harness: example, atif: fx.atif("fresh"), turn: TURN });

    expect(remainder).toMatchObject({
      harness: { name: "example", version: "1.0.0" },
      entries: [],
      report: "",
    });
  },
  BUILD_CAP,
);

// A gate's check that started before midnight UTC and got the harness's call after it read the date line as its one
// remainder. The case rests on bun's setSystemTime freezing this process's clock alone, so the fence, the dated
// example and the recorder keep the real day.
test(
  "requestCheck compares under the day the live call arrived: started at the last second of the day before, the dated example's check reads no remainder, where that start's day differs from the live day at the prompt's date line alone",
  async () => {
    using cache = cacheScope();
    const dated = await datedBinary();
    await writeProfile(cache.root, await buildProfile(buildInput(exampleHarness, dated)));
    const inputs = { harness: { ...example, binary: dated }, atif: fx.atif("fresh"), turn: TURN };
    const now = new Date();
    const started = lastSecondOfDayBefore(now);
    const before = calendarDay(localDate(started));
    const today = calendarDay(localDate(now));
    // The control: placed alike, the request derived under the day before is the one derived today once its date
    // line reads today, so that line is where a day moves and nowhere else.
    const work = join(fx.work, "day-check");
    const roots = {
      home: join(work, "home"),
      userHome: join(work, "user-home"),
      workspace: join(work, "workspace"),
    };
    await Promise.all(Object.values(roots).map((dir) => mkdir(dir, { recursive: true })));
    const underStart = await request({ ...inputs, ...roots, date: before });
    const underLive = await request({ ...inputs, ...roots, date: today });
    expect(systemText(underStart.request)).toContain(dayLine(before));
    expect(withDayLine(underStart.request, before, today)).toEqual(underLive.request);

    setSystemTime(started);
    onTestFinished(() => setSystemTime());
    const checked = await requestCheck(inputs);

    expect(checked).toMatchObject({ entries: [], report: "" });
  },
  BUILD_CAP,
);

// A check whose derived half read the shell from the caller's SHELL while the fenced
// live run printed its own drew the whole environment piece as a difference. The derived half fills from the slot
// values read where the live turn ran, and a model variable set here, which the fence lays as its own, moves nothing.
test(
  "requestCheck fills its derived half from the fenced run's own slot reading, so a caller's environment that names another value leaves the check exact",
  async () => {
    vi.stubEnv(MODEL_VAR, "host-model");
    onTestFinished(() => vi.unstubAllEnvs());

    const remainder = await requestCheck({ harness: example, atif: fx.atif("fresh"), turn: TURN });

    expect(remainder).toMatchObject({ entries: [], report: "" });
  },
  BUILD_CAP,
);

test("requestMap names the version beside the typed alignment and the printed rows: the derived request's last message is the turn", async () => {
  const mapped = await requestMap({ harness: example, atif: fx.atif("fresh"), turn: TURN });
  const derived = await request({ harness: example, atif: fx.atif("fresh"), turn: TURN });

  expect(mapped.harness).toEqual({ name: "example", version: "1.0.0" });
  expect(mapped.alignment.messages).toHaveLength(derived.request.messages?.length ?? 0);
  expect(mapped.alignment.messages.at(-1)).toEqual({ from: "turn" });
  expect(mapped.report.trimEnd().split("\n").at(-1)).toMatch(/^messages\[\d+\] +the turn$/);
});

test(
  "a document in memory gives its file's request, remainder, and map",
  async () => {
    const workspace = join(fx.work, "in-memory-workspace");
    await mkdir(workspace);
    // The document as `from` gives it, off the session `to` wrote, and the file `writeAtif` writes from it.
    const home = join(fx.work, "in-memory-home");
    await to({ harness: example, atif: fx.atif("fresh"), home, workspace });
    const object = await sessionDocumentOf(await from({ harness: { name: "example" }, home }));
    const file = join(fx.work, "in-memory.atif.jsonl");
    await writeAtif({ session: object, path: file });
    const inputs = { harness: example, turn: TURN };
    // The derived paths read the one workspace, so the two requests spell the same cwd; the live check takes no
    // workspace, since a directory named is a claim the fence must show, and its remainder names no path.
    const derived = { ...inputs, workspace, date: calendarDay("2026-01-02") };

    expect(await request({ ...derived, atif: object })).toEqual(
      await request({ ...derived, atif: file }),
    );
    expect(await requestMap({ ...derived, atif: object })).toEqual(
      await requestMap({ ...derived, atif: file }),
    );
    expect(await requestCheck({ ...inputs, atif: object })).toEqual(
      await requestCheck({ ...inputs, atif: file }),
    );
  },
  BUILD_CAP,
);

test("calendarDay, the one source of a request's date, takes a leap day and refuses a day the calendar lacks", () => {
  expect<string>(calendarDay("2024-02-29")).toBe("2024-02-29");
  expect(() => calendarDay("2026-02-30")).toThrow(CalendarDayError);
  expect(() => calendarDay("2026-02-30")).toThrow(expect.objectContaining({ text: "2026-02-30" }));
});

// A caller answers these two refusals with an option, so each is an error of its own type: `model` for a trajectory
// naming none, `live` or requestCheck for a profile whose derivation is inexact.
test("a trajectory naming no model rejects with MissingModelError until a model is given", async () => {
  using cache = cacheScope();
  const nameless = withoutFields((await readAtifFile(fx.atif("fresh"))).document, ["agent.model"]);
  const path = join(fx.work, "nameless.atif.jsonl");
  await writeFile(path, atifText(nameless));

  await expect(request({ harness: example, atif: path, turn: TURN })).rejects.toBeInstanceOf(
    MissingModelError,
  );
  // An empty name, given or the document's, is none: the ATIF schema admits it and no profile can be keyed by it.
  await expect(
    request({ harness: example, atif: path, turn: TURN, model: "" }),
  ).rejects.toBeInstanceOf(MissingModelError);
  const unnamed = join(fx.work, "unnamed.atif.jsonl");
  const document = (await readAtifFile(fx.atif("fresh"))).document;
  await writeFile(
    unnamed,
    atifText(
      setInUnsafe(document, ["trajectories", 0, "trajectory", "agent", "model", "name"], ""),
    ),
  );
  await expect(request({ harness: example, atif: unnamed, turn: TURN })).rejects.toBeInstanceOf(
    MissingModelError,
  );
  // The given model's profile, stood up from the built one so no build runs here.
  await writeProfile(cache.root, { ...exact, model: "given-model" });

  const given = await request({ harness: example, atif: path, turn: TURN, model: "given-model" });
  expect(given.request.model).toBe("given-model");
});

// The build stores a profile under the id a label resolves to, so the request path resolves the asked string
// through the version's stored table (every profile built at the version carries the listing; `storedLabels`,
// `modelUnder`) and reads the id's profile, which serves every path; nothing stands under the label itself. A label
// under several ids refuses naming them, since a session records the label alone. Controls: an id the table lists,
// and a string it does not show, run as given.
test("a request asked under a label the version's stored table shows an id under runs under the id, that profile serving and the notice saying so once; a label under several ids refuses naming them", async () => {
  using cache = cacheScope();
  const labels = [
    { id: "labeled-model", label: "Labeled Model (High)" },
    { id: "pro-model", label: "Pro Model" },
    { id: "pro-model-low", label: "Pro Model" },
  ];
  await writeProfile(cache.root, { ...exact, model: "labeled-model", model_labels: labels });
  await writeProfile(cache.root, { ...exact, model: "other-model", model_labels: labels });
  const notices: string[] = [];
  const inputs = {
    harness: example,
    atif: fx.atif("fresh"),
    turn: TURN,
    notice: (line: string) => notices.push(line),
  };

  const under = await request({ ...inputs, model: "Labeled Model (High)" });
  expect(under.request.model).toBe("labeled-model");
  expect(notices).toEqual([
    'example@1.0.0 shows labeled-model under the name "Labeled Model (High)", so the model is labeled-model',
  ]);
  expect((await request({ ...inputs, model: "labeled-model" })).request.model).toBe(
    "labeled-model",
  );
  expect((await request({ ...inputs, model: "other-model" })).request.model).toBe("other-model");
  expect(notices).toHaveLength(1);
  await expect(request({ ...inputs, model: "Pro Model" })).rejects.toThrow(
    'example@1.0.0 shows 2 ids under "Pro Model" (pro-model, pro-model-low), and a session records the label alone; ask for one of them with --model',
  );
});

// The profile a request reads is keyed by the provider the trajectory's agent names where the plug-in declares it;
// an undeclared id, or none, reads the launcher's own. The provider profile stood up here is inexact, so its
// selection shows as the refusal the launcher's own never raises.
test("a trajectory naming a declared provider reads the profile built under it; an undeclared one reads the launcher's own", async () => {
  using cache = cacheScope();
  await writeProfile(cache.root, exact);
  await writeProfile(
    cache.root,
    exampleProfile({ ...exact, provider: "example-provider" }, ["system"]),
  );

  const document = (await readAtifFile(fx.atif("fresh"))).document;
  const naming = async (provider: string) => {
    const path = join(fx.work, `${provider}.atif.jsonl`);
    await writeFile(
      path,
      atifText(
        setInUnsafe(
          document,
          ["trajectories", 0, "trajectory", "agent", "model", "provider"],
          provider,
        ),
      ),
    );

    return path;
  };

  await expect(
    request({ harness: example, atif: await naming("example-provider"), turn: TURN }),
  ).rejects.toBeInstanceOf(InexactProfileError);
  const own = await request({ harness: example, atif: await naming("other-provider"), turn: TURN });
  expect(own.request.model).toBe("probe-model");
});

// A live run of a version that is not installed once fetched the binary into a temp directory per run; the cache's
// fetched binary, which the profile build placed, serves every run after, so the plug-in's fetch runs once across the three
// and the folder is the same inode. The cached launcher is made to name its own model once the profile build has built from
// it, so the live request shows which executable ran: the installed example would send the trajectory's model.
test(
  "a live run of a version that is not installed runs the launcher the profile build fetched into the cache, twice, fetching nothing more",
  async () => {
    using cache = cacheScope();
    using fetches = spyOn(exampleHarness.launch, "fetch");
    const version = "9.9.2";
    const folder = binaryDir(cache.root, { name: "example", version });
    const settled = await resolveHarness({ harness: { name: "example", version } });
    expect(settled.binary).toBeUndefined();

    const [built] = await profileBuild({ harness: { name: "example", version } });
    const launcher = (await readProfile(cache.root, built.key)).binary;
    await writeFile(
      launcher,
      `process.env.EXAMPLE_MODEL = "cached-launcher";\n${await readFile(launcher, "utf8")}`,
    );
    const placed = await stat(folder);
    const inputs = { harness: settled, atif: fx.atif("fresh"), turn: TURN, live: true } as const;
    const first = await request(inputs);
    const second = await request(inputs);
    const after = await stat(folder);

    expect(built.built ? built.fetched : undefined).toBe(folder);
    expect(dirname(launcher)).toBe(await realpath(folder));
    expect([first.request.model, second.request.model]).toEqual([
      "cached-launcher",
      "cached-launcher",
    ]);
    expect(first.request.harness).toEqual({ name: "example", version });
    expect(first.harness).toEqual({ name: "example", version });
    expect([after.ino, after.mtimeMs]).toEqual([placed.ino, placed.mtimeMs]);
    expect(fetches.mock.calls.map(([asked]) => asked)).toEqual([version]);
  },
  BUILD_CAP,
);

// A folder fetched before the program changed holds the old program under the same version (one fetched before
// the launch named a digest keeps no digest at all): the build reads its record against what the fetch writes now
// and fetches again, so the live turn runs the current program, whose prompt carries the hook's output. The planted
// launcher fails the turn, so a reuse of the earlier fetch would be loud.
test(
  "a cached folder holding an earlier fetch of the version is fetched again by the build, and the live turn runs the current program: its prompt ends with the hook's output",
  async () => {
    using cache = cacheScope();
    using fetches = spyOn(exampleHarness.launch, "fetch");
    const version = "9.9.1";
    const folder = binaryDir(cache.root, { name: "example", version });
    const settled = await resolveHarness({ harness: { name: "example", version } });
    const earlier = await cachedBinary(exampleHarness, version, cache.root, () => {});
    await writeFile(earlier.path, 'throw new Error("the earlier fetch ran");\n');
    const record = join(folder, "binary.json");
    await writeJson(record, omit(await readJson(record), ["digest"]));
    const home = join(fx.work, "earlier-fetch-home");
    writeHooksFile(home, hooksText(HOOK_COMMAND));
    const notices: string[] = [];

    await profileBuild({
      harness: { name: "example", version },
      notice: (line) => notices.push(line),
    });
    const live = await request({
      harness: settled,
      atif: fx.atif("fresh"),
      turn: TURN,
      live: true,
      home,
    });

    expect(notices).toContain(
      `${folder} holds an earlier fetch of example@${version}; replacing it`,
    );
    expect(fetches.mock.calls.map(([asked]) => asked)).toEqual([version, version]);
    expect(systemText(live.request)).toEndWith(`\n\n${HOOK_OUTPUT}`);
  },
  BUILD_CAP,
);

test("a profile whose derivation is inexact rejects a derived request with InexactProfileError", async () => {
  using cache = cacheScope();
  await writeProfile(cache.root, exampleProfile(exact, ["system"]));

  await expect(
    request({ harness: example, atif: fx.atif("fresh"), turn: TURN }),
  ).rejects.toBeInstanceOf(InexactProfileError);
});

// The benchmark's bar in miniature: one trajectory file, its model on `agent.model` alone, goes to every shipped
// harness unchanged (the registry's list less the example, so a new harness joins by itself), and `--model` names
// the model under test. Every writer keeps the recorded model as its session's history (no `agent.model` path
// among the dropped), and the derive renders the switch as its harness does (each harness's `model-switch` row).
// The trajectory names its provider too: opencode holds every model under one and resolves none for a name no
// entry lists, and the one store with no home for it, antigravity, drops it under the flag.
test("one trajectory naming its model and provider on agent.model alone serves every planted harness profile under --model, the recorded model kept by every writer (the benchmark's bar in miniature)", async () => {
  using cache = cacheScope();
  const recorded = underModel(
    document("one-model", [userStep("Say hello."), agentStep("Hello.")]),
    "recorded-model",
    "anthropic",
  );
  const path = join(fx.work, "one-model.atif.jsonl");
  await writeFile(path, atifText(recorded));
  // The claude-code fixture profile fills a shell slot from SHELL, as the test above names one for its span.
  vi.stubEnv("SHELL", "/bin/bash");
  onTestFinished(() => vi.unstubAllEnvs());

  const shipped = HARNESSES.filter((plugin) => plugin !== exampleHarness);
  const served: Record<string, unknown> = {};
  for (const plugin of shipped) {
    const profile = fixtureProfile(plugin);
    await writeProfile(cache.root, profile);
    const harness: ResolvedHarness = { ...profile.harness, binary: undefined };
    try {
      const derived = await request({
        harness,
        atif: path,
        turn: TURN,
        model: "probe-model",
        dropUnsupported: true,
      });
      served[plugin.name] = {
        model: derived.request.model,
        dropped: derived.dropped
          .map((field) => field.path)
          .filter((dropped) => pathUnder(dropped, "agent.model")),
      };
    } catch (error) {
      served[plugin.name] = messageOf(error);
    }
  }

  expect(shipped.length).toBeGreaterThanOrEqual(4);
  expect(served).toEqual(
    Object.fromEntries(
      shipped.map((plugin) => [
        plugin.name,
        {
          model: "probe-model",
          dropped: plugin.name === "antigravity" ? ["agent.model.provider"] : [],
        },
      ]),
    ),
  );
});

// Each open row names the history it applies to, so a profile off under the continuous history alone still serves the
// resumed request the live run proves, and refuses the continuous one naming that history; a check and a live run
// take the resumed history by type, since the real binary opens the written session at the turn.
test("a profile open under the continuous history alone serves the resumed request and rejects the continuous one naming the history; check and live options take resumed alone", async () => {
  const root = cacheRoot(process.env);
  const exact = await readProfile(root, {
    harness: { name: "example", version: "1.0.0" },
    model: "probe-model",
  });
  const { gaps, ...fields } = omit(exact, ["derived_exact"]);
  await writeProfile(
    root,
    profileOf(fields, {
      ...gaps,
      open: [
        {
          kind: "messages",
          note: "placed user turn 2 (continuous history): differs",
          history: "continuous",
        },
      ],
    }),
  );
  try {
    const inputs = { harness: example, atif: fx.atif("fresh"), turn: TURN };
    const served = await request({ ...inputs, history: "resumed" });
    expect(served.request.messages?.at(-1)?.origin).toEqual({ from: "turn" });
    await expect(request({ ...inputs, history: "continuous" })).rejects.toThrow(
      /^the derived request under the continuous history is off for example@1.0.0: open gaps messages \(messages: /,
    );
    // A spelling outside the two (a caller past the types) is refused by name before the gate, which would match
    // it to no row and let the derive default to resumed.
    await expect(request({ ...inputs, history: "resumd" as History })).rejects.toThrow(
      'a history is one of resumed, continuous, not "resumd"',
    );
    // A check and a live run give the resumed history alone, refused by name before anything is read.
    await expect(requestCheck({ ...inputs, history: "continuous" })).rejects.toBeInstanceOf(
      ContinuousLiveError,
    );
    await expect(request({ ...inputs, live: true, history: "continuous" })).rejects.toBeInstanceOf(
      ContinuousLiveError,
    );
  } finally {
    await writeProfile(root, exact);
  }
});

// The example store carries no compaction token count, so the after-compaction member is the planted refusal. Every
// path of `request` takes the document as `to` writes it: without the flag each rejects by type with the paths `to`
// names; with it each drops the same, and the derive reads the document as written, which the example's derivation
// would not show (it never reads the count), so the document handed to it is observed, the file read back the control.
test(
  "request refuses what the example's store refuses as `to` does, on every path; with dropUnsupported each drops the same and the derive reads the document as written",
  async () => {
    const atif = fx.atif("after-compaction");
    const given = { harness: example, atif };
    const inputs = { ...given, turn: TURN };
    for (const run of [
      () => to({ ...given, home: join(fx.work, "home-refused") }),
      () => request(inputs),
      () => request({ ...inputs, live: true }),
      () => requestCheck(inputs),
      () => requestMap(inputs),
      () => requestMap({ ...inputs, live: true }),
    ]) {
      const refusal = run();
      await expect(refusal).rejects.toBeInstanceOf(UnsupportedFieldsError);
      await expect(refusal).rejects.toHaveProperty("paths", [COMPACTION_COUNT]);
    }

    using derives = spyOn(exampleHarness, "deriveRequest");
    const asked = { ...inputs, dropUnsupported: true };
    const derived = await request(asked);
    const live = await request({ ...asked, live: true });
    const checked = await requestCheck(asked);
    const mapped = await requestMap(asked);
    const liveMapped = await requestMap({ ...asked, live: true });
    const results = [derived, live, checked, mapped, liveMapped];
    expect(results.map((result) => result.dropped.map((field) => field.path))).toEqual(
      results.map(() => [COMPACTION_COUNT]),
    );
    expect(checked.entries).toEqual([]);
    expect(mapped.alignment.messages.at(-1)).toEqual({ from: "turn" });
    const derivedFrom = derives.mock.calls.map(([session]) => session.trajectory);
    const [first] = derivedFrom;
    if (first === undefined) throw new Error("no derive ran");
    expect(derivedFrom).toEqual([first, first, first, first]);
    expect(derivedFrom.map(tokenCounts)).toEqual([[], [], [], []]);
    expect(tokenCounts((await readAtifFile(atif)).document)).toHaveLength(1);
  },
  BUILD_CAP,
);

// A derived request learns the document through the store's admission, so under a cached profile with every root
// given it writes no session and opens no temp root. The controls share the spies: roots omitted, the temp root spy
// sees the placement's one allocation; `to` under the drop, the write spy sees its two writes. The scope's leftovers
// alone cannot tell a root made and removed from none made.
test("a derived request writes no session: with every root given it opens no temp root, with roots omitted the placement's alone; to writes one", async () => {
  using cache = cacheScope();
  await writeProfile(cache.root, exact);
  const roots = {
    home: join(fx.work, "derived-home"),
    userHome: join(fx.work, "derived-user-home"),
    workspace: join(fx.work, "derived-workspace"),
  };
  for (const dir of Object.values(roots)) await mkdir(dir, { recursive: true });
  const atif = fx.atif("after-compaction");
  using write = spyOn(exampleHarness.session, "write");
  using opened = spyOn(temp, "tempRoot");
  using root = tmpdirScope("verbatim-request-derived-");

  const derived = await request({
    harness: example,
    atif,
    turn: TURN,
    dropUnsupported: true,
    ...roots,
  });

  expect(derived.dropped.map((field) => field.path)).toEqual([COMPACTION_COUNT]);
  expect(write).not.toHaveBeenCalled();
  expect(opened).not.toHaveBeenCalled();
  expect(root.leftovers()).toEqual([]);

  const placed = await request({ harness: example, atif, turn: TURN, dropUnsupported: true });
  expect(placed.dropped).toEqual(derived.dropped);
  expect(write).not.toHaveBeenCalled();
  expect(opened).toHaveBeenCalledTimes(1);
  expect(root.leftovers()).toEqual([]);

  const written = await to({
    harness: example,
    atif,
    home: join(fx.work, "to-home-control"),
    dropUnsupported: true,
  });
  expect(written.dropped.map((field) => field.path)).toEqual([COMPACTION_COUNT]);
  expect(write).toHaveBeenCalledTimes(2);
});

// claude-code's writer refuses the after-compaction member's compaction step whole (a boundary row needs both token
// counts), so the document as written has one step fewer and the derive numbers steps on it; every id a caller reads
// is the caller's own, so the origins and the map name the file's steps: its last is 10, and 8, the dropped one, is
// named by nothing. Ids read off the written document would end at 9 and name 8.
test("a step dropped whole: the derived request's origins and the map name the caller's step ids, not the written document's", async () => {
  using cache = cacheScope();
  await writeProfile(cache.root, fixtureProfile(claudeCodeHarness));

  const atif = fx.atif("after-compaction");
  const root = rootTrajectory((await readAtifFile(atif)).document);
  const asked = { harness: CLAUDE_CODE, atif, turn: TURN, dropUnsupported: true };
  const steps = (origins: readonly (Origin | undefined)[]) =>
    origins.flatMap((origin) => (origin !== undefined && "step" in origin ? [origin.step] : []));

  // The fixture profile fills a shell slot from SHELL, which the launcher inherits as the host has it, empty
  // included; the test names one for its own span.
  vi.stubEnv("SHELL", "/bin/bash");
  onTestFinished(() => vi.unstubAllEnvs());

  const derived = await request(asked);
  const mapped = await requestMap(asked);
  const fromDerived = steps((derived.request.messages ?? []).map((message) => message.origin));
  const fromMap = steps(mapped.alignment.messages);

  expect(derived.dropped.map((field) => field.path)).toContain("steps[7]");
  expect(root.steps).toHaveLength(10);
  expect(Math.max(...fromDerived)).toBe(stepIdAt(root, 9));
  expect(fromDerived).not.toContain(stepIdAt(root, 7));
  expect(fromMap).toEqual(fromDerived);
});

// With no workspace named, `to` judges the document against the trajectory's own cwd, and so does the write a derived
// request learns its document by: claude-code carries the foreign fixture's recorded cwd and refuses nothing there,
// where a temp workspace would refuse its environment whole; so plain `request` and the map derive without a flag.
test("with no workspace named, request judges the write against the trajectory's cwd as to does: the foreign fixture derives with nothing dropped", async () => {
  // The profile under the model the foreign fixture names, the one a request on it reads.
  using cache = cacheScope();
  await writeProfile(cache.root, {
    ...fixtureProfile(claudeCodeHarness),
    model: "example-model",
  });

  vi.stubEnv("SHELL", "/bin/bash");
  onTestFinished(() => vi.unstubAllEnvs());
  const inputs = { harness: CLAUDE_CODE, atif: FOREIGN_ATIF, turn: TURN };

  const derived = await request(inputs);
  const mapped = await requestMap(inputs);

  expect(derived.dropped).toEqual([]);
  expect(mapped.dropped).toEqual([]);
  expect(mapped.alignment.messages).toContainEqual({ from: "turn" });
});

// A session recorded under an orchestrator serving MCP tools (their definitions on its snapshot and shape rows, one
// more loaded through ToolSearch and defined by its record row), derived with no such server at the launch: the
// derived request carries the tools the session declares, MCP tools included, each as the rows define it, with no
// refusal for a tool the profile's probe never measured; the profile supplies the framing, the session the tools.
test("a claude-code session declaring MCP tools of a server the launch does not serve derives with every one of them in its tools, as the rows define them", async () => {
  using cache = cacheScope();
  await writeProfile(cache.root, mcpToolsProfile());
  vi.stubEnv("SHELL", "/bin/bash");
  onTestFinished(() => vi.unstubAllEnvs());
  const session = await readClaudeCodeSession(MCP_TOOLS_SESSION);
  const declared = toolNames(
    (rootTrajectory(session.trajectory).trajectory.agent.tools ?? []).map((tool) => ({
      type: "function",
      name: tool.name,
    })),
  );

  const derived = await request({ harness: CLAUDE_CODE, atif: session, turn: TURN });
  const tools = derived.request.tools ?? [];
  const names = toolNames(tools);
  const byName = new Map(
    tools.flatMap((tool) => (tool.type === "function" ? [[tool.name, tool]] : [])),
  );

  expect(declared).toEqual(expect.arrayContaining([...MCP_TOOLS_ROW, MCP_TOOLS_LOADED]));
  expect(names).toEqual(expect.arrayContaining(declared));
  expect(names.slice(0, MCP_TOOLS_OWN.length - 1)).toEqual(
    MCP_TOOLS_OWN.filter((name) => name !== "DeferredToolPlaceholder"),
  );
  expect(byName.get("mcp__example__send_note")).toMatchObject({
    description: "mcp__example__send_note, as the row says.",
    parameters: { type: "object", properties: { message: { type: "string" } } },
  });
  expect(byName.get(MCP_TOOLS_LOADED)).toMatchObject({
    description: `${MCP_TOOLS_LOADED}, as the record says.`,
    extras: { defer_loading: true },
  });
  expect(
    (JSON.parse(derived.body) as { tools: { name: string }[] }).tools.map((tool) => tool.name),
  ).toEqual(names);
});

// The derived request carries the tools the trajectory declares, as listed and as recorded: the profile supplies
// the framing and the session the tools, so a declared tool the profile's probe never measured rides with its
// declared definition (a schema-less one as its bare name, an opaque tool on the wire), a declared definition of a
// tool the script offers wins over the script's, and a bare declaration of that tool takes the script's fields;
// nothing refuses. The check's live run offers the script's tools alone, so the declared tools it lacks, and the
// declared definition over the script's own, are tools drift, every differing leaf by its path and nothing set aside.
// The control declares the script's two tools by name alone, and a document declaring none derives the profile's list.
test(
  "a trajectory declaring tools derives with them as listed and recorded, the check counts the ones the live run lacks as tools drift, and one declaring none derives the profile's",
  async () => {
    const schema = {
      type: "object",
      properties: { file_path: { type: "string" } },
      required: ["file_path"],
    };
    const planted = await declaringTools(fx, "declared-more", [
      { name: "read_file", description: "Read a file by its own path.", input_schema: schema },
      { name: "search_file" },
      { name: "run_shell" },
      { name: "spawn_subagent", input_schema: { type: "object", properties: {} } },
    ]);
    const control = await declaringTools(fx, "declared-offered", [
      { name: "read_file" },
      { name: "search_file" },
    ]);
    const offered = (await request({ harness: example, atif: fx.atif("fresh"), turn: TURN }))
      .request.tools;

    const derived = await request({ harness: example, atif: planted, turn: TURN });
    const mapped = await requestMap({ harness: example, atif: planted, turn: TURN });
    const checked = await requestCheck({ harness: example, atif: planted, turn: TURN });
    const declaring = await request({ harness: example, atif: control, turn: TURN });

    expect(toolNames(offered)).toEqual(["read_file", "search_file"]);
    expect(toolNames(derived.request.tools)).toEqual([
      "read_file",
      "search_file",
      "run_shell",
      "spawn_subagent",
    ]);
    expect(derived.request.tools?.[0]).toMatchObject({
      type: "function",
      name: "read_file",
      description: "Read a file by its own path.",
      parameters: schema,
    });
    expect(derived.request.tools?.[2]).toEqual({ type: "opaque", body: { name: "run_shell" } });
    expect(derived.request.tools?.[3]).toEqual({
      type: "function",
      name: "spawn_subagent",
      parameters: { type: "object", properties: {} },
    });
    expect(mapped.alignment.messages).toContainEqual({ from: "turn" });
    expect(checked.entries.map((entry) => entry.path)).toEqual([
      "body.tools[0].description",
      "body.tools[0].input_schema.properties.file_path",
      "body.tools[0].input_schema.properties.path",
      "body.tools[0].input_schema.required[0]",
      "body.tools[2]",
      "body.tools[3]",
    ]);
    expect(checked.gaps.map((gap) => gap.kind)).toEqual(["tools"]);
    expect(checked).toMatchObject({ launcherOwned: [], reordered: [] });
    expect(declaring.request.tools).toEqual(offered);
  },
  BUILD_CAP,
);

// The comparison reads the live run's own list, never the declaration's shape: a declared tool beyond the script's
// own that the home's tools file offers (as a harness keeps a snapshot row's MCP tools of a server the placement no
// longer names) compares like any other, so the check reads exact, and a declared definition differing from the
// served one is an entry under the tool list.
test(
  "a declared tool beyond the script's that the home's tools file offers reads exact, and its differing declared definition is a tools entry",
  async () => {
    const home = join(fx.work, "served-home");
    writeToolsFile(home, JSON.stringify([HOME_TOOL]));
    const listFiles = {
      name: HOME_TOOL.name,
      description: HOME_TOOL.description,
      input_schema: HOME_TOOL.parameters,
    };
    const served = await declaringTools(fx, "declared-served", [
      { name: "read_file" },
      { name: "search_file" },
      listFiles,
    ]);
    const drifted = await declaringTools(fx, "declared-drifted", [
      { name: "read_file" },
      { name: "search_file" },
      { ...listFiles, description: "List the workspace." },
    ]);

    const exact = await requestCheck({ harness: example, atif: served, turn: TURN, home });
    const counted = await requestCheck({ harness: example, atif: drifted, turn: TURN, home });

    expect(exact).toMatchObject({ entries: [], gaps: [], launcherOwned: [], reordered: [] });
    expect(exact.report).toBe("");
    expect(counted.entries.map((entry) => entry.path)).toEqual(["body.tools[2].description"]);
    expect(counted.gaps.map((gap) => gap.kind)).toEqual(["tools"]);
    expect(counted.report).toContain("body.tools[2].description");
  },
  BUILD_CAP,
);
// The home's hooks file names a command the harness starts outside the process, whose output the request depends
// on: every derived path refuses it by the caller's file (the check's derive ran against the sandbox's copy) and
// points at --live, under which the script starts it inside the fence and the recorder's request ends with what it
// printed, and the live map falls back to the order mapping with the refusal as its notice; the same home without
// the file is the control, whose check reads no remainder.
test(
  "a hooks file in the home: derive, map and check refuse as ExternalRunError by the caller's file, pointing at --live; live carries the hook's output; the live map falls back to order, the refusal its notice; without the file the check is exact",
  async () => {
    const home = join(fx.work, "hooked-home");
    writeHooksFile(home, hooksText(HOOK_COMMAND));
    const file = join(await realpath(home), HOOKS_FILE);
    const inputs = { harness: example, atif: fx.atif("fresh"), turn: TURN, home };
    const refusal = `${file} sets ${HOOK_EVENT}, whose command's output the script folds into its prompt; the derive starts no hook outside the process (GAPS external-runs); run with --live, which leaves it to the harness`;
    for (const run of [
      () => request(inputs),
      () => requestMap(inputs),
      () => requestCheck(inputs),
    ]) {
      const refused = run();
      await expect(refused).rejects.toBeInstanceOf(ExternalRunError);
      await expect(refused).rejects.toMatchObject({ run: { kind: "hook", file, key: HOOK_EVENT } });
      await expect(refused).rejects.toThrow(refusal);
    }

    const live = await request({ ...inputs, live: true });
    const notices: string[] = [];
    const mapped = await requestMap({
      ...inputs,
      live: true,
      notice: (line) => notices.push(line),
    });
    expect(systemText(live.request)).toEndWith(`\n\n${HOOK_OUTPUT}`);
    expect(notices).toContain(
      `the derived request could not be built, so the live one is mapped by its calls and its order: ${refusal}`,
    );
    // The fresh member's two steps by order, the turn and the prompt placed nowhere.
    expect(mapped.alignment.messages).toEqual([
      { from: "step", step: 1 },
      { from: "step", step: 2 },
      undefined,
    ]);
    expect(mapped.alignment.system).toEqual([undefined]);

    rmSync(file);
    expect((await requestCheck(inputs)).entries).toEqual([]);
  },
  BUILD_CAP,
);

// A hook the script refuses stops the live turn before any post, and the reason reaches the caller through the
// turn's exit: the script writes its one line, the launcher carries it behind its own exit, and the live request's
// error names the file and the exit reason, not a bare exit.
test(
  "a hooks file whose command fails refuses the live request as TurnExitError naming the file and the exit reason behind the turn's exit",
  async () => {
    const home = join(fx.work, "failing-hook-home");
    writeHooksFile(home, hooksText(FAILING_COMMAND));

    const live = request({
      harness: example,
      atif: fx.atif("fresh"),
      turn: TURN,
      home,
      live: true,
    });

    await expect(live).rejects.toBeInstanceOf(TurnExitError);
    await expect(live).rejects.toMatchObject({
      detail: expect.stringMatching(
        new RegExp(
          `^the user turn exited 1: the example script exited 1: .*${escapeRegExp(HOOKS_FILE)}${escapeRegExp(FAILING_TAIL)}$`,
        ),
      ),
    });
  },
  BUILD_CAP,
);

// The gate reads the open rows of the history that runs, which the plug-in settles before it: claude-code meets a
// session it wrote itself by its own rows whatever the caller asked, so under a profile open under the continuous
// history alone that session derives asked continuous, where the foreign document, opened afresh under the asked
// history, is refused by the continuous row.
test(
  "a session the harness wrote asked under the continuous history is gated by the resumed rows alone, where a foreign document asked the same is refused by the continuous row",
  async () => {
    const root = cacheRoot(process.env);
    const exact = { ...fixtureProfile(claudeCodeHarness), model: "example-model" };
    const { gaps, ...fields } = omit(exact, ["derived_exact"]);
    await writeProfile(
      root,
      profileOf(fields, {
        ...gaps,
        open: [
          { kind: "messages", note: "user turn 2 as one process: differs", history: "continuous" },
        ],
      }),
    );
    vi.stubEnv("SHELL", "/bin/bash");
    onTestFinished(() => vi.unstubAllEnvs());
    try {
      const home = join(fx.work, "written-home");
      await beforeCompaction(home);
      const written = await sessionDocumentOf(
        await from({ harness: { name: "claude-code" }, home, id: SESSION_ID }),
      );
      const atif = join(fx.work, "written.atif.jsonl");
      await writeAtifFile(atif, written.trajectory, written.blobs);
      const inputs = { harness: CLAUDE_CODE, turn: TURN, history: "continuous" } as const;

      // The fixture's tree, copied out of the repository (a workspace inside one is refused by name), stands at the
      // recorded cwd, where the session's own rows announced the project's files.
      const tree = join(fx.work, "written-tree");
      cpSync(FULL_TREE, tree, { recursive: true });
      const served = await request({ ...inputs, atif, home, workspace: tree });

      expect(served.request.messages?.map((message) => message.origin)).toContainEqual({
        from: "turn",
      });
      await expect(request({ ...inputs, atif: FOREIGN_ATIF })).rejects.toThrow(
        /^the derived request under the continuous history is off for claude-code@[^:]+: open gaps messages \(messages: /,
      );
    } finally {
      await writeProfile(root, exact);
    }
  },
  STORE_CAP,
);

// A hand-authored document in the trajectory format alone, no store record on it: a user step, an agent step and a
// user step, the shape a trajectory converted from another harness has at its next turn.
function plainDocument(): AtifTrajectory {
  return {
    meta: { schema_version: ATIF_SCHEMA_VERSION, document_type: "trajectories" },
    sessions: [],
    trajectories: [
      {
        type: "trajectory",
        trajectory_id: "plain-three-steps",
        trajectory: {
          agent: {
            name: "verbatim-probe",
            version: "0",
            model: { name: OPENCODE_PROFILE.model, provider: OWN_PROVIDER },
          },
        },
        steps: [
          {
            source: "user",
            start_time: "2026-01-02T10:00:00.000Z",
            content: [{ type: "text", text: "One." }],
          },
          {
            source: "agent",
            start_time: "2026-01-02T10:00:01.000Z",
            content: [{ type: "text", text: "Two." }],
            stop_reason: "completed",
          },
          {
            source: "user",
            start_time: "2026-01-02T10:00:02.000Z",
            content: [{ type: "text", text: "Three." }],
          },
        ],
      },
    ],
    extensions: [],
  };
}

// The hand-authored document marked with the harness's name and version alone, as `from` marks a document it read,
// with no session record under the mark.
function markedDocument(): AtifTrajectory {
  const [root] = plainDocument().trajectories;
  if (root === undefined) throw new Error("the plain document has no trajectory");

  return {
    ...plainDocument(),
    trajectories: [
      {
        ...root,
        trajectory: {
          ...root.trajectory,
          extensions: {
            [VERBATIM_EXTENSION_NAMESPACE]: { harness: { name: "opencode", version: "2.7.0" } },
          },
        },
      },
    ],
  };
}

// opencode serves the continuous history (gaps/opencode.md's continuous-history row), where it refused by name
// before a build drove one process: a hand-authored document asked under it derives from the process body; a
// session opencode itself wrote is met by its rows, so it composes under the resumed history whatever was asked,
// and a profile open under the continuous history alone still serves it where the hand-authored document is
// refused by that row; a compaction under the continuous history refuses by name, the process having been fed
// plain turns alone.
test(
  "opencode derives a hand-authored document under the continuous history, gates a session it wrote by the resumed rows whatever was asked, and refuses a compaction under the continuous history by name",
  async () => {
    using cache = cacheScope();
    await writeProfile(cache.root, OPENCODE_PROFILE);
    const authored = join(fx.work, "opencode-authored.atif.jsonl");
    await writeFile(authored, atifText(plainDocument()));
    const home = join(fx.work, "opencode-written-home");
    buildStore(home, opencodeFixture("schema.json"), opencodeFixture("session.json"));
    const written = await sessionDocumentOf(await from({ harness: { name: "opencode" }, home }));
    const writtenAtif = join(fx.work, "opencode-written.atif.jsonl");
    await writeAtifFile(writtenAtif, written.trajectory, written.blobs);
    const workspace = join(fx.work, "opencode-authored-workspace");
    await mkdir(workspace, { recursive: true });
    const continuous = { harness: OPENCODE, turn: TURN, history: "continuous" } as const;

    // The fixture's process body is its turn body, so the one derive reads the same under both histories, the
    // trace context aside, which it mints per call.
    const derived = await request({ ...continuous, atif: authored, workspace });
    const resumed = await request({ harness: OPENCODE, atif: authored, turn: TURN, workspace });
    const minted = ["b3", "traceparent"];
    expect({ ...derived.request, headers: omit(derived.request.headers, minted) }).toEqual({
      ...resumed.request,
      headers: omit(resumed.request.headers, minted),
    });
    await expect(
      request({ ...continuous, atif: authored, turn: { type: "compact" } }),
    ).rejects.toThrow(/^the continuous history is measured on one process fed plain turns/);
    // The harness's mark alone, with no session record under it, is a document from elsewhere all the same.
    const marked = join(fx.work, "opencode-marked.atif.jsonl");
    await writeFile(marked, atifText(markedDocument()));
    await expect(
      request({ ...continuous, atif: marked, turn: { type: "compact" } }),
    ).rejects.toThrow(/^the continuous history is measured on one process fed plain turns/);

    // The same open row under the hand-authored document's profile and under the written session's own model.
    const opened = (profile: Profile): Profile => {
      const { gaps, ...fields } = omit(profile, ["derived_exact"]);

      return profileOf(fields, {
        ...gaps,
        open: [
          {
            kind: "messages",
            note: "session user turn 2 as one process: differs",
            history: "continuous",
          },
        ],
      });
    };
    const writtenModel = modelOf(written.trajectory);
    if (writtenModel === undefined) throw new Error("the opencode fixture names no model");
    await writeProfile(cache.root, opened(OPENCODE_PROFILE));
    await writeProfile(cache.root, opened(profileUnder(writtenModel)));
    await expect(request({ ...continuous, atif: authored })).rejects.toThrow(
      /^the derived request under the continuous history is off for opencode@[^:]+: open gaps messages \(messages: /,
    );
    const served = await request({ ...continuous, atif: writtenAtif, home });
    expect(served.request.messages?.map((message) => message.origin)).toContainEqual({
      from: "turn",
    });
  },
  STORE_CAP,
);

// The plug-in settles the history on the document as the derive gets it, after the write judged it and dropped what
// the store has no place for: a document from another harness carries records of another shape, which claude-code's
// reading of its own rows would stumble on before the write ran. So with the drop allowed, `request` derives it with
// the fields `to` drops, the same list, as the base did.
test(
  "a document from another harness dropped into claude-code derives with the fields `to` drops: the history is settled on the written document",
  async () => {
    const home = join(fx.work, "opencode-home");
    buildStore(home, opencodeFixture("schema.json"), opencodeFixture("session.json"));
    const foreign = await sessionDocumentOf(await from({ harness: { name: "opencode" }, home }));
    const model = modelOf(foreign.trajectory);
    if (model === undefined) throw new Error("the opencode fixture names no model");
    await writeProfile(cacheRoot(process.env), { ...fixtureProfile(claudeCodeHarness), model });
    vi.stubEnv("SHELL", "/bin/bash");
    onTestFinished(() => vi.unstubAllEnvs());
    const atif = join(fx.work, "opencode.atif.jsonl");
    await writeAtifFile(atif, foreign.trajectory, foreign.blobs);
    const inputs = { harness: CLAUDE_CODE, atif, turn: TURN, dropUnsupported: true };

    const written = await to({ ...inputs, home: join(fx.work, "opencode-into-claude-code") });
    const derived = await request(inputs);

    expect(written.dropped.length).toBeGreaterThan(0);
    expect(derived.dropped.map((field) => field.path)).toEqual(
      written.dropped.map((field) => field.path),
    );
  },
  STORE_CAP,
);

// A session whose recorded cwd stands on this host draws the workspace notice once, on request and requestMap
// alike: the trajectory's files enter the request only through --workspace, the path quoted as a shell takes it.
// The controls: a recorded cwd absent here, or one the lookup cannot answer for, draws no notice and no refusal,
// nor does a workspace named.
test("with no workspace named and the recorded cwd a directory on this host, request notices the flag once, the path shell-quoted; absent here, under a file, or with a workspace named, it says nothing", async () => {
  const fresh = (await readAtifFile(fx.atif("fresh"))).document;
  const standing = join(fx.work, "standing cwd");
  await mkdir(standing, { recursive: true });
  const atif = join(fx.work, "standing.atif.jsonl");
  await writeFile(atif, atifText(withRecordedCwd(fresh, standing)));
  const absent = join(fx.work, "absent.atif.jsonl");
  await writeFile(absent, atifText(withRecordedCwd(fresh, join(fx.work, "absent-cwd"))));
  // A recorded cwd under a regular file: the lookup fails with ENOTDIR, which is no notice and no refusal.
  const marker = join(fx.work, "a-file");
  await writeFile(marker, "");
  const underFile = join(fx.work, "under-file.atif.jsonl");
  await writeFile(underFile, atifText(withRecordedCwd(fresh, join(marker, "cwd"))));
  const notices: string[] = [];
  const inputs = { harness: example, turn: TURN, notice: (line: string) => notices.push(line) };
  // The line ends in a shell fragment, read as a shell reads it: the flag and the path as one word.
  const decoded = (line: string): [string, string[]] => {
    const at = line.indexOf(" --workspace ");

    return [line.slice(0, at), split(line.slice(at + 1))];
  };
  const noticed: [string, string[]] = [
    `the trajectory records ${standing} as its working directory, a directory on this host; its files enter the request only through`,
    ["--workspace", standing],
  ];

  await request({ ...inputs, atif });
  expect(notices.map(decoded)).toEqual([noticed]);

  notices.length = 0;
  await requestMap({ ...inputs, atif });
  expect(notices.map(decoded)).toEqual([noticed]);

  notices.length = 0;
  await request({ ...inputs, atif, workspace: standing });
  await request({ ...inputs, atif: absent });
  await request({ ...inputs, atif: underFile });
  expect(notices).toEqual([]);
});

// The alignment the map and the check share reads a request with no origins (a live one with no derived reference)
// by its calls and its order on the document as written, so every place must come back at the caller's step: with
// the first step gone, the surviving text is step 2 of the caller's file and step 1 as written, and the call step
// 3 and 2; an alignment on the caller's own trajectory would name step 1 for that text.
test("callerAlignmentOf places a live request's text and call on the caller's steps after a step dropped whole", () => {
  const given = document("probe-fallback", [
    userStep("One."),
    userStep("Two."),
    agentStep("Three.", [toolAction("call-1", "read_file", { path: "a" }, "a")]),
    agentStep("Four."),
  ]);
  const reduced = stripFields(given, ["steps[0]"]);
  const request: Request = {
    harness: { name: "example", version: "1.0.0" },
    dialect: "anthropic",
    query: "",
    headers: {},
    model: "probe-model",
    params: {},
    messages: [
      { role: "user", parts: [{ type: "text", text: "Two." }] },
      {
        role: "assistant",
        parts: [{ type: "tool_call", id: "call-1", name: "read_file", arguments: { path: "a" } }],
      },
      {
        role: "user",
        parts: [{ type: "tool_result", call_id: "call-1", parts: [{ type: "text", text: "a" }] }],
      },
      { role: "assistant", parts: [{ type: "text", text: "Four." }] },
    ],
  };

  const alignment = callerAlignmentOf(given, {
    request,
    reduced: {
      document: { trajectory: reduced.document, blobs: new Map() },
      dropped: [],
      removed: reduced.removed,
    },
  });
  const steps = alignment.messages.flatMap((origin) =>
    origin !== undefined && "step" in origin ? [origin.step] : [],
  );

  expect(alignment.messages[0]).toEqual({ from: "step", step: 2 });
  expect(alignment.messages[1]).toEqual({ from: "action", step: 3, action: "call-1" });
  expect(steps).not.toContain(1);
  expect(Math.max(...steps)).toBeLessThanOrEqual(4);
});

// `--as` another provider's shape is the request respelled in that provider's words: a key only the harness's
// dialect has, or a header under its provider's prefix, is refused by path with the request named, as the store's
// refusal names the trajectory, and dropped and listed under the same flag; the harness's own shape renders the
// request as it is, extras, query, and headers and all, under its own path.
test("renderRequest in another dialect refuses a key and a header only the harness's provider has, drops and lists them when asked, and renders the own dialect as is", () => {
  const own: Request = {
    harness: { name: "example", version: "1.0.0" },
    dialect: "anthropic",
    query: "beta=true",
    headers: { "anthropic-beta": "example-beta-2026-01-01", "user-agent": "example-cli/1.0.0" },
    model: "m",
    messages: [{ role: "user", parts: [{ type: "text", text: "hi" }] }],
    params: { max_tokens: 1, extras: { top_k: 3 } },
  };
  const foreign = ["params.extras.top_k", 'headers["anthropic-beta"]'];

  expect(() => renderRequest({ request: own, dialect: "openai-chat" })).toThrow(
    UnsupportedFieldsError,
  );
  expect(() => renderRequest({ request: own, dialect: "openai-chat" })).toThrow(
    expect.objectContaining({ paths: foreign }),
  );
  expect(renderRequest({ request: own, dialect: "openai-chat", dropUnsupported: true })).toEqual({
    path: "/v1/chat/completions",
    query: "beta=true",
    headers: { "user-agent": "example-cli/1.0.0" },
    body: { model: "m", max_completion_tokens: 1, messages: [{ role: "user", content: "hi" }] },
    dropped: foreign.map((path) => ({ path, why: expect.stringContaining("no rule carries") })),
    mapped: [],
  });
  expect(renderRequest({ request: own, dialect: "anthropic" })).toEqual({
    path: "/v1/messages",
    query: "beta=true",
    headers: own.headers,
    body: { model: "m", max_tokens: 1, top_k: 3, messages: [{ role: "user", content: "hi" }] },
    dropped: [],
    mapped: [],
  });
});

// The hand-authored document every coordinate read-back is pinned on: five steps, the third with one call and the
// fourth in two parts, so a step dropped before and a part dropped before each move a place on the document as
// written.
function coordinateDocument(id: string): AtifTrajectory {
  const whole = document(id, [
    userStep("One."),
    userStep("Two."),
    agentStep("Three.", [toolAction("call-1", "read_file", { path: "a" }, "a")]),
    userStep("Four, in two parts."),
    agentStep("Five."),
  ]);
  const first: ContentPart = { type: "text", text: "Four." };

  return updateIn(whole, ["trajectories", 0, "steps", 3, "content"], (content) => [
    first,
    ...(content ?? []),
  ]);
}

// The one mapping behind every reported coordinate, on a hand-authored document reduced by the contract's own strip:
// a step dropped whole shifts the ids after it, a dropped `first_step_id` restarts them on the document as written,
// and a part dropped shifts the parts after it, while an action keeps its id and a turn names no step.
test("callerOrigin reads a derive's step and part back to the caller's, through what the write removed", () => {
  const whole = coordinateDocument("probe-coordinates");
  const given = setIn(whole, ["trajectories", 0, "trajectory", "first_step_id"], 11);
  const reduced = stripFields(given, ["steps[1]", "steps[3].content[0]", "first_step_id"]);
  const toCaller = callerOrigin(given, reduced.document, reduced.removed);
  const written: Origin[] = [
    { from: "step", step: 1 },
    { from: "step", step: 2 },
    { from: "action", step: 2, action: "call-1" },
    { from: "part", step: 3, part: 0 },
    { from: "step", step: 4 },
    { from: "turn" },
  ];

  expect(reduced.document.trajectories[0]?.steps).toHaveLength(4);
  expect(written.map(toCaller)).toEqual([
    { from: "step", step: 11 },
    { from: "step", step: 13 },
    { from: "action", step: 13, action: "call-1" },
    { from: "part", step: 14, part: 1 },
    { from: "step", step: 15 },
    { from: "turn" },
  ]);
});

// A trajectory record, a step, and a part dropped before the refused part each move its place on the document as written.
test("callerCoordinates spells a derive refusal's path on the caller's document through what the write removed, for every class that carries one", () => {
  const whole = coordinateDocument("probe-refusals");
  const child = childTrajectory(
    "probe-child",
    { id: "probe-refusals", stepId: 3, actionId: "call-1", at: 5 },
    "helper",
    [userStep("Aside.")],
  );
  const given: AtifTrajectory = { ...whole, trajectories: [child, ...whole.trajectories] };
  const reduced = stripFields(given, ["trajectories[0]", "steps[1]", "steps[3].content[0]"]);
  const read = (error: unknown) =>
    callerCoordinates(given, reduced.document, reduced.removed, error);
  const unwritable = new UnwritableDocumentError("no row renders it", {
    harness: "example",
    path: "steps[2].content[0]",
  });
  const unsupported = new UnsupportedFieldsError(
    "example",
    [
      { path: "steps[2].content[0]", why: "no row" },
      { path: "agent.model.name", why: "no model" },
    ],
    "the derive",
  );
  const pathless = new UnwritableDocumentError("one trajectory per conversation", {
    harness: "example",
  });
  const plain = new Error("the profile holds no compaction request to clone");

  expect(reduced.document.trajectories).toHaveLength(1);
  expect(read(unwritable)).toMatchObject({
    harness: "example",
    path: "steps[3].content[1]",
    why: "no row renders it",
  });
  expect(read(unsupported)).toMatchObject({
    harness: "example",
    of: "the derive",
    paths: ["steps[3].content[1]", "agent.model.name"],
  });
  expect(read(pathless)).toBe(pathless);
  expect(read(plain)).toBe(plain);
});

// opencode's derive refuses a compaction turn whose history ends on a completed compaction, naming that step by
// its path, and its store refuses a system step without a compaction, which the drop takes off before the derive
// numbers the steps: the refusal a caller reads names the caller's own step, the one after the dropped one, read
// back as every origin is. The document with nothing before the compaction is the control, named the same with
// the flag and without.
test("a derive refusal after a drop names the caller's path: opencode names the compaction after a dropped step as steps[3], where the written document has it at steps[2]", async () => {
  using cache = cacheScope();
  await writeProfile(cache.root, OPENCODE_PROFILE);

  const ended = async (name: string, between: readonly Step[]) => {
    const path = join(fx.work, `${name}.atif.jsonl`);
    await writeFile(path, atifText(endedDocument(between)));

    return path;
  };
  const requestRefusal = async (atif: string, dropUnsupported: boolean) => {
    try {
      await request({ harness: OPENCODE, atif, turn: { type: "compact" }, dropUnsupported });
    } catch (error) {
      if (error instanceof UnwritableDocumentError) return error;
      throw error;
    }
    throw new Error("the request was not refused");
  };
  const control = await ended("ended-control", []);
  const shifted = await ended("ended-shifted", [
    {
      source: "system",
      start_time: "2026-01-02T10:00:05.000Z",
      content: [{ type: "text", text: "note" }],
    },
  ]);

  const plain = await requestRefusal(control, false);
  const flagged = await requestRefusal(control, true);
  const read = await requestRefusal(shifted, true);

  expect([plain.path, flagged.path, droppedBefore(flagged)]).toEqual(["steps[2]", "steps[2]", []]);
  expect(droppedBefore(read).map((field) => field.path)).toEqual(["steps[2]"]);
  expect({ harness: read.harness, path: read.path, why: read.why }).toEqual({
    harness: "opencode",
    path: "steps[3]",
    why: plain.why,
  });
});

// A root model naming no provider that no entry lists is refused by its own path on both paths, with the drop and
// without; the provider a later response names is not read for it.
test("a root model no entry lists is refused by its own path, not by a later response's provider, with the drop and without", async () => {
  using cache = cacheScope();
  await writeProfile(cache.root, OPENCODE_PROFILE);
  const unresolved = setInUnsafe(
    setInUnsafe(endedDocument([]), ["trajectories", 0, "trajectory", "agent", "model"], {
      name: "example-model",
    }),
    ["trajectories", 0, "steps", 1, "model"],
    { name: "gpt-6.3-astra", provider: "openai" },
  );
  const atif = join(fx.work, "unresolved-root.atif.jsonl");
  await writeFile(atif, atifText(unresolved));
  const refusal = async (dropUnsupported: boolean) => {
    try {
      await request({ harness: OPENCODE, atif, turn: TURN, dropUnsupported });
    } catch (error) {
      if (error instanceof UnwritableDocumentError) return { path: error.path, why: error.why };
      throw error;
    }
    throw new Error("the request was not refused");
  };

  const expected = {
    path: "agent.model.provider",
    why: expect.stringContaining('no provider entry lists "example-model"'),
  };
  expect(await refusal(false)).toEqual(expected);
  expect(await refusal(true)).toEqual(expected);
});

// A variant the row lacks is refused at the field that spelled it, with the drop and without: a document with no
// agent model, the provider lent by a response, and a later user step naming the variant is refused at that step's
// name, never at the response's provider (which the refusal once named, moved by the drop); a variant given for
// the request is refused as the argument.
test("a variant the row lacks is refused at the field that spelled it, with the drop and without, and one given for the request as the argument", async () => {
  using cache = cacheScope();
  await writeProfile(cache.root, OPENCODE_PROFILE);
  const spelled = setInUnsafe(
    document("probe-variant", [
      { source: "system", content: [{ type: "text", text: "Rules." }] },
      userStep("One."),
      { ...agentStep("Two."), model: { name: "mai-code-2", provider: "github-copilot" } },
      { ...userStep("Three."), model: { name: "mai-code-2#bogus" } },
    ]),
    ["trajectories", 0, "trajectory", "agent"],
    { name: "verbatim-probe", version: "0" },
  );
  const atif = join(fx.work, "unlisted-variant.atif.jsonl");
  await writeFile(atif, atifText(spelled));

  const unlisted = {
    path: "steps[3].model.name",
    why: expect.stringContaining(
      '"mai-code-2#bogus" is no selection the github-copilot entry serves',
    ),
  };
  for (const dropUnsupported of [false, true]) {
    const refused = request({ harness: OPENCODE, atif, turn: TURN, dropUnsupported });
    await expect(refused).rejects.toBeInstanceOf(UnwritableDocumentError);
    await expect(refused).rejects.toMatchObject(unlisted);
  }
  // The argument's refusal is a usage error, never the document's fault: the CLI exits differently by the class.
  const argued = request({
    harness: OPENCODE,
    atif,
    turn: TURN,
    dropUnsupported: true,
    model: "mai-code-2#bogus",
  });
  await expect(argued).rejects.not.toBeInstanceOf(UnwritableDocumentError);
  await expect(argued).rejects.toThrow(
    'the model "mai-code-2#bogus" given for the request is no selection the github-copilot entry serves',
  );
});

// The settled model is validated before the profile is read, whatever record spelled it: a user step's name, the
// argument, or none beside an agent model the walk refuses. The controls: the test's own empty cache against a
// closed registry (a read that went ahead fails on the fetch), and each refusal at the record that spelled the
// model, a caller's model the argument.
//
// An empty provider and a nameless agent model are the walk's fields: refused as such without the drop, the drop's
// hint with them; dropped, the resolution fills the provider or settles the request's model, and the variant is
// refused at the name that spelled it.
test("a root whose only model is a user step's is validated under the provider that step's name resolves to before the profile is read, with the drop and without; the refusals name that step, a caller's model the argument", async () => {
  using cache = cacheScope();
  const registry = await unreachableRegistry();
  const notices: string[] = [];
  const naming = (model: string) => ({ ...userStep("Hi."), model: { name: model } });
  // A user home whose configuration keys an entry by a string that is no provider id, the one entry listing only-here.
  const home = join(fx.work, "step-home");
  await outputJson(join(home, CONFIG_PATH), {
    providers: { "a/b": { models: { "only-here": {} } } },
  });
  const refused = (
    atif: string,
    options: { dropUnsupported: boolean; model?: string; userHome?: string },
  ) =>
    withVariable(NPM_REGISTRY_VARIABLE, registry, () =>
      request({
        harness: OPENCODE,
        atif,
        turn: TURN,
        notice: (line) => notices.push(line),
        ...options,
      }),
    );
  // The document's refusal at `path`, its why carrying the rule's kind and what it names, never the sentence whole.
  const rejected = async (refusal: Promise<unknown>, path: string, why: string) => {
    await expect(refusal).rejects.toBeInstanceOf(UnwritableDocumentError);
    await expect(refusal).rejects.toMatchObject({ path, why: expect.stringContaining(why) });
  };
  const unsupported = async (
    refusal: Promise<unknown>,
    fields: readonly { path: string; why?: string | ReturnType<typeof expect.stringContaining> }[],
  ) => {
    await expect(refusal).rejects.toBeInstanceOf(UnsupportedFieldsError);
    await expect(refusal).rejects.toMatchObject({ fields });
  };
  // A caller's model is refused as the argument, never as the document's fault (the CLI exits differently by the
  // class), the message naming the model as given and the rule's kind.
  const argued = async (refusal: Promise<unknown>, model: string, kind: string) => {
    await expect(refusal).rejects.not.toBeInstanceOf(UnwritableDocumentError);
    await expect(refusal).rejects.toThrow(
      `the model ${JSON.stringify(model)} given for the request`,
    );
    await expect(refusal).rejects.toThrow(kind);
  };
  const noProfile = (under: string) => `${under}, which opencode builds no profile under`;
  const unservedVariant = "no selection the github-copilot entry serves";
  const unservedBogus = `"mai-code-2#bogus" is ${unservedVariant}`;

  const variant = await opencodeRoot("step-variant", [naming("mai-code-2#bogus")]);
  const identity = await opencodeRoot("step-identity", [naming("google/gemma-4-12b-it")]);
  const emptied = await opencodeRoot("step-empty-provider", [userStep("Hi.")], {
    name: "mai-code-2#bogus",
    provider: "",
  });
  const shifted = await opencodeRoot("step-shifted", [
    { source: "system", content: [{ type: "text", text: "Rules." }] },
    naming("only-here"),
  ]);
  for (const dropUnsupported of [false, true]) {
    await rejected(refused(variant, { dropUnsupported }), "steps[0].model.name", unservedBogus);
    await rejected(
      refused(identity, { dropUnsupported }),
      "steps[0].model.provider",
      noProfile("kitani"),
    );
    await rejected(
      refused(shifted, { dropUnsupported, userHome: home }),
      "steps[1].model.provider",
      '"a/b" is no provider id',
    );
  }

  const nameless = {
    path: "agent.model",
    why: "the store spells a model by its name and provider; this one would have no name",
  };
  const unnamed = await opencodeRoot("agent-unnamed", [naming("mai-code-2#bogus")], {
    version: "1",
  });
  await unsupported(refused(unnamed, { dropUnsupported: false }), [
    nameless,
    { path: "steps[0].model" },
  ]);
  await rejected(refused(unnamed, { dropUnsupported: true }), "steps[0].model.name", unservedBogus);
  const unnamedBare = await opencodeRoot("agent-unnamed-bare", [userStep("Hi.")], { version: "1" });
  await unsupported(refused(unnamedBare, { dropUnsupported: false, model: "mai-code-2#bogus" }), [
    nameless,
  ]);
  await argued(
    refused(unnamedBare, { dropUnsupported: true, model: "mai-code-2#bogus" }),
    "mai-code-2#bogus",
    unservedVariant,
  );
  // The refusal is the store's whole, every field at once; dropped, the reply lends the root its provider and the
  // settled variant is refused at the step that spelled it.
  const compacted = await opencodeRoot(
    "agent-unnamed-compacted",
    [
      {
        source: "agent",
        model: { name: "mai-code-2", provider: "github-copilot" },
        content: [{ type: "text", text: "Hello." }],
        compaction: { trigger: "auto", summary: "Earlier work" },
      },
      naming("mai-code-2#bogus"),
    ],
    { version: "1" },
  );
  await unsupported(refused(compacted, { dropUnsupported: false }), [
    { path: "agent.model" },
    { path: "steps[0].compaction" },
    { path: "steps[1].model" },
  ]);
  await rejected(
    refused(compacted, { dropUnsupported: true }),
    "steps[1].model.name",
    unservedBogus,
  );
  // A root agent model the walk refuses whole for another reason lends no provider either: a name no encoding
  // gives back as given, under a provider the catalog carries, with a served model as the argument.
  const surrogate = await opencodeRoot("agent-surrogate", [userStep("Hi.")], {
    name: "\ud800",
    provider: "openai",
  });
  await unsupported(refused(surrogate, { dropUnsupported: false, model: "mai-code-2" }), [
    { path: "agent.model" },
  ]);
  // An agent whose every field the walk names keeps its record through the drops, so the refusal is the
  // document's, never a read of a field of nothing.
  const agentless = await opencodeRoot(
    "agent-agentless",
    [userStep("Hi.")],
    { provider: "" },
    {
      name: "\ud800",
    },
  );
  await unsupported(refused(agentless, { dropUnsupported: false, model: "mai-code-2" }), [
    { path: "agent.model" },
    { path: "agent.name" },
  ]);

  await unsupported(refused(emptied, { dropUnsupported: false }), [
    { path: "agent.model.provider", why: expect.stringContaining("an empty one is none") },
  ]);
  await rejected(refused(emptied, { dropUnsupported: true }), "agent.model.name", unservedBogus);

  const named = await opencodeRoot("step-named", [naming("mai-code-2")]);
  await argued(
    refused(named, { dropUnsupported: false, model: "mai-code-2#bogus" }),
    "mai-code-2#bogus",
    unservedVariant,
  );
  const bare = await opencodeRoot("step-bare", [userStep("Hi.")]);
  await argued(
    refused(bare, { dropUnsupported: true, model: "unknown-model-xyz" }),
    "unknown-model-xyz",
    'no provider entry lists "unknown-model-xyz"',
  );
  await argued(
    refused(bare, { dropUnsupported: true, model: "google/gemma-4-12b-it" }),
    "google/gemma-4-12b-it",
    noProfile("google"),
  );
  expect(existsSync(cache.root)).toBe(false);
  expect(notices.filter((line) => line.startsWith("building the profile"))).toEqual([]);
});

// The entries (provider.ts), the api's provider read, the profile key and the dialect agree on the caller's model,
// which no one of them says: the one entry listing a bare string, or the provider a spelling names, is the entry
// the request compiles under, whatever the root records. The registry is closed, so a read past the resolution
// fails on the fetch. The argument is the harness's reference, its first segment the provider (the google row's
// gemma-4-12b-it above, where the same text on a step is an id, the kitani row's).
test("opencode's entry follows the caller's model, bare on a root lending no provider or spelled <provider>/<id> on any root, the request in that entry's dialect; several entries or a malformed spelling refuse as the argument's usage error", async () => {
  using cache = cacheScope();
  await writeProfile(cache.root, profileUnder("gpt-6.3-astra"));
  await writeProfile(cache.root, profileUnder("gpt-6.3-astra", "profile-responses"));
  const registry = await unreachableRegistry();
  const bare = await opencodeRoot("entry-bare", [userStep("Say hello.")]);
  const recorded = await opencodeRoot(
    "entry-recorded",
    [userStep("Say hello."), agentStep("Hello.")],
    { name: "claude-opus-5" },
  );
  const named = await opencodeRoot("entry-named", [userStep("Say hello."), agentStep("Hello.")], {
    name: "claude-opus-5",
    provider: "anthropic",
  });
  const homeListing = async (name: string, providers: readonly string[]) => {
    const home = join(fx.work, `entry-home-${name}`);
    await mkdir(home, { recursive: true });
    if (providers.length > 0) {
      await outputJson(join(home, CONFIG_PATH), {
        providers: Object.fromEntries(
          providers.map((provider) => [provider, { models: { "gpt-6.3-astra": {} } }]),
        ),
      });
    }

    return home;
  };
  const anthropicHome = await homeListing("anthropic", ["anthropic"]);
  const openaiHome = await homeListing("openai", ["openai"]);
  const bothHome = await homeListing("both", ["anthropic", "openai"]);
  const emptyHome = await homeListing("none", []);
  const derived = (
    atif: string,
    options: { model: string; userHome: string; dropUnsupported?: boolean },
  ) =>
    withVariable(NPM_REGISTRY_VARIABLE, registry, () =>
      request({ harness: OPENCODE, atif, turn: TURN, ...options }),
    );
  // The dialect, the model the body names, and whether the anthropic betas ride on the head.
  const served = async (atif: string, options: Parameters<typeof derived>[1]) => {
    const made = await derived(atif, options);

    return [made.request.dialect, made.request.model, "anthropic-beta" in made.request.headers];
  };
  // A caller's model is refused as the argument, the message naming the rule's kind, never the document's fault;
  // an entry's ambiguity names the spelling to name the provider with.
  const usageError = async (refusal: Promise<unknown>, kind: string | RegExp) => {
    await expect(refusal).rejects.not.toBeInstanceOf(UnwritableDocumentError);
    await expect(refusal).rejects.toThrow(kind);
  };
  const namesSpelling = (refusal: Promise<unknown>) =>
    expect(refusal).rejects.toThrow("--model <provider>/<id>[#variant]");

  expect(await served(bare, { model: "gpt-6.3-astra", userHome: anthropicHome })).toEqual([
    "anthropic",
    "gpt-6.3-astra",
    true,
  ]);
  expect(await served(bare, { model: "gpt-6.3-astra", userHome: openaiHome })).toEqual([
    "openai-responses",
    "gpt-6.3-astra",
    false,
  ]);
  const both = derived(bare, { model: "gpt-6.3-astra", userHome: bothHome });
  await usageError(both, '2 provider entries list "gpt-6.3-astra" (anthropic, openai)');
  await namesSpelling(both);
  const catalog = derived(bare, { model: "gpt-6.3-astra", userHome: emptyHome });
  await usageError(catalog, /\d+ provider entries list "gpt-6.3-astra" \([^)]*\bopenai\b[^)]*\)/);
  await namesSpelling(catalog);
  // A recorded model naming none takes the spelled provider, so the walk refuses nothing with the drop and without.
  for (const dropUnsupported of [false, true]) {
    expect(
      await served(recorded, {
        model: "openai/gpt-6.3-astra",
        userHome: emptyHome,
        dropUnsupported,
      }),
    ).toEqual(["openai-responses", "gpt-6.3-astra", false]);
    expect(
      await served(recorded, {
        model: "anthropic/gpt-6.3-astra",
        userHome: emptyHome,
        dropUnsupported,
      }),
    ).toEqual(["anthropic", "gpt-6.3-astra", true]);
  }
  // A root naming its own provider keeps its rows; the request goes under the spelled entry, a bare string under
  // the root's.
  expect(await served(named, { model: "openai/gpt-6.3-astra", userHome: emptyHome })).toEqual([
    "openai-responses",
    "gpt-6.3-astra",
    false,
  ]);
  expect(await served(named, { model: "gpt-6.3-astra", userHome: emptyHome })).toEqual([
    "anthropic",
    "gpt-6.3-astra",
    true,
  ]);
  // The recorded model naming none under a bare string is the record's own refusal, naming the spelling.
  const ambiguous = derived(recorded, { model: "gpt-6.3-astra", userHome: emptyHome });
  await expect(ambiguous).rejects.toBeInstanceOf(UnwritableDocumentError);
  await expect(ambiguous).rejects.toMatchObject({
    path: "agent.model.provider",
    why: expect.stringContaining('provider entries list "claude-opus-5" ('),
  });
  await expect(ambiguous).rejects.toMatchObject({
    why: expect.stringContaining("--model <provider>/<id>[#variant]"),
  });
  // A malformed spelling is refused by the grammar, the provider before the first slash, the selection past it.
  await usageError(
    derived(bare, { model: "openai/", userHome: emptyHome }),
    'the model "openai/" given for the request is no model reference the harness reads: <provider>/<id>[#variant]',
  );
});

// The example script refuses an empty turn text and exits 1, so an empty text is the planted failing turn. After a
// drop the failure carries the dropped fields, as the write's own failure would, its type kept; with nothing dropped
// (fresh, the control) it carries none.
test(
  "a live turn that exits non-zero rejects with TurnExitError, carrying what the write dropped before it",
  async () => {
    const failing = (name: string) =>
      request({
        harness: example,
        atif: fx.atif(name),
        turn: { type: "user", text: "" },
        dropUnsupported: true,
        live: true,
      });

    const fresh = failing("fresh");
    await expect(fresh).rejects.toBeInstanceOf(TurnExitError);
    await expect(fresh).rejects.not.toHaveProperty("dropped");
    const compacted = failing("after-compaction");
    await expect(compacted).rejects.toBeInstanceOf(TurnExitError);
    await expect(compacted).rejects.toMatchObject({ dropped: [{ path: COMPACTION_COUNT }] });
  },
  scaled(120_000),
);

// A trajectory that records a cwd has the live run claim it: the fence shows the laid workspace there, so every
// session write targets the recorded cwd and a store that holds the cwd against its target, as claude-code's
// does, refuses nothing. Where no fence shows it, the run is refused by name before any write, so no store sees
// the session claiming another tree, and dropUnsupported drops nothing for it. The unit tier runs no real harness,
// so the example's writer under a call-through spy shows the target each write got. The case under auto measures
// the fence once, so it runs the branch that measurement names.

const REFUSED_UNDER_NONE =
  "a live run under none, which shows no tree at the recorded cwd, is refused by name before any write, dropUnsupported or not; " +
  "a trajectory recording no cwd asks the fence for nothing; a directory the caller names is the claim, refused the same way";

test(
  REFUSED_UNDER_NONE,
  async () => {
    const atif = await claimingAtif(fx.atif("fresh"), fx.work);
    using write = spyOn(exampleHarness.session, "write");
    const notices: string[] = [];
    const inputs = {
      harness: example,
      atif,
      turn: TURN,
      live: true as const,
      fence: "none" as const,
      notice: (line: string) => notices.push(line),
    };
    // The claim ended where no path continues, so a tree under it does not pass for it.
    const refused = (at: string) => new RegExp(`shows no tree at ${RegExp.escape(at)}(?![\\w./-])`);

    await expect(request(inputs)).rejects.toThrow(refused(CLAIM));
    await expect(request({ ...inputs, dropUnsupported: true })).rejects.toThrow(refused(CLAIM));
    expect(write).not.toHaveBeenCalled();
    expect(notices).toEqual([]);

    const plain = await request({ ...inputs, atif: fx.atif("fresh") });
    expect(plain.dropped).toEqual([]);
    expect(write).toHaveBeenCalledTimes(1);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain("fence: none");

    // A directory the caller names is the claim when nothing is recorded, so the fence is asked for it.
    notices.length = 0;
    const named = join(fx.work, "named-workspace");
    await mkdir(named, { recursive: true });
    await expect(request({ ...inputs, atif: fx.atif("fresh"), workspace: named })).rejects.toThrow(
      refused(await realpath(named)),
    );
    expect(write).toHaveBeenCalledTimes(1);
    expect(notices).toEqual([]);
  },
  BUILD_CAP,
);

const AT_THE_RECORDED_CWD =
  "through the fence auto picks here, the live run has its workspace at the recorded cwd (every session write targets it, the check is empty, and the notice names the claim), " +
  "or the check is refused naming every fence's reason, the refusal carrying each backend's failure as measured, before any write";

test(
  AT_THE_RECORDED_CWD,
  async () => {
    const atif = await claimingAtif(fx.atif("fresh"), fx.work);
    const CLAIMING = await measuredClaim(CLAIM, await exampleBinary(), { kind: "bind" });
    using write = spyOn(exampleHarness.session, "write");
    const notices: string[] = [];

    const checking = requestCheck({
      harness: example,
      atif,
      turn: TURN,
      notice: (line) => notices.push(line),
    });
    if (!CLAIMING.placed) {
      await expect(checking).rejects.toBeInstanceOf(NoFenceError);
      await expect(checking).rejects.toMatchObject({
        at: CLAIM,
        probes: failedAs(CLAIMING.probes),
      });
      expect(write).not.toHaveBeenCalled();
      expect(notices.some((line) => line.startsWith("fence: "))).toBe(false);
      return;
    }

    const checked = await checking;
    expect(checked.dropped).toEqual([]);
    expect(checked.entries).toEqual([]);
    expect(write).toHaveBeenCalled();
    expect(write.mock.calls.map(([, , target]) => target.workspace)).toEqual(
      write.mock.calls.map(() => CLAIM),
    );
    const placed = notices.find((line) => line.startsWith("fence: "));
    expect(placed).toContain(CLAIMING.fence);
    expect(placed).toContain(CLAIMING.tool);
    expect(placed).toMatch(new RegExp(`${RegExp.escape(CLAIM)}(?![\\w./-])`));
  },
  BUILD_CAP,
);

// A live run's harness writes stay in the sandbox and go with it, so a store measurement (the rows a resumed turn
// appends) had nothing to read. `keepSession` copies the files the store lists for the session, as the harness
// left them after the turn, each at its path under the sandbox's harness home, so the directory is a home the
// store reads; the sandbox goes as before. The listing the copy read is the control for the bytes: a call-through
// spy on the store's `files` snapshots each file as listed.
test(
  "keepSession on a live request copies the files the store lists after the turn, byte for byte at their paths under the harness home, and the sandbox is gone; a taken directory is refused before any write; a turn with no call copies nothing",
  async () => {
    const listing = exampleHarness.session.files;
    const snapshots: { home: string; files: [path: string, bytes: Buffer][] }[] = [];
    using files = spyOn(exampleHarness.session, "files").mockImplementation((home, id) => {
      const paths = listing(home, id);
      snapshots.push({ home, files: paths.map((path) => [path, readFileSync(path)]) });

      return paths;
    });
    using root = tmpdirScope("verbatim-request-kept-");
    const kept = join(fx.work, "kept");

    const result = await request({
      harness: example,
      atif: fx.atif("fresh"),
      turn: TURN,
      live: true,
      keepSession: kept,
    });

    const last = snapshots.at(-1);
    if (last === undefined) throw new Error("the store listed no files");
    expect(files).toHaveBeenCalled();
    expect(result.request.messages?.at(-1)?.parts).toEqual([{ type: "text", text: "Next." }]);
    expect(last.files.length).toBeGreaterThan(0);
    expect(isPresent(last.home)).toBe(false);
    expect(root.leftovers()).toEqual([]);
    const under = (path: string) => relative(last.home, path).split(sep).join("/");
    expect(pathsUnder(kept, (entry) => entry.isFile())).toEqual(
      last.files.map(([path]) => under(path)).sort(),
    );
    for (const [path, bytes] of last.files) {
      expect(readFileSync(join(kept, under(path))).equals(bytes)).toBe(true);
    }

    const taken = join(fx.work, "kept-taken");
    await mkdir(taken, { recursive: true });
    await writeFile(join(taken, "note.txt"), "");
    using write = spyOn(exampleHarness.session, "write");
    await expect(
      request({
        harness: example,
        atif: fx.atif("fresh"),
        turn: TURN,
        live: true,
        keepSession: taken,
      }),
    ).rejects.toThrow(`${taken} is not empty; a kept session goes into an empty directory`);
    expect(write).not.toHaveBeenCalled();

    const unasked = join(fx.work, "kept-unasked");
    await expect(
      request({
        harness: example,
        atif: fx.atif("fresh"),
        turn: { type: "user", text: "/help" },
        live: true,
        keepSession: unasked,
      }),
    ).rejects.toThrow("the harness made no model call for this user turn");
    expect(readdirSync(unasked)).toEqual([]);
  },
  BUILD_CAP,
);

// The kept directory as the caller spells it may name one directory to the kernel (a linked directory, then `..`)
// and another to a lexical join, where the copy would land beside a session the check never saw. The copy lands in
// the directory the check reached, `from` by the same spelling reads the session back, and nothing appears at the
// collapsed spelling; the plain spelling is the control.
test.each(["plain", "linked and `..`"] as const)(
  "keepSession spelled %s lands the copy in the directory the kernel reaches, which from reads by the same spelling, and the scratch holds nothing more",
  async (spelling) => {
    using scratch = mkdtempDisposableSync(join(fx.work, "spelled-"));
    const { spelled, physical, laid } = spelledDirectory(scratch.path, spelling);
    if (typeof physical !== "string")
      throw new Error(`${spelling} names a directory outside UTF-8`);

    await request({
      harness: example,
      atif: fx.atif("fresh"),
      turn: TURN,
      live: true,
      keepSession: spelled,
    });
    const read = await sessionDocumentOf(
      await from({ harness: { name: "example" }, home: spelled }),
    );

    expect(listed(scratch.path)).toEqual([...laid]);
    expect(exampleHarness.session.files(physical, "probe-fresh")).toHaveLength(1);
    expect(rootTrajectory(read.trajectory).steps.at(-2)?.content).toEqual([
      { type: "text", text: "Next." },
    ]);
  },
  BUILD_CAP,
);

// The kept directory is made once the placement has accepted the roots named: a harness home that is a regular
// file resolves (realpath takes a file) and is refused by the placement, so the kept directory is never made for
// a request that cannot run.
test(
  "keepSession makes no directory when a named root is refused by the placement: a regular file as the harness home",
  async () => {
    const file = join(fx.work, "home-file");
    await writeFile(file, "");
    const kept = join(fx.work, "kept-after-refused-home");

    await expect(
      request({
        harness: example,
        atif: fx.atif("fresh"),
        turn: TURN,
        live: true,
        home: file,
        keepSession: kept,
      }),
    ).rejects.toThrow(`the harness home ${file} is not a directory`);
    expect(existsSync(kept)).toBe(false);
  },
  BUILD_CAP,
);

// With no cwd recorded, the workspace named is the tree the derive reads, the cwd the session claims, and the
// directory the store judges the document against. Spelled through a linked directory and `..`, the store was
// handed the spelling while the tree was the kernel's; every side now names the kernel's directory. The plain
// spelling is the control.
test.each(["plain", "linked and `..`"] as const)(
  "workspace spelled %s: the store judges the document, and the derive reads the tree, at the directory the kernel reaches",
  async (spelling) => {
    using scratch = mkdtempDisposableSync(join(fx.work, "workspace-spelled-"));
    const { spelled, physical } = spelledDirectory(scratch.path, spelling);
    if (typeof physical !== "string")
      throw new Error(`${spelling} names a directory outside UTF-8`);
    await writeFile(join(physical, "AGENTS.md"), "Answer in one line.\n");
    using admit = spyOn(exampleHarness.session, "admit");

    const result = await request({
      harness: example,
      atif: fx.atif("fresh"),
      turn: TURN,
      workspace: spelled,
    });

    expect(systemText(result.request)).toContain("Answer in one line.");
    expect(admit).toHaveBeenCalledTimes(1);
    expect(admit.mock.calls[0]?.[2]).toEqual({
      home: expect.any(String),
      userHome: expect.any(String),
      workspace: await realpath(physical),
    });
  },
  BUILD_CAP,
);

// A rule's refusal read inside the fence spells the sandbox's homes, which are gone before a reader sees it: each
// is respelled where it stands as a whole path or the head of one, the harness home before the user home it
// stands under; a sibling name, a longer prefix, and a caller's path spelling a replacement pattern are untouched.
test("callerText respells a fenced refusal's sandbox homes as the caller's within path boundaries, the harness home first", () => {
  const sandbox = {
    home: "/tmp/sandbox-1/user/.claude",
    userHome: "/tmp/sandbox-1/user",
    workspace: "/home/example/project",
    tree: "/tmp/sandbox-1/tree",
  };
  const given = { ...sandbox, home: "/srv/claude-home", userHome: "/home/example" };
  const refusal =
    "/tmp/sandbox-1/user/.claude/settings.json sets alwaysThinkingEnabled; /tmp/sandbox-1/user/.mcp.json is read after it, under /tmp/sandbox-1/user.";

  expect(callerText(refusal, sandbox, given)).toBe(
    "/srv/claude-home/settings.json sets alwaysThinkingEnabled; /home/example/.mcp.json is read after it, under /home/example.",
  );
  for (const untouched of [
    "/tmp/sandbox-1/user+2/file",
    "/tmp/sandbox-1/user2/file",
    "/var/tmp/sandbox-1/user/file",
    "x/tmp/sandbox-1/user/file",
  ]) {
    expect(callerText(untouched, sandbox, given), untouched).toBe(untouched);
  }
  const dollars = { ...given, home: "/srv/a$&b/.claude", userHome: "/home/a$$b" };
  expect(
    callerText("/tmp/sandbox-1/user/.claude/x and /tmp/sandbox-1/user/y", sandbox, dollars),
  ).toBe("/srv/a$&b/.claude/x and /home/a$$b/y");
  // One home for both roots on the sandbox's side answers as the harness home.
  const oneHome = { ...sandbox, home: sandbox.userHome };
  expect(callerText("/tmp/sandbox-1/user/f", oneHome, given)).toBe("/srv/claude-home/f");
  expect(callerText(refusal, given, given)).toBe(refusal);
});

// An external-run refusal the derive raised against the sandbox's placement names the caller's file, rebased by
// segment under the harness home or the user home, the harness home first; a plain error is respelled by its words
// with the original kept as its cause; a typed error, a file elsewhere, and a derive against the caller's own
// placement are as given.
test("callerPlaced respells an external-run refusal's file and a plain error's words from the sandbox's homes to the caller's", () => {
  const sandbox = {
    home: "/tmp/sandbox-1/user/.claude",
    userHome: "/tmp/sandbox-1/user",
    workspace: "/home/example/project",
    tree: "/tmp/sandbox-1/tree",
  };
  const given = { ...sandbox, home: "/srv/claude-home", userHome: "/home/example" };
  const refusal = (file: string) =>
    new ExternalRunError({ kind: "hook", file, key: "hooks.SessionStart", effect: "x", row: "r" });
  const fileOf = (error: unknown) => (error as ExternalRunError).run.file;

  expect(
    fileOf(callerPlaced(refusal("/tmp/sandbox-1/user/.claude/settings.json"), sandbox, given)),
  ).toBe("/srv/claude-home/settings.json");
  expect(fileOf(callerPlaced(refusal("/tmp/sandbox-1/user/.mcp.json"), sandbox, given))).toBe(
    "/home/example/.mcp.json",
  );
  const sibling = refusal("/tmp/sandbox-1/user2/.mcp.json");
  expect(callerPlaced(sibling, sandbox, given)).toBe(sibling);
  const elsewhere = refusal("/home/example/project/.mcp.json");
  expect(callerPlaced(elsewhere, sandbox, given)).toBe(elsewhere);
  const plain = new Error("/tmp/sandbox-1/user/.claude/settings.json sets x");
  const respelled = callerPlaced(plain, sandbox, given) as Error;
  expect([respelled.message, respelled.cause]).toEqual([
    "/srv/claude-home/settings.json sets x",
    plain,
  ]);
  const unchanged = new Error("nothing of the sandbox");
  expect(callerPlaced(unchanged, sandbox, given)).toBe(unchanged);
  class Typed extends Error {}
  const typed = new Typed("/tmp/sandbox-1/user/.claude/settings.json by a typed route");
  expect(callerPlaced(typed, sandbox, given)).toBe(typed);
  const own = refusal("/tmp/sandbox-1/user/.claude/settings.json");
  expect(callerPlaced(own, sandbox, sandbox)).toBe(own);
});

// The API reads the profile under the string the plug-in names before the derive (`namedModels`, then
// `profilesUnder`, src/api/request/request.ts), a consistency across the API, the plug-in, and the cache the
// source cannot express: codex names the previous model where it compacts under it before the turn, and the
// request derived is that model's compaction, composed from the profile stored under its string; with no name the
// own profile alone is read.
test("a codex thread whose compaction compatibility hash moved derives the previous model's compaction from the profile stored under its string, read by the API before the derive; the unmoved hash derives under the asked model", async () => {
  using cache = cacheScope();
  using scratch = tmpdirScope("verbatim-request-named-");
  const codex: ResolvedHarness = { ...CODEX_PROFILE.harness, binary: undefined };
  const hashed = (profile: typeof CODEX_PROFILE, hash: string) =>
    setInUnsafe(
      profile,
      ["exemplars", "turn_context", "payload", "comp_hash"],
      hash,
    ) as typeof CODEX_PROFILE;
  const levels = ["low", "medium", "high", "xhigh"].map((effort) => ({ effort }));
  const previous = setInUnsafe(
    setInUnsafe(
      hashed({ ...CODEX_PROFILE, model: "example-model" }, "2911"),
      ["request", "compact", "headers", "x-probe"],
      "previous",
    ),
    ["exemplars", "catalog"],
    { type: "catalog", payload: { slug: "example-model", supported_reasoning_levels: levels } },
  ) as typeof CODEX_PROFILE;
  await writeProfile(cache.root, previous);
  // The thread: the text-turn fixture, its kept turn context under example-model with the hash 2911.
  const document = await readCodexFixture("text-turn.jsonl");
  const { path: rollout, lines } = keptRollout(document);
  const contextAt = lines.findIndex((line) => line.type === "turn_context");
  const trajectory = setInUnsafe(
    document.trajectory,
    [...rollout, "lines", contextAt, "payload", "comp_hash"],
    "2911",
  );
  const atif = join(scratch.path, "hashed.atif.jsonl");
  await writeFile(atif, atifText(trajectory));

  // The asked model's profile carries another hash: the previous model's compaction, from its own profile.
  await writeProfile(cache.root, hashed({ ...CODEX_PROFILE, model: "slot-model" }, "3000"));
  const moved = await request({ harness: codex, atif, turn: TURN, model: "slot-model" });
  expect(moved.request.model).toBe("example-model");
  expect(moved.request.headers["x-probe"]).toBe("previous");
  expect(moved.request.params.reasoning?.effort).toBe("medium");
  expect(moved.request.messages?.at(-1)?.parts[0]).toMatchObject({
    type: "text",
    text: expect.stringMatching(/^You are performing a CONTEXT CHECKPOINT COMPACTION/),
  });

  // The same hash on both: nothing before the turn, the asked model's own request under its profile.
  await writeProfile(cache.root, hashed({ ...CODEX_PROFILE, model: "slot-model" }, "2911"));
  const same = await request({ harness: codex, atif, turn: TURN, model: "slot-model" });
  expect(same.request.model).toBe("slot-model");
  expect(same.request.headers["x-probe"]).toBeUndefined();
});
