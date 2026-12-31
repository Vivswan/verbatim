// Claude Code's settings surface, as the build measures it and the derive reads it: the vendor's schema and the two
// pages that name keys and variables beside it, the three files the binary reads, how a file is written, how the
// binary's own report of a laid file reads, and a turn driven so that report reaches stderr. The pages' shapes and
// the report's grammar are the vendor's and the binary's own, which nothing in the repository enforces; the test
// plants each shape. No settings key or value is named here: the pages name them, and the build measures them.

import { uniq } from "es-toolkit";
import pointer from "json-pointer";
import type { Heading, List, PhrasingContent, Root, RootContent, Table, TableRow } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmTableFromMarkdown } from "mdast-util-gfm-table";
import { toString as textOf } from "mdast-util-to-string";
import { gfmTable } from "micromark-extension-gfm-table";
import { sha256Of } from "../../../profile/settings/measure/digest.ts";
import { reportLines } from "../../../profile/settings/measure/report.ts";
import {
  type FetchText,
  type PageCandidate,
  publishedSchema,
} from "../../../profile/settings/measure/schema.ts";
import {
  type Pointer,
  pointerOf,
  type SettingsSource,
} from "../../../profile/settings/read/records.ts";
import type { JsonObject, JsonValue } from "../../../shared/json.ts";
import type {
  PublishedSettings,
  ResumeInput,
  SettingsRejection,
  SettingsSpec,
} from "../../contract/harness/harness.ts";
import { ENV_KEY, SETTINGS_FILE, SETTINGS_FILES } from "../harness/records.ts";
import { collectedTurn } from "./launch.ts";

// Where the vendor publishes the surface: the schema on SchemaStore, and the two documentation pages as markdown.
const SCHEMA_URL = "https://www.schemastore.org/claude-code-settings.json";
const REFERENCE_URL = "https://code.claude.com/docs/en/settings-reference.md";
const VARIABLES_URL = "https://code.claude.com/docs/en/env-vars.md";

// The reference page: the keys open the rows of the first table under the index heading as code spans, each inside
// a link to its section, dotted (`permissions.allow`), and each key's own `###` section lists its type and default
// as labelled items.
//   - **Type**: string, one of `"low"`, `"high"`   -> { type: "string", enum: ["low", "high"] }
//   - **Type**: string, one of:                     -> the enum from the nested list's code spans
//     - `"prefix"`: ...
//   - **Type**: Boolean                             -> { type: "boolean" }
//   - **Default**: `"high"`                         -> default: "high"
const INDEX_HEADING = "Settings index";
const KEY_SEPARATOR = ".";
const TYPE_LABEL = "Type";
const DEFAULT_LABEL = "Default";
const ENUM_LEAD = "string, one of";
const PLAIN_TYPES: ReadonlySet<string> = new Set([
  "boolean",
  "integer",
  "number",
  "array",
  "object",
]);

// The variables page: the tables under this heading open each row with the variable's name as a code span, and the
// values its description spells as code spans are examples of what it takes, never its domain: a yes/no word
// (`true`), or a number the page says is set ("set to `1`", "defaults to `3`", "`0` to disable"), the value word
// right before or right after it; a number in prose with neither (a status code, a bound) is no value of the
// variable's.
const VARIABLES_HEADING = "Variables";
const VARIABLE_NAME = /^[A-Z][A-Z0-9_]*$/;
const DIGITS = /^[0-9]+$/;
const SWITCH_WORDS: ReadonlySet<string> = new Set(["true", "false", "yes", "no", "on", "off"]);
const VALUE_WORDS: ReadonlySet<string> = new Set(["to", "set", "is", "default", "defaults"]);

// The depth of a page's section heading, and of a key's own heading.
const SECTION_DEPTH = 2;
const KEY_DEPTH = 3;

// A label's trailing colon (`**Type:**`), the colon and space after a label, and the type word opening the rest.
const TRAILING_COLON = /:$/;
const LABEL_COLON = /^\s*:?\s*/;
const LEADING_WORD = /^[a-z]+/i;
// Where the lead's sentence ends, and what it may hold between its quoted values: separators alone.
const SENTENCE_END = /\.(\s|$)/;
const CLAUSE_FILLER = /^[\s,]*(?:(?:or|and)[\s,]*)*$/;

