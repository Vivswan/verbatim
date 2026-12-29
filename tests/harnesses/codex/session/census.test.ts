// The codex census of GAPS `atif-fields`: every field the ATIF schema offers (tests/harnesses/contract/atif-schema.ts), the
// editable paths, the required keys, and the leaves under opened objects and lists, is in exactly one list of
// the page, the one its class in ATIF_FIELDS calls for; a leaf under a holder refused, own, or derived whole rides
// in the holder's name. Apart from differential.test.ts, which holds the differential, so that each file stays
// readable at its size.
import { expect, test } from "bun:test";
import { atifFieldsBullets, ownNameOf } from "../../../helpers/repo/gaps_rows.ts";
import { ATIF_SHAPES, atifFields, censusOf, placementFaults } from "../../contract/atif-schema.ts";
import { ATIF_FIELDS } from "./expected.ts";

// GAPS `atif-fields` places every field the census offers in exactly one list: a refused field under its shape's
// bullet (a leaf under a holder refused whole rides in the holder's name), the store's own under the own bullet,
// a derived one under the derived bullet, and a carried field under none of them (the fallback bullet names the
// carried fields the store answers for where the document names none, and only those); every name a bullet
// carries is a field the schema has. A part's leaves have bullets of their own, named from the part down.
const SHAPE_BULLETS: Readonly<Record<string, string>> = {
  "on a step:": "step.",
  "on an action:": "action.",
  "on metrics:": "step.metrics.",
  "on a compaction:": "step.compaction.",
  "on a trajectory:": "trajectory.",
  "on the agent:": "agent.",
  "on a step's model:": "step.model.",
  "on the agent's model:": "agent.model.",
  "on a part:": "step.content.",
  "on an output part:": "action.output.",
};
const OWN_BULLET = "the store's own on read back:";
const DERIVED_BULLET = "derived by the file:";
const FALLBACK_BULLET = "the store's own where the document names none:";

test("ATIF_FIELDS names every field the census offers (the editable paths, the required keys, and the leaves under them), and nothing else", () => {
  const offered = atifFields().map((entry) => entry.path);

  expect(offered.filter((path) => !(path in ATIF_FIELDS))).toEqual([]);
  expect(Object.keys(ATIF_FIELDS).filter((path) => !offered.includes(path))).toEqual([]);
});

// The lists GAPS places a field in, with `carried` for one the table carries: refused under the shape bullet whose
// prefix is the longest the path carries (the name being the rest of the path), own under the own bullet, derived
// under the derived bullet. A carried field a bullet names is in two lists, as a refused one named twice is; a
// leaf no bullet names is in none, and takes its holder's class in the census.
function classifier(bullets: Map<string, string[]>): (path: string) => string[] {
  const namesIn = (opening: string): readonly string[] => bullets.get(opening) ?? [];

  return (path) => {
    const [opening = "", prefix = ""] =
      Object.entries(SHAPE_BULLETS)
        .filter(([, own]) => path.startsWith(own))
        .toSorted(([, a], [, b]) => b.length - a.length)[0] ?? [];
    const name = ownNameOf(path);

    return [
      ...(ATIF_FIELDS[path] === "carried" ? ["carried"] : []),
      ...(namesIn(opening).includes(path.slice(prefix.length)) ? ["refused"] : []),
      ...(namesIn(OWN_BULLET).includes(name) ? ["own"] : []),
      ...(namesIn(DERIVED_BULLET).includes(name) ? ["derived"] : []),
    ];
  };
}

// The names a bullet carries that the schema offers no field for; the own bullet may name a required field the
// family leaves out of its edits (`trajectory.agent.name`), which the shapes' skip lists know.
function staleNames(bullets: Map<string, string[]>, offered: readonly string[]): string[] {
  const namesIn = (opening: string): readonly string[] => bullets.get(opening) ?? [];
  const shapes = Object.entries(SHAPE_BULLETS).flatMap(([opening, prefix]) =>
    namesIn(opening)
      .filter((leaf) => !offered.includes(`${prefix}${leaf}`))
      .map((leaf) => `${opening} names ${leaf}, which the schema has not`),
  );
  const skipped = Object.entries(ATIF_SHAPES).flatMap(([shape, { skip }]) =>
    skip.map((leaf) => `${shape}.${leaf}`),
  );
  const known = new Set([...offered, ...skipped].map(ownNameOf));
  const others = [OWN_BULLET, DERIVED_BULLET, FALLBACK_BULLET].flatMap((opening) =>
    namesIn(opening)
      .filter((name) => !known.has(name))
      .map((name) => `${opening} names ${name}, which the schema has not`),
  );

  return [...shapes, ...others];
}

// The census: each field in exactly one list, that list the one its class calls for, no field of another class
// under the fallback bullet, and no bullet naming a field the schema has not.
test("every ATIF field is in exactly one GAPS atif-fields list, the one its class calls for: refused under its shape or its holder, the store's own, or derived, and a carried one in none", () => {
  const bullets = atifFieldsBullets("codex");
  const namesIn = (opening: string): readonly string[] => bullets.get(opening) ?? [];
  const fields = atifFields();
  const census = censusOf(fields, classifier(bullets));
  const otherList = census.flatMap(([path, classes]) =>
    classes.length === 1 && classes[0] !== ATIF_FIELDS[path]
      ? [`${path} is ${ATIF_FIELDS[path]}; GAPS lists it as ${classes[0]}`]
      : [],
  );
  const filled = fields.flatMap(({ path }) =>
    ATIF_FIELDS[path] !== "carried" && namesIn(FALLBACK_BULLET).includes(ownNameOf(path))
      ? [
          `${path} is ${ATIF_FIELDS[path]} and under the fallback bullet, which names carried fields alone`,
        ]
      : [],
  );
  const faults = [
    ...placementFaults(census),
    ...otherList,
    ...filled,
    ...staleNames(
      bullets,
      fields.map((field) => field.path),
    ),
  ];

  expect(faults).toEqual([]);
});

// The census goes red through the shared check: a field struck from every list, and one put in two, each the
// one fault past the page's own.
test("the census names a field in no list and one in two", () => {
  const classify = classifier(atifFieldsBullets("codex"));
  const fields = atifFields();
  const own = placementFaults(censusOf(fields, classify));
  const doctored = (path: string, lists: string[]) =>
    placementFaults(censusOf(fields, (field) => (field === path ? lists : classify(field)))).filter(
      (fault) => !own.includes(fault),
    );

  expect(doctored("step.event_ids", [])).toEqual(["step.event_ids: in no list"]);
  expect(doctored("step.event_ids", ["refused", "own"])).toEqual([
    "step.event_ids: in 2 lists (refused, own)",
  ]);
});
