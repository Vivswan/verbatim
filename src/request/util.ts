// Shared by the three dialects: a reader that takes typed values off a wire object and hands back the keys it did
// not take (the extras), a writer that puts the neutral fields over the extras, the rule for a provider spelling
// kept for fidelity, the content and arguments spellings every provider shares, and the data URL form two
// providers use for an inline image.

import { isDeepStrictEqual } from "node:util";
import { isUndefined, omit, omitBy } from "es-toolkit";
import { find } from "tree-visit";
import { dataUrlOf } from "../shared/data-url.ts";
import {
  isJsonObject,
  isNumberLiteral,
  type JsonObject,
  type JsonValue,
  parsedObject,
} from "../shared/json.ts";
import type {
  DialectName,
  Extras,
  ImageSource,
  Metrics,
  NamedSpan,
  Part,
  Request,
  ResultPart,
  Role,
  TextPart,
  ToolCallArguments,
} from "./records.ts";

// What the equality walk puts where two JSON values differ in shape, so the find stops there.
const DIFFERENT = Symbol("different");

/** A pair of JSON values the equality walk compares, or the mark where a pair differed. */
type Compared = readonly [JsonValue, JsonValue] | typeof DIFFERENT;

/**
 * A run of consecutive content parts, or one part of another kind, in the order the message holds them; a part of
 * another kind is what separates one run from the next.
 */
export type PartRun<C extends Part> =
  | { readonly kind: "run"; readonly parts: readonly C[] }
  | { readonly kind: "part"; readonly part: Part };

/** A part with its index in its message. */
export interface IndexedPart {
  readonly index: number;
  readonly part: Part;
}

/** The wire key names of one OpenAI usage object: the two counts and the two detail objects under them. */
export interface UsageKeys {
  readonly input: string;
  readonly output: string;
  readonly inputDetails: string;
  readonly outputDetails: string;
}

/** A text with the stamps a writer laid in it, as a text part carries them. */
export interface StampedText {
  readonly text: string;
  readonly stamps: readonly NamedSpan[];
}

// The roles the OpenAI pair gives the harness's own messages beside the neutral two; the dialects keep them in the
// extras, and Anthropic takes such a turn in its system field or as its system turn.
const INSTRUCTION_ROLES = ["system", "developer"] as const;

/** One of the instruction roles. */
export type InstructionRole = (typeof INSTRUCTION_ROLES)[number];

/** Whether a wire value is one of the instruction roles. */
export function isInstructionRole(value: unknown): value is InstructionRole {
  return INSTRUCTION_ROLES.some((role) => role === value);
}

// No effect Schema.Struct over the wire object: its ParseOptions.onExcessProperty is ignore or error, never a keep,
// and decoding keeps no key order, so `rest()`, the unconsumed keys in wire order, has no home there.
/**
 * Typed reads off one wire object. A read consumes its key; `rest()` is every key no read consumed. A null under an
 * optional key reads as absent and is not consumed, so it stays in the extras and render reproduces it.
 */
export class WireReader {
  readonly #object: JsonObject;
  readonly #context: string;
  readonly #consumed = new Set<string>();

  constructor(value: unknown, context: string) {
    if (!isJsonObject(value)) throw new Error(`${context}: expected an object`);

    this.#object = value;
    this.#context = context;
  }

  /** Marks keys as consumed without reading them: discriminators the neutral kind already carries. */
  skip(...keys: readonly string[]): void {
    for (const key of keys) this.#consumed.add(key);
  }

