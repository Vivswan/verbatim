// The slot rules: the values a request varies by, each with one rule that names its value from where a request is
// made, the shared rule's or the plug-in's own where the harness reads the value another way. The probe finds a value in the live request where the plug-in says the harness prints it, by bounded exact
// match of its spelling right after the text that precedes it, or in the wire leaf named, and marks it; the same
// rule fills the mark at request time, so the derived-vs-live diff is taken after the rule has spoken. A spelling
// of a name slot's value outside every declared site is left as text and listed, never marked: a model string equal
// to a tag name marked away would lose the derive its boundary. The prose a plug-in declares as the harness's own
// (a listing of model ids) is left as text and not listed.
import { realpathSync } from "node:fs";
import { platform, release, type, version } from "node:os";
import { basename, relative } from "node:path";
import { mapValues, sortBy, uniq, uniqBy } from "es-toolkit";
import { memoize } from "es-toolkit/compat";
import { lastValue } from "../../git/config.ts";
import {
  configuredRepository,
  gitOnPath,
  mainWorkTreeOf,
  type Repository,
  repositoryAt,
} from "../../git/repository.ts";
import type { Harness as Plugin, SlotProse } from "../../harnesses/contract/harness/harness.ts";
import {
  claimedPath,
  type SlotInputs,
  type SlotValueRule,
} from "../../harnesses/contract/records/records.ts";
import type { Span } from "../../request/records.ts";
import { isDirectorySync, within } from "../../shared/fs.ts";
import {
  type JsonKeys,
  type JsonObject,
  type JsonValue,
  mapStrings,
  ownValue,
  stringLeaves,
} from "../../shared/json.ts";
import type { OpsFill } from "../settings/read/reader.ts";
import {
  type LiveRequest,
  memberNameOf,
  type Profile,
  type ProfileFields,
  type Prompt,
  type RequestKeys,
  type RequestSessions,
  type SlotName,
  type SlotSite,
  type SlotSites,
  type TurnValues,
  UNDECLARED_SITE_KIND,
  type UndeclaredSiteGap,
  type WireLeaf,
  wireKey,
  wireLeafPathOf,
} from "../store/records.ts";
import { pathOf } from "./diff.ts";
import {
  freshMatches,
  leafMatcher,
  leafPattern,
  occurrences,
  sessionPlacements,
} from "./unstable.ts";

/** The shared rule of every slot; the record's key type holds it complete, and its key order is the slots' order. */
export const SLOT_RULES: SlotRules = {
  cwd: {
    kind: "path",
    note: "the workspace path the session claims",
    value: (inputs) => inputs.workspace,
  },
  home: { kind: "path", note: "the harness home path", value: (inputs) => inputs.home },
  model: {
    kind: "name",
    note: "the model id the harness asks for",
    value: (inputs) => inputs.model,
  },
  date: {
    kind: "name",
    note: "the day as YYYY-MM-DD, the live call's instant in the zone the harness ran in",
    value: (inputs) => inputs.date,
  },
  os: { kind: "name", note: "the platform name node reports", value: () => platform() },
  "os-version": {
    kind: "name",
    note: "the kernel name and release node reports, as uname -sr; on Windows its version and release",
    value: () => (platform() === "win32" ? `${version()} ${release()}` : `${type()} ${release()}`),
  },
  shell: {
    kind: "word",
    note: "the login shell's name, from SHELL in the environment the harness starts from",
    remedy: "set SHELL to the login shell's path",
    value: (inputs) => {
      const shell = inputs.env.SHELL;
      return shell === undefined || shell === "" ? undefined : basename(shell);
    },
  },
  git: {
    kind: "word",
    note: "whether git sees a work tree at the workspace's files, as true or false, read from the files as git's discovery reads them, where a git stands on PATH",
    // What git answers is what the harness prints: git.ts repo.discover runs `git rev-parse` beside the nearest
    // `.git`, which the in-process reading answers as that git would (src/git/repository.ts). The caller's git
    // variables play no part, as under the fence; a GIT_DIR would answer for another repository. A host with no
    // git on the harness's PATH has no value: the fenced harness asks the image's own git, so a guessed `false`
    // would be a wrong request; a missing tree has none either.
    value: (inputs) => {
      if (!gitOnPath(inputs.env.PATH) || !isDirectorySync(inputs.tree)) return undefined;

      return String(repositoryOf(inputs) !== undefined);
    },
  },
  "git-user": {
    kind: "name",
    note: "the user's name git's configuration names for the workspace's repository, trimmed; none where it is unset or empty, or outside a repository",
    // The harness prints `git config user.name` in its git status reminder: the user-level files under the user
    // home (which the fence lays from the caller's), then the repository's own, the last word winning; trimmed on
    // both sides, an empty name being none (its GAPS git-status row).
    value: (inputs) => {
      if (!gitOnPath(inputs.env.PATH)) return undefined;

      // The shared reader judges a conditional include where the harness's git sees the tree, as the status
      // reading does; a configuration it refuses leaves the name unread here, and the status refuses by it.
      const read = configuredRepository(inputs);
      if (read.kind !== "read") return undefined;

      const name = (lastValue(read.configuration.entries, "user.name") ?? "").trim();

      return name === "" ? undefined : name;
    },
  },
  worktree: {
    kind: "word",
    note: "whether the workspace's files sit in a linked git worktree, as true or false",
    // A harness that prints lines for a worktree rather than the word declares no such slot and its derive reads
    // the value alone (one stored its flag so under a worktree's subdirectory, not under its main checkout or
    // outside a repository): git's own directory for the tree apart from the repository's common one.
    value: (inputs) => {
      const repository = repositoryOf(inputs);

      return String(repository !== undefined && repository.own !== repository.common);
    },
  },
  project: {
    kind: "path",
    note: "the project root the workspace sits in: its repository's main checkout, else the workspace itself",
    // The harness that keys its auto-memory directory by this root measured it (its GAPS `project` row).
    value: projectOf,
  },
  "token-budget": {
    kind: "name",
    note: "the context budget the harness reports, in tokens",
    value: (inputs) => (inputs.tokenBudget === undefined ? undefined : String(inputs.tokenBudget)),
  },
  timezone: {
    kind: "name",
    note: "the IANA zone name the runtime resolves, from TZ or the system",
    value: processZone,
  },
  temp: {
    kind: "path",
    note: "the harness's temp directory: the sandbox's own in a fenced run, the OS temp directory as given for a derived request",
    value: (inputs) => inputs.temp,
  },
};

