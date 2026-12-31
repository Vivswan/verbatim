// The promise GAPS.md's intro makes: every kind a built profile reports has a row, "- `kind` ...", under that
// harness's `## <name>` heading, in the `### <list>` the profile reports it in. A kind with no such row is a verdict
// that fails. A settled `atif-fields` gap names the paths the build dropped from a suite member, and the harness's
// `atif-fields` row must name each among the bullets that say what the store refuses, one way each: a field by
// its key in a code span inside a clause whose head names the field's record ("on a step:"), a record dropped whole
// by a clause saying its kind and "whole" ("every trajectory record but the root, whole"); prose never counts. A
// path the row does not name is a failure of the row. The rows are read by the parser both tiers share,
// tests/helpers/repo/gaps_rows.ts.
import { uniq } from "es-toolkit";
import { fieldKeys, isFieldPath } from "../../../src/harnesses/contract/walk/paths.ts";
import { MEMBER_LABELS } from "../../../src/profile/build/build.ts";
import {
  type Profile,
  printUnstableRow,
  type UnstableRow,
  type UnverifiedGap,
} from "../../../src/profile/store/records.ts";
import { gapsPagePath, LISTS, rowKindsUnder, SPAN, SPAN_MARK } from "./gaps_rows.ts";
import { type Verdict, verdict } from "./verdict.ts";

// The kind the build settles a member's dropped paths under, and its note: the member under its kind's label, then
// the paths, one at least.
const ATIF_FIELDS = "atif-fields";
const NOTE = new RegExp(
  `^(?:${Object.values(MEMBER_LABELS).join("|")}) (?<member>\\S+): (?<paths>.+)$`,
  "s",
);
const PATH_SEPARATOR = ", ";
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
const CLAUSE = /[;:]/;
const WHOLE = /\bwhole\b/i;
const POSSESSIVE = /\b([A-Za-z]+)'s\b/g;
const OPENING = /(?<=^|; |\band )on (?:a|an|the) /g;

// The record a bare header field sits on.
const ROOT_RECORD = "trajectories";

// What a bullet's opening ("on a step:") or its prose calls the record a key holds; a content element is a part, or
// a marker when it names a call. The prose singularizes every list, where the dotted spelling (RECORD_KINDS, beside
// the parser) keeps `environments` and `extensions` as keys, so the two are read apart.
const RECORD_WORDS: Readonly<Record<string, readonly string[]>> = {
  trajectories: ["trajectory", "trajectory record"],
  steps: ["step"],
  content: ["part", "marker"],
  output: ["output", "part"],
  actions: ["action", "call"],
  extensions: ["extension", "extension record"],
  sessions: ["session", "session record"],
  agent: ["agent"],
  model: ["model"],
  metrics: ["metrics"],
  compaction: ["compaction"],
  error: ["error"],
  environments: ["environment"],
  meta: ["document", "header"],
};

// Every word a bullet's opening may name a record by.
const KIND_WORDS = Object.values(RECORD_WORDS).flat();

/** One clause of a bullet: its text, and its head, up to its first backticked name, which names its record. */
interface Clause {
  readonly head: string;
  readonly text: string;
}

/**
 * How a path reads in a row: the key of what it drops, the words a failure names it by, the key and the words of
 * the record it sits on (which scope it to the clauses about that record), the words of the records above that
 * one (which a possessive opening, "on a step's model:", names), and, for a record dropped whole (a path ending in
 * an index), what the rows call one of its list.
 */
interface FieldNames {
  readonly key: string;
  readonly words: string;
  readonly holder: string;
  readonly record: readonly string[];
  readonly above: readonly string[];
  readonly kinds?: readonly string[];
}

// What a row says, as a verdict quotes it: a gap's note, an unstable row's place and excerpt.
function noteOf(gap: UnverifiedGap | UnstableRow): string {
  return "note" in gap ? gap.note : printUnstableRow(gap);
}

