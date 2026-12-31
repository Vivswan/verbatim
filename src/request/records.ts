// The neutral request: the one shape a model call takes between a provider's wire body and the rest of the tool.
// A dialect parses a body into it and renders it back without loss: a key the neutral form has no field for stays
// in the nearest record's `extras`, and render writes the extras first and the neutral fields over them, so a field
// a caller set wins over what the provider sent. A message, a system block, and a part may carry an `origin`, which
// names what a derive rendered it from; it is never on the wire, so a request parsed from provider bytes carries
// none and render drops it.

import type { JsonObject } from "../shared/json.ts";

/** What joins the system blocks into the prompt's one text, and bounds a block inside it. */
export const BLOCK_SEPARATOR = "\n\n";

/** Every header a key goes under, in the order the recorder lists the ones a call carried. */
export const KEY_HEADERS = ["x-api-key", "authorization"] as const;

/** The header a request's key goes under: `x-api-key: <key>`, or `authorization: Bearer <key>`. */
export type KeyHeader = (typeof KEY_HEADERS)[number];

/** A key and the header it goes under. */
export interface Credential {
  readonly key: string;
  readonly keyHeader: KeyHeader;
}

/** Provider keys the neutral fields did not consume, written back under the rendered fields. */
export type Extras = JsonObject;

/** The harness that sent, or will send, the request; callers fill it, dialects leave it as given. */
export interface HarnessId {
  readonly name: string;
  readonly version: string;
}

/**
 * A block the harness puts in beside the trajectory's own (a reminder, the system turn). Each plug-in names its own
 * kinds, and the map prints a block as `injected <kind>`.
 */
export interface Injected {
  readonly from: "injected";
  readonly kind: string;
}

/**
 * What a derive rendered a message, or a part, from: a whole step by its ATIF step id; one content part of a step
 * by its index; one call, or one call's result, by its action id; the turn the request asks for (the user's text, or the
 * compaction prompt); or a block the harness puts in. One rule names a message's step or action, for every derive
 * and for a request read off the wire alike: a message that renders exactly one call, or exactly one result, names
 * that action; any other message names its step (`callsOrigin`). A part carries one only where its message's does
 * not cover it: a block put in among the step's own parts, the turn's prompt riding in the last message.
 */
export type Origin =
  | { readonly from: "step"; readonly step: number }
  | { readonly from: "part"; readonly step: number; readonly part: number }
  | { readonly from: "action"; readonly step: number; readonly action: string }
  | { readonly from: "turn" }
  | Injected;

/** What a derive rendered a system block from: the profile's prompt, or a block the harness puts in. */
export type SystemOrigin = { readonly from: "prompt" } | Injected;

/** A half-open character range in a text: start inclusive, end exclusive. */
export interface Span {
  readonly start: number;
  readonly end: number;
}

/** A span of text that varies run to run, with the GAPS.md kind of what varies in it. */
export interface NamedSpan extends Span {
  readonly kind: string;
}

/**
 * A text block. The provider's `type` key stays in extras because every provider also spells a lone text as a bare
 * string; a text part without extras renders in that bare form when it is the whole content. `stamps` are the spans
 * the derive stamped afresh (its clock), each with its token's kind: no dialect renders them, and a comparison
 * against a live request owns a difference inside them alone.
 */
export interface TextPart {
  readonly type: "text";
  readonly text: string;
  readonly origin?: Origin;
  readonly stamps?: readonly NamedSpan[];
  readonly extras?: Extras;
}

/**
 * A call's arguments in one of two forms, never both: `arguments`, the object the model's text encodes; or
 * `arguments_text`, that text itself where it encodes no object (a text that encodes one is the object form on
 * parse), and the whole input of a Responses custom tool's call whatever it encodes, the text being the call. The
 * Responses dialect sends the text as the model wrote it; the other two take the object form alone and refuse
 * such a call by its id.
 */
export type ToolCallArguments =
  | { readonly arguments: JsonObject; readonly arguments_text?: never }
  | { readonly arguments?: never; readonly arguments_text: string };

/** The model's call of a tool: its id, its tool's name, and its arguments in one of the two forms. */
export type ToolCallPart = {
  readonly type: "tool_call";
  readonly id: string;
  readonly name: string;
  readonly origin?: Origin;
  readonly extras?: Extras;
} & ToolCallArguments;

