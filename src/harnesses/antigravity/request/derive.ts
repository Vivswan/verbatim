// The next-turn Chat Completions request as agy would send it. The profile arrives as built, its slots marked, and
// is filled here, so its live request is the base: its wire body is parsed, the system prompt cut in the marked
// text, and only what the trajectory and the placement decide is recomputed, each by one rule here. The rules are
// what the fenced probes showed; the
// tests' profile fixture holds the exemplar of each block they produce. A compaction is the `/compact` turn: the
// history behind the compaction body's opening message, that turn, the notice, and agy's summary instruction, both
// taken from the profile's compaction body.

import { resolve, sep } from "node:path";
import { sortBy, unionBy, uniq } from "es-toolkit";
import { modelOf, rootTrajectory, UnwritableDocumentError } from "../../../atif/document/model.ts";
import {
  fillProfile,
  fillSpliced,
  fillText,
  localDate,
  type Splice,
} from "../../../profile/measure/slots.ts";
import type { Profile, SlotName, SlotSites, SlotValues } from "../../../profile/store/records.ts";
import { openaiChat } from "../../../request/openai-chat.ts";
import {
  type Extras,
  type Message,
  originsOf,
  type Request,
  type SystemBlock,
  type ToolCallPart,
  withOrigins,
} from "../../../request/records.ts";
import { joinedText, splitExtras } from "../../../request/util.ts";
import { isJsonObject } from "../../../shared/json.ts";
import type { HomePath, Placement, SessionDocument, Turn } from "../../contract/records.ts";
import {
  COMPACT_TURN,
  compactCommandOf,
  EXEMPLAR,
  HARNESS_NAME,
  homeOf,
  modelDisplayOf,
  modelIdOf,
  PROBE_INPUT_TOKENS,
  UUID_SOURCE,
} from "../harness/records.ts";
import { exemplarRecord } from "../session/retained.ts";
import { conversationIdOf } from "../session/write.ts";
import {
  HOME_PATHS,
  placementSkills,
  rulesBlock,
  type Skill,
  skillRoots,
} from "./customizations.ts";
import {
  type CallExtras,
  fourDigitYears,
  type Generation,
  type Generations,
  type History,
  type HistoryWalk,
  historyMessages,
  keptGenerations,
  OTHER_MODEL,
  placeholderOf,
  type Reported,
  resumeNotice,
  SETTINGS_FROM_NONE,
  type SettingsChange,
  settingsChange,
  settingsChangeOf,
  systemMessage,
  text,
  userRequest,
  type WrittenStep,
} from "./wire.ts";

const SKILLS_HEADER = "Available skills:\n";
const SKILLS_CLOSE = "</skills>\n";
// The text before the platform in the prompt's user information and in the `run_command` tool's description, and
// before the shell in that description.
const OS_USER_LABEL = "The USER's OS version is ";
const OS_TOOL_LABEL = "Operating System: ";
const SHELL_LABEL = "Shell: ";
const SKILL_LINE = /^- (?<name>.*?) \((?<path>.*?)\): (?<description>.*)$/;
const USER_RULES_OPEN = "<user_rules>\n";
const USER_RULES_CLOSE = "</user_rules>\n";

// Once the last reply agy itself recorded reported more tokens than this, prompt and completion together (the
// prompt as the gateway counted it, cache reads included), agy drops the first user message from a compaction
// request and compacts on its own before answering a plain turn (measured on 1.6.5 and 1.6.6 through its gateway
// under a name it does not recognize: kept at 27,090, dropped at 27,091); a written step's usage moves nothing.
// Under a name it recognizes the probe's reply of 95,000 input tokens drew no trim (gemini-3.1-pro-high,
// claude-sonnet-5-5), so there the bound lies above the measured count and is unmeasured past it.
const CONTEXT_BOUND = 27_090;

// What a compaction body opens with once agy trimmed the first user message before a tool-calling assistant message.
const TRIMMED_OPENING = "Continue";

// The blocks agy puts in that no step holds, by the names GAPS.md gives them.
const RESUME_NOTICE_KIND = "resume-notice";
const COMPACTION_OPENING = "compaction-opening";
const COMPACTION_INSTRUCTION = "compaction-instruction";
const LOCAL_DATE = /^(?<year>\d{4})-(?<month>\d{2})-(?<day>\d{2})$/;
const UUID_IN_TEXT = new RegExp(UUID_SOURCE, "gi");

