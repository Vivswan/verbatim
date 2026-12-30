// The request Claude Code would send at the next turn, built the way the harness builds it: the probe's own live
// request cloned from the profile the profile module handed over filled, its conversation replaced by the one the
// steps compose with the turn, the file-quoting reminders regenerated from the placement, the billing header's
// suffix recomputed for the conversation's first message, and the messages sent in the forms the harness gives
// them. The profile was built under the model string the request names, so what it shows is what that model
// draws: where the context pieces go (a system turn, bare or each piece in a reminder, or wrapped blocks of the user message), whether a token
// budget reminder rides with every turn, whether the task reminder fires, whether an auto-mode note goes out with
// the date and in which wording, and whether a per-turn control rides on a system message, its value the session's
// own where its rows carry one; the derive reads each off the profile's own body and copies no table of models. A
// session the harness wrote carries its prompt, and from its second snapshot row its tools, in its latest
// prompt_snapshot row since its last compaction, which a resume replays whatever the model string; a later turn
// announces what the session's rows have not, a piece per row: the model piece under another string, the deferred
// names the rows never listed, the agents and skills listings, the auto-mode note, and the attribution reminder,
// and withdraws a listed deferred tool or agent type the placement lacks; where the placement changed since the
// rows were written, a continuing turn announces the environment update,
// the date line, and the instruction files re-read. Every message names the step it renders, the turn, or the
// block the harness puts in; the
// reminders the derive regenerates name their kind, as the reader names the attachment rows they stand for. The
// placement's settings files move the request where a capture measured them (the effort variable and its cap, the
// task switches, the bare deny rules), and a setting whose effect no capture or profile holds refuses by file; a
// session whose rows record auto mode is refused by name, since its requests carry the server review's `safeguards`
// context while that review is on, which the derive cannot reproduce.

import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { difference, union, uniq } from "es-toolkit";
import type { Blobs } from "../../../atif/document/blobs.ts";
import { rootTrajectory, stepIdAt } from "../../../atif/document/model.ts";
import type {
  OutputContentPart,
  Step,
  TrajectoryWithSteps,
} from "../../../atif/document/records.ts";
import type {
  LiveRequests,
  Profile,
  SlotName,
  SlotSites,
  SlotValues,
} from "../../../profile/store/records.ts";
import { anthropic } from "../../../request/anthropic.ts";
import {
  type Injected,
  type Origin,
  type PartOrigin,
  type Request,
  type SystemOrigin,
  withOrigins,
} from "../../../request/records.ts";
import { wire } from "../../../request/util.ts";
import type { JsonObject, JsonValue } from "../../../shared/json.ts";
import { isJsonObject } from "../../../shared/json.ts";
import type { HomePath, Placement, SessionDocument, Turn } from "../../contract/records.ts";
import {
  type Block,
  configFileOf,
  PROJECTS_DIR,
  type Row,
  SETTINGS_FILE,
  type StoreRow,
  SYNTHETIC_KIND,
} from "../harness/records.ts";
import { projectSlug, sessionIdOf } from "../session/locate.ts";
import { mainFileRows, responseRowTemplates } from "../session/write.ts";
import { deadLines } from "../store/chain.ts";
import { headResultsOf, responseBlocks } from "../store/parts.ts";
import { callIdsOf, recordOf, recordOfAction, resultPlanOf, rowKindOf } from "../store/retained.ts";
import { lastPerTurnEffort } from "../store/rows.ts";
import { replayTasks, strings, TASK_TOOLS, taskList } from "../store/tasks.ts";
import { type AgentListing, agentListingOf, CONFIG_AGENTS_DIR } from "./agents.ts";
import {
  dateChangedText,
  type EnvironmentChange,
  environmentChange,
  instructionsText,
  memoryPath,
  memoryText,
  type ResumedInstructions,
  resumedInstructions,
  storedInstructions,
  USER_FILE,
  USER_RULES_DIR,
  unwrapped,
  unwrappedRun,
  type Values,
} from "./blocks.ts";
import {
  cappedEffort,
  exceedsCap,
  isMaxEffort,
  jsonFileOf,
  MCP_PREFIX,
  type RequestSettings,
  refusedBy,
  requestSettings,
} from "./settings.ts";
import { CONFIG_SKILLS_DIR, withSkillListing } from "./skills.ts";
import {
  attachmentOf,
  type ComposedMessage,
  composeMessages,
  inRowOrder,
  isPersonsTurn,
  type Layout,
  layoutOf,
  SYSTEM_ROLE,
  type TurnAttachment,
  type TurnItems,
  type WireMessage,
} from "./wire.ts";

const EPHEMERAL = { type: "ephemeral" };
const TEXT = "text";
const INSTRUCTIONS_OPENING = "<system-reminder>\nCodebase and user instructions are shown below.";
const MEMORY_OPENING = "<system-reminder>\nAuto-memory is shown below.";

// The kinds of the blocks the derive puts in: the two reminders it regenerates, by the attachment kind the reader
// gives their rows, any other reminder cloned from the probe's opening, the system-side pieces, the two the
// harness adds by the model (the token budget, the task reminder), by their attachment kinds, the per-turn
// control's own message, by its key, and the prompt block a resume replays from the session's snapshot row, by
// that row's attachment kind.
const INSTRUCTIONS_KIND = "instructions";
const MEMORY_KIND = "memory";
const REMINDER_KIND = "reminder";
const SYSTEM_TURN_KIND = "system-turn";
const BUDGET_KIND = "total_tokens_reminder";
const TASK_KIND = "task_reminder";
const CONTROL_KIND = "output-config";
const SNAPSHOT_KIND = "prompt_snapshot";

// The blocks a resume adds for a placement that changed since the rows were written (GAPS `resume-announcements`),
// by what each announces, and the rows it reads them against, by the harness's attachment kinds.
const ENVIRONMENT_UPDATE_KIND = "environment-update";
const DATE_CHANGED_KIND = "date-changed";
const REREAD_KIND = "instructions-reread";
const ENVIRONMENT_ROW_KIND = "environment";
const DATE_ROW_KIND = "date";
const INSTRUCTIONS_ROW_KIND = "instructions";

// The tool the harness lists to keep deferred loading on, which it adds beside the tools a snapshot row names.
const DEFERRED_TOOL_PLACEHOLDER = "DeferredToolPlaceholder";
const RECORD_KIND = "deferred_tools_record";
const TOOL_REFERENCE = "tool_reference";

// The per-turn control's key on the system message after a user message whose turn's effort differs from the turn's before, the first's always, under the 5-5 strings and fable.
const CONTROL_KEY = "output_config";

// The system-side pieces the harness opens a session with, by their openings: the context pieces, which it writes
// at a session's first turn and again after a compaction of its own; the token budget, which some models draw with
// every turn of the person's; and the auto-mode note (its `auto_mode` row, drawn under claude-opus-5-5 and
// claude-fable-5-1, worded by the permission mode the session runs in) and the date, which it writes among every
// opening turn's own reminders. Under the system turns they are the system turn's pieces, bare or each in a
// reminder; under the reminders layout wrapped blocks of the user message.
const PIECE_OPENINGS = {
  environment: ["# Environment"],
  model: ["You are powered by the model"],
  deferred: ["The following deferred tools"],
  agents: ["Available agent types for the Agent tool:"],
  skills: ["The following skills are available"],
  autoMode: ["While bypass permissions mode is active:", "While auto mode is active:"],
  budget: ["<total_tokens>"],
  date: ["Today's date is"],
} as const satisfies Readonly<Record<string, readonly string[]>>;
const PIECE_KINDS = Object.keys(PIECE_OPENINGS) as PieceKind[];
const PIECE_SEPARATOR = "\n\n";

// The snapshot row's `systemPrompt` sections join as the prompt block's blank lines (measured on fifteen sections).
const SECTION_SEPARATOR = "\n\n";

// The pieces a turn carries on its own at the opening and after the harness's compaction, the note before the date.
const TURN_PIECE_KINDS: ReadonlySet<PieceKind> = new Set(["autoMode", "date"]);

// The task reminder the harness adds at a prompt once this many assistant rows stand since the latest of the
// session's start, its own compaction, the last reminder, or the last task call (GAPS `task-reminder`); the probe
// draws it on its second turn under a model whose task tools are on, and from there the derive takes its text.
const TASK_OPENING = "The task tools haven't been used recently";
const TASK_REMINDER_ROWS = 10;

// The task tools the harness lists among the deferred tools once a settings file turns them on under a model that
// has them off: the four names join the list in code-unit order (measured once under claude-fable-5-1).
const TASK_TOOL_NAMES = ["TaskCreate", "TaskGet", "TaskList", "TaskUpdate"];

// The marks of a session in auto mode (GAPS `permission-mode`): a user row's mode, and the note row's flag off.
const AUTO_MODE = "auto";
const AUTO_MODE_KIND = "auto_mode";

// The rows a continuing turn reads its announcements against (GAPS `model-switch`, `listings`): the model row, the
// rows the harness writes when it lists the deferred tools and the agents (a delta of names each), the skills, and
// the auto-mode note (`AUTO_MODE_KIND`), and the row holding the attribution lines it sent.
const MODEL_ROW_KIND = "model";
const DEFERRED_DELTA_KIND = "deferred_tools_delta";
const AGENT_DELTA_KIND = "agent_listing_delta";
const SKILL_LISTING_KIND = "skill_listing";
const ATTRIBUTION_ROW_KIND = "remote_session_change";

// The attribution reminder among the opening's user-side blocks, and the headings its two lines follow, which the
// attribution row records as `commit` and `pr`.
const ATTRIBUTION_OPENING = "<system-reminder>\nAttribution for git commits";
const COMMIT_LINE_HEADING = "- End git commit messages with:";
const PR_LINE_HEADING = "- End pull request descriptions with:";

// The withdrawal of a listed deferred tool or agent type the placement lacks (GAPS `listing-withdrawal`), byte for
// byte as fenced resumes of 2.1.353 drew it under fable, sonnet-5-5, and sonnet-4-5: a text each, the names in
// code-unit order, the agent types as entries, each closed by the ambient note after a blank line.
const WITHDRAWN_TOOLS_HEADING =
  "The following deferred tools are no longer available in this session. Do not search for them \u2014 ToolSearch will return no match:";
