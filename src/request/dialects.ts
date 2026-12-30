// The dialects by name: each key is held to the name its dialect carries, so the table cannot miss a name the type
// admits or file a dialect under another one.

import { losslessJson } from "../shared/json.ts";
import { anthropic } from "./anthropic.ts";
import { openaiChat } from "./openai-chat.ts";
import { openaiResponses } from "./openai-responses.ts";
import type { Dialect, DialectName, Request } from "./records.ts";

/** Every dialect, under its name. */
export const DIALECTS: { readonly [N in DialectName]: Dialect<N> } = {
  anthropic,
  "openai-responses": openaiResponses,
  "openai-chat": openaiChat,
};

/**
 * The request as its wire `body` spells it, for one that crossed a JSON boundary (the recorder's log): a negative
 * zero or a number no double holds survives in the body's text alone, so the request is read off the bytes again,
 * under the head it was sent with.
 */
export function reparsed(request: Request, body: string): Request {
  return DIALECTS[request.dialect].parse(losslessJson(body), request.harness, request);
}
