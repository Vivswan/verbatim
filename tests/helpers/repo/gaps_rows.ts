// The one parser of a gaps page, gaps/<name>.md, one per harness and each linked from GAPS.md, read as the page is
// written: the rows under the harness's lists, and the bullets nested under a row. Both tiers read the rows (the
// release gate matches a built profile's kinds against them, a plug-in's unstable rules are held to them); the
// harness tests and the release tier read the `atif-fields` row's bullets, by their openings and code-span names
// and by their text; the cross-harness test reads the `cross-harness` row's bullets as lines and spells them here
// from its measurement, so the page and the test share one grammar; the registry census reads the `gated-models`
// row's own code spans as the strings the pins list, and the `verified-version` row's one span as the version the
// plug-in is verified at, and the `home-owned` row's as the classes the plug-in declares; a plug-in's label test reads its `model-labels` row's bullets as the (id, label) pairs its
// table holds.
//
// The page's grammar: a heading's whole text names a harness or a list, any heading ends the list before it, and
// one above the harness level ends the section. A row is a top-level item opening with a code span, which names
// its kind; an item opening otherwise is no row and lends its bullets to none. A bullet is an item nested one
// level under a row; anything deeper is nothing. A fence or a quote holds no row. What sits outside that grammar
// is gaps_rows.test.ts's business, through `strayRows`, `repeatedKinds`, and `sectionsOf`.
//
// Bun's markdown parser calls each callback after its children, so the callbacks emit one token per heading, per
// row, and per bullet, read back in the page's order.
import { readdirSync, readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { countBy } from "es-toolkit";
import { valid } from "semver";
import { fieldKeys } from "../../../src/harnesses/contract/paths.ts";
import type { ModelsReading } from "./pins.ts";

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

/** The versions a row opens with after its kind where it is one rule of a behavior (`since 0.172.0 until 0.179.0:`, each word optional): the rule's range. */
export interface RowRange {
  readonly since?: string;
  readonly until?: string;
}

/** A row: the kind its opening code span names, its range where it has one, the code spans of its own text past the kind, and the bullets nested under it, each in order. */
export interface Row extends RowRange {
  readonly kind: string;
  readonly spans: readonly string[];
  readonly bullets: readonly Bullet[];
}

/** One of the five list names. */
export type ListName = (typeof LISTS)[number];

/** A row's coordinates as the walk meets it: its `##` section and `###` list, each absent where it sits in none, its kind, and its range where it has one. */
export interface Located extends RowRange {
  readonly harness: string | undefined;
  readonly list: string | undefined;
  readonly kind: string;
}

/** A row in a section and in one of the five lists, where the tests read it. */
export interface Placed extends Located {
  readonly harness: string;
  readonly list: ListName;
}

/** What a page names as a pinned harness's verified version: the one string, or why none could be read. */
export type VersionReading =
  | { readonly version: string; readonly failure?: never }
  | { readonly version?: never; readonly failure: string };

interface WalkedRow extends Located {
  readonly spans: readonly string[];
  readonly bullets: readonly Bullet[];
}

// A page walked whole: each `##` heading in page order, and every row in order with its coordinates.
interface Page {
  readonly sections: readonly string[];
  readonly rows: readonly WalkedRow[];
}

// Where the walk is: the section and the list the next row would sit in, and the row taking bullets.
interface Cursor {
  harness: string | undefined;
  list: string | undefined;
  bullets: Bullet[] | undefined;
}

// The repository root, three levels up from tests/helpers/repo/.
const REPO_ROOT = resolve(import.meta.dir, "../../..");

/** The folder under the repository root holding one page per harness, each named for it. */
export const GAPS_FOLDER = "gaps";

// The suffix a page's file name adds to its harness's name.
const PAGE_SUFFIX = ".md";

// The heading level a harness's section opens at.
const HARNESS_LEVEL = 2;

// The heading level a list opens at.
const LIST_LEVEL = 3;

/** The five lists a harness's section holds, each a `### <list>` heading, in the intro table's order. */
export const LISTS = ["slots", "unstable", "open", "unverified", "settled"] as const;

// The list names as a set, for the walk's membership test.
const LIST_NAMES: ReadonlySet<string> = new Set(LISTS);

// The rows whose bullets or spans the tests read, and the list they all sit in: settled kinds, as every harness's
// section and the intro have them.
const ATIF_FIELDS_KIND = "atif-fields";
const CROSS_HARNESS_KIND = "cross-harness";
const CONFORMANCE_KIND = "conformance";
const GATED_MODELS_KIND = "gated-models";
const MODEL_LABELS_KIND = "model-labels";
const VERIFIED_VERSION_KIND = "verified-version";
const SETTLED_LIST = "settled";

// The atif-fields bullets the suites read by name. A holder's bullet (a part, a tool output, an error, an
// environment) is worded per section, so each suite names its own.

/** The bullet naming what the store rewrites on read back. */
export const OWN_BULLET = "the store's own on read back:";

/** The bullet naming what the store fills when the document names none. */
export const FILLED_BULLET = "the store's own where the document names none:";

/** The bullet naming what the file derives. */
export const DERIVED_BULLET = "derived by the file:";

/** The bullet a shape's refused fields are listed under, by the prefix its classification paths open with. */
export const SHAPE_BULLETS: Readonly<Record<string, string>> = {
  "step.": "on a step:",
  "action.": "on an action:",
  "step.metrics.": "on metrics:",
  "step.compaction.": "on a compaction:",
  "trajectory.": "on a trajectory:",
  "agent.": "on the agent:",
  "step.model.": "on a step's model:",
  "agent.model.": "on the agent's model:",
};

// A heading, row, or bullet token, as the renderer's callbacks emit them between two more private-use characters;
// a row's token carries the row's own text, its bullets' tokens following it.
const TOKEN =
  /\uE001H(\d):([^\uE002]*)\uE002|\uE001R:([^\uE002]*)\uE002|\uE001B:([^\uE002]*)\uE002/g;
const BULLET_TOKEN = /\uE001B:[^\uE002]*\uE002/g;

/** A code span as a bullet's text marks it, the span's text its one group; built from the mark, for every reader. */
export const SPAN = new RegExp(`${SPAN_MARK}([^${SPAN_MARK}]*)${SPAN_MARK}`, "g");

// The range a row may open with after its kind span, up to the colon that closes it: the word `since` or `until`
// followed by a version-shaped token opens one; a row opening with the word before prose is one rule for every
// version, and a row opening with a bare colon is a fault.
const RANGE_CLAUSE = /^ (?<clause>(?:since|until) \d[^:]*):/;
const BARE_COLON = /^ ?:/;

// The clause's one grammar: `since <version>`, `until <version>`, or both in that order, one space between words.
const RANGE_FORM = /^(?:since (?<since>\S+)(?: until (?<until>\S+))?|until (?<alone>\S+))$/;

// The field grammar a name is read by: a field, or `record.field`.
const NAME = /^[a-z_]+(?:\.[a-z_]+)*$/;

// A classification key names its records from the step or the trajectory down (`agent.tools`, `action.errored`,
// `step.content.source.size_bytes`); the own bullets name them from the trajectory record down, by record kind.
const ROOTS: Readonly<Record<string, readonly string[]>> = {
  agent: ["trajectory", "agent"],
  action: ["step", "action"],
};

// The record kind the own bullets name a list's element by, from the list's key, the one spelling the field census,
// the read-back walk, and the cross-harness summary share; a list the bullets keep by its key (`environments`,
// `extensions`) is not here.
const RECORD_KINDS: Readonly<Record<string, string>> = {
  steps: "step",
  actions: "action",
  content: "part",
  output: "part",
};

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

      const own = children.replace(BULLET_TOKEN, "");
      if (!own.startsWith(SPAN_MARK)) return "";

      return `\uE001R:${own}\uE002${children.match(BULLET_TOKEN)?.join("") ?? ""}`;
    },
  });
}