// The slot names in rule order, from the one record that cannot miss one.
const SLOT_NAMES = Object.keys(SLOT_RULES) as readonly SlotName[];
// A sample value for git and the shell, the two slots a host can leave without a value where a harness prints
// them, to ask a harness's sites whether it prints the slot at all; the token budget's absence is the harness's own.
const SAMPLE_VALUES: readonly (readonly [SlotName, string])[] = [
  ["git", "false"],
  ["shell", "sh"],
];
// One reading of the tree's repository per inputs record, which slotValues hands every rule, so the git, worktree
// and project rules share it (the git-user rule reads through the shared placement reader, which discovers anew);
// the record's identity is the key, held weakly.
const repositoryOf = memoize(readRepository);
repositoryOf.cache = new WeakMap();
const WORD = /[A-Za-z0-9_]/;
// Every profile field is one of two kinds: measured off the live harness, so the probe marks it and a request
// fills it, or identity, carried as it is. A field added to the contract fails to compile until it is classified.
const FIELD_KINDS = {
  harness: "identity",
  model: "identity",
  provider: "identity",
  binary: "identity",
  os: "identity",
  built_at: "identity",
  probe_digest: "identity",
  rules_digest: "identity",
  fence: "identity",
  prompt: "measured",
  tools: "measured",
  wrapping: "measured",
  request: "measured",
  exemplars: "identity",
  side_calls: "identity",
  model_labels: "identity",
  unstable_leaves: "identity",
  owned_leaves: "identity",
  sessions: "identity",
  // Measured by its own stage after the draft is marked, which marks its readings itself; a derive fills the ops
  // a user's file applies through `fillSettings`.
  settings: "identity",
} as const satisfies Record<keyof ProfileFields, "measured" | "identity">;
const MEASURED_KEYS = Object.keys(FIELD_KINDS).filter(
  (key) => FIELD_KINDS[key as keyof ProfileFields] === "measured",
) as MeasuredKey[];
const sameText = (_name: SlotName, value: string): SlotSites => [{ before: "", text: value }];
// A marker: the slot's name in braces, with the spelling's form after a colon where the site has one.
const MARKER = new RegExp(`\\{(${SLOT_NAMES.join("|")})(?::([a-z][a-z-]*))?\\}`, "g");
// How much of a leaf's text an undeclared-site row keeps on either side of the spelling.
const EXCERPT_AROUND = 20;
// Where the digest's path samples sit: a root already resolved on this platform, so a plug-in that resolves a path
// spells the same site from any directory (a POSIX root takes the current drive on Windows; a UNC root has none).
const DIGEST_ROOT = platform() === "win32" ? "\\\\digest\\share\\" : "/digest/";
// The value each declared slot's sites are spelled for in the digest: fixed, and valid under every plug-in's parser.
const DIGEST_VALUES: Readonly<Record<SlotName, string>> = {
  cwd: `${DIGEST_ROOT}workspace`,
  home: `${DIGEST_ROOT}home`,
  model: "digest-model",
  date: "2000-01-01",
  os: "linux",
  "os-version": "Linux 1.0.0",
  shell: "sh",
  temp: `${DIGEST_ROOT}temp`,
  git: "true",
  "git-user": "Digest User",
  worktree: "false",
  project: `${DIGEST_ROOT}project`,
  "token-budget": "1",
  timezone: "UTC",
};
/** The values of a live request no call drew: nothing read and nothing pinned, as a body the build leaves empty is marked under. */
export const UNPRINTED: TurnValues = { read: {}, pinned: {} };

/**
 * What a slot's value is like, which decides where a plug-in may declare it and what a spelling outside its sites
 * means.
 *
 *   path  a workspace or home path, the sandbox's own at build time -> printed wherever it is referred to, so a bare site stands
 *   name  a string only the slot spells (a model id, a date, a zone) -> declared sites alone; a spelling elsewhere is listed
 *   word  a word prose spells too (a git state, a shell's name)      -> declared sites alone; a spelling elsewhere is prose
 */
type SlotKind = "path" | "name" | "word";

/** One rule: what the slot's value is like, what the slot stands for, and its value for a given request. */
export interface SlotRule extends SlotValueRule {
  readonly kind: SlotKind;
}

/** The rule of every slot, the shared one or a plug-in's own: what `slotValues` reads. */
export type SlotRules = Readonly<Record<SlotName, SlotRule>>;

/** The value of each slot a request has one for. */
export type SlotValues = Readonly<Partial<Record<SlotName, string>>>;

/**
 * Where and how a harness prints a slot's value, every spelling, or none for one it never prints: a plug-in's
 * declaration through `rendererOf`. The functions here default to the value itself anywhere, which a test of the
 * marking alone passes; a build always marks through a plug-in's renderer.
 */
export type SlotRenderer = (name: SlotName, value: string) => readonly SlotSite[];

/** What a plug-in says of the slots: the ones its requests carry, how it spells each, its own reading of one, and the prose of its own a value stands in; the renderer, the rules, the census, and the digest read it. */
export type SlotDeclaration = Pick<Plugin, "slots" | "slotSite" | "slotRules" | "slotProse">;

/** The placement a project root is read for: the roots the claim is named through, and the environment git is found in. */
export type ProjectInputs = Pick<SlotInputs, "workspace" | "tree" | "home" | "userHome" | "env">;

/** The slot rules as a profile's probe digest covers them: every rule's name, kind, and note in order, each declared slot's sites for a fixed value, and each slot's prose patterns as spelled. */
export interface SlotIdentity {
  readonly rules: readonly {
    readonly name: SlotName;
    readonly kind: SlotKind;
    readonly note: string;
  }[];
  readonly declared: readonly { readonly name: SlotName; readonly sites: SlotSites }[];
  readonly prose: readonly { readonly name: SlotName; readonly patterns: readonly string[] }[];
}

/** How a plug-in spells a declared slot: its `slotSite`. */
type Spelling = SlotDeclaration["slotSite"];