/** The result handed back for one tool call; `parts` is absent where the provider's result carried no content. */
export interface ToolResultPart {
  readonly type: "tool_result";
  readonly call_id: string;
  readonly parts?: readonly ResultPart[];
  readonly is_error?: boolean;
  readonly origin?: Origin;
  readonly extras?: Extras;
}

/** Where an image's bytes are: inline base64 with its media type, or a URL. */
export type ImageSource =
  | { readonly kind: "base64"; readonly media_type: string; readonly data: string }
  | { readonly kind: "url"; readonly url: string };

/** An image in a message or a tool result. */
export interface ImagePart {
  readonly type: "image";
  readonly source: ImageSource;
  readonly origin?: Origin;
  readonly extras?: Extras;
}

/** The model's reasoning, with the provider's signature over it when it gave one. */
export interface ReasoningPart {
  readonly type: "reasoning";
  readonly text: string;
  readonly signature?: string;
  readonly origin?: Origin;
  readonly extras?: Extras;
}

/**
 * A provider object the neutral vocabulary has no kind for, carried whole in its position. Where a provider's
 * message has more than one list, `slot` names the wire key of the list the part sat in; absent means the content.
 */
export interface OpaquePart {
  readonly type: "opaque";
  readonly body: JsonObject;
  readonly slot?: string;
  readonly origin?: Origin;
}

/** A text, image, or opaque part that carries no origin and no stamps: all a tool result holds, and what a dialect parses off the wire, origins and stamps being a derive's to lay on a message's parts afterwards. */
export type ResultPart = (TextPart | ImagePart | OpaquePart) & {
  readonly origin?: never;
  readonly stamps?: never;
};

/** The parts a message may hold. */
export type Part =
  TextPart | ToolCallPart | ToolResultPart | ImagePart | ReasoningPart | OpaquePart;

/** The two sides of a conversation; a provider's other roles ride in a message's extras. */
export type Role = "user" | "assistant";

/** One provider message or item; a turn is a run of same-role messages, which the dialects never merge. */
export interface Message {
  readonly role: Role;
  readonly parts: readonly Part[];
  readonly origin?: Origin;
  readonly extras?: Extras;
}

/** One block of the system prompt; `systemText` joins them. */
export interface SystemBlock {
  readonly text: string;
  readonly origin?: SystemOrigin;
  readonly extras?: Extras;
}

/** A tool the harness defines, with its JSON Schema parameters. */
export interface FunctionTool {
  readonly type: "function";
  readonly name: string;
  readonly description?: string;
  readonly parameters?: JsonObject;
  readonly extras?: Extras;
}

/** A provider-hosted tool the neutral form cannot name, carried whole in its position. */
export interface OpaqueTool {
  readonly type: "opaque";
  readonly body: JsonObject;
}

/** A tool in the request's tool list. */
export type Tool = FunctionTool | OpaqueTool;

/** The reasoning setting in the provider's own unit: an effort level, or a token budget. */
export interface ReasoningParams {
  readonly effort?: string;
  readonly budget_tokens?: number;
  readonly extras?: Extras;
}

/**
 * Sampling and transport settings; `stream` is the flag that asks for server-sent events.
 *
 * `temperature` belongs to the two OpenAI dialects. The Anthropic Messages API (version 2026-10-21) takes no sampling
 * parameters, so its dialect never sets this field and writes nothing from it. A `temperature`, `top_k`, or `top_p`
 * the body carried stays in `extras` and renders back unchanged.
 */
export interface Params {
  readonly max_tokens?: number;
  readonly temperature?: number;
  readonly stream?: boolean;
  readonly reasoning?: ReasoningParams;
  readonly extras?: Extras;
}

/**
 * What the harness sends above the body: the query after the dialect's path, empty for none, and its headers
 * besides the credential and the connection's own, names lowercase and a repeated name's values rejoined as one
 * comma-separated line, every value kept. The path is the dialect's.
 */
export type Head = {
  readonly query: string;
  readonly headers: Readonly<Record<string, string>>;
};

/**
 * One model call, in the shape every dialect parses into and renders from: the head, which no dialect reads or
 * writes, and the body's fields. Each list is absent where the provider's body had no such key and empty where it
 * had an empty one, so render writes back exactly what was there. `dialect` names whose words the extras are: the
 * dialect that parsed the request sets it, and another renders the request only once `translate` has respelled it.
 */
export interface Request extends Head {
  readonly harness: HarnessId;
  readonly dialect: DialectName;
  readonly model: string;
  readonly system?: readonly SystemBlock[];
  readonly tools?: readonly Tool[];
  readonly messages?: readonly Message[];
  readonly params: Params;
}

