// A request in another dialect's words. The neutral fields are the places every dialect shares, and what a source
// dialect kept in a record's extras is its own vocabulary. A translation starts every record from empty extras and
// adds what a rule makes of each source key: a spelling of a neutral field goes in silence, a key with a rule for
// the pair is mapped, and every other key is dropped by its path on the caller's request and listed. So is an opaque
// record, a part kind the target cannot take, and a neutral field the target has no place for. A field the target
// shape requires is refused, never invented.
// jsonc-parser's main is its UMD build, whose factory requires its modules at run time, so the ESM entry.
import { visit as scanJson } from "jsonc-parser/lib/esm/main.js";
import { compareNumber } from "lossless-json";
import { visit } from "tree-visit";
import type { Mutable } from "../atif/document/util.ts";
import { type FieldKey, fieldPath } from "../harnesses/contract/paths.ts";
import { refuseField, refuseKeys, type UnsupportedField } from "../harnesses/contract/records.ts";
import { isJsonObject, type JsonObject, type JsonValue } from "../shared/json.ts";
import { spellsBlockText } from "./openai-chat.ts";
import {
  callsOrigin,
  type DialectName,
  type Extras,
  type FunctionTool,
  type ImagePart,
  type Message,
  type OpaquePart,
  type Origin,
  type Params,
  type Part,
  type ReasoningParams,
  type Request,
  type ResultPart,
  type Role,
  type SystemBlock,
  type Tool,
  type ToolCallPart,
  type ToolResultPart,
} from "./records.ts";
import { compact, encodes, isInstructionRole, takeRole } from "./util.ts";

/**
 * A request in the target's words; what of the source's it could not carry, by path on the request given; and what
 * it carried otherwise than given (a result moved to its call's turn, a call id or tool name respelled), by path.
 */
export interface Translated {
  readonly request: Request;
  readonly dropped: readonly UnsupportedField[];
  readonly mapped: readonly UnsupportedField[];
}

/** The keys of a path on the request given. */
type Keys = readonly FieldKey[];

// Where an extras key sits: the record kind its rules and spellings are read by.
type Site =
  | "params"
  | "reasoning"
  | "system"
  | "tool"
  | "message"
  | "text"
  | "image"
  | "tool_call"
  | "tool_result";

// What a rule reads beside the value: the pair, whether the key sat inside a chat wrapper, the function tools that
// stand in the target, and the list to drop a key the rule sets aside into, by keys or as entries already named.
interface RuleContext {
  readonly from: DialectName;
  readonly to: DialectName;
  readonly wrapped: boolean;
  readonly names: ReadonlySet<string>;
  readonly toolNames: ReadonlyMap<string, string>;
  drop(keys: Keys, why: string): void;
  report(fields: readonly UnsupportedField[]): void;
}

// One rule: the extras the target gets for a source key, none where the pair has no rule, empty where the key is
// the source's spelling of an absence or of what the target's own field already says.
type Rule = (value: JsonValue, keys: Keys, context: RuleContext) => Extras | undefined;

// A tool choice in neutral terms, read from any dialect's spelling and written in any other's.
type Choice =
  | { readonly kind: "auto" | "none" | "required" }
  | { readonly kind: "named"; readonly name: string };

// A choice as read: the choice, and the keys of its object the source's spelling does not account for, each named
// as the entry it is listed by when the choice stands.
interface ReadChoice {
  readonly choice: Choice;
  readonly strays: readonly UnsupportedField[];
}

/** A located part's path on the request given: its message index, then its part index. */
type LocatedPath = readonly ["messages", number, "parts", number];

/**
 * A translated part with its path on the request given, so a pass after the walk lists it by the caller's path
 * wherever it then sits.
 */
interface Located {
  readonly part: Part;
  readonly path: LocatedPath;
  readonly origin?: Origin;
}

/**
 * A translated message as its shell and its located parts, with its index on the request given and the indices of
 * every message merged into it; the message is made once the passes after the walk are done.
 */
interface Placed {
  readonly at: number;
  readonly shell: Omit<Message, "parts">;
  readonly parts: readonly Located[];
  readonly members: readonly number[];
}

// A call's id and the located result it claims.
interface Claim {
  readonly id: string;
  readonly result: Located;
}

/** A turn's kind for the passes after the walk: an instruction turn is neither a user nor an assistant one. */
type Kind = Role | "instruction";

// The keys each dialect's parser leaves in the extras as its own spelling of a neutral field, which its render
// regenerates: dropped in silence, since the target spells the same field its own way.
const SPELLINGS: { readonly [D in DialectName]: Partial<Record<Site, readonly string[]>> } = {
  anthropic: {
    system: ["type"],
    tool: ["type"],
    text: ["type"],
    image: ["type"],
    tool_call: ["type"],
    tool_result: ["type"],
  },
  "openai-responses": {
    params: ["input"],
    tool: ["type"],
    message: ["type"],
    text: ["type"],
    image: ["type"],
    tool_call: ["type", "arguments"],
    tool_result: ["type"],
  },
  "openai-chat": {
    message: ["content"],
    text: ["type"],
    image: ["type"],
    tool_call: ["type"],
    tool: ["type"],
  },
};

// The chat spellings that wrap a record's own fields in an object: its known fields are spellings too, a key with a
// rule is mapped from inside it, and any other key inside is listed under it.
const WRAPPERS: Partial<
  Record<Site, { readonly key: string; readonly spelled: readonly string[] }>
> = {
  tool_call: { key: "function", spelled: ["name", "arguments"] },
  tool: { key: "function", spelled: ["name", "description", "parameters"] },
  image: { key: "image_url", spelled: ["url"] },
};

// The keys of a chat system message's content part the block's text already carries.
const SYSTEM_PART_SPELLED: readonly string[] = ["type", "text"];

const OPENAI: readonly DialectName[] = ["openai-responses", "openai-chat"];

// The params keys a dialect keeps in its extras that are the neutral field under another name: Anthropic's
// temperature, which its Messages API no longer takes, and chat's legacy token limit; a translation reads each into
// the neutral field where the request names none.
const NEUTRALIZED: { readonly [D in DialectName]?: readonly ("temperature" | "max_tokens")[] } = {
  anthropic: ["temperature"],
  "openai-chat": ["max_tokens"],
};

// The most stop sequences the Chat Completions API takes.
const CHAT_STOP_LIMIT = 4;

// The turn a call and a result belong to for Anthropic and chat, which take each nowhere else; an instruction turn
// is neither.
const TURNS: Partial<
  Record<Part["type"], { readonly role: Message["role"]; readonly turn: string }>
> = {
  tool_call: { role: "assistant", turn: "an assistant turn" },
  tool_result: { role: "user", turn: "a user turn" },
};

// The image detail levels the OpenAI pair names.
const DETAILS: ReadonlySet<string> = new Set(["low", "high", "auto", "original"]);

// Why a result no call claims goes, why a setting that needs tools goes where none stand, and why an empty text
// goes toward Anthropic.
const UNPAIRED_RESULT =
  "a result answering no call before it, or a second one for a call, which this translation places nowhere";
const NEEDS_TOOLS = "a setting that needs tools, where the request sends none";
const STRICT_DEFAULT =
  "a function tool with no strict, which chat reads as false and the openai-responses shape as strict where the schema allows, so false is spelled";
const BLANK_TEXT = "a text of whitespace alone, which the anthropic shape refuses";

// The key a dialect's call names the declaration it belongs to by, beyond its own name: a Responses namespace, an
// Anthropic toolset; chat has none.
const QUALIFIER: { readonly [D in DialectName]?: string } = {
  "openai-responses": "namespace",
  anthropic: "toolset_name",
};

// The dialects whose shape pairs a call with its results in the message right after the call's turn.
const PAIRING: readonly DialectName[] = ["anthropic", "openai-chat"];

// The turns each dialect's API reads as one where they are adjacent: Anthropic combines consecutive user and
// consecutive assistant messages, chat holds one assistant message per turn, Responses takes items as given.
const MERGED: { readonly [D in DialectName]: readonly Kind[] } = {
  anthropic: ["user", "assistant"],
  "openai-chat": ["assistant"],
  "openai-responses": [],
};