/** What the placement puts into the prompt: its skill roots' names and skills, and its rules block, none without rules. */
interface PlacementContent {
  readonly roots: readonly string[];
  readonly skills: readonly Skill[];
  readonly rules: string | undefined;
}

/** The conversation the prompt names: the probe's own ids as the profile's prompt spells them, and the one to write. */
interface ConversationName {
  readonly probeIds: readonly string[];
  readonly id: string;
}

/** The profile's live requests, each parsed once: the turn's, and the compaction's where the probe made one. */
interface ParsedRequests {
  readonly turn: Request;
  readonly compact: Request | undefined;
}

/** The two parts of a compaction request no trajectory changes: agy's summary instruction at the end, and the `Continue` it opens a trimmed history with, where the profile's body shows one. */
interface CompactionFrame {
  /** The `Continue` the body opens a trimmed history with; none where the probe's history was not trimmed. */
  readonly opening: Message | undefined;

  /** agy's summary instruction, the body's last message. */
  readonly instruction: Message;
}

/**
 * Where agy prints a slot: a path wherever it refers to it, resolved, since agy prints its cwd and home with no
 * trailing separator and one would leave a double slash in every path built on it; the model as its display name
 * after the settings change's `from None to ` (`model-labels`), marked `{model:display}`, and in the body's `model`;
 * the platform after its label in the user information and in the `run_command` tool's description; the shell after
 * its label in that description.
 */
export function slotSite(name: SlotName, value: string): SlotSites {
  if (name === "cwd" || name === "home") return [{ before: "", text: resolve(value) }];
  if (name === "model") {
    return [
      { before: SETTINGS_FROM_NONE, text: modelDisplayOf(value), form: "display" },
      { at: "body.model", before: "", text: value },
    ];
  }
  if (name === "os") {
    return [
      { before: OS_USER_LABEL, text: value },
      { before: OS_TOOL_LABEL, text: value },
    ];
  }
  if (name === "shell") return [{ before: SHELL_LABEL, text: value }];

  return [{ before: "", text: value }];
}

// The body's model under the asked name: the gateway's answer in the rows naming it, since a session read under a
// label agy gives a model (`model-labels`) names a string the provider refuses, and the rows carry the id it served;
// with no such row the profile's own body model, which a build under the name spells the same. Either passes the
// launcher's map (a store from a run handed the label answers with it), so no label reaches a provider. A row whose
// steps are all gone names no answer, since agy's reading of it is unmeasured (`model-name`). Rows that answer
// apart name no one model.
function bodyModelOf(
  generations: readonly Generation[],
  display: string,
  profiled: string,
): string {
  const answers = uniq(
    generations.flatMap(({ lastRow, name, gateway }) =>
      lastRow !== -1 && name === display && gateway ? [modelIdOf(gateway)] : [],
    ),
  );
  if (answers.length > 1) {
    const listed = answers.map((answer) => JSON.stringify(answer)).join(", ");
    throw new Error(
      `the generator rows naming ${JSON.stringify(display)} answer ${answers.length} gateway models (${listed}), so the body names no one model`,
    );
  }

  return answers[0] ?? modelIdOf(profiled);
}

// What the last call agy made reported, which it measures its context by: the last generator row's usage, unless
// a checkpoint came after it, whose summary call leaves no generator row and keeps its usage on the checkpoint
// step, whose file counts cover the cache reads already (measured: the turn after a compaction of a 95,000-token
// history was not trimmed). After is in the written order: the checkpoint's step past the step holding the
// generator's last written row (a copied step holds the row twice, and the last copy counts, as it does once
// written); a generation placed at no step (its steps gone) yields to any checkpoint, and counts where there is none.
function lastReported(generations: Generations, written: readonly WrittenStep[]): Reported {
  const generation = generations.calls.at(-1);
  const generationAt =
    generation === undefined
      ? -1
      : generations.places.findIndex(
          (place) =>
            generation.lastRow >= place.first &&
            generation.lastRow < place.first + place.records.length,
        );
  const checkpointAt = written.findLastIndex(
    (entry) =>
      entry.step.compaction !== undefined &&
      (entry.step.metrics?.input_tokens !== undefined ||
        entry.step.metrics?.output_tokens !== undefined),
  );
  if (checkpointAt !== -1 && (generationAt === -1 || checkpointAt > generationAt)) {
    const metrics = written[checkpointAt]?.step.metrics;

    return { prompt: metrics?.input_tokens ?? 0, completion: metrics?.output_tokens ?? 0 };
  }

  return generation?.reported ?? { prompt: 0, completion: 0 };
}