/** Token counts in the trajectory format's names; input counts every input token, cached ones included. */
export interface Metrics {
  readonly input_tokens: number;
  readonly output_tokens: number;
  readonly cache_read_tokens: number;
  readonly cache_write_tokens: number;
  readonly reasoning_tokens: number;
}

/** A provider wire format by name: the stems of the dialect files beside this one, tied to their files by the map keyed on it. */
export type DialectName = "anthropic" | "openai-responses" | "openai-chat";

/**
 * How the harness met the steps before the turn that carry none of its own rows: `resumed`, a process opened on the
 * written session at this turn, which puts its session-start pieces (the project file, the memory index, the
 * context pieces) with the turn and is what the real binary gives; `continuous`, one process from the first step,
 * which put them with the first step and adds at the turn only what a running process adds. A session the harness
 * wrote is met by its rows under either.
 */
export type History = "resumed" | "continuous";

/** The two histories, the closed set a caller's spelling is held to. */
export const HISTORIES = ["resumed", "continuous"] as const satisfies readonly History[];

/**
 * The order one response's results went out in, by call id, per response the live request showed in another order
 * than the composer's own: a composer that picks a response's result order takes the entry whose ids are that
 * response's over its rule. Empty, every response keeps the plug-in's order, the rows' or the completion order one
 * process wrote.
 */
export type ResultOrders = readonly (readonly string[])[];

/**
 * Where a path into a rendered body lands in the request it was rendered from: a system block, or a message and
 * the part the path reaches; the block or the part is absent where the path stops above one (a whole list, a
 * joined prompt).
 */
export type WireSite =
  | { readonly kind: "system"; readonly block?: number }
  | { readonly kind: "message"; readonly message: number; readonly part?: number };

/** Where a path into a rendered body lands, for one request. */
export type SiteFinder = (keys: readonly (string | number)[]) => WireSite | undefined;

/**
 * One provider wire format: its name, where its requests go, and both directions of the body and of usage. `path`
 * is the route under a provider's origin; `base` is the part of it a base URL in this dialect's convention already
 * carries, which its SDKs append the rest to (`/v1` for the OpenAI dialects, nothing for Anthropic's, whose base
 * URL excludes `/v1`), so a harness's endpoint knob is derived from that base, never from the origin.
 */
export interface Dialect<N extends DialectName = DialectName> {
  readonly name: N;
  readonly base: string;
  readonly path: string;
  readonly contentType: string;

  /** The request `head` was sent with, its body read off `wire`. */
  parse(wire: unknown, harness: HarnessId, head: Head): Request;

  /** The body, which the head rides above. */
  render(request: Request): JsonObject;

  /**
   * The finder of where a path into the body `render` writes for `request` lands in it, the body's layout read
   * once; none for a path outside the system and the messages.
   */
  sites(request: Request): SiteFinder;

  parseUsage(usage: unknown): Metrics;
  renderUsage(metrics: Metrics): JsonObject;
}

/** One part's own origin, by its message's index and its index in that message. */
export interface PartOrigin {
  readonly message: number;
  readonly part: number;
  readonly origin: Origin;
}

/** Where a replayed settings effect removed or inserted an item of a wire list: the list's pointer into the request (`/body/messages/2/content`), the index, and which. */
export type ListEdit =
  | { readonly list: string; readonly index: number; readonly kind: "removed" | "inserted" }
  | { readonly list: string; readonly kind: "replaced"; readonly length: number };

/**
 * The origins a derive lays on a request after the round trip through its dialect, which carries none: one per
 * system block and one per message, in order, and the parts with an origin of their own.
 */
export interface Origins {
  readonly system: readonly SystemOrigin[];
  readonly messages: readonly Origin[];
  readonly parts: readonly PartOrigin[];
}

/** The record with `extras` attached only when there is something to carry, so equality ignores empty extras. */
export function withExtras<T extends object>(record: T, extras: Extras): T & { extras?: Extras } {
  if (Object.keys(extras).length === 0) return record;

  return { ...record, extras };
}

/** The system prompt as one text, blocks joined by a blank line; empty with no blocks. */
export function systemText(request: Request): string {
  return (request.system ?? []).map((block) => block.text).join(BLOCK_SEPARATOR);
}