const WITHDRAWN_AGENTS_HEADING = "The following agent types are no longer available:";
const WITHDRAWN_AGENT_PREFIX = "- ";
const AMBIENT_NOTE =
  "This is ambient context \u2014 do not narrate it to the user unless they ask or it is directly relevant to their request.";

// The tool whose schema loses its `effort` parameter under the effort variable, and that parameter.
const AGENT_TOOL = "Agent";
const EFFORT_PARAMETER = "effort";

// The tools whose bare deny rule does more or less than remove the tool, so the derive refuses them (GAPS
// `settings-files`): Read took the CLAUDE.md reminder with it in the one capture; ToolSearch's removal loads the MCP
// tools upfront by the MCP page, the built-in listing unmeasured; EndConversation's deny is exempt while another
// tool remains by the permissions page, unmeasured.
const DENIED_UNMEASURED: Readonly<Record<string, string>> = {
  Read: "which took the instruction reminder with it in the one capture",
  ToolSearch: "whose removal loads the MCP tools upfront, the built-in listing unmeasured",
  EndConversation: "whose deny the permissions page exempts while another tool remains, unmeasured",
};

// The one tool the todo switch lists when the tasks variable is off, in place of the four Task tools.
const TODO_TOOL_NAMES = ["TodoWrite"];

// The billing header's version suffix: a sha256 over this salt, which the 2.1.353 binary carries, three characters
// of the conversation's first message, and the version, cut to three hex digits (GAPS `billing-suffix`).
const BILLING_SALT = "59cf53e54c78";
const BILLING_CHARS = [4, 7, 20] as const;
const BILLING_PAD = "0";
const BILLING_SUFFIX_LENGTH = 3;
const BILLING_VERSION = /(cc_version=)(\d+\.\d+\.\d+)\.[0-9a-f]+;/;

// The sentence the compaction prompt's sixth item ends with when the history holds two user turns or more (five
// such compactions measured, none of seven with one): the probe's compaction had two, so the clone carries it.
const MULTI_TURN_NOTE = / This summarization request itself [^\n]*/;
const MULTI_TURN = 2;

/** How the harness meets a turn: a session it has not written yet or one verbatim wrote, the first turn after its own compaction, or one more turn. */
type Situation = "opening" | "reopening" | "continuing";

/** The kinds of the system-side pieces, by their openings; `head` is text before the first opening. */
type PieceKind = keyof typeof PIECE_OPENINGS | "head";

/** One system-side piece: which opening it starts with, and its text. */
interface SystemPiece {
  readonly kind: PieceKind;
  readonly text: string;
}

/** What a turn's items are composed from: the turn, the document and its main trajectory, the profile's bodies, the opening's pieces with the deferred listing the settings leave, the placement, and the settings read from it. */
interface TurnInputs {
  readonly turn: Turn;
  readonly model: string;
  readonly document: SessionDocument;
  readonly trajectory: TrajectoryWithSteps;
  readonly exemplars: LiveRequests;
  readonly placement: Placement;
  readonly slots: SlotValues;
  readonly settings: RequestSettings;

  /** The probe's turn body as wire messages, read once for every reader, and the layout they show. */
  readonly messages: readonly WireMessage[];
  readonly layout: Layout;

  /** The opening's pieces that body carries under its layout, and the deferred listing the settings leave. */
  readonly pieces: readonly SystemPiece[];
  readonly deferred: DeferredListing;
}

/** The profile's deferred-tools listing and what the settings make of it: the names the profile lists, the task tools a switch adds, and the listing as it goes out (the added joined in name order, a bare deny rule's tool gone). */
interface DeferredListing {
  readonly names: readonly string[];
  readonly added: readonly string[];
  readonly listing: readonly string[];
}

/** The effort the new turn runs at, for the body's own control, and the fallback for a turn whose rows carry none. */
interface TurnEffort {
  readonly body: string | undefined;
  readonly fallback: JsonValue | undefined;
}

/** What the latest prompt_snapshot row replays on resume: the prompt block's text, and the tool definitions by name where the row carries them. */
interface Snapshot {
  readonly prompt: string;
  readonly tools: ReadonlyMap<string, JsonObject> | undefined;
}

/** A tool definition the derive can place: an object with a name. */
type NamedTool = JsonObject & { readonly name: string };

/** The lines a string's attribution reminder asks for, each the line after its heading, which the attribution row records as `commit` and `pr`. */
interface AttributionLines {
  readonly commit: string;
  readonly pr: string;
}

/**
 * What a continuing turn announces of the context its rows have not (GAPS `model-switch`, `listings`), a piece per
 * row: the model piece under another string, the deferred names no delta row listed, the agents and skills listings
 * and the auto-mode note where no row of theirs stands, and the attribution where no row holds the string's lines;
 * and the listed deferred tools and agent types the placement lacks, which it withdraws (GAPS `listing-withdrawal`).
 */
interface Announced {
  readonly model: boolean;
  readonly deferred: readonly string[];
  readonly withdrawnTools: readonly string[];
  readonly withdrawnAgents: readonly string[];
  readonly agents: boolean;
  readonly skills: boolean;
  readonly autoMode: boolean;
  readonly attribution: boolean;
}

/** What a resume announces of a placement that changed since the session's rows were written (GAPS `resume-announcements`): the environment change, the date line, and the instruction files re-read. */
interface Resumed {
  readonly environment: EnvironmentChange | undefined;
  readonly date: string | undefined;
  readonly instructions: ResumedInstructions;
}

/**
 * The turn's own pieces beyond the body's: the task reminder's text where it is due, the deferred listing as the
 * settings leave it, the agents listing recomputed for the placement (read once after a compaction turn returns:
 * the withdrawal takes its types, an opening or an announcement its text), what the rows have not announced
 * (none at an opening, which sends everything), and what the changed placement does.
 */
interface TurnPieces {
  readonly task: string | undefined;
  readonly listing: readonly string[];
  readonly agents: AgentListing;
  readonly announced: Announced | undefined;
  readonly resumed: Resumed;
}

const NOTHING_RESUMED: Resumed = {
  environment: undefined,
  date: undefined,
  instructions: { notice: undefined, memory: undefined },
};

// A session in auto mode, by its rows: a user row's `permissionMode`, or the auto-mode note row with its `bypass`
// flag off, among the rows retained on the steps and on their actions (a tool result's user row sits on its
// action). Such a session's requests carry the server review's `safeguards` context while that review is on, which
// the derive cannot reproduce (GAPS `auto-mode-request`).
function recordsAutoMode(trajectory: TrajectoryWithSteps): boolean {
  const rows = trajectory.steps.flatMap((step) =>
    [recordOf(step), ...(step.actions ?? []).map(recordOfAction)].flatMap(
      (record) => record?.entries.map(({ row }) => row) ?? [],
    ),
  );

  return rows.some(
    (row) =>
      row.permissionMode === AUTO_MODE ||
      (isJsonObject(row.attachment) &&
        row.attachment.type === AUTO_MODE_KIND &&
        row.attachment.bypass === false),
  );
}

// A session the harness itself opened carries its attachment rows; one verbatim wrote has none, and the harness
// opens it afresh, so the derive opens it the same way.
function harnessOpened(trajectory: TrajectoryWithSteps): boolean {
  return trajectory.steps.some((step) => {
    const record = recordOf(step);

    return record?.entries[0]?.row.type === "attachment";
  });
}

// The attachments of the harness's rows of `kind` under `steps`, in step order.
function attachmentsOf(steps: readonly Step[], kind: string): JsonObject[] {
  return steps.flatMap((step) => {
    const attachment = attachmentOf(step);

    return attachment?.type === kind ? [attachment] : [];
  });
}

// The steps since the harness's last compaction boundary, all of them where there is none: the ones it looks in
// for a snapshot row (after its own compaction with no row since, it built the prompt and tools afresh for the
// string and the placement, measured under fable and sonnet-5-5 over a compacted fable session), and the ones
// whose person's turn makes one more turn of a reopening.
function sinceCompaction(steps: readonly Step[]): readonly Step[] {
  return steps.slice(steps.findLastIndex((step) => step.compaction !== undefined) + 1);
}

// A snapshot row's tool, by its name: its wire definition under `schema`, which is what the harness replays (a
// marked inner description and an added schema property came back; the outer `description` did not). A
// definition without its `input_schema` would render as a tool with no parameters, so it is none.
function snapshotToolOf(tool: JsonValue): [string, JsonObject] | undefined {
  const schema = isJsonObject(tool) ? tool.schema : undefined;
  if (
    !isJsonObject(schema) ||
    typeof schema.name !== "string" ||
    !isJsonObject(schema.input_schema)
  ) {
    return undefined;
  }

  return [schema.name, schema];
}

function refuseSnapshotShape(what: string): never {
  throw new Error(
    `the session's latest ${SNAPSHOT_KIND} row carries ${what}, so it does not read as one; what the harness sends for such a row is unmeasured (GAPS prompt-snapshot); run with --live`,
  );
}

// What the harness replays on resume from the latest prompt_snapshot row since its last compaction, under the
// session's model string and under another, on a user turn and a compaction alike (GAPS `prompt-snapshot`): the
// row's sections joined by a blank line as the prompt block, and its `tools`, where the row carries them, as the
// tool definitions. None for a session without such a row (one verbatim wrote, or the turn after the harness's
// own compaction), whose prompt and tools the harness builds afresh, as the profile's.
// A row whose sections are not strings, or whose tools carry no whole definition, is refused: the binary carries
// a refusal for a row that does not read as one, and what it sends then is unmeasured.
function snapshotOf(trajectory: TrajectoryWithSteps): Snapshot | undefined {
  const latest = attachmentsOf(sinceCompaction(trajectory.steps), SNAPSHOT_KIND).at(-1);
  if (latest === undefined) return undefined;

  const sections = latest.systemPrompt;
  if (
    !Array.isArray(sections) ||
    !sections.every((section): section is string => typeof section === "string")
  ) {
    refuseSnapshotShape("no systemPrompt list of strings");
  }

  const { tools } = latest;
  if (tools === undefined) return { prompt: sections.join(SECTION_SEPARATOR), tools: undefined };

  const definitions = Array.isArray(tools) ? tools.map(snapshotToolOf) : [];
  const named = definitions.filter(
    (definition): definition is [string, JsonObject] => definition !== undefined,
  );
  if (!Array.isArray(tools) || named.length !== definitions.length) {
    refuseSnapshotShape(
      "tools without a whole definition under schema (a name and an input_schema)",
    );
  }

  return { prompt: sections.join(SECTION_SEPARATOR), tools: new Map(named) };
}

