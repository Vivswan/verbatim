// The slot rules: the values a request varies by, each with one rule that names its value from where a request is
// made. The probe finds a value in the live prompt where the plug-in says the harness prints it, by bounded exact
// match of its spelling right after the text that precedes it, and marks it; the same rule fills the mark at
// request time, so the derived-vs-live diff is taken after the rule has spoken.
import { platform, release, type, version } from "node:os";
import { basename } from "node:path";
import { runCollectedSync } from "../../sandbox/process/util.ts";
import { isJsonObject, type JsonObject, type JsonValue } from "../../shared/json.ts";
import type { ProfileFields, Prompt, SlotName, SlotSite, Span } from "../store/records.ts";
import { occurrences } from "./unstable.ts";

/** The rule of every slot; the record's key type holds it complete, and its key order is the slots' order. */
export const SLOT_RULES: Readonly<Record<SlotName, SlotRule>> = {
  cwd: { note: "the workspace path the session claims", value: (inputs) => inputs.workspace },
  home: { note: "the harness home path", value: (inputs) => inputs.home },
  model: { note: "the model id the harness asks for", value: (inputs) => inputs.model },
  date: { note: "the day as YYYY-MM-DD", value: (inputs) => inputs.date },
  os: { note: "the platform name node reports", value: () => platform() },
  "os-version": {
    note: "the kernel name and release node reports, as uname -sr; on Windows its version and release",
    value: () => (platform() === "win32" ? `${version()} ${release()}` : `${type()} ${release()}`),
  },
  shell: {
    note: "the login shell's name, from SHELL",
    value: (inputs) => {
      const shell = inputs.env.SHELL;
      return shell === undefined || shell === "" ? undefined : basename(shell);
    },
  },
  git: {
    note: "whether git sees a work tree at the workspace's files, as true or false",
    // What git answers is what the harness prints: git.ts repo.discover runs `git rev-parse` beside the nearest
    // `.git`. The caller's git variables stay out, as under the fence; a GIT_DIR would answer for another
    // repository. A home is kept, which a `~` in the repository's configuration needs.
    value: (inputs) => {
      try {
        const result = runCollectedSync(["git", "rev-parse", "--is-inside-work-tree"], {
          cwd: inputs.tree,
          env: { PATH: inputs.env.PATH ?? "", HOME: inputs.home },
        });

        return String(result.code === 0 && result.stdout.trim() === "true");
      } catch {
        return "false";
      }
    },
  },
  "token-budget": {
    note: "the context budget the harness reports, in tokens",
    value: (inputs) => (inputs.tokenBudget === undefined ? undefined : String(inputs.tokenBudget)),
  },
  timezone: {
    note: "the IANA zone name the runtime resolves, from TZ or the system",
    value: () => Intl.DateTimeFormat().resolvedOptions().timeZone,
  },
};

// The slot names in rule order, from the one record that cannot miss one.
const SLOT_NAMES = Object.keys(SLOT_RULES) as readonly SlotName[];
const WORD = /[A-Za-z0-9_]/;
// Every profile field is one of two kinds: measured off the live harness, so the probe marks it and a request
// fills it, or identity, carried as it is. A field added to the contract fails to compile until it is classified.
const FIELD_KINDS = {
  harness: "identity",
  model: "identity",
  binary: "identity",
  os: "identity",
  built_at: "identity",
  probe_digest: "identity",
  fence: "identity",
  prompt: "measured",
  tools: "measured",
  wrapping: "measured",
  request: "measured",
  exemplars: "identity",
  side_calls: "identity",
  unstable_leaves: "identity",
  sessions: "identity",
} as const satisfies Record<keyof ProfileFields, "measured" | "identity">;
const MEASURED_KEYS = Object.keys(FIELD_KINDS).filter(
  (key) => FIELD_KINDS[key as keyof ProfileFields] === "measured",
) as MeasuredKey[];
const sameText: SlotRenderer = (_name, value) => [{ before: "", text: value }];
// A marker: the slot's name in braces, with the spelling's form after a colon where the site has one.
const MARKER = new RegExp(`\\{(${SLOT_NAMES.join("|")})(?::([a-z][a-z-]*))?\\}`, "g");