// The binary's text-mode report of a laid file: a heading line opens a block, each indented line names one entry,
// and a line that is not indented closes it.
//   These settings did not load:                 -> a rejected block
//   These settings entries were skipped:         -> a skipped block
//     <path> (<key.path>): <message>             -> one key, dotted
//     <path>: <message>                          -> the whole file
const REJECTED_HEADING = "These settings did not load";
const SKIPPED_HEADING = "These settings entries were skipped";

/** One vendor page as fetched: its source record and its syntax tree, GFM tables read. */
interface Page {
  readonly source: SettingsSource;
  readonly root: Root;
}

function now(): string {
  return new Date().toISOString();
}

async function fetchedPage(url: string, fetchText: FetchText): Promise<Page> {
  const text = await fetchText(url);
  const root = fromMarkdown(text, {
    extensions: [gfmTable()],
    mdastExtensions: [gfmTableFromMarkdown()],
  });

  return { source: { kind: "page", url, digest: sha256Of(text), fetched_at: now() }, root };
}

// The code span a cell or a heading is made of alone, bare or inside the one link the index wraps a key in
// (`[\`key\`](#key)`); nothing for one holding anything else.
function onlyCode(children: readonly PhrasingContent[]): string | undefined {
  const [first, ...rest] = children;
  if (first === undefined || rest.length > 0) return undefined;
  if (first.type === "inlineCode") return first.value;

  return first.type === "link" ? onlyCode(first.children) : undefined;
}

function codeSpans(children: readonly PhrasingContent[]): string[] {
  return children.flatMap((node) => (node.type === "inlineCode" ? [node.value] : []));
}

function isTable(block: RootContent): block is Table {
  return block.type === "table";
}

function isList(block: RootContent): block is List {
  return block.type === "list";
}

// A table's rows below its header.
function rowsOf(table: Table): TableRow[] {
  return table.children.slice(1);
}

// The blocks after the heading at `start`, up to the next heading `closes` accepts.
function blocksAfter(
  root: Root,
  start: number,
  closes: (heading: Heading) => boolean,
): RootContent[] {
  const blocks: RootContent[] = [];
  for (const node of root.children.slice(start + 1)) {
    if (node.type === "heading" && closes(node)) break;

    blocks.push(node);
  }

  return blocks;
}

// The tables of the `##` section titled `title`, its deeper sections included; a page without the heading, or
// with no table under it, is refused by its URL, since a page off its shape would otherwise name no key with no word.
function tablesUnder(page: Page, title: string): [Table, ...Table[]] {
  const { url } = page.source;
  const start = page.root.children.findIndex(
    (node) => node.type === "heading" && node.depth === SECTION_DEPTH && textOf(node) === title,
  );
  if (start === -1) throw new Error(`the page at ${url} has no ## ${title} section`);

  const blocks = blocksAfter(page.root, start, (heading) => heading.depth <= SECTION_DEPTH);
  const [first, ...rest] = blocks.filter(isTable);
  if (first === undefined) throw new Error(`the page at ${url} has no table under ## ${title}`);

  return [first, ...rest];
}