// The placeholder the profile's user-step exemplar names, which the writer gives every rendered user step.
function exemplarPlaceholder(profile: Profile): string | undefined {
  const input = exemplarRecord(profile, EXEMPLAR.userInput)?.payload.user_input;

  return placeholderOf(input?.user_config);
}

function skillLine(skill: Skill): string {
  return `- ${skill.name} (${skill.path}): ${skill.description}`;
}

/**
 * The skills list's splice over the marked prompt: the lines under a root the placement's discovery reads
 * (`roots`) are the probe placement's own and go; `skills` take their place beside the binary's own lines, a
 * placement skill named like a built-in one taking that line's place, all by name. A line is read marked and its
 * fields filled one by one, so a value spelling the line's grammar is a value. Every path is resolved as the roots
 * are, so a kept line never carries the separator a filled slot brought. None for a prompt without a listing. Pure:
 * the roots, the skills, and the values are handed in.
 *
 * @throws {Error} the listing has no closing tag
 */
export function skillsSplice(
  marked: string,
  roots: readonly string[],
  skills: readonly Skill[],
  slots: SlotValues,
): Splice | undefined {
  const header = marked.indexOf(SKILLS_HEADER);
  if (header === -1) return undefined;

  const listStart = header + SKILLS_HEADER.length;
  const close = marked.indexOf(SKILLS_CLOSE, listStart);
  if (close === -1) throw new Error("the system prompt's skills block has no closing tag");

  const fill = (text: string): string => fillText(text, slots, slotSite);
  const own = roots.map((root) => `${resolve(root)}${sep}`);
  const listed: Skill[] = [];
  const rest: string[] = [];
  for (const line of marked.slice(listStart, close).split("\n")) {
    const groups = SKILL_LINE.exec(line)?.groups;
    if (groups === undefined) {
      rest.push(fill(line));
      continue;
    }

    const path = resolve(fill(groups.path as string));
    if (own.some((root) => path.startsWith(root))) continue;

    listed.push({
      name: fill(groups.name as string),
      path,
      description: fill(groups.description as string),
    });
  }
  // A placement skill named like a built-in one replaces it (measured on 1.6.5 and 1.6.6 with a workspace
  // `antigravity-guide` and a config `swarm_pane` listed in the built-ins' place).
  const sorted = sortBy(
    unionBy(skills, listed, (skill) => skill.name),
    ["name"],
  ).map(skillLine);

  return { from: listStart, to: close, text: [...sorted, ...rest].join("\n") };
}

// The rules' splices over the marked prompt: the placement's block, when it has rules, goes right after the skills
// block's closing tag; the probe's own block, its opening tag's line through its closing tag's, goes.
function rulesSplices(marked: string, block: string | undefined): Splice[] {
  const splices: Splice[] = [];
  if (block !== undefined) {
    const close = marked.indexOf(SKILLS_CLOSE);
    if (close === -1) {
      throw new Error("the system prompt has no skills block to put the user rules after");
    }

    const after = close + SKILLS_CLOSE.length;
    splices.push({ from: after, to: after, text: block });
  }

  const open = marked.indexOf(USER_RULES_OPEN);
  const end = open === -1 ? -1 : marked.indexOf(USER_RULES_CLOSE, open);
  if (end !== -1) splices.push({ from: open, to: end + USER_RULES_CLOSE.length, text: "" });

  return splices;
}

/**
 * A marked system prompt rebuilt for the placement: its skills list and its rules block regenerated in place, the
 * rest the profile's own words filled. Every boundary is found in the marked text, where no filled value can spell
 * one, and the regenerated text is spliced in past the fill, so a path or a description spelling a tag moves nothing.
 */
function rebuiltPrompt(marked: string, content: PlacementContent, slots: SlotValues): string {
  const skills = skillsSplice(marked, content.roots, content.skills, slots);
  const splices = [
    ...(skills === undefined ? [] : [skills]),
    ...rulesSplices(marked, content.rules),
  ];
  splices.sort((a, b) => a.from - b.from || a.to - b.to);

  return fillSpliced(marked, splices, slots, slotSite);
}

// agy sends its system prompt as a content list of one text part; a block whose text is rewritten keeps that
// spelling, so the wire carries the new text where the live request carries its own.
function withText(block: SystemBlock, text: string): SystemBlock {
  const content = block.extras?.content;
  if (!Array.isArray(content) || content.length !== 1 || !isJsonObject(content[0])) {
    return { ...block, text };
  }

  return { ...block, text, extras: { ...block.extras, content: [{ ...content[0], text }] } };
}