// The turns an image may sit in: chat takes one in user content alone, Responses in anything but an assistant
// message (whose content is output_text or refusal alone), Anthropic in any.
const IMAGE_TURNS: { readonly [D in DialectName]: readonly Kind[] } = {
  anthropic: ["user", "assistant", "instruction"],
  "openai-chat": ["user"],
  "openai-responses": ["user", "instruction"],
};

// The most messages the Anthropic Messages API takes.
const ANTHROPIC_MESSAGE_LIMIT = 100_000;

// What a dialect's reference requires of a call id and of a tool declaration's name: Anthropic ids and names of
// letters, digits, underscores, and hyphens (a name at most 128 of them), Responses call ids of one to 64 characters
// and names of those letters at most 128, chat names of them at most 64; chat's call ids state no rule. A call's
// name takes its declaration's grammar, so the two spell alike.
const LETTERS = /^[a-zA-Z0-9_-]+$/;
interface Spelling {
  readonly lettered: boolean;
  readonly limit: number;
}
const ID_SPELLING: { readonly [D in DialectName]: Spelling } = {
  anthropic: { lettered: true, limit: Number.POSITIVE_INFINITY },
  "openai-chat": { lettered: false, limit: Number.POSITIVE_INFINITY },
  "openai-responses": { lettered: false, limit: 64 },
};
const NAME_SPELLING: { readonly [D in DialectName]: Spelling } = {
  anthropic: { lettered: true, limit: 128 },
  "openai-chat": { lettered: true, limit: 64 },
  "openai-responses": { lettered: true, limit: 128 },
};

// The dialects whose reference gives a call id at least one character.
const ID_REQUIRED: readonly DialectName[] = ["anthropic", "openai-responses"];

// The OpenAI pair's words for a choice that names no tool, and Anthropic's type for each.
const CHOICE_WORDS: { readonly [W in Exclude<Choice["kind"], "named">]: string } = {
  auto: "auto",
  none: "none",
  required: "any",
};

function foreignKey({ from, to }: RuleContext): string {
  return `a key of the ${from} shape, which no rule carries into the ${to} shape`;
}

function isWord(value: JsonValue): value is Exclude<Choice["kind"], "named"> {
  return typeof value === "string" && Object.hasOwn(CHOICE_WORDS, value);
}

// The keys of an object beyond the ones named, each listed under `keys` with the one reason.
function straysOf(
  value: JsonObject,
  known: readonly string[],
  keys: Keys,
  why: string,
): UnsupportedField[] {
  const out: UnsupportedField[] = [];
  refuseKeys(out, value, known, keys, why);

  return out;
}

// Anthropic's tool_choice object: auto, any, none, and a named tool; any other shape has no reading.
function readAnthropicChoice(value: JsonValue, keys: Keys, why: string): ReadChoice | undefined {
  if (!isJsonObject(value)) return undefined;
  if (value.type === "auto" || value.type === "none") {
    return { choice: { kind: value.type }, strays: straysOf(value, ["type"], keys, why) };
  }
  if (value.type === "any") {
    return { choice: { kind: "required" }, strays: straysOf(value, ["type"], keys, why) };
  }
  if (value.type === "tool" && typeof value.name === "string") {
    return {
      choice: { kind: "named", name: value.name },
      strays: straysOf(value, ["type", "name"], keys, why),
    };
  }

  return undefined;
}

// The Responses tool_choice: one of the three words, or a function named beside its type.
function readResponsesChoice(value: JsonValue, keys: Keys, why: string): ReadChoice | undefined {
  if (isWord(value)) return { choice: { kind: value }, strays: [] };
  if (!isJsonObject(value) || value.type !== "function" || typeof value.name !== "string") {
    return undefined;
  }

  return {
    choice: { kind: "named", name: value.name },
    strays: straysOf(value, ["type", "name"], keys, why),
  };
}

// The chat tool_choice: one of the three words, or a function named inside its wrapper, whose other keys are strays.
function readChatChoice(value: JsonValue, keys: Keys, why: string): ReadChoice | undefined {
  if (isWord(value)) return { choice: { kind: value }, strays: [] };
  if (!isJsonObject(value) || value.type !== "function") return undefined;

  const wrapper = value.function;
  if (!isJsonObject(wrapper) || typeof wrapper.name !== "string") return undefined;

  return {
    choice: { kind: "named", name: wrapper.name },
    strays: [
      ...straysOf(value, ["type", "function"], keys, why),
      ...straysOf(wrapper, ["name"], [...keys, "function"], why),
    ],
  };
}

function readChoice(
  value: JsonValue,
  from: DialectName,
  keys: Keys,
  why: string,
): ReadChoice | undefined {
  if (from === "anthropic") return readAnthropicChoice(value, keys, why);
  if (from === "openai-responses") return readResponsesChoice(value, keys, why);

  return readChatChoice(value, keys, why);
}

// Whether a key of the two OpenAI dialects maps between them: from chat only from inside its wrapper.
function wrappedPair({ from, to, wrapped }: RuleContext): boolean {
  return OPENAI.includes(from) && OPENAI.includes(to) && (from !== "openai-chat" || wrapped);
}

function writeChoice(choice: Choice, to: DialectName): JsonValue {
  if (to === "anthropic") {
    return choice.kind === "named"
      ? { type: "tool", name: choice.name }
      : { type: CHOICE_WORDS[choice.kind] };
  }
  if (choice.kind !== "named") return choice.kind;

  return to === "openai-chat"
    ? { type: "function", function: { name: choice.name } }
    : { type: "function", name: choice.name };
}

// Why a choice cannot stand among the tools the target gets, or nothing where it can.
function unmetChoice(choice: Choice, names: ReadonlySet<string>): string | undefined {
  if (choice.kind === "named" && !names.has(choice.name)) {
    return `a choice of the tool ${JSON.stringify(choice.name)}, which the drops left out`;
  }

  return undefined;
}

// A stop as its source spells it, as a list of strings: chat takes a string, a list, or null for none (an empty
// string none); Anthropic a list alone. None where the value is no such spelling.
function stopList(value: JsonValue, from: DialectName): readonly string[] | undefined {
  if (from === "openai-chat" && (value === null || value === "")) return [];
  if (from === "openai-chat" && typeof value === "string") return [value];
  if (Array.isArray(value) && value.every((item) => typeof item === "string")) {
    return value as string[];
  }

  return undefined;
}

// Why a value of a key with a rule still goes: the target names the value's kind, and this is none of it.
function foreignValue(what: string, { to }: RuleContext): string {
  return `a value for which the ${to} shape takes ${what}, and this is none of it`;
}