// The code spans of a token's text, in order, as the renderer marked them.
function spansOf(text: string): string[] {
  return [...text.matchAll(SPAN)].map((match) => match[1] ?? "");
}

// A bullet from its token, the spans the renderer marked still marked: they are the names, and the opening
// spells them in backticks.
function bulletOf(text: string): Bullet {
  const names = spansOf(text).filter((name) => NAME.test(name));
  const spelled = text.replaceAll(SPAN_MARK, "`");
  const colon = spelled.indexOf(":");

  return { text, opening: colon === -1 ? spelled : spelled.slice(0, colon + 1), names };
}

// The range a row opens with, each version read as a semver version; a bare colon, a clause off the grammar
// (a word glued to its version, the words out of order), or a version semver does not read is the page's fault, named.
function rangeOf(kind: string, text: string): RowRange {
  if (BARE_COLON.test(text)) throw new Error(`the \`${kind}\` row opens with a bare colon`);

  const clause = RANGE_CLAUSE.exec(text)?.groups?.clause;
  if (clause === undefined) return {};

  const groups = RANGE_FORM.exec(clause)?.groups;
  if (groups === undefined) {
    throw new Error(
      `the \`${kind}\` row's range ${JSON.stringify(clause)} is not \`since <version>\`, \`until <version>\`, or both in that order`,
    );
  }

  const range = { since: groups.since, until: groups.until ?? groups.alone };
  for (const [word, version] of Object.entries(range)) {
    if (version !== undefined && valid(version) === null) {
      throw new Error(
        `the \`${kind}\` row's ${word} ${JSON.stringify(version)} is not a semver version`,
      );
    }
  }

  return range;
}

