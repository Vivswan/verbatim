// Claude Code's content blocks and ATIF's parts, each way. A block kind ATIF names becomes its part, with the block's
// other keys kept under the extension so the writer restores the block as it was; an image's bytes become a blob the
// part names by digest; any other block rides whole as a data part. A text block keeps its `type` key as an extra,
// as the request dialects do, so a lone text written as a bare string and one written as a block read back to the
// forms they had.

import { isDeepStrictEqual } from "node:util";
import { isEmptyObject, omit, pickBy, takeWhile } from "es-toolkit";
import { base64 } from "rfc4648";
import { type Blobs, sha256Urn } from "../../../atif/document/blobs.ts";
import { markedContent } from "../../../atif/document/model.ts";
import {
  type Action,
  type ContentPart,
  type Extensions,
  type Sha256Urn,
  type Step,
  VERBATIM_EXTENSION_NAMESPACE,
} from "../../../atif/document/records.ts";
import { isJsonObject, type JsonObject } from "../../../shared/json.ts";
import { type Block, NAMESPACE_KEYS, type RenderedFragment } from "../harness/records.ts";

/**
 * The block fields the conversion takes from the part itself, by part kind (`source` the media source's): what a
 * part's extras never carry back, since the block built from the part overwrites them.
 */
export const BUILT_KEYS = {
  text: ["text"],
  reasoning: ["type", "thinking", "signature"],
  image: ["type"],
  document: ["type"],
  action: ["type", "id", "name", "input"],
  source: ["type", "media_type", "data"],
} as const;
const BASE64_SOURCE = "base64";

/** A part read from a block, with the action a tool_use block opens or the bytes an image block carried. */
export interface ReadPart {
  readonly part: ContentPart;
  readonly action?: Action;
  readonly blob?: readonly [Sha256Urn, Uint8Array];
}

/** What the extension on a part holds: the block's other keys, and the injected kind. */
interface PartExtension {
  readonly extras?: JsonObject;
  readonly injected?: { readonly kind: string };
}
// The keys a part's payload is written with are the ones the walk allows there.
const PART_KEYS: readonly (keyof PartExtension)[] = NAMESPACE_KEYS.part;

function extensionOf(payload: PartExtension): Extensions | undefined {
  const present = pickBy(payload, (value, key) => PART_KEYS.includes(key) && value !== undefined);
  if (isEmptyObject(present)) return undefined;

  return { [VERBATIM_EXTENSION_NAMESPACE]: present as unknown as JsonObject };
}

function payloadOf(part: ContentPart): PartExtension {
  return (part.extensions?.[VERBATIM_EXTENSION_NAMESPACE] ?? {}) as PartExtension;
}

function withExtension(part: ContentPart, payload: PartExtension): ContentPart {
  const extensions = extensionOf(payload);
  if (extensions === undefined) return part;

  return { ...part, extensions };
}

function extrasOf(block: Block, keys: readonly string[]): JsonObject | undefined {
  const extras = omit(block as JsonObject, keys);

  return isEmptyObject(extras) ? undefined : extras;
}

function textPartOf(block: Block, text: string, injected: string | undefined): ContentPart {
  return withExtension(
    { type: "text", text },
    {
      extras: extrasOf(block, BUILT_KEYS.text),
      injected: injected === undefined ? undefined : { kind: injected },
    },
  );
}

function reasoningPartOf(block: Block, text: string): ContentPart {
  const signature = typeof block.signature === "string" ? block.signature : undefined;

  return withExtension(
    { type: "reasoning", reasoning: signature === undefined ? { text } : { text, signature } },
    { extras: extrasOf(block, BUILT_KEYS.reasoning) },
  );
}

