// The fixture side every dialect test shares: the hand-authored wire bodies under tests/fixtures/requests, the
// reduction of a parsed request to the form the three dialects must agree on, with extras and the harness off and
// consecutive same-role messages merged into turns, and a derived request with its origins off, for comparing it
// with a request read off the wire, which names none.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { omit } from "es-toolkit";
import type {
  DialectName,
  HarnessId,
  Head,
  Message,
  Part,
  Request,
  SystemBlock,
  Tool,
} from "../../src/request/records.ts";
import { compact } from "../../src/request/util.ts";
import { isJsonObject, type JsonObject, losslessJson } from "../../src/shared/json.ts";

const ROOT = resolve(import.meta.dir, "..", "fixtures", "requests");
const TRANSLATE_ROOT = join(ROOT, "translate");

/** The harness every test hands to parse; no fixture names one. */
export const HARNESS: HarnessId = { name: "example-harness", version: "1.0.0" };

/** The head every test hands to parse beside the harness: the fixtures are bodies, sent under nothing of their own. */
export const HEAD: Head = { query: "", headers: {} };

/** One hand-authored wire body, named by its file. */
export type Fixture = readonly [name: string, wire: JsonObject];

// A fixture is a wire body, so it is read as the live boundary reads one: a number the double would round stays
// its literal.
function readJson(file: string): JsonObject {
  const value = losslessJson(readFileSync(file, "utf8"));
  if (!isJsonObject(value)) throw new Error(`${file}: a fixture is a JSON object`);

  return value;
}

/** One hand-authored wire body as its text, byte for byte. */
export function fixtureText(dialect: string, scenario: string): string {
  return readFileSync(join(ROOT, dialect, `${scenario}.json`), "utf8");
}

/** Every wire body under the dialect's fixture folder, by file name. */
export function fixtures(dialect: string): Fixture[] {
  const dir = join(ROOT, dialect);

  return readdirSync(dir)
    .filter((file) => file.endsWith(".json"))
    .sort()
    .map((file) => [basename(file, ".json"), readJson(join(dir, file))]);
}

/** The pinned neutral form of a scenario the dialects share, or none for a dialect-only scenario. */
export function neutralFixture(scenario: string): JsonObject | undefined {
  const file = join(ROOT, "neutral", `${scenario}.json`);
  if (!existsSync(file)) return undefined;

  return readJson(file);
}

/** The scenario names that have a pinned neutral form. */
export function neutralScenarios(): string[] {
  return readdirSync(join(ROOT, "neutral"))
    .filter((file) => file.endsWith(".json"))
    .map((file) => basename(file, ".json"))
    .sort();
}

// The neutral fields of each record by name, so a key called "extras" inside arguments or a schema is left alone.
function barePart(part: Part): unknown {
  switch (part.type) {
    case "text":
      return { type: "text", text: part.text };
    case "image":
      return { type: "image", source: part.source };
    case "tool_call":
      return compact({
        type: "tool_call",
        id: part.id,
        name: part.name,
        arguments: part.arguments,
        arguments_text: part.arguments_text,
      });
    case "tool_result":
      return compact({
        type: "tool_result",
        call_id: part.call_id,
        parts: part.parts?.map(barePart),
        is_error: part.is_error,
      });
    case "reasoning":
      return compact({ type: "reasoning", text: part.text, signature: part.signature });
    case "opaque":
      return part;
  }
}

function bareTool(tool: Tool): unknown {
  if (tool.type === "opaque") return tool;

  return compact({
    type: "function",
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
  });
}

function turns(messages: readonly Message[]): Message[] {
  const merged: Message[] = [];
  for (const message of messages) {
    const last = merged.at(-1);
    if (last?.role === message.role) {
      merged[merged.length - 1] = { role: last.role, parts: [...last.parts, ...message.parts] };
      continue;
    }

    merged.push({ role: message.role, parts: message.parts });
  }

  return merged;
}

/** The request as the dialects must agree on it: no extras, no harness, messages merged into turns. */
export function neutralForm(request: Request): unknown {
  const { params } = request;
  const reasoning =
    params.reasoning === undefined
      ? undefined
      : compact({ effort: params.reasoning.effort, budget_tokens: params.reasoning.budget_tokens });

  return compact({
    model: request.model,
    system: request.system?.map((block) => ({ text: block.text })),
    tools: request.tools?.map(bareTool),
    messages: turns(request.messages ?? []).map((message) => ({
      role: message.role,
      parts: message.parts.map(barePart),
    })),
    params: compact({
      max_tokens: params.max_tokens,
      temperature: params.temperature,
      stream: params.stream,
      reasoning,
    }),
  });
}