// A heading above the harness level ends the section, one at the harness level opens another, one at the list
// level names the list, and any heading ends the list before it.
function atHeading(cursor: Cursor, level: number, text: string): void {
  if (level < HARNESS_LEVEL) cursor.harness = undefined;
  if (level === HARNESS_LEVEL) cursor.harness = text;
  cursor.list = level === LIST_LEVEL ? text : undefined;
  cursor.bullets = undefined;
}

// Every row of the page in order with the section and the list it sits in, a row outside either included.
function pageOf(markdown: string): Page {
  const sections: string[] = [];
  const rows: WalkedRow[] = [];
  const cursor: Cursor = { harness: undefined, list: undefined, bullets: undefined };

  for (const [, level, heading, row, bullet] of tokensOf(markdown).matchAll(TOKEN)) {
    if (level !== undefined) {
      const at = Number(level);
      atHeading(cursor, at, heading ?? "");
      if (at === HARNESS_LEVEL) sections.push(heading ?? "");
      continue;
    }
    if (row !== undefined) {
      const [kind = "", ...spans] = spansOf(row);
      const { since, until } = rangeOf(kind, row.slice(row.indexOf(SPAN_MARK, 1) + 1));
      const bullets: Bullet[] = [];
      rows.push({ harness: cursor.harness, list: cursor.list, kind, since, until, spans, bullets });
      cursor.bullets = bullets;
    }
    if (bullet !== undefined) cursor.bullets?.push(bulletOf(bullet));
  }

  return { sections, rows };
}

/** The rows under one harness's heading, by the list each sits in; nothing when the page has no section. */
export function rowsUnder(markdown: string, harness: string): Map<string, Row[]> | undefined {
  const page = pageOf(markdown);
  if (!page.sections.includes(harness)) return undefined;

  const lists = new Map<string, Row[]>();
  for (const { harness: section, list, kind, since, until, spans, bullets } of page.rows) {
    if (section !== harness || list === undefined) continue;

    lists.getOrInsertComputed(list, () => []).push({ kind, since, until, spans, bullets });
  }

  return lists;
}

function isListName(name: string): name is ListName {
  return LIST_NAMES.has(name);
}

// Whether a walked row sits where a test reads it: in a section, in one of the five lists.
function placed(row: WalkedRow): row is WalkedRow & Placed {
  return row.harness !== undefined && row.list !== undefined && isListName(row.list);
}

/** Every `##` heading of a page in page order, a name twice where the page has it twice. */
export function sectionsOf(markdown: string): string[] {
  return [...pageOf(markdown).sections];
}

/** The rows no test reads, in page order: in no `##` section, in no `###` list, or under a list name not among the five. */
export function strayRows(markdown: string): Located[] {
  return pageOf(markdown)
    .rows.filter((row) => !placed(row))
    .map(({ harness, list, kind, since, until }) => ({ harness, list, kind, since, until }));
}

