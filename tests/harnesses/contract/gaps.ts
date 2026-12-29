// The `atif-fields` row of one harness's GAPS.md section, bullet by bullet: the names in backticks under each
// bullet's opening (a field, or `record.field` where the bullet scopes it), so a harness's test holds the page to
// the tables its writer refuses by, both ways; and the bullets' own text, which the end-to-end tier holds a built
// profile's settled paths to.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const GAPS = resolve(import.meta.dir, "../../../GAPS.md");
const ROW = "- `atif-fields`";

/** The bullet naming what the store rewrites on read back. */
export const OWN_BULLET = "the store's own on read back:";

/** The bullet naming what the store fills when the document names none. */
export const FILLED_BULLET = "the store's own where the document names none:";

const NAME = /`([a-z_]+(?:\.[a-z_]+)*)`/g;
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

/** Each sub-bullet of the harness's `atif-fields` row, its leading "  - " taken off, in the page's order. */
export function atifFieldsBulletLines(harness: string): string[] {
  const page = readFileSync(GAPS, "utf8");
  const heading = `\n## ${harness}\n`;
  const start = page.indexOf(heading);
  if (start === -1) throw new Error(`GAPS.md has no ## ${harness} section`);

  const next = page.indexOf("\n## ", start + heading.length);
  const section = page.slice(start, next === -1 ? undefined : next);
  const row = section.indexOf(ROW);
  if (row === -1) throw new Error(`GAPS.md ${harness} has no ${ROW} row`);

  // The row's sub-bullets run until the first line that is not one: a sibling row, prose, or a heading.
  const after = section.slice(row).split("\n").slice(1);
  const count = after.findIndex((line) => !line.startsWith("  - "));

  return after.slice(0, count === -1 ? undefined : count).map((line) => line.slice(4));
}

/**
 * The bullets of the harness's `atif-fields` row that say what the store refuses: every one but those naming what
 * it carries as its own, where a refused field's name would stand for a carried one.
 */
export function refusedBullets(harness: string): string[] {
  return atifFieldsBulletLines(harness).filter(
    (bullet) => !bullet.startsWith(OWN_BULLET) && !bullet.startsWith(FILLED_BULLET),
  );
}

/** The names each sub-bullet of the harness's `atif-fields` row lists, by the bullet's opening up to its colon. */
export function atifFieldsBullets(harness: string): Map<string, string[]> {
  return new Map(
    atifFieldsBulletLines(harness).map((bullet) => {
      const colon = bullet.indexOf(":");
      const opening = colon === -1 ? bullet : bullet.slice(0, colon + 1);
      const names = [...bullet.matchAll(NAME)].map((match) => match[1] ?? "");

      return [opening, names];
    }),
  );
}

/** The own-bullet spelling of a classification key: the record kinds down to the field, dotted. */
export function ownNameOf(key: string): string {
  const [first = "", ...rest] = key.split(".");

  return [...(ROOTS[first] ?? [first]), ...rest.map((part) => KINDS[part] ?? part)].join(".");
}

/** Both-ways equality of a bullet's names and a computed list, as a failure message names the bullet. */
export function expectNames(
  bullets: Map<string, string[]>,
  opening: string,
  ours: readonly string[],
): { readonly missing: string[]; readonly stale: string[] } {
  const names = bullets.get(opening);
  if (names === undefined)
    throw new Error(`no atif-fields bullet opening ${JSON.stringify(opening)}`);

  return {
    missing: ours.filter((name) => !names.includes(name)),
    stale: names.filter((name) => !ours.includes(name)),
  };
}