// The explicit rules by site and source key, each stating its pair. The provider facts behind them: the Responses
// reference names no stop and chat takes one to four sequences; a null or empty stop, a null `strict`, and a null
// `parallel_tool_calls` are the absence spelled in the source's own key, so each goes in silence; Responses'
// instructions and Anthropic's system field are the developer message by the API's own definition, so a role kept
// on a system block says nothing the target's field does not.
const RULES: Readonly<Record<`${Site}.${string}`, Rule>> = {
  "params.stop": (value, keys, context): Extras | undefined => {
    if (context.from !== "openai-chat") return undefined;

    const list = stopList(value, context.from);
    if (list?.length === 0) return {};
    if (context.to !== "anthropic") return undefined;
    if (list === undefined) {
      context.drop(keys, foreignValue("a list of strings", context));

      return {};
    }

    return { stop_sequences: [...list] };
  },
  "params.stop_sequences": (value, keys, context): Extras | undefined => {
    if (context.from !== "anthropic") return undefined;

    const list = stopList(value, context.from);
    if (list?.length === 0) return {};
    if (context.to !== "openai-chat") return undefined;
    if (list === undefined) {
      context.drop(keys, foreignValue(`a list of one to ${CHAT_STOP_LIMIT} strings`, context));

      return {};
    }
    if (list.length <= CHAT_STOP_LIMIT) return { stop: [...list] };

    context.drop(
      keys,
      `${list.length} stop sequences, where the openai-chat shape takes ${CHAT_STOP_LIMIT} at most`,
    );

    return {};
  },
  "params.tool_choice": (value, keys, context): Extras | undefined => {
    const read = readChoice(value, context.from, keys, foreignKey(context));
    if (read === undefined) return undefined;

    const unmet = context.names.size === 0 ? NEEDS_TOOLS : unmetChoice(read.choice, context.names);
    if (unmet !== undefined) {
      context.drop(keys, unmet);

      return {};
    }
    context.report(read.strays);
    const { choice } = read;
    const spelled =
      choice.kind === "named"
        ? { kind: choice.kind, name: context.toolNames.get(choice.name) ?? choice.name }
        : choice;

    return { tool_choice: writeChoice(spelled, context.to) };
  },
  "tool.strict": (value, keys, context): Extras | undefined => {
    if (!wrappedPair(context)) return undefined;
    if (value === null) return {};
    if (typeof value !== "boolean") {
      context.drop(keys, foreignValue("a boolean", context));

      return {};
    }

    return context.to === "openai-chat" ? { function: { strict: value } } : { strict: value };
  },
  "image.detail": (value, keys, context): Extras | undefined => {
    if (!wrappedPair(context)) return undefined;
    if (typeof value !== "string" || !DETAILS.has(value)) {
      context.drop(keys, foreignValue(`one of ${[...DETAILS].join(", ")}`, context));

      return {};
    }

    return context.to === "openai-chat" ? { image_url: { detail: value } } : { detail: value };
  },
  "params.parallel_tool_calls": (value, keys, context): Extras | undefined => {
    if (!OPENAI.includes(context.from) || !OPENAI.includes(context.to)) return undefined;
    if (value === null) return {};
    if (typeof value !== "boolean") {
      context.drop(keys, foreignValue("a boolean", context));

      return {};
    }
    if (context.names.size === 0) {
      context.drop(keys, NEEDS_TOOLS);

      return {};
    }

    return { parallel_tool_calls: value };
  },
  "message.role": (value, _keys, { to }): Extras | undefined => {
    if (!isInstructionRole(value)) return undefined;

    return to === "anthropic" ? { role: "system" } : { role: value };
  },
  "system.role": (value, _keys, { from }): Extras | undefined =>
    from === "openai-chat" && isInstructionRole(value) ? {} : undefined,
};

// What a JSON text spells that the object form does not hold as written: each number as `<literal> as <what the
// object form sends>` (a value no finite number holds, a negative zero sent as 0, a literal whose decimal value is
// not the one its number encodes to), and each key the text repeats, of which the object keeps the last.
// jsonc-parser hands over every property name and every literal with its offset; lossless-json compares two decimal
// texts by value (an exponent beyond the safe integers aside, which no finite number holds anyway).
function roundings(text: string): { readonly spelled: string[]; readonly repeated: string[] } {
  const spelled: string[] = [];
  const repeated = new Set<string>();
  const open: Set<string>[] = [];
  scanJson(text, {
    onObjectBegin: () => {
      open.push(new Set());
    },
    onObjectEnd: () => {
      open.pop();
    },
    onObjectProperty: (key) => {
      const keys = open[open.length - 1] as Set<string>;
      if (keys.has(key)) repeated.add(key);
      keys.add(key);
    },
    onLiteralValue: (value: unknown, offset, length) => {
      if (typeof value !== "number") return;

      const literal = text.slice(offset, offset + length);
      const sent = JSON.stringify(value);
      const lost =
        !Number.isFinite(value) || Object.is(value, -0) || compareNumber(literal, sent) !== 0;
      if (lost) spelled.push(`${literal} as ${sent}`);
    },
  });

  return { spelled, repeated: [...repeated] };
}

// The chat tool call's retained arguments text, which the chat parser keeps inside its function wrapper.
function wrappedArguments(extras: Extras | undefined): JsonValue | undefined {
  const wrapper = extras?.function;

  return isJsonObject(wrapper) ? wrapper.arguments : undefined;
}

// A message's role as its source renderer would write it (the retained role while it still speaks for the neutral
// one), and its extras without a retained role that no longer does.
function effective(message: Message): Message {
  const [role, rest] = takeRole(message.extras, message.role);

  return role === message.role ? compact({ ...message, extras: rest }) : message;
}

// Whether an effective message is an instruction turn: one whose role is developer or system.
function isInstruction(message: Message): boolean {
  return kindOf(message) === "instruction";
}

// The names an opaque tool declaration goes by: its own, and the one chat's custom tool keeps under `custom`.
function opaqueToolNames(body: JsonObject): string[] {
  const custom = isJsonObject(body.custom) ? body.custom.name : undefined;

  return [body.name, custom].flatMap((name) => (typeof name === "string" ? [name] : []));
}

// The declaration a call belongs to by its source's qualifier, if it carries one.
function qualifierOf(part: ToolCallPart, from: DialectName): string | undefined {
  const key = QUALIFIER[from];
  const value = key === undefined ? undefined : part.extras?.[key];

  return typeof value === "string" ? value : undefined;
}

// The call id an opaque part makes, where its source keeps a call the neutral form has no kind for: chat's custom
// call under tool_calls, a Responses item with a call_id that is no output, an Anthropic server tool use.
function opaqueCallId(part: OpaquePart, from: DialectName): string | undefined {
  const { body } = part;
  const type = typeof body.type === "string" ? body.type : "";
  if (from === "openai-chat")
    return part.slot === "tool_calls" && typeof body.id === "string" ? body.id : undefined;
  if (from === "openai-responses") {
    return !type.endsWith("_output") && typeof body.call_id === "string" ? body.call_id : undefined;
  }

  return type.endsWith("_use") && typeof body.id === "string" ? body.id : undefined;
}

// Why a call goes in the pairing a shape requires: answered nowhere in the message right after its turn, or
// repeating an id its turn already made.
function unansweredCall(to: DialectName): string {
  return to === "openai-responses"
    ? "a call without a result after it, which the openai-responses shape requires"
    : `a call without its result in the message right after its turn, which the ${to} shape requires there`;
}

// Where a located part sits on the request given, for ordering: its message index, then its part index.
function position(located: Located): [number, number] {
  return [located.path[1], located.path[3]];
}

function byPosition(a: Located, b: Located): number {
  const [am, ap] = position(a);
  const [bm, bp] = position(b);

  return am === bm ? ap - bp : am - bm;
}

// The first of some located parts on the request given, or none.
function earliest(located: readonly Located[]): Located | undefined {
  return [...located].sort(byPosition)[0];
}

function repeatedCall(to: DialectName): string {
  return `a call repeating the id of one before it in its turn, which the ${to} shape pairs with one result`;
}

/** A message's kind for the passes after the walk. */
function kindOf(shell: Omit<Message, "parts">): Kind {
  return isInstructionRole(shell.extras?.role) ? "instruction" : shell.role;
}

/** A kind's name in a diagnostic. */
function turnName(kind: Kind): string {
  return kind === "instruction"
    ? "an instruction turn"
    : `${kind === "assistant" ? "an" : "a"} ${kind} turn`;
}

// A call id or a name in the target's spelling: the characters outside its letters as underscores, the length held
// to its limit by characters.
function renamed(value: string, spelling: Spelling): string {
  const lettered = spelling.lettered ? value.replace(/[^a-zA-Z0-9_-]/g, "_") : value;

  return [...lettered].slice(0, spelling.limit).join("");
}

function fits(value: string, spelling: Spelling): boolean {
  return [...value].length <= spelling.limit && (!spelling.lettered || LETTERS.test(value));
}

// Whether a text part is empty, which Anthropic refuses: nothing beyond whitespace.
function isBlank(part: Part): boolean {
  return part.type === "text" && part.text.trim() === "";
}

