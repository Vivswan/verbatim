// The request the example sends at a turn. The script assembles it from the trajectory and its own framing; the
// derivation clones the live body the profile captured, recomputing the parts that vary (the model, the prompt for
// the placement, the messages) through the same mapping. Both end in the dialect's own parse of its rendering, so
// what comes back carries the spelling the wire will have (a lone text as a bare string, a listed one with its
// type marker) and equals what the recorder keeps of the live call.

import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import Ajv from "ajv/dist/jtd.js";
import { modelOf, rootTrajectory, stepIdAt } from "../../../atif/document/model.ts";
import type {
  Action,
  AtifTrajectory,
  Step,
  TrajectoryWithSteps,
} from "../../../atif/document/records.ts";
import { textOf } from "../../../atif/document/util.ts";
import { fillProfile, opsFill } from "../../../profile/measure/slots.ts";
import { spanNamer } from "../../../profile/measure/unstable.ts";
import {
  appliedUnder,
  applyApplied,
  scopedFilesOf,
} from "../../../profile/settings/read/reader.ts";
import type { Situation } from "../../../profile/settings/read/records.ts";
import {
  type ClonedRequests,
  type LiveRequest,
  requestsUnder,
  type SlotName,
  type SlotSites,
  type SlotValues,
} from "../../../profile/store/records.ts";
import { anthropic } from "../../../request/anthropic.ts";
import {
  callsOrigin,
  type Head,
  type History,
  type Message,
  type Origin,
  originsAfterEdits,
  originsOf,
  type Part,
  type Request,
  type Tool,
  type ToolResultPart,
  withOrigins,
} from "../../../request/records.ts";
import { directoryStandsAt, isPresent } from "../../../shared/fs.ts";
import { byUtf8Bytes, type JsonObject, textFileOf } from "../../../shared/json.ts";
import {
  type ExternalRun,
  ExternalRunError,
  type RequestProfiles,
} from "../../contract/harness/harness.ts";
import type { HomePath, Placement, SessionDocument, Turn } from "../../contract/records/records.ts";
import {
  AGENTS_FILE,
  EXAMPLE_DAY_LABEL,
  EXAMPLE_DIRECTORIES_LABEL,
  EXAMPLE_HEAD,
  EXAMPLE_MAX_TOKENS,
  type Framing,
  HOOK_EVENT,
  HOOKS_FILE,
  LOCAL_COMMAND_PREFIX,
  SETTINGS_FILES,
  TOOLS_FILE,
} from "../harness/records.ts";

// The hooks file's shape: one member, the event, naming a command line; parsed and held to it at once.
const parseHooksFile = new Ajv().compileParser<Record<typeof HOOK_EVENT, string>>({
  properties: { [HOOK_EVENT]: { type: "string" } },
});

// The origin of a part a settings file's measured effect put in.
const SETTINGS_KIND = "settings";

// The GAPS row the hook's refusal cites.
const HOOK_ROW = "external-runs";

// What the hook contributes to the request, in the refusal's words.
const HOOK_EFFECT = "whose command's output the script folds into its prompt";

/** The hook a home's hooks file names: the file, and the command line under its one event. */
export interface Hook {
  readonly file: string;
  readonly command: string;
}

/**
 * What the example reads under its home: the tools file, which a live run lays and the script offers beside its own
 * tools (the derive clones the profile's tools instead, so the file's are the home's own, `owned`); the hooks file,
 * `.example/hooks.json`, whose command a live run's script starts, its output ending the live prompt, and the derive
 * refuses by name, since no derived prompt carries it; and the user settings file, whose effects the derive replays
 * from the profile's measured surface. The prompt names the workspace's directories and takes its AGENTS.md.
 */
export function placementPaths(): readonly HomePath[] {
  return [
    { root: "home", path: TOOLS_FILE },
    { root: "home", path: HOOKS_FILE },
    { root: "home", path: SETTINGS_FILES.user.path },
  ];
}

/**
 * The hook the home's hooks file names, which the script starts through the shell at a live turn and the derive
 * refuses; nothing where the home has no file.
 *
 * @throws {Error} the file cannot be read for a reason other than its absence, or is not a JSON object whose one
 *   member, `SessionStart`, names a command line, by its path
 */
export function hookOf(home: string): Hook | undefined {
  const file = join(home, HOOKS_FILE);
  const text = textFileOf(file);
  if (text === undefined) return undefined;

  const parsed = parseHooksFile(text);
  if (parsed === undefined) {
    throw new Error(`${file} is not a hooks file: ${parseHooksFile.message}`);
  }

  const command = parsed[HOOK_EVENT];
  if (command === "") throw new Error(`${file}: ${HOOK_EVENT} names no command`);

  return { file, command };
}

/**
 * What the placement names that the example would start outside the process, each as `ExternalRun`: the home's
 * hook, one at most, under its event as the key.
 *
 * @throws as `hookOf`
 */
function externalRuns(placement: Placement): ExternalRun[] {
  const hook = hookOf(placement.home);
  if (hook === undefined) return [];

  return [{ kind: "hook", file: hook.file, key: HOOK_EVENT, effect: HOOK_EFFECT, row: HOOK_ROW }];
}

/** Where the example prints a slot: the model in the request body's `model` field alone, the day after its label on the dated prompt's last line, a path wherever it refers to it. */
export function slotSite(name: SlotName, value: string): SlotSites {
  if (name === "model") return [{ at: "body.model", before: "", text: value }];
  if (name === "date") return [{ before: EXAMPLE_DAY_LABEL, text: value }];

  return [{ before: "", text: value }];
}

