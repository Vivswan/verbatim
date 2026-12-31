// The rule behind each pinned harness's model strings, read off its own catalog at the pin and never an endpoint:
// what tests/e2e/release/pins.json lists per harness is what these rules keep. Each harness's catalog is its own
// kind of thing (the catalog codex prints, the line Claude Code prints at start under an id, the label agy prints
// beside a gateway id; opencode's list is the union of the other three, the repository owner's rule), so
// each has its own rule here, and scripts/pins_catalog.ts does the reading around it; the harness's GAPS
// model-catalog row says the rule in words. Where a catalog orders nothing, the strings go newest version first by
// the id's version number, ties by name.

import Ajv2020 from "ajv/dist/2020.js";
import { Effect, Option, Result } from "effect";
import { intersection, isEqual, orderBy, partition, unionBy, uniq } from "es-toolkit";
import { messageOf } from "../../../src/shared/error.ts";
import { type Family, modelsOf } from "./pins.ts";

// Codex's catalog: the visibility of an entry the picker offers, and the two routes a string's family is.
const CODEX_LISTED = "list";
const CODEX_LITE = "lite";
const CODEX_PLAIN = "plain";

// The catalog's shape at the boundary, what `codex debug models --bundled` prints: the fields the rule reads.
const CODEX_SCHEMA = {
  type: "object",
  required: ["models"],
  properties: {
    models: {
      type: "array",
      minItems: 1,
      items: {
        type: "object",
        required: ["slug", "visibility", "use_responses_lite", "priority"],
        properties: {
          slug: { type: "string" },
          visibility: { type: "string" },
          use_responses_lite: { type: "boolean" },
          priority: { type: "number" },
        },
      },
    },
  },
} as const;
const validateCodex = new Ajv2020({ allErrors: false }).compile<CodexCatalog>(CODEX_SCHEMA);

// Claude Code's binary: how its text spells an id its catalog knows (dated forms included; the binary then says
// which it accepts), what 2.1.358 says at start about an id it has a word about (the unrecognized-model warning is
// documented at https://code.claude.com/docs/en/model-config and its diagnostic at
// https://code.claude.com/docs/en/errors; the retired, retiring and remapped lines are measured on 2.1.358), the two
// spellings of a refused connection the errors page names, the lines that list a string, and the code of a run cut
// at its bound.
const CLAUDE_ID = /claude-[a-z]+-[0-9](?:-[0-9]+)*/g;
const CLAUDE_SAYINGS: readonly { readonly says: string; readonly line: ClaudeLine }[] = [
  { says: "doesn't recognize the model", line: "unrecognized" },
  { says: "was retired on", line: "retired" },
  { says: "will be retired on", line: "retiring" },
  { says: "is automatically remapped to", line: "remapped" },
];
const CLAUDE_REFUSED: readonly string[] = ["ECONNREFUSED", "ConnectionRefused"];
const CLAUDE_ACCEPTED: ReadonlySet<ClaudeLine> = new Set(["accepted", "retiring"]);
const TIMED_OUT = -1;

// agy's listing: the model name inside a label `<Model> (<Effort>)` (a Gemini, Claude or GPT name; the id is the
// name lowercased, hyphens for spaces), the mark of a default agy gives no label, and the default whose headless
// turn does not start at 1.6.6 (the first user turn of a fresh conversation exits 3), which no build can place.
const AGY_LABEL = /(?:Gemini|Claude|GPT)[A-Za-z0-9 .]+?(?= \((?:High|Medium|Low|XHigh)\))/g;
/** The mark of a default agy lists with no label of its own. */
export const AGY_DEFAULT = "default";
const AGY_UNSTARTABLE: ReadonlyMap<string, string> = new Map([
  [
    "gemini-3-flash-preview",
    "no headless turn: the first user turn of a fresh conversation exits 3",
  ],
]);

// An id's version: its first run of digits, with one or two more after a dot or a hyphen as the minor; a date
// after the version (eight digits) is no minor, so a dated id sorts with its undated one, after it by name.
const VERSION = /(\d+)(?:[.-](\d{1,2})(?!\d))?/;

/** The harnesses whose lists opencode's is the union of, and nothing else: the repository owner's rule. */
export const OPENCODE_SOURCES: readonly string[] = ["claude-code", "codex", "antigravity"];

/** One string a catalog names, with the catalog's own word beside it: the route, the entry, the line, the label. */
export interface CatalogString {
  readonly model: string;
  readonly mark: string;
}