// The numbers of an arguments object the JSON text every shape sends spells otherwise: a negative zero (as 0), a
// number no finite double holds (as null); each as `<value> as <sent>`. tree-visit walks with its own stack, since
// an arguments object may nest or widen past the engine's.
function lossyNumbers(value: JsonValue): string[] {
  const found: string[] = [];
  visit(value, {
    getChildren: childrenOf,
    reuseIndexPath: true,
    onEnter: (node) => {
      if (typeof node !== "number") return;
      if (Object.is(node, -0)) found.push("-0 as 0");
      else if (!Number.isFinite(node)) found.push(`${node} as null`);
    },
  });

  return found;
}

function childrenOf(value: JsonValue): JsonValue[] {
  if (Array.isArray(value)) return [...value];

  return isJsonObject(value) ? Object.values(value) : [];
}

// The origin of a merged message: the first message's step, over the calls the merged parts make or answer, by the
// one rule; a first origin that names no step stands as it is.
function mergedOrigin(first: Origin | undefined, parts: readonly Located[]): Origin | undefined {
  if (first === undefined || !("step" in first)) return first;

  const calls = parts.flatMap(({ part }) => {
    if (part.type === "tool_call") return [part.id];

    return part.type === "tool_result" ? [part.call_id] : [];
  });

  const origin = callsOrigin(first.step, calls, parts.length - calls.length);

  // An action origin given stays: its action is the trajectory's id, which a translation before this one may have
  // respelled on the part.
  return origin.from === "action" && first.from === "action" ? first : origin;
}

// The index on the request given of the message a located part came from: the second key of its path.
function memberOf(located: Located): number {
  return located.path[1];
}

function isResult(located: Located): boolean {
  return located.part.type === "tool_result";
}

/** What a translation records as the passes go: a drop by path, a respelling by path, and whether a path was dropped. */
interface Ledger {
  drop(keys: Keys, why: string): void;
  respell(keys: Keys, why: string): void;
  dropped(path: string): boolean;
}

/**
 * The target's structure over a walked message list: toward Responses one assistant message per text; adjacent
 * messages the target reads as one turn merged, before the pairing and after it; every call answered and, toward
 * Anthropic and chat, answered in the message right after its turn; Anthropic's system turns in place, its ending
 * a user turn, its list within its limit.
 */
class Structure {
  readonly #to: DialectName;
  readonly #ledger: Ledger;

  // The results the pairing has claimed for a call, each once, and where each id's next claim starts.
  readonly #claimed = new Set<Located>();
  readonly #cursors = new Map<string, number>();

  constructor(to: DialectName, ledger: Ledger) {
    this.#to = to;
    this.#ledger = ledger;
  }

  run(walked: readonly Placed[]): readonly Placed[] {
    const paired = this.#merged(this.#paired(this.#merged(this.#split(walked))));
    const placed = this.#to === "anthropic" ? this.#placed(paired) : paired;
    this.#requireEnding(placed);

    return placed;
  }

  // Toward Responses an assistant message holds one text, as a string (its content list takes output_text items
  // the reference gives an id, or input_text ones the server refuses for an assistant), so one of several texts is
  // one message per text, in order, each under the message's origin.
  #split(walked: readonly Placed[]): Placed[] {
    if (this.#to !== "openai-responses") return [...walked];

    return walked.flatMap((entry) => {
      if (kindOf(entry.shell) !== "assistant") return [entry];

      const groups: Located[][] = [[]];
      for (const located of entry.parts) {
        const current = groups[groups.length - 1] as Located[];
        if (located.part.type === "text" && current.some(({ part }) => part.type === "text")) {
          groups.push([located]);
          continue;
        }
        current.push(located);
      }

      return groups.length === 1 ? [entry] : groups.map((parts) => ({ ...entry, parts }));
    });
  }

  // Adjacent messages the target's API reads as one turn, as one, and every other message read the same way, since
  // the pairing may have moved results in or the drops left fewer calls than its origin named: the index on the
  // request given and the origin (by the one rule over the calls the merged parts make or answer) are the earliest
  // standing part's that is a member's own, the origin a moved result's where no member part stands. Run last, this
  // pass is the one place an origin is set after the walk.
  #merged(walked: readonly Placed[]): Placed[] {
    const out: Placed[] = [];
    let run:
      | { readonly first: Placed; readonly parts: Located[]; readonly members: number[] }
      | undefined;
    const flush = (): void => {
      if (run === undefined) return;
      const { first, parts, members } = run;
      const home = earliest(parts.filter((located) => members.includes(memberOf(located))));
      const lead = home ?? parts[0];
      out.push({
        at: home === undefined ? first.at : memberOf(home),
        shell: compact({ ...first.shell, origin: mergedOrigin(lead?.origin, parts) }),
        parts,
        members,
      });
    };
    for (const entry of walked) {
      const kind = kindOf(entry.shell);
      if (
        run !== undefined &&
        kindOf(run.first.shell) === kind &&
        MERGED[this.#to].includes(kind)
      ) {
        for (const located of entry.parts) run.parts.push(located);
        for (const member of entry.members) run.members.push(member);
        continue;
      }
      flush();
      run = { first: entry, parts: [...entry.parts], members: [...entry.members] };
    }
    flush();

    return out;
  }

  // Every call answered by a result after it, each result answering the first unanswered call before it under its
  // id: a call no result answers goes, listed, for every shape. Anthropic and chat take the results of an assistant
  // turn in the user message right after it, results before any other content: a result elsewhere moves there,
  // listed, a result answering no call goes, and a call repeating an id of its turn goes.
  #paired(walked: readonly Placed[]): Placed[] {
    const pairing = PAIRING.includes(this.#to);
    const answers = this.#answers(walked);
    const claims = walked.map((entry) => this.#claims(entry, answers));
    if (pairing) {
      for (const located of [...answers.values()].flat()) {
        if (!this.#claimed.has(located)) this.#ledger.drop(located.path, UNPAIRED_RESULT);
      }
    }

    const out: Placed[] = [];
    let index = 0;
    while (index < walked.length) {
      const entry = walked[index] as Placed;
      const { kept, dropped } = claims[index] as (typeof claims)[number];
      index += 1;
      this.#pushStanding(
        out,
        entry,
        (located) => !(pairing && isResult(located)) && !dropped.has(located),
      );
      if (pairing && kindOf(entry.shell) === "assistant" && kept.length > 0) {
        index += this.#answered(out, entry, walked, index, kept);
      }
    }

    return out;
  }

  // The results of the list, in order, by the id of the call each answers (a result before its call went in the
  // walk).
  #answers(walked: readonly Placed[]): ReadonlyMap<string, readonly Located[]> {
    const results = walked.flatMap((entry) => entry.parts.filter(isResult));

    return Map.groupBy(results, ({ part }) => (part.type === "tool_result" ? part.call_id : ""));
  }