// The prompt names the conversation agy runs, twice on 1.6.5 (its id line and its artifact directory); the probe's
// own id is every UUID the profile's unstable spans lie in, and the derive writes the id the session is written
// under in its place, so the span matches by rule and not by where it sits.
function probeConversationIds(profile: Profile): string[] {
  const unstable = (start: number, end: number): boolean =>
    profile.prompt.unstable.some((span) => span.start >= start && span.end <= end);

  return uniq(
    [...profile.prompt.text.matchAll(UUID_IN_TEXT)].flatMap((match) =>
      unstable(match.index, match.index + match[0].length) ? [match[0]] : [],
    ),
  );
}

function conversationNameOf(
  profile: Profile,
  id: string | undefined,
): ConversationName | undefined {
  if (id === undefined) return undefined;
  const probeIds = probeConversationIds(profile);

  return probeIds.length === 0 ? undefined : { probeIds, id };
}

function withConversation(text: string, conversation: ConversationName | undefined): string {
  if (conversation === undefined) return text;

  return conversation.probeIds.reduce(
    (out, probeId) => out.replaceAll(probeId, conversation.id),
    text,
  );
}

// Every block is the profile's prompt as marked, its skills list and its rule files rewritten in place and the
// rest filled.
function systemBlocks(
  marked: readonly SystemBlock[],
  placement: Placement,
  conversation: ConversationName | undefined,
  slots: SlotValues,
): SystemBlock[] {
  const roots = skillRoots(placement);
  const content: PlacementContent = {
    roots: roots.map((root) => root.named),
    skills: placementSkills(roots),
    rules: rulesBlock(placement),
  };

  return marked.map((block) => ({
    ...withText(block, withConversation(rebuiltPrompt(block.text, content, slots), conversation)),
    origin: { from: "prompt" },
  }));
}

// Past the context bound agy drops the first user message, and puts the compaction body's opening (`Continue`)
// before a tool-calling assistant message left first; measured on 1.6.5 with one, two, three, and six turns. A
// history opening with a context summary is unmeasured past the bound and keeps its summary.
function trimmed(history: HistoryWalk, opening: Message): Message[] {
  const [first, ...rest] = history.messages;
  if (history.opening !== "user" || first === undefined) return history.messages;

  const next = rest[0];
  const toolCalls =
    next?.role === "assistant" && next.parts.some((part) => part.type === "tool_call");

  return toolCalls ? [opening, ...rest] : rest;
}

// The turn's instant: the date slot, else today, at midnight local; a derivation never reads the wall clock's time.
function turnTime(date: string): Date {
  const groups = LOCAL_DATE.exec(date)?.groups;
  if (groups === undefined) throw new Error(`date ${JSON.stringify(date)} is not YYYY-MM-DD`);

  const [year, month, day] = [groups.year, groups.month, groups.day].map(Number) as [
    number,
    number,
    number,
  ];
  // The year is set after construction: the Date constructor reads 0 to 99 as 1900 to 1999.
  // The epoch's local hour is cleared first: a day set on that hour rolls over where the day skipped it.
  const time = new Date(0);
  time.setHours(0, 0, 0, 0);
  time.setFullYear(year, month - 1, day);
  if (time.getFullYear() !== year || time.getMonth() !== month - 1 || time.getDate() !== day) {
    throw new Error(`date ${JSON.stringify(date)} is not a calendar date`);
  }

  return fourDigitYears(time, `date ${JSON.stringify(date)}`);
}

// The `Continue` a compaction body opens with where the probe's history was trimmed before a tool-calling assistant
// message; a body opening with the first user request, or no body, shows no trim.
function trimmedOpening(compact: Request | undefined): Message | undefined {
  const first = compact?.messages?.[0];
  const opening = first?.parts[0];

  return opening?.type === "text" && opening.text === TRIMMED_OPENING ? first : undefined;
}

// The compaction body's last message is agy's summary instruction; its `Continue` opening, where it has one, stands
// in for the first user message on the trimmed route.
function compactionFrame(compaction: Request): CompactionFrame {
  const instruction = compaction.messages?.at(-1);
  if (instruction === undefined)
    throw new Error("the profile's compaction request has no messages");
  const opening = trimmedOpening(compaction);

  return {
    opening:
      opening === undefined
        ? undefined
        : { ...opening, origin: { from: "injected", kind: COMPACTION_OPENING } },
    instruction: { ...instruction, origin: { from: "injected", kind: COMPACTION_INSTRUCTION } },
  };
}