// The names the delta rows leave listed: each row's added names, less its removed ones.
function listedNames(deltas: readonly JsonObject[], added: string, removed: string): Set<string> {
  const listed = new Set<string>();
  for (const delta of deltas) {
    for (const name of strings(delta[added])) listed.add(name);
    for (const name of strings(delta[removed])) listed.delete(name);
  }

  return listed;
}

// The attribution reminder among the opening's user-side blocks, as `otherReminders` carries it; none where the
// opening has none.
function attributionReminder(exemplar: WireMessage | undefined): Block | undefined {
  return otherReminders(exemplar).find((block) => isReminderOf(block, ATTRIBUTION_OPENING));
}

// The lines the string's attribution reminder asks for, each the line after its heading; none where the opening
// carries no reminder or a heading is missing, and then the reminder is never sent again, having no lines a row
// could hold.
function attributionLinesOf(opening: WireMessage | undefined): AttributionLines | undefined {
  const text = attributionReminder(opening)?.text;
  const lines = typeof text === "string" ? text.split("\n") : [];
  const after = (heading: string): string | undefined => {
    const at = lines.indexOf(heading);

    return at === -1 ? undefined : lines[at + 1];
  };
  const commit = after(COMMIT_LINE_HEADING);
  const pr = after(PR_LINE_HEADING);

  return commit === undefined || pr === undefined ? undefined : { commit, pr };
}

// An MCP tool's withdrawal is worded and ordered apart from the built-in tools' (one fenced capture without the
// server: the heading drops "in this session" and the MCP names lead the list), and a server named in the config
// file draws none, so a gone MCP name refuses until that rule is built.
function refuseMcpWithdrawal(withdrawnTools: readonly string[]): void {
  const mcp = withdrawnTools.filter((name) => name.startsWith(MCP_PREFIX));
  if (mcp.length === 0) return;

  throw new Error(
    `the session's rows list MCP tools the string's deferred listing lacks (${mcp.join(", ")}), whose withdrawal is worded and ordered apart from the built-in tools' and depends on the server standing (GAPS listing-withdrawal); run with --live`,
  );
}

// What a continuing turn announces of the context its rows have not, a piece per row (a fenced resume of a session
// without the rows under its own string drew the three listings, the note, and the attribution, and no model piece;
// one carrying the rows drew none of them; GAPS `listings`): the model piece where the latest model row names
// another string, nothing with no row (GAPS `model-switch`); the deferred listing cut to the names no delta row
// listed, whole with none (a switch drew the four Task tools); the agents and skills listings and the auto-mode
// note where no row of theirs stands; the attribution where the latest attribution row holds other lines than the
// string's own, or none stands (its commit line names the model, so a switch draws it). A listed deferred tool or
// agent type the placement lacks is withdrawn, the names in code-unit order whatever the rows' (two planted in
// reverse drew `Beta` before `alpha`; GAPS `listing-withdrawal`). The rows are read once, by kind.
function announcedOf(
  trajectory: TrajectoryWithSteps,
  model: string,
  listing: readonly string[],
  agentTypes: readonly string[],
  lines: AttributionLines | undefined,
): Announced {
  const rows = trajectory.steps.flatMap((step) => {
    const attachment = attachmentOf(step);

    return attachment === undefined ? [] : [attachment];
  });
  const ofKind = (kind: string): JsonObject[] => rows.filter((row) => row.type === kind);
  const agentDeltas = ofKind(AGENT_DELTA_KIND);
  const listedTools = listedNames(ofKind(DEFERRED_DELTA_KIND), "addedNames", "removedNames");
  const listedTypes = listedNames(agentDeltas, "addedTypes", "removedTypes");
  const withdrawnTools = difference([...listedTools], listing).sort();
  refuseMcpWithdrawal(withdrawnTools);

  const identity = ofKind(MODEL_ROW_KIND).at(-1)?.identity;
  const stored = isJsonObject(identity) ? identity.modelId : undefined;
  const attribution = ofKind(ATTRIBUTION_ROW_KIND).at(-1);

  return {
    model: typeof stored === "string" && stored !== model,
    deferred: difference(listing, [...listedTools]),
    withdrawnTools,
    withdrawnAgents: difference([...listedTypes], agentTypes).sort(),
    agents: agentDeltas.length === 0,
    skills: ofKind(SKILL_LISTING_KIND).length === 0,
    autoMode: ofKind(AUTO_MODE_KIND).length === 0,
    attribution:
      lines !== undefined &&
      (attribution === undefined ||
        attribution.commit !== lines.commit ||
        attribution.pr !== lines.pr),
  };
}

// Whether a continuing turn announces the context piece of `kind`, by what its rows have not (GAPS `listings`).
function announces(announced: Announced, kind: PieceKind): boolean {
  switch (kind) {
    case "model":
      return announced.model;
    case "deferred":
      return announced.deferred.length > 0;
    case "agents":
      return announced.agents;
    case "skills":
      return announced.skills;
    default:
      return false;
  }
}

// What the harness announces on a turn whose placement changed since the session's rows were written, against
// the latest environment, date, and instructions rows (fenced resumes at 2.1.353 under fable, sonnet-5-5, and
// sonnet-4-5, the cwd moved by the fence and one field varied per run): on a continuing turn the environment
// update or the whole environment piece, the date line, and the instruction files re-read; nothing where the rows
// and the placement agree, as the build's resume turns show. The turn after the harness's own compaction sends the
// date and the files afresh, and with the environment changed re-sent the listings and the context pieces whole
// before the update in every capture, a shape the derive holds no rule for, so it refuses. An opening has no rows.
function resumedOf(
  trajectory: TrajectoryWithSteps,
  situation: Situation,
  placement: Placement,
  slots: SlotValues,
): Resumed {
  if (situation === "opening") return NOTHING_RESUMED;

  const { steps } = trajectory;
  const snapshot = attachmentsOf(steps, ENVIRONMENT_ROW_KIND).at(-1)?.snapshot;
  const environment = isJsonObject(snapshot)
    ? environmentChange(snapshot, placement.workspace, slots)
    : undefined;
  if (situation === "reopening") {
    if (environment !== undefined) {
      throw new Error(
        [
          "the placement's environment differs from the session's environment row on the turn after the harness's own compaction,",
          "where the harness re-sent its listings and context pieces whole before the update, a shape the derive holds no rule for",
          "(GAPS resume-announcements); run with --live",
        ].join(" "),
      );
    }

    return NOTHING_RESUMED;
  }

  const stored = attachmentsOf(steps, DATE_ROW_KIND).at(-1)?.date;
  const today = slots.date;
  const date =
    typeof stored === "string" && today !== undefined ? dateChangedText(stored, today) : undefined;
  // The working directory the rows record: the latest environment row's, which a relocation moves, else the
  // trajectory's as the reader derives it (the first environment row's, else the first chain row's cwd).
  const latestCwd = isJsonObject(snapshot) ? snapshot.workingDirectory : undefined;
  const recordedCwd =
    typeof latestCwd === "string" ? latestCwd : trajectory.trajectory.environments?.[0]?.cwd;
  const instructionsStep = steps.findLast(
    (step) => attachmentOf(step)?.type === INSTRUCTIONS_ROW_KIND,
  );
  const uuid =
    instructionsStep === undefined ? undefined : recordOf(instructionsStep)?.entries[0]?.row.uuid;
  const files = storedInstructions(
    {
      uuid: typeof uuid === "string" ? uuid : undefined,
      files: instructionsStep === undefined ? undefined : attachmentOf(instructionsStep)?.files,
    },
    recordedCwd,
  );

  return { environment, date, instructions: resumedInstructions(files, placement) };
}

function entrypointOf(trajectory: TrajectoryWithSteps, fallback: string): string {
  for (const step of trajectory.steps) {
    const record = recordOf(step);
    const entrypoint = record?.entries[0]?.row.entrypoint;
    if (typeof entrypoint === "string") return entrypoint;
  }

  return fallback;
}

function entrypointOfBody(body: JsonObject): string | undefined {
  const [first] = Array.isArray(body.system) ? body.system : [];
  const text = isJsonObject(first) && typeof first.text === "string" ? first.text : "";

  return /cc_entrypoint=([^;]+);/.exec(text)?.[1];
}

function withCache(block: Block): Block {
  return { ...block, cache_control: EPHEMERAL };
}

function messagesOf(body: JsonObject): WireMessage[] {
  if (!Array.isArray(body.messages)) return [];

  return body.messages.filter(isJsonObject).map((message) => ({
    role: message.role as WireMessage["role"],
    content:
      typeof message.content === "string"
        ? [{ type: TEXT, text: message.content }]
        : ((message.content ?? []) as Block[]),
  }));
}

function isReminderOf(block: Block, opening: string): boolean {
  return typeof block.text === "string" && block.text.startsWith(opening);
}

// The openings of a kind; the head has none.
function openingsOf(kind: PieceKind): readonly string[] {
  return kind === "head" ? [] : PIECE_OPENINGS[kind];
}

// The kind of a system-side piece a block or text opens with, or none.
function pieceKindOf(text: string): PieceKind | undefined {
  return PIECE_KINDS.find((kind) => openingsOf(kind).some((opening) => text.startsWith(opening)));
}

// A captured block's text as its row carries it: the probe's blocks are as sent, so the one before the person's
// text ends in the newline the merge put there, outside its wrapper; every reader classifies the text without it.
function capturedText(block: Block): string | undefined {
  if (typeof block.text !== "string") return undefined;

  return block.text.endsWith("\n") ? block.text.slice(0, -1) : block.text;
}