/** What a rule kept, in the catalog's order (the pins file groups the same strings by family), and what it left out, each with the catalog's own word for why. */
export interface CatalogReading {
  readonly listed: readonly CatalogString[];
  readonly leftOut: readonly CatalogString[];
}

/** The fields of a codex catalog entry the rule reads (`models.json` in the codex source, embedded in the binary). */
export interface CodexEntry {
  readonly slug: string;
  readonly visibility: string;
  readonly use_responses_lite: boolean;
  readonly priority: number;
}

/** The codex catalog as the binary embeds it: the entries under `models`. */
export interface CodexCatalog {
  readonly models: readonly CodexEntry[];
}

/** What Claude Code said at start under an id: nothing, or its one line about the id. */
export type ClaudeLine = "accepted" | "retiring" | "retired" | "remapped" | "unrecognized";

/** One offline run of the binary under a string: its exit code (`-1` where its bound cut it) and everything it printed. */
export interface ClaudeRun {
  readonly model: string;
  readonly code: number;
  readonly output: string;
}

/** One line of `agy models`: the id, and the label agy printed beside it, the id again where it knows none. */
export interface AgyListed {
  readonly id: string;
  readonly label: string;
}

/** The two listings the antigravity rule reads: under the candidates, and under no gateway list at all. */
export interface AgyListings {
  readonly candidates: readonly string[];
  readonly named: readonly AgyListed[];
  readonly defaults: readonly AgyListed[];
}

/** A reading under construction: the two lists before they are sealed. */
interface OpenReading {
  readonly listed: CatalogString[];
  readonly leftOut: CatalogString[];
}

/** The version an id carries, read as major and minor; none where the id carries no number. */
export function versionOf(model: string): readonly [number, number] | undefined {
  const found = VERSION.exec(model);
  if (found === null) return undefined;

  return [Number(found[1]), Number(found[2] ?? 0)];
}

/** `strings` newest version first, the versionless last, ties by name. */
export function newestFirst(strings: readonly CatalogString[]): CatalogString[] {
  return orderBy(
    strings,
    [
      (entry) => versionOf(entry.model)?.[0] ?? -1,
      (entry) => versionOf(entry.model)?.[1] ?? -1,
      (entry) => entry.model,
    ],
    ["desc", "desc", "asc"],
  );
}

/** A family of the pins whose members the catalog orders otherwise: the family's order and the catalog's. */
export interface OrderDrift {
  readonly family: string;
  readonly pinned: readonly string[];
  readonly catalog: readonly string[];
}

/** A family of the pins whose members the catalog marks with more than one route. */
export interface RouteDrift {
  readonly family: string;
  readonly routes: readonly string[];
}

/** The pins' families against a catalog: each side's strings less the other's, the families whose members the catalog orders otherwise, and, where the marks are routes, the families holding more than one. */
export interface CatalogDifference {
  readonly missing: readonly string[];
  readonly extra: readonly string[];
  readonly misordered: readonly OrderDrift[];
  readonly straddling: readonly RouteDrift[];
}

/**
 * The pins' families against a catalog's strings. Membership: each side less the other. Order: a family's members
 * the catalog lists must stand in the catalog's order (a missing member is membership drift, not order), since the
 * first member is the string the release tier builds. Route:
 * where the catalog's marks are routes (`routed`), one family holds one route, since a route is a request shape of
 * its own; the drift names the marks the family's members carry.
 */
export function catalogDifference(
  families: readonly Family[],
  reading: CatalogReading,
  routed: boolean,
): CatalogDifference {
  const catalog = reading.listed.map((entry) => entry.model);
  const markOf = new Map(reading.listed.map((entry) => [entry.model, entry.mark]));
  const pins = new Set(modelsOf(families));
  const listed = new Set(catalog);
  const misordered: OrderDrift[] = [];
  const straddling: RouteDrift[] = [];
  for (const family of families) {
    const ordered = intersection(catalog, family.members);
    const present = intersection(family.members, catalog);
    if (!isEqual(ordered, present)) {
      misordered.push({ family: family.name, pinned: family.members, catalog: ordered });
    }
    const marks = uniq(family.members.flatMap((model) => markOf.get(model) ?? []));
    if (routed && marks.length > 1) {
      straddling.push({ family: family.name, routes: marks });
    }
  }

  return {
    missing: [...pins.difference(listed)],
    extra: [...listed.difference(pins)],
    misordered,
    straddling,
  };
}

