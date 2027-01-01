// The rule behind each pinned harness's model strings, read off its own catalog at the pin and never an endpoint:
// what tests/e2e/release/pins.json lists per harness is what these rules keep. Each harness's catalog is its own
// kind of thing (the catalog codex prints, the line Claude Code prints at start under an id, the label agy prints
// beside a gateway id; opencode's list is the union of the other three, the repository owner's rule), so
// each has its own rule here, and scripts/pins_catalog.ts does the reading around it; the harness's GAPS
// model-catalog row says the rule in words. Where a catalog orders nothing, the strings go newest version first by
// the id's version number, ties by name.

import { Effect, Option, Result } from "effect";
import { intersection, isEqual, orderBy, partition, unionBy, uniq, uniqBy } from "es-toolkit";
import type { Listings } from "../../../src/harnesses/antigravity/launch/catalog.ts";
import type { CodexCatalog } from "../../../src/harnesses/codex/launch/catalog.ts";
import { OWN_PROVIDER } from "../../../src/harnesses/opencode/harness/provider.ts";
import type { ModelLabel } from "../../../src/profile/store/records.ts";
import { messageOf } from "../../../src/shared/error.ts";

import { type Family, modelsOf } from "./pins.ts";

// Codex's catalog (src/harnesses/codex/launch/catalog.ts reads it): the visibility of an entry the picker offers, and
// the two routes a string's family is.
const CODEX_LISTED = "list";
const CODEX_LITE = "lite";
const CODEX_PLAIN = "plain";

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

// agy's listing (the plug-in's launch/catalog.ts reads it): the mark of a default agy gives no label, and the default
// whose headless turn does not start at 1.6.6 (the first user turn of a fresh conversation exits 3), which no build
// can place.
/** The mark of a default agy lists with no label of its own. */
const AGY_DEFAULT = "default";
const AGY_UNSTARTABLE: ReadonlyMap<string, string> = new Map([
  [
    "gemini-3-flash-preview",
    "no headless turn: the first user turn of a fresh conversation exits 3",
  ],
]);

// An id's version: its first run of digits, with one or two more after a dot or a hyphen as the minor; a date
// after the version (eight digits) is no minor, so a dated id sorts with its undated one, after it by name.
const VERSION = /(\d+)(?:[.-](\d{1,2})(?!\d))?/;

/**
 * The harnesses whose lists opencode's is the union of, and nothing else, each with the provider entry its strings
 * run under: the repository owner's rule (an openai string over Responses, an anthropic one over Messages, a google
 * one under the gateway's `github-copilot` entry, which serves the four gemini ids its row lists over Chat and the
 * rest over Responses; GAPS `model-catalog`).
 */
export const OPENCODE_SOURCES: Readonly<Record<string, string>> = {
  "claude-code": OWN_PROVIDER,
  codex: "openai",
  antigravity: "github-copilot",
};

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

/** What Claude Code said at start under an id: nothing, or its one line about the id. */
type ClaudeLine = "accepted" | "retiring" | "retired" | "remapped" | "unrecognized";