// The user-side reminders the harness opens a turn with, as the probe's first message carried them, without the two
// that quote files, which are regenerated for the placement, and without the system-side pieces the reminders
// layout carries there as wrapped blocks.
function otherReminders(exemplar: WireMessage | undefined): Block[] {
  return (exemplar?.content ?? []).slice(0, -1).flatMap((block): Block[] => {
    const text = capturedText(block);
    if (text === undefined) return [block];
    if (
      isReminderOf(block, INSTRUCTIONS_OPENING) ||
      isReminderOf(block, MEMORY_OPENING) ||
      pieceKindOf(unwrapped(text)) !== undefined
    ) {
      return [];
    }

    return [{ ...block, text }];
  });
}

// The probe's system turn cut at each opening it carries, in the order found; text before the first opening, or
// a turn with none, is one piece, and a turn with no text is none.
function systemPieces(text: string): SystemPiece[] {
  const found = PIECE_KINDS.flatMap((kind) =>
    openingsOf(kind).map((opening) => ({ kind, at: text.indexOf(opening) })),
  )
    .filter((piece) => piece.at !== -1)
    .sort((a, b) => a.at - b.at);
  if (found.length === 0) return text === "" ? [] : [{ kind: "head", text }];

  const pieces = found.map((piece, index) => ({
    kind: piece.kind,
    text: text.slice(piece.at, found[index + 1]?.at).replace(/\n\n$/, ""),
  }));
  const head = text.slice(0, found[0]?.at);

  return head === "" ? pieces : [{ kind: "head", text: head.replace(/\n\n$/, "") }, ...pieces];
}

// The harness opens a session it has not written with the context pieces and the turn's reminders; the first turn
// of the person's after a compaction of its own gets the turn's reminders again, the context pieces standing in the
// rows the compaction wrote; one more turn on a session it wrote gets neither.
function situationOf(trajectory: TrajectoryWithSteps): Situation {
  if (!harnessOpened(trajectory)) return "opening";

  const { steps } = trajectory;
  const since = sinceCompaction(steps);
  if (since.length === steps.length) return "continuing";

  return since.some(isPersonsTurn) ? "continuing" : "reopening";
}

function injected(kind: string): Injected {
  return { from: "injected", kind };
}

// One attachment per block, as the harness writes each piece and each probe reminder as a row of its own; the
// probe's reminders before its text are blocks of the turn's own message (`prompt`), which never fold into a result.
function rowsOn(
  side: TurnAttachment["side"],
  blocks: readonly Block[],
  kind: string,
): TurnAttachment[] {
  return blocks.map((block) => ({ side, blocks: [block], origins: [injected(kind)] }));
}

// A piece by its opening; a text no opening names is the fallback kind, or none without one.
function pieceOf(text: string, fallback?: PieceKind): SystemPiece[] {
  const kind = pieceKindOf(text) ?? fallback;

  return kind === undefined ? [] : [{ kind, text }];
}

// The wrapped system turn's reminders, one piece each: the first no opening names is the head, as the bare turn's
// text before its first opening; a later one no opening names is none, and a turn with no text is none.
function wrappedPieces(text: string): SystemPiece[] {
  if (text === "") return [];
  const [first = "", ...rest] = unwrappedRun(text);

  return [...pieceOf(first, "head"), ...rest.flatMap((piece) => pieceOf(piece))];
}

// The system-side pieces the probe's opening carried, as captured, under the layout its messages show: the first
// system turn's text cut at the openings, or its reminders parted and each unwrapped under the wrapped system
// turns, or the wrapped blocks of the first user message that open with one, each unwrapped, under the reminders
// layout. The listings are recomputed where a piece is emitted, not here.
function openingPieces(messages: readonly WireMessage[], layout: Layout): SystemPiece[] {
  if (layout === "reminders") {
    return (messages[0]?.content ?? []).flatMap((block): SystemPiece[] => {
      const captured = capturedText(block);

      return captured === undefined ? [] : pieceOf(unwrapped(captured));
    });
  }

  const text = (messages.find((message) => message.role === SYSTEM_ROLE)?.content ?? [])
    .flatMap((block) => (typeof block.text === "string" ? [block.text] : []))
    .join(PIECE_SEPARATOR);

  return layout === "wrapped-system-turns" ? wrappedPieces(text) : systemPieces(text);
}

// The task reminder's text, from the probe's last user turn, which drew it under a model whose task tools are on;
// none where the probe drew none, and then the derive never adds one. The text's own trailing newline stays inside
// the wrapper.
function taskReminderText(messages: readonly WireMessage[]): string | undefined {
  const last = messages.findLast((message) => message.role === "user");
  for (const block of last?.content ?? []) {
    const text = capturedText(block);
    if (text !== undefined && unwrapped(text).startsWith(TASK_OPENING)) return unwrapped(text);
  }

  return undefined;
}

// Whether the task reminder is due at the next prompt: the assistant rows (one per block) since the latest of the
// session's start, a compaction boundary (the harness's own or one verbatim wrote, measured alike), the last
// reminder, or the last task call (that call's row excluded, the blocks after it counted) reach the count.
function taskReminderDue(
  trajectory: TrajectoryWithSteps,
  blobs: SessionDocument["blobs"],
): boolean {
  let rows = 0;
  for (const step of trajectory.steps) {
    const row = recordOf(step)?.entries[0]?.row;
    const resets =
      step.compaction !== undefined ||
      (row?.type === "attachment" &&
        isJsonObject(row.attachment) &&
        row.attachment.type === TASK_KIND);
    if (resets) {
      rows = 0;
      continue;
    }
    // The harness's own response row (GAPS synthetic-row) is one assistant row of the file, as the reminder's
    // count reads the file; whether the harness counts it is unmeasured.
    if (row !== undefined && rowKindOf(row) === SYNTHETIC_KIND) {
      rows += 1;
      continue;
    }
    if (step.source !== "agent") continue;

    const blocks = responseBlocks(step, blobs);
    const lastTask = blocks.findLastIndex(
      (block) =>
        block.type === "tool_use" && typeof block.name === "string" && TASK_TOOLS.has(block.name),
    );
    rows = lastTask === -1 ? rows + blocks.length : blocks.length - lastTask - 1;
  }

  return rows >= TASK_REMINDER_ROWS;
}

function asBlocks(pieces: readonly SystemPiece[]): Block[] {
  return pieces.map((piece) => ({ type: TEXT, text: piece.text }));
}

// The deferred-tools piece with the listing the settings leave (its heading line, then the names); any other piece
// as it is.
function withListedTools(piece: SystemPiece, listing: readonly string[]): SystemPiece {
  if (piece.kind !== "deferred") return piece;

  const [heading] = piece.text.split("\n");

  return { ...piece, text: [heading, ...listing].join("\n") };
}

// The deferred listing as the settings leave it, computed once per turn: the task tools a switch turns on join the
// profile's names (then every name in code-unit order), and a bare deny rule's tool leaves.
function deferredListingOf(
  pieces: readonly SystemPiece[],
  settings: RequestSettings,
): DeferredListing {
  const names = deferredNames(pieces);
  let added: readonly string[] = [];
  if (settings.todoTools !== undefined) {
    added = settings.tasksOff === undefined ? TASK_TOOL_NAMES : TODO_TOOL_NAMES;
  }
  const merged = added.length === 0 ? names : union(names, added).sort();

  return { names, added, listing: difference(merged, [...settings.denied.names]) };
}

// The agents listing recomputed for the placement from the profile's agents piece, once per user turn; an empty
// one with no types where the profile has no such piece.
function placementAgentListing(pieces: readonly SystemPiece[], placement: Placement): AgentListing {
  const piece = pieces.find((candidate) => candidate.kind === "agents");

  return piece === undefined ? { text: "", types: [] } : agentListingOf(piece.text, placement);
}

/** The rows a changed placement adds to a continuing turn, each where it goes: the environment's among the system-side lead, the instruction files' where the files go, the date line's where the date goes. */
interface ResumedRows {
  readonly environment: TurnAttachment[];
  readonly files: TurnAttachment[];
  readonly date: TurnAttachment[];
}

// A user-side row of the fragments present among `texts`, each naming its kind; none where no text is.
function userRowOf(texts: readonly (readonly [string | undefined, string])[]): TurnAttachment[] {
  const blocks: Block[] = [];
  const kinds: Origin[] = [];
  for (const [text, kind] of texts) {
    if (text === undefined) continue;
    blocks.push({ type: TEXT, text });
    kinds.push(injected(kind));
  }

  return blocks.length === 0 ? [] : [{ side: "user", blocks, origins: kinds }];
}

// The rows `resumed` adds (GAPS `resume-announcements`): the environment update as a row of its own, or the
// environment piece again (`piece`, the profile's filled) as a context piece; the re-read notice and the memory
// reminder sent again as one user-side row, as the opening's files go; the date line as a system row.
function resumedRows(resumed: Resumed, piece: readonly SystemPiece[]): ResumedRows {
  const { environment, date, instructions } = resumed;
  let environmentRows: TurnAttachment[] = [];
  if (environment?.kind === "whole") {
    environmentRows = rowsOn("system", asBlocks(piece), SYSTEM_TURN_KIND);
  } else if (environment !== undefined) {
    environmentRows = rowsOn(
      "system",
      [{ type: TEXT, text: environment.text }],
      ENVIRONMENT_UPDATE_KIND,
    );
  }

  return {
    environment: environmentRows,
    files: userRowOf([
      [instructions.notice, REREAD_KIND],
      [instructions.memory, MEMORY_KIND],
    ]),
    date:
      date === undefined ? [] : rowsOn("system", [{ type: TEXT, text: date }], DATE_CHANGED_KIND),
  };
}

/** One withdrawal: what it withdraws, as a refusal names it, the names, and the text the turn carries. */
interface Withdrawal {
  readonly what: string;
  readonly names: readonly string[];
  readonly text: string;
}

/** The withdrawals a continuing turn carries, each under the kind of the listing whose place it takes; none where every listed name stands. */
type Withdrawals = Readonly<Partial<Record<PieceKind, Withdrawal>>>;

// A withdrawal's text: its heading, one line per name, and the ambient note after a blank line.
function withdrawalText(heading: string, lines: readonly string[]): string {
  return `${[heading, ...lines].join("\n")}\n\n${AMBIENT_NOTE}`;
}

