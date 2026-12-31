// README.md's harness table, and the promises it makes: a harness's `request` cell says derived is served exactly
// when every profile the tier builds at its pin is exact (the probe name's and each listed string's per route), `--live`
// standing either way, its `models` cell lists the strings the tier builds beyond the probe name, which the pins
// hold, and its `version` cell names the version the plug-in is verified at, which the registry census holds to the
// plug-in and the pins bump moves. Each cell is one grammar: the request cell one slot, "[`--live`; derived
// served|off](gaps/<name>.md)", the link to the harness's gaps page; the models cell "probe name only", or
// code spans separated by a comma and a space; the version cell one code span.
//
// The table is the first under `## Harnesses`, read as the page's syntax tree has it (mdast with GFM tables), so a
// cell's children say what it holds (a code span against text, a link against a bracket the page spells as text)
// and each node carries its offsets in the page; the census, the release tier, and the pins bump read it here
// alone, and a failure quotes the cell as the page spells it.
import type { Node, PhrasingContent, Table, TableCell } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmTableFromMarkdown } from "mdast-util-gfm-table";
import { toString as textOf } from "mdast-util-to-string";
import { gfmTable } from "micromark-extension-gfm-table";
import { printHarnessRef } from "../../../src/harnesses/contract/records/records.ts";
import type { Profile } from "../../../src/profile/store/records.ts";
import { printKeyModel, printProfileKey } from "../../../src/profile/store/records.ts";
import type { Span } from "../../../src/request/records.ts";
import { gapsPagePath } from "./gaps_rows.ts";
import type { ModelsReading } from "./pins.ts";
import { kinds, type Verdict, verdict } from "./verdict.ts";

/** The table: the page it sits in, the header's cells, and each row's cells by the harness its first cell names, in the page's order, as the page's syntax tree has them. */
export interface HarnessTable {
  readonly page: string;
  readonly header: readonly TableCell[];
  readonly rows: ReadonlyMap<string, readonly TableCell[]>;
}

/** The version the harness's `version` cell names, with the span of its code span in the page (backticks included), so the pins bump moves exactly what the census reads; or why none could be read: no table, column, or row, or a cell off the grammar. */
export type VersionCell =
  | { readonly version: string; readonly span: Span; readonly failure?: never }
  | { readonly version?: never; readonly span?: never; readonly failure: string };

const SECTION = "Harnesses";
const SECTION_LEVEL = 2;
const GRAMMAR = `[\`--live\`; derived served|off](${gapsPagePath("<name>")})`;
const SERVED = "served";
const OFF = "off";
const LIVE_FLAG = "--live";
const REQUEST_COLUMN = "request";
const MODELS_COLUMN = "models";
const VERSION_COLUMN = "version";
const PROBE_ONLY = "probe name only";
const MODELS_SEPARATOR = ", ";
const MODELS_GRAMMAR = "probe name only, or `<model>`, `<model>`, ...";
const VERSION_GRAMMAR = "`<version>`";
// The pipes a cell's position takes in: the one before it, and the row's last.
const CELL_PIPES = /^\||\|$/g;

/** One harness's cell under one column (none where the row omits its trailing cells, which GFM reads as empty), or why the table has none. */
type Cell =
  | { readonly cell: TableCell | undefined; readonly failure?: never }
  | { readonly cell?: never; readonly failure: string };

// A node's offsets in the page; a tree read from text has them on every node.
function spanOf(node: Node): Span {
  const start = node.position?.start.offset;
  const end = node.position?.end.offset;
  if (start === undefined || end === undefined)
    throw new Error("a node of the page has no offsets");

  return { start, end };
}

// The cell as the page spells it, the pipes and the padding around it left out; an omitted cell spells nothing.
function spelled(page: string, cell: TableCell | undefined): string {
  if (cell === undefined) return "";

  const { start, end } = spanOf(cell);

  return page.slice(start, end).replace(CELL_PIPES, "").trim();
}

// The code span a cell opens with (a header's, before its parenthesis); nothing for a cell opening otherwise.
function openingCode(cell: TableCell): string | undefined {
  const [first] = cell.children;

  return first?.type === "inlineCode" ? first.value : undefined;
}

// The one node a cell is made of; nothing for an empty or omitted cell, or one holding more.
function only(cell: TableCell | undefined): PhrasingContent | undefined {
  const [first, ...rest] = cell?.children ?? [];

  return rest.length === 0 ? first : undefined;
}

// The name a row's first cell carries: its one code span's text, else the cell as spelled.
function nameOf(page: string, cell: TableCell): string {
  const node = only(cell);

  return node?.type === "inlineCode" ? node.value : spelled(page, cell);
}

// The first table under the `## Harnesses` heading; nothing when the page has no such section, or it holds no
// table before the next heading.
function tableUnderSection(markdown: string): Table | undefined {
  let inside = false;
  const tree = fromMarkdown(markdown, {
    extensions: [gfmTable()],
    mdastExtensions: [gfmTableFromMarkdown()],
  });
  for (const node of tree.children) {
    if (node.type === "heading") {
      inside = node.depth === SECTION_LEVEL && textOf(node) === SECTION;
    } else if (inside && node.type === "table") {
      return node;
    }
  }

  return undefined;
}

/** The first table under `## Harnesses` in the page's text, its rows keyed by the name their first cell carries; nothing when the page has no such section, or it holds no table. */
export function harnessTable(markdown: string): HarnessTable | undefined {
  const table = tableUnderSection(markdown);
  const [header, ...rows] = table?.children ?? [];
  if (header === undefined) return undefined;

  return {
    page: markdown,
    header: header.children,
    rows: new Map(
      rows.flatMap((row) => {
        const [first] = row.children;

        return first === undefined ? [] : [[nameOf(markdown, first), row.children] as const];
      }),
    ),
  };
}