/** The prompt for a workspace: the base, then a line naming the workspace's directories when it holds any, then its AGENTS.md when it has one, each after a blank line. */
export function promptFor(base: string, workspace: string): string {
  // A workspace that is no directory holds none, as it holds no AGENTS.md: a placement a derive names need not
  // stand on disk.
  const directories = directoryStandsAt(workspace)
    ? readdirSync(workspace, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort(byUtf8Bytes)
    : [];
  const agents = resolve(workspace, AGENTS_FILE);

  return [
    base,
    ...(directories.length === 0 ? [] : [`${EXAMPLE_DIRECTORIES_LABEL}${directories.join(", ")}`]),
    ...(isPresent(agents) ? [readFileSync(agents, "utf8")] : []),
  ].join("\n\n");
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
// process was driven through), else the turn's under the history asked for (`requestsUnder`: the process's under
// the continuous one, what `--turns` sends apart from a resume, its wire field among it).
function bodyOf(profile: ClonedRequests, turn: Turn, history: History): LiveRequest {
  if (turn.type !== "compact") return requestsUnder(profile, history).request.turn;
  if (history === "continuous") {
    throw new Error("a compaction under the continuous history: no process was driven through one");
  }
  const { compact } = profile.request;
  if (compact === null) throw new Error("the profile holds no compaction request to clone");

  return compact;
}

// The tools the derived request offers: the trajectory's declared tools as listed where it declares any, the
// profile's list where it declares none. A declared tool goes as the session recorded it, the profile's definition
// of a tool the script offers filling what the declaration lacks (its description, its schema); one the script does
// not offer rides with the declaration alone, a schema-less one as its bare name, which the wire reads back as an
// opaque tool, and a check counts as tools drift, the live script lacking it. The session supplies the tools, the
// profile the framing.
function declaredToolsOf(
  document: AtifTrajectory,
  offered: readonly Tool[] | undefined,
): readonly Tool[] | undefined {
  const declared = rootTrajectory(document).trajectory.agent.tools;
  if (declared === undefined || declared.length === 0) return offered;

  const own = new Map(
    (offered ?? []).flatMap((tool) =>
      tool.type === "function" ? [[tool.name, tool] as const] : [],
    ),
  );

  return declared.map(({ name, description, input_schema }): Tool => {
    const filled = own.get(name);
    const text = description ?? filled?.description;
    const parameters = input_schema ?? filled?.parameters;

    return {
      type: "function",
      name,
      ...(text === undefined ? {} : { description: text }),
      ...(parameters === undefined ? {} : { parameters }),
      ...(filled?.extras === undefined ? {} : { extras: filled.extras }),
    };
  });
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

// The turn's situation in the settings surface's words: a resumed turn opens a process that reads its settings
// afresh, a later turn of one process continues it, and a compaction is its own.
function situationOf(document: SessionDocument, turn: Turn, history: History): Situation {
  if (turn.type === "compact") return "compaction";
  if (history === "continuous" && rootTrajectory(document.trajectory).steps.length > 0) {
    return "continuing";
  }

  return "opening";
}

/**
 * The request the example would send next: the profile's live request for that kind of turn, filled, its head as
 * measured, with the model (the caller's when fixed, else the trajectory's), the prompt for the placement, and the
 * messages recomputed, each naming the step it renders, and the placement's settings files' measured effects
 * replayed on the wire. The example's prompt carries no other slot, and its document carries no media, so nothing
 * else of `slots` or the blobs is read.
 *
 * @throws {ExternalRunError} the home's hooks file names a command, which the script would start outside the
 *   process and the derive never does
 * @throws {Error} the trajectory has no trajectory record, no model is named by the slots or the trajectory, the
 *   profile holds no compaction request to clone for a compaction turn, the hooks file is not one (`hookOf`), or a
 *   settings file sets what the profile's surface does not cover at this turn (src/profile/settings/read/reader.ts names
 *   each refusal)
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

  const [run] = externalRuns(placement);
  if (run !== undefined) throw new ExternalRunError(run);

  const model = slots.model ?? namedModel(document.trajectory);
  const filled = fillProfile(profile, { ...slots, model }, slotSite);
  const live = bodyOf(filled, turn, history);
  const applied = appliedUnder(
    scopedFilesOf(SETTINGS_FILES, placement),
    profile.settings,
    situationOf(document, turn, history),
    { query: live.query, headers: live.headers, body: live.body },
    opsFill({ ...slots, model }, slotSite),
  );

  const parsed = anthropic.parse(live.body, filled.harness, live);
  const tools = declaredToolsOf(document.trajectory, parsed.tools);
  const cloned: Request = {
    ...parsed,
    model,
    system: [{ text: promptFor(filled.prompt.text, placement.tree), origin: { from: "prompt" } }],
    ...(tools === undefined ? {} : { tools }),
    messages: messagesFor(document.trajectory, turn, filled.wrapping.compaction_prompt),
  };
  // The effects land on the wire as the script sends it, so an op's anchor finds the leaves it was measured on.
  const sent = applyApplied(
    { query: cloned.query, headers: cloned.headers, body: anthropic.render(cloned) },
    applied,
  );
  const head: Head = {
    query: String(sent.request.query),
    headers: sent.request.headers as Head["headers"],
  };
  const origins = originsAfterEdits(originsOf(cloned), sent.edits, {
    from: "injected",
    kind: SETTINGS_KIND,
  });

  return withOrigins(anthropic.parse(sent.request.body, filled.harness, head), origins);
}

/**
 * The example's prompt and messages never vary between two runs, so a place that did is a defect of the script:
 * with no rule, the namer refuses every variation, quoting both runs' slices.
 */
export const unstableSpan = spanNamer([]);