  // A message's calls with the result each claims: the first unclaimed result under its id after the call; a call
  // with none goes, listed, as does a call repeating an id of its turn toward the pairing shapes.
  #claims(
    entry: Placed,
    answers: ReadonlyMap<string, readonly Located[]>,
  ): { readonly kept: Claim[]; readonly dropped: Set<Located> } {
    const kept: Claim[] = [];
    const dropped = new Set<Located>();
    const made = new Set<string>();
    for (const located of entry.parts) {
      const { part } = located;
      if (part.type !== "tool_call") continue;
      if (PAIRING.includes(this.#to) && made.has(part.id)) {
        this.#ledger.drop(located.path, repeatedCall(this.#to));
        dropped.add(located);
        continue;
      }
      made.add(part.id);

      const result = this.#answer(answers.get(part.id) ?? [], part.id, located);
      if (result === undefined) {
        this.#ledger.drop(located.path, unansweredCall(this.#to));
        dropped.add(located);
        continue;
      }
      this.#claimed.add(result);
      kept.push({ id: part.id, result });
    }

    return { kept, dropped };
  }

  // The first result of `results` (one id's, in order) after the `call` and claimed by none; the search starts where
  // the id's last claim ended, since a call later in the list claims a later result.
  #answer(results: readonly Located[], id: string, call: Located): Located | undefined {
    let at = this.#cursors.get(id) ?? 0;
    while (at < results.length) {
      const candidate = results[at] as Located;
      if (!this.#claimed.has(candidate) && byPosition(candidate, call) > 0) {
        this.#cursors.set(id, at + 1);

        return candidate;
      }
      at += 1;
    }

    return undefined;
  }

  // The answering span of a turn, pushed after it: the user message right after the turn and, for chat, the
  // result-only user messages following it (its tool messages); the turn's results from elsewhere move into the
  // first, listed, and a new user message holds them where none follows. The number of messages the span took.
  #answered(
    out: Placed[],
    turn: Placed,
    walked: readonly Placed[],
    start: number,
    kept: readonly Claim[],
  ): number {
    const ids = kept.map(({ id }) => id);
    const span = this.#answeringSpan(walked, start, ids);
    const home = new Set(span.flatMap((member) => member.parts));
    const results = kept.map(({ result }) => result).sort(byPosition);
    for (const located of results) {
      if (!home.has(located)) this.#ledger.respell(located.path, this.#moved());
    }

    // The first message of the span stands as the answering one while any part of its own stands there; one left
    // with none (its results dropped, or moved to an earlier turn) goes like any emptied message, and the answering
    // message is then the results' own. The merge after the pairing gives either its origin.
    const [first, ...rest] = span;
    const own = (first?.parts ?? []).filter(
      (located) => !isResult(located) || results.includes(located),
    );
    const fresh = first === undefined || own.length === 0;
    if (first !== undefined && fresh) this.#pushStanding(out, first, () => false);
    const parts = [...results, ...own.filter((located) => !isResult(located))];
    out.push(
      fresh ? { at: turn.at, shell: { role: "user" }, parts, members: [] } : { ...first, parts },
    );
    for (const member of rest) this.#pushStanding(out, member, (located) => !isResult(located));

    return span.length;
  }

  // The messages of `walked` from `start` that answer a turn's `calls` in place: a user message first, then (toward
  // chat, whose tool messages follow one another, while that first message holds results alone) user messages
  // holding results for these calls alone.
  #answeringSpan(walked: readonly Placed[], start: number, calls: readonly string[]): Placed[] {
    const first = walked[start];
    if (first === undefined || kindOf(first.shell) !== "user") return [];

    const span = [first];
    const pure = first.parts.every(isResult);
    for (let at = start + 1; this.#to === "openai-chat" && pure; at += 1) {
      const next = walked[at];
      const own = next?.parts.every(
        ({ part }) => part.type === "tool_result" && calls.includes(part.call_id),
      );
      if (next === undefined || kindOf(next.shell) !== "user" || own !== true) break;

      span.push(next);
    }

    return span;
  }

  // A message with the parts the predicate keeps, or none: one the pairing's drops empty is listed, one its moves
  // empty goes in silence, since nothing of it was lost.
  #pushStanding(out: Placed[], entry: Placed, keep: (located: Located) => boolean): void {
    const parts = entry.parts.filter(keep);
    if (parts.length > 0) {
      out.push({ ...entry, parts });
      return;
    }

    // A merged message goes member by member: one whose own parts the drops took is listed, one whose parts only
    // moved goes in silence.
    const lost = new Set<number>();
    for (const located of entry.parts) {
      if (this.#ledger.dropped(fieldPath(...located.path))) lost.add(memberOf(located));
    }
    for (const at of entry.members) {
      if (!lost.has(at)) continue;

      this.#ledger.drop(
        ["messages", at],
        `none of its parts would stand in the ${this.#to} shape, so it goes whole`,
      );
    }
  }

  #moved(): string {
    return `a result moved to the message right after its call's turn, which the ${this.#to} shape requires there`;
  }

  // Anthropic takes a system turn among the messages right after a user turn, ending the list or right before an
  // assistant turn (and after a server tool result, which the neutral form has no kind for); consecutive system
  // turns are judged as one. A run anywhere else goes, each turn listed.
  #placed(walked: readonly Placed[]): Placed[] {
    const out: Placed[] = [];
    let index = 0;
    while (index < walked.length) {
      const entry = walked[index] as Placed;
      if (entry.shell.extras?.role !== "system") {
        out.push(entry);
        index += 1;
        continue;
      }

      let end = index;
      while (walked[end]?.shell.extras?.role === "system") end += 1;
      const before = out.at(-1)?.shell;
      const after = walked[end]?.shell;
      const opens =
        before !== undefined && before.role === "user" && before.extras?.role !== "system";
      const closes = after === undefined || after.role === "assistant";
      for (const run of walked.slice(index, end)) {
        if (opens && closes) {
          out.push(run);
          continue;
        }
        this.#ledger.drop(
          ["messages", run.at],
          "an instruction turn out of the position this translation places one in: right after a user turn, ending the list or right before an assistant turn",
        );
      }
      index = end;
    }

    return out;
  }

  // What the Anthropic shape refuses of the list as a whole: a conversation ending with an assistant turn (a prefill
  // its newer models reject), and more messages than it takes.
  #requireEnding(placed: readonly Placed[]): void {
    if (this.#to !== "anthropic") return;

    const last = placed.at(-1);
    if (last !== undefined && last.shell.role === "assistant") {
      throw new Error(
        `the anthropic shape refuses a conversation ending with an assistant turn, which messages[${last.at}] is`,
      );
    }
    if (placed.length > ANTHROPIC_MESSAGE_LIMIT) {
      throw new Error(
        `the anthropic shape takes ${ANTHROPIC_MESSAGE_LIMIT} messages at most, and the request carries ${placed.length}`,
      );
    }
  }
}

/**
 * The request in the `target` dialect's words: the same request when it is the target's own; else respelled from
 * its neutral fields, every source key with a rule mapped, the rest dropped by path and listed. The chat shape takes
 * adjacent assistant messages as one, with the merged message's origin by `callsOrigin`.
 *
 * @throws {Error} the target shape requires a field the request does not carry, or the drops leave it no message
 */
export function translate(request: Request, target: DialectName): Translated {
  if (request.dialect === target) return { request, dropped: [], mapped: [] };

  return new Translation(request, target).run();
}

// One translation: the pair, and the list it drops into as it walks the request.
class Translation {
  readonly #from: DialectName;
  readonly #to: DialectName;
  readonly #request: Request;
  readonly #dropped: UnsupportedField[] = [];
  readonly #droppedPaths = new Set<string>();
  readonly #respelled: UnsupportedField[] = [];

  // The function tools stand whole, so a choice among them is judged by their names before the tools are walked;
  // the opaque tools go, with the calls that belong to them.
  readonly #names: ReadonlySet<string>;
  readonly #opaqueNames: ReadonlySet<string>;

  // The declared tool names in the target's spelling, read before the walk since a named tool choice is; the call
  // ids and names are read in `run`, once the passes have settled which calls stand.
  readonly #toolNames: ReadonlyMap<string, string>;

