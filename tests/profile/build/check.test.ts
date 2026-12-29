// The check's comparison decides the nightly's exit code: a build time or binary path counted as drift would fail
// every healthy check, and a changed prompt not counted would let the harness drift under a green nightly.
import { expect, test } from "bun:test";
import { profileDrift } from "../../../src/profile/build/check.ts";
import { exampleProfile } from "../../helpers/profiles.ts";

test("a rebuild that differs only in built_at and binary is no drift", () => {
  const stored = exampleProfile();
  const rebuilt = exampleProfile({
    built_at: "2026-01-03T00:00:00.000Z",
    binary: "/tmp/x/example",
  });

  expect(profileDrift(stored, rebuilt)).toEqual({ entries: [], report: "" });
});

test("a changed prompt text is drift, reported as its changed line", () => {
  const stored = exampleProfile();
  const rebuilt = exampleProfile({
    built_at: "2026-01-03T00:00:00.000Z",
    prompt: { ...stored.prompt, text: `${stored.prompt.text}\nBe brief.` },
  });

  const drift = profileDrift(stored, rebuilt);

  expect(drift.entries.map((entry) => entry.path)).toEqual(["prompt.text"]);
  expect(drift.report).toContain("--- prompt.text\tstored\n+++ prompt.text\trebuilt\n");
  expect(drift.report).toContain("\n+Be brief.\n");
  expect(drift.report).not.toContain("built_at");
});

test("a tool definition that changed and a gap list that changed are both drift", () => {
  const stored = exampleProfile();
  const rebuilt = exampleProfile(
    { tools: [{ type: "function", name: "read_file", description: "Read a file, whole." }] },
    ["tools"],
  );

  expect(profileDrift(stored, rebuilt).entries.map((entry) => entry.path)).toEqual([
    "derived_exact",
    "gaps.open",
    "tools[0].description",
    "tools[0].parameters",
  ]);
});

test("a settled gap that appeared is drift of the settled list alone: derived_exact stays as it was", () => {
  const stored = exampleProfile();
  const settled = { kind: "atif-fields", note: "writer fresh: steps[1].stop_reason" };
  const rebuilt = exampleProfile({}, [], [settled]);

  const drift = profileDrift(stored, rebuilt);

  expect(drift.entries.map((entry) => entry.path)).toEqual(["gaps.settled"]);
  expect(drift.report).toContain("--- gaps.settled\tstored\n+++ gaps.settled\trebuilt\n");
  expect(drift.report).toContain('+    "note": "writer fresh: steps[1].stop_reason"\n');
});