/**
 * The catalog `codex debug models --bundled` prints, parsed and held to the fields the rule reads.
 *
 * @throws {Error} the text is not JSON, or not a catalog of at least one entry with those fields
 */
export function codexCatalogOf(text: string): CodexCatalog {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new Error(`the catalog is not JSON: ${messageOf(error)}`);
  }
  if (!validateCodex(value)) {
    throw new Error(
      `the text is not a codex catalog: ${validateCodex.errors?.[0]?.message ?? "schema"}`,
    );
  }

  return value;
}

/** The strings codex's catalog lists, by its priority, each marked by its route; the hidden slugs left out under their visibility. */
export function codexStrings(catalog: CodexCatalog): CatalogReading {
  const [offered, hidden] = partition(catalog.models, (entry) => entry.visibility === CODEX_LISTED);
  const listed = offered
    .toSorted((a, b) => a.priority - b.priority)
    .map((entry) => ({
      model: entry.slug,
      mark: entry.use_responses_lite ? CODEX_LITE : CODEX_PLAIN,
    }));

  return {
    listed,
    leftOut: hidden.map((entry) => ({ model: entry.slug, mark: entry.visibility })),
  };
}

/**
 * The strings the source harnesses (`OPENCODE_SOURCES`) pin, each once, newest first (the union has no catalog
 * order of its own) and marked by the provider entry `wire` places it under: opencode's list is their union and
 * nothing else, `wire` the plug-in's own rule for a string.
 */
export function opencodeStrings(
  union: readonly string[],
  wire: (model: string) => string,
): CatalogReading {
  return {
    listed: newestFirst(uniq(union).map((model) => ({ model, mark: wire(model) }))),
    leftOut: [],
  };
}

/** A text a spelling rule may read: the binary it is, read when its turn comes. */
export interface SpellingSource {
  readonly name: string;
  read(): Promise<string>;
}

/**
 * The candidates of the first source that spells any, the sources read in order and lazily: an installed launcher
 * script reports the version and spells no id, so the fetched platform package behind it is read next; a binary
 * spelling none anywhere is a refusal, never an empty catalog.
 *
 * @throws {Error} no source spells a candidate
 */
export async function firstSpelling<Source extends SpellingSource>(
  spell: (text: string) => string[],
  sources: readonly Source[],
): Promise<{ readonly source: Source; readonly candidates: string[] }> {
  const spelled = await Effect.runPromise(
    Effect.findFirstFilter(sources, (source) =>
      Effect.map(
        Effect.promise(() => source.read()),
        (text) => {
          const candidates = spell(text);
          return candidates.length > 0
            ? Result.succeed({ source, candidates })
            : Result.fail(source.name);
        },
      ),
    ),
  );

  return Option.getOrThrowWith(
    spelled,
    () =>
      new Error(
        `${sources.map((source) => source.name).join(", ")} spell no model id; none is the harness's native binary`,
      ),
  );
}

/** The ids a Claude Code binary's text spells, each once, sorted: the candidates the binary is then asked about. */
export function claudeCandidates(text: string): string[] {
  return uniq(text.match(CLAUDE_ID) ?? []).toSorted();
}

/** The line a run's output carries about the id; `accepted` where it carries none and the run reached the endpoint; nothing where the run shows neither, or was cut at its bound before saying anything, which is no reading. */
export function claudeLineOf(run: ClaudeRun): ClaudeLine | undefined {
  const said = CLAUDE_SAYINGS.find((saying) => run.output.includes(saying.says))?.line;
  if (said !== undefined) return said;
  if (run.code === TIMED_OUT) return undefined;

  return CLAUDE_REFUSED.some((code) => run.output.includes(code)) ? "accepted" : undefined;
}

/**
 * The strings the binary accepts, newest first, each marked by its line; the unrecognized, retired, and remapped
 * ids left out under theirs.
 *
 * @throws {Error} a run said nothing of its id and never reached the endpoint, or was cut at its bound before
 *   saying anything, named: a silent run is no reading, not an acceptance
 */
export function claudeStrings(runs: readonly ClaudeRun[]): CatalogReading {
  const read: { readonly model: string; readonly mark: ClaudeLine }[] = [];
  const unread: string[] = [];
  for (const run of runs) {
    const mark = claudeLineOf(run);
    if (mark === undefined) unread.push(run.model);
    else read.push({ model: run.model, mark });
  }
  if (unread.length > 0) {
    throw new Error(
      `no reading under ${unread.join(", ")}: the run said nothing of the id and never reached the endpoint, or was cut at its bound first`,
    );
  }

  const [accepted, refused] = partition(read, (entry) => CLAUDE_ACCEPTED.has(entry.mark));

  return { listed: newestFirst(accepted), leftOut: refused };
}

