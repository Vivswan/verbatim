// `request` through the library: the model defaults to the trajectory's and a caller's wins, the body is the request
// rendered through the plug-in's dialect, `requestCheck` names the version beside the remainder, and a date exists
// only as `calendarDay` parses it.
import { afterAll, beforeAll, expect, test } from "bun:test";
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
import { readAtifFile } from "../../src/atif/v2/read.ts";
import { writeAtifV2 } from "../../src/atif/v2/write.ts";
import { withoutFields } from "../../src/harnesses/contract/records.ts";
import { cacheRoot } from "../../src/profile/store/records.ts";
import { readProfile, writeProfile } from "../../src/profile/store/store.ts";
import { type Fixture, fixture } from "../cli/commands/commands.ts";
import { BUILD_CAP } from "../helpers/constants.ts";
import { exampleProfile } from "../helpers/profiles.ts";

const TURN = { type: "user", text: "Next." } as const;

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

// The example script refuses an empty turn text and exits 1, so an empty text is the planted failing turn.
test("a live turn that exits non-zero rejects with TurnExitError", async () => {
  await expect(
    request({
      harness: example,
      atif: fx.atif("fresh"),
      turn: { type: "user", text: "" },
      live: true,
    }),
  ).rejects.toBeInstanceOf(TurnExitError);
}, 60_000);