// What a continuing turn withdraws of the listed names the placement lacks (GAPS `listing-withdrawal`), by the
// listing whose place each takes: the deferred tools' text joins the cut listing's block (one wrapped block under
// the reminders layout, sonnet-4-5); the agent types' stands in the agents listing's place, where no listing goes
// out beside it, since a listed type means its row stands.
function withdrawalsOf({ withdrawnTools, withdrawnAgents }: Announced): Withdrawals {
  const withdrawals: Partial<Record<PieceKind, Withdrawal>> = {};
  if (withdrawnTools.length > 0) {
    withdrawals.deferred = {
      what: "deferred tools",
      names: withdrawnTools,
      text: withdrawalText(WITHDRAWN_TOOLS_HEADING, withdrawnTools),
    };
  }
  if (withdrawnAgents.length > 0) {
    const entries = withdrawnAgents.map((type) => `${WITHDRAWN_AGENT_PREFIX}${type}`);
    withdrawals.agents = {
      what: "agent types",
      names: withdrawnAgents,
      text: withdrawalText(WITHDRAWN_AGENTS_HEADING, entries),
    };
  }

  return withdrawals;
}

// The context pieces a turn sends, in the profile's order: at an opening every one, with the whole deferred
// listing; on a later turn those the rows have not announced, with the deferred names the rows lack, and the
// withdrawals, each in its listing's place, after the listing where that goes out too (GAPS `listings`,
// `listing-withdrawal`). The deferred and skills listings are recomputed for the pieces a turn sends alone, so no
// placement skills directory is read for one that sends no listing (the agents listing came with the pieces, the
// withdrawal needing its types); a listing left empty (every bundled skill a probe's, none in the placement) drops
// its piece, as the harness sends none; a withdrawal whose listing the profile's opening lacks has no measured
// place and refuses.
function contextPieces(
  pieces: readonly SystemPiece[],
  placement: Placement,
  { listing, agents, announced }: TurnPieces,
): SystemPiece[] {
  const listed = (piece: SystemPiece, names: readonly string[]): SystemPiece => {
    if (piece.kind === "deferred") return withListedTools(piece, names);
    if (piece.kind === "skills") return { ...piece, text: withSkillListing(piece.text, placement) };
    if (piece.kind === "agents") return { ...piece, text: agents.text };

    return piece;
  };
  const due =
    announced === undefined
      ? {
          sent: (kind: PieceKind): boolean => kind !== "budget" && !TURN_PIECE_KINDS.has(kind),
          names: listing,
        }
      : {
          sent: (kind: PieceKind): boolean => announces(announced, kind),
          names: announced.deferred,
        };
  const withdrawals = announced === undefined ? {} : withdrawalsOf(announced);
  const unplaced = PIECE_KINDS.find(
    (kind) => withdrawals[kind] !== undefined && !pieces.some((piece) => piece.kind === kind),
  );
  const gone = unplaced === undefined ? undefined : withdrawals[unplaced];
  if (unplaced !== undefined && gone !== undefined) {
    throw new Error(
      `the session's rows list ${gone.what} this placement lacks (${gone.names.join(", ")}), and the profile's opening carries no ${unplaced} listing to place their withdrawal in (GAPS listing-withdrawal); run with --live`,
    );
  }

  return pieces.flatMap((piece): SystemPiece[] => {
    const sent = due.sent(piece.kind) ? listed(piece, due.names).text : "";
    const text = [sent, withdrawals[piece.kind]?.text ?? ""]
      .filter((part) => part !== "")
      .join(PIECE_SEPARATOR);

    return text === "" ? [] : [{ kind: piece.kind, text }];
  });
}

// The order the harness writes a turn's reminder rows in: the context pieces when the session opens, the task
// reminder when due, the token budget and the auto-mode note as the profile's system turn orders them (the note
// first under claude-fable-5-1, one of the two alone under the 5-5 strings; the task's place against the note is
// unmeasured), the instruction and memory reminders, the date, then the attribution and whatever else the probe's
// first message carried; a turn on a session the harness wrote gets the task reminder and the budget alone. On a
// later turn `announced` adds the context pieces, the withdrawals, the note, and the user-side reminders its rows
// have not announced, each where the opening puts it (GAPS `model-switch`, `listings`, `listing-withdrawal`), and
// `resumed` adds the changed placement's pieces (GAPS `resume-announcements`): the environment update, or the
// environment piece again, first of all; the re-read notice and the memory reminder sent again where the files
// would go; the date line where the date goes.
function openingAttachments(
  situation: Situation,
  messages: readonly WireMessage[],
  pieces: readonly SystemPiece[],
  placement: Placement,
  turnPieces: TurnPieces,
): TurnAttachment[] {
  const { task, announced, resumed } = turnPieces;
  const [opening] = messages;
  const ofKind = (kind: PieceKind): SystemPiece[] => pieces.filter((piece) => piece.kind === kind);
  const context = contextPieces(pieces, placement, turnPieces);
  const taskRows =
    task === undefined ? [] : rowsOn("system", [{ type: TEXT, text: task }], TASK_KIND);
  // The budget rides with every turn of the person's, the note with an opening or a reopening, or on a later turn
  // of a session with no row of it.
  const noteDue = situation !== "continuing" || announced?.autoMode === true;
  const perTurnRows = pieces
    .filter((piece) => piece.kind === "budget" || (piece.kind === "autoMode" && noteDue))
    .flatMap((piece) =>
      rowsOn("system", asBlocks([piece]), piece.kind === "budget" ? BUDGET_KIND : SYSTEM_TURN_KIND),
    );
  const changed = resumedRows(resumed, ofKind("environment"));
  // The environment change, the context pieces, the task reminder, and the per-turn rows lead every turn's rows in
  // that order.
  const lead = [
    ...changed.environment,
    ...rowsOn("system", asBlocks(context), SYSTEM_TURN_KIND),
    ...taskRows,
    ...perTurnRows,
  ];
  if (situation === "continuing") {
    const attribution = attributionReminder(opening);

    return [
      ...lead,
      ...changed.files,
      ...changed.date,
      ...(announced?.attribution === true && attribution !== undefined
        ? rowsOn("prompt", [attribution], REMINDER_KIND)
        : []),
    ];
  }

  // The instructions row renders the memory reminder as its second fragment, so no newline parts the two.
  return [
    ...lead,
    ...userRowOf([
      [instructionsText(placement), INSTRUCTIONS_KIND],
      [memoryText(placement), MEMORY_KIND],
    ]),
    ...rowsOn("system", asBlocks(ofKind("date")), SYSTEM_TURN_KIND),
    ...rowsOn("prompt", otherReminders(opening), REMINDER_KIND),
  ];
}

function promptText(exemplars: LiveRequests, prompts: number): string {
  const last = messagesOf(exemplars.compact ?? {}).at(-1);
  const block = last?.content.at(-1);
  if (last?.role !== "user" || block?.type !== TEXT || typeof block.text !== "string") {
    throw new Error("the profile's compaction request does not end in the compaction prompt");
  }

  return prompts < MULTI_TURN ? block.text.replace(MULTI_TURN_NOTE, "") : block.text;
}

// The names the profile's deferred-tools piece lists, none where it has no such piece.
function deferredNames(pieces: readonly SystemPiece[]): readonly string[] {
  const piece = pieces.find((candidate) => candidate.kind === "deferred");

  return piece === undefined ? [] : piece.text.split("\n").slice(1);
}

// The deny rules whose effect at this turn no capture measured refuse by file. Measured: a bare rule's tool leaves
// the tools and the listing at an opening's user turn. Unmeasured: a later turn, where the stored listing stands
// (the harness adds a withdrawal note to it, seen under auto alone), and a compaction's request; a denied Read,
// ToolSearch, or EndConversation (`DENIED_UNMEASURED`); a rule naming a tool the task switch adds; and rules that
// would empty the listing, whose heading alone no capture shows.
function refuseDenyUnmeasured(
  settings: RequestSettings,
  later: boolean,
  deferred: DeferredListing,
): void {
  const [denied] = settings.denied.rules;
  if (denied === undefined) return;

  if (later) {
    throw new Error(
      `${refusedBy(denied)} with a tool's name, unmeasured under bypass on a turn after the opening (the stored listing's withdrawal note) and on a compaction (GAPS settings-files); run with --live`,
    );
  }

  for (const [tool, effect] of Object.entries(DENIED_UNMEASURED)) {
    const rule = settings.denied.rules.find((setting) => setting.value === tool);
    if (rule !== undefined) {
      throw new Error(
        `${refusedBy(rule)} with ${tool}, ${effect} (GAPS settings-files); run with --live`,
      );
    }
  }

  const addedRule = settings.denied.rules.find((rule) => deferred.added.includes(rule.value));
  if (addedRule !== undefined) {
    throw new Error(
      `${refusedBy(addedRule)} with a tool the task switch adds, a pair no capture measured (GAPS settings-files); run with --live`,
    );
  }

  if (deferred.names.length > 0 && deferred.listing.length === 0) {
    throw new Error(
      `${refusedBy(denied)} and the rules beside it remove every deferred tool, a listing of its heading alone no capture shows (GAPS settings-files); run with --live`,
    );
  }
}

// The switches and efforts whose effect at this turn no capture measured refuse by file. Measured: the task
// switch's tools join the listing at an opening's user turn; the effort variable and its cap move a user turn's
// body and control; the tasks variable off changes nothing under a string whose listing names no Task tool.
// Unmeasured: the task switch on a later turn or a compaction, the variable or the cap on a compaction's request,
// and the tasks variable off under a listing that names the family.
function refuseSwitchesUnmeasured(
  settings: RequestSettings,
  later: boolean,
  turn: Turn,
  deferred: DeferredListing,
): void {
  if (settings.todoTools !== undefined && later) {
    throw new Error(
      `${refusedBy(settings.todoTools)}, unmeasured on a turn after the opening (whether the stored listing gains the tools) and on a compaction (GAPS settings-files); run with --live`,
    );
  }

  const effort = settings.effort ?? settings.cap;
  if (effort !== undefined && turn.type === "compact") {
    throw new Error(
      `${refusedBy(effort)}, unmeasured on a compaction's request (GAPS settings-files); run with --live`,
    );
  }

  const listedTasks = deferred.names.some((name) => TASK_TOOL_NAMES.includes(name));
  if (settings.tasksOff !== undefined && listedTasks) {
    throw new Error(
      `${refusedBy(settings.tasksOff)} under a profile whose listing names the Task tools, which the switch would replace in a way no capture measured (GAPS settings-files); run with --live`,
    );
  }
}