/** What the rules read: the workspace the session claims and the tree holding its files, the harness home, the model, the day, the budget the harness reports, and the environment. */
export interface SlotInputs {
  readonly workspace: string;
  readonly tree: string;
  readonly home: string;
  readonly model: string;

  /** The day as `YYYY-MM-DD`. */
  readonly date: string;

  /** The context budget the harness tells the model, in tokens; absent where the harness states none. */
  readonly tokenBudget?: number;

  readonly env: Readonly<Record<string, string | undefined>>;
}

/** One rule: what the slot stands for, and its value for a given request. */
export interface SlotRule {
  readonly note: string;
  value(inputs: SlotInputs): string | undefined;
}

/** The value of each slot a request has one for. */
export type SlotValues = Readonly<Partial<Record<SlotName, string>>>;

/**
 * Where and how a harness prints a slot's value, every spelling, or none for one it never prints: the plug-in's
 * `slotSite`, or the value itself anywhere.
 */
export type SlotRenderer = (name: SlotName, value: string) => readonly SlotSite[];

/** A prompt with its slot values marked: what the probe records before the two-run diff adds the unstable spans. */
export type MarkedPrompt = Pick<Prompt, "text" | "slots">;

/** The keys the classification marks as measured. */
type MeasuredKey = {
  [K in keyof typeof FIELD_KINDS]: (typeof FIELD_KINDS)[K] extends "measured" ? K : never;
}[keyof typeof FIELD_KINDS];

/** The fields of a profile the probe measured and a request fills, as the classification names them. */
export type MeasuredFields = Pick<ProfileFields, MeasuredKey>;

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

function marker(name: SlotName, form?: string): string {
  return form === undefined ? `{${name}}` : `{${name}:${form}}`;
}

// The first marker a text spells literally, which a marked text could not tell from a slot.
function literalMarker(text: string): string | undefined {
  return text.match(MARKER)?.[0];
}

