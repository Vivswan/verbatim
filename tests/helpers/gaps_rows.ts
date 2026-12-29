// The one parser of GAPS.md, read as the page is written: the rows under each harness's lists, and the bullets
// nested under a row. Both tiers read the rows (the end-to-end job matches a built profile's kinds against them,
// a plug-in's unstable rules are held to them); the harness tests and the end-to-end tier read the `atif-fields`
// row's bullets, by their openings and code-span names and by their text.
//
// The page's grammar: a heading's whole text names a harness or a list, any heading ends the list before it, and
// one above the harness level ends the section. A row is a top-level item opening with a code span, which names
// its kind; an item opening otherwise is no row and lends its bullets to none. A bullet is an item nested one
// level under a row; anything deeper is nothing. A fence or a quote holds no row.
//
// Bun's markdown parser calls each callback after its children, so the callbacks emit one token per heading, per
// row, and per bullet, read back in the page's order.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * The character a bullet's text wraps each code span in, a private-use character no page spells, so a reader of
 * the text tells a span from a backtick the page spells as text.
 */
export const SPAN_MARK = "\uE000";

/**
 * A bullet nested under a row: its text, each code span between span marks; its opening, the text up to and
 * including its first colon (the whole text when it has none) with code spans in backticks; and the names its
 * code spans spell in the field grammar.
 */
export interface Bullet {
  readonly text: string;
  readonly opening: string;
  readonly names: readonly string[];
}

/** A row: the kind its opening code span names, and the bullets nested under it, in order. */
export interface Row {
  readonly kind: string;
  readonly bullets: readonly Bullet[];
}

const GAPS = resolve(import.meta.dir, "../../GAPS.md");

// The heading level a harness's section opens at.
const HARNESS_LEVEL = 2;

// The heading level a list opens at.
const LIST_LEVEL = 3;

// The row whose bullets the harness tests read, and the list it sits in: a settled kind, as every harness's section
// and the intro have it.
const ATIF_FIELDS_KIND = "atif-fields";
const ATIF_FIELDS_LIST = "settled";

/** The bullet naming what the store rewrites on read back. */
export const OWN_BULLET = "the store's own on read back:";

/** The bullet naming what the store fills when the document names none. */
export const FILLED_BULLET = "the store's own where the document names none:";

// A heading, row, or bullet token, as the renderer's callbacks emit them between two more private-use characters.
const TOKEN =
  /\uE001H(\d):([^\uE002]*)\uE002|\uE001R:([^\uE002]*)\uE002|\uE001B:([^\uE002]*)\uE002/g;

/** A code span as a bullet's text marks it, the span's text its one group; built from the mark, for every reader. */
export const SPAN = new RegExp(`${SPAN_MARK}([^${SPAN_MARK}]*)${SPAN_MARK}`, "g");

// The field grammar a name is read by: a field, or `record.field`.
const NAME = /^[a-z_]+(?:\.[a-z_]+)*$/;

// A classification key names its records from the step or the trajectory down (`agent.tools`, `action.errored`,
// `step.content.source.size_bytes`); the own bullets name them from the trajectory record down, by record kind.
const ROOTS: Readonly<Record<string, readonly string[]>> = {
  agent: ["trajectory", "agent"],
  action: ["step", "action"],
};
const KINDS: Readonly<Record<string, string>> = {
  content: "part",
  output: "part",
  actions: "action",
};

function kindOpening(item: string): string | undefined {
  if (!item.startsWith(SPAN_MARK)) return undefined;

  return item.slice(SPAN_MARK.length, item.indexOf(SPAN_MARK, SPAN_MARK.length));
}

function tokensOf(markdown: string): string {
  return Bun.markdown.render(markdown, {
    heading: (children, { level }) => `\uE001H${level}:${children}\uE002`,
    code: () => "",
    blockquote: () => "",
    text: (text) => text,
    codespan: (children) => `${SPAN_MARK}${children}${SPAN_MARK}`,
    list: (children) => children,
    listItem: (children, { depth }) => {
      if (depth === 1) return `\uE001B:${children}\uE002`;
      if (depth !== 0) return "";

      const kind = kindOpening(children);

      return kind === undefined ? "" : `\uE001R:${kind}\uE002${children}`;
    },
  });
}

// A bullet from its token, the spans the renderer marked still marked: they are the names, and the opening
// spells them in backticks.
function bulletOf(text: string): Bullet {
  const names = [...text.matchAll(SPAN)]
    .map((match) => match[1] ?? "")
    .filter((name) => NAME.test(name));
  const spelled = text.replaceAll(SPAN_MARK, "`");
  const colon = spelled.indexOf(":");

  return { text, opening: colon === -1 ? spelled : spelled.slice(0, colon + 1), names };
}