// The settings whose effect at this turn no capture measured refuse by file before anything is composed.
function refuseUnmeasured(
  settings: RequestSettings,
  situation: Situation,
  turn: Turn,
  deferred: DeferredListing,
): void {
  const later = situation !== "opening" || turn.type === "compact";
  refuseDenyUnmeasured(settings, later, deferred);
  refuseSwitchesUnmeasured(settings, later, turn, deferred);
}

// A withdrawal on the turn after the harness's own compaction is unmeasured (the captures of that turn all had the
// placement moved, a shape the derive refuses), so a listed name the placement lacks refuses there by name.
function refuseReopeningWithdrawal({ withdrawnTools, withdrawnAgents }: Announced): void {
  const gone = [...withdrawnTools, ...withdrawnAgents];
  if (gone.length === 0) return;

  throw new Error(
    `the session's rows list deferred tools or agent types this placement lacks (${gone.join(", ")}) on the turn after the harness's own compaction, where their withdrawal is unmeasured (GAPS listing-withdrawal); run with --live`,
  );
}

// The turn as the harness adds it: a user turn's text, and with it the reminders the situation calls for, the
// listings recomputed for the placement; a compaction on a session the harness opens attaches the turn's own pieces
// alone, the date and the auto-mode note where the model draws one (the e2e's written members), nothing on one it
// wrote.
function turnItemsOf(inputs: TurnInputs, prompts: number): TurnItems {
  const { turn, document, trajectory, exemplars, messages, placement, settings, pieces, deferred } =
    inputs;
  const situation = situationOf(trajectory);

  refuseUnmeasured(settings, situation, turn, deferred);

  if (turn.type === "compact") {
    // The turn's own pieces alone, so no placement file is read for a turn that sends none of them.
    const own =
      situation === "opening" ? pieces.filter((piece) => TURN_PIECE_KINDS.has(piece.kind)) : [];

    return {
      kind: "compaction",
      text: promptText(exemplars, prompts),
      attachments: rowsOn("system", asBlocks(own), SYSTEM_TURN_KIND),
    };
  }

  // The count is taken where the probe drew a task reminder, and where a settings file turns the task tools on. In
  // the second case the reminder fires with a text this profile never drew, so a due one is refused by that file.
  const text = taskReminderText(messages);
  const todo = settings.todoTools;
  const due =
    (text !== undefined || todo !== undefined) && taskReminderDue(trajectory, document.blobs);
  if (due && text === undefined && todo !== undefined) {
    throw new Error(
      `${refusedBy(todo)}, and the task reminder is due at this turn with a text the profile never drew (GAPS task-reminder); run with --live`,
    );
  }

  // With tasks on file the list follows the reminder's text (GAPS `task-list`).
  const task =
    due && text !== undefined ? `${text}${taskList(replayTasks(trajectory))}` : undefined;

  const agents = placementAgentListing(pieces, placement);
  const announced =
    situation === "opening"
      ? undefined
      : announcedOf(
          trajectory,
          inputs.model,
          deferred.listing,
          agents.types,
          attributionLinesOf(messages[0]),
        );
  if (situation === "reopening" && announced !== undefined) refuseReopeningWithdrawal(announced);

  return {
    kind: "user",
    text: turn.text,
    attachments: openingAttachments(situation, messages, pieces, placement, {
      task,
      listing: deferred.listing,
      agents,
      announced,
      resumed: resumedOf(trajectory, situation, placement, inputs.slots),
    }),
  };
}

// A character the first message lacks hashes as the pad, so a three-letter message has its suffix too (measured).
function billingSuffix(firstText: string, version: string): string {
  const picked = BILLING_CHARS.map((at) => firstText[at] ?? BILLING_PAD).join("");

  return createHash("sha256")
    .update(`${BILLING_SALT}${picked}${version}`)
    .digest("hex")
    .slice(0, BILLING_SUFFIX_LENGTH);
}

// The clone's header carries the probe's suffix; the derived request's follows its own first message.
function withBillingSuffix(
  system: JsonValue | undefined,
  firstText: string,
): JsonValue | undefined {
  const [header, ...rest] = Array.isArray(system) ? system : [];
  if (!isJsonObject(header) || typeof header.text !== "string") return system;

  const text = header.text.replace(
    BILLING_VERSION,
    (_match: string, key: string, version: string) =>
      `${key}${version}.${billingSuffix(firstText, version)};`,
  );

  return [{ ...header, text }, ...rest];
}

// The prompt block is the last system block (the billing header and the SDK preamble stand before it in the
// profile's bodies): the snapshot's text replaces it where the session has one, its cache mark kept.
function withPrompt(
  system: JsonValue | undefined,
  snapshot: Snapshot | undefined,
): JsonValue | undefined {
  const last = Array.isArray(system) ? system.at(-1) : undefined;
  if (snapshot === undefined || !Array.isArray(system) || !isJsonObject(last)) return system;

  return [...system.slice(0, -1), { ...last, text: snapshot.prompt }];
}

function isNamedTool(tool: JsonValue): tool is NamedTool {
  return isJsonObject(tool) && typeof tool.name === "string";
}

// The tool a ToolSearch result's part references, where it is one.
function referencedName(part: OutputContentPart): string | undefined {
  if (part.type !== "data" || part.data.type !== TOOL_REFERENCE) return undefined;

  return typeof part.data.tool_name === "string" ? part.data.tool_name : undefined;
}

// The names the session's ToolSearch results reference, each at its first reference block, the results in the
// order their rows stand in the file, as the messages carry them.
function referencedNames(steps: readonly Step[]): string[] {
  const parts = steps.flatMap((step) =>
    inRowOrder(resultPlanOf(step)).flatMap((action) => action.output ?? []),
  );
  const names = parts.flatMap((part) => {
    const name = referencedName(part);

    return name === undefined ? [] : [name];
  });

  return uniq(names);
}

// The definitions the session's `deferred_tools_record` rows carry by name, the first row's where two carry one
// (the harness sends those, `defer_loading` included; the rows list them in another order).
function recordedEntries(steps: readonly Step[]): Map<string, NamedTool> {
  const entries = new Map<string, NamedTool>();
  for (const record of attachmentsOf(steps, RECORD_KIND)) {
    const listed = Array.isArray(record.entries) ? record.entries : [];
    for (const entry of listed) {
      if (isNamedTool(entry) && !entries.has(entry.name)) entries.set(entry.name, entry);
    }
  }

  return entries;
}

// The tools the session loaded through ToolSearch, in the order of their first reference, each its record entry;
// a reference no row defines names a tool the run lacks, whose reference the result drops.
function loadedToolsOf(trajectory: TrajectoryWithSteps): NamedTool[] {
  const entries = recordedEntries(trajectory.steps);

  return referencedNames(trajectory.steps).flatMap((name) => {
    const entry = entries.get(name);

    return entry === undefined ? [] : [entry];
  });
}

// A response's reasoning parts go out as stored under the response row's own model string and not under another
// (GAPS `thinking-on-resume`). The row's model is the step's, else the trajectory's agent's, as the writer writes
// it (a document naming neither the writer refuses).
function withOwnThinking(trajectory: TrajectoryWithSteps, model: string): TrajectoryWithSteps {
  return {
    ...trajectory,
    steps: trajectory.steps.map((step) => {
      const own = step.model?.name ?? trajectory.trajectory.agent.model?.name;
      if (
        step.source !== "agent" ||
        own === undefined ||
        own === model ||
        step.content === undefined
      ) {
        return step;
      }

      return { ...step, content: step.content.filter((part) => part.type !== "reasoning") };
    }),
  };
}

// A loaded name's place among the own tools by name order: before the first own tool whose name sorts after it.
function placeByName(ownNames: readonly string[], name: string): number {
  const after = ownNames.findIndex((own) => own > name);

  return after === -1 ? ownNames.length : after;
}

// The tool list as the harness sends it on resume (measured in GAPS `tool-order`): the string's own tools in the
// string's order, a tool the snapshot row names beside them right after the own tool it followed in the row, a
// tool loaded through ToolSearch at its name's place among the own where the string's deferred listing holds it
// and before the placeholder otherwise, the deferred-tool placeholder before the last, every definition the row's
// or the record's but the placeholder's. A row lacking an own tool or naming the placeholder refuses, as does an
// own tool without a name, which the resume's tool list cannot place: each a shape the derive cannot compose.
function resumeTools(
  tools: JsonValue | undefined,
  snapshot: Snapshot | undefined,
  loaded: readonly NamedTool[],
  listed: ReadonlySet<string>,
): JsonValue | undefined {
  if (!Array.isArray(tools)) return tools;
  const ownDefinitions = new Map(
    tools.flatMap((tool) =>
      isNamedTool(tool) && tool.name !== DEFERRED_TOOL_PLACEHOLDER
        ? [[tool.name, tool] as const]
        : [],
    ),
  );
  const named = snapshot?.tools ?? ownDefinitions;
  const extra = loaded.filter((tool) => !named.has(tool.name));
  if (snapshot?.tools === undefined && extra.length === 0) return tools;

  if (!tools.every(isNamedTool)) {
    throw new Error(
      "the model string's own tools hold one without a name, which the resume's tool list cannot place; what the harness sends then is unmeasured (GAPS tool-order); run with --live",
    );
  }

  const placeholder = tools.find((tool) => tool.name === DEFERRED_TOOL_PLACEHOLDER);
  const ownNames = tools.flatMap((tool) =>
    tool.name === DEFERRED_TOOL_PLACEHOLDER ? [] : [tool.name],
  );
  const ownSet = new Set(ownNames);
  const missing = difference(ownNames, [...named.keys()]);
  if (missing.length > 0) {
    throw new Error(
      `the session's latest ${SNAPSHOT_KIND} row lacks ${missing.join(", ")} of the model string's own tools; such a row drew every tool inline, a list no profile holds (GAPS tool-order); run with --live`,
    );
  }
  if (named.has(DEFERRED_TOOL_PLACEHOLDER)) {
    throw new Error(
      `the session's latest ${SNAPSHOT_KIND} row names ${DEFERRED_TOOL_PLACEHOLDER}, which the harness adds itself; what it sends for such a row is unmeasured (GAPS tool-order); run with --live`,
    );
  }

  // The row's tools grouped under the own tool each follows in the row, that own tool leading its group; those
  // before any own tool under none.
  let preceding: string | undefined;
  const groups = Map.groupBy(named, ([name]) => {
    if (ownSet.has(name)) preceding = name;

    return preceding;
  });
  const definitions = (key: string | undefined): JsonObject[] =>
    (groups.get(key) ?? []).map(([, definition]) => definition);
  const ownGroups = ownNames.map(definitions);
  const after: JsonObject[] = [];
  for (const tool of extra) {
    if (listed.has(tool.name)) {
      // A placed name counts for the next, so two in one gap stand in name order, the registry's (measured one per
      // gap).
      const at = placeByName(ownNames, tool.name);
      ownGroups.splice(at, 0, [tool]);
      ownNames.splice(at, 0, tool.name);
    } else {
      after.push(tool);
    }
  }
  const ordered = [...definitions(undefined), ...ownGroups.flat()];
  if (placeholder === undefined) return [...ordered, ...after];

  return ordered.toSpliced(-1, 0, ...after, placeholder);
}