/** The names a tool list offers: a function tool's own, and an opaque tool's where its body carries one (a custom tool, a namespace, a server tool). */
export function toolNames(tools: readonly Tool[] | undefined): string[] {
  return (tools ?? []).flatMap((tool) => {
    const name = tool.type === "function" ? tool.name : tool.body.name;

    return typeof name === "string" ? [name] : [];
  });
}

/**
 * What a message of step `step` renders, by the one rule: the action, where the message is exactly one call or
 * exactly one result (`calls` names the calls its parts make or answer, `others` counts its other parts); else
 * the step.
 */
export function callsOrigin(step: number, calls: readonly string[], others: number): Origin {
  const [only] = calls;
  if (calls.length === 1 && only !== undefined && others === 0) {
    return { from: "action", step, action: only };
  }

  return { from: "step", step };
}

// The counts were checked by the caller; the lookup is typed all the same.

function originAt<O>(origins: readonly O[], index: number): O {
  const origin = origins[index];
  if (origin === undefined) throw new Error(`no origin at index ${index}`);

  return origin;
}

function withPartOrigins(message: Message, index: number, origins: readonly PartOrigin[]): Message {
  const own = origins.filter((entry) => entry.message === index);
  if (own.length === 0) return message;

  const parts = message.parts.map((part, at) => {
    const origin = own.find((entry) => entry.part === at)?.origin;

    return origin === undefined ? part : { ...part, origin };
  });

  return { ...message, parts };
}

// The messages list after one edit at `index`: the message origins and the parts' message indices follow.
function afterMessageEdit(
  origins: Origins,
  index: number,
  kind: "removed" | "inserted",
  inserted: Injected,
): Origins {
  const messages = [...origins.messages];
  if (kind === "removed") messages.splice(index, 1);
  else messages.splice(index, 0, inserted);
  const step = kind === "removed" ? -1 : 1;
  const parts = origins.parts
    .filter((part) => kind === "inserted" || part.message !== index)
    .map((part) =>
      part.message > index || (kind === "inserted" && part.message === index)
        ? { ...part, message: part.message + step }
        : part,
    );

  return { ...origins, messages, parts };
}

// One message's content list after one edit at `index`: the part's origin goes or arrives, the parts after it shift.
function afterPartEdit(
  origins: Origins,
  message: number,
  index: number,
  kind: "removed" | "inserted",
  inserted: Injected,
): Origins {
  const step = kind === "removed" ? -1 : 1;
  const parts = origins.parts
    .filter((part) => kind === "inserted" || part.message !== message || part.part !== index)
    .map((part) =>
      part.message === message &&
      (part.part > index || (kind === "inserted" && part.part === index))
        ? { ...part, part: part.part + step }
        : part,
    );

  return {
    ...origins,
    parts: kind === "inserted" ? [...parts, { message, part: index, origin: inserted }] : parts,
  };
}

// `length` origins, each `inserted`: what a list replaced whole by a settings effect holds.
function injectedList(length: number, inserted: Injected): Injected[] {
  return Array.from({ length }, () => inserted);
}

// The system origins after one edit: an item removed or inserted at its index, or the list replaced whole.
function editedSystem(
  system: readonly SystemOrigin[],
  edit: ListEdit,
  inserted: Injected,
): SystemOrigin[] {
  if (edit.kind === "replaced") return injectedList(edit.length, inserted);

  const edited = [...system];
  if (edit.kind === "removed") edited.splice(edit.index, 1);
  else edited.splice(edit.index, 0, inserted);

  return edited;
}

/**
 * `origins` after a settings replay's `edits` on the rendered wire, which the dialects lay out as `body.system`,
 * `body.messages`, and each message's `content` list: an item removed from or inserted into a message's content
 * drops or adds that part's origin and shifts the parts after it; one removed from or inserted into the messages
 * list does the same to the message origins and to the parts' message indices; one in the system list to the
 * system origins; a list replaced whole (a set or a remove at the list itself) carries `inserted` on every block
 * or message it now holds and drops the part origins under it. An inserted part, message or block carries
 * `inserted`. An edit in any other list is no part of the origins.
 */
export function originsAfterEdits(
  origins: Origins,
  edits: readonly ListEdit[],
  inserted: Injected,
): Origins {
  return edits.reduce((current, edit) => afterEdit(current, edit, inserted), origins);
}