// The new turn's settings change: the current model from None when no user step is there yet, an emptied other
// name to the current one when the last user step was taken under another (`from  to model-b`, measured), none
// when it was taken under the current one.
function turnSettingsChange(
  last: History["lastUnderCurrent"],
  display: string,
  change: SettingsChange,
): string {
  if (last === null) return settingsChange(change, "None", display);

  return last ? "" : settingsChange(change, OTHER_MODEL, display);
}

function parsedRequests(profile: Profile): ParsedRequests {
  const { turn, compact } = profile.request;

  return {
    turn: openaiChat.parse(turn.body, profile.harness, turn),
    compact:
      compact === null ? undefined : openaiChat.parse(compact.body, profile.harness, compact),
  };
}

// What a call carries beside its id and function; the probe's own arguments, kept under `function` as the wire
// spelled them, are that call's alone.
function besideFunction(call: ToolCallPart | undefined): Extras {
  if (call === undefined) return {};

  const [, beside] = splitExtras(call.extras, "function");

  return beside;
}

// agy puts beside a replayed call what the model's family needs there: under gemini-3.1-pro-high a thought-signature
// placeholder on the first call of each message and nothing on the calls after it, under the probe model and
// claude-sonnet-5-5 nothing (measured on 1.6.5, the probe's parallel pair among the calls). The profile's own
// replayed messages show both positions, so a rendered call carries what the matching position carries there.
function replayedCallExtras(bodies: ParsedRequests): CallExtras {
  const calls: ToolCallPart[][] = [];
  for (const body of [bodies.turn, bodies.compact]) {
    for (const message of body?.messages ?? []) {
      const own = message.parts.flatMap((part) => (part.type === "tool_call" ? [part] : []));
      if (own.length > 0) calls.push(own);
    }
  }

  return {
    first: besideFunction(calls[0]?.[0]),
    rest: besideFunction(calls.find((message) => message.length > 1)?.[1]),
  };
}

// The bound the profile's model has: the measured one where the profile's compaction body shows the trim, none
// where it does not (no trim at the probe's count, the bound above it unmeasured).
function contextBoundOf(compact: Request | undefined): number | undefined {
  return trimmedOpening(compact) === undefined ? undefined : CONTEXT_BOUND;
}

// Whether the last reply agy recorded puts the history past the bound; under a model whose bound is unmeasured,
// a prompt past the one the build measured derives nothing.
function pastBound(bodies: ParsedRequests, reported: Reported, model: string): boolean {
  const bound = contextBoundOf(bodies.compact);
  if (bound !== undefined) return reported.prompt + reported.completion > bound;
  if (reported.prompt <= PROBE_INPUT_TOKENS) return false;

  throw new Error(
    `the last reply agy recorded reported ${reported.prompt} input tokens, past the ${PROBE_INPUT_TOKENS} the build measured under ${model}, whose context bound is unmeasured; use --live`,
  );
}

/** What a turn is to agy: its compact command (a compaction turn, or a user turn that is the command trimmed or with trailing text) with the text it then prints, or a plain turn. */
type TurnKind =
  | { readonly kind: "command"; readonly text: string }
  | { readonly kind: "plain"; readonly text: string };

// A user turn that is agy's compact command, trimmed or with trailing text, is its compaction with the text in the
// turn's place where agy compacts at all (measured on 1.6.5 and 1.6.6; agy then sends a second request of the
// summary block alone, which no derivation builds); where it does not, the turn goes as typed.
function kindOf(turn: Turn): TurnKind {
  if (turn.type === "compact") return { kind: "command", text: COMPACT_TURN };
  const command = compactCommandOf(turn.text);

  return command === undefined
    ? { kind: "plain", text: turn.text }
    : { kind: "command", text: command };
}

// The text a turn prints when agy does not compact: a compaction turn's command, a user turn as typed (measured on
// 1.6.5 and 1.6.6 with `/compact keep it short` as a conversation's first turn).
function plainText(turn: Turn): string {
  return turn.type === "compact" ? COMPACT_TURN : turn.text;
}

// The parsed request the turn clones from: the compaction's for a compaction, else the turn's.
function baseOf(bodies: ParsedRequests, turn: Turn): Request {
  if (turn.type !== "compact") return bodies.turn;
  if (bodies.compact === undefined) {
    throw new Error(
      "the profile holds no compaction request; the probe build found none for this version",
    );
  }

  return bodies.compact;
}