function mediaPartOf(
  block: Block,
  source: JsonObject,
  type: "image" | "document",
): ReadPart | undefined {
  if (source.type !== BASE64_SOURCE) return undefined;
  if (typeof source.data !== "string" || typeof source.media_type !== "string") return undefined;

  // rfc4648's strict parse, the spelling `blockOfPart` writes back: Node's decoder takes a missing pad, a line break
  // and the URL-safe alphabet, and such a source would write back as another text than the row's.
  const bytes = base64.parse(source.data);
  const digest = sha256Urn(bytes);
  const part: ContentPart = {
    type,
    source: { media_type: source.media_type, digest, size_bytes: bytes.length },
  };

  const sourceExtras = omit(source, BUILT_KEYS.source);
  const extras = {
    ...extrasOf(block, [...BUILT_KEYS[type], "source"]),
    ...(isEmptyObject(sourceExtras) ? {} : { source: sourceExtras }),
  };

  return {
    part: withExtension(part, { extras: isEmptyObject(extras) ? undefined : extras }),
    blob: [digest, bytes],
  };
}

/** A `tool_use` block that reads as a call (an action part): a string id, a string name, and an object input. */
export interface CallBlock extends Block {
  readonly type: "tool_use";
  readonly id: string;
  readonly name: string;
  readonly input: JsonObject;
}

/** Whether a block reads as a call (an action part, CallBlock); any other `tool_use` reads as data. */
export function isCallBlock(block: Block): block is CallBlock {
  return (
    block.type === "tool_use" &&
    typeof block.id === "string" &&
    typeof block.name === "string" &&
    isJsonObject(block.input)
  );
}

function toolUsePartOf(block: CallBlock): ReadPart {
  const extras = extrasOf(block, BUILT_KEYS.action);
  // An empty input is the block's spelling of no arguments, so the reader gives none back.
  const action: Action = {
    action_id: block.id,
    name: block.name,
    ...(isEmptyObject(block.input) ? {} : { arguments: block.input }),
  };

  return {
    part: withExtension({ type: "action", action_id: block.id }, { extras }),
    action,
  };
}

/** The part a block reads as; `injected` names the attachment kind when the harness, not the user, wrote it. */
function partOfBlock(block: Block, injected?: string): ReadPart {
  if (block.type === "text" && typeof block.text === "string") {
    return { part: textPartOf(block, block.text, injected) };
  }

  if (block.type === "thinking" && typeof block.thinking === "string") {
    return { part: reasoningPartOf(block, block.thinking) };
  }

  if ((block.type === "image" || block.type === "document") && isJsonObject(block.source)) {
    const read = mediaPartOf(block, block.source, block.type);
    if (read !== undefined) return read;
  }

  if (isCallBlock(block)) return toolUsePartOf(block);

  return { part: { type: "data", data: { ...block } as unknown as JsonObject } };
}

/** A block's identity among a response's blocks: a call by its id, any other block by its kind and its rank among that kind. */
export function blockIdentities(
  blocks: readonly { readonly type: unknown; readonly id?: unknown }[],
): string[] {
  const ranks = new Map<string, number>();

  return blocks.map((block) => {
    const type = String(block.type);
    if (type === "tool_use" && typeof block.id === "string") return `call:${block.id}`;

    const rank = ranks.get(type) ?? 0;
    ranks.set(type, rank + 1);

    return `${type}#${rank}`;
  });
}

/**
 * The kind and call id each part's block carries, as `blockIdentities` reads them, without building the block; a
 * data part's block goes verbatim, its id with it.
 */
export function identityBlocksOf(
  parts: readonly ContentPart[],
): { readonly type: string; readonly id?: unknown }[] {
  return parts.map((part) => {
    if (part.type === "action") return { type: "tool_use", id: part.action_id };
    if (part.type === "reasoning") return { type: "thinking" };
    if (part.type === "data") return { type: String(part.data.type), id: part.data.id };

    return { type: part.type };
  });
}

/** A block's identity, as a record keeps it: its kind, and a call's id. */
export function identityOf(block: Block): { readonly type: string; readonly id?: string } {
  return block.type === "tool_use" && typeof block.id === "string"
    ? { type: block.type, id: block.id }
    : { type: block.type };
}

/**
 * An attachment's fragments as its record keeps them: each one's form alone, a bare string as the empty string,
 * blocks as their identities.
 */
export function fragmentFormsOf(fragments: readonly RenderedFragment[]): RenderedFragment[] {
  return fragments.map(({ content }) => ({
    content: typeof content === "string" ? "" : content.map(identityOf),
  }));
}

