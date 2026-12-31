// The request the example sends at a turn. The script assembles it from the trajectory and its own framing; the
// derivation clones the live body the profile captured, recomputing the parts that vary (the model, the prompt for
// the placement, the messages) through the same mapping. Both end in the dialect's own parse of its rendering, so
// what comes back carries the spelling the wire will have (a lone text as a bare string, a listed one with its
// type marker) and equals what the recorder keeps of the live call.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { modelOf, rootTrajectory, stepIdAt } from "../../../atif/document/model.ts";
import type {
  Action,
  AtifTrajectory,
  Step,
  TrajectoryWithSteps,
} from "../../../atif/document/records.ts";
import { textOf } from "../../../atif/document/util.ts";
import { fillProfile } from "../../../profile/measure/slots.ts";
import { spanNamer } from "../../../profile/measure/unstable.ts";
import type {
  LiveRequest,
  LiveRequests,
  SlotName,
  SlotSites,
  SlotValues,
} from "../../../profile/store/records.ts";
import { anthropic } from "../../../request/anthropic.ts";
import {
  callsOrigin,
  type History,
  type Message,
  type Origin,
  originsOf,
  type Part,
  type Request,
  type ToolResultPart,
  withOrigins,
} from "../../../request/records.ts";
import { isPresent } from "../../../shared/fs.ts";
import type { JsonObject } from "../../../shared/json.ts";
import type { RequestProfiles } from "../../contract/harness/harness.ts";
import type { HomePath, Placement, SessionDocument, Turn } from "../../contract/records/records.ts";
import {
  AGENTS_FILE,
  EXAMPLE_DAY_LABEL,
  EXAMPLE_HEAD,
  EXAMPLE_MAX_TOKENS,
  type Framing,
  LOCAL_COMMAND_PREFIX,
  TOOLS_FILE,
} from "../harness/records.ts";

/**
 * What the example reads under its home: the tools file, which a live run lays and the script offers beside its own
 * tool; the derive clones the profile's tools instead, so the file's are the home's own (`owned`). The prompt
 * takes the workspace's AGENTS.md alone.
 */
export function placementPaths(): readonly HomePath[] {
  return [{ root: "home", path: TOOLS_FILE }];
}

/** Where the example prints a slot: the model in the request body's `model` field alone, the day after its label on the dated prompt's last line, a path wherever it refers to it. */
export function slotSite(name: SlotName, value: string): SlotSites {
  if (name === "model") return [{ at: "body.model", before: "", text: value }];
  if (name === "date") return [{ before: EXAMPLE_DAY_LABEL, text: value }];

  return [{ before: "", text: value }];
}

/** The prompt for a workspace: the base, then the workspace's AGENTS.md after a blank line when it has one. */
export function promptFor(base: string, workspace: string): string {
  const agents = resolve(workspace, AGENTS_FILE);

  return isPresent(agents) ? `${base}\n\n${readFileSync(agents, "utf8")}` : base;
}

// An empty user text is refused here, where it is named, rather than posted as a message with no content.
function userMessage(text: string, what: string, origin: Origin): Message {
  if (text === "") throw new Error(`${what} has no text`);

  return { role: "user", parts: [{ type: "text", text }], origin };
}

function resultOf(action: Action): ToolResultPart {
  const result: ToolResultPart = {
    type: "tool_result",
    call_id: action.action_id,
    parts: [{ type: "text", text: textOf(action.output) }],
  };

  return action.errored === true ? { ...result, is_error: true } : result;
}

// The calls come from the step's actions, whether or not its content marks them; the results follow in one user
// message, as the provider wants them. A step with neither text nor calls sends nothing: the provider advises
// against replaying an empty response.
function agentMessages(step: Step, stepId: number): Message[] {
  const text = textOf(step.content);
  const parts: Part[] = text === "" ? [] : [{ type: "text", text }];
  const results: ToolResultPart[] = [];
  for (const action of step.actions ?? []) {
    const callArguments = (action.arguments ?? {}) as JsonObject;
    parts.push({
      type: "tool_call",
      id: action.action_id,
      name: action.name,
      arguments: callArguments,
    });
    if (action.output !== undefined) results.push(resultOf(action));
  }

  const calls = (step.actions ?? []).map((action) => action.action_id);
  const messages: Message[] =
    parts.length === 0
      ? []
      : [{ role: "assistant", parts, origin: callsOrigin(stepId, calls, text === "" ? 0 : 1) }];
  if (results.length > 0) {
    const origin = callsOrigin(
      stepId,
      results.map((result) => result.call_id),
      0,
    );
    messages.push({ role: "user", parts: results, origin });
  }

  return messages;
}

