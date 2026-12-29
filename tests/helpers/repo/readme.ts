// README.md's harness table, and the promise it makes: a harness's `request` cell says derived is served exactly
// when the profile the tier builds at its pin is exact, `--live` standing either way. Every cell is one grammar with
// one slot, "[`--live`; derived served|off](GAPS.md#<name>)", the link to the harness's section of GAPS.md.
//
// The table is the first under `## Harnesses`, read as bun's markdown parser reads the page, and both tiers read it:
// the registry test for the names, the end-to-end gate for the cells. A cell comes back as inline markdown rendered from what
// the parser saw, with a backslash, a backtick, or an opening bracket in literal text escaped, so literal text
// spells no span and no link.
import { printHarnessRef } from "../../../src/harnesses/contract/records.ts";
import type { Profile } from "../../../src/profile/store/records.ts";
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
const REQUEST_COLUMN = /^`request`/;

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

// The failure, or nothing when the harness's cell is in the grammar, links its section, and agrees with the profile.
function cellFailure(profile: Profile, table: HarnessTable | undefined): string | undefined {
  const { name } = profile.harness;
  if (table === undefined) return "README.md has no table under ## Harnesses";

  const column = table.header.findIndex((cell) => REQUEST_COLUMN.test(cell));
  if (column === -1) return "README.md's harness table has no `request` column";

  const cell = table.rows.get(name)?.[column];
  if (cell === undefined) return `README.md's harness table has no row for ${name}`;

  const { slot, target } = CELL.exec(cell)?.groups ?? {};
  if (slot === undefined) {
    return `the request cell for ${name} reads ${JSON.stringify(cell)}; the grammar is ${GRAMMAR}`;
  }

  const section = `GAPS.md#${name}`;
  if (target !== section) return `the request cell for ${name} links ${target}, not ${section}`;

  if ((slot === SERVED) === profile.derived_exact) return undefined;

  const ref = printHarnessRef(profile.harness);
  const measured = profile.derived_exact
    ? "is exact"
    : `has open kinds ${kinds(profile.gaps.open)}`;

  return `the cell says derived ${slot}, yet the profile built at ${ref} ${measured}: it must say derived ${profile.derived_exact ? SERVED : OFF}`;
}

/** One verdict: ok when the harness's `request` cell, in the grammar and linking its GAPS section, says derived served exactly when `profile` is exact. */
export function requestCellVerdict(profile: Profile, readme: string): Verdict {
  const { name } = profile.harness;

  return verdict(
    `README.md ${name}: the request cell says derived served exactly when the built profile is exact`,
    cellFailure(profile, harnessTable(readme)),
  );
}