/** The renderer of a plug-in: its `slotSite` when it has one, else the value itself anywhere. */
export function rendererOf(plugin: {
  slotSite?(name: SlotName, value: string): readonly SlotSite[];
}): SlotRenderer {
  const { slotSite } = plugin;
  if (slotSite === undefined) return sameText;

  return (name, value) => slotSite(name, value);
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

// An occurrence at the slot's site: the spelling right after the text the harness prints before it, and bounded,
// since a word character on either side means the value is part of a longer word or path. A word that spells the
// same elsewhere (`no` in prose, for a git state printed as `no`) stays a word.
function siteMatches(text: string, name: SlotName, site: SlotSite): SlotMatch[] {
  const matches: SlotMatch[] = [];

  for (const at of occurrences(text, site.text)) {
    const end = at + site.text.length;
    const placed = text.endsWith(site.before, at);
    if (placed && !WORD.test(text[at - 1] ?? "") && !WORD.test(text[end] ?? ""))
      matches.push({
        name,
        ...(site.form === undefined ? {} : { form: site.form }),
        start: at,
        end,
      });
  }

  return matches;
}

// Earlier matches first, and at one start the longer value, so a home that prefixes the workspace loses to it;
// a match inside one already taken is dropped, so no value is read inside another's marker.
function disjoint(matches: readonly SlotMatch[]): SlotMatch[] {
  const ordered = [...matches].sort((a, b) => a.start - b.start || b.end - a.end);
  const kept: SlotMatch[] = [];
  let taken = 0;

  for (const match of ordered) {
    if (match.start < taken) continue;
    kept.push(match);
    taken = match.end;
  }

  return kept;
}

/** The day of `now` as `YYYY-MM-DD` in the local zone, the day a harness prints. */
export function localDate(now: Date = new Date()): string {
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");

  return `${now.getFullYear()}-${month}-${day}`;
}

/** Every slot's value for a request, from the rules; a slot whose rule has no value is absent. */
export function slotValues(inputs: SlotInputs): SlotValues {
  const entries = SLOT_NAMES.flatMap((name): [SlotName, string][] => {
    const value = SLOT_RULES[name].value(inputs);
    return value === undefined || value === "" ? [] : [[name, value]];
  });

  return Object.fromEntries(entries);
}

// The sites of the slots a request has values for, every spelling, the empty and the never-printed ones left out.
function sitesOf(values: SlotValues, render: SlotRenderer): [SlotName, SlotSite][] {
  return slotEntries(values).flatMap(([name, value]): [SlotName, SlotSite][] =>
    render(name, value).map((site) => {
      if (value === "" || site.text === "") throw new Error(`the ${name} slot has an empty value`);

      return [name, site];
    }),
  );
}

/**
 * Every slot value a text carries where the harness prints it, in text order and disjoint: earlier first, the
 * longer value at one start, so a home that prefixes the workspace loses to it.
 *
 * @throws {Error} a value is empty
 */
export function slotMatches(
  text: string,
  values: SlotValues,
  render: SlotRenderer = sameText,
): SlotMatch[] {
  return disjoint(sitesOf(values, render).flatMap(([name, site]) => siteMatches(text, name, site)));
}

/**
 * Mark every slot value that occurs in a live prompt where the harness prints it, in one pass over the text.
 *
 * @param render - where and how the harness writes a value; the prompt is searched for that spelling at that site
 * @returns the prompt with each occurrence replaced by its `{name}` marker, and the slots found, in rule order
 * @throws {Error} a value is empty, or the prompt already contains a marker, which a filled prompt could not
 *   tell from the slot
 */
export function findSlots(
  text: string,
  values: SlotValues,
  render: SlotRenderer = sameText,
): MarkedPrompt {
  const present = literalMarker(text);
  if (present !== undefined) {
    throw new Error(`the prompt contains the literal marker ${present}`);
  }

  const matches = slotMatches(text, values, render);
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
 * Fill a marked prompt's slots from the values a request has, in one pass, so a value that contains a marker is
 * left as it is.
 *
 * @throws {Error} a slot the prompt lists has no value here, or an empty one, or is one the harness never prints,
 *   or the prompt marks a spelling of it the harness has no site for
 */
export function fillSlots(
  prompt: MarkedPrompt,
  values: SlotValues,
  render: SlotRenderer = sameText,
): string {
  if (prompt.slots.length === 0) return prompt.text;

  const filled = new Map<string, string>();
  for (const name of prompt.slots) {
    const value = values[name];
    if (value === undefined) {
      throw new Error(`no value for the ${name} slot: ${SLOT_RULES[name].note}`);
    }

    const sites = render(name, value);
    if (sites.length === 0) {
      throw new Error(`the prompt marks the ${name} slot, which this harness never prints`);
    }

    for (const site of sites) {
      if (value === "" || site.text === "") throw new Error(`the ${name} slot has an empty value`);
      filled.set(marker(name, site.form), site.text);
    }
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

function fillLeaf(
  value: unknown,
  prompt: MarkedPrompt,
  values: SlotValues,
  render: SlotRenderer,
): unknown {
  if (typeof value === "string") return fillSlots({ ...prompt, text: value }, values, render);

  if (Array.isArray(value)) return value.map((item) => fillLeaf(item, prompt, values, render));

  if (isJsonObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, fillLeaf(item, prompt, values, render)]),
    );
  }

  return value;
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

// A string that already spells a marker cannot be marked without ambiguity; the refusal names where it sits.
function markLeaf(
  value: JsonValue,
  values: SlotValues,
  render: SlotRenderer,
  path: string,
): JsonValue {
  if (typeof value === "string") {
    const present = literalMarker(value);
    if (present !== undefined) throw new Error(`${path} contains the literal marker ${present}`);

    return findSlots(value, values, render).text;
  }

  if (Array.isArray(value)) {
    return value.map((item, index) => markLeaf(item, values, render, `${path}[${index}]`));
  }

  if (isJsonObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        markLeaf(item as JsonValue, values, render, path === "" ? key : `${path}.${key}`),
      ]),
    );
  }

  return value;
}