/** A declaration read once: the declared names as a set, the spelling of a declared slot, and the prose of each slot. */
interface Declaration {
  readonly declared: ReadonlySet<SlotName>;
  readonly spell: Spelling;
  readonly prose: SlotProse;
}

/** A site to search a text for, with its slot and, where it names a wire leaf, the test of a leaf's path. */
interface PlacedSite {
  readonly name: SlotName;
  readonly site: SlotSite;
  readonly inLeaf: ((path: string) => boolean) | undefined;
}

/** A prompt with its slot values marked: what the probe records before the two-run diff adds the unstable spans. */
export type MarkedPrompt = Pick<Prompt, "text" | "slots">;

/** The keys the classification marks as measured. */
type MeasuredKey = {
  [K in keyof typeof FIELD_KINDS]: (typeof FIELD_KINDS)[K] extends "measured" ? K : never;
}[keyof typeof FIELD_KINDS];

/** The fields of a profile the probe measured and a request fills, as the classification names them. */
export type MeasuredFields = Pick<ProfileFields, MeasuredKey>;

/** The measured fields as the text the harness sent: the prompt's text alone of the prompt, whose slot list and spans are the build's own. */
type MeasuredText = Omit<MeasuredFields, "prompt"> & { readonly prompt: Pick<Prompt, "text"> };

/**
 * The text a build measured as its own placement or the harness's variation, which the census does not read: the
 * prompt's unstable spans, the wire leaves (patterns, an index as `*`) the two runs disagreed in, and the session
 * each live body continued, which the build masked where it measured the bodies. A spelling inside such text is
 * variation standing where a value stands for one run (a stamp's minutes spelling a model string), no site.
 */
export interface Varying {
  readonly prompt: readonly Span[];
  readonly leaves: readonly string[];
  readonly sessions: RequestSessions;
}

/**
 * The slot values each measured field was marked with: the first call's for the prompt, the tools, and the
 * wrapping, and what each live body printed its slots under (`TurnValues`), the last user call's for the turn body
 * and the compacting suite's own for the compaction body, each under its placement and the days of its call.
 */
export interface MarkingValues {
  readonly prompt: SlotValues;
  readonly turn: TurnValues;
  readonly compact: TurnValues;
  readonly process: TurnValues;
  /** Each plug-in member's live request's own, by the member's name (`Harness.suite`). */
  readonly members: Readonly<Record<string, TurnValues>>;
}

/** A name slot's value standing outside every declared site: the slot, the spelling found, the leaf pattern, and the text around it, which a build reports and never stores. */
export interface UndeclaredSite {
  readonly name: SlotName;
  readonly spelling: string;
  readonly leaf: string;
  readonly excerpt: string;
  /** The leaf under its live request where the site is a wire leaf; none for the prompt, the tools, or the wrapping. */
  readonly wire: WireLeaf | undefined;
}

/** A profile prompt with its slots filled, the unstable spans moved to the filled text's offsets. */
export interface FilledPrompt {
  readonly text: string;
  readonly unstable: readonly Span[];
}

/** One slot value found in a text: the slot, the form of the spelling found, and the half-open range it occupies. */
export interface SlotMatch {
  readonly name: SlotName;
  readonly form?: string;
  readonly start: number;
  readonly end: number;
}

/** A span of a marked text that text of the request's own making stands in for, which the fill never walks. */
export interface Splice {
  readonly from: number;
  readonly to: number;
  readonly text: string;
}

/** A profile as a derive reads it: as built, its slots marked, and filled for the request; the derive clones from `filled` and locates the structure it regenerates in `marked`, where no value can spell a boundary. */
export interface FilledProfile {
  readonly marked: Profile;
  readonly filled: Profile;
}

/** The marker a slot stands as in a marked text, `{name}`, or `{name:form}` for a spelling other than the canonical one. */
export function marker(name: SlotName, form?: string): string {
  return form === undefined ? `{${name}}` : `{${name}:${form}}`;
}

// The first marker a text spells literally, which a marked text could not tell from a slot.
function literalMarker(text: string): string | undefined {
  return text.match(MARKER)?.[0];
}

// Whether a site is bare: the value wherever it stands as a whole word, which a path slot alone may declare; an
// empty leaf pattern names no leaf, so it leaves a site bare.
function isBare(site: SlotSite): boolean {
  return site.before === "" && (site.at === undefined || site.at === "");
}

// The prose a plug-in declares, each pattern global (matchAll's own demand) and under a name slot, the one kind
// whose spelling in prose the census lists; a slot's empty list is no prose.
function proseOf(plugin: SlotDeclaration): SlotProse {
  const prose = plugin.slotProse ?? {};
  for (const name of Object.keys(prose) as SlotName[]) {
    const patterns = prose[name] ?? [];
    const { kind } = SLOT_RULES[name];
    if (kind !== "name" && patterns.length > 0) {
      throw new Error(
        `the ${name} slot has prose declared and is a ${kind} slot, whose spelling in prose the census never lists`,
      );
    }

    for (const pattern of patterns) {
      if (!pattern.global) {
        throw new Error(`the ${name} slot's prose pattern ${pattern} lacks the global flag`);
      }
    }
  }

  return prose;
}

// A declaration read once: its spelling of a name or word slot refused where a site is bare, for every value
// asked, since a spelling may turn bare under one value alone; a value equal to a literal the request carries (a
// model string spelling a tag name or an item type) would mark the literal away.
function declarationOf(plugin: SlotDeclaration): Declaration {
  const spell: Spelling = (name, value) => {
    const sites = plugin.slotSite(name, value);
    const { kind } = SLOT_RULES[name];
    if (kind !== "path" && sites.some(isBare)) {
      throw new Error(
        `the ${name} slot is declared with a bare site: a ${kind} is marked after the text before it or at a wire leaf alone`,
      );
    }

    return sites;
  };

  return { declared: new Set<SlotName>(plugin.slots), spell, prose: proseOf(plugin) };
}

/**
 * The renderer of a plug-in: nothing for a slot it does not declare, else its `slotSite`.
 *
 * @throws {Error} a name or word slot is declared with a bare site, named by slot: here for the digest's sample
 *   value, and from the renderer for the value asked; or a slot's prose is declared under a path or word slot, or
 *   with a pattern that is not global
 */