  constructor(request: Request, to: DialectName) {
    this.#request = request;
    this.#from = request.dialect;
    this.#to = to;
    const tools = request.tools ?? [];
    this.#names = new Set(tools.flatMap((tool) => (tool.type === "function" ? [tool.name] : [])));
    this.#opaqueNames = new Set(
      tools.flatMap((tool) => (tool.type === "opaque" ? opaqueToolNames(tool.body) : [])),
    );
    this.#toolNames = this.#renaming("tool name", [...this.#names], NAME_SPELLING[to]);
  }

  // Each value in the target's spelling, keyed by the value given; a value left with no spelling (an empty one,
  // where the target gives it a character) and two values the respelling no longer tells apart refuse, since no
  // shape can carry them.
  #renaming(
    what: string,
    values: readonly string[],
    spelling: Spelling,
  ): ReadonlyMap<string, string> {
    const out = new Map<string, string>();
    const taken = new Map<string, string>();
    const required = what === "tool name" ? spelling.lettered : ID_REQUIRED.includes(this.#to);
    for (const value of values) {
      const name = fits(value, spelling) ? value : renamed(value, spelling);
      if (name === "" && required) {
        throw new Error(
          `the ${this.#to} shape cannot carry the ${what} ${JSON.stringify(value)}, which has no spelling in its letters`,
        );
      }
      const other = taken.get(name);
      if (other !== undefined && other !== value) {
        throw new Error(
          `the ${this.#to} shape cannot tell the ${what}s ${JSON.stringify(other)} and ${JSON.stringify(value)} apart, both ${JSON.stringify(name)} in its letters`,
        );
      }
      taken.set(name, value);
      out.set(value, name);
    }

    return out;
  }

  // A call id or a tool name as the target spells it; a rename is listed at the record that carries it.
  #spelled(map: ReadonlyMap<string, string>, value: string, keys: Keys, what: string): string {
    const name = map.get(value) ?? value;
    if (name !== value) {
      this.#respell(
        keys,
        `a ${what} the ${this.#to} shape cannot carry as written, renamed ${JSON.stringify(name)}`,
      );
    }

    return name;
  }

  // The opaque declaration a call belongs to, if any: the namespace or toolset its source's qualifier names (a
  // function tool never has one), else an opaque tool of its own name that no function tool shares.
  #declarationGone(part: ToolCallPart): string | undefined {
    const qualifier = qualifierOf(part, this.#from);
    if (qualifier !== undefined) return qualifier;

    return this.#opaqueNames.has(part.name) && !this.#names.has(part.name) ? part.name : undefined;
  }

  run(): Translated {
    const request = this.#request;
    const params = this.#params(request.params);
    const given = this.#requireGiven(params).map(effective);

    // Anthropic takes the instructions that open a conversation in its system field alone, so the instruction turns
    // before the first other message become system blocks there.
    const lead =
      this.#to === "anthropic" ? given.findIndex((message) => !isInstruction(message)) : 0;
    const leading = lead === -1 ? given.length : lead;
    const system = [
      ...(request.system ?? []).flatMap((block, at) => this.#system(block, at)),
      ...given.slice(0, leading).flatMap((message, at) => this.#instructionBlocks(message, at)),
    ];
    const tools = request.tools?.flatMap((tool, at) => this.#tool(tool, at));
    const kept = new Set<string>();
    const walked = given
      .slice(leading)
      .flatMap((message, index) => this.#message(message, leading + index, kept));
    const placed = new Structure(this.#to, this.#ledger()).run(walked);
    const standing = placed.flatMap(({ parts }) =>
      parts.flatMap(({ part }) => (part.type === "tool_call" ? [part] : [])),
    );
    const ids = this.#renaming(
      "call id",
      standing.map(({ id }) => id),
      ID_SPELLING[this.#to],
    );
    const names = this.#renaming(
      "tool name",
      [...this.#names, ...standing.map(({ name }) => name)],
      NAME_SPELLING[this.#to],
    );
    const messages = placed.map(({ shell, parts }) => ({
      ...shell,
      parts: this.#spelledParts(parts, ids, names),
    }));
    this.#requireLeft(system, messages, leading);

    return {
      request: compact({
        ...request,
        dialect: this.#to,
        system: system.length === 0 ? undefined : system,
        tools: tools?.length === 0 ? undefined : tools,
        messages: request.messages === undefined ? undefined : messages,
        params,
      }),
      dropped: this.#dropped,
      mapped: this.#respelled,
    };
  }

  #drop(keys: Keys, why: string): void {
    refuseField(this.#dropped, keys, why);
    this.#droppedPaths.add(fieldPath(...keys));
  }

  #respell(keys: Keys, why: string): void {
    refuseField(this.#respelled, keys, why);
  }

  #ledger(): Ledger {
    return {
      drop: (keys, why) => this.#drop(keys, why),
      respell: (keys, why) => this.#respell(keys, why),
      dropped: (path) => this.#droppedPaths.has(path),
    };
  }

  #context(wrapped: boolean): RuleContext {
    return {
      from: this.#from,
      to: this.#to,
      wrapped,
      names: this.#names,
      toolNames: this.#toolNames,
      drop: (keys, why) => this.#drop(keys, why),
      report: (fields) => {
        for (const field of fields) {
          this.#dropped.push(field);
          this.#droppedPaths.add(field.path);
        }
      },
    };
  }

  // The extras the target gets from a record's source extras, by the three classes: a spelling goes in silence, a
  // rule maps, anything else is listed. None where nothing is produced.
  #extras(extras: Extras | undefined, site: Site, keys: Keys): Extras | undefined {
    const produced: [string, JsonValue][] = [];
    for (const [key, value] of Object.entries(extras ?? {})) {
      for (const entry of this.#entriesOf(site, key, value, [...keys, "extras", key])) {
        produced.push(entry);
      }
    }

    return produced.length === 0 ? undefined : Object.fromEntries(produced);
  }

  // The entries one source key yields: a chat wrapper's by the keys inside it, a chat system block's content list
  // listed part by part, a spelling none, and the rest by the key's rule.
  #entriesOf(site: Site, key: string, value: JsonValue, keys: Keys): [string, JsonValue][] {
    const wrapper = this.#from === "openai-chat" ? WRAPPERS[site] : undefined;
    if (wrapper !== undefined && key === wrapper.key && isJsonObject(value)) {
      return this.#wrapped(value, wrapper.spelled, site, keys);
    }
    if (this.#from === "openai-chat" && site === "system" && key === "content") {
      this.#systemContent(value, keys);

      return [];
    }
    if ((SPELLINGS[this.#from][site] ?? []).includes(key)) return [];

    return this.#mapped(site, key, value, keys, false);
  }

  // The keys inside a chat wrapper: the wrapper's own spellings in silence, a rule applied from inside it, the rest
  // listed under it.
  #wrapped(
    value: JsonObject,
    spelled: readonly string[],
    site: Site,
    keys: Keys,
  ): [string, JsonValue][] {
    return Object.entries(value).flatMap(([key, inner]) =>
      spelled.includes(key) ? [] : this.#mapped(site, key, inner, [...keys, key], true),
    );
  }

  // A chat system message's content list is the block's text spelled as parts: a key of a part beyond its text
  // is listed under the part.
  #systemContent(value: JsonValue, keys: Keys): void {
    if (!Array.isArray(value)) return;

    for (const [at, part] of value.entries()) {
      if (!isJsonObject(part)) continue;
      refuseKeys(
        this.#dropped,
        part,
        SYSTEM_PART_SPELLED,
        [...keys, at],
        foreignKey(this.#context(false)),
      );
    }
  }

  // What a rule makes of one source key, as entries; a key with no rule for the pair is listed and makes none.
  #mapped(
    site: Site,
    key: string,
    value: JsonValue,
    keys: Keys,
    wrapped: boolean,
  ): [string, JsonValue][] {
    const context = this.#context(wrapped);
    const extras = RULES[`${site}.${key}`]?.(value, keys, context);
    if (extras === undefined) {
      this.#drop(keys, foreignKey(context));

      return [];
    }

    return Object.entries(extras);
  }

  // The params: the neutral fields the target has a place for, the source's temperature and legacy token limit
  // read into them, and the reasoning setting in the target's unit alone.
  #params(params: Params): Params {
    const keys: Keys = ["params"];
    const { extras: _extras, reasoning: _reasoning, ...neutral } = params;
    const source = params.extras ?? {};
    const out: Mutable<Params> = { ...neutral };
    if (this.#to === "anthropic" && out.temperature !== undefined) {
      this.#drop(
        [...keys, "temperature"],
        "a sampling temperature, which the anthropic shape takes nowhere",
      );
      delete out.temperature;
    }
    const read = (NEUTRALIZED[this.#from] ?? []).filter(
      (key) => typeof source[key] === "number" && out[key] === undefined,
    );
    const rest = Object.fromEntries(
      Object.entries(source).filter(([key]) => !read.some((name) => name === key)),
    );

    return compact({
      ...out,
      ...Object.fromEntries(read.map((key) => [key, source[key]])),
      reasoning: this.#reasoning(params.reasoning, [...keys, "reasoning"]),
      extras: this.#extras(rest, "params", keys),
    });
  }

  // The reasoning setting in the target's unit: an effort level for the OpenAI pair, a token budget for Anthropic;
  // a setting in the other unit goes whole, no conversion invented, and so does one left with nothing.
  #reasoning(reasoning: ReasoningParams | undefined, keys: Keys): ReasoningParams | undefined {
    if (reasoning === undefined) return undefined;

    const budgets = this.#to === "anthropic";
    const unit = budgets ? reasoning.budget_tokens : reasoning.effort;
    const other = budgets ? reasoning.effort : reasoning.budget_tokens;
    const extras = this.#extras(reasoning.extras, "reasoning", keys);
    const given = budgets ? "an effort level" : "a token budget";
    const takes = budgets ? "a token budget" : "an effort level";
    if (other !== undefined && unit === undefined) {
      this.#drop(
        keys,
        `${given}, where the ${this.#to} shape takes ${takes}; no conversion is invented, so it goes whole`,
      );

      return undefined;
    }
    if (other !== undefined) {
      this.#drop(
        [...keys, budgets ? "effort" : "budget_tokens"],
        `${given}, where the ${this.#to} shape takes ${takes}`,
      );
    }
    if (unit === undefined && extras === undefined) {
      this.#drop(
        keys,
        `a reasoning setting with nothing the ${this.#to} shape sends, so it goes whole`,
      );

      return undefined;
    }

    return compact({
      effort: budgets ? undefined : reasoning.effort,
      budget_tokens: budgets ? reasoning.budget_tokens : undefined,
      extras,
    });
  }

  // What the Anthropic shape requires of the request as given, since no translation invents a value: its token
  // limit (the source's own spelling of it read), its message list, and each tool's object schema. The walk takes
  // the messages, none as an empty list; the OpenAI pair's input is optional, and chat's need of one wire message
  // is judged on what the translation leaves.
  #requireGiven(params: Params): readonly Message[] {
    const { tools, messages } = this.#request;
    const shape = `the ${this.#to} shape`;
    if (this.#to === "anthropic" && params.max_tokens === undefined) {
      throw new Error(`${shape} requires params.max_tokens, which the request does not name`);
    }
    if (this.#to === "anthropic" && messages === undefined) {
      throw new Error(`${shape} requires messages, which the request does not carry`);
    }

    const bare =
      tools?.findIndex((tool) => tool.type === "function" && tool.parameters?.type !== "object") ??
      -1;
    if (this.#to === "anthropic" && bare >= 0) {
      throw new Error(
        `${shape} requires tools[${bare}].parameters as an object schema, its input_schema, which the request does not carry`,
      );
    }

    return messages ?? [];
  }

  // Anthropic sends at least one message beyond the instructions it took as system, and the chat shape at least one
  // wire message, its system turn included, judged on what the translation leaves.
  #requireLeft(
    system: readonly SystemBlock[],
    messages: readonly Message[],
    promoted: number,
  ): void {
    if (this.#to === "openai-responses") return;

    const counted = this.#to === "openai-chat";
    const left = (counted ? system.length : 0) + messages.length;
    if (left > 0) return;

    const given =
      (counted ? (this.#request.system?.length ?? 0) : 0) +
      (this.#request.messages?.length ?? 0) -
      promoted;
    const why =
      given > 0
        ? "and the drops left none"
        : `${promoted > 0 ? "beyond its instructions, " : ""}which the request does not carry`;
    throw new Error(`the ${this.#to} shape requires a message, ${why}`);
  }

  #opaque(): string {
    return `a record of the ${this.#from} shape the neutral form has no kind for, which the ${this.#to} shape cannot carry`;
  }

  // A system block in the target's words; a content list the chat parser kept on it that no longer spells its text
  // is stale, which the chat renderer discards, so it goes in silence.
  #system(block: SystemBlock, at: number): SystemBlock[] {
    if (this.#to === "anthropic" && block.text.trim() === "") {
      this.#drop(["system", at], BLANK_TEXT);

      return [];
    }

    const { content, ...rest } = block.extras ?? {};
    const stale =
      this.#from === "openai-chat" &&
      content !== undefined &&
      !spellsBlockText(content, block.text);

    return [
      compact({
        ...block,
        extras: this.#extras(stale ? rest : block.extras, "system", ["system", at]),
      }),
    ];
  }

  // A leading instruction turn as Anthropic's system blocks: its texts, one block each, under the message's origin
  // where a system block can name it (an injected one); any other part is listed. The role is the one message key
  // a rule reads; the rest of the message's keys are listed once the turn stands, as a message's are.
  #instructionBlocks(message: Message, at: number): SystemBlock[] {
    const keys: Keys = ["messages", at];
    const { role: _role, ...rest } = message.extras ?? {};
    const origin = message.origin?.from === "injected" ? message.origin : undefined;
    const blocks = message.parts.flatMap((part, index) => {
      const here = [...keys, "parts", index];
      if (part.type !== "text") {
        this.#drop(here, this.#instructionWhy(part.type));

        return [];
      }
      if (isBlank(part)) {
        this.#drop(here, BLANK_TEXT);

        return [];
      }

      return [
        compact({ text: part.text, origin, extras: this.#extras(part.extras, "text", here) }),
      ];
    });

    if (!this.#stands(message, keys, blocks.length)) return [];

    this.#extras(rest, "message", keys);

    return blocks;
  }

  // Whether a message stands with `left` of its parts: one with no parts carries nothing a shape spells, and one
  // the drops empty goes whole; either is listed.
  #stands(message: Message, keys: Keys, left: number): boolean {
    if (message.parts.length === 0) {
      this.#drop(keys, `a message with no parts, which the ${this.#to} shape cannot spell`);

      return false;
    }
    if (left === 0) {
      this.#drop(keys, `none of its parts would stand in the ${this.#to} shape, so it goes whole`);

      return false;
    }

    return true;
  }

  #instructionWhy(type: Part["type"]): string {
    return `an instruction turn's ${type} part, which this translation carries as text alone`;
  }

  #tool(tool: Tool, at: number): Tool[] {
    const keys: Keys = ["tools", at];
    if (tool.type === "opaque") {
      this.#drop(keys, this.#opaque());

      return [];
    }

    const kept: FunctionTool = compact({
      ...tool,
      name: this.#spelled(this.#toolNames, tool.name, keys, "tool name"),
      extras: this.#strictDefault(this.#extras(tool.extras, "tool", keys), keys),
    });

    return [kept];
  }

  // Chat reads a function tool with no strict as non-strict and Responses as strict where the schema allows, so
  // toward Responses chat's default is spelled; Responses' has no chat spelling and stays absent.
  #strictDefault(extras: Extras | undefined, keys: Keys): Extras | undefined {
    const differs = this.#from === "openai-chat" && this.#to === "openai-responses";
    if (!differs || extras?.strict !== undefined) return extras;

    this.#respell([...keys, "strict"], STRICT_DEFAULT);

    return { ...extras, strict: false };
  }

  // A message in the target's words, or none where it does not stand.
  #message(message: Message, at: number, kept: Set<string>): Placed[] {
    const keys: Keys = ["messages", at];
    const walked: Located[] = message.parts.flatMap((part, index) => {
      const path: LocatedPath = ["messages", at, "parts", index];

      return this.#part(part, message, path, kept).map((translated) =>
        compact({ part: translated, path, origin: message.origin }),
      );
    });
    if (!this.#stands(message, keys, walked.length)) return [];

    const { parts: _parts, ...rest } = message;
    const shell = compact({ ...rest, extras: this.#extras(message.extras, "message", keys) });

    return [{ at, shell, parts: walked, members: [at] }];
  }

  // The call ids, result call ids, and call names as the target spells them (`ids` and `names` over the calls that
  // stand, each distinct from every other after the respelling), a respelled call listed at its own path, its
  // result following it in silence.
  #spelledParts(
    parts: readonly Located[],
    ids: ReadonlyMap<string, string>,
    names: ReadonlyMap<string, string>,
  ): Part[] {
    return parts.map(({ part, path }) => {
      if (part.type === "tool_call") {
        return {
          ...part,
          id: this.#spelled(ids, part.id, path, "call id"),
          name: this.#spelled(names, part.name, path, "tool name"),
        };
      }
      if (part.type === "tool_result") {
        return { ...part, call_id: ids.get(part.call_id) ?? part.call_id };
      }

      return part;
    });
  }

  // One part in the target's words, or none: an opaque part goes, a reasoning part goes (no provider takes
  // another's), an image outside a user turn goes where the chat shape takes none, a result answers a call that was
  // sent or goes, and the neutral fields a target lacks are listed.
  #part(part: Part, message: Message, keys: Keys, kept: Set<string>): Part[] {
    if (this.#to === "anthropic" && part.type !== "text" && isInstruction(message)) {
      return this.#gone(part, keys, kept, this.#instructionWhy(part.type));
    }

    const placed = TURNS[part.type];
    const turn = kindOf(message);
    if (placed !== undefined && this.#to !== "openai-responses" && turn !== placed.role) {
      const kind = part.type === "tool_call" ? "a call" : "a result";

      return this.#gone(
        part,
        keys,
        kept,
        `${kind} outside ${placed.turn}, which the ${this.#to} shape takes in ${placed.turn} alone`,
      );
    }

    switch (part.type) {
      case "opaque":
        return this.#gone(part, keys, kept, this.#opaque());
      case "reasoning":
        return this.#gone(part, keys, kept, this.#reasoningWhy());
      case "tool_call":
        return this.#call(part, keys, kept);
      case "tool_result":
        return this.#toolResult(part, keys, kept);
      case "image":
        return this.#image(part, turn, keys, kept);
      case "text":
        if (this.#to === "anthropic" && isBlank(part))
          return this.#gone(part, keys, kept, BLANK_TEXT);

        return [compact({ ...part, extras: this.#extras(part.extras, "text", keys) })];
    }
  }

  // A part that goes, listed; a call among them, an opaque one included, is no longer sent, whatever earlier call
  // shared its id.
  #gone(part: Part, keys: Keys, kept: Set<string>, why: string): Part[] {
    this.#drop(keys, why);
    const id = part.type === "tool_call" ? part.id : undefined;
    const opaque = part.type === "opaque" ? opaqueCallId(part, this.#from) : undefined;
    if (id !== undefined) kept.delete(id);
    if (opaque !== undefined) kept.delete(opaque);

    return [];
  }

  // A call in the target's words, or none: one of a declaration that went goes with it, and one whose arguments are
  // text alone goes where the target takes an object (Responses alone carries the text).
  #call(part: ToolCallPart, keys: Keys, kept: Set<string>): Part[] {
    const declaration = this.#declarationGone(part);
    if (declaration !== undefined) {
      return this.#gone(
        part,
        keys,
        kept,
        `a call of the tool ${JSON.stringify(declaration)}, whose definition the ${this.#to} shape cannot carry`,
      );
    }
    if (part.arguments === undefined && this.#to !== "openai-responses") {
      return this.#gone(
        part,
        keys,
        kept,
        `a call whose arguments are text and no JSON object, which the ${this.#to} shape takes as an object alone`,
      );
    }
    kept.add(part.id);

    return [this.#toolCall(part, keys)];
  }

  // An image in the target's words, or none where the target takes no image in this turn.
  #image(part: ImagePart, turn: Kind, keys: Keys, kept: Set<string>): Part[] {
    if (!IMAGE_TURNS[this.#to].includes(turn)) {
      const takes = IMAGE_TURNS[this.#to].map(
        (kind) => `${kind === "instruction" ? "an" : "a"} ${kind} turn`,
      );

      return this.#gone(
        part,
        keys,
        kept,
        `an image in ${turnName(turn)}, which the ${this.#to} shape takes in ${takes.join(" or ")} alone`,
      );
    }

    return [compact({ ...part, extras: this.#extras(part.extras, "image", keys) })];
  }

  // A reasoning part is a provider's own: the chat shape spells none, the Anthropic shape replays a thinking block
  // under its own signature alone, and the Responses shape takes a reasoning item under its own id alone.
  #reasoningWhy(): string {
    return {
      "openai-chat": "a reasoning part, which the openai-chat shape cannot spell",
      anthropic: `a reasoning part of the ${this.#from} provider, which the anthropic shape replays under its own signature alone`,
      "openai-responses": `a reasoning part of the ${this.#from} provider, which the openai-responses shape takes under its own id alone`,
    }[this.#to];
  }

  // A result in the target's words: one answering no call sent before it (the call went, or the request never
  // carried it) goes; the chat shape takes a result's text alone, so an image in one goes, and a result the drops
  // leave empty stands empty, since its call still wants an answer.
  #toolResult(part: ToolResultPart, keys: Keys, kept: ReadonlySet<string>): Part[] {
    if (!kept.has(part.call_id)) {
      this.#drop(
        keys,
        "the result of a call that is not among the calls sent, which this translation places nowhere",
      );

      return [];
    }

    const parts = part.parts?.flatMap((item, index) =>
      this.#resultPart(item, [...keys, "parts", index]),
    );
    const marks = this.#to === "anthropic";
    if (part.is_error !== undefined && !marks) {
      this.#drop(
        [...keys, "is_error"],
        `an error mark on a result, which the ${this.#to} shape has no place for`,
      );
    }

    return [
      compact({
        ...part,
        parts: parts?.length === 0 ? undefined : parts,
        is_error: marks ? part.is_error : undefined,
        extras: this.#extras(part.extras, "tool_result", keys),
      }),
    ];
  }

  #resultPart(part: ResultPart, keys: Keys): ResultPart[] {
    if (part.type === "opaque") {
      this.#drop(keys, this.#opaque());

      return [];
    }
    if (part.type === "image" && this.#to === "openai-chat") {
      this.#drop(
        keys,
        "an image in a tool result, which the openai-chat shape takes as text alone",
      );

      return [];
    }
    if (this.#to === "anthropic" && isBlank(part)) {
      this.#drop(keys, BLANK_TEXT);

      return [];
    }

    return [compact({ ...part, extras: this.#extras(part.extras, part.type, keys) })];
  }

  // A call keeps its object form. The source's retained text, while it still encodes the object, may spell a number
  // the object form does not hold as written, or repeat a key; else the object itself may hold a number the JSON
  // text sent spells otherwise. Either is listed, since the target sends the object form as text.
  #toolCall(part: ToolCallPart, keys: Keys): Part {
    const chat = this.#from === "openai-chat";
    const text = chat ? wrappedArguments(part.extras) : part.extras?.arguments;
    const spelled =
      this.#from !== "anthropic" && typeof text === "string" && part.arguments !== undefined;
    if (spelled && encodes(text, part.arguments)) {
      const { spelled: numbers, repeated } = roundings(text);
      const where = chat
        ? [...keys, "extras", "function", "arguments"]
        : [...keys, "extras", "arguments"];
      const losses = [
        ...(numbers.length > 0 ? [`spells ${numbers.join(", ")}`] : []),
        ...(repeated.length > 0
          ? [
              `repeats the key ${repeated.map((key) => JSON.stringify(key)).join(", ")} (the last kept)`,
            ]
          : []),
      ];
      if (losses.length > 0) {
        this.#drop(
          where,
          `the text the model wrote, which ${losses.join(", and ")} in the object form the ${this.#to} shape sends`,
        );
      }
    } else if (part.arguments !== undefined) {
      const lossy = lossyNumbers(part.arguments);
      if (lossy.length > 0) {
        this.#drop(
          [...keys, "arguments"],
          `arguments whose text the ${this.#to} shape sends spells ${lossy.join(", ")}`,
        );
      }
    }

    return compact({ ...part, extras: this.#extras(part.extras, "tool_call", keys) });
  }
}
