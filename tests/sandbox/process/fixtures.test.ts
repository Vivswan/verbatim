// The claim measurement is a reading, never a pass: a probe no host gave (a broken control, a claim with no plan)
// is raised whatever comes after it, a later backend that works included, since the test it would feed could not
// tell a defect from the host; every backend absent is a measured refusal carrying each probe; a working backend
// after absent ones is placed. The backends are scripted, so the reading is observed apart from what this host can
// mount.
import { expect, setDefaultTimeout, test } from "bun:test";
import type { FenceBackend, FencedProgram } from "../../../src/sandbox/fence/select/records.ts";
import { SANDBOX_CAP } from "../../helpers/host/constants.ts";
import { exampleBinary } from "../../helpers/profile/example.ts";
import { scripted } from "../fence/select/fixtures.ts";
import { CLAIM, measuredClaim } from "./fixtures.ts";

setDefaultTimeout(SANDBOX_CAP);

const BINARY = await exampleBinary();

// A scripted backend whose placement control exits `code` instead of reading.
function exiting(tool: string, log: string[], code: number): FenceBackend {
  const base = scripted(tool, log, { places: true });

  return {
    ...base,
    wrap: (program: FencedProgram) =>
      program.plan === undefined
        ? base.wrap(program)
        : [process.execPath, "-e", `process.exit(${code})`],
  };
}

function absent(tool: string, log: string[]): FenceBackend {
  return { ...scripted(tool, log, { places: true }), absent: () => `${tool} is not on PATH` };
}

test("a broken probe before a working backend is raised, never read as placed", async () => {
  const log: string[] = [];
  const candidates = [exiting("failing", log, 7), scripted("places", log, { places: true })];

  await expect(measuredClaim(CLAIM, BINARY, candidates)).rejects.toThrow(
    "for a reason the host did not give:\n  container (failing) broken: the container fence could not show a tree at",
  );
  // The exiting control is not the scripted one, so it logs nothing of its own.
  expect(log).toEqual(["failing:network", "places:network", "places:placement"]);
});

test("every backend absent is a measured refusal carrying each probe, and a working backend after absent ones is placed", async () => {
  const log: string[] = [];

  const refused = await measuredClaim(CLAIM, BINARY, [absent("first", log), absent("second", log)]);
  expect(refused).toEqual({
    placed: false,
    probes: [
      {
        fence: "container",
        tool: "first",
        works: false,
        kind: "absent",
        reason: "first is not on PATH",
      },
      {
        fence: "container",
        tool: "second",
        works: false,
        kind: "absent",
        reason: "second is not on PATH",
      },
    ],
  });
  expect(log).toEqual([]);

  const placed = await measuredClaim(CLAIM, BINARY, [
    absent("first", log),
    scripted("second", log, { places: true }),
  ]);
  expect(placed).toEqual({ placed: true, fence: "container", tool: "second" });
  expect(log).toEqual(["second:network", "second:placement"]);
});