export function rendererOf(plugin: SlotDeclaration): SlotRenderer {
  const { declared, spell } = declarationOf(plugin);
  for (const name of declared) spell(name, DIGEST_VALUES[name]);

  return (name, value) => (declared.has(name) ? spell(name, value) : []);
}

/**
 * The rule of every slot as `plugin` reads it: its own rule where it declares one, under the shared rule's kind,
 * the shared rule elsewhere.
 *
 * @throws {Error} the plug-in declares a rule for a slot outside its `slots`, named by slot
 */
export function rulesOf(plugin: SlotDeclaration): SlotRules {
  const own = plugin.slotRules ?? {};
  const declared = new Set<SlotName>(plugin.slots);
  for (const name of Object.keys(own) as SlotName[]) {
    if (!declared.has(name)) {
      throw new Error(
        `the ${name} slot has a rule of the plug-in's own and is not among its slots`,
      );
    }
  }

  return mapValues(SLOT_RULES, (rule, name) => {
    const reading = own[name];
    if (reading === undefined) return rule;

    return { ...reading, kind: rule.kind };
  });
}

/**
 * The slot rules' identity for `plugin`, which its profiles' probe digest covers, so a changed rule, declaration,
 * spelling, or prose rebuilds a stored profile on first use; a declaration's order is no part of it. A rule is
 * covered by its kind and note, never its function, so a reader that changes carries a new note (the contract's
 * `slotRules`); a prose pattern by its spelling with its flags.
 *
 * @throws {Error} a name or word slot is declared with a bare site for the digest's sample value, named by slot, a
 *   rule of the plug-in's own names a slot outside its declaration, or a slot's prose is declared under a path or
 *   word slot or with a pattern that is not global
 */
export function slotIdentity(plugin: SlotDeclaration): SlotIdentity {
  const { declared, spell, prose } = declarationOf(plugin);
  const rules = rulesOf(plugin);

  return {
    rules: SLOT_NAMES.map((name) => ({
      name,
      kind: rules[name].kind,
      note: rules[name].note,
    })),
    declared: SLOT_NAMES.filter((name) => declared.has(name)).map((name) => ({
      name,
      sites: spell(name, DIGEST_VALUES[name]),
    })),
    prose: SLOT_NAMES.flatMap((name) => {
      const patterns = prose[name] ?? [];

      return patterns.length === 0 ? [] : [{ name, patterns: patterns.map(String) }];
    }),
  };
}

// The markers of the slots a prompt lists, in any form, as one pattern; a literal brace word for any other name is text.
function markerPattern(slots: readonly SlotName[]): RegExp {
  return new RegExp(`\\{(${slots.join("|")})(?::[a-z][a-z-]*)?\\}`, "g");
}

// A Partial record may carry a key with no value; only the string values are slot values.
function slotEntries(values: SlotValues): [SlotName, string][] {
  return Object.entries(values).filter(
    (entry): entry is [SlotName, string] => typeof entry[1] === "string",
  );
}

// Whether the text at [at, end) stands as a whole word: where the value's own edge is a word character, the
// character beside it is not, or the value is part of a longer word or path; an edge that is no word character (a
// `#`, a `]`) is a boundary itself.
function bounded(text: string, at: number, end: number): boolean {
  const word = (index: number): boolean => WORD.test(text[index] ?? "");

  return (!word(at) || !word(at - 1)) && (!word(end - 1) || !word(end));
}

// Where an empty spelling stands, which no occurrence finds: right after each `before` the text prints, or as the
// whole of an empty leaf where the site names the leaf alone. A harness prints `<timezone></timezone>` for a root
// whose zone file is empty; marked there, a profile built on such a root fills a later zone instead of freezing the
// empty element.
function emptyStands(text: string, site: SlotSite): number[] {
  if (site.before !== "")
    return occurrences(text, site.before).map((at) => at + site.before.length);

  return text === "" ? [0] : [];
}

// An occurrence at the slot's site: in the wire leaf the site names, where it names one; the spelling right after
// the text the harness prints before it, and bounded, or an empty spelling where it stands. A word that spells the
// same elsewhere (`no` in prose, for a git state printed as `no`) stays a word.
function siteMatches(text: string, placed: PlacedSite, leaf: string | undefined): SlotMatch[] {
  const { name, site, inLeaf } = placed;
  if (inLeaf !== undefined && (leaf === undefined || !inLeaf(leaf))) return [];

  const form = site.form === undefined ? {} : { form: site.form };
  if (site.text === "") {
    return emptyStands(text, site).map((at) => ({ name, ...form, start: at, end: at }));
  }

  const matches: SlotMatch[] = [];
  for (const at of occurrences(text, site.text)) {
    const end = at + site.text.length;
    if (text.endsWith(site.before, at) && bounded(text, at, end))
      matches.push({ name, ...form, start: at, end });
  }

  return matches;
}

// Earlier matches first, and at one start the longer value, so a home that prefixes the workspace loses to it;
// a match inside one already taken is dropped, so no value is read inside another's marker. An empty match stands
// where its `before` ends: one per start, and none right where a kept match ends, whose text then held the
// `before` (a workspace path spelling `<timezone>`), so no marker is read off another value's text.
function disjoint(matches: readonly SlotMatch[]): SlotMatch[] {
  const ordered = [...matches].sort((a, b) => a.start - b.start || b.end - a.end);
  const kept: SlotMatch[] = [];
  let taken = 0;

  for (const match of ordered) {
    if (match.start < taken) continue;
    if (match.start === match.end && match.start === taken && kept.length > 0) continue;
    kept.push(match);
    taken = match.end;
  }

  return kept;
}

// The tree's repository as git finds it (src/git/repository.ts), where a git stands on the harness's PATH to ask,
// as the harness asks it: nothing where none does, the tree is missing, or no work tree holds it (no repository,
// or a bare one's own directory).
function readRepository(inputs: ProjectInputs): Repository | undefined {
  if (!gitOnPath(inputs.env.PATH)) return undefined;

  return repositoryAt(inputs.tree);
}