/** One verdict per kind the profile reports in each list: ok when the harness's page has its row under that list. */
export function gapKindVerdicts(profile: Profile, markdown: string): Verdict[] {
  const { name } = profile.harness;
  const kinds = rowKindsUnder(markdown, name);
  if (kinds === undefined) {
    return [verdict(`${gapsPagePath(name)} has a ## ${name} section`, `no "## ${name}" heading`)];
  }

  return LISTS.flatMap((list) => {
    const rows = kinds.get(list) ?? new Set<string>();
    const noteByKind = new Map<string, string>();
    for (const gap of profile.gaps[list]) noteByKind.getOrInsert(gap.kind, noteOf(gap));

    return [...noteByKind].map(([kind, note]) =>
      verdict(
        `${gapsPagePath(name)} ${list}: a row for \`${kind}\``,
        rows.has(kind)
          ? undefined
          : `the profile reports the ${list} kind ${kind} (${note}); no row under ## ${name}, ### ${list} starts with it`,
      ),
    );
  });
}

// The paths a note lists, joined by ", ", which a quoted key may spell itself: each path is the shortest run of
// pieces the grammar accepts.
function pathsOf(listed: string): string[] {
  const paths: string[] = [];
  let pending = "";
  for (const piece of listed.split(PATH_SEPARATOR)) {
    pending = pending === "" ? piece : `${pending}${PATH_SEPARATOR}${piece}`;
    if (!isFieldPath(pending)) continue;

    paths.push(pending);
    pending = "";
  }

  if (pending !== "") {
    throw new Error(`no path in the grammar closes the settled note ${JSON.stringify(listed)}`);
  }

  return paths;
}

// A path drops its last identifier's field, or, ending in an index, a record of that list whole; the record a
// field sits on is the nearest identifier before it the rows call a record (`source.uri` sits on a part), the
// trajectory record for a bare header field; a quoted key after the identifier is an entry of it.
function namesOf(path: string): FieldNames {
  const keys = fieldKeys(path);
  const identifiers = keys.filter(
    (key): key is string => typeof key === "string" && IDENTIFIER.test(key),
  );
  const key = identifiers.at(-1) ?? path;
  const whole = typeof keys.at(-1) === "number";
  const records = identifiers
    .slice(0, whole ? undefined : -1)
    .filter((name) => name in RECORD_WORDS);
  const holder = records.at(-1) ?? ROOT_RECORD;
  const record = RECORD_WORDS[holder] ?? [holder];
  const above = [ROOT_RECORD, ...records.slice(0, -1)].flatMap((name) => RECORD_WORDS[name] ?? []);
  if (!whole) return { key, words: key.replaceAll("_", " "), holder, record, above };

  return { key, words: `a ${record[0]} whole`, holder, record, above, kinds: record };
}

function word(text: string): RegExp {
  return new RegExp(`\\b${RegExp.escape(text)}\\b(?!')`, "i");
}

// A bullet's clauses: one opens at the bullet's start, and one at each "on a ..." phrase standing at the start,
// after a semicolon, or after "and" ("on a step: ...; on a compaction step: ...", "on a step, ..., and on a
// compaction, ..."), found with the code spans masked so a key spells no opening; a clause's head runs to its
// first code span, so it carries the record words alone, and a head naming no record is about no record in
// particular.
function clausesOf(bullet: string): Clause[] {
  const masked = bullet.replace(SPAN, (span) => " ".repeat(span.length));
  const starts = uniq([0, ...[...masked.matchAll(OPENING)].map((match) => match.index)]);

  return starts.flatMap((start, index) => {
    const text = bullet.slice(start, starts[index + 1]);
    const tick = text.indexOf(SPAN_MARK);

    return text.trim() === "" ? [] : [{ head: tick === -1 ? text : text.slice(0, tick), text }];
  });
}