// The JSON a code span spells, or nothing for one spelling none.
function jsonOf(text: string): JsonValue | undefined {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** One labelled item of a key's section: the phrasing after its strong label, and the list nested under it, if any. */
interface Labelled {
  readonly rest: PhrasingContent[];
  readonly nested: List | undefined;
}

// The items of `list` opening with a strong label, by label; the first item of a label stands.
function labelled(list: List): Map<string, Labelled> {
  const items = new Map<string, Labelled>();
  for (const item of list.children) {
    const [paragraph, ...blocks] = item.children;
    if (paragraph?.type !== "paragraph") continue;

    const [strong, ...rest] = paragraph.children;
    if (strong?.type !== "strong") continue;

    const label = textOf(strong).replace(TRAILING_COLON, "");
    if (!items.has(label)) items.set(label, { rest, nested: blocks.find(isList) });
  }

  return items;
}

// A string schema, `values` as its enum where there are any.
function stringSchema(values: readonly string[]): JsonObject {
  return values.length === 0 ? { type: "string" } : { type: "string", enum: values };
}

// The JSON strings among the code spans of `rest`, in order.
function quotedValues(rest: readonly PhrasingContent[]): string[] {
  return codeSpans(rest).flatMap((span) => {
    const value = jsonOf(span);

    return typeof value === "string" ? [value] : [];
  });
}

// The values of a list nested under the Type item, one per item, its first code span: a span later in the item is
// the item's explanation (`%H:%M` beside a format word); an item opening otherwise names no value, and the domain is
// open.
function nestedValues(list: List): string[] | undefined {
  const values: string[] = [];
  for (const item of list.children) {
    const [paragraph] = item.children;
    const [first] = paragraph?.type === "paragraph" ? paragraph.children : [];
    const value = first?.type === "inlineCode" ? jsonOf(first.value) : undefined;
    if (typeof value !== "string") return undefined;

    values.push(value);
  }

  return uniq(values);
}

// The values the lead's own sentence spells inline, where that sentence holds nothing but them and their
// separators: `string, one of "low", "medium", or "high". A "high" value sets no cap` gives three (the second
// sentence is prose); `string, one of the aliases "fable", ... or a full model ID such as "x"` gives none, an open
// domain whose words are examples.
function inlineValues(rest: readonly PhrasingContent[]): string[] | undefined {
  const text = textOf(rest);
  const end = SENTENCE_END.exec(text);
  const sentence = end === null ? text : text.slice(0, end.index);
  const values: string[] = [];
  let offset = 0;
  let filler = sentence.replace(LABEL_COLON, "").replace(ENUM_LEAD, "");
  for (const node of rest) {
    const piece = textOf(node);
    if (node.type === "inlineCode" && offset + piece.length <= sentence.length) {
      const value = jsonOf(piece);
      if (typeof value !== "string") return undefined;

      values.push(value);
      filler = filler.replace(piece, "");
    }
    offset += piece.length;
  }

  return CLAUSE_FILLER.test(filler) ? uniq(values) : undefined;
}

// The sub-schema a Type item gives: its opening word as the type, in the page's own case (`Boolean`); after the
// enum lead, the values the lead names as the enum, or, where the lead opens a domain the words do not close, the
// words as examples; `{}` for a word no rule reads.
function typeSchema(item: Labelled): JsonObject {
  const text = textOf(item.rest).replace(LABEL_COLON, "");
  const word = (LEADING_WORD.exec(text)?.[0] ?? "").toLowerCase();
  if (word !== "string") return PLAIN_TYPES.has(word) ? { type: word } : {};
  if (!text.startsWith(ENUM_LEAD)) return { type: "string" };

  const values = item.nested === undefined ? inlineValues(item.rest) : nestedValues(item.nested);
  if (values !== undefined) return stringSchema(values);

  const examples = uniq(quotedValues(item.rest));

  return examples.length === 0 ? { type: "string" } : { type: "string", examples };
}

// The default a Default item gives: its one code span's JSON; nothing for no span, several, or one spelling none.
function defaultOf({ rest }: Labelled): JsonValue | undefined {
  const [span, ...more] = codeSpans(rest);
  if (span === undefined || more.length > 0) return undefined;

  return jsonOf(span);
}

// The sub-schema a key's section gives through its Type and Default items; `{}` from a section with neither.
function sectionSchema(list: List): JsonObject {
  const items = labelled(list);
  const type = items.get(TYPE_LABEL);
  const fallback = items.get(DEFAULT_LABEL);
  const schema = type === undefined ? {} : typeSchema(type);
  const value = fallback === undefined ? undefined : defaultOf(fallback);

  return value === undefined ? schema : { ...schema, default: value };
}

// The sub-schema of each key with a `### \`key\`` section, by key, from the first list under the heading.
function keySchemas(root: Root): Map<string, JsonObject> {
  const schemas = new Map<string, JsonObject>();
  for (const [index, node] of root.children.entries()) {
    if (node.type !== "heading" || node.depth !== KEY_DEPTH) continue;

    const key = onlyCode(node.children);
    if (key === undefined) continue;

    const list = blocksAfter(root, index, () => true).find(isList);
    schemas.set(key, list === undefined ? {} : sectionSchema(list));
  }

  return schemas;
}

// A dotted key path as the pointer into the settings file, each segment a token.
function keyPointer(path: string): Pointer {
  return pointerOf(pointer.compile(path.split(KEY_SEPARATOR)));
}

// The keys the reference page's index names, in its order, each with the sub-schema its section gives, or `{}`
// without one; a row opening otherwise than with a code span names no key.
function indexCandidates(page: Page): PageCandidate[] {
  const [table] = tablesUnder(page, INDEX_HEADING);
  const schemas = keySchemas(page.root);
  const found: PageCandidate[] = [];
  for (const row of rowsOf(table)) {
    const [first] = row.children;
    const key = first === undefined ? undefined : onlyCode(first.children);
    if (key === undefined) continue;

    found.push({ pointer: keyPointer(key), schema: schemas.get(key) ?? {} });
  }
  if (found.length === 0) {
    throw new Error(
      `the page at ${page.source.url} has a ## ${INDEX_HEADING} table no row of which opens with a key in a code span`,
    );
  }

  return found;
}

// The word a text node ends with, or opens with, its punctuation dropped.
function lastWordOf(node: PhrasingContent | undefined): string | undefined {
  return node?.type === "text" ? /([A-Za-z]+)\W*$/.exec(node.value)?.[1]?.toLowerCase() : undefined;
}

function firstWordOf(node: PhrasingContent | undefined): string | undefined {
  return node?.type === "text" ? /^\W*([A-Za-z]+)/.exec(node.value)?.[1]?.toLowerCase() : undefined;
}

// The code spans of a description cell that spell values the variable takes: a yes/no word, or a digit span with a
// value word beside it ("set to `0`", "Set `0` or", "defaults to `3`", "the default is `900000`"); a status code in
// prose ("a `400` or `422` answer") has none.
function valueSpans(children: readonly PhrasingContent[]): string[] {
  return children.flatMap((node, index) => {
    if (node.type !== "inlineCode") return [];
    if (SWITCH_WORDS.has(node.value)) return [node.value];
    if (!DIGITS.test(node.value)) return [];

    const beside = [lastWordOf(children[index - 1]), firstWordOf(children[index + 1])];

    return beside.some((word) => word !== undefined && VALUE_WORDS.has(word)) ? [node.value] : [];
  });
}

// The variables the tables under the variables heading name, in their order, each at its pointer under the file's
// env key with its description's values as examples; a row opening otherwise than with an upper-snake code span
// names none.
function variableCandidates(page: Page): PageCandidate[] {
  const found: PageCandidate[] = [];
  for (const table of tablesUnder(page, VARIABLES_HEADING)) {
    for (const row of rowsOf(table)) {
      const [first, ...description] = row.children;
      const name = first === undefined ? undefined : onlyCode(first.children);
      if (name === undefined || !VARIABLE_NAME.test(name)) continue;

      const values = uniq(description.flatMap((cell) => valueSpans(cell.children)));
      found.push({
        pointer: pointerOf(pointer.compile([ENV_KEY, name])),
        schema: values.length === 0 ? { type: "string" } : { type: "string", examples: values },
      });
    }
  }
  if (found.length === 0) {
    throw new Error(
      `the page at ${page.source.url} has ## ${VARIABLES_HEADING} tables no row of which opens with a variable in a code span`,
    );
  }

  return found;
}

// The published surface: the schema and the two pages fetched in that order, the index's keys then the variables.
async function published(fetchText: FetchText): Promise<PublishedSettings> {
  const schema = await publishedSchema(SCHEMA_URL, fetchText, now);
  const reference = await fetchedPage(REFERENCE_URL, fetchText);
  const variables = await fetchedPage(VARIABLES_URL, fetchText);

  return {
    sources: [schema.source, reference.source, variables.source],
    schema: schema.document,
    pages: [...indexCandidates(reference), ...variableCandidates(variables)],
  };
}

// The kind of block a line opens; nothing for a line that opens none.
function openedKind(line: string): SettingsRejection["kind"] | undefined {
  if (line.startsWith(REJECTED_HEADING)) return "rejected";
  if (line.startsWith(SKIPPED_HEADING)) return "skipped";

  return undefined;
}

// The binary's report blocks on `stderr`, one rejection per entry line; none for a text with no block heading.
function rejections(stderr: string): SettingsRejection[] {
  return reportLines(stderr, openedKind).map(({ kind, line }) => ({ kind, report: line }));
}

// The text-mode turn's stderr is the binary's report; the spawn collects it, so it is written on from here. A
// binary that exits on the laid file is reported in its own words alone (the session's id is no part of them), so
// the build keeps them as the value's case.
async function report(input: ResumeInput): Promise<void> {
  const { code, stderr, written } = await collectedTurn(input, "text");
  if (code !== 0) throw new Error(written);

  process.stderr.write(stderr);
}

/** Claude Code's settings surface: the vendor's three sources, the three files, the file's text, the binary's report grammar and its marker, the file's env key, and the text-mode turn. */
export const settings: SettingsSpec = {
  published,
  files: SETTINGS_FILES,
  encode: (object) => `${JSON.stringify(object, null, 2)}\n`,
  rejections,
  marker: SETTINGS_FILE,
  report,
};
