// `request` through the library: the model defaults to the trajectory's and a caller's wins, the body is the request
// rendered through the plug-in's dialect, `requestCheck` names the version beside the remainder, every path refuses
// what the store refuses as `to` does or drops and lists it when asked, and a date exists only as `calendarDay`
// parses it.
import { afterAll, beforeAll, expect, onTestFinished, spyOn, test, vi } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setInUnsafe } from "@thi.ng/paths";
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
} from "../../src/api/index.ts";
import { callerAlignmentOf, callerOrigin } from "../../src/api/request.ts";
import { rootTrajectory, stepIdAt } from "../../src/atif/document/model.ts";
import type { AtifTrajectory } from "../../src/atif/document/records.ts";
import { readAtifFile } from "../../src/atif/v2/read.ts";
import { writeAtifV2 } from "../../src/atif/v2/write.ts";
import { stripFields, withoutFields } from "../../src/harnesses/contract/paths.ts";
import { harness as exampleHarness } from "../../src/harnesses/example/harness/harness.ts";
import { agentStep, document, toolAction, userStep } from "../../src/profile/probe/suite/util.ts";
import { cacheRoot } from "../../src/profile/store/records.ts";
import { hasProfile, readProfile, writeProfile } from "../../src/profile/store/store.ts";
import type { Origin, Request } from "../../src/request/records.ts";
import {
  profile as claudeCodeProfile,
  FOREIGN_ATIF,
} from "../harnesses/claude-code/harness/fixtures.ts";
import { BUILD_CAP } from "../helpers/profile/constants.ts";
import { builtExample, exampleProfile, type SuiteFixture } from "../helpers/profile/example.ts";

const TURN = { type: "user", text: "Next." } as const;
// The one field of the after-compaction member the example's store has no place for.
const COMPACTION_COUNT = "steps[7].compaction.tokens_before";
// The claude-code fixture profile's version, settled with no binary: its profile is exact, so a request derives.
const CLAUDE_CODE: ResolvedHarness = { ...claudeCodeProfile().harness, binary: undefined };

// Every compaction count a document holds, in step order.
function tokenCounts(document: AtifTrajectory): number[] {
  return document.trajectories
    .flatMap((entry) => entry.steps ?? [])
    .flatMap((step) => step.compaction?.tokens_before ?? []);
}

let fx: SuiteFixture;
let example: ResolvedHarness;

beforeAll(async () => {
  fx = await builtExample();
  example = await resolveHarness({ harness: { name: "example" } });
}, BUILD_CAP);

afterAll(async () => {
  await fx[Symbol.asyncDispose]();
});

test(
  "derived: the model is the trajectory's unless given, and the body is the request through the example's anthropic dialect; a model the cache holds no profile for is built under it on first use",
  async () => {
    const root = cacheRoot(process.env);
    const key = { harness: { name: "example", version: "1.0.0" }, model: "other-model" };
    expect(await hasProfile(root, key)).toBe(false);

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
      renderRequest({ request: derived.request, dialect: "anthropic" }),
    );
    expect(fixed.request.model).toBe("other-model");
    expect((await readProfile(root, key)).model).toBe("other-model");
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
  const nameless = withoutFields(readAtifFile(fx.atif("fresh")).document, ["agent.model"]);
  const path = join(fx.work, "nameless.atif.jsonl");
  await writeFile(path, writeAtifV2(nameless));

  await expect(request({ harness: example, atif: path, turn: TURN })).rejects.toBeInstanceOf(
    MissingModelError,
  );
  // An empty name, given or the document's, is none: the ATIF schema admits it and no profile can be keyed by it.
  await expect(
    request({ harness: example, atif: path, turn: TURN, model: "" }),
  ).rejects.toBeInstanceOf(MissingModelError);
  const unnamed = join(fx.work, "unnamed.atif.jsonl");
  const document = readAtifFile(fx.atif("fresh")).document;
  await writeFile(
    unnamed,
    writeAtifV2(
      setInUnsafe(document, ["trajectories", 0, "trajectory", "agent", "model", "name"], ""),
    ),
  );
  await expect(request({ harness: example, atif: unnamed, turn: TURN })).rejects.toBeInstanceOf(
    MissingModelError,
  );
  // The given model's profile, stood up from the built one so no build runs here.
  const root = cacheRoot(process.env);
  const exact = await readProfile(root, {
    harness: { name: "example", version: "1.0.0" },
    model: "probe-model",
  });
  await writeProfile(root, { ...exact, model: "given-model" });
  const given = await request({ harness: example, atif: path, turn: TURN, model: "given-model" });
  expect(given.request.model).toBe("given-model");
});

test("a profile whose derivation is inexact rejects a derived request with InexactProfileError", async () => {
  const root = cacheRoot(process.env);
  const exact = await readProfile(root, {
    harness: { name: "example", version: "1.0.0" },
    model: "probe-model",
  });
  await writeProfile(root, exampleProfile(exact, ["system"]));
  try {
    await expect(
      request({ harness: example, atif: fx.atif("fresh"), turn: TURN }),
    ).rejects.toBeInstanceOf(InexactProfileError);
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
    expect(tokenCounts(readAtifFile(atif).document)).toHaveLength(1);
  },
  BUILD_CAP,
);

// claude-code's writer refuses the after-compaction member's compaction step whole (a boundary row needs both token
// counts), so the document as written has one step fewer and the derive numbers steps on it; every id a caller reads
// is the caller's own, so the origins and the map name the file's steps: its last is 10, and 8, the dropped one, is
// named by nothing. Ids read off the written document would end at 9 and name 8.
test("a step dropped whole: the derived request's origins and the map name the caller's step ids, not the written document's", async () => {
  await writeProfile(cacheRoot(process.env), claudeCodeProfile());
  const atif = fx.atif("after-compaction");
  const root = rootTrajectory(readAtifFile(atif).document);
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
}, 60_000);

// With no workspace named, `to` judges the document against the trajectory's own cwd, and so does the write a derived
// request learns its document by: claude-code carries the foreign fixture's recorded cwd and refuses nothing there,
// where a temp workspace would refuse its environment whole; so plain `request` and the map derive without a flag.
test("with no workspace named, request judges the write against the trajectory's cwd as to does: the foreign fixture derives with nothing dropped", async () => {
  // The profile under the model the foreign fixture names, the one a request on it reads.
  await writeProfile(cacheRoot(process.env), { ...claudeCodeProfile(), model: "example-model" });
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

// The one mapping behind every reported coordinate, on a hand-authored document reduced by the contract's own strip:
// a step dropped whole shifts the ids after it, a dropped `first_step_id` restarts them on the document as written,
// and a part dropped shifts the parts after it, while an action keeps its id and a turn names no step.
test("callerOrigin reads a derive's step and part back to the caller's, through what the write removed", () => {
  const steps = [
    userStep("One."),
    userStep("Two."),
    agentStep("Three.", [toolAction("call-1", "read_file", { path: "a" }, "a")]),
    userStep("Four, in two parts."),
    agentStep("Five."),
  ];
  const whole = document("probe-coordinates", steps);
  const [root] = whole.trajectories;
  if (root === undefined) throw new Error("the document has no trajectory");
  const given = {
    ...whole,
    trajectories: [
      {
        ...root,
        trajectory: { ...root.trajectory, first_step_id: 11 },
        steps: root.steps.map((step, index) =>
          index === 3
            ? { ...step, content: [{ type: "text", text: "Four." }, ...(step.content ?? [])] }
            : step,
        ),
      },
    ],
  } as typeof whole;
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