function opens(clause: Clause): boolean {
  return KIND_WORDS.some((kind) => word(kind).test(clause.head));
}

// Whether a clause's head names the path's record. A possessive record ("on a step's model:") names the record
// under that one, so the possessor must sit above the path's record (a person's step is a step); a head naming an
// output ("on an output part:") is about a call's output, not a step's content, though both are parts.
function names(head: string, field: FieldNames): boolean {
  const output = field.holder === "content" && word("output").test(head);
  const owners = [...head.matchAll(POSSESSIVE)]
    .map((match) => match[1] ?? "")
    .filter((owner) => KIND_WORDS.some((kind) => word(kind).test(owner)));
  const nested = owners.every((owner) => field.above.some((kind) => word(kind).test(owner)));

  return !output && nested && field.record.some((kind) => word(kind).test(head));
}

// A record dropped whole is said so: its kind and "whole" in one clause of the prose, between the bullet's colons
// and semicolons, or the kind in any clause once the opening itself says whole ("whole: a step ...").
function saysWhole(prose: string, kinds: readonly string[]): boolean {
  const [opening = "", ...rest] = prose.split(CLAUSE);
  const clauses = WHOLE.test(opening)
    ? [opening, ...rest.map((clause) => `${clause} whole`)]
    : [opening, ...rest];

  return clauses.some(
    (clause) => WHOLE.test(clause) && kinds.some((kind) => word(kind).test(clause)),
  );
}

/**
 * Whether the bullets, their code spans marked as the parser hands them over, name what the path drops, clause by
 * clause. A field: its key in a code span, bare or as the last segment of a scoped key (`source.uri`), inside a
 * clause whose head names the field's record. A record
 * dropped whole: a clause saying the record's kind and "whole" together, about that record or about no record in
 * particular. Prose names nothing.
 */
export function bulletsName(bullets: readonly string[], path: string): boolean {
  const field = namesOf(path);
  const clauses = bullets.flatMap(clausesOf);
  if (field.kinds !== undefined) {
    const kinds = field.kinds;

    return clauses.some(
      (clause) =>
        (!opens(clause) || names(clause.head, field)) &&
        saysWhole(clause.text.replace(SPAN, " "), kinds),
    );
  }

  const named = new RegExp(`(?:^|\\.)${RegExp.escape(field.key)}$`);

  return clauses.some(
    (clause) =>
      opens(clause) &&
      names(clause.head, field) &&
      [...clause.text.matchAll(SPAN)].some((match) => named.test(match[1] ?? "")),
  );
}

/**
 * One verdict per settled `atif-fields` gap, a member each: ok when `refused`, the bullets of the harness's
 * `atif-fields` row that say what the store refuses, name every path; a failure names each path they do not, with
 * the words the row would say it in.
 *
 * @throws {Error} a note is not the build's `writer <member>: <paths>`
 */
export function settledFieldVerdicts(profile: Profile, refused: readonly string[]): Verdict[] {
  const { name } = profile.harness;

  return profile.gaps.settled
    .filter((gap) => gap.kind === ATIF_FIELDS)
    .map((gap) => {
      const match = NOTE.exec(gap.note);
      if (match?.groups === undefined) {
        throw new Error(
          `a settled ${ATIF_FIELDS} note is not the build's: ${JSON.stringify(gap.note)}`,
        );
      }

      const { member = "", paths = "" } = match.groups;
      const unlisted = pathsOf(paths).filter((path) => !bulletsName(refused, path));
      const words = uniq(unlisted.map((path) => namesOf(path).words)).join(", ");

      return verdict(
        `${gapsPagePath(name)} ${ATIF_FIELDS}: the row lists what settled for ${member}`,
        unlisted.length === 0
          ? undefined
          : `the profile settled ${unlisted.join(", ")} for ${member}; no refused bullet of the ${ATIF_FIELDS} row under ## ${name} names ${words}`,
      );
    });
}
