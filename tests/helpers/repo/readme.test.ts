// The README cells' grammars and their readings, which nothing else enforces: the request cell's slot is held to
// every built profile's derived_exact both ways (one inexact profile among exact ones turns the slot off), planted
// wrong cells the controls, and a cell off the grammar, one linking another section, or a missing row, column, or
// table fails by name; the models cell reads as the strings it lists, none for the probe name alone, and a cell off
// its grammar fails by name. The table is the first under `## Harnesses` alone; a name with no code span still
// names its row.
import { expect, test } from "bun:test";
import type { Profile } from "../../../src/profile/store/records.ts";
import { exampleProfile } from "../profile/example.ts";
import { harnessTable, listedModels, requestCellVerdict } from "./readme.ts";
import type { Verdict } from "./verdict.ts";

const PAGE = [
  "# A tool",
  "",
  "`alpha`, `beta`, and `gamma` convert sessions; see [the gaps](GAPS.md#alpha).",
  "",
  "## Harnesses",
  "",
  "| Harness   | `to` (ATIF to session) | `request` (next turn)                       | `models` (gated)    |",
  "| --------- | ---------------------- | ------------------------------------------- | ------------------- |",
  "| `alpha`   | [yes](GAPS.md#alpha)   | [`--live`; derived served](GAPS.md#alpha)   | `a-1`, `a-2`        |",
  "| `beta`    | [yes](GAPS.md#beta)    | [`--live`; derived off](GAPS.md#beta)       | probe name only     |",
  "| `gamma`   | [yes](GAPS.md#gamma)   | derived served; [`--live`](GAPS.md#gamma)   | a-1                 |",
  "| `delta`   | [yes](GAPS.md#delta)   | [`--live`; derived off](GAPS.md#beta)       | `d-1`; `d-2`        |",
  "| `epsilon` | [yes](GAPS.md#epsilon) | `--live`; derived off                       |                     |",
  "| `theta`   | [yes](GAPS.md#theta)   | [`--live`](GAPS.md#theta); derived off      | `t-1`,              |",
  "| `iota`    | [yes](GAPS.md#iota)    | [`--live`; derived ~~off~~](GAPS.md#iota)   | probe name only, `i-1` |",
  "| `kappa`   | [yes](GAPS.md#kappa)   | \\[`--live`; derived off](GAPS.md#kappa)     | `k-1`               |",
  "| `lambda`  | [yes](GAPS.md#lambda)  | [`--live`; derived ![off](off.svg)](GAPS.md#lambda) | probe name only |",
  "| \\`mu\\`    | [yes](GAPS.md#mu)      | [`--live`; derived off](GAPS.md#mu)         | probe name only     |",
  "| nu        | [yes](GAPS.md#nu)      | [`--live`; derived served](GAPS.md#nu)      | probe name only     |",
  "| `omicron` | [yes](GAPS.md#omicron) | [`--live`; derived off](GAPS.md#omicron)    | ``o-1`, `o-2``      |",
  "| `rho`     | [yes](GAPS.md#rho)     | [`--live`; derived off](GAPS.md#rho)        | `r-1[1m]`, `r/2`    |",
  '| `xi`      | [yes](GAPS.md#xi)      | [`--live`; derived off](GAPS.md#xi "derived served") | probe name only |',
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

function profileNamed(name: string, open: string[] = [], model = "probe-model"): Profile {
  return exampleProfile({ harness: { name, version: "1" }, model }, open);
}

function labelOf(name: string): string {
  return `README.md ${name}: the request cell says derived served exactly when every profile built at the pin is exact`;
}

function failing(name: string, detail: string): Verdict {
  return { label: labelOf(name), ok: false, detail };
}

test("the first table under ## Harnesses is read whole, each row by its name and each cell as inline markdown with literal text escaped; a later table and another section's count for nothing", () => {
  const table = harnessTable(PAGE);

  expect(table?.header).toEqual([
    "Harness",
    "`to` (ATIF to session)",
    "`request` (next turn)",
    "`models` (gated)",
  ]);
  expect(table?.rows).toEqual(
    new Map([
      [
        "alpha",
        [
          "`alpha`",
          "[yes](GAPS.md#alpha)",
          "[`--live`; derived served](GAPS.md#alpha)",
          "`a-1`, `a-2`",
        ],
      ],
      [
        "beta",
        [
          "`beta`",
          "[yes](GAPS.md#beta)",
          "[`--live`; derived off](GAPS.md#beta)",
          "probe name only",
        ],
      ],
      [
        "gamma",
        ["`gamma`", "[yes](GAPS.md#gamma)", "derived served; [`--live`](GAPS.md#gamma)", "a-1"],
      ],
      [
        "delta",
        [
          "`delta`",
          "[yes](GAPS.md#delta)",
          "[`--live`; derived off](GAPS.md#beta)",
          "`d-1`; `d-2`",
        ],
      ],
      ["epsilon", ["`epsilon`", "[yes](GAPS.md#epsilon)", "`--live`; derived off", ""]],
      [
        "theta",
        ["`theta`", "[yes](GAPS.md#theta)", "[`--live`](GAPS.md#theta); derived off", "`t-1`,"],
      ],
      [
        "iota",
        [
          "`iota`",
          "[yes](GAPS.md#iota)",
          "[`--live`; derived ~~off~~](GAPS.md#iota)",
          "probe name only, `i-1`",
        ],
      ],
      [
        "kappa",
        ["`kappa`", "[yes](GAPS.md#kappa)", "\\[`--live`; derived off](GAPS.md#kappa)", "`k-1`"],
      ],
      [
        "lambda",
        [
          "`lambda`",
          "[yes](GAPS.md#lambda)",
          "[`--live`; derived ![off](off.svg)](GAPS.md#lambda)",
          "probe name only",
        ],
      ],
      [
        "\\`mu\\`",
        ["\\`mu\\`", "[yes](GAPS.md#mu)", "[`--live`; derived off](GAPS.md#mu)", "probe name only"],
      ],
      [
        "nu",
        ["nu", "[yes](GAPS.md#nu)", "[`--live`; derived served](GAPS.md#nu)", "probe name only"],
      ],
      [
        "omicron",
        [
          "`omicron`",
          "[yes](GAPS.md#omicron)",
          "[`--live`; derived off](GAPS.md#omicron)",
          "`o-1\\`, \\`o-2`",
        ],
      ],
      [
        "rho",
        [
          "`rho`",
          "[yes](GAPS.md#rho)",
          "[`--live`; derived off](GAPS.md#rho)",
          "`r-1\\[1m]`, `r/2`",
        ],
      ],
      [
        "xi",
        [
          "`xi`",
          "[yes](GAPS.md#xi)",
          '[`--live`; derived off](GAPS.md#xi "derived served")',
          "probe name only",
        ],
      ],
    ]),
  );
  expect(
    harnessTable(
      "## Harnesses\n\nNo table here.\n\n## Other notes\n\n| Harness |\n| --- |\n| `eta` |\n",
    ),
  ).toBeUndefined();
  expect(harnessTable("## Other\n\n| a |\n| - |\n| b |\n")).toBeUndefined();
});

test("a cell passes when its slot agrees with every profile's derived_exact, an inexact one among exact ones turning it off, and fails naming what the profiles measured when it does not", () => {
  const inexact = ["messages", "system"];

  expect(requestCellVerdict([profileNamed("alpha")], PAGE)).toEqual({
    label: labelOf("alpha"),
    ok: true,
  });
  expect(requestCellVerdict([profileNamed("beta", inexact)], PAGE)).toEqual({
    label: labelOf("beta"),
    ok: true,
  });
  expect(
    requestCellVerdict([profileNamed("beta"), profileNamed("beta", inexact, "m-1")], PAGE),
  ).toEqual({
    label: labelOf("beta"),
    ok: true,
  });
  expect(requestCellVerdict([profileNamed("nu")], PAGE)).toEqual({
    label: labelOf("nu"),
    ok: true,
  });

  expect(requestCellVerdict([profileNamed("alpha", inexact)], PAGE)).toEqual(
    failing(
      "alpha",
      "the cell says derived served, yet the profile built at alpha@1 --model probe-model has open kinds messages, system: it must say derived off",
    ),
  );
  expect(
    requestCellVerdict(
      [
        profileNamed("alpha"),
        profileNamed("alpha", ["system"], "m-1"),
        profileNamed("alpha", ["tools"], "m-2"),
      ],
      PAGE,
    ),
  ).toEqual(
    failing(
      "alpha",
      "the cell says derived served, yet the profile built at alpha@1 --model m-1 has open kinds system and the profile built at alpha@1 --model m-2 has open kinds tools: it must say derived off",
    ),
  );
  expect(requestCellVerdict([profileNamed("beta"), profileNamed("beta", [], "m-1")], PAGE)).toEqual(
    failing(
      "beta",
      'the cell says derived off, yet every profile built at beta@1 is exact ("probe-model", "m-1"): it must say derived served',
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
  expect(requestCellVerdict([profileNamed(name)], PAGE)).toEqual(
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
  expect(requestCellVerdict([profileNamed(name)], PAGE)).toEqual(failing(name, detail));
});

test("a table without the request column, and a page without the table, fail by name", () => {
  const columnless = PAGE.replace("`request` (next turn)", "next turn");

  expect(requestCellVerdict([profileNamed("alpha")], columnless)).toEqual(
    failing("alpha", "README.md's harness table has no `request` column"),
  );
  expect(requestCellVerdict([profileNamed("alpha")], "# A tool\n\nNo harnesses.\n")).toEqual(
    failing("alpha", "README.md has no table under ## Harnesses"),
  );
});

const MODELS_GRAMMAR = "the grammar is probe name only, or `<model>`, `<model>`, ...";

test("the models cell reads as the strings it lists, a `[1m]` suffix as the page spells it, none for the probe name alone, whatever the row's other cells", () => {
  expect(listedModels(PAGE, "alpha")).toEqual({ models: ["a-1", "a-2"] });
  expect(listedModels(PAGE, "rho")).toEqual({ models: ["r-1[1m]", "r/2"] });
  expect(listedModels(PAGE, "beta")).toEqual({ models: [] });
  expect(listedModels(PAGE, "kappa")).toEqual({ models: ["k-1"] });
  expect(listedModels(PAGE, "nu")).toEqual({ models: [] });
});

test.each([
  ["gamma", 'reads "a-1"', "a string with no code span"],
  ["delta", 'reads "`d-1`; `d-2`"', "a semicolon between spans"],
  ["epsilon", 'reads ""', "an empty cell"],
  ["theta", 'reads "`t-1`,"', "a trailing comma"],
  ["iota", 'reads "probe name only, `i-1`"', "the probe name's words beside a span"],
  [
    "omicron",
    `reads ${JSON.stringify("`o-1\\`, \\`o-2`")}`,
    "one span spelling two with backticks inside it",
  ],
])("%s's models cell is off the grammar: %s (%s)", (name, reads) => {
  expect(listedModels(PAGE, name)).toEqual({
    failure: `the models cell for ${name} ${reads}; ${MODELS_GRAMMAR}`,
  });
});

test("a models cell of a row the table lacks, a table without the models column, and a page without the table fail by name", () => {
  expect(listedModels(PAGE, "eta")).toEqual({
    failure: "README.md's harness table has no row for eta",
  });
  expect(listedModels(PAGE.replace("`models` (gated)", "strings (gated)"), "alpha")).toEqual({
    failure: "README.md's harness table has no `models` column",
  });
  expect(listedModels("# A tool\n\nNo harnesses.\n", "alpha")).toEqual({
    failure: "README.md has no table under ## Harnesses",
  });
});
