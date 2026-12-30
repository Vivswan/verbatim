// `request` through the library: the model defaults to the trajectory's and a caller's wins, the body is the request
// rendered through the plug-in's dialect, `requestCheck` names the version beside the remainder, every path refuses
// what the store refuses as `to` does or drops and lists it when asked, and a date exists only as `calendarDay`
// parses it.
import {
  afterAll,
  beforeAll,
  expect,
  onTestFinished,
  setDefaultTimeout,
  spyOn,
  test,
  vi,
} from "bun:test";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setIn, setInUnsafe, updateIn } from "@thi.ng/paths";
import {
  calendarDay,
  InexactProfileError,
  MissingModelError,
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
} from "../../src/api/index.ts";
import { callerAlignmentOf, callerOrigin, callerRefusal } from "../../src/api/request.ts";
import { rootTrajectory, stepIdAt } from "../../src/atif/document/model.ts";
import type { AtifTrajectory, ContentPart } from "../../src/atif/document/records.ts";
import { readAtifFile } from "../../src/atif/v2/read.ts";
import { harness as claudeCodeHarness } from "../../src/harnesses/claude-code/harness/harness.ts";
import { stripFields, trajectoryKeys, withoutFields } from "../../src/harnesses/contract/paths.ts";
import {
  droppedBefore,
  refusalOf,
  refuseField,
  type UnsupportedField,
} from "../../src/harnesses/contract/records.ts";
import { harness as exampleHarness } from "../../src/harnesses/example/harness/harness.ts";
import { walk as exampleWalk } from "../../src/harnesses/example/session/write.ts";
import {
  agentStep,
  childTrajectory,
  document,
  toolAction,
  userStep,
} from "../../src/profile/probe/suite/util.ts";
import type { Profile } from "../../src/profile/store/records.ts";
import { readProfile, storedProfile, writeProfile } from "../../src/profile/store/store.ts";
import type { Origin, Request } from "../../src/request/records.ts";
import { NONE_NOTICE, NONE_UNPLACED } from "../../src/sandbox/fence/backends/none.ts";
import { FOREIGN_ATIF } from "../harnesses/claude-code/harness/fixtures.ts";
import { withRecordedCwd } from "../harnesses/example/harness/fixtures.ts";
import { reasonedDocument } from "../harnesses/opencode/harness/refusals.ts";
import { PROFILE as OPENCODE_PROFILE } from "../harnesses/opencode/harness/store.ts";
import { atifText } from "../helpers/atif/text.ts";
import { STORE_CAP } from "../helpers/host/constants.ts";
import { cacheScope } from "../helpers/profile/cache.ts";
import { BUILD_CAP } from "../helpers/profile/constants.ts";
import {
  builtExample,
  builtProfile,
  EXAMPLE_KEY,
  exampleProfile,
  type SuiteFixture,
} from "../helpers/profile/example.ts";
import { fixtureProfile } from "../helpers/profile/fixtures.ts";
import { CLAIM, measuredClaim } from "../sandbox/process/fixtures.ts";

const TURN = { type: "user", text: "Next." } as const;
// The one field of the after-compaction member the example's store has no place for.
const COMPACTION_COUNT = "steps[7].compaction.tokens_before";
// The claude-code fixture profile's version, settled with no binary: its profile is exact, so a request derives.
const CLAUDE_CODE: ResolvedHarness = {
  ...fixtureProfile(claudeCodeHarness).harness,
  binary: undefined,
};
// The opencode fixture profile's version, settled with no binary: its store drops the reasoning part the ATIF schema
// spells, and its derive refuses the reasoning row by its path.
const OPENCODE: ResolvedHarness = { ...OPENCODE_PROFILE.harness, binary: undefined };
// Most cases plant a profile in a cache of their own or write a session, so the file, its in-memory tests included,
// runs under the store cap.
setDefaultTimeout(STORE_CAP);

// Every compaction count a document holds, in step order.
function tokenCounts(document: AtifTrajectory): number[] {
  return document.trajectories
    .flatMap((entry) => entry.steps ?? [])
    .flatMap((step) => step.compaction?.tokens_before ?? []);
}

let fx: SuiteFixture;
let example: ResolvedHarness;
let exact: Profile;

beforeAll(async () => {
  fx = await builtExample();
  example = await resolveHarness({ harness: { name: "example" } });
  exact = await builtProfile();
}, BUILD_CAP);

afterAll(async () => {
  await fx[Symbol.asyncDispose]();
});