function withoutCache(block: Block): Block {
  const { cache_control: _cache, ...rest } = block;

  return rest;
}

// The harness marks the last block of the last message as the cache breakpoint before a compaction prompt is
// added, so the mark stays on the message before the one the prompt joined; the derive marks nothing earlier.
function withBreakpoint(messages: readonly ComposedMessage[], at: number): ComposedMessage[] {
  return messages.map((message, index) => {
    const blocks = message.content.map(withoutCache);
    const last = blocks.at(-1);
    if (index !== at || last === undefined) return { ...message, content: blocks };

    return { ...message, content: [...blocks.slice(0, -1), withCache(last)] };
  });
}

// The message the turn's own text stands in: its own, or the one the compaction prompt joined.
function turnMessageIndex(messages: readonly ComposedMessage[]): number {
  return messages.findLastIndex(
    (message) =>
      message.origin.from === "turn" ||
      message.blockOrigins.some((origin) => origin?.from === "turn"),
  );
}

/** A composed message as it goes out: with the per-turn control the harness puts on a system message where a turn's effort begins or changes, where its profile shows one. */
interface SentMessage extends ComposedMessage {
  readonly control?: JsonValue;
}

// The per-turn control as the profile's cloned body shows it on its own second message, where that one is a system
// message carrying the key as an object (`effort` inside, measured); none otherwise, and then the derive adds nothing.
function turnControlOf(body: JsonObject): JsonObject | undefined {
  const second = Array.isArray(body.messages) ? body.messages[1] : undefined;
  const control =
    isJsonObject(second) && second.role === SYSTEM_ROLE ? second[CONTROL_KEY] : undefined;

  return isJsonObject(control) ? control : undefined;
}

/** The `perTurnEffort` the written rows of each step would carry, one entry per step in trajectory order, the last row's where several, resolved once (a response's blocks are rendered to plan its rows); none for a step that writes no response row. */
type StepEfforts = readonly (string | undefined)[];

// The effort of every step's written rows, read off the writer's own plan once, as the launcher reads the file.
function stepEffortsOf(main: TrajectoryWithSteps, profile: Profile, blobs: Blobs): StepEfforts {
  return main.steps.map((step) => lastPerTurnEffort(responseRowTemplates(step, profile, blobs)));
}

// A response's stored `perTurnEffort`, off the rows the step the message renders would be written with: the field
// the harness reads a turn's effort back from (hand-authored sessions at xhigh under the fence's high drew it at the
// first system message; a session with the field only on the request index drew nothing); none for a response the
// derive puts in or rows without it.
function storedEffort(
  main: TrajectoryWithSteps,
  origin: Origin,
  efforts: StepEfforts,
): string | undefined {
  if (!("step" in origin)) return undefined;

  return efforts[origin.step - stepIdAt(main, 0)];
}

// The effort of the turn the user message at `at` opens: its response's stored one, where a stored response is the
// next message past a system message, else `fallback`: the session's own setting (the new turn's, and a turn whose
// rows carry none), the profile's where the session has none.
function turnEffortAt(
  messages: readonly ComposedMessage[],
  at: number,
  main: TrajectoryWithSteps,
  efforts: StepEfforts,
  fallback: JsonValue | undefined,
): JsonValue | undefined {
  let next = at + 1;
  while (messages[next]?.role === SYSTEM_ROLE) next += 1;
  const response = messages[next];
  const stored =
    response?.role === "assistant" ? storedEffort(main, response.origin, efforts) : undefined;

  return stored ?? fallback;
}

function controlMessage(control: JsonObject): SentMessage {
  return {
    role: SYSTEM_ROLE,
    content: [],
    control,
    origin: injected(CONTROL_KIND),
    blockOrigins: [],
  };
}

// The harness puts the control, the profile's with the turn's effort, on the system message right after the first
// message and after any later user message whose turn's effort differs from the turn's before; where none follows
// (a history verbatim wrote, the summary after the harness's own compaction, a prompt a response follows at once) a
// system message with no content stands there to carry it, which neither body the profile keeps shows and every
// live check did. The breakpoint is placed before, so it never lands on a message with no blocks.
function withTurnControls(
  messages: readonly ComposedMessage[],
  control: JsonObject | undefined,
  main: TrajectoryWithSteps,
  efforts: StepEfforts,
  fallback: JsonValue | undefined,
): readonly SentMessage[] {
  if (control === undefined) return messages;

  const sent: SentMessage[] = [];
  let placed = false;
  let previous: JsonValue | undefined;
  let pending: JsonObject | undefined;
  for (const [at, message] of messages.entries()) {
    if (pending !== undefined && message.role === SYSTEM_ROLE) {
      sent.push({ ...message, control: pending });
      pending = undefined;
      continue;
    }
    if (pending !== undefined) {
      sent.push(controlMessage(pending));
      pending = undefined;
    }

    sent.push(message);
    if (message.role !== "user") continue;

    const effort = turnEffortAt(messages, at, main, efforts, fallback);
    if (placed && effort === previous) continue;

    placed = true;
    previous = effort;
    pending = { ...control, ...(effort === undefined ? {} : { effort }) };
  }
  if (pending !== undefined) sent.push(controlMessage(pending));

  return sent;
}

// A user or system message of one plain text block goes out as a string; a block that carries anything else (a
// cache mark, a citation) and every response keep the list form, as every request of the probe showed; the
// per-turn control goes out as the message's own key.
function asSent(message: SentMessage): JsonObject {
  const [block] = message.content;
  const plain =
    message.role !== "assistant" &&
    message.content.length === 1 &&
    block?.type === TEXT &&
    typeof block.text === "string" &&
    Object.keys(block).length === 2;

  return wire({
    role: message.role,
    content: plain ? (block.text as string) : (message.content as unknown as JsonObject[]),
    [CONTROL_KEY]: message.control,
  });
}

// The composed messages with the turn's breakpoint: on the last message, or before the compaction prompt's.
function withTurnBreakpoint(composed: readonly ComposedMessage[], turn: Turn): ComposedMessage[] {
  const at = turn.type === "compact" ? turnMessageIndex(composed) - 1 : composed.length - 1;

  return withBreakpoint(composed, at);
}

// The origins the composed messages name, in the shape the parsed request takes them back in: every system block
// is the profile's prompt (its header included) but the prompt block a snapshot stood in, each message its own,
// each block with one of its own by index.
function composedOrigins(
  messages: readonly ComposedMessage[],
  system: number,
  snapshot: boolean,
): Parameters<typeof withOrigins>[1] {
  const blocks = Array.from({ length: system }, (): SystemOrigin => ({ from: "prompt" }));

  return {
    system: snapshot && system > 0 ? [...blocks.slice(0, -1), injected(SNAPSHOT_KIND)] : blocks,
    messages: messages.map((message) => message.origin),
    parts: messages.flatMap((message, at) =>
      message.blockOrigins.flatMap((origin, part): PartOrigin[] =>
        origin === undefined ? [] : [{ message: at, part, origin }],
      ),
    ),
  };
}

function deviceId(placement: Placement): string {
  const { root, path } = configFileOf(placement);
  const parsed = jsonFileOf(join(placement[root], path));

  return typeof parsed?.userID === "string" ? parsed.userID : "";
}

// The tools as the harness sends them under the settings: a bare deny rule's tool gone (measured on an inline
// tool), and the Agent tool's `effort` parameter gone under the effort variable (every capture with the variable set
// lacked it, every one without had it; nothing else in the tools moved).
function toolsOf(tools: JsonValue | undefined, settings: RequestSettings): JsonValue | undefined {
  if (!Array.isArray(tools)) return tools;

  return tools.flatMap((tool) => {
    if (!isJsonObject(tool)) return [tool];
    if (typeof tool.name === "string" && settings.denied.names.has(tool.name)) return [];
    if (
      settings.effort === undefined ||
      tool.name !== AGENT_TOOL ||
      !isJsonObject(tool.input_schema)
    ) {
      return [tool];
    }

    const { [EFFORT_PARAMETER]: _effort, ...properties } = isJsonObject(
      tool.input_schema.properties,
    )
      ? tool.input_schema.properties
      : {};

    return [{ ...tool, input_schema: { ...tool.input_schema, properties } }];
  });
}