/**
 * Fill a profile prompt's slots and carry its unstable spans along, piece by piece, so each span still names the
 * text the harness varies.
 *
 * @throws {Error} a slot the prompt lists has no value here or an empty one, or an unstable span cuts through a
 *   marker
 */
export function fillPrompt(
  prompt: Prompt,
  values: SlotValues,
  render: SlotRenderer = sameText,
): FilledPrompt {
  const cut = prompt.slots.length === 0 ? undefined : straddled(prompt);
  if (cut !== undefined) throw new Error(`an unstable span cuts the ${cut} marker`);

  const fill = (text: string): string => fillSlots({ text, slots: prompt.slots }, values, render);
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

function markersIn(value: JsonValue, out: Set<SlotName>): Set<SlotName> {
  if (typeof value === "string") {
    for (const match of value.matchAll(MARKER)) out.add(match[1] as SlotName);
  }
  if (Array.isArray(value)) for (const item of value) markersIn(item, out);
  if (isJsonObject(value))
    for (const item of Object.values(value)) markersIn(item as JsonValue, out);

  return out;
}

// The measured fields of a profile as one JSON-shaped record, by the classification; the records are JSON-shaped by
// the profile schema, which is what the cast says.
function measured(profile: MeasuredFields): JsonObject {
  return Object.fromEntries(
    MEASURED_KEYS.map((key) => [key, profile[key]]),
  ) as unknown as JsonObject;
}

/**
 * Every slot a profile marks, in the prompt or anywhere in its measured fields, in rule order: what a request is
 * filled for.
 */
export function profileSlots(profile: MeasuredFields): SlotName[] {
  const found = markersIn(measured(profile), new Set<SlotName>());

  return SLOT_NAMES.filter((name) => found.has(name));
}

/**
 * Mark the slot values in every measured field of a profile under build, the prompt's text included, in one pass.
 *
 * @throws {Error} a value is empty, or a measured string already spells a marker, named by its field path
 */
export function markMeasured<T extends MeasuredFields>(
  fields: T,
  values: SlotValues,
  render: SlotRenderer = sameText,
): T {
  return { ...fields, ...(markLeaf(measured(fields), values, render, "") as object) };
}

/**
 * One live request body marked with the slot values of the placement it was captured in; `where` names it in a
 * refusal.
 *
 * @throws {Error} a string of the body already spells a marker
 */
export function markBody(
  body: JsonObject,
  values: SlotValues,
  render: SlotRenderer,
  where: string,
): JsonObject {
  return markLeaf(body, values, render, where) as JsonObject;
}

/** The slots whose markers a text carries, in rule order. */
export function slotsMarkedIn(text: string): SlotName[] {
  const found = new Set([...text.matchAll(MARKER)].map((match) => match[1] as SlotName));

  return SLOT_NAMES.filter((name) => found.has(name));
}

/**
 * The profile with every measured field filled for one request: what `deriveRequest` is handed, so the plug-in
 * clones filled text and no filler ever walks the document's own words, which may spell a marker themselves. The
 * prompt's unstable spans move to the filled offsets and its slot list is empty, since nothing is left to fill.
 *
 * @throws {Error} a slot the profile marks has no value here, or an empty one
 */
export function fillProfile<T extends MeasuredFields>(
  profile: T,
  values: SlotValues,
  render: SlotRenderer = sameText,
): T {
  const slots = profileSlots(profile);
  const filled = fillLeaf(measured(profile), { text: "", slots }, values, render) as object;
  const prompt = fillPrompt({ ...profile.prompt, slots }, values, render);

  return { ...profile, ...filled, prompt: { ...prompt, slots: [] } };
}
