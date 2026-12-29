// The dialects by name: each key is held to the name its dialect carries, so the table cannot miss a name the type
// admits or file a dialect under another one.

import { anthropic } from "./anthropic.ts";
import { openaiChat } from "./openai-chat.ts";
import { openaiResponses } from "./openai-responses.ts";
import type { Dialect, DialectName } from "./records.ts";

/** Every dialect, under its name. */
export const DIALECTS: { readonly [N in DialectName]: Dialect<N> } = {
  anthropic,
  "openai-responses": openaiResponses,
  "openai-chat": openaiChat,
};