/** One part slot of an attachment's fragments: the fragment it is in, its form, and the block identity it renders. */
export interface FragmentSlot {
  readonly fragment: number;
  readonly form: "string" | "block";
  readonly identity: { readonly type: string; readonly id?: string };
}

/** The slots `fragments` render, in order: a bare string one text, a block fragment one per block. */
export function fragmentSlots(fragments: readonly RenderedFragment[]): FragmentSlot[] {
  return fragments.flatMap(({ content }, fragment): FragmentSlot[] =>
    typeof content === "string"
      ? [{ fragment, form: "string", identity: { type: "text" } }]
      : content.map((block) => ({ fragment, form: "block", identity: identityOf(block) })),
  );
}

/**
 * Whether `parts` fill `fragments` as their record keeps them: one per slot, a text part where the slot is a bare
 * string, each of its slot's block identity.
 */
export function fitsFragments(
  fragments: readonly RenderedFragment[],
  parts: readonly ContentPart[],
): boolean {
  const slots = fragmentSlots(fragments);
  if (slots.length !== parts.length) return false;
  if (slots.some((slot, at) => slot.form === "string" && parts[at]?.type !== "text")) return false;

  const live = blockIdentities(identityBlocksOf(parts));
  const same = blockIdentities(slots.map((slot) => slot.identity));

  return isDeepStrictEqual(live, same);
}

/** The kind of part the reader gives a block back as: a typed part's, or `data` for a block it keeps whole. */
export function partKindOf(block: Block): ContentPart["type"] {
  return partOfBlock(block).part.type;
}

/** The parts of a message's content: one text part for a bare string, one part per block otherwise. */
export function partsOfContent(
  content: string | readonly Block[],
  injected?: string,
): readonly ReadPart[] {
  if (typeof content === "string") {
    const part: ContentPart = { type: "text", text: content };

    return [
      { part: withExtension(part, injected === undefined ? {} : { injected: { kind: injected } }) },
    ];
  }

  return content.map((block) => partOfBlock(block, injected));
}

// A text block's type and text are the part's; the other keys the harness wrote ride along behind them.
function textBlockOf(text: string, extras: JsonObject | undefined): Block {
  const others = extras === undefined ? {} : omit(extras, ["type", "text"]);

  return { type: "text", text, ...others } as Block;
}

/**
 * The block a part writes as; `actions` resolves an action part to its tool_use, `blobs` an image or document to its
 * bytes. The walk's clean pass builds every block the rows and the derivation take (session/admitted.ts): audio
 * and video have no block in the Messages API, and the walk refused those parts, a marker naming no action, and a
 * media part naming no blob before it built any, so a throw here is the walk's own invariant.
 */
export function blockOfPart(part: ContentPart, actions: readonly Action[], blobs: Blobs): Block {
  const payload = payloadOf(part);
  switch (part.type) {
    case "text":
      return textBlockOf(part.text, payload.extras);
    case "reasoning": {
      const { text = "", signature } = part.reasoning;
      const block = {
        type: "thinking",
        thinking: text,
        ...(signature === undefined ? {} : { signature }),
      };

      return { ...payload.extras, ...block } as Block;
    }
    case "image":
    case "document": {
      const bytes = part.source.digest === undefined ? undefined : blobs.get(part.source.digest);
      if (bytes === undefined) {
        throw new Error(
          `a ${part.type} part without a blob was refused by the walk before any block was built`,
        );
      }

      const { source: sourceExtras, ...extras } = payload.extras ?? {};
      const source = {
        ...(isJsonObject(sourceExtras) ? sourceExtras : {}),
        type: BASE64_SOURCE,
        media_type: part.source.media_type,
        data: Buffer.from(bytes).toString("base64"),
      };

      return { ...extras, type: part.type, source } as Block;
    }
    case "action": {
      const action = actions.find((candidate) => candidate.action_id === part.action_id);
      if (action === undefined) {
        throw new Error(
          "a marker naming no action was refused by the walk before any block was built",
        );
      }

      // The harness fills a call block's `input` last, from the stream's deltas, so a key beside the four it
      // builds (`caller` at 2.1.353) sits before it (GAPS store-fields).
      return {
        type: "tool_use",
        id: action.action_id,
        name: action.name,
        ...omit(payload.extras ?? {}, BUILT_KEYS.action),
        input: action.arguments ?? {},
      } as Block;
    }
    case "data":
      return part.data as Block;
    default:
      throw new Error(`a ${part.type} part was refused by the walk before any block was built`);
  }
}