/**
 * The project root a placement sits in, as the `project` slot names it: the repository's main checkout, named as
 * every path is (`claimedPath`: the tree's own as the claim, one outside the tree as it is), else the workspace.
 * Git prints the root physical, so the claim is judged at the tree's real path the reading resolved, and a tree
 * spelled through a link is its own top level all the same.
 */
export function projectOf(inputs: ProjectInputs): string {
  const repository = repositoryOf(inputs);
  if (repository === undefined) return inputs.workspace;

  // The root of the repository a tree sits in, as the harness keying its memory directory by it reads it (measured
  // under a main checkout, a linked worktree, a bare repository's worktree, and a submodule): the main work tree.
  const root = mainWorkTreeOf(repository);
  const tree = realpathSync.native(inputs.tree);
  if (!within(tree, root)) return root;

  return claimedPath({ ...inputs, tree }, { root: "workspace", path: relative(tree, root) });
}

/** The IANA zone this process resolves dates in, from TZ or the system: the one the sandbox hands the harness as TZ. */
export function processZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/**
 * The day of `instant` in `zone` as `YYYY-MM-DD`, the day a harness running in that zone prints; this process's
 * zone and the present instant by default. Intl formats an instant in a named zone, which date-fns's formatISO,
 * the process zone's alone, cannot: a build reads the harness's day from the live call's instant in the zone it
 * handed the harness.
 */
export function localDate(instant: Date = new Date(), zone: string = processZone()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(instant);
  const part = (type: string): string => parts.find((found) => found.type === type)?.value ?? "";

  return `${part("year")}-${part("month")}-${part("day")}`;
}

/**
 * Every slot's value for a request, from `rules` (the shared ones, or a plug-in's through `rulesOf`); a slot whose
 * rule has no value is absent. An empty value stands: a zone file with nothing in it is a zone the harness prints as
 * an empty element, which the finder marks where its site's `before` ends and the fill renders.
 *
 * @throws {Error} a rule refuses, as a harness that cannot name a value it needs would
 */
export function slotValues(inputs: SlotInputs, rules: SlotRules = SLOT_RULES): SlotValues {
  const entries = SLOT_NAMES.flatMap((name): [SlotName, string][] => {
    const value = rules[name].value(inputs);
    return value === undefined ? [] : [[name, value]];
  });

  return Object.fromEntries(entries);
}

// The sites of the slots a request has values for, every spelling, the never-printed ones left out and a bare empty
// spelling too, which stands nowhere the finder can point at; each wire-leaf test compiled once for the texts
// searched with it.
function sitesOf(values: SlotValues, render: SlotRenderer): PlacedSite[] {
  return slotEntries(values).flatMap(([name, value]): PlacedSite[] =>
    render(name, value).flatMap((site) =>
      site.text === "" && isBare(site)
        ? []
        : [{ name, site, inLeaf: site.at === undefined ? undefined : leafMatcher([site.at]) }],
    ),
  );
}

// The sites of every value a request printed a slot under: the reading's, and a pinned value's where it is another
// value than the reading (the epoch's day on the date line, beside the turn's own in the notice).
function printedSites(values: TurnValues, render: SlotRenderer): PlacedSite[] {
  const pinned = Object.fromEntries(
    slotEntries(values.pinned).filter(([name, value]) => values.read[name] !== value),
  );

  return [...sitesOf(values.read, render), ...sitesOf(pinned, render)];
}

// The wire path of a leaf under a live request, which a site's `at` names: the keys past `request` and the
// request's own (`turn`, `compact`, or `members` and the member's name); a leaf of the prompt, the tools, or the
// wrapping has none.
function wirePathOf(keys: JsonKeys): string | undefined {
  if (keys[0] !== "request") return undefined;
  const depth = keys[1] === "members" ? 3 : 2;

  return keys.length > depth ? pathOf(keys.slice(depth)) : undefined;
}

// The matches of prepared sites in one text, disjoint.
function matchesOf(
  text: string,
  sites: readonly PlacedSite[],
  leaf: string | undefined,
): SlotMatch[] {
  return disjoint(sites.flatMap((placed) => siteMatches(text, placed, leaf)));
}

/**
 * Every value a live body printed a slot under that a text carries where the harness prints it (`TurnValues`), in
 * text order and disjoint: earlier first, the longer value at one start, so a home that prefixes the workspace
 * loses to it.
 *
 * @param leaf - the wire path of the text's leaf, which a site at a wire leaf is held to; absent for a text that is
 *   no leaf of a live body, or whose path the caller does not have, where such a site is not matched
 */
export function slotMatches(
  text: string,
  values: TurnValues,
  render: SlotRenderer = sameText,
  leaf?: string,
): SlotMatch[] {
  return matchesOf(text, printedSites(values, render), leaf);
}

// The marked text and the slots found, for sites prepared once per walk.
function markWith(
  text: string,
  sites: readonly PlacedSite[],
  where: string,
  leaf: string | undefined,
): MarkedPrompt {
  const present = literalMarker(text);
  if (present !== undefined) throw new Error(`${where} contains the literal marker ${present}`);

  const matches = matchesOf(text, sites, leaf);
  let marked = "";
  let from = 0;
  for (const match of matches) {
    marked += text.slice(from, match.start) + marker(match.name, match.form);
    from = match.end;
  }
  marked += text.slice(from);

  const found = new Set(matches.map((match) => match.name));

  return { text: marked, slots: SLOT_NAMES.filter((name) => found.has(name)) };
}

/**
 * Mark every slot value that occurs in a live prompt where the harness prints it, in one pass over the text.
 *
 * @param render - where and how the harness writes a value; the prompt is searched for that spelling at that site
 * @param where - what the refusal names when the text already spells a marker: the prompt, or a measured field's path
 * @returns the prompt with each occurrence replaced by its `{name}` marker, and the slots found, in rule order
 * @throws {Error} the text already contains a marker, which a filled prompt could not tell from the slot
 */
export function findSlots(
  text: string,
  values: SlotValues,
  render: SlotRenderer = sameText,
  where = "the prompt",
): MarkedPrompt {
  return markWith(text, sitesOf(values, render), where, undefined);
}