// A compaction step restarts the history: its summary is the first user message of what follows.
function historyOf(trajectory: TrajectoryWithSteps): Message[] {
  let messages: Message[] = [];
  for (const [index, step] of trajectory.steps.entries()) {
    const origin: Origin = { from: "step", step: stepIdAt(trajectory, index) };
    if (step.source === "user") {
      messages.push(userMessage(textOf(step.content), "a user step", origin));
    } else if (step.source === "agent") {
      messages.push(...agentMessages(step, origin.step));
    } else if (step.compaction?.summary !== undefined) {
      messages = [userMessage(step.compaction.summary, "a compaction summary", origin)];
    }
  }

  return messages;
}

/**
 * The messages of a request, each naming the step it renders: the document's history, then the turn when there
 * is one, a user turn as its text, a compaction as the compaction prompt; no turn means the history ends on a tool
 * result.
 *
 * @throws {Error} the document has no trajectory, or a user text, summary, or turn is empty
 */
export function messagesFor(
  document: AtifTrajectory,
  turn: Turn | undefined,
  compactionPrompt: string,
): Message[] {
  const messages = historyOf(rootTrajectory(document));
  const origin: Origin = { from: "turn" };
  if (turn?.type === "user") messages.push(userMessage(turn.text, "the user turn", origin));
  if (turn?.type === "compact") {
    messages.push(userMessage(compactionPrompt, "the compaction prompt", origin));
  }

  return messages;
}

// The body the derive clones from: the compaction's for a compaction (none under the continuous history, which no
// process was driven through), the process's under the continuous history (what `--turns` sends apart from a
// resume, its wire field among it), the turn's otherwise; a profile without the body asked for refuses.
function bodyOf(request: LiveRequests, turn: Turn, history: History): LiveRequest {
  if (turn.type === "compact") {
    if (history === "continuous") {
      throw new Error(
        "a compaction under the continuous history: no process was driven through one",
      );
    }
    if (request.compact === null)
      throw new Error("the profile holds no compaction request to clone");

    return request.compact;
  }
  if (history !== "continuous") return request.turn;
  if (request.process === null) {
    throw new Error(
      "the profile holds no process body: it was built before the example drove one process",
    );
  }

  return request.process;
}

// The model the shared rule reads off the document, named: the agent's, else the last step's that names one.
function namedModel(document: AtifTrajectory): string {
  const model = modelOf(document);
  if (model === undefined) throw new Error("the trajectory names no model");

  return model;
}

/**
 * The request the script sends for a document, framed with its own constants, asking for `model`: the one its
 * environment names, as a real harness is pointed at a model, else the document's.
 *
 * @throws {Error} the document has no trajectory
 */
export function requestOf(
  document: AtifTrajectory,
  framing: Framing,
  turn: Turn | undefined,
  model: string,
  wire: JsonObject = {},
): Request {
  const assembled: Request = {
    harness: framing.harness,
    dialect: anthropic.name,
    ...EXAMPLE_HEAD,
    model,
    system: [{ text: framing.prompt }],
    tools: framing.tools,
    messages: messagesFor(document, turn, framing.compactionPrompt),
    params: {
      max_tokens: EXAMPLE_MAX_TOKENS,
      ...(Object.keys(wire).length === 0 ? {} : { extras: wire }),
    },
  };

  return anthropic.parse(anthropic.render(assembled), framing.harness, EXAMPLE_HEAD);
}

/**
 * The request the example would send next: the profile's live request for that kind of turn, filled, its head as
 * measured, with the model (the caller's when fixed, else the trajectory's), the prompt for the placement, and the
 * messages recomputed, each naming the step it renders. The example's prompt carries no other slot, and its
 * document carries no media, so nothing else of `slots` or the blobs is read.
 *
 * @throws {Error} the trajectory has no trajectory record, no model is named by the slots or the trajectory, or the
 *   profile holds no compaction request to clone for a compaction turn
 */
export function deriveRequest(
  document: SessionDocument,
  { own: profile }: RequestProfiles,
  turn: Turn,
  placement: Placement,
  slots: SlotValues,
  history: History = "resumed",
): Request {
  if (turn.type === "user" && turn.text.startsWith(LOCAL_COMMAND_PREFIX)) {
    throw new Error(
      `the example answers ${JSON.stringify(turn.text)} itself and makes no model call, so there is no request to derive`,
    );
  }

  const model = slots.model ?? namedModel(document.trajectory);
  const filled = fillProfile(profile, { ...slots, model }, slotSite);
  const live = bodyOf(filled.request, turn, history);

  const cloned: Request = {
    ...anthropic.parse(live.body, filled.harness, live),
    model,
    system: [{ text: promptFor(filled.prompt.text, placement.tree), origin: { from: "prompt" } }],
    messages: messagesFor(document.trajectory, turn, filled.wrapping.compaction_prompt),
  };

  return withOrigins(
    anthropic.parse(anthropic.render(cloned), filled.harness, cloned),
    originsOf(cloned),
  );
}

/**
 * The example's prompt and messages never vary between two runs, so a place that did is a defect of the script:
 * with no rule, the namer refuses every variation, quoting both runs' slices.
 */
export const unstableSpan = spanNamer([]);