// The effort of the new turn: the settings' variable over the session's own (rows at xhigh beside a `low` variable
// drew low on the body and the new turn, xhigh on the first turn's own control), the body's own where neither names
// one; `maxEffortLevel` caps it, the default included (a cap of low alone drew low), and a stored turn above the
// cap is refused, its control under a cap being unmeasured, as is `max`, the level no capture sent as given.
function effectiveEffort(
  settings: RequestSettings,
  efforts: StepEfforts,
  session: string | undefined,
  body: JsonObject,
  control: JsonObject | undefined,
): TurnEffort {
  const requested = settings.effort?.value ?? session;
  const { cap } = settings;
  if (cap === undefined) {
    if (settings.effort !== undefined && isMaxEffort(settings.effort.value)) {
      throw new Error(
        `${refusedBy(settings.effort)} to ${settings.effort.value}, the level no capture sent as given (GAPS settings-files); run with --live`,
      );
    }

    return { body: requested, fallback: requested ?? control?.effort };
  }

  const above = efforts.find((stored) => stored !== undefined && exceedsCap(stored, cap));
  if (above !== undefined) {
    throw new Error(
      `${refusedBy(cap)} to ${cap.value} under a stored turn at ${above}, whose control under a cap is unmeasured (GAPS settings-files); run with --live`,
    );
  }

  const own = isJsonObject(body[CONTROL_KEY]) ? body[CONTROL_KEY].effort : undefined;
  const bodyEffort = requested ?? (typeof own === "string" ? own : undefined);
  const fallback = requested ?? (typeof control?.effort === "string" ? control.effort : undefined);

  return {
    body: bodyEffort === undefined ? undefined : cappedEffort(bodyEffort, cap),
    fallback: fallback === undefined ? undefined : cappedEffort(fallback, cap),
  };
}

// The tools the harness has under the string and the settings, which a stored tool reference is held to (GAPS
// `tool-reference-result`): the body's own as they go out, the deferred-tool placeholder among them being no
// tool, and the deferred listing as the settings leave it.
function toolSetOf(tools: JsonValue | undefined, deferred: DeferredListing): ReadonlySet<string> {
  const inline = Array.isArray(tools)
    ? tools.flatMap((tool) =>
        isJsonObject(tool) &&
        typeof tool.name === "string" &&
        tool.name !== DEFERRED_TOOL_PLACEHOLDER
          ? [tool.name]
          : [],
      )
    : [];

  return new Set([...inline, ...deferred.listing]);
}

function metadataOf(values: Values, sessionId: string): JsonObject {
  return {
    user_id: JSON.stringify({
      device_id: deviceId(values.placement),
      account_uuid: "",
      session_id: sessionId,
      cc_entrypoint: values.entrypoint,
    }),
  };
}

/** Where the harness prints a slot: the value as it is, and the workspace besides as its projects/ folder slug, which the memory directory the system prompt names carries. */
export function slotSite(name: SlotName, value: string): SlotSites {
  const own = { before: "", text: value };
  if (name !== "cwd") return [own];

  return [own, { before: `${PROJECTS_DIR}/`, text: projectSlug(resolve(value)), form: "slug" }];
}

/**
 * What the harness reads under the homes for a request: the config directory's skills, agents, rules, memory file
 * for the workspace (laid under the slug of the workspace it is laid for), user-level CLAUDE.md, and user settings
 * file, and the config file where the layout keeps it.
 */
export function placementPaths(placement: Placement): readonly HomePath[] {
  return [
    { root: "home", path: CONFIG_SKILLS_DIR },
    { root: "home", path: CONFIG_AGENTS_DIR },
    { root: "home", path: USER_RULES_DIR },
    {
      root: "home",
      path: memoryPath(placement.workspace),
      at: (other) => memoryPath(other.workspace),
    },
    { root: "home", path: USER_FILE },
    { root: "home", path: SETTINGS_FILE },
    configFileOf(placement),
  ];
}

/** A result row's answer for a call as the written file holds it: the block, the row's line, and whether the chain the reader takes leaves the row out. */
interface WrittenAnswer {
  readonly block: Block;
  readonly line: number;
  readonly dead: boolean;
}

// Whether two result blocks answer alike as the harness reads them: the same content as spelled (one omitted is
// not an empty list) and the same error flag.
function answersAlike(a: Block, b: Block): boolean {
  return isDeepStrictEqual(a.content, b.content) && (a.is_error === true) === (b.is_error === true);
}

/** What the written file says of its calls: the calls the chain's rows make, the first answer in the file per call, and the first answer on the chain per call. */
interface WrittenAnswers {
  readonly calls: ReadonlySet<string>;
  readonly first: ReadonlyMap<string, WrittenAnswer>;
  readonly own: ReadonlyMap<string, WrittenAnswer>;
}

// The answers a written row holds, by the call each names: a result row's head run of results.
function answersOf(row: Row, line: number, dead: boolean): (readonly [string, WrittenAnswer])[] {
  if (row.type !== "user") return [];

  return headResultsOf(row.message.content).flatMap((block) =>
    typeof block.tool_use_id === "string"
      ? [[block.tool_use_id, { block, line, dead }] as const]
      : [],
  );
}

// The written file's calls and answers, read off the rows the writer emits as the launcher reads them, the chain
// the reader takes told apart by the reader's own rule.
function writtenAnswers(rows: readonly StoreRow[]): WrittenAnswers {
  const lines = rows.map((row, index) => ({ row: row as Row, line: index + 1 }));
  const dead = deadLines(lines);
  const calls = new Set<string>();
  const first = new Map<string, WrittenAnswer>();
  const own = new Map<string, WrittenAnswer>();
  for (const { row, line } of lines) {
    if (!dead.has(line)) for (const id of callIdsOf(row)) calls.add(id);

    for (const [id, answer] of answersOf(row, line, dead.has(line))) {
      if (!first.has(id)) first.set(id, answer);
      if (!answer.dead && !own.has(id)) own.set(id, answer);
    }
  }

  return { calls, first, own };
}

// Why the derive refuses the trajectory, or nothing: on resume the harness answers each call on the chain with
// the first result row in the written file for it (GAPS forked-chain), so a call whose first row the reader's
// chain leaves out, answering otherwise than the chain's own row, would be answered otherwise than the request
// composed here says.
function answeredOffChain(rows: readonly StoreRow[]): string | undefined {
  const { calls, first, own } = writtenAnswers(rows);
  for (const id of calls) {
    const sent = first.get(id);
    const read = own.get(id);
    if (sent === undefined || read === undefined || !sent.dead) continue;
    if (answersAlike(sent.block, read.block)) continue;

    return `the harness answers call ${id} on resume with the first result row in the file for it (line ${sent.line}), which the chain leaves out and which says otherwise than the chain's own at line ${read.line} (GAPS forked-chain); run with --live`;
  }

  return undefined;
}

/**
 * The request the harness would send next for `document`, at `turn`, placed in `placement`. `profile` arrives with
 * its slots filled by the profile module and was built under the model string the request names, so its turn body
 * carries the `model` the harness sends for that string, the layout the derive composes in, and the per-turn
 * control; `slots` holds the run's values, which a resume compares the session's rows against; an image's bytes
 * come from the document's blobs.
 *
 * @throws {Error} no main trajectory, a compaction request with no prompt, an image naming a blob the document lacks,
 *   rows recording auto mode, a snapshot row refused by name, a withdrawal with no listing to place it in or on the
 *   turn after the harness's own compaction, or a settings file out of shape or unmeasured
 */
export function deriveRequest(
  document: SessionDocument,
  profile: Profile,
  turn: Turn,
  placement: Placement,
  slots: SlotValues,
): Request {
  const main = rootTrajectory(document.trajectory);
  if (recordsAutoMode(main)) {
    throw new Error(
      "the session ran in auto mode, whose requests carry the server review's safeguards context while that review is on, which the derive cannot reproduce (GAPS auto-mode-request); run with --live",
    );
  }

  const written = mainFileRows(document, profile, placement);
  const superseded = answeredOffChain(written);
  if (superseded !== undefined) throw new Error(superseded);

  const settings = requestSettings(placement);
  if (settings.betasOff !== undefined) {
    throw new Error(
      `${refusedBy(settings.betasOff)}, which loads the deferred tools' schemas the profile does not keep (GAPS settings-files); run with --live`,
    );
  }

  const snapshot = snapshotOf(main);
  const exemplars = profile.request;
  const body =
    turn.type === "compact" && exemplars.compact !== null ? exemplars.compact : exemplars.turn;
  const model = String(body.model ?? profile.model);
  const values: Values = {
    placement,
    entrypoint: entrypointOf(main, entrypointOfBody(body) ?? ""),
  };
  const turnMessages = messagesOf(exemplars.turn);
  const layout: Layout = layoutOf(turnMessages);
  // The probe's turn body is read once here for every reader: the opening's pieces under its layout, and the
  // deferred listing as the settings leave it.
  const pieces = openingPieces(turnMessages, layout);
  const deferred = deferredListingOf(pieces, settings);
  const inputs: TurnInputs = {
    turn,
    model,
    document,
    trajectory: main,
    exemplars,
    messages: turnMessages,
    layout,
    pieces,
    deferred,
    placement,
    slots,
    settings,
  };
  const control = turnControlOf(body);
  const efforts = stepEffortsOf(main, profile, document.blobs);
  const effort = effectiveEffort(settings, efforts, lastPerTurnEffort(written), body, control);
  // The body's own control follows the new turn's effort (a session at xhigh under the fence's high drew xhigh
  // there); the clone's stands where neither the session nor a settings file names one.
  const own: JsonObject =
    isJsonObject(body[CONTROL_KEY]) && effort.body !== undefined
      ? { [CONTROL_KEY]: { ...body[CONTROL_KEY], effort: effort.body } }
      : {};
  const shaped: JsonObject = { ...body, ...own };
  const tools = toolsOf(
    resumeTools(shaped.tools, snapshot, loadedToolsOf(main), new Set(deferred.names)),
    settings,
  );
  const available = toolSetOf(tools, deferred);
  const composition = composeMessages(
    withOwnThinking(main, model),
    document.blobs,
    layout,
    available,
    (history) => turnItemsOf(inputs, history.prompts),
  );
  const messages = withTurnControls(
    withTurnBreakpoint(composition.messages, turn),
    control,
    main,
    efforts,
    effort.fallback,
  );
  const system = withPrompt(withBillingSuffix(shaped.system, composition.firstText), snapshot);
  const wire: JsonObject = {
    ...shaped,
    ...(system === undefined ? {} : { system }),
    ...(tools === undefined ? {} : { tools }),
    model,
    metadata: metadataOf(values, sessionIdOf(main.trajectory_id)),
    messages: messages.map(asSent),
  };
  const parsed = anthropic.parse(wire, profile.harness);

  return withOrigins(
    parsed,
    composedOrigins(messages, parsed.system?.length ?? 0, snapshot !== undefined),
  );
}