/**
 * Fill a marked prompt's slots from the values a request has, in one pass, so a value that contains a marker is
 * left as it is.
 *
 * @param rules - the rules a missing value is named by, the plug-in's own through `rulesOf`
 * @throws {Error} a slot the prompt lists has no value here, or is one the harness never prints, or the prompt
 *   marks a spelling of it the harness has no site for
 */
export function fillSlots(
  prompt: MarkedPrompt,
  values: SlotValues,
  render: SlotRenderer = sameText,
  rules: SlotRules = SLOT_RULES,
): string {
  if (prompt.slots.length === 0) return prompt.text;

  const filled = new Map<string, string>();
  for (const name of prompt.slots) {
    const value = values[name];
    if (value === undefined) {
      const { note, remedy } = rules[name];
      throw new Error(
        `no value for the ${name} slot: ${note}${remedy === undefined ? "" : `; ${remedy}`}`,
      );
    }

    const sites = render(name, value);
    if (sites.length === 0) {
      throw new Error(`the prompt marks the ${name} slot, which this harness never prints`);
    }

    for (const site of sites) filled.set(marker(name, site.form), site.text);
  }

  return prompt.text.replace(markerPattern(prompt.slots), (whole, name: string) => {
    const text = filled.get(whole);
    if (text === undefined) {
      throw new Error(
        `the prompt marks ${whole}, a spelling of the ${name} slot this harness never prints`,
      );
    }

    return text;
  });
}

// A span that cuts a marker has no filled counterpart: the two runs mark their slots alike, so such a span means
// the probe is not comparing like with like.
function straddled(prompt: Prompt): string | undefined {
  const { text, unstable } = prompt;
  for (const match of text.matchAll(markerPattern(prompt.slots))) {
    const start = match.index;
    const end = start + match[0].length;
    if (
      unstable.some((span) => span.start > start && span.start < end) ||
      unstable.some((span) => span.end > start && span.end < end)
    ) {
      return match[0];
    }
  }

  return undefined;
}

// Every string leaf of a JSON-shaped value marked at the prepared sites, in one pass; a site at a wire leaf is held
// to the leaf's path under a live request. The walk keeps the value's shape, each string leaf rewritten, which the
// one cast here says of its result.
function markSites<T extends JsonValue>(value: T, sites: readonly PlacedSite[], root: JsonKeys): T {
  return mapStrings(
    value,
    (text, keys) => markWith(text, sites, pathOf(keys), wirePathOf(keys)).text,
    root,
  ) as T;
}

/**
 * Every string leaf of a JSON-shaped value marked where the harness prints a slot value, in one pass.
 *
 * @throws {Error} a string already spells a marker, named by its path under the keys the caller's root names
 */
export function markStrings<T extends JsonValue>(
  value: T,
  values: SlotValues,
  render: SlotRenderer,
  root: JsonKeys,
): T {
  return markSites(value, sitesOf(values, render), root);
}

/**
 * Fill a profile prompt's slots and carry its unstable spans along, piece by piece, so each span still names the
 * text the harness varies.
 *
 * @throws {Error} a slot the prompt lists has no value here, or an unstable span cuts through a marker
 */
export function fillPrompt(
  prompt: Prompt,
  values: SlotValues,
  render: SlotRenderer = sameText,
  rules: SlotRules = SLOT_RULES,
): FilledPrompt {
  const cut = prompt.slots.length === 0 ? undefined : straddled(prompt);
  if (cut !== undefined) throw new Error(`an unstable span cuts the ${cut} marker`);

  const fill = (text: string): string =>
    fillSlots({ text, slots: prompt.slots }, values, render, rules);
  const unstable: Span[] = [];
  let text = "";
  let from = 0;

  for (const span of prompt.unstable) {
    text += fill(prompt.text.slice(from, span.start));
    const start = text.length;
    text += fill(prompt.text.slice(span.start, span.end));
    unstable.push({ start, end: text.length });
    from = span.end;
  }
  text += fill(prompt.text.slice(from));

  return { text, unstable };
}

/** The slots whose markers a text carries, in rule order. */
export function slotsMarkedIn(text: string): SlotName[] {
  const found = new Set([...text.matchAll(MARKER)].map((match) => match[1] as SlotName));

  return SLOT_NAMES.filter((name) => found.has(name));
}

// The measured fields a build marks and a request fills, one record by the classification, the prompt's own slot
// list and spans left out: a slot's name there is the build's, not a spelling. The records are JSON-shaped by the
// profile schema, which is what the cast says.
function measuredText(profile: MeasuredFields): JsonObject {
  const fields = Object.fromEntries(MEASURED_KEYS.map((key) => [key, profile[key]]));

  return { ...fields, prompt: { text: profile.prompt.text } } as unknown as JsonObject;
}

// The measured fields as the harness sent them: the text above less the `type` of the neutral tool and text-part
// records (src/request/records.ts), the parser's own discriminator whatever the wire spelled there; a body's `type`
// leaves are the wire's and stay.
function sentText(profile: MeasuredFields): JsonObject {
  const untyped = ({ type: _type, ...rest }: { readonly type: string }): object => rest;
  const { wrapping } = profile;
  const { first_turn: firstTurn } = wrapping;

  return {
    ...measuredText(profile),
    tools: profile.tools.map(untyped),
    wrapping: {
      ...wrapping,
      first_turn: {
        ...firstTurn,
        blocks_before: firstTurn.blocks_before.map(untyped),
        blocks_after: firstTurn.blocks_after.map(untyped),
      },
    },
  } as unknown as JsonObject;
}

/**
 * Every slot a profile marks, in the prompt or anywhere in its measured fields, in rule order: what a request is
 * filled for.
 */
export function profileSlots(profile: MeasuredFields): SlotName[] {
  return slotsMarkedIn(stringLeaves(measuredText(profile)).join("\n"));
}

/**
 * The slots this harness prints whose rule found no value here (git with no git on the host, the shell with no
 * SHELL), told by rendering a sample value at the harness's sites: a prompt marked without them would carry the
 * harness's own spelling unmarked and frozen into the profile, so a build refuses first. A harness with no sites
 * declares nothing: its values are matched wherever they stand, and nothing is asked of its prompt.
 */
export function unvaluedPrintedSlots(
  values: SlotValues,
  render: SlotRenderer = sameText,
): SlotName[] {
  if (render === sameText) return [];

  return SAMPLE_VALUES.filter(
    ([name, sample]) => values[name] === undefined && render(name, sample).length > 0,
  ).map(([name]) => name);
}