/**
 * The request agy would send for `turn` on the document's trajectory, in the neutral shape.
 *
 * @throws {UnwritableDocumentError} the document holds more than one trajectory, or a kept user step's record
 *   holds a scope item that is no slash command, named by the item's path
 * @throws {Error} the placement's harness home is not its user home, the trajectory names no model and the slots give
 *   none, the date slot is not a calendar date in YYYY-MM-DD, a step's time is not RFC 3339, either renders a year
 *   outside 0000 to 9999 in local or UTC time, the profile holds no compaction request for a compaction turn, the
 *   last reply reported more input tokens than the build measured under a model whose context bound is unmeasured,
 *   the generator rows naming the model answer with two gateway models, or a background task of the conversation
 *   was canceled, whose queued message the store does not carry
 */
export function deriveRequest(
  document: SessionDocument,
  profile: Profile,
  turn: Turn,
  placement: Placement,
  slots: SlotValues,
): Request {
  // A document with no trajectory is unwritable the way every plug-in says it; one with more is agy's own limit.
  const { trajectories } = document.trajectory;
  const trajectory = rootTrajectory(document.trajectory);
  if (trajectories.length > 1) {
    throw new UnwritableDocumentError(
      `antigravity derives one trajectory per conversation; the document has ${trajectories.length}`,
      { harness: HARNESS_NAME },
    );
  }
  // agy has one home, which the home slot already filled; a placement with two is for a run it cannot make.
  homeOf(placement);
  const model = slots.model ?? modelOf(document.trajectory);
  if (model === undefined) {
    throw new Error("the trajectory names no model, so there is no model to ask for");
  }

  const now = turnTime(slots.date ?? localDate());
  const { steps } = trajectory;
  const kind = kindOf(turn);
  // The notice says the server restarted; a conversation agy starts on this turn gets none.
  const notice =
    steps.length === 0
      ? []
      : [text(systemMessage(resumeNotice(now)), { from: "injected", kind: RESUME_NOTICE_KIND })];
  // The profile is filled once for everything cloned from it; the marked bodies serve the cuts alone.
  const filled = fillProfile(profile, slots, slotSite);
  const bodies = parsedRequests(filled);
  const generations = keptGenerations(trajectory, filled);
  // agy prints a model by its label where it gives one (`model-labels`), so the blocks compare and print that name.
  const display = modelDisplayOf(model);
  const settings = settingsChangeOf(filled, display);
  const history = historyMessages(trajectory, generations, {
    display,
    change: settings,
    now,
    callExtras: replayedCallExtras(bodies),
    exemplar: exemplarPlaceholder(filled),
  });
  const change = turnSettingsChange(history.lastUnderCurrent, display, settings);
  // agy compacts only a conversation it generated in: `/compact` on another goes as a plain turn (measured on a
  // written document). A plain turn past the bound is its own compaction first, the turn's text where `/compact`
  // would stand.
  const over =
    generations.calls.length > 0 &&
    pastBound(bodies, lastReported(generations, history.written), model);
  const compacting = generations.calls.length > 0 && (kind.kind === "command" || over);
  const turnText = compacting ? kind.text : plainText(turn);
  const cloned: Turn = compacting ? { type: "compact" } : turn;
  const base = baseOf(bodies, cloned);
  const marked = baseOf(parsedRequests(profile), cloned);
  const frame = compacting ? compactionFrame(base) : undefined;
  const kept =
    frame?.opening !== undefined && over ? trimmed(history, frame.opening) : history.messages;
  const messages = [
    ...kept,
    text(joinedText(userRequest(turnText, now, []), change), { from: "turn" }),
    ...notice,
    ...(frame === undefined ? [] : [frame.instruction]),
  ];
  const conversation = conversationNameOf(filled, conversationIdOf(trajectory));
  const request = {
    ...base,
    model: bodyModelOf(generations.calls, display, base.model),
    system: systemBlocks(marked.system ?? [], placement, conversation, slots),
    messages,
  };

  // The same gate every derivation passes: every block and message names what it renders, or the derive is wrong.
  return withOrigins(request, originsOf(request));
}

/** What agy reads under its home for a request: its rule files and folder and its skill roots; the workspace's own are read whole. */
export function placementPaths(): readonly HomePath[] {
  return HOME_PATHS;
}