// The harness's cell under the column whose header opens with the code span `label`; the failure names what the
// table lacks. A row that stops short of the column has the cell omitted, which GFM reads as an empty one.
function cellOf(table: HarnessTable | undefined, name: string, label: string): Cell {
  if (table === undefined) return { failure: "README.md has no table under ## Harnesses" };

  const column = table.header.findIndex((cell) => openingCode(cell) === label);
  if (column === -1) return { failure: `README.md's harness table has no \`${label}\` column` };

  const row = table.rows.get(name);
  if (row === undefined) return { failure: `README.md's harness table has no row for ${name}` };

  return { cell: row[column] };
}

// What the cell must say of the profiles: served while every one is exact, off otherwise, with the inexact ones named.
function expected(profiles: readonly [Profile, ...Profile[]]): { slot: string; because: string } {
  const inexact = profiles.filter((profile) => !profile.derived_exact);
  if (inexact.length === 0) {
    const models = profiles.map((profile) => printKeyModel(profile)).join(", ");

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

// The slot and the target of a request cell in the grammar: one link with no title, holding the flag's code span
// and the slot's text; nothing for a cell holding anything else.
function requestSlot(cell: TableCell | undefined): { slot: string; target: string } | undefined {
  const link = only(cell);
  if (link?.type !== "link" || (link.title ?? null) !== null) return undefined;

  const [flag, text, ...rest] = link.children;
  if (flag?.type !== "inlineCode" || flag.value !== LIVE_FLAG || text?.type !== "text")
    return undefined;
  if (rest.length > 0) return undefined;

  const slot = [SERVED, OFF].find((word) => text.value === `; derived ${word}`);

  return slot === undefined ? undefined : { slot, target: link.url };
}

// The failure, or nothing when the harness's cell is in the grammar, links its page, and agrees with the profiles:
// every profile built at the pin agrees both ways; a part of them can show a served claim false and nothing else.
function cellFailure(
  profiles: readonly [Profile, ...Profile[]],
  table: HarnessTable | undefined,
  every: boolean,
): string | undefined {
  const { name } = profiles[0].harness;
  const found = cellOf(table, name, REQUEST_COLUMN);
  if (found.failure !== undefined) return found.failure;

  const read = requestSlot(found.cell);
  if (read === undefined) {
    const text = JSON.stringify(spelled(table?.page ?? "", found.cell));

    return `the request cell for ${name} reads ${text}; the grammar is ${GRAMMAR}`;
  }

  const section = gapsPagePath(name);
  if (read.target !== section)
    return `the request cell for ${name} links ${read.target}, not ${section}`;

  const must = expected(profiles);
  if (read.slot === must.slot) return undefined;
  if (!every && must.slot === SERVED) return undefined;

  return `the cell says derived ${read.slot}, yet ${must.because}: it must say derived ${must.slot}`;
}

/**
 * One verdict: ok when the harness's `request` cell, in the grammar and linking its gaps page, agrees with
 * `profiles`: with `every` they are every profile built at the pin, one per model string and route, and the cell says derived
 * served exactly when all are exact; without, they are a part of them, and the cell may not say served while one is
 * inexact, an off cell saying nothing a part can judge.
 */
export function requestCellVerdict(
  profiles: readonly [Profile, ...Profile[]],
  readme: string,
  every: boolean,
): Verdict {
  const { name } = profiles[0].harness;
  const claim = every
    ? "says derived served exactly when every profile built at the pin is exact"
    : "says derived served only if the profiles built here are exact";

  return verdict(
    `README.md ${name}: the request cell ${claim}`,
    cellFailure(profiles, harnessTable(readme), every),
  );
}

// The strings a models cell lists: code spans with the separator's text between each pair; nothing for a cell off
// that shape, an omitted one included.
function listedSpans(cell: TableCell | undefined): string[] | undefined {
  const children = cell?.children ?? [];
  const models: string[] = [];
  for (const [index, node] of children.entries()) {
    if (index % 2 === 0) {
      if (node.type !== "inlineCode") return undefined;
      models.push(node.value);
    } else if (node.type !== "text" || node.value !== MODELS_SEPARATOR) {
      return undefined;
    }
  }

  return models.length === 0 || children.length % 2 === 0 ? undefined : models;
}

/** The strings the harness's `models` cell lists beyond the probe name, as the page spells them (a `[1m]` suffix included), none for "probe name only"; or why none could be read: no table, column, or row, or a cell off the grammar. */
export function listedModels(readme: string, name: string): ModelsReading {
  const table = harnessTable(readme);
  const found = cellOf(table, name, MODELS_COLUMN);
  if (found.failure !== undefined) return { failure: found.failure };

  const text = spelled(table?.page ?? "", found.cell);
  if (text === PROBE_ONLY) return { models: [] };

  const models = listedSpans(found.cell);
  if (models === undefined) {
    return {
      failure: `the models cell for ${name} reads ${JSON.stringify(text)}; the grammar is ${MODELS_GRAMMAR}`,
    };
  }

  return { models };
}

/** The version the harness's `version` cell names in its one code span, with the span's offsets in the page; or why none could be read: no table, column, or row, or a cell off the grammar. */
export function listedVersion(readme: string, name: string): VersionCell {
  const table = harnessTable(readme);
  const found = cellOf(table, name, VERSION_COLUMN);
  if (found.failure !== undefined) return { failure: found.failure };

  const node = only(found.cell);
  if (node?.type !== "inlineCode") {
    const text = JSON.stringify(spelled(table?.page ?? "", found.cell));

    return {
      failure: `the version cell for ${name} reads ${text}; the grammar is ${VERSION_GRAMMAR}`,
    };
  }

  return { version: node.value, span: spanOf(node) };
}