  #present(key: string): boolean {
    return this.#object[key] !== undefined && this.#object[key] !== null;
  }

  /** The value under key, left unconsumed: for choosing how to read it. */
  peek(key: string): JsonValue | undefined {
    return this.#object[key];
  }

  /** The value under key, consumed as is. */
  value(key: string): JsonValue | undefined {
    this.#consumed.add(key);
    return this.#object[key];
  }

  /** The string under a required key, left unconsumed: for a spelling render may write back as it was. */
  peekString(key: string): string {
    const value = this.peek(key);
    if (typeof value !== "string") throw new Error(`${this.#context}: ${key} must be a string`);

    return value;
  }

  /** The string under a required key. */
  string(key: string): string {
    this.#consumed.add(key);

    return this.peekString(key);
  }

  /** The number under a required key; a literal outside the safe range is refused by its text, the field keeping no spelling. */
  number(key: string): number {
    const value = this.value(key);
    if (isNumberLiteral(value)) {
      throw new Error(
        `${this.#context}: ${key} is ${value.rawJSON}, a number literal outside the safe range`,
      );
    }

    if (typeof value !== "number") throw new Error(`${this.#context}: ${key} must be a number`);

    return value;
  }

  /** The string under an optional key, or none when absent or null. */
  optionalString(key: string): string | undefined {
    if (!this.#present(key)) return undefined;

    return this.string(key);
  }

  /** The number under an optional key, or none when absent or null. */
  optionalNumber(key: string): number | undefined {
    if (!this.#present(key)) return undefined;

    return this.number(key);
  }

  /** The boolean under an optional key, or none when absent or null. */
  optionalBoolean(key: string): boolean | undefined {
    if (!this.#present(key)) return undefined;

    const value = this.value(key);
    if (typeof value !== "boolean") throw new Error(`${this.#context}: ${key} must be a boolean`);

    return value;
  }

  /** The object under a required key. */
  object(key: string): JsonObject {
    const value = this.value(key);
    if (!isJsonObject(value)) throw new Error(`${this.#context}: ${key} must be an object`);

    return value;
  }

  /** The object under an optional key, or none when absent or null. */
  optionalObject(key: string): JsonObject | undefined {
    if (!this.#present(key)) return undefined;

    return this.object(key);
  }

  /** The list under a required key; absent, null, or anything but a list refuses. */
  requiredList(key: string): readonly JsonValue[] {
    const value = this.value(key);
    if (!Array.isArray(value)) throw new Error(`${this.#context}: ${key} must be a list`);

    return value;
  }

  /** The list under an optional key, or none when absent or null; an empty list is a list. */
  optionalList(key: string): readonly JsonValue[] | undefined {
    if (!this.#present(key)) return undefined;

    return this.requiredList(key);
  }

  /**
   * The list under an optional key the record has no place to mark present-and-empty: an empty one stays in the
   * extras, which render writes only where the record puts nothing.
   */
  listOrExtra(key: string): readonly JsonValue[] {
    const value = this.peek(key);
    if (value === undefined || value === null) return [];

    if (!Array.isArray(value)) throw new Error(`${this.#context}: ${key} must be a list`);

    if (value.length > 0) this.#consumed.add(key);

    return value;
  }

  /** Every key no read consumed, in wire order. omit spreads the object, so an own "__proto__" key survives. */
  rest(): Extras {
    return omit(this.#object, [...this.#consumed]);
  }
}

/** The side a provider role speaks for: assistant, or user for every other role. */
function neutralRoleOf(role: string): Role {
  return role === "assistant" ? "assistant" : "user";
}

/** The neutral role of a wire message; a role outside the neutral pair reads as user and stays in the extras. */
export function neutralRole(read: WireReader): Role {
  const role = read.peek("role");
  if (typeof role !== "string") throw new Error("message: role must be a string");

  if (role !== "user" && role !== "assistant") return "user";

  read.skip("role");

  return role;
}

/** The value under key taken out of the extras, and the extras without it. */
function takeExtra(extras: Extras | undefined, key: string): [JsonValue | undefined, Extras] {
  const { [key]: value, ...rest } = extras ?? {};

  return [value, rest];
}

/**
 * A provider spelling kept in the extras under key, taken out of them: returned while it still reads as the current
 * neutral value by `agrees`, else none, so a caller's edit of the neutral field wins over the spelling.
 */
export function takeRetained(
  extras: Extras | undefined,
  key: string,
  agrees: (kept: JsonValue) => boolean,
): [JsonValue | undefined, Extras] {
  const [kept, rest] = takeExtra(extras, key);
  if (kept === undefined || !agrees(kept)) return [undefined, rest];

  return [kept, rest];
}

/** The role to write for a message: the provider's own while it still speaks for the neutral role, else that role. */
export function takeRole(extras: Extras | undefined, role: Role): [string, Extras] {
  const [kept, rest] = takeRetained(
    extras,
    "role",
    (value) => typeof value === "string" && neutralRoleOf(value) === role,
  );

  return [typeof kept === "string" ? kept : role, rest];
}

/** The outer rest with the inner object's rest nested under its key, so render can put each key back where it was. */
export function nestedRest(outer: WireReader, key: string, inner: WireReader): Extras {
  const innerRest = inner.rest();
  if (Object.keys(innerRest).length === 0) return outer.rest();

  return { ...outer.rest(), [key]: innerRest };
}

/** The extras nested under key, and the others, for render to spread at their two levels. */
export function splitExtras(extras: Extras | undefined, key: string): [Extras, Extras] {
  const [inner, outer] = takeExtra(extras, key);
  if (!isJsonObject(inner)) return [{}, extras ?? {}];

  return [inner, outer];
}

/**
 * The guard at the head of every render: a render writes the request's extras as they are, so a request of another
 * dialect, whose extras are that dialect's words, goes through `translate` first.
 *
 * @throws {Error} the request's dialect is not `name`
 */
export function ownDialect(request: Request, name: DialectName): void {
  if (request.dialect !== name) {
    throw new Error(`a ${request.dialect} request renders through ${name} only after translate`);
  }
}

/** Whether the record carries any extras; `withExtras` never attaches an empty object, and this is the one check. */
export function hasExtras(record: { readonly extras?: Extras }): boolean {
  return record.extras !== undefined && Object.keys(record.extras).length > 0;
}

/** The extras, then the fields with undefined ones dropped written over them, so a field a caller set wins. */
export function wire(
  fields: Readonly<Record<string, JsonValue | undefined>>,
  extras: Extras = {},
): JsonObject {
  const defined = Object.entries(fields).filter(
    (entry): entry is [string, JsonValue] => entry[1] !== undefined,
  );

  return { ...extras, ...Object.fromEntries(defined) };
}

/** The record with its undefined fields dropped, so an absent optional never shows as a key; es-toolkit's omitBy under the record's own type, since every caller builds the record with its optionals typed as absent. */
export function compact<T extends object>(record: T): T {
  return omitBy(record as Record<string, unknown>, isUndefined) as T;
}

/** The content under a required key: bare text as one text part, or a list of blocks each read by parseBlock. */
export function requiredContent<T>(
  read: WireReader,
  key: string,
  parseBlock: (block: JsonValue) => T,
): readonly (T | ResultPart)[] {
  if (typeof read.peek(key) === "string") return [{ type: "text", text: read.string(key) }];

  return read.requiredList(key).map(parseBlock);
}

/** The content under an optional key, or none when absent or null. */
export function optionalContent<T>(
  read: WireReader,
  key: string,
  parseBlock: (block: JsonValue) => T,
): readonly (T | ResultPart)[] | undefined {
  if (typeof read.peek(key) === "string") return [{ type: "text", text: read.string(key) }];

  return read.optionalList(key)?.map(parseBlock);
}

/**
 * A call's arguments off its reader, in the form the text takes: the object it encodes, the text left in the
 * extras for render to write back as it was; else the text itself as the model wrote it, taken off the reader.
 */
export function readArguments(read: WireReader, id: string): ToolCallArguments {
  const text = read.peek("arguments");
  if (typeof text !== "string") throw new Error(`call "${id}": arguments must be a string`);

  const parsed = parsedObject(text);
  if (parsed !== undefined) return { arguments: parsed };

  read.skip("arguments");

  return { arguments_text: text };
}

/** The refusal of a dialect that carries arguments as an object alone, naming the call whose arguments are text. */
export function argumentsTextRefusal(dialect: string, id: string): Error {
  return new Error(
    `${dialect}: call "${id}" carries arguments that are not a JSON object; only the Responses dialect carries the text`,
  );
}

/** Whether a JSON text still encodes the arguments object; a text that is no JSON object encodes nothing. */
export function encodes(text: string, arguments_: JsonObject): boolean {
  const parsed = parsedObject(text);

  return parsed !== undefined && sameJson(parsed, arguments_);
}

/**
 * Whether two JSON values are the same: a negative zero is no zero, and a kept literal reads by its text.
 * tree-visit walks the pairs from its own stack, since an arguments object may nest past the engine's, and stops at
 * the first pair of different shapes.
 * Not neotraverse's equal or es-toolkit's isEqual and isEqualWith; what each gets wrong, and what answers here:
 *   {n: 0} against {n: -0}                   -> one value to equal and isEqual (SameValueZero); Object.is at the leaf
 *   a kept literal against a plain {rawJSON} -> one value to equal and isEqual (same properties); a shape of its own
 *   a hundred thousand nested objects        -> RangeError from all three; true from the explicit stack
 */
export function sameJson(a: JsonValue, b: JsonValue): boolean {
  const different = find<Compared>([a, b], {
    getChildren: pairsOf,
    predicate: (compared) => compared === DIFFERENT,
    reuseIndexPath: true,
  });

  return different === undefined;
}

// A pair's children for the walk: the pairs of children two values of one shape hold, or the one mark where the
// shapes differ, which has none.
function pairsOf(compared: Compared): Compared[] {
  if (compared === DIFFERENT) return [];

  return sameShape(compared[0], compared[1]) ?? [DIFFERENT];
}

// The pairs of children two JSON values of one shape hold, or none where the shapes differ: lists by index, objects
// by key, and the leaves (a scalar, a kept literal) with no children where node's deep-strict equality holds (a
// scalar by Object.is, so a negative zero is no zero; a literal by its text, two readings being distinct objects).
function sameShape(left: JsonValue, right: JsonValue): [JsonValue, JsonValue][] | undefined {
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length
      ? left.map((item, index) => [item, right[index] as JsonValue])
      : undefined;
  }
  if (isJsonObject(left) && isJsonObject(right)) {
    const keys = Object.keys(left);
    if (
      keys.length !== Object.keys(right).length ||
      !keys.every((key) => Object.hasOwn(right, key))
    ) {
      return undefined;
    }

    return keys.map((key) => [left[key] as JsonValue, right[key] as JsonValue]);
  }
  if (Array.isArray(left) || Array.isArray(right) || isJsonObject(left) || isJsonObject(right)) {
    return undefined;
  }

  return isDeepStrictEqual(left, right) ? [] : undefined;
}

/**
 * An object's arguments as JSON text, and the extras without the kept text: the provider's own text while it still
 * encodes the object, since a fresh encoding would lose its spacing and the precision of an integer outside the
 * safe range; a fresh encoding when the part was built or changed.
 */
export function argumentsText(
  arguments_: JsonObject,
  extras: Extras | undefined,
): [string, Extras] {
  const [kept, rest] = takeRetained(
    extras,
    "arguments",
    (value) => typeof value === "string" && encodes(value, arguments_),
  );

  return [typeof kept === "string" ? kept : JSON.stringify(arguments_), rest];
}

/**
 * A base64 data URL naming a media type becomes inline base64 under that type, its payload as spelled; any other
 * URL stays a reference, a data URL with no media type or none in base64 among them.
 */
export function imageSourceFromUrl(url: string): ImageSource {
  const parsed = dataUrlOf(url);
  if (parsed?.media === undefined || !parsed.base64) return { kind: "url", url };

  return { kind: "base64", media_type: parsed.media, data: parsed.payload };
}

/** The image as the URL form two providers take: a data URL for inline base64, the reference as is. */
function urlFromImageSource(source: ImageSource): string {
  if (source.kind === "url") return source.url;

  return `data:${source.media_type};base64,${source.data}`;
}

/**
 * The image source under key: the URL as `imageSourceFromUrl` reads it, left in the extras as the provider's
 * spelling where render would spell its source otherwise (the flag's case, a parameter, an escape), for `imageUrl`
 * to write back as it was.
 */
export function readImageSource(read: WireReader, key: string): ImageSource {
  const url = read.peekString(key);
  const source = imageSourceFromUrl(url);
  if (urlFromImageSource(source) === url) read.skip(key);

  return source;
}

/**
 * The URL to write for an image, and the extras without the kept one: the provider's own spelling under key while
 * it still reads as the source, else render's own.
 */
export function imageUrl(
  source: ImageSource,
  extras: Extras | undefined,
  key: string,
): [string, Extras] {
  const [kept, rest] = takeRetained(
    extras,
    key,
    (value) => typeof value === "string" && isDeepStrictEqual(imageSourceFromUrl(value), source),
  );

  return [typeof kept === "string" ? kept : urlFromImageSource(source), rest];
}

/**
 * A tool result's string content as a harness leaves it before a reminder it folds in after a blank line: trimmed
 * at both ends (measured: a `cat -n` result's leading spaces went with the fold). A plug-in's derive folds with it,
 * and the profile check lifts a folded piece off a result by it, so a swapped batch reads as a reorder.
 */
export function atFoldSeam(content: string): string {
  return content.trim();
}

/** The text of a content that is one text part carrying nothing else: the one a provider also spells as a bare string. */
export function bareText(parts: readonly Part[]): string | undefined {
  const [only] = parts;
  if (parts.length !== 1 || only === undefined || only.type !== "text") return undefined;

  if (hasExtras(only)) return undefined;

  return only.text;
}

/**
 * The parts grouped as the two OpenAI dialects lay a message out, each with its index: a run of consecutive content
 * parts is one group, any other part a group of its own, in order; no groups for no parts.
 */
export function partGroups(
  parts: readonly Part[],
  isContent: (part: Part) => boolean,
): IndexedPart[][] {
  const groups: IndexedPart[][] = [];
  let pending: IndexedPart[] = [];
  for (const [index, part] of parts.entries()) {
    if (isContent(part)) {
      pending.push({ index, part });
      continue;
    }

    if (pending.length > 0) {
      groups.push(pending);
      pending = [];
    }

    groups.push([{ index, part }]);
  }

  if (pending.length > 0) groups.push(pending);

  return groups;
}

/** The parts grouped into runs of content parts, every other part standing alone, in order. */
export function partRuns<C extends Part>(
  parts: readonly Part[],
  isContent: (part: Part) => part is C,
): PartRun<C>[] {
  return partGroups(parts, isContent).flatMap((group): PartRun<C>[] => {
    const run = group.map((entry) => entry.part).filter(isContent);
    if (run.length === group.length) return [{ kind: "run", parts: run }];

    return group.map(({ part }) => ({ kind: "part", part }));
  });
}

/** The metrics of an OpenAI usage object read under the given keys; a missing detail count reads as zero. */
export function parseOpenaiUsage(value: unknown, keys: UsageKeys): Metrics {
  const read = new WireReader(value, "usage");
  const input = new WireReader(read.optionalObject(keys.inputDetails) ?? {}, "usage");
  const output = new WireReader(read.optionalObject(keys.outputDetails) ?? {}, "usage");

  return {
    input_tokens: read.number(keys.input),
    output_tokens: read.number(keys.output),
    cache_read_tokens: input.optionalNumber("cached_tokens") ?? 0,
    cache_write_tokens: input.optionalNumber("cache_write_tokens") ?? 0,
    reasoning_tokens: output.optionalNumber("reasoning_tokens") ?? 0,
  };
}

/** The OpenAI usage object under the given keys, in its full shape: Metrics carries no extras to reproduce a sparser one. */
export function renderOpenaiUsage(metrics: Metrics, keys: UsageKeys): JsonObject {
  return {
    [keys.input]: metrics.input_tokens,
    [keys.output]: metrics.output_tokens,
    total_tokens: metrics.input_tokens + metrics.output_tokens,
    [keys.inputDetails]: {
      cached_tokens: metrics.cache_read_tokens,
      cache_write_tokens: metrics.cache_write_tokens,
    },
    [keys.outputDetails]: { reasoning_tokens: metrics.reasoning_tokens },
  };
}

/** `token` as a stamped text, the whole of it one stamp of `kind`. */
export function stampedText(token: string, kind: string): StampedText {
  return { text: token, stamps: [{ start: 0, end: token.length, kind }] };
}

/** The pieces joined in order, a bare string stamped nowhere, each piece's stamps moved past the text before it. */
export function joinedText(...pieces: readonly (string | StampedText)[]): StampedText {
  let text = "";
  const stamps: NamedSpan[] = [];
  for (const piece of pieces) {
    if (typeof piece === "string") {
      text += piece;
      continue;
    }
    const moved = text.length;
    stamps.push(
      ...piece.stamps.map((stamp) => ({
        ...stamp,
        start: stamp.start + moved,
        end: stamp.end + moved,
      })),
    );
    text += piece.text;
  }

  return { text, stamps };
}

/** A text part of `stamped`, its stamps on it where it has any. */
export function stampedPart(stamped: StampedText): TextPart {
  return stamped.stamps.length === 0
    ? { type: "text", text: stamped.text }
    : { type: "text", text: stamped.text, stamps: stamped.stamps };
}

/** The text of the tool result `callId` in `request`, its text parts joined; nothing where no message carries one. */
export function toolResultText(request: Request, callId: string): string | undefined {
  for (const message of request.messages ?? []) {
    for (const part of message.parts) {
      if (part.type !== "tool_result" || part.call_id !== callId) continue;

      return (part.parts ?? [])
        .filter((inner) => inner.type === "text")
        .map((inner) => inner.text)
        .join("");
    }
  }

  return undefined;
}
