// The slot rules: the values a request varies by, each with one rule that names its value from where a request is
// made. The probe finds a value in the live prompt by bounded exact match and marks it; the same rule fills the
// mark at request time, so the derived-vs-live diff is taken after the rule has spoken.
import { existsSync } from "node:fs";
import { platform } from "node:os";
import { basename, join } from "node:path";
import { isJsonObject } from "../json.ts";
import type { Request } from "../request/records.ts";
import type { Prompt, SlotName, Span } from "./records.ts";

const SLOT_NAMES: readonly SlotName[] = [
  "cwd",
  "home",
  "model",
  "date",
  "os",
  "shell",
  "git",
  "token-budget",
];
const WORD = /[A-Za-z0-9_]/;

/** What the rules read: the placement, the model, the day, the budget the harness reports, and the environment. */
export interface SlotInputs {
  readonly workspace: string;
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

/** A prompt with its slot values marked: what the probe records before the two-run diff adds the unstable spans. */
export type MarkedPrompt = Pick<Prompt, "text" | "slots">;

/** A profile prompt with its slots filled, the unstable spans moved to the filled text's offsets. */
export interface FilledPrompt {
  readonly text: string;
  readonly unstable: readonly Span[];
}

interface Match {
  readonly name: SlotName;
  readonly start: number;
  readonly end: number;
}

/** The rule of every slot, in the order the profile lists them. */
export const SLOT_RULES: Readonly<Record<SlotName, SlotRule>> = {
  cwd: { note: "the workspace path the session claims", value: (inputs) => inputs.workspace },
  home: { note: "the harness home path", value: (inputs) => inputs.home },
  model: { note: "the model id the harness asks for", value: (inputs) => inputs.model },
  date: { note: "the day as YYYY-MM-DD", value: (inputs) => inputs.date },
  os: { note: "the platform name node reports", value: () => platform() },
  shell: {
    note: "the login shell's name, from SHELL",
    value: (inputs) => {
      const shell = inputs.env.SHELL;
      return shell === undefined || shell === "" ? undefined : basename(shell);
    },
  },
  git: {
    note: "whether the workspace holds a .git entry, as true or false",
    value: (inputs) => String(existsSync(join(inputs.workspace, ".git"))),
  },
  "token-budget": {
    note: "the context budget the harness reports, in tokens",
    value: (inputs) => (inputs.tokenBudget === undefined ? undefined : String(inputs.tokenBudget)),
  },
};

function marker(name: SlotName): string {
  return `{${name}}`;
}

// The markers of the slots a prompt lists, as one pattern; a literal brace word for any other name is text.
function markerPattern(slots: readonly SlotName[]): RegExp {
  return new RegExp(`\\{(${slots.join("|")})\\}`, "g");
}

// A Partial record may carry a key with no value; only the string values are slot values.
function slotEntries(values: SlotValues): [SlotName, string][] {
  return Object.entries(values).filter(
    (entry): entry is [SlotName, string] => typeof entry[1] === "string",
  );
}

// A bounded occurrence: a word character on either side means the value is part of a longer word or path.
function occurrences(text: string, name: SlotName, value: string): Match[] {
  const matches: Match[] = [];

  for (let at = text.indexOf(value); at !== -1; at = text.indexOf(value, at + 1)) {
    const end = at + value.length;
    if (!WORD.test(text[at - 1] ?? "") && !WORD.test(text[end] ?? ""))
      matches.push({ name, start: at, end });
  }

  return matches;
}

// Earlier matches first, and at one start the longer value, so a home that prefixes the workspace loses to it;
// a match inside one already taken is dropped, so no value is read inside another's marker.
function disjoint(matches: readonly Match[]): Match[] {
  const ordered = [...matches].sort((a, b) => a.start - b.start || b.end - a.end);
  const kept: Match[] = [];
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
  const values: Partial<Record<SlotName, string>> = {};

  for (const name of SLOT_NAMES) {
    const value = SLOT_RULES[name].value(inputs);
    if (value !== undefined && value !== "") values[name] = value;
  }

  return values;
}

/**
 * Mark every slot value that occurs in a live prompt, in one pass over the text.
 *
 * @returns the prompt with each occurrence replaced by its `{name}` marker, and the slots found, in rule order
 * @throws {Error} a value is empty, or the prompt already contains a marker, which a filled prompt could not
 *   tell from the slot
 */
export function findSlots(text: string, values: SlotValues): MarkedPrompt {
  const entries = slotEntries(values);
  const empty = entries.find(([, value]) => value === "");
  if (empty !== undefined) throw new Error(`the ${empty[0]} slot has an empty value`);

  const present = SLOT_NAMES.find((name) => text.includes(marker(name)));
  if (present !== undefined) {
    throw new Error(`the prompt contains the literal marker ${marker(present)}`);
  }

  const matches = disjoint(entries.flatMap(([name, value]) => occurrences(text, name, value)));
  let marked = "";
  let from = 0;
  for (const match of matches) {
    marked += text.slice(from, match.start) + marker(match.name);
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
 * @throws {Error} a slot the prompt lists has no value here, or an empty one
 */
export function fillSlots(prompt: MarkedPrompt, values: SlotValues): string {
  if (prompt.slots.length === 0) return prompt.text;

  const filled: Partial<Record<SlotName, string>> = {};
  for (const name of prompt.slots) {
    const value = values[name];
    if (value === undefined) {
      throw new Error(`no value for the ${name} slot: ${SLOT_RULES[name].note}`);
    }

    if (value === "") throw new Error(`the ${name} slot has an empty value`);

    filled[name] = value;
  }

  return prompt.text.replace(
    markerPattern(prompt.slots),
    (whole, name: SlotName) => filled[name] ?? whole,
  );
}

function fillLeaf(value: unknown, prompt: MarkedPrompt, values: SlotValues): unknown {
  if (typeof value === "string") return fillSlots({ ...prompt, text: value }, values);

  if (Array.isArray(value)) return value.map((item) => fillLeaf(item, prompt, values));

  if (isJsonObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, fillLeaf(item, prompt, values)]),
    );
  }

  return value;
}

/**
 * Fill the slots in every string of a derived request: the markers sit wherever the profile put them, the system
 * prompt and the injected blocks alike.
 *
 * @throws {Error} a slot the profile lists has no value here, or an empty one
 */
export function fillRequest(
  request: Request,
  slots: readonly SlotName[],
  values: SlotValues,
): Request {
  return fillLeaf(request, { text: "", slots }, values) as Request;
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

/**
 * Fill a profile prompt's slots and carry its unstable spans along, piece by piece, so each span still names the
 * text the harness varies.
 *
 * @throws {Error} a slot the prompt lists has no value here or an empty one, or an unstable span cuts through a
 *   marker
 */
export function fillPrompt(prompt: Prompt, values: SlotValues): FilledPrompt {
  const cut = prompt.slots.length === 0 ? undefined : straddled(prompt);
  if (cut !== undefined) throw new Error(`an unstable span cuts the ${cut} marker`);

  const fill = (text: string): string => fillSlots({ text, slots: prompt.slots }, values);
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
