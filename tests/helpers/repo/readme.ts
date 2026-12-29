// README.md's harness table, and the promises it makes: a harness's `request` cell says derived is served exactly
// when every profile the tier builds at its pin is exact (the probe name's and each listed string's), `--live`
// standing either way, and its `models` cell lists the strings the tier builds beyond the probe name, which the pins
// hold. Each cell is one grammar: the request cell one slot, "[`--live`; derived served|off](GAPS.md#<name>)", the
// link to the harness's section of GAPS.md; the models cell "probe name only", or code spans separated by a comma
// and a space.
//
// The table is the first under `## Harnesses`, read as bun's markdown parser reads the page, and both tiers read it:
// the registry test for the names and the models, the end-to-end gate for the request cells. A cell comes back as
// inline markdown rendered from what the parser saw, with a backslash, a backtick, or an opening bracket in literal
// text escaped (a code span's own text included), so literal text spells no span and no link, and one span never
// reads as two.
import { printHarnessRef } from "../../../src/harnesses/contract/records.ts";
import type { Profile } from "../../../src/profile/store/records.ts";
import { printModel, printProfileKey } from "../../../src/profile/store/records.ts";
import type { ModelsReading } from "./pins.ts";
import { kinds, type Verdict, verdict } from "./verdict.ts";

/** The table: the header's cells, and each row's cells by the harness its first cell names, in the page's order; every cell as inline markdown. */
export interface HarnessTable {
  readonly header: readonly string[];
  readonly rows: ReadonlyMap<string, readonly string[]>;
}

const SECTION = "Harnesses";
const SECTION_LEVEL = 2;
const TEXT_ESCAPES = /[\\`[]/g;
const NAME_SPAN = /^`([^`]+)`$/;
const CELL = /^\[`--live`; derived (?<slot>served|off)\]\((?<target>[^)\s]*)\)$/;
const GRAMMAR = "[`--live`; derived served|off](GAPS.md#<name>)";
const SERVED = "served";
const OFF = "off";
const REQUEST_COLUMN = "`request`";
const MODELS_COLUMN = "`models`";
const PROBE_ONLY = "probe name only";
const MODELS_CELL = /^`[^`]+`(?:, `[^`]+`)*$/;
const MODELS_GRAMMAR = "probe name only, or `<model>`, `<model>`, ...";
const SPAN_TEXT = /`([^`]+)`/g;
// The escape the renderer put before a backslash, a backtick, or an opening bracket of a span's own text.
const ESCAPED = /\\([\\`[])/g;

/** One harness's cell under one column, or why the table has none. */
type Cell =
  | { readonly cell: string; readonly failure?: never }
  | { readonly cell?: never; readonly failure: string };

// A link's or an image's destination in inline form, the title after it where there is one.
function destination(url: string, title: string | undefined): string {
  return title === undefined ? url : `${url} "${title}"`;
}

// The name a row's first cell carries: its one code span's text, else the cell as spelled.
function nameOf(cell: string): string {
  return NAME_SPAN.exec(cell)?.[1] ?? cell;
}

/**
 * The first table under `## Harnesses` in the page's text; nothing when the page has no such section, or it holds
 * no table. Bun's markdown parser calls each callback after its children: a row's cells arrive before the row, and
 * the table after its rows, which is when the first table is known to have closed.
 */
export function harnessTable(markdown: string): HarnessTable | undefined {
  let inside = false;
  let closed = false;
  let cells: string[] = [];
  let header: string[] | undefined;
  const rows = new Map<string, string[]>();
  const cell = (children: string): string => {
    if (inside && !closed) cells.push(children);

    return "";
  };

  Bun.markdown.render(markdown, {
    heading: (children, { level }) => {
      inside = level === SECTION_LEVEL && children === SECTION;

      return "";
    },
    text: (text) => text.replace(TEXT_ESCAPES, "\\$&"),
    codespan: (children) => `\`${children}\``,
    link: (children, { href, title }) => `[${children}](${destination(href, title)})`,
    image: (children, { src, title }) => `![${children}](${destination(src, title)})`,
    strong: (children) => `**${children}**`,
    emphasis: (children) => `*${children}*`,
    strikethrough: (children) => `~~${children}~~`,
    th: cell,
    td: cell,
    tr: () => {
      if (inside && !closed) {
        const [first] = cells;
        if (header === undefined) header = cells;
        else if (first !== undefined) rows.set(nameOf(first), cells);
      }
      cells = [];

      return "";
    },
    table: () => {
      closed = header !== undefined;

      return "";
    },
  });

  return header === undefined ? undefined : { header, rows };
}

