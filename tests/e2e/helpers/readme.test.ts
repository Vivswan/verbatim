// The README cell's grammar and its verdict, which nothing else enforces: the slot is held to the built profile's
// derived_exact both ways, planted wrong cells the controls, and a cell off the grammar, one linking another section,
// or a missing row, column, or table fails by name. The table is the first under `## Harnesses` alone; a name with no
// code span still names its row.
import { expect, test } from "bun:test";
import type { Profile } from "../../../src/profile/store/records.ts";
import { exampleProfile } from "../../helpers/profiles.ts";
import { harnessTable, requestCellVerdict } from "./readme.ts";
import type { Verdict } from "./report.ts";

const PAGE = [
  "# A tool",
  "",
  "`alpha`, `beta`, and `gamma` convert sessions; see [the gaps](GAPS.md#alpha).",
  "",
  "## Harnesses",
  "",
  "| Harness   | `to` (ATIF to session) | `request` (next turn)                       |",
  "| --------- | ---------------------- | ------------------------------------------- |",
  "| `alpha`   | [yes](GAPS.md#alpha)   | [`--live`; derived served](GAPS.md#alpha)   |",
  "| `beta`    | [yes](GAPS.md#beta)    | [`--live`; derived off](GAPS.md#beta)       |",
  "| `gamma`   | [yes](GAPS.md#gamma)   | derived served; [`--live`](GAPS.md#gamma)   |",
  "| `delta`   | [yes](GAPS.md#delta)   | [`--live`; derived off](GAPS.md#beta)       |",
  "| `epsilon` | [yes](GAPS.md#epsilon) | `--live`; derived off                       |",
  "| `theta`   | [yes](GAPS.md#theta)   | [`--live`](GAPS.md#theta); derived off      |",
  "| `iota`    | [yes](GAPS.md#iota)    | [`--live`; derived ~~off~~](GAPS.md#iota)   |",
  "| `kappa`   | [yes](GAPS.md#kappa)   | \\[`--live`; derived off](GAPS.md#kappa)     |",
  "| `lambda`  | [yes](GAPS.md#lambda)  | [`--live`; derived ![off](off.svg)](GAPS.md#lambda) |",
  "| \\`mu\\`    | [yes](GAPS.md#mu)      | [`--live`; derived off](GAPS.md#mu)         |",
  "| nu        | [yes](GAPS.md#nu)      | [`--live`; derived served](GAPS.md#nu)      |",
  '| `xi`      | [yes](GAPS.md#xi)      | [`--live`; derived off](GAPS.md#xi "derived served") |',
  "",
  "| Binary | `request` |",
  "| ------ | --------- |",
  "| `zeta` | derived   |",
  "",
  "## Other notes",
  "",
  "| Harness | `request` (next turn)                |",
  "| ------- | ------------------------------------ |",
  "| `eta`   | [`--live`; derived off](GAPS.md#eta) |",
  "",
].join("\n");
const GRAMMAR = "the grammar is [`--live`; derived served|off](GAPS.md#<name>)";

function profileNamed(name: string, open: string[] = []): Profile {
  return exampleProfile({ harness: { name, version: "1" } }, open);
}

function labelOf(name: string): string {
  return `README.md ${name}: the request cell says derived served exactly when the built profile is exact`;
}

function failing(name: string, detail: string): Verdict {
  return { label: labelOf(name), ok: false, detail };
}

