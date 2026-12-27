// The fixture side every dialect test shares: the hand-authored wire bodies under tests/fixtures/requests, and the
// reduction of a parsed request to the form the three dialects must agree on, with extras and the harness off and
// consecutive same-role messages merged into turns.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import type { JsonObject } from "../../src/json.ts";
import { compact } from "../../src/request/dialects/util.ts";
import type { HarnessId, Message, Part, Request, Tool } from "../../src/request/records.ts";

const ROOT = resolve(import.meta.dir, "..", "fixtures", "requests");

/** The harness every test hands to parse; no fixture names one. */
export const HARNESS: HarnessId = { name: "example-harness", version: "1.0.0" };

/** One hand-authored wire body, named by its file. */
export type Fixture = readonly [name: string, wire: JsonObject];

function readJson(file: string): JsonObject {
  return JSON.parse(readFileSync(file, "utf8"));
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
      return { type: "tool_call", id: part.id, name: part.name, arguments: part.arguments };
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