// The harness's cell under the column whose header opens with `label`; the failure names what the table lacks.
function cellOf(table: HarnessTable | undefined, name: string, label: string): Cell {
  if (table === undefined) return { failure: "README.md has no table under ## Harnesses" };

  const column = table.header.findIndex((cell) => cell.startsWith(label));
  if (column === -1) return { failure: `README.md's harness table has no ${label} column` };

  const cell = table.rows.get(name)?.[column];
  if (cell === undefined) return { failure: `README.md's harness table has no row for ${name}` };

  return { cell };
}

// What the cell must say of the profiles: served while every one is exact, off otherwise, with the inexact ones named.
function expected(profiles: readonly [Profile, ...Profile[]]): { slot: string; because: string } {
  const inexact = profiles.filter((profile) => !profile.derived_exact);
  if (inexact.length === 0) {
    const models = profiles.map((profile) => printModel(profile.model)).join(", ");

    return {
      slot: SERVED,
      because: `every profile built at ${printHarnessRef(profiles[0].harness)} is exact (${models})`,
    };
  }

  return {
    slot: OFF,
    because: inexact
      .map(
        (profile) =>
          `the profile built at ${printProfileKey(profile)} has open kinds ${kinds(profile.gaps.open)}`,
      )
      .join(" and "),
  };
}

// The failure, or nothing when the harness's cell is in the grammar, links its section, and agrees with the profiles.
function cellFailure(
  profiles: readonly [Profile, ...Profile[]],
  table: HarnessTable | undefined,
): string | undefined {
  const { name } = profiles[0].harness;
  const found = cellOf(table, name, REQUEST_COLUMN);
  if (found.failure !== undefined) return found.failure;

  const { slot, target } = CELL.exec(found.cell)?.groups ?? {};
  if (slot === undefined) {
    return `the request cell for ${name} reads ${JSON.stringify(found.cell)}; the grammar is ${GRAMMAR}`;
  }

  const section = `GAPS.md#${name}`;
  if (target !== section) return `the request cell for ${name} links ${target}, not ${section}`;

  const must = expected(profiles);
  if (slot === must.slot) return undefined;

  return `the cell says derived ${slot}, yet ${must.because}: it must say derived ${must.slot}`;
}

/** One verdict: ok when the harness's `request` cell, in the grammar and linking its GAPS section, says derived served exactly when every one of `profiles` (the ones built at the pin, one per model string) is exact. */
export function requestCellVerdict(
  profiles: readonly [Profile, ...Profile[]],
  readme: string,
): Verdict {
  const { name } = profiles[0].harness;

  return verdict(
    `README.md ${name}: the request cell says derived served exactly when every profile built at the pin is exact`,
    cellFailure(profiles, harnessTable(readme)),
  );
}

/** The strings the harness's `models` cell lists beyond the probe name, as the page spells them (a `[1m]` suffix included), none for "probe name only"; or why none could be read: no table, column, or row, or a cell off the grammar. */
export function listedModels(readme: string, name: string): ModelsReading {
  const found = cellOf(harnessTable(readme), name, MODELS_COLUMN);
  if (found.failure !== undefined) return { failure: found.failure };
  if (found.cell === PROBE_ONLY) return { models: [] };
  if (!MODELS_CELL.test(found.cell)) {
    return {
      failure: `the models cell for ${name} reads ${JSON.stringify(found.cell)}; the grammar is ${MODELS_GRAMMAR}`,
    };
  }

  return {
    models: [...found.cell.matchAll(SPAN_TEXT)].map((match) =>
      (match[1] ?? "").replace(ESCAPED, "$1"),
    ),
  };
}