test("the first table under ## Harnesses is read whole, each row by its name and each cell as inline markdown with literal text escaped; a later table and another section's count for nothing", () => {
  const table = harnessTable(PAGE);

  expect(table?.header).toEqual(["Harness", "`to` (ATIF to session)", "`request` (next turn)"]);
  expect(table?.rows).toEqual(
    new Map([
      ["alpha", ["`alpha`", "[yes](GAPS.md#alpha)", "[`--live`; derived served](GAPS.md#alpha)"]],
      ["beta", ["`beta`", "[yes](GAPS.md#beta)", "[`--live`; derived off](GAPS.md#beta)"]],
      ["gamma", ["`gamma`", "[yes](GAPS.md#gamma)", "derived served; [`--live`](GAPS.md#gamma)"]],
      ["delta", ["`delta`", "[yes](GAPS.md#delta)", "[`--live`; derived off](GAPS.md#beta)"]],
      ["epsilon", ["`epsilon`", "[yes](GAPS.md#epsilon)", "`--live`; derived off"]],
      ["theta", ["`theta`", "[yes](GAPS.md#theta)", "[`--live`](GAPS.md#theta); derived off"]],
      ["iota", ["`iota`", "[yes](GAPS.md#iota)", "[`--live`; derived ~~off~~](GAPS.md#iota)"]],
      ["kappa", ["`kappa`", "[yes](GAPS.md#kappa)", "\\[`--live`; derived off](GAPS.md#kappa)"]],
      [
        "lambda",
        [
          "`lambda`",
          "[yes](GAPS.md#lambda)",
          "[`--live`; derived ![off](off.svg)](GAPS.md#lambda)",
        ],
      ],
      ["\\`mu\\`", ["\\`mu\\`", "[yes](GAPS.md#mu)", "[`--live`; derived off](GAPS.md#mu)"]],
      ["nu", ["nu", "[yes](GAPS.md#nu)", "[`--live`; derived served](GAPS.md#nu)"]],
      ["xi", ["`xi`", "[yes](GAPS.md#xi)", '[`--live`; derived off](GAPS.md#xi "derived served")']],
    ]),
  );
  expect(
    harnessTable(
      "## Harnesses\n\nNo table here.\n\n## Other notes\n\n| Harness |\n| --- |\n| `eta` |\n",
    ),
  ).toBeUndefined();
  expect(harnessTable("## Other\n\n| a |\n| - |\n| b |\n")).toBeUndefined();
});

test("a cell passes when its slot agrees with derived_exact, and fails naming what the profile measured when it does not", () => {
  const inexact = ["messages", "system"];

  expect(requestCellVerdict(profileNamed("alpha"), PAGE)).toEqual({
    label: labelOf("alpha"),
    ok: true,
  });
  expect(requestCellVerdict(profileNamed("beta", inexact), PAGE)).toEqual({
    label: labelOf("beta"),
    ok: true,
  });
  expect(requestCellVerdict(profileNamed("nu"), PAGE)).toEqual({ label: labelOf("nu"), ok: true });

  expect(requestCellVerdict(profileNamed("alpha", inexact), PAGE)).toEqual(
    failing(
      "alpha",
      "the cell says derived served, yet the profile built at alpha@1 has open kinds messages, system: it must say derived off",
    ),
  );
  expect(requestCellVerdict(profileNamed("beta"), PAGE)).toEqual(
    failing(
      "beta",
      "the cell says derived off, yet the profile built at beta@1 is exact: it must say derived served",
    ),
  );
});

test.each([
  ["gamma", 'reads "derived served; [`--live`](GAPS.md#gamma)"', "the slot first"],
  ["epsilon", 'reads "`--live`; derived off"', "no link"],
  ["theta", 'reads "[`--live`](GAPS.md#theta); derived off"', "the link on the flag alone"],
  ["iota", 'reads "[`--live`; derived ~~off~~](GAPS.md#iota)"', "the slot struck through"],
  ["kappa", 'reads "\\\\[`--live`; derived off](GAPS.md#kappa)"', "a link the page spells as text"],
  [
    "lambda",
    'reads "[`--live`; derived ![off](off.svg)](GAPS.md#lambda)"',
    "an image for the slot",
  ],
  ["xi", 'reads "[`--live`; derived off](GAPS.md#xi \\"derived served\\")"', "a link with a title"],
])("%s is off the grammar: %s (%s)", (name, reads) => {
  expect(requestCellVerdict(profileNamed(name), PAGE)).toEqual(
    failing(name, `the request cell for ${name} ${reads}; ${GRAMMAR}`),
  );
});

test.each([
  [
    "delta",
    "the request cell for delta links GAPS.md#beta, not GAPS.md#delta",
    "another section linked",
  ],
  ["eta", "README.md's harness table has no row for eta", "a row under another heading"],
  ["zeta", "README.md's harness table has no row for zeta", "a row in a later table"],
  [
    "mu",
    "README.md's harness table has no row for mu",
    "a name between backticks the page spells as text",
  ],
])("%s fails: %s (%s)", (name, detail) => {
  expect(requestCellVerdict(profileNamed(name), PAGE)).toEqual(failing(name, detail));
});

test("a table without the request column, and a page without the table, fail by name", () => {
  const columnless = PAGE.replace("`request` (next turn)", "next turn");

  expect(requestCellVerdict(profileNamed("alpha"), columnless)).toEqual(
    failing("alpha", "README.md's harness table has no `request` column"),
  );
  expect(requestCellVerdict(profileNamed("alpha"), "# A tool\n\nNo harnesses.\n")).toEqual(
    failing("alpha", "README.md has no table under ## Harnesses"),
  );
});
