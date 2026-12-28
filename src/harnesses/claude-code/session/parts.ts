// Claude Code's content blocks and ATIF's parts, each way. A block kind ATIF names becomes its part, with the block's
// other keys kept under the extension so the writer restores the block as it was; an image's bytes become a blob the
// part names by digest; any other block rides whole as a data part. A text block keeps its `type` key as an extra,
// as the request dialects do, so a lone text written as a bare string and one written as a block read back to the
// forms they had.

import { type Blobs, sha256Urn } from "../../../atif/blobs.ts";
import {
  type Action,
  type ContentPart,
  type Extensions,
  type Sha256Urn,
  type Step,
  VERBATIM_EXTENSION_NAMESPACE,
} from "../../../atif/records.ts";
import { isJsonObject, type JsonObject } from "../../../json.ts";
import type { Block } from "../records.ts";

const THINKING_KEYS = ["type", "thinking", "signature"];
const TOOL_USE_KEYS = ["type", "id", "name", "input"];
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

// The keys of a block beyond the ones the part carries; a block is parsed JSON, so its values are JSON values.
function rest(block: Block, keys: readonly string[]): JsonObject {
  return Object.fromEntries(
    Object.entries(block).filter(([key]) => !keys.includes(key)),
  ) as JsonObject;
}

function extensionOf(payload: PartExtension): Extensions | undefined {
  const present = Object.fromEntries(
    Object.entries(payload).filter(([, value]) => value !== undefined),
  );
  if (Object.keys(present).length === 0) return undefined;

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
  const extras = rest(block, keys);

  return Object.keys(extras).length === 0 ? undefined : extras;
}

function textPartOf(block: Block, text: string, injected: string | undefined): ContentPart {
  return withExtension(
    { type: "text", text },
    {
      extras: extrasOf(block, ["text"]),
      injected: injected === undefined ? undefined : { kind: injected },
    },
  );
}

function reasoningPartOf(block: Block, text: string): ContentPart {
  const signature = typeof block.signature === "string" ? block.signature : undefined;

  return withExtension(
    { type: "reasoning", reasoning: signature === undefined ? { text } : { text, signature } },
    { extras: extrasOf(block, THINKING_KEYS) },
  );
}

function mediaPartOf(
  block: Block,
  source: JsonObject,
  type: "image" | "document",
): ReadPart | undefined {
  if (source.type !== BASE64_SOURCE) return undefined;
  if (typeof source.data !== "string" || typeof source.media_type !== "string") return undefined;

  const bytes = new Uint8Array(Buffer.from(source.data, "base64"));
  const digest = sha256Urn(bytes);
  const part: ContentPart = {
    type,
    source: { media_type: source.media_type, digest, size_bytes: bytes.length },
  };

  const sourceExtras = rest(source as Block, ["type", "media_type", "data"]);
  const extras = {
    ...extrasOf(block, ["type", "source"]),
    ...(Object.keys(sourceExtras).length === 0 ? {} : { source: sourceExtras }),
  };

  return {
    part: withExtension(part, { extras: Object.keys(extras).length === 0 ? undefined : extras }),
    blob: [digest, bytes],
  };
}

function toolUsePartOf(block: Block): ReadPart | undefined {
  if (typeof block.id !== "string" || typeof block.name !== "string") return undefined;
  if (!isJsonObject(block.input)) return undefined;

  const extras = extrasOf(block, TOOL_USE_KEYS);
  const action: Action = { action_id: block.id, name: block.name, arguments: block.input };

  return {
    part: withExtension({ type: "action", action_id: block.id }, { extras }),
    action,
  };
}

/** The part a block reads as; `injected` names the attachment kind when the harness, not the user, wrote it. */
export function partOfBlock(block: Block, injected?: string): ReadPart {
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

  if (block.type === "tool_use") {
    const read = toolUsePartOf(block);
    if (read !== undefined) return read;
  }

  return { part: { type: "data", data: { ...block } as unknown as JsonObject } };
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
  const { type: _type, text: _text, ...others } = extras ?? {};

  return { type: "text", text, ...others } as Block;
}

/**
 * The block a part writes as; `actions` resolves an action part to its tool_use, `blobs` an image or document to its
 * bytes. Audio and video have no block in the Messages API and refuse.
 *
 * @throws {Error} an action part names no action of the step, a media part names a blob that is not there, or the
 *   part kind has no block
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
          `${part.type} part ${part.source.digest ?? "without a digest"} names no blob of the document`,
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
      if (action === undefined) throw new Error(`action part ${part.action_id} names no action`);

      const block = {
        type: "tool_use",
        id: action.action_id,
        name: action.name,
        input: action.arguments ?? {},
      };

      return { ...payload.extras, ...block } as Block;
    }
    case "data":
      return part.data as Block;
    default:
      throw new Error(`the Messages API has no block for a ${part.type} part`);
  }
}

/** A message's content from its parts: a bare string for one text part without extras, blocks otherwise. */
export function contentOfParts(
  parts: readonly ContentPart[],
  actions: readonly Action[],
  blobs: Blobs,
): string | readonly Block[] {
  const [first] = parts;
  if (parts.length === 1 && first?.type === "text" && payloadOf(first).extras === undefined) {
    return first.text;
  }

  return parts.map((part) => blockOfPart(part, actions, blobs));
}

/** The injected kind a part carries, when the harness wrote it. */
export function injectedKindOf(part: ContentPart): string | undefined {
  return payloadOf(part).injected?.kind;
}

/** The blocks of one response: the parts in order, then a tool_use for every action no action part named. */
export function responseBlocks(step: Step, blobs: Blobs): Block[] {
  const actions = step.actions ?? [];
  const parts = step.content ?? [];
  const named = new Set(parts.flatMap((part) => (part.type === "action" ? [part.action_id] : [])));
  const unnamed = actions.filter((action) => !named.has(action.action_id));

  return [
    ...parts.map((part) => blockOfPart(part, actions, blobs)),
    ...unnamed.map((action) =>
      blockOfPart({ type: "action", action_id: action.action_id }, actions, blobs),
    ),
  ];
}