/** A message's content from its parts: a bare string for one text part without extras, blocks otherwise. */
export function contentOfParts(
  parts: readonly ContentPart[],
  actions: readonly Action[],
  blobs: Blobs,
): string | readonly Block[] {
  const bare = bareTextOf(parts);

  return bare ?? parts.map((part) => blockOfPart(part, actions, blobs));
}

// The one text a content of `parts` is: one text part without extras, which the rows spell bare; none otherwise.
function bareTextOf(parts: readonly ContentPart[]): string | undefined {
  const [first] = parts;
  const bare =
    parts.length === 1 && first?.type === "text" && payloadOf(first).extras === undefined;

  return bare ? first.text : undefined;
}

/** A message's content as blocks: a bare string as one text block, blocks as they are. */
export function blocksOfContent(content: string | readonly Block[]): Block[] {
  return typeof content === "string" ? [{ type: "text", text: content }] : [...content];
}

/** The injected kind a part carries, when the harness wrote it. */
export function injectedKindOf(part: ContentPart): string | undefined {
  return payloadOf(part).injected?.kind;
}

/**
 * The kind the harness injected a step's text as, read off its text parts alone, as the writer sees them; the walk
 * judges by the texts its own drops leave (injectedLeft there).
 */
export function injectedOf(step: Step): string | undefined {
  return (step.content ?? [])
    .filter((part) => part.type === "text")
    .map(injectedKindOf)
    .find((kind) => kind !== undefined);
}

/** The blocks of one response: the parts in order, then a tool_use for every call no part names (markedContent). */
export function responseBlocks(step: Step, blobs: Blobs): Block[] {
  const actions = step.actions ?? [];

  return markedContent(step).map((part) => blockOfPart(part, actions, blobs));
}

/** `object` with `key` set to `value` right after `after`, at the end when `after` is absent, and never twice. */
export function insertAfter(
  object: Record<string, unknown>,
  after: string,
  key: string,
  value: unknown,
): Record<string, unknown> {
  const entries = Object.entries(object).filter(([name]) => name !== key);
  const at = entries.findIndex(([name]) => name === after);
  const placed: [string, unknown][] =
    at === -1
      ? [...entries, [key, value]]
      : [...entries.slice(0, at + 1), [key, value], ...entries.slice(at + 1)];

  return Object.fromEntries(placed);
}

/**
 * The tool_result block of `action`: the harness's own block as `template` where a record kept one (its content
 * gone, or a persisted block's text, which `content` replaces), `is_error` saying what the action says, present
 * where the harness wrote it or where the action errored; `content` is the output's content as the walk admitted
 * it (session/admitted.ts).
 *
 * An empty output is spelled as the template did, an empty list where the block had one and no content where it
 * had none (GAPS several-block-result-row). A fresh result, with no template, spells it as an empty list.
 */
export function resultBlock(
  action: Action,
  template: Block | undefined,
  content: string | readonly Block[],
): Block {
  const output = action.output ?? [];
  const base: Record<string, unknown> = template ?? {
    tool_use_id: action.action_id,
    type: "tool_result",
  };
  const errored = action.errored === true;
  const withError = "is_error" in base || errored ? { ...base, is_error: errored } : base;
  const named = { ...withError, tool_use_id: action.action_id };
  if (output.length === 0 && template !== undefined && !("content" in template))
    return named as unknown as Block;

  return insertAfter(named, "type", "content", content) as Block;
}

/**
 * The head run of `tool_result` blocks of a user content opening with one: the results the reader folds into
 * their calls, the one shape of a result row; none for a string, or a content opening with another block.
 */
export function headResultsOf(content: string | readonly Block[]): Block[] {
  return typeof content === "string"
    ? []
    : takeWhile(content, (block) => block.type === "tool_result");
}