/** Where the walk is: in the harness's section or not, whether it ever was, the list it is in, and the row's bullets. */
interface Cursor {
  inside: boolean;
  found: boolean;
  list: string | undefined;
  bullets: Bullet[] | undefined;
}

// A heading above the harness level ends the section, one at the harness level opens or closes it, one at the list
// level names the list, and any heading ends the list before it.
function atHeading(cursor: Cursor, level: number, text: string, harness: string): void {
  if (level < HARNESS_LEVEL) cursor.inside = false;
  if (level === HARNESS_LEVEL) {
    cursor.inside = text === harness;
    if (cursor.inside) cursor.found = true;
  }
  cursor.list = level === LIST_LEVEL ? text : undefined;
  cursor.bullets = undefined;
}

/** The rows under one harness's heading, by the list each sits in; nothing when the page has no section. */
export function rowsUnder(markdown: string, harness: string): Map<string, Row[]> | undefined {
  const lists = new Map<string, Row[]>();
  const cursor: Cursor = { inside: false, found: false, list: undefined, bullets: undefined };

  for (const [, level, heading, kind, bullet] of tokensOf(markdown).matchAll(TOKEN)) {
    if (level !== undefined) {
      atHeading(cursor, Number(level), heading ?? "", harness);
      continue;
    }
    if (!cursor.inside || cursor.list === undefined) continue;
    if (kind !== undefined) {
      const bullets: Bullet[] = [];
      const rows = lists.get(cursor.list) ?? [];
      rows.push({ kind, bullets });
      lists.set(cursor.list, rows);
      cursor.bullets = bullets;
    }
    if (bullet !== undefined) cursor.bullets?.push(bulletOf(bullet));
  }

  return cursor.found ? lists : undefined;
}

/** The row kinds under one harness's heading, by the list each sits in; nothing when the page has no section. */
export function rowKindsUnder(
  markdown: string,
  harness: string,
): Map<string, Set<string>> | undefined {
  const lists = rowsUnder(markdown, harness);
  if (lists === undefined) return undefined;

  return new Map([...lists].map(([list, rows]) => [list, new Set(rows.map((row) => row.kind))]));
}

/** The row kinds under `## <harness>` and `### <list>` in this repository's GAPS.md; none when either is absent. */
export function gapRows(harness: string, list: string): Set<string> {
  return rowKindsUnder(readFileSync(GAPS, "utf8"), harness)?.get(list) ?? new Set<string>();
}

/**
 * The bullets of the harness's `atif-fields` row in this repository's GAPS.md, the settled list's, in the page's
 * order.
 *
 * @throws {Error} GAPS.md has no section for the harness, or its settled list has no `atif-fields` row
 */
function atifFieldsRow(harness: string): readonly Bullet[] {
  const lists = rowsUnder(readFileSync(GAPS, "utf8"), harness);
  if (lists === undefined) throw new Error(`GAPS.md has no ## ${harness} section`);

  const row = lists.get(ATIF_FIELDS_LIST)?.find((entry) => entry.kind === ATIF_FIELDS_KIND);
  if (row === undefined) {
    throw new Error(
      `GAPS.md ${harness} has no - \`${ATIF_FIELDS_KIND}\` row under ### ${ATIF_FIELDS_LIST}`,
    );
  }

  return row.bullets;
}

/**
 * The text of each bullet of the harness's `atif-fields` row that says what the store refuses, in the page's
 * order: every one but those naming what it carries as its own, where a refused field's name would stand for a
 * carried one.
 */
export function refusedBullets(harness: string): string[] {
  return atifFieldsRow(harness)
    .map((bullet) => bullet.text)
    .filter((text) => !text.startsWith(OWN_BULLET) && !text.startsWith(FILLED_BULLET));
}

/** The names each bullet of the harness's `atif-fields` row lists, by the bullet's opening up to its colon. */
export function atifFieldsBullets(harness: string): Map<string, string[]> {
  return new Map(atifFieldsRow(harness).map((bullet) => [bullet.opening, [...bullet.names]]));
}

/** The own-bullet spelling of a classification key: the record kinds down to the field, dotted. */
export function ownNameOf(key: string): string {
  const [first = "", ...rest] = key.split(".");

  return [...(ROOTS[first] ?? [first]), ...rest.map((part) => KINDS[part] ?? part)].join(".");
}

/** What a bullet's names and a computed list hold apart from each other, both ways; empty lists when they agree. */
export function nameDifferences(
  bullets: Map<string, string[]>,
  opening: string,
  ours: readonly string[],
): { readonly missing: string[]; readonly stale: string[] } {
  const names = bullets.get(opening);
  if (names === undefined)
    throw new Error(`no atif-fields bullet opening ${JSON.stringify(opening)}`);

  const listed = new Set(names);
  const computed = new Set(ours);

  return {
    missing: [...computed.difference(listed)],
    stale: [...listed.difference(computed)],
  };
}