/**
 * The slots this harness prints whose value the marked profile carries no marker for: the live prompt spelled
 * something else where the value should stand (a fence whose image lacks git prints `no` where this host's git
 * said true), so a build refuses rather than keep the harness's spelling frozen in the profile. A harness with no
 * sites declares nothing and is asked nothing.
 */
export function unmarkedPrintedSlots(
  marked: MeasuredFields,
  values: SlotValues,
  render: SlotRenderer = sameText,
): SlotName[] {
  if (render === sameText) return [];

  const found = new Set(profileSlots(marked));

  return SAMPLE_VALUES.flatMap(([name]) => {
    const value = values[name];
    const printed = value !== undefined && render(name, value).length > 0;

    return printed && !found.has(name) ? [name] : [];
  });
}

/**
 * Mark the slot values in every measured field of a profile under build, the prompt's text included, in one pass.
 *
 * @throws {Error} a measured string already spells a marker, named by its field path
 */
export function markMeasured<T extends MeasuredFields>(
  fields: T,
  values: SlotValues,
  render: SlotRenderer = sameText,
): T {
  const marked = markStrings(measuredText(fields), values, render, []) as unknown as MeasuredText;

  return { ...fields, ...marked, prompt: { ...fields.prompt, text: marked.prompt.text } };
}

/**
 * One live request, head and body, marked under every value it printed its slots under: the reading of the
 * placement it was captured in, and the values the session's store pinned for the turn where they are other values
 * (`TurnValues`); `keys` is the request's place in the profile, which a refusal names and a site at a wire leaf is
 * read under.
 *
 * @throws {Error} a string of the request already spells a marker
 */
export function markLive(
  live: LiveRequest,
  values: TurnValues,
  render: SlotRenderer,
  keys: RequestKeys,
): LiveRequest {
  return markSites(live, printedSites(values, render), ["request", ...keys]);
}

// A leaf's text around a spelling, cut where the excerpt's reach ends.
function around(text: string, start: number, end: number): string {
  const from = Math.max(0, start - EXCERPT_AROUND);
  const to = Math.min(text.length, end + EXCERPT_AROUND);

  return `${from > 0 ? "..." : ""}${text.slice(from, to)}${to < text.length ? "..." : ""}`;
}

// The spans of a global pattern's matches in a text.
function spansOf(text: string, pattern: RegExp): Span[] {
  return [...freshMatches(text, pattern)].map((match) => ({
    start: match.index,
    end: match.index + match[0].length,
  }));
}

// The spans of a marked text's markers, which spell no value: a model string equal to a slot's name stands inside
// its own marker.
function markerSpans(text: string): Span[] {
  return spansOf(text, MARKER);
}

// The spans of a text the harness's own prose owns for a slot: every match of the slot's patterns.
function proseSpans(text: string, patterns: readonly RegExp[] = []): Span[] {
  return patterns.flatMap((pattern) => spansOf(text, pattern));
}

// Where a spelling stands in a marked text as a whole word outside every taken span (a marker, the text the
// build measured as varying): the first such place, or none.
function undeclaredAt(text: string, spelling: string, taken: readonly Span[]): Span | undefined {
  for (const at of occurrences(text, spelling)) {
    const end = at + spelling.length;
    const inTaken = taken.some((span) => at < span.end && span.start < end);
    if (bounded(text, at, end) && !inTaken) return { start: at, end };
  }

  return undefined;
}

// The spans of a leaf's text the census does not read: the prompt's unstable spans, and in a body the session the
// body continued, wherever it stands.
function varyingIn(text: string, keys: JsonKeys, varying: Varying): Span[] {
  if (keys[0] === "prompt") return [...varying.prompt];
  const at = markedBy(keys);
  if (at[0] === "prompt") return [];

  return sessionPlacements(text, sessionAt(varying.sessions, at));
}

/** The session a live request continued, as a profile's `sessions` names it under the request's keys. */
export function sessionAt(sessions: RequestSessions, keys: RequestKeys): string {
  if (keys[0] === "members") return ownValue(sessions.members, keys[1]) ?? "";

  return sessions[keys[0]] ?? "";
}

// What the text under `keys` was marked as: the prompt's values cover the prompt, the tools, and the wrapping;
// each live request has its own, a member's under its name.
function markedBy(keys: JsonKeys): readonly ["prompt"] | RequestKeys {
  if (keys[0] !== "request") return ["prompt"];
  if (keys[1] === "compact" || keys[1] === "process") return [keys[1]];
  if (keys[1] === "members") {
    return ["members", memberNameOf(String(keys[2]), "the profile's request.members")];
  }

  return ["turn"];
}

// Each name slot's value as itself and as each spelling the harness's sites give it, in rule order.
function nameSpellings(
  values: SlotValues,
  render: SlotRenderer,
): Pick<UndeclaredSite, "name" | "spelling">[] {
  return slotEntries(values).flatMap(([name, value]) => {
    if (SLOT_RULES[name].kind !== "name") return [];

    const spellings = uniq([value, ...render(name, value).map((site) => site.text)]);

    return spellings.map((spelling) => ({ name, spelling }));
  });
}

// Each name slot's spellings under every value a live body printed it under, the reading's and the pinned ones',
// once each.
function printedSpellings(
  values: TurnValues,
  render: SlotRenderer,
): Pick<UndeclaredSite, "name" | "spelling">[] {
  return uniqBy(
    [...nameSpellings(values.read, render), ...nameSpellings(values.pinned, render)],
    (row) => JSON.stringify([row.name, row.spelling]),
  );
}

/**
 * Where a name slot's value stands in the marked fields outside every declared site, once per slot, spelling, and
 * leaf pattern, in rule order then by spelling and leaf: a site the plug-in has not declared, or a literal the value
 * equals, which the build leaves as text and lists rather than marks. Each body is read against the values that
 * marked it; the value is searched as itself and as each spelling the harness's sites give it, the slot declared or
 * not, and never inside the text the build measured as the harness's own variation nor inside the prose the
 * plug-in declares for that slot. A word slot's spelling in prose and a path, marked wherever it stands, are no
 * finding.
 */