// `origins` after one edit: in the system list, the messages list, or one message's content list; as they were for
// an edit in any other list.
function afterEdit(origins: Origins, edit: ListEdit, inserted: Injected): Origins {
  const [root, name, message, field, ...rest] = edit.list.split("/").slice(1);
  if (root !== "body" || rest.length > 0) return origins;
  if (name === "system" && message === undefined) {
    return { ...origins, system: editedSystem(origins.system, edit, inserted) };
  }
  if (name === "messages" && message === undefined) {
    return edit.kind === "replaced"
      ? { ...origins, messages: injectedList(edit.length, inserted), parts: [] }
      : afterMessageEdit(origins, edit.index, edit.kind, inserted);
  }
  if (name !== "messages" || message === undefined || field !== "content") return origins;

  const at = Number(message);

  return edit.kind === "replaced"
    ? { ...origins, parts: origins.parts.filter((part) => part.message !== at) }
    : afterPartEdit(origins, at, edit.index, edit.kind, inserted);
}

/**
 * `request` with `origins` laid on it by index, one per system block and one per message, and each named part's
 * own: what a derive does last, its dialect's round trip having dropped them.
 *
 * @throws {Error} the counts disagree with the request, a part origin names no part of it, or two name one part: a
 *   derive's defect
 */
export function withOrigins(request: Request, origins: Origins): Request {
  const system = request.system ?? [];
  const messages = request.messages ?? [];
  if (system.length !== origins.system.length || messages.length !== origins.messages.length) {
    throw new Error(
      `a derive named origins for ${origins.system.length} system blocks and ${origins.messages.length} messages, and rendered ${system.length} and ${messages.length}`,
    );
  }

  const stray = origins.parts.find(
    (entry) => messages[entry.message]?.parts[entry.part] === undefined,
  );
  if (stray !== undefined) {
    throw new Error(
      `a derive named an origin for part ${stray.part} of message ${stray.message}, which the request does not hold`,
    );
  }

  const seen = new Set<string>();
  const twice = origins.parts.find((entry) => {
    const key = `${entry.message}:${entry.part}`;
    if (seen.has(key)) return true;
    seen.add(key);

    return false;
  });
  if (twice !== undefined) {
    throw new Error(
      `a derive named two origins for part ${twice.part} of message ${twice.message}`,
    );
  }

  const blocks = system.map((block, index) => ({
    ...block,
    origin: originAt(origins.system, index),
  }));
  const placed = messages.map((message, index) =>
    withPartOrigins(
      { ...message, origin: originAt(origins.messages, index) },
      index,
      origins.parts,
    ),
  );

  return {
    ...request,
    ...(request.system === undefined ? {} : { system: blocks }),
    ...(request.messages === undefined ? {} : { messages: placed }),
  };
}

/**
 * The origins `request` carries, in the shape `withOrigins` lays back: what a derive takes off the request it built
 * before the round trip through its dialect.
 *
 * @throws {Error} a system block or a message carries none: a derive's defect, named by index
 */
export function originsOf(request: Request): Origins {
  const system = (request.system ?? []).map((block, index) => {
    if (block.origin === undefined) throw new Error(`system block ${index} names no origin`);

    return block.origin;
  });
  const messages = (request.messages ?? []).map((message, index) => {
    if (message.origin === undefined) throw new Error(`message ${index} names no origin`);

    return message.origin;
  });
  const parts = (request.messages ?? []).flatMap((message, index) =>
    message.parts.flatMap((part, at): PartOrigin[] =>
      part.origin === undefined ? [] : [{ message: index, part: at, origin: part.origin }],
    ),
  );

  return { system, messages, parts };
}

/** Whether `value` names a header a key goes under. */
export function isKeyHeader(value: string): value is KeyHeader {
  return KEY_HEADERS.some((name) => name === value);
}

/** The one header line a credential goes as: `x-api-key: <key>`, or `authorization: Bearer <key>`. */
export function credentialHeader({ key, keyHeader }: Credential): Record<string, string> {
  return keyHeader === "authorization" ? { authorization: `Bearer ${key}` } : { [keyHeader]: key };
}

/**
 * The headers a request goes out with: the head's own as measured or declared (the content type and the dialect's
 * version and beta headers), a caller's extra line over one of the same name, and the key last under its header,
 * as the harness sends it; a caller's line naming the key or the content type is refused where it enters.
 */
export function requestHeaders(
  head: Head,
  credential: Credential,
  extra: Readonly<Record<string, string>>,
): Record<string, string> {
  return { ...head.headers, ...extra, ...credentialHeader(credential) };
}