/** The kinds a list holds more than once under one range, each named once with its section, list, and range, in page order; two rules of one behavior are two rows of one kind under two ranges. */
export function repeatedKinds(markdown: string): Placed[] {
  const seen = new Set<string>();
  const repeated = new Map<string, Placed>();
  for (const row of pageOf(markdown).rows) {
    if (!placed(row)) continue;

    const { harness, list, kind, since, until } = row;
    const key = JSON.stringify([harness, list, kind, since, until]);
    if (seen.has(key)) repeated.set(key, { harness, list, kind, since, until });
    seen.add(key);
  }

  return [...repeated.values()];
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

/** The path, from the repository root, of the page holding a harness's section: `gaps/<name>.md`. */
export function gapsPagePath(harness: string): string {
  return `${GAPS_FOLDER}/${harness}${PAGE_SUFFIX}`;
}

/** This repository's page for a harness, as text. */
export function gapsPage(harness: string): string {
  return readFileSync(resolve(REPO_ROOT, gapsPagePath(harness)), "utf8");
}

/** Every page under `root`'s gaps folder, its text by the harness its file name spells, in name order. */
export function gapsPagesUnder(root: string): Map<string, string> {
  const folder = join(root, GAPS_FOLDER);

  return new Map(
    readdirSync(folder)
      .filter((file) => file.endsWith(PAGE_SUFFIX))
      .map((file) => basename(file, PAGE_SUFFIX))
      .toSorted()
      .map((name) => [name, readFileSync(join(folder, `${name}${PAGE_SUFFIX}`), "utf8")]),
  );
}

/** The row kinds under `## <harness>` and `### <list>` in this repository's page for the harness; none when either is absent. */
export function gapRows(harness: string, list: string): Set<string> {
  return rowKindsUnder(gapsPage(harness), harness)?.get(list) ?? new Set<string>();
}

/** The rows of a kind in a harness's settled list, none where the list has none, or why the section could not be read. */
export type SettledRows =
  | { readonly rows: readonly Row[]; readonly failure?: never }
  | { readonly rows?: never; readonly failure: string };

/** The rows of `kind` in the harness's settled list of a page, in page order; a page without the section is the failure, named. */
export function settledRows(markdown: string, harness: string, kind: string): SettledRows {
  const lists = rowsUnder(markdown, harness);
  if (lists === undefined) return { failure: `GAPS.md has no ## ${harness} section` };

  return { rows: (lists.get(SETTLED_LIST) ?? []).filter((row) => row.kind === kind) };
}

/** The one row of a kind in a harness's settled list, or why there is none to read. */
type SettledRow =
  | { readonly row: Row; readonly failure?: never }
  | { readonly row?: never; readonly failure: string };

// The one row of `kind` in the harness's settled list of a page: a page without the section, a list without the
// row, or one with two, is the failure, named.
function settledRowIn(markdown: string, harness: string, kind: string): SettledRow {
  const found = settledRows(markdown, harness, kind);
  if (found.failure !== undefined) return { failure: found.failure };

  const { rows } = found;
  const [row, ...more] = rows;
  if (row === undefined || more.length > 0) {
    return {
      failure: `GAPS.md ${harness} has ${rows.length} - \`${kind}\` rows under ### ${SETTLED_LIST}, not one`,
    };
  }

  return { row };
}

/**
 * The one row of `kind` in the harness's settled list of a page.
 *
 * @throws {Error} the page has no section for the harness, or its settled list has no such row, or two
 */
export function settledRowOf(markdown: string, harness: string, kind: string): Row {
  const found = settledRowIn(markdown, harness, kind);
  if (found.failure !== undefined) throw new Error(found.failure);

  return found.row;
}

/** The code spans a settled row names past its kind, or why the row could not be read. */
export type SpansReading =
  | { readonly spans: readonly string[]; readonly failure?: never }
  | { readonly spans?: never; readonly failure: string };

/** The code spans of the one row of `kind` in the harness's settled list of a page, past the kind; or why the row could not be read. */
export function settledSpans(markdown: string, harness: string, kind: string): SpansReading {
  const found = settledRowIn(markdown, harness, kind);

  return found.failure === undefined ? { spans: found.row.spans } : { failure: found.failure };
}

/** The strings the harness's `gated-models` row names in its own code spans past the kind, none where it names none; or why the row could not be read. */
export function gatedModels(markdown: string, harness: string): ModelsReading {
  const read = settledSpans(markdown, harness, GATED_MODELS_KIND);

  return read.failure === undefined ? { models: read.spans } : { failure: read.failure };
}

/** The version the harness's `verified-version` row names in its one code span past the kind; or why none could be read: no row, two, or a row of no span or of several. */
export function verifiedVersion(markdown: string, harness: string): VersionReading {
  const read = settledSpans(markdown, harness, VERIFIED_VERSION_KIND);
  if (read.failure !== undefined) return { failure: read.failure };

  const [version, ...more] = read.spans;
  if (version === undefined || more.length > 0) {
    return {
      failure: `GAPS.md ${harness}'s \`${VERIFIED_VERSION_KIND}\` row has ${read.spans.length} code spans past its kind, not one`,
    };
  }

  return { version };
}

// The one row of `kind` in the harness's settled list, in this repository's page for it.
function settledRow(harness: string, kind: string): Row {
  return settledRowOf(gapsPage(harness), harness, kind);
}

/** An id a harness shows under a label, as its `model-labels` row lists the pair. */
export interface ModelLabel {
  readonly id: string;
  readonly label: string;
}

/**
 * The (id, label) pairs the harness's `model-labels` row lists in a page, in page order: a bullet opening with a
 * code span names ids, then its label, the first span with a space; a bullet opening with prose names none.
 *
 * @throws {Error} the page has no section for the harness, its settled list has no such row or two, or a bullet
 *   opening with a span names no label, or no id before its label
 */
export function modelLabelsOf(markdown: string, harness: string): ModelLabel[] {
  const pairs: ModelLabel[] = [];
  for (const bullet of settledRowOf(markdown, harness, MODEL_LABELS_KIND).bullets) {
    if (!bullet.text.startsWith(SPAN_MARK)) continue;

    const spans = spansOf(bullet.text);
    const at = spans.findIndex((span) => span.includes(" "));
    if (at < 1) {
      const names = at === -1 ? "no label" : "no id before its label";
      throw new Error(
        `the ${harness} model-labels bullet opening with \`${spans[0]}\` names ${names}`,
      );
    }

    const label = spans[at] as string;
    pairs.push(...spans.slice(0, at).map((id) => ({ id, label })));
  }

  return pairs;
}

/** The (id, label) pairs the harness's `model-labels` row lists in this repository's page for the harness. */
export function modelLabels(harness: string): ModelLabel[] {
  return modelLabelsOf(gapsPage(harness), harness);
}

/** The bullets of the harness's `atif-fields` row, in the page's order. */
function atifFieldsRow(harness: string): readonly Bullet[] {
  return settledRow(harness, ATIF_FIELDS_KIND).bullets;
}

/**
 * The text of each bullet of the harness's `atif-fields` row in `markdown` that says what the store refuses, in the
 * page's order: every one but those naming what it carries as its own, where a refused field's name would stand for
 * a carried one.
 */
export function refusedBullets(markdown: string, harness: string): string[] {
  return settledRowOf(markdown, harness, ATIF_FIELDS_KIND)
    .bullets.map((bullet) => bullet.text)
    .filter((text) => !text.startsWith(OWN_BULLET) && !text.startsWith(FILLED_BULLET));
}

/** The names each bullet of the harness's `atif-fields` row lists, by the bullet's opening up to its colon. */
export function atifFieldsBullets(harness: string): Map<string, string[]> {
  return new Map(atifFieldsRow(harness).map((bullet) => [bullet.opening, [...bullet.names]]));
}

/**
 * The own-bullet spelling of a key, a classification key (`action.output.text`) or a document path's keys without
 * their indices (`steps.actions.output.text`), both `step.action.part.text`: the record kinds down to the field,
 * dotted. The field keeps its key, a list named whole included, as the cross-harness summary spells it.
 */
export function ownNameOf(key: string): string {
  const [first = "", ...rest] = key.split(".");
  const segments = [...(ROOTS[first] ?? [first]), ...rest];
  const holders = segments.slice(0, -1).map((holder) => RECORD_KINDS[holder] ?? holder);

  return [...holders, segments.at(-1) ?? ""].join(".");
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

/**
 * The fields the harness's `atif-fields` row names as the store's own on read back or as filled where the document
 * names none, each scoped to its record as `record.field`: the set the read-back law lets a reading add.
 *
 * @throws {Error} the row has no own bullet, or a name is not scoped to a record
 */
export function ownFieldsOf(harness: string): ReadonlySet<string> {
  const bullets = atifFieldsBullets(harness);
  const own = bullets.get(OWN_BULLET);
  if (own === undefined) {
    throw new Error(`GAPS.md ${harness} atif-fields row has no bullet opening "${OWN_BULLET}"`);
  }

  const names = [...own, ...(bullets.get(FILLED_BULLET) ?? [])];
  const bare = names.filter((name) => !name.includes("."));
  if (bare.length > 0) {
    throw new Error(`GAPS.md ${harness} own fields are not scoped to a record: ${bare.join(", ")}`);
  }

  return new Set(names);
}

// The keys a dropped path is read by: the extensions key under any record, the envelope of another trajectory
// record, and the steps, whose lists are named by the shape of a field under them.
const EXTENSIONS = "extensions";
const TRAJECTORIES = "trajectories";
const STEPS = "steps";
// The record kinds the own bullets name a list by, with the one a drop's shape spells its own way: an output
// element as an output's part.
const STEP_KINDS: Readonly<Record<string, string>> = {
  ...RECORD_KINDS,
  output: "output.part",
};
const LIST_SEPARATOR = ", ";

/**
 * What a store dropped of another store's session, as a `cross-harness` bullet counts it: every `extensions` drop
 * in one count (a record's namespace map, a key under it, or one of the document's extension records); the records
 * dropped whole by kind (`trajectory`, `step`, `step.part`, `step.action`, `step.action.output.part`); and the
 * fields by their record-scoped shape (`step.stop_reason`, `step.action.errored`, a header field bare, as
 * `agent.tools` or `environments.os`), each with its exact count, both lists sorted by name.
 */
export interface DroppedSummary {
  readonly extensions: number;
  readonly whole: readonly (readonly [kind: string, count: number])[];
  readonly fields: readonly (readonly [shape: string, count: number])[];
}

// A path's keys inside its trajectory record: the explicit `trajectories[k]` taken off.
function insideRecord(keys: readonly (string | number)[]): readonly (string | number)[] {
  return keys[0] === TRAJECTORIES && typeof keys[1] === "number" ? keys.slice(2) : keys;
}

// The shape a path's keys spell: under `steps`, each list key by the kind of its elements and every other key as
// it is; a header path as its keys, indices gone.
function shapeOf(keys: readonly (string | number)[]): string {
  const names = keys.filter((key): key is string => typeof key === "string");
  if (names[0] !== STEPS) return names.join(".");

  return keys
    .flatMap((key, index) =>
      typeof key === "number"
        ? []
        : [typeof keys[index + 1] === "number" ? (STEP_KINDS[key] ?? key) : key],
    )
    .join(".");
}

function counted(names: readonly string[]): (readonly [string, number])[] {
  return Object.entries(countBy(names, (name) => name)).toSorted(([a], [b]) => a.localeCompare(b));
}

/** The dropped paths summarized as the page counts them; the one summary the test measures and the page is held to. */
export function summarizeDropped(paths: readonly string[]): DroppedSummary {
  let extensions = 0;
  const whole: string[] = [];
  const fields: string[] = [];
  for (const path of paths) {
    const inside = insideRecord(fieldKeys(path));
    if (inside.includes(EXTENSIONS)) {
      extensions += 1;
    } else if (inside.length === 0) {
      whole.push("trajectory");
    } else if (typeof inside.at(-1) === "number") {
      whole.push(shapeOf(inside));
    } else {
      fields.push(shapeOf(inside));
    }
  }

  return { extensions, whole: counted(whole), fields: counted(fields) };
}

// A counted name as the parser reads a bullet's code span: between span marks, so a backtick the page spells as
// text (an escaped one) is no span.
function renderCounted(list: readonly (readonly [string, number])[]): string {
  return list
    .map(([name, count]) => `${SPAN_MARK}${name}${SPAN_MARK} (${count})`)
    .join(LIST_SEPARATOR);
}

// The summary as a bullet spells it, read by the parser.
function renderDroppedSummary(summary: DroppedSummary): string {
  return [
    `${summary.extensions} ${EXTENSIONS}`,
    ...(summary.whole.length === 0 ? [] : [`whole: ${renderCounted(summary.whole)}`]),
    ...(summary.fields.length === 0 ? [] : [`fields: ${renderCounted(summary.fields)}`]),
  ].join("; ");
}

/**
 * A `cross-harness` bullet as the parser reads it from the page, its code spans between span marks: the source
 * store, then the summary of what this store drops of its fixture session, or the refusal a pair that cannot
 * convert gives.
 */
export function crossBullet(
  source: string,
  outcome: DroppedSummary | { readonly refused: string },
): string {
  const summary =
    "refused" in outcome ? `refused, ${outcome.refused}` : renderDroppedSummary(outcome);

  return `from ${source}: ${summary}`;
}

/**
 * The bullets of the harness's `cross-harness` row in a page, each as the parser reads it, its code spans between
 * span marks, in order.
 *
 * @throws {Error} the page has no section for the harness, or its settled list has no such row, or two
 */
export function crossHarnessLinesOf(markdown: string, harness: string): string[] {
  return settledRowOf(markdown, harness, CROSS_HARNESS_KIND).bullets.map((bullet) => bullet.text);
}

/** The bullets of the harness's `cross-harness` row in this repository's page for the harness. */
export function crossHarnessLines(harness: string): string[] {
  return crossHarnessLinesOf(gapsPage(harness), harness);
}

/** What the spec's conformance suite came to through one store, as its `conformance` row counts it. */
export interface ConformanceSummary {
  /** The valid trajectories documents attempted through the store. */
  readonly members: number;
  /** The members the store wrote, as given or under the drop, each read back contained. */
  readonly written: number;
  /** The written members `to` refuses by path, each written under the drop. */
  readonly refusedByPath: number;
  /** The members written as given, by id. */
  readonly asGiven: readonly string[];
  /** The paths dropped across the members, as the cross-harness row counts them. */
  readonly dropped: DroppedSummary;
  /** The members no drop makes writable, by id, each with the reason its refusal gives (the typed error's why). */
  readonly refusedWhole: readonly (readonly [id: string, why: string])[];
}

// The record families a conformance row lists dropped fields by, each by the shape prefix that opens it, the
// header and session last for every other shape.
const FIELD_FAMILIES: readonly (readonly [prefix: string, family: string])[] = [
  ["step.action.", "actions"],
  ["step.compaction.", "compactions"],
  ["step.metrics.", "metrics"],
  ["step.", "steps"],
  ["", "the header and session"],
];

// A refusal's reason as the row shows it: its remedy, the clause after the semicolon, left to the refusal itself.
function reasonOf(why: string): string {
  return why.split(";")[0] ?? "";
}

// A list of ids as a bullet spells it, each a code span, or the word for none.
function renderIds(ids: readonly string[]): string {
  return ids.length === 0
    ? "none"
    : ids.map((id) => `${SPAN_MARK}${id}${SPAN_MARK}`).join(LIST_SEPARATOR);
}

/**
 * The bullets of a harness's `conformance` row as the parser reads them, its code spans between span marks: the
 * counts; what is dropped whole across the members; the fields dropped, one bullet per record family that has
 * any; and the members no drop makes writable, grouped by the reason their refusal gives.
 */
export function conformanceBullets(summary: ConformanceSummary): string[] {
  const flag = `${SPAN_MARK}--drop-unsupported${SPAN_MARK}`;
  const { extensions, whole, fields } = summary.dropped;
  const byFamily = Map.groupBy(
    fields,
    (entry) => FIELD_FAMILIES.find(([prefix]) => entry[0].startsWith(prefix))?.[1] ?? "",
  );
  const reasons = Map.groupBy(summary.refusedWhole, ([, why]) => reasonOf(why));

  return [
    [
      `members ${summary.members}: written ${summary.written}, refused whole ${summary.refusedWhole.length}`,
      `of the written, refused by path without ${flag} ${summary.refusedByPath}, each then read back contained`,
      `written as given: ${renderIds(summary.asGiven)}`,
    ].join("; "),
    `dropped whole across them: ${extensions} ${EXTENSIONS}${whole.length === 0 ? "" : `; ${renderCounted(whole)}`}`,
    ...FIELD_FAMILIES.flatMap(([, family]) => {
      const entries = byFamily.get(family);

      return entries === undefined
        ? []
        : [`dropped fields on ${family}: ${renderCounted(entries)}`];
    }),
    `refused whole: ${
      reasons.size === 0
        ? "none"
        : [...reasons]
            .map(([reason, entries]) => `${reason}: ${renderIds(entries.map(([id]) => id))}`)
            .join("; ")
    }`,
  ];
}

// The bullets of the harness's `conformance` row in a page, each as the parser reads it, in order; a page without
// the row, or with two, throws.
function conformanceLinesOf(markdown: string, harness: string): string[] {
  return settledRowOf(markdown, harness, CONFORMANCE_KIND).bullets.map((bullet) => bullet.text);
}

/** The bullets of the harness's `conformance` row in this repository's page for the harness. */
export function conformanceLines(harness: string): string[] {
  return conformanceLinesOf(gapsPage(harness), harness);
}