/** One offline run of the binary under a string: its exit code (`-1` where its bound cut it) and everything it printed. */
export interface ClaudeRun {
  readonly model: string;
  readonly code: number;
  readonly output: string;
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
interface OrderDrift {
  readonly family: string;
  readonly pinned: readonly string[];
  readonly catalog: readonly string[];
}

/** A family of the pins whose listed members the catalog marks otherwise than the rule allows: with more than one mark, or, where the family's route is known, with a mark that is not it. */
interface RouteDrift {
  readonly family: string;
  readonly route?: string;
  readonly marks: readonly string[];
}

/** A family with no twin: the one under `under` (the launcher's own route where undefined) with the same members is missing. */
interface PairDrift {
  readonly family: string;
  readonly under: string | undefined;
}

/**
 * How a catalog's marks hold the pins' families: not at all (`free`: the line Claude Code prints, agy's label); one
 * mark per family (`one`: codex's `lite` and `plain`, each a request shape of its own) with every family spelled
 * twice, bare and under the `paired` provider, with the same members (the rule that runs codex's strings under both
 * routes); or the route a family runs under (`route`, by `routeOf`: opencode's provider entry and the dialect it
 * serves the family over), which each listed member's mark must be.
 */
export type MarkRule =
  | { readonly kind: "free" }
  | { readonly kind: "one"; readonly paired: string }
  | { readonly kind: "route"; readonly routeOf: (family: Family) => string };

/** The pins' families against a catalog: each side's strings less the other's, the families whose members the catalog orders otherwise, the families whose members' marks break the mark rule, and the families without their twin. */
export interface CatalogDifference {
  readonly missing: readonly string[];
  readonly extra: readonly string[];
  readonly misordered: readonly OrderDrift[];
  readonly misrouted: readonly RouteDrift[];
  readonly unpaired: readonly PairDrift[];
}

// The families without a twin under the pair rule: a bare family's twin stands under `paired` with the same
// members, a family under `paired` has a bare one (the pins reader holds every family's provider to the plug-in's
// declarations before this reads them).
function pairDrift(families: readonly Family[], rule: MarkRule): PairDrift[] {
  if (rule.kind !== "one") return [];

  const { paired } = rule;
  return families.flatMap((family) => {
    const under = family.provider === undefined ? paired : undefined;
    const twin = families.some(
      (other) => other.provider === under && isEqual(other.members, family.members),
    );

    return twin ? [] : [{ family: family.name, under }];
  });
}

// A family's listed members' marks against the rule: the drift, or none.
function routeDrift(
  family: Family,
  marks: readonly string[],
  rule: MarkRule,
): RouteDrift | undefined {
  switch (rule.kind) {
    case "free":
      return undefined;
    case "one":
      return marks.length > 1 ? { family: family.name, marks } : undefined;
    case "route": {
      const route = rule.routeOf(family);

      return marks.length > 0 && !isEqual(marks, [route])
        ? { family: family.name, route, marks }
        : undefined;
    }
  }
}

/**
 * The pins' families against a catalog's strings. Membership: each side less the other. Order: a family's members
 * the catalog lists must stand in the catalog's order (a missing member is membership drift, not order), since the
 * first member is the string the release tier builds. Route: the family's listed members' marks under the mark
 * `rule`, one per family or the family's own route; a family with no member listed is membership drift alone.
 */
export function catalogDifference(
  families: readonly Family[],
  reading: CatalogReading,
  rule: MarkRule,
): CatalogDifference {
  const catalog = reading.listed.map((entry) => entry.model);
  const markOf = new Map(reading.listed.map((entry) => [entry.model, entry.mark]));
  const pins = new Set(modelsOf(families));
  const listed = new Set(catalog);
  const misordered: OrderDrift[] = [];
  const misrouted: RouteDrift[] = [];
  for (const family of families) {
    const ordered = intersection(catalog, family.members);
    const present = intersection(family.members, catalog);
    if (!isEqual(ordered, present)) {
      misordered.push({ family: family.name, pinned: family.members, catalog: ordered });
    }
    const marks = uniq(family.members.flatMap((model) => markOf.get(model) ?? []));
    const drift = routeDrift(family, marks, rule);
    if (drift !== undefined) misrouted.push(drift);
  }

  return {
    missing: [...pins.difference(listed)],
    extra: [...listed.difference(pins)],
    misordered,
    misrouted,
    unpaired: pairDrift(families, rule),
  };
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
 * The strings the source harnesses pin, each once (the first source's where two pin one), newest first (the union has
 * no catalog order of its own), each marked with the provider entry its source's strings run under and the dialect
 * that entry serves the string over (`dialect`, the plug-in's own reading): opencode's list is their union and
 * nothing else, and one family is one entry and one dialect.
 */
export function opencodeStrings(
  sources: readonly (readonly [entry: string, models: readonly string[]])[],
  dialect: (model: string, entry: string) => string,
): CatalogReading {
  const marked = sources.flatMap(([entry, models]) =>
    models.map((model): CatalogString => ({ model, mark: `${entry} ${dialect(model, entry)}` })),
  );

  return { listed: newestFirst(uniqBy(marked, (entry) => entry.model)), leftOut: [] };
}

/** A text a spelling rule may read: the binary it is, read when its turn comes. */
export interface SpellingSource {
  readonly name: string;
  read(): Promise<string>;
}

// The spelling of one source's text, a refusal it raises named by the source: an installed binary and the fetched
// package behind it lacking the same start line would otherwise refuse alike.
function candidatesOf(spell: (text: string) => string[], name: string, text: string): string[] {
  try {
    return spell(text);
  } catch (cause) {
    throw new Error(`${name}: ${messageOf(cause)}`, { cause });
  }
}

/**
 * The candidates of the first source that spells any, the sources read in order and lazily: an installed launcher
 * script reports the version and spells no id, so the fetched platform package behind it is read next; a binary
 * spelling none anywhere is a refusal, never an empty catalog.
 *
 * @throws {Error} no source spells a candidate, or the spelling refuses a source's text, that source named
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
          const candidates = candidatesOf(spell, source.name, text);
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

/**
 * The ids a Claude Code binary's text spells, each once, sorted: the candidates the binary is then asked about. A
 * text spelling any must carry each of the four start lines the runs are sorted by, else the reading refuses
 * naming the first missing: a binary whose wording moved would otherwise list an unrecognized, retired or remapped
 * id as accepted, its run showing no line the reader knows (GAPS `model-catalog`). A text spelling none (a launcher
 * script) is passed over.
 *
 * @throws {Error} the text spells an id and lacks a start line the reader sorts by
 */
export function claudeCandidates(text: string): string[] {
  const candidates = uniq(text.match(CLAUDE_ID) ?? []).toSorted();
  const missing = CLAUDE_SAYINGS.find((saying) => !text.includes(saying.says));
  if (candidates.length > 0 && missing !== undefined) {
    throw new Error(
      `the text spells ${candidates.join(", ")} and lacks the start line "${missing.says}", which sorts ${missing.line} ids; the reader's lines stand in 2.1.358's text`,
    );
  }

  return candidates;
}

/** The line a run's output carries about the id; `accepted` where it carries none and the run reached the endpoint; nothing where the run shows neither, or was cut at its bound before saying anything, which is no reading. */
function claudeLineOf(run: ClaudeRun): ClaudeLine | undefined {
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

// Where a listed id goes: left out where no headless turn starts under it; listed under its label where agy gives
// one; a bare id listed as a default or left out as an unlabeled candidate, `bare` being which of the two it is.
function placeAgy(entry: ModelLabel, bare: string, reading: OpenReading): void {
  const unstartable = AGY_UNSTARTABLE.get(entry.id);
  if (unstartable !== undefined) reading.leftOut.push({ model: entry.id, mark: unstartable });
  else if (entry.label !== entry.id) reading.listed.push({ model: entry.id, mark: entry.label });
  else if (bare === AGY_DEFAULT) reading.listed.push({ model: entry.id, mark: bare });
  else reading.leftOut.push({ model: entry.id, mark: bare });
}

/**
 * agy's strings: the defaults (what `agy models` lists with no gateway list) first, newest first, then the labeled
 * candidates not among them, newest first; each id once, the defaults listing's entry winning. A default is listed
 * under its label, or under `default` when agy spells no label for it; a candidate is listed under its label, one
 * agy labels nowhere is left out as unlabeled; an entry agy adds beside the asked ids (one no candidate named) is
 * left out as its own; an id whose headless turn does not start (`AGY_UNSTARTABLE`) is left out with the reason.
 */
export function agyStrings(listings: Listings): CatalogReading {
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