function withoutPartOrigin(part: Part): Part {
  return omit(part, ["origin"]) as Part;
}

function withoutMessageOrigin(message: Message): Message {
  return { ...omit(message, ["origin"]), parts: message.parts.map(withoutPartOrigin) };
}

function withoutBlockOrigin(block: SystemBlock): SystemBlock {
  return omit(block, ["origin"]);
}

/** `request` with every origin off its system blocks, messages, and parts; a result's nested parts carry none. */
export function withoutOrigins(request: Request): Request {
  const system = request.system?.map(withoutBlockOrigin);
  const messages = request.messages?.map(withoutMessageOrigin);

  return {
    ...request,
    ...(system === undefined ? {} : { system }),
    ...(messages === undefined ? {} : { messages }),
  };
}

/**
 * A thrown refusal naming `kind` and, after it, `path`, the path bounded on both sides by a character no path has,
 * so a longer path under it (messages[0] for messages) or over it (params.extras.params.max_tokens for
 * params.max_tokens) does not pass; with no path, the kind alone.
 */
export function refusing(kind: string, path?: string): RegExp {
  const named = path === undefined ? "" : `.*(?<![\\w\\].])${RegExp.escape(path)}(?![\\w[.])`;

  return new RegExp(`${RegExp.escape(kind)}${named}`);
}

// The fixture translations a shape refuses, by hand: the Responses and chat fixtures naming no token limit toward
// Anthropic, the tool-call ones ending with the assistant's call toward Anthropic, and the minimal fixtures
// carrying no message toward chat, each named by the kind of its refusal and the path it names. Any other refusal
// fails the census.
export const REFUSED: Readonly<Record<string, Readonly<Record<string, RegExp>>>> = {
  "anthropic->openai-chat": { minimal: refusing("requires a message") },
  "openai-responses->anthropic": {
    "edge-spellings": refusing("requires", "params.max_tokens"),
    minimal: refusing("requires", "params.max_tokens"),
    nulls: refusing("requires", "params.max_tokens"),
    "tool-call": refusing("ending with an assistant turn", "messages[1]"),
  },
  "openai-responses->openai-chat": { minimal: refusing("requires a message") },
  "openai-chat->anthropic": {
    "edge-spellings": refusing("requires", "params.max_tokens"),
    minimal: refusing("requires", "params.max_tokens"),
    nulls: refusing("requires", "params.max_tokens"),
    "tool-call": refusing("ending with an assistant turn", "messages[1]"),
  },
};

/** The three dialects, and every ordered pair of them. */
export const NAMES: readonly DialectName[] = ["anthropic", "openai-responses", "openai-chat"];
export const PAIRS = NAMES.flatMap((from) =>
  NAMES.filter((to) => to !== from).map((to) => [from, to] as const),
);

/** A hand-authored pair fixture: a source body, the exact target body, and the dropped paths. */
export interface PairFixture {
  readonly source: JsonObject;
  readonly target: JsonObject;
  readonly dropped: readonly { readonly path: string }[];
}

/** The pair fixture from `from` to `to`. */
export function pairFixture(from: DialectName, to: DialectName): PairFixture {
  return readJson(join(TRANSLATE_ROOT, `${from}-to-${to}.json`)) as unknown as PairFixture;
}

// A request with an extras key of no provider at every site a record carries extras.
export function invented(dialect: DialectName): Request {
  const extras = { x_invented: 1 };

  return {
    harness: HARNESS,
    dialect,
    ...HEAD,
    model: "m",
    system: [{ text: "Be brief.", extras }],
    tools: [{ type: "function", name: "read_file", parameters: { type: "object" }, extras }],
    messages: [
      {
        role: "user",
        extras,
        parts: [
          { type: "text", text: "Open notes.txt", extras },
          { type: "image", source: { kind: "url", url: "https://example.com/a.png" }, extras },
        ],
      },
      {
        role: "assistant",
        parts: [
          { type: "reasoning", text: "Looking.", extras },
          { type: "tool_call", id: "call_1", name: "read_file", arguments: { path: "n" }, extras },
        ],
      },
      {
        role: "user",
        parts: [
          {
            type: "tool_result",
            call_id: "call_1",
            parts: [{ type: "text", text: "Milk", extras }],
            extras,
          },
        ],
      },
    ],
    params: { max_tokens: 1, reasoning: { effort: "low", extras }, extras },
  };
}