test(
  "derived: the model is the trajectory's unless given, and the body is the request through the example's anthropic dialect; a model the cache holds no profile for is built under it on first use",
  async () => {
    using cache = cacheScope();
    await writeProfile(cache.root, exact);

    const key = { ...EXAMPLE_KEY, model: "other-model" };
    expect(await storedProfile(cache.root, key)).toBeUndefined();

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

test("requestMap names the version beside the typed alignment and the printed rows: the derived request's last message is the turn", async () => {
  const mapped = await requestMap({ harness: example, atif: fx.atif("fresh"), turn: TURN });
  const derived = await request({ harness: example, atif: fx.atif("fresh"), turn: TURN });

  expect(mapped.harness).toEqual({ name: "example", version: "1.0.0" });
  expect(mapped.alignment.messages).toHaveLength(derived.request.messages?.length ?? 0);
  expect(mapped.alignment.messages.at(-1)).toEqual({ from: "turn" });
  expect(mapped.report.trimEnd().split("\n").at(-1)).toMatch(/^messages\[\d+\] +the turn$/);
});

test("calendarDay, the one source of a request's date, takes a leap day and refuses a day the calendar lacks", () => {
  expect<string>(calendarDay("2024-02-29")).toBe("2024-02-29");
  expect(() => calendarDay("2026-02-30")).toThrow("a calendar day is YYYY-MM-DD, not 2026-02-30");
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

// The profile a request reads is keyed by the provider the trajectory's agent names where the plug-in declares it;
// an undeclared id, or none, reads the launcher's own. The provider profile stood up here is inexact, so its
// selection shows as the refusal the launcher's own never raises.
test("a trajectory naming a declared provider reads the profile built under it; an undeclared one reads the launcher's own", async () => {
  using cache = cacheScope();
  await writeProfile(cache.root, exact);
  await writeProfile(cache.root, {
    ...exampleProfile(exact, ["system"]),
    provider: "example-provider",
  });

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

test("a profile whose derivation is inexact rejects a derived request with InexactProfileError", async () => {
  using cache = cacheScope();
  await writeProfile(cache.root, exampleProfile(exact, ["system"]));

  await expect(
    request({ harness: example, atif: fx.atif("fresh"), turn: TURN }),
  ).rejects.toBeInstanceOf(InexactProfileError);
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
// dialect has is refused by path with the request named, as the store's refusal names the trajectory, and dropped
// and listed under the same flag; the harness's own shape renders the request as it is, extras and all.
test("renderRequest in another dialect refuses a key only the harness's dialect has, drops and lists it when asked, and renders the own dialect as is", () => {
  const own: Request = {
    harness: { name: "example", version: "1.0.0" },
    dialect: "anthropic",
    model: "m",
    messages: [{ role: "user", parts: [{ type: "text", text: "hi" }] }],
    params: { max_tokens: 1, extras: { top_k: 3 } },
  };

  expect(() => renderRequest({ request: own, dialect: "openai-chat" })).toThrow(
    UnsupportedFieldsError,
  );
  expect(() => renderRequest({ request: own, dialect: "openai-chat" })).toThrow(
    "the openai-chat shape has no place for one field of the request:\n  params.extras.top_k: a key of the anthropic shape, which no rule carries into the openai-chat shape",
  );
  expect(renderRequest({ request: own, dialect: "openai-chat", dropUnsupported: true })).toEqual({
    body: { model: "m", max_completion_tokens: 1, messages: [{ role: "user", content: "hi" }] },
    dropped: [
      {
        path: "params.extras.top_k",
        why: "a key of the anthropic shape, which no rule carries into the openai-chat shape",
      },
    ],
    mapped: [],
  });
  expect(renderRequest({ request: own, dialect: "anthropic" })).toEqual({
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
test("callerRefusal spells a derive refusal's path on the caller's document through what the write removed, for every class that carries one", () => {
  const whole = coordinateDocument("probe-refusals");
  const child = childTrajectory(
    "probe-child",
    { id: "probe-refusals", stepId: 3, actionId: "call-1", at: 5 },
    "helper",
    [userStep("Aside.")],
  );
  const given: AtifTrajectory = { ...whole, trajectories: [child, ...whole.trajectories] };
  const reduced = stripFields(given, ["trajectories[0]", "steps[1]", "steps[3].content[0]"]);
  const read = (error: unknown) => callerRefusal(given, reduced.document, reduced.removed, error);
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
    message: "example cannot write steps[3].content[1]: no row renders it",
  });
  expect(read(unsupported)).toMatchObject({
    harness: "example",
    of: "the derive",
    paths: ["steps[3].content[1]", "agent.model.name"],
    message:
      "example has no place for 2 fields of the derive:\n  steps[3].content[1]: no row\n  agent.model.name: no model",
  });
  expect(read(pathless)).toBe(pathless);
  expect(read(plain)).toBe(plain);
});

// opencode's derive refuses a reasoning row by its path, and its store refuses the reasoning part the ATIF schema
// spells, which the drop takes off before the derive numbers the parts: the refusal a caller reads names the
// caller's own part, the one after the dropped one, read back as every origin is. The document with nothing before
// the row is the control, named the same with the flag and without.
test("a derive refusal after a drop names the caller's path: opencode names the reasoning row after a dropped part as content[1], where the written document has it at content[0]", async () => {
  using cache = cacheScope();
  await writeProfile(cache.root, OPENCODE_PROFILE);

  const reasoned = async (name: string, before: readonly ContentPart[]) => {
    const path = join(fx.work, `${name}.atif.jsonl`);
    await writeFile(path, atifText(reasonedDocument(before)));

    return path;
  };
  const requestRefusal = async (atif: string, dropUnsupported: boolean) => {
    try {
      await request({ harness: OPENCODE, atif, turn: TURN, dropUnsupported });
    } catch (error) {
      if (error instanceof UnwritableDocumentError) return error;
      throw error;
    }
    throw new Error("the request was not refused");
  };
  const control = await reasoned("reasoned-control", []);
  const shifted = await reasoned("reasoned-shifted", [
    { type: "reasoning", reasoning: { text: "Hmm." } },
  ]);

  const plain = await requestRefusal(control, false);
  const flagged = await requestRefusal(control, true);
  const read = await requestRefusal(shifted, true);

  expect([plain.path, flagged.path, droppedBefore(flagged)]).toEqual([
    "steps[1].content[0]",
    "steps[1].content[0]",
    [],
  ]);
  expect(droppedBefore(read).map((field) => field.path)).toEqual(["steps[1].content[0]"]);
  expect({ harness: read.harness, path: read.path, why: read.why }).toEqual({
    harness: "opencode",
    path: "steps[1].content[1]",
    why: plain.why,
  });
  expect(read.message).toBe(`opencode cannot write steps[1].content[1]: ${plain.why}`);
});

// The example script refuses an empty turn text and exits 1, so an empty text is the planted failing turn. After a
// drop the failure carries the dropped fields, as the write's own failure would, its type kept; with nothing dropped
// (fresh, the control) it carries none.
test("a live turn that exits non-zero rejects with TurnExitError, carrying what the write dropped before it", async () => {
  const failing = (name: string) =>
    request({
      harness: example,
      atif: fx.atif(name),
      turn: { type: "user", text: "" },
      dropUnsupported: true,
      live: true,
    });

  await expect(failing("fresh")).rejects.toBeInstanceOf(TurnExitError);
  await expect(failing("fresh")).rejects.not.toHaveProperty("dropped");
  await expect(failing("after-compaction")).rejects.toBeInstanceOf(TurnExitError);
  await expect(failing("after-compaction")).rejects.toMatchObject({
    dropped: [{ path: COMPACTION_COUNT }],
  });
}, 120_000);

// A trajectory that records a cwd has the live run claim it: the fence shows the laid workspace there when it can,
// and a store that holds the recorded cwd against the claim, as claude-code's does, then refuses nothing. Where the
// fence cannot, the run stays in the sandbox's own tree and the store's refusal says which fence and which path;
// with dropUnsupported the field is dropped and listed as `to` lists it. The unit tier runs no real harness and the
// example's own file carries any cwd, so a store that claims the cwd is the example's writer under a spy, refusing
// through the contract's own fold as a plug-in's walk does. The fence auto picks here is measured once at load.
const CLAIMS_CWD =
  "the store's rows carry the session's cwd, so a recorded one apart from it has no place";
const EXAMPLE_BINARY = (await exampleHarness.launch.binary()) ?? { path: "", version: "" };
const CLAIMING = await measuredClaim(CLAIM, EXAMPLE_BINARY);
const PLACED = CLAIMING.placed;

function refusingCwd(document: AtifTrajectory, workspace: string): UnsupportedField[] {
  const out: UnsupportedField[] = [];
  for (const [index, record] of document.trajectories.entries()) {
    for (const [position, environment] of (record.trajectory.environments ?? []).entries()) {
      if (environment.cwd !== undefined && environment.cwd !== workspace) {
        refuseField(
          out,
          [...trajectoryKeys(document, index), "environments", position, "cwd"],
          CLAIMS_CWD,
        );
      }
    }
  }

  return out;
}

// The example's writer holding the recorded cwd against the claim, for the span of the spy.
function claimingStore() {
  const { session } = exampleHarness;
  const write = session.write.bind(session);

  return spyOn(session, "write").mockImplementation(async (document, profile, target) => {
    const refused = refusalOf("example", document.trajectory, (reduced) => [
      ...exampleWalk({ ...document, trajectory: reduced }, target),
      ...refusingCwd(reduced, target.workspace),
    ]);
    if (refused !== undefined) throw refused;

    return write(document, profile, target);
  });
}

// The fresh member with the claim recorded as its cwd, as a file.
async function claimingAtif(): Promise<string> {
  const path = join(fx.work, "claiming.atif.jsonl");
  const recorded = withRecordedCwd((await readAtifFile(fx.atif("fresh"))).document, CLAIM);
  await writeFile(path, atifText(recorded));

  return path;
}

const KEPT_IN_TREE =
  "a live run under none, which shows no tree at the recorded cwd, runs in the sandbox's own tree: " +
  "a store that claims the cwd refuses it naming the fence and the path; dropUnsupported drops and lists it as to does; " +
  "a trajectory recording no cwd asks the fence for nothing";

test(
  KEPT_IN_TREE,
  async () => {
    const atif = await claimingAtif();
    using store = claimingStore();
    const notices: string[] = [];
    const inputs = {
      harness: example,
      atif,
      turn: TURN,
      live: true as const,
      isolate: "none" as const,
      notice: (line: string) => notices.push(line),
    };
    const note = `the none fence leaves the workspace in the sandbox's own tree, not at ${CLAIM}: ${NONE_UNPLACED}`;
    const kept = (at: string) =>
      `${NONE_NOTICE}; the workspace stays in the sandbox's own tree, not at ${at}: ${NONE_UNPLACED}`;

    const refusal = request(inputs);
    await expect(refusal).rejects.toBeInstanceOf(UnsupportedFieldsError);
    await expect(refusal).rejects.toMatchObject({
      fields: [
        { path: expect.stringMatching(/^environments/), why: expect.stringContaining(`; ${note}`) },
      ],
    });
    expect(notices).toEqual([kept(CLAIM)]);

    const dropped = await request({ ...inputs, dropUnsupported: true });
    expect(dropped.dropped).toHaveLength(1);
    expect(dropped.dropped[0]?.path).toMatch(/^environments/);
    expect(dropped.dropped[0]?.why).not.toContain("fence");
    expect(store).toHaveBeenCalled();

    // A field the store refuses with the workspace at the claim too is not the fence's doing: with the example's
    // walk made to refuse the recorded cwd under any workspace, the refusal keeps its own reason alone.
    using walk = spyOn(exampleHarness.session, "walk").mockImplementation((document) =>
      refusingCwd(document.trajectory, "/nowhere/else"),
    );
    const unconditional = request(inputs);
    await expect(unconditional).rejects.toBeInstanceOf(UnsupportedFieldsError);
    await expect(unconditional).rejects.toMatchObject({
      fields: [
        { path: expect.stringMatching(/^environments/), why: expect.not.stringContaining("fence") },
      ],
    });
    walk.mockRestore();

    notices.length = 0;
    const plain = await request({ ...inputs, atif: fx.atif("fresh") });
    expect(plain.dropped).toEqual([]);
    expect(notices).toEqual([NONE_NOTICE]);

    // A directory the caller names is the claim when nothing is recorded, so the fence is asked for it.
    notices.length = 0;
    const named = join(fx.work, "named-workspace");
    await mkdir(named, { recursive: true });
    const given = await request({ ...inputs, atif: fx.atif("fresh"), workspace: named });
    expect(given.dropped).toEqual([]);
    expect(notices).toEqual([kept(await realpath(named))]);
  },
  BUILD_CAP,
);

const AT_THE_RECORDED_CWD =
  "through the fence auto picks here, the live run has its workspace at the recorded cwd: a store that claims the cwd refuses nothing, the check is empty, and the notice names the claim";

test.skipIf(!PLACED)(
  `${AT_THE_RECORDED_CWD}${CLAIMING.skipped}`,
  async () => {
    const atif = await claimingAtif();
    using _store = claimingStore();
    const notices: string[] = [];

    const checked = await requestCheck({
      harness: example,
      atif,
      turn: TURN,
      notice: (line) => notices.push(line),
    });

    expect(checked.dropped).toEqual([]);
    expect(checked.entries).toEqual([]);
    expect(notices).toContain(
      `isolate: ${CLAIMING.fence} (${CLAIMING.tool}), the workspace at ${CLAIM}`,
    );
  },
  BUILD_CAP,
);
