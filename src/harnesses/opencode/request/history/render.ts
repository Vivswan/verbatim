// A step as the harness itself builds it for the model: @opencode/core 2.7.0's own builders over the step's row as
// the writer writes it (runner/to-llm-message.ts toLLMMessages, session/model-request.ts unsupportedParts and
// boundMedia, session/compaction.ts estimatePart), so the derive renders what the harness replays from the written
// session; @opencode/ai's request compiler then spells the messages for the dialect (wire.ts). The bundle carries
// those modules over the adapters scripts/bundle_entries.ts names, measured under node 24 and under bun by
// tests/scripts/build/opencode_core.test.ts.

import { Message } from "@opencode/ai";
import { estimatePart } from "@opencode/core/session/compaction";
import { boundMedia, unsupportedParts } from "@opencode/core/session/model-request";
import { toLLMMessages } from "@opencode/core/session/runner/to-llm-message";
import { type Capabilities, Ref } from "@opencode/schema/model";
import type { Info as SessionRow } from "@opencode/schema/session-message";
import { Schema } from "effect";
import type { Origin } from "../../../../request/records.ts";

const decodeRef = Schema.decodeUnknownSync(Ref);

/** A canonical message, as `Message.make` builds one. */
type Canonical = ReturnType<typeof Message.make>;

/** A session row as the writer builds it for a step (write.ts userRow, assistantRow, idleRow), what the package's builders and its prompt estimate read. */
export type Row = Record<string, unknown>;

/** How a built message's rendered messages are named: by one fixed origin, or by the step's calls rule (callsOrigin) over the calls and texts each rendered message holds. */
export type Naming = { readonly fixed: Origin } | { readonly calls: number };

/** One canonical message with the harness's count of it and how its rendered messages are named. */
export interface Built {
  readonly message: Canonical;
  readonly estimate: number;
  readonly naming: Naming;
}

/** What a response's row names where the step names none: the agent the probe ran as; `pinned` is the provider entry the request's model runs under. */
export interface RowDefaults {
  readonly agent: string | undefined;
  readonly pinned: string;
}

/** What a row replays under (to-llm-message.ts toLLMMessages): the request's model under the provider entry `pinned` and the key its protocol reads native data by. */
export interface Replay {
  readonly model: string;
  readonly pinned: string;
  readonly key: string;
}

/** What a request's media are judged by (session/model-request.ts unsupportedParts): the input modalities the model's entry takes, the provider its entrypoint is served by, and the language API it speaks (`model.api.name`). */
export interface Takes {
  readonly input: readonly string[];
  readonly provider: string;
  readonly api: string;
}

/** A response as the harness builds it: its own message, where it keeps a meaningful part, and one tool message per result of a call it ran locally. */
export interface AgentBuilt {
  readonly assistant: Built | undefined;
  readonly results: readonly Built[];
}

/** The writer's row as the store's decoded row, which the package's builders and readers take: they read a row's stored fields alone (its text and files, its parts, model, error and finish). */
export function sessionRow(data: Row): SessionRow {
  return data as unknown as SessionRow;
}

/** The capabilities a request's media are judged by (session/model-request.ts unsupportedParts): tools, the input modalities the entry takes, text out. */
export function capabilitiesOf(takes: Takes): Capabilities {
  return { tools: true, input: takes.input, output: ["text"] };
}

function estimateContent(parts: Canonical["content"]): number {
  return parts.reduce((sum, part) => sum + estimatePart(part), 0);
}

function built(message: Canonical, naming: Naming): Built {
  return { message, estimate: estimateContent(message.content), naming };
}

/**
 * The rows as the harness builds them (to-llm-message.ts toLLMMessages) for the request's model under the provider
 * entry `pinned`, each counted as the harness counts it (compaction.ts estimatePart) under `naming`; `key` is the
 * protocol's native key, under which a response's own data replays, the entry's name where a row carries none.
 */
export function rowsBuilt(
  rows: readonly Row[],
  model: string,
  pinned: string,
  naming: Naming,
  key?: string,
): Built[] {
  const ref = decodeRef({ providerID: pinned, id: model });

  return toLLMMessages(rows.map(sessionRow), ref, key).map((message) => built(message, naming));
}

/** A person's turn as the harness builds it over its row (to-llm-message.ts userContent), named by `origin`: nothing where the row has no content, as the harness sends no message for it. */
export function userBuilt(row: Row, origin: Origin, replay: Replay): Built | undefined {
  const { model, pinned, key } = replay;

  return rowsBuilt([row], model, pinned, { fixed: origin }, key)[0];
}

/**
 * A response as the harness builds it over the step's row and its parts (to-llm-message.ts assistant): its own
 * message where it keeps a meaningful part, then the tool messages of the calls it ran locally. The row is the one
 * the harness reads, settled on resume where the settlement reaches it (history.ts readRow).
 */
export function agentBuilt(row: Row, stepId: number, replay: Replay): AgentBuilt {
  const { model, pinned, key } = replay;
  const messages = rowsBuilt([row], model, pinned, { calls: stepId }, key);

  return {
    assistant: messages.find((made) => made.message.role === "assistant"),
    results: messages.filter((made) => made.message.role === "tool"),
  };
}

/**
 * A row of a holder's idle list as the harness replays it (to-llm-message.ts): one effort note for a model-switched
 * row whose model and previous both name the request's model (`model` under the entry `pinned`) with variants that
 * ask an effort (modelSwitched); a system message of its text for a `system` notice row; nothing for any other row.
 */
export function switchedBuilt(
  row: Row,
  model: string,
  pinned: string,
  origin: Origin,
): Built | undefined {
  return rowsBuilt([row], model, pinned, { fixed: origin })[0];
}

/** A message of one text under a fixed origin: the compaction prompt. */
export function textBuilt(value: string, origin: Origin): Built {
  return built(Message.make({ role: "user", content: [{ type: "text", text: value }] }), {
    fixed: origin,
  });
}

/**
 * The built messages as the harness prepares every request's (session/model-request.ts prepare): each media the
 * model takes or the harness's error text in its place (unsupportedParts), then the media budgets (boundMedia); a
 * step's message and a replayed window's message alike, a changed one counted again under its own naming.
 */
export function prepared(history: readonly Built[], takes: Takes): Built[] {
  const messages = boundMedia(
    unsupportedParts(
      history.map((made) => made.message),
      capabilitiesOf(takes),
      takes.provider,
      takes.api,
    ),
  );

  return history.map((made, index) => {
    const message = messages[index];

    return message === undefined || message === made.message ? made : built(message, made.naming);
  });
}