export function undeclaredSites(
  marked: MeasuredFields,
  values: MarkingValues,
  render: SlotRenderer = sameText,
  varying: Varying = {
    prompt: [],
    leaves: [],
    sessions: { turn: "", compact: null, process: null, members: {} },
  },
  prose: SlotProse = {},
): UndeclaredSite[] {
  const spellings = {
    prompt: nameSpellings(values.prompt, render),
    turn: printedSpellings(values.turn, render),
    compact: printedSpellings(values.compact, render),
    process: printedSpellings(values.process, render),
    members: new Map(
      Object.entries(values.members).map(([name, own]) => [name, printedSpellings(own, render)]),
    ),
  };
  const spellingsAt = (keys: JsonKeys): readonly Pick<UndeclaredSite, "name" | "spelling">[] => {
    const at = markedBy(keys);

    return at[0] === "members" ? (spellings.members.get(at[1]) ?? []) : spellings[at[0]];
  };
  const varied = leafMatcher(varying.leaves);
  const found: UndeclaredSite[] = [];
  mapStrings(sentText(marked), (text, keys) => {
    const wire = wirePathOf(keys);
    if (wire !== undefined && varied(wire)) return text;

    const leaf = leafPattern(pathOf(keys));
    const under = markedBy(keys);
    const wired =
      under[0] === "prompt" || wire === undefined
        ? undefined
        : { request: under, leaf: wireLeafPathOf(leafPattern(wire)) };
    const taken = [...markerSpans(text), ...varyingIn(text, keys, varying)];
    for (const { name, spelling } of spellingsAt(keys)) {
      const at = undeclaredAt(text, spelling, [...taken, ...proseSpans(text, prose[name])]);
      if (at !== undefined) {
        found.push({
          name,
          spelling,
          leaf,
          excerpt: around(text, at.start, at.end),
          wire: wired,
        });
      }
    }

    return text;
  });

  // The first leaf of a pattern keeps the row; then rule order, spelling, leaf, and the wire leaf as strings (two
  // printed paths may agree where a member's name holds a dot), so two profiles store the same rows whatever order
  // their bodies' keys were walked in.
  const first = uniqBy(
    found,
    (row) => `${row.name}\n${row.spelling}\n${row.leaf}\n${wireKey(undeclaredSiteGap(row))}`,
  );

  return sortBy(first, [
    (row) => SLOT_NAMES.indexOf(row.name),
    "spelling",
    "leaf",
    (row) => wireKey(undeclaredSiteGap(row)),
  ]);
}

/**
 * The unverified row an undeclared site is stored as: the slot, its spelling, and the leaf. The excerpt stays out,
 * since the text around a spelling may carry the harness's own variation (a minted id), which would read as drift
 * between a stored profile and its rebuild.
 */
export function undeclaredSiteGap(site: UndeclaredSite): UndeclaredSiteGap {
  return {
    kind: UNDECLARED_SITE_KIND,
    note: `${site.name} ${JSON.stringify(site.spelling)} at ${site.leaf}`,
    ...(site.wire === undefined ? {} : { wire: site.wire }),
  };
}

/**
 * A profile text with its markers filled, the slots it marks read off the text itself: what a derive fills piece by
 * piece around the structure it regenerates, having located that structure in the marked text.
 *
 * @throws {Error} a marked slot has no value here, or is one the harness never prints
 */
export function fillText(
  text: string,
  values: SlotValues,
  render: SlotRenderer = sameText,
  rules: SlotRules = SLOT_RULES,
): string {
  return fillSlots({ text, slots: slotsMarkedIn(text) }, values, render, rules);
}

/**
 * A marked text filled, each splice's text standing where its span of the marked text stood: the text between the
 * splices is the profile's and is filled, a splice's text is the request's own and is not.
 *
 * @param splices - in text order, none overlapping another
 * @throws {Error} a marked slot has no value here, or is one the harness never prints; the
 *   splices are out of order or overlap
 */
export function fillSpliced(
  marked: string,
  splices: readonly Splice[],
  values: SlotValues,
  render: SlotRenderer = sameText,
  rules: SlotRules = SLOT_RULES,
): string {
  let out = "";
  let at = 0;
  for (const splice of splices) {
    if (splice.from < at || splice.to < splice.from) {
      throw new Error(
        `a splice at ${splice.from}..${splice.to} is out of order or overlaps another`,
      );
    }

    out += fillText(marked.slice(at, splice.from), values, render, rules) + splice.text;
    at = splice.to;
  }

  return out + fillText(marked.slice(at), values, render, rules);
}

/**
 * The profile with every measured field filled for one request: what a derive clones from, the profile as built
 * beside it for locating structure, so no filler ever walks the document's own words, which may spell a marker
 * themselves. The prompt's unstable spans move to the filled offsets and its slot list is empty, since nothing is
 * left to fill.
 *
 * @throws {Error} a slot the profile marks has no value here
 */
export function fillProfile<T extends MeasuredFields>(
  profile: T,
  values: SlotValues,
  render: SlotRenderer = sameText,
  rules: SlotRules = SLOT_RULES,
): T {
  const slots = profileSlots(profile);
  const fill = (text: string): string => fillSlots({ text, slots }, values, render, rules);
  const filled = mapStrings(measuredText(profile), fill) as unknown as MeasuredText;
  const prompt = fillPrompt({ ...profile.prompt, slots }, values, render, rules);

  return { ...profile, ...filled, prompt: { ...prompt, slots: [] } };
}

/**
 * How a derive fills a measured effect's ops for its own request, as a measured field is filled: the stage stored
 * each sandbox path as its slot, and the reader writes this placement's in as a file applies the op, so the member
 * as stored (its reports, sources and probed values among it) is never filled whole, and a slot an op marks with no
 * value here refuses by its name then alone.
 *
 * @throws {Error} an op a file applies marks a slot with no value here
 */
export function opsFill(
  values: SlotValues,
  render: SlotRenderer = sameText,
  rules: SlotRules = SLOT_RULES,
): OpsFill {
  const fill = (text: string): string => fillText(text, values, render, rules);

  return (ops) => mapStrings(ops as unknown as JsonValue, fill) as unknown as typeof ops;
}
