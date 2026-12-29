// The rows of GAPS.md, read the way the page is written, for both tiers: the end-to-end job matches a built
// profile's kinds against them, and a plug-in's unstable rules are held to them. Bun's markdown parser walks the
// page and calls each callback after its children, so the callbacks emit one token per heading and per row, a fence
// or a quote drops what it held, and the tokens are read in the page's order: a heading's whole text is what names
// a harness or a list, a nested bullet and a codespan that is not a list item's first word are never a row, any
// heading ends the list before it, and one above the harness level ends the section.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// The heading level a harness's section opens at.
const HARNESS_LEVEL = 2;

// The heading level a list opens at.
const LIST_LEVEL = 3;

// Wraps a codespan's text on its way through the renderer; a private-use character no page spells.
const MARK = "\uE000";

// A heading token or a row token, as the renderer's callbacks emit them between two more private-use characters.
const TOKEN = /\uE001H(\d):([^\uE002]*)\uE002|\uE001R:([^\uE002]*)\uE002/g;

function kindOpening(item: string): string | undefined {
  if (!item.startsWith(MARK)) return undefined;

  return item.slice(MARK.length, item.indexOf(MARK, MARK.length));
}

function tokensOf(markdown: string): string {
  return Bun.markdown.render(markdown, {
    heading: (children, { level }) => `\uE001H${level}:${children}\uE002`,
    code: () => "",
    blockquote: () => "",
    codespan: (children) => `${MARK}${children}${MARK}`,
    listItem: (children, { depth }) => {
      const kind = kindOpening(children);

      return depth === 0 && kind !== undefined ? `\uE001R:${kind}\uE002` : "";
    },
  });
}

/** Where the walk is: in the harness's section or not, whether it ever was, and the list it is in. */
interface Cursor {
  inside: boolean;
  found: boolean;
  list: string | undefined;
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
}

/** The row kinds under one harness's heading, by the list each sits in; nothing when GAPS.md has no section. */
export function rowKindsUnder(
  markdown: string,
  harness: string,
): Map<string, Set<string>> | undefined {
  const kinds = new Map<string, Set<string>>();
  const cursor: Cursor = { inside: false, found: false, list: undefined };

  for (const [, level, heading, kind] of tokensOf(markdown).matchAll(TOKEN)) {
    if (level !== undefined) {
      atHeading(cursor, Number(level), heading ?? "", harness);
      continue;
    }
    if (!cursor.inside || cursor.list === undefined || kind === undefined) continue;

    const rows = kinds.get(cursor.list) ?? new Set<string>();
    rows.add(kind);
    kinds.set(cursor.list, rows);
  }

  return cursor.found ? kinds : undefined;
}

/** The row kinds under `## <harness>` and `### <list>` in this repository's GAPS.md; none when either is absent. */
export function gapRows(harness: string, list: string): Set<string> {
  const markdown = readFileSync(resolve(import.meta.dir, "../../GAPS.md"), "utf8");

  return rowKindsUnder(markdown, harness)?.get(list) ?? new Set<string>();
}