/** The ids agy's labels name, each once, sorted: a label's model name lowercased with hyphens for the spaces, and, where the name carries a dot, the same with the dot hyphenated too, since agy spells one line's ids each way. */
export function agyLabelCandidates(text: string): string[] {
  const ids = (text.match(AGY_LABEL) ?? []).flatMap((name) => {
    const dotted = name.toLowerCase().replaceAll(" ", "-");

    return dotted.includes(".") ? [dotted, dotted.replaceAll(".", "-")] : [dotted];
  });

  return uniq(ids).toSorted();
}

/** The lines of an `agy models` listing, the id and the label tab-separated; any other line is agy's own talk. */
export function agyListing(output: string): AgyListed[] {
  return output
    .split("\n")
    .map((line) => line.split("\t"))
    .filter((parts): parts is [string, string] => parts.length === 2)
    .map(([id, label]) => ({ id, label }));
}

// Where a listed id goes: left out where no headless turn starts under it; listed under its label where agy gives
// one; a bare id listed as a default or left out as an unlabeled candidate, `bare` being which of the two it is.
function placeAgy(entry: AgyListed, bare: string, reading: OpenReading): void {
  const unstartable = AGY_UNSTARTABLE.get(entry.id);
  if (unstartable !== undefined) reading.leftOut.push({ model: entry.id, mark: unstartable });
  else if (entry.label !== entry.id) reading.listed.push({ model: entry.id, mark: entry.label });
  else if (bare === AGY_DEFAULT) reading.listed.push({ model: entry.id, mark: bare });
  else reading.leftOut.push({ model: entry.id, mark: bare });
}

/** A label the plug-in's table gives an id against the one the catalog printed for it. */
export interface LabelDrift {
  readonly id: string;
  readonly table: string;
  readonly catalog: string;
}

/**
 * The plug-in's label table against the catalog: every table row whose id the catalog lists must carry the label
 * the catalog printed (the table is the derive's input, the catalog its oracle); an id the catalog does not list
 * (an alias `agy models` never prints) is not judged.
 */
export function labelDrift(
  table: readonly { readonly id: string; readonly label: string }[],
  listed: readonly CatalogString[],
): LabelDrift[] {
  const catalog = new Map(listed.map((entry) => [entry.model, entry.mark]));

  return table.flatMap((row) => {
    const printed = catalog.get(row.id);

    return printed === undefined || printed === row.label
      ? []
      : [{ id: row.id, table: row.label, catalog: printed }];
  });
}

/**
 * agy's strings: the defaults (what `agy models` lists with no gateway list) first, newest first, then the labeled
 * candidates not among them, newest first; each id once, the defaults listing's entry winning. A default is listed
 * under its label, or under `default` when agy spells no label for it; a candidate is listed under its label, one
 * agy labels nowhere is left out as unlabeled; an entry agy adds beside the asked ids (one no candidate named) is
 * left out as its own; an id whose headless turn does not start (`AGY_UNSTARTABLE`) is left out with the reason.
 */
export function agyStrings(listings: AgyListings): CatalogReading {
  const candidates = new Set(listings.candidates);
  const ownIds = new Set(
    listings.named.filter((entry) => !candidates.has(entry.id)).map((entry) => entry.id),
  );
  const tagged = unionBy(
    listings.defaults.map((entry) => ({ entry, bare: AGY_DEFAULT })),
    listings.named.map((entry) => ({ entry, bare: "unlabeled" })),
    (item) => item.entry.id,
  );
  const [defaults, named] = partition(tagged, (item) => item.bare === AGY_DEFAULT);
  const readings = [defaults, named].map((group) => {
    const reading: OpenReading = { listed: [], leftOut: [] };
    for (const { entry, bare } of group) {
      if (ownIds.has(entry.id)) reading.leftOut.push({ model: entry.id, mark: "agy's own entry" });
      else placeAgy(entry, bare, reading);
    }

    return reading;
  });

  return {
    listed: readings.flatMap((reading) => newestFirst(reading.listed)),
    leftOut: readings.flatMap((reading) => reading.leftOut),
  };
}
