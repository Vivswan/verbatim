// The cross-harness member's pieces apart from the tier's harness test, each held by a test with no binary: the one-segment suite a
// source's session is written from, what a written session must hold before it counts, the texts of a session a
// request resuming it must carry, and which of them a request lacks.
import { rootTrajectory } from "../../../src/atif/document/model.ts";
import {
  type AtifTrajectory,
  type ContentPart,
  verbatimExtension,
} from "../../../src/atif/document/records.ts";
import type { Harness } from "../../../src/harnesses/contract/harness/harness.ts";
import type { ProbeSuite } from "../../../src/profile/probe/runner/records.ts";
import { segmentsOf } from "../../../src/profile/probe/runner/segments.ts";
import { isJsonObject, type JsonObject } from "../../../src/shared/json.ts";

/**
 * A suite of one segment: the first user turn across the plug-in's probe suites whose replies script a tool call,
 * with those replies and the files of the suite it came from, so the session the runner writes from it carries a
 * call and its result besides text.
 *
 * @throws {Error} no suite of the plug-in scripts a tool call after a user turn
 */
export function openingSuite(plugin: Pick<Harness, "name" | "probe">, model: string): ProbeSuite {
  for (const suite of plugin.probe(model)) {
    for (const { turn, replies } of segmentsOf(suite)) {
      if (turn.type === "user" && replies.some((reply) => reply.tool_calls.length > 0)) {
        return { name: `${suite.name} opening`, steps: [turn, ...replies], files: suite.files };
      }
    }
  }

  throw new Error(`no probe suite of ${plugin.name} scripts a tool call after a user turn`);
}

function isInjected(part: ContentPart): boolean {
  const own = verbatimExtension("part", part);

  return own !== undefined && "injected" in own;
}

/**
 * The texts of the session's own turns in its root trajectory, in order: each text part of a user or agent step
 * after the last compaction, a part the harness injected set aside. A request resuming the session carries each of
 * them, so a harness that quietly started an empty session shows by their absence.
 */
export function sessionTexts(document: AtifTrajectory): string[] {
  const { steps } = rootTrajectory(document);
  const lastCompaction = steps.findLastIndex((step) => step.compaction !== undefined);

  return steps
    .slice(lastCompaction + 1)
    .filter((step) => step.source === "user" || step.source === "agent")
    .flatMap((step) =>
      (step.content ?? []).flatMap((part) =>
        part.type === "text" && !isInjected(part) && part.text.trim() !== "" ? [part.text] : [],
      ),
    );
}

/**
 * Why a session written for the cross member does not count, or nothing: it must hold a call with an output in its
 * root trajectory and text of its own, else the verdicts on it would pass on an empty session.
 */
export function incompleteSession(document: AtifTrajectory): string | undefined {
  const { steps } = rootTrajectory(document);
  const answered = steps.some((step) =>
    (step.actions ?? []).some((action) => (action.output ?? []).length > 0),
  );
  if (!answered) return "the session holds no call with an output";
  if (sessionTexts(document).length === 0) return "the session holds no text of its own";

  return undefined;
}

// The text parts of the request's messages, the conversation as the harness sends it; a tool's arguments and results
// are not read, so a text found there alone is not carried.
function messageTexts(request: JsonObject): string[] {
  if (!Array.isArray(request.messages)) return [];

  return request.messages.flatMap((message) =>
    isJsonObject(message) && Array.isArray(message.parts)
      ? message.parts.flatMap((part) =>
          isJsonObject(part) && part.type === "text" && typeof part.text === "string"
            ? [part.text]
            : [],
        )
      : [],
  );
}

/** The texts no text part of the request's messages contains. */
export function missingTexts(request: JsonObject, texts: readonly string[]): string[] {
  const candidates = messageTexts(request);

  return texts.filter((text) => !candidates.some((candidate) => candidate.includes(text)));
}

/** What `to` printed for a pair pinned as refusing: its exit code and stderr. */
export interface ToOutcome {
  readonly code: number;
  readonly stderr: string;
}

/** How a pinned pair's `to` went: refused as its pin says, or failed, with why. */
export type PinnedOutcome =
  | { readonly outcome: "refused"; readonly failure?: never }
  | { readonly outcome: "failed"; readonly failure: string };

// The label the CLI prints a refusal under.
const TO_LABEL = "verbatim to";

/**
 * A pinned pair's `to` judged against its pin: a refusal whose stderr carries the pinned message as a whole line
 * under the command's label is the pin met; a conversion, or a refusal with another message, is a failure that
 * says which.
 */
export function pinnedOutcome(pinned: string, to: ToOutcome): PinnedOutcome {
  if (to.code === 0) {
    return {
      outcome: "failed",
      failure: `the pair converted, yet a refusal is pinned for it: ${pinned}`,
    };
  }
  if (to.stderr.split("\n").includes(`${TO_LABEL}: ${pinned}`)) return { outcome: "refused" };

  return { outcome: "failed", failure: `the refusal is not the pinned one:\n${to.stderr}` };
}
