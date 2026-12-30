// The gate's own decision on a listed string, which the GAPS.md kind check cannot make since the catalog kind has
// its row there: an exact profile that reports the kind fails on it, a clean exact profile passes both verdicts, and
// an inexact one fails naming its open kinds, each with the model string in the label.
import { expect, test } from "bun:test";
import { profileOf } from "../../../src/profile/store/records.ts";
import { EXAMPLE_FIELDS, exampleProfile } from "../../helpers/profile/example.ts";
import { listedProfileVerdicts } from "./listed.ts";

const NOTE =
  "the binary carries no row for the model claude-opus-6: the request is the no-row shape";

test("an exact profile passes both verdicts, one reporting the catalog kind fails the second with the gap's note, and an inexact one fails the first naming its open kinds", () => {
  const clean = exampleProfile({ model: "claude-opus-5" });
  const catalog = profileOf(
    { ...EXAMPLE_FIELDS, model: "claude-opus-6" },
    { ...clean.gaps, unverified: [{ kind: "published-catalog", note: NOTE }] },
  );

  expect(listedProfileVerdicts(clean)).toEqual([
    { label: 'the profile under "claude-opus-5" is exact', ok: true },
    { label: 'the build under "claude-opus-5" reports no published-catalog gap', ok: true },
  ]);
  expect(listedProfileVerdicts(catalog)).toEqual([
    { label: 'the profile under "claude-opus-6" is exact', ok: true },
    {
      label: 'the build under "claude-opus-6" reports no published-catalog gap',
      ok: false,
      detail: NOTE,
    },
  ]);
  expect(listedProfileVerdicts(exampleProfile({ model: "a/b" }, ["messages", "system"]))).toEqual([
    {
      label: 'the profile under "a/b" is exact',
      ok: false,
      detail: 'derived differs from live under "a/b": open kinds messages, system',
    },
    { label: 'the build under "a/b" reports no published-catalog gap', ok: true },
  ]);
});
