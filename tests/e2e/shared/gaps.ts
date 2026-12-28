// The promise GAPS.md's intro makes: every kind a built profile reports has a row, "- `kind` ...", under that
// harness's `## <name>` heading, in the `### <list>` the profile reports it in. A kind with no such row is a verdict
// that fails. Bun's markdown parser walks the page and calls each callback after its children, so the callbacks emit
// one token per heading and per row, a fence or a quote drops what it held, and the tokens are read in the page's
// order: a heading of several words, a nested bullet, and a codespan that is not a list item's first word are never a
// row, any heading ends the list before it, and one above the harness level ends the section.
import type { Profile } from "../../../src/profile/records.ts";
import { type Verdict, verdict } from "./report.ts";

// The lists a profile's gaps come in, and GAPS.md's headings for a harness and for a list.
const LISTS = ["slots", "unstable", "open", "unverified"] as const;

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

/** One verdict per kind the profile reports in each list: ok when GAPS.md has its row under the harness's list. */
export function gapKindVerdicts(profile: Profile, markdown: string): Verdict[] {
  const { name } = profile.harness;
  const kinds = rowKindsUnder(markdown, name);
  if (kinds === undefined) {
    return [verdict(`GAPS.md has a ## ${name} section`, `no "## ${name}" heading`)];
  }

  return LISTS.flatMap((list) => {
    const rows = kinds.get(list) ?? new Set<string>();
    const noteByKind = new Map<string, string>();
    for (const gap of profile.gaps[list]) {
      if (!noteByKind.has(gap.kind)) noteByKind.set(gap.kind, gap.note);
    }

    return [...noteByKind].map(([kind, note]) =>
      verdict(
        `GAPS.md ${name} ${list}: a row for \`${kind}\``,
        rows.has(kind)
          ? undefined
          : `the profile reports the ${list} kind ${kind} (${note}); no row under ## ${name}, ### ${list} starts with it`,
      ),
    );
  });
}
