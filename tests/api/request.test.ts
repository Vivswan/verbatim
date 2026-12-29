// `request` through the library: the model defaults to the trajectory's and a caller's wins, the body is the request
// rendered through the plug-in's dialect, `requestCheck` names the version beside the remainder, a live write drops
// what the store refuses and the result lists it, and a date exists only as `calendarDay` parses it.
import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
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
} from "../../src/api/index.ts";
import type { AtifTrajectory } from "../../src/atif/document/records.ts";
import { readAtifFile } from "../../src/atif/v2/read.ts";
import { writeAtifV2 } from "../../src/atif/v2/write.ts";
import { withoutFields } from "../../src/harnesses/contract/records.ts";
import { harness as exampleHarness } from "../../src/harnesses/example/harness/harness.ts";
import { cacheRoot } from "../../src/profile/store/records.ts";
import { readProfile, writeProfile } from "../../src/profile/store/store.ts";
import { type Fixture, fixture } from "../cli/commands/commands.ts";
import { BUILD_CAP } from "../helpers/constants.ts";
import { exampleProfile } from "../helpers/profiles.ts";

const TURN = { type: "user", text: "Next." } as const;

// Every compaction count a document holds, in step order.
function tokenCounts(document: AtifTrajectory): number[] {
  return document.trajectories
    .flatMap((entry) => entry.steps ?? [])
    .flatMap((step) => step.compaction?.tokens_before ?? []);
}

let fx: Fixture;
let example: ResolvedHarness;

beforeAll(async () => {
  fx = await fixture();
  example = await resolveHarness({ harness: { name: "example" } });
}, BUILD_CAP);

afterAll(async () => {
  await fx[Symbol.asyncDispose]();
});

test("derived: the model is the trajectory's unless given, and the body is the request through the example's anthropic dialect", async () => {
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
});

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
  const given = await request({ harness: example, atif: path, turn: TURN, model: "given-model" });
  expect(given.request.model).toBe("given-model");
});

test("a profile whose derivation is inexact rejects a derived request with InexactProfileError", async () => {
  const root = cacheRoot(process.env);
  const exact = await readProfile(root, { name: "example", version: "1.0.0" });
  await writeProfile(root, exampleProfile(exact, ["system"]));
  try {
    await expect(
      request({ harness: example, atif: fx.atif("fresh"), turn: TURN }),
    ).rejects.toBeInstanceOf(InexactProfileError);
  } finally {
    await writeProfile(root, exact);
  }
});

// The example store carries no compaction token count, so the after-compaction member is the planted drop: the live
// write drops that one field and the result lists it as `to` would; the check derives from the document as written,
// which the example's derivation would not show (it never reads the count), so the document handed to it is
// observed, the file read back the control; a derived request, which writes nothing, drops nothing.
test(
  "a live request and a check drop what the example's store refuses and list it, the check deriving from the document as written; a derived request drops nothing",
  async () => {
    const atif = fx.atif("after-compaction");
    const live = await request({ harness: example, atif, turn: TURN, live: true });
    expect(live.dropped.map((field) => field.path)).toEqual(["steps[7].compaction.tokens_before"]);

    using derives = spyOn(exampleHarness, "deriveRequest");
    const checked = await requestCheck({ harness: example, atif, turn: TURN });
    const derivedFrom = derives.mock.calls.map(([session]) => tokenCounts(session.trajectory));
    expect(checked.dropped).toEqual(live.dropped);
    expect(checked.entries).toEqual([]);
    expect(tokenCounts(readAtifFile(atif).document)).toHaveLength(1);
    expect(derivedFrom).toEqual([[]]);

    const derived = await request({ harness: example, atif, turn: TURN });
    expect(derived.dropped).toEqual([]);
  },
  BUILD_CAP,
);

// The example script refuses an empty turn text and exits 1, so an empty text is the planted failing turn. After a
// drop the failure carries the dropped fields, as the write's own failure would, its type kept; with nothing dropped
// (fresh, the control) it carries none.
test("a live turn that exits non-zero rejects with TurnExitError, carrying what the write dropped before it", async () => {
  const failing = (name: string) =>
    request({
      harness: example,
      atif: fx.atif(name),
      turn: { type: "user", text: "" },
      live: true,
    });

  await expect(failing("fresh")).rejects.toBeInstanceOf(TurnExitError);
  await expect(failing("fresh")).rejects.not.toHaveProperty("dropped");
  await expect(failing("after-compaction")).rejects.toBeInstanceOf(TurnExitError);
  await expect(failing("after-compaction")).rejects.toMatchObject({
    dropped: [{ path: "steps[7].compaction.tokens_before" }],
  });
}, 120_000);
