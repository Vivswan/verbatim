// The request Claude Code would send at the next turn, built the way the harness builds it: the probe's own live
// request cloned from the profile the profile module handed over filled, its conversation replaced by the one the
// steps compose with the turn, the file-quoting reminders regenerated from the placement, the billing header's
// suffix recomputed for the conversation's first message, the messages sent in the forms the harness gives
// them, and the HTTP head (the query, the headers with their betas) as the probe sent it under the string. The
// profile was built under the model string the request names, so what it shows is what that model
// draws: where the context pieces go (a system turn, bare or each piece in a reminder, or wrapped blocks of the user message), whether a token
// budget reminder rides with every turn, whether the task reminder fires, whether an auto-mode note goes out with
// the date and in which wording, and whether a per-turn control rides on a system message, its value the session's
// own where its rows carry one; the derive reads each off the profile's own body and copies no table of models. A
// session the harness wrote carries its prompt, and from its second snapshot row its tools, in its latest
// prompt_snapshot row since its last compaction, which a resume replays whatever the model string, its MCP tools
// riding where the config file names their server and dropped where it does not; a later turn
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
import { resolve } from "node:path";
import { difference, partition, sortBy, union, uniq, uniqBy } from "es-toolkit";
import { rootTrajectory } from "../../../atif/document/model.ts";
import type {
  OutputContentPart,
  Step,
  TrajectoryWithSteps,
} from "../../../atif/document/records.ts";
import type {
  LiveRequest,
  LiveRequests,
  Profile,
  SlotName,
  SlotSites,
  SlotValues,
} from "../../../profile/store/records.ts";
import { anthropic } from "../../../request/anthropic.ts";
import {
  type Head,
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
  SETTINGS_FILE,
  type StoreRow,
  SYNTHETIC_KIND,
} from "../harness/records.ts";
import { projectSlug, sessionIdOf } from "../session/locate.ts";
import { mainFileRows } from "../session/write.ts";
import { responseBlocks } from "../store/parts.ts";
import {
  recordOf,
  recordOfAction,
  resultBlocksOf,
  resultPlanOf,
  rowKindOf,
} from "../store/retained.ts";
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
  withDirectories,
} from "./blocks.ts";
import {
  cappedEffort,
  exceedsCap,
  isMaxEffort,
  isMcpName,
  type McpServers,
  type McpToolServer,
  mcpToolServerOf,
  type RequestSettings,
  refusedBy,
  requestSettings,
} from "./settings.ts";
import { CONFIG_SKILLS_DIR, withSkillListing } from "./skills.ts";
import {
  attachmentOf,
  bodyMessages,
  CONTROL_KEY,
  type ComposedMessage,
  composeMessages,
  inRowOrder,
  isPersonsTurn,
  type Layout,
  layoutOf,
  type StepEfforts,
  SYSTEM_ROLE,
  type TurnAttachment,
  type TurnControls,
  type TurnItems,
  turnControlOf,
  type WireMessage,
} from "./wire.ts";

const EPHEMERAL = { type: "ephemeral" };
const TEXT = "text";
const INSTRUCTIONS_OPENING = "<system-reminder>\nCodebase and user instructions are shown below.";
const MEMORY_OPENING = "<system-reminder>\nAuto-memory is shown below.";

// The kinds of the blocks the derive puts in: the two reminders it regenerates, by the attachment kind the reader
// gives their rows, any other reminder cloned from the probe's opening, the system-side pieces, the two the
// harness adds by the model (the token budget, the task reminder), by their attachment kinds, and the prompt block
// a resume replays from the session's snapshot row, by that row's attachment kind.
const INSTRUCTIONS_KIND = "instructions";
const MEMORY_KIND = "memory";
const REMINDER_KIND = "reminder";
const SYSTEM_TURN_KIND = "system-turn";
const BUDGET_KIND = "total_tokens_reminder";
const TASK_KIND = "task_reminder";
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

// The header the harness names the session in on every call (measured on 2.1.353 under every string built): the
// derive puts the session's own id there, as it does in the billing metadata, where the probe's head carries it.
const SESSION_HEADER = "x-claude-code-session-id";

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
// The text before each slot where the model piece, the environment piece, the date piece, and the budget piece
// print it, so a word of the prose that spells a value (the Bash tool's description names bash) stays a word. The
// model piece has two sentences: `You are powered by the model named <name>. The exact model ID is <id>.` for a
// model the harness has a name for, `You are powered by the model <id>.` for any other (measured under the probe
// name); the second is read with its period, so the word `named` of the first is never an id.
const MODEL_NAME_LABEL = `${PIECE_OPENINGS.model[0]} named `;
const MODEL_ID_LABEL = "The exact model ID is ";
const MODEL_SENTENCE_LABEL = `${PIECE_OPENINGS.model[0]} `;
const SENTENCE_FORM = "sentence";
const SLOT_LABELS: Partial<Record<SlotName, string>> = {
  date: `${PIECE_OPENINGS.date[0]} `,
  os: "Platform: ",
  "os-version": "OS Version: ",
  shell: "Shell: ",
  git: "Is a git repository: ",
  "token-budget": PIECE_OPENINGS.budget[0],
};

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
// code-unit order, the agent types as entries, each closed by the ambient note after a blank line. An MCP name
// among the gone tools takes the heading without `in this session` (fable, GAPS `mcp-row-tool`).
const WITHDRAWN_TOOLS_HEADING =
  "The following deferred tools are no longer available in this session. Do not search for them \u2014 ToolSearch will return no match:";
const WITHDRAWN_MCP_TOOLS_HEADING =
  "The following deferred tools are no longer available. Do not search for them \u2014 ToolSearch will return no match:";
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

/** What the latest prompt_snapshot row replays on resume (`mcpToolsOf` parts the MCP tools off). */
interface Snapshot {
  /** The prompt block's text. */
  readonly prompt: string;

  /** The tool definitions by name where the row carries them, its MCP tools apart. */
  readonly tools: ReadonlyMap<string, NamedTool> | undefined;

  /** The row's MCP tools whose server the config file names, in code-unit name order. */
  readonly mcp: readonly NamedTool[];

  /** The servers of the kept MCP tools, each in the form its tools carry. */
  readonly servers: ReadonlySet<string>;

  /** The names of the row's MCP tools whose server the file does not name, which the resume drops. */
  readonly dropped: ReadonlySet<string>;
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

  /** The launch's additional working directories, which the environment piece lists wherever it goes out. */
  readonly directories: readonly string[];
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

function isNamedTool(tool: JsonValue): tool is NamedTool {
  return isJsonObject(tool) && typeof tool.name === "string";
}

// A snapshot row's tool: its wire definition under `schema`, which is what the harness replays (a marked inner
// description and an added schema property came back; the outer `description` did not). A definition without its
// `input_schema` would render as a tool with no parameters, so it is none.
function snapshotToolOf(tool: JsonValue): NamedTool | undefined {
  const schema = isJsonObject(tool) ? tool.schema : undefined;
  if (schema === undefined || !isNamedTool(schema) || !isJsonObject(schema.input_schema)) {
    return undefined;
  }

  return schema;
}

function refuseSnapshotShape(what: string): never {
  throw new Error(
    `the session's latest ${SNAPSHOT_KIND} row carries ${what}, so it does not read as one; what the harness sends for such a row is unmeasured (GAPS prompt-snapshot); run with --live`,
  );
}

/** A snapshot row's tools parted: the MCP tools the resume keeps with their servers, the names of those it drops, and every other tool by name. */
type PartedTools = Pick<Snapshot, "mcp" | "servers" | "dropped" | "tools"> & {
  readonly tools: ReadonlyMap<string, NamedTool>;
};

/** An MCP name's server where a request can follow it: a configured server, or none (a well-formed name no configured server prefixes). */
type FollowedServer = Extract<McpToolServer, { readonly kind: "server" | "unserved" }>;

// The server an MCP name in `where` (a snapshot row, a deferred-tool row) belongs to, or none for a well-formed
// name no configured server prefixes; a plugin's server, a name with no server and tool parts, and a name two
// configured servers prefix are unmeasured and refuse.
function resolvedServer(name: string, servers: McpServers, where: string): FollowedServer {
  const resolved = mcpToolServerOf(name, servers);
  const refusal = (what: string): never => {
    throw new Error(
      `${where} names ${name}, ${what}, which no capture measured (GAPS mcp-row-tool); run with --live`,
    );
  };
  switch (resolved.kind) {
    case "malformed":
      return refusal("an MCP name with no server and tool parts");
    case "plugin":
      return refusal("a tool of a plugin's MCP server");
    case "ambiguous":
      return refusal(
        `an MCP name the configured servers ${resolved.keys.join(" and ")} both prefix, ambiguous`,
      );
    default:
      return resolved;
  }
}

// A snapshot row's MCP tools, by their names (GAPS `mcp-row-tool`, fenced resumes with a stdio server under fable
// and sonnet-5-5): one whose server the config file names rides as the row defines it, the kept ones in code-unit
// name order whatever the row's or the server's (alpha before zeta over a server offering zeta first); one whose
// server it does not name is dropped, as the fence with no server dropped every one.
function mcpToolsOf(definitions: readonly NamedTool[], servers: McpServers): PartedTools {
  const kept: NamedTool[] = [];
  const served = new Set<string>();
  const dropped = new Set<string>();
  const tools = new Map<string, NamedTool>();
  for (const definition of definitions) {
    const { name } = definition;
    if (!isMcpName(name)) {
      tools.set(name, definition);
      continue;
    }

    const resolved = resolvedServer(name, servers, `the session's latest ${SNAPSHOT_KIND} row`);
    if (resolved.kind === "server") {
      kept.push(definition);
      served.add(resolved.server);
    } else {
      dropped.add(name);
    }
  }

  return { mcp: sortBy(kept, ["name"]), servers: served, dropped, tools };
}

// What the harness replays on resume from the latest prompt_snapshot row since its last compaction, under the
// session's model string and under another, on a user turn and a compaction alike (GAPS `prompt-snapshot`): the
// row's sections joined by a blank line as the prompt block, and its `tools`, where the row carries them, as the
// tool definitions. None for a session without such a row (one verbatim wrote, or the turn after the harness's
// own compaction), whose prompt and tools the harness builds afresh, as the profile's.
// A row whose sections are not strings, or whose tools carry no whole definition, is refused: the binary carries
// a refusal for a row that does not read as one, and what it sends then is unmeasured. The row's MCP tools are
// parted off by `servers`, the config file's.
function snapshotOf(trajectory: TrajectoryWithSteps, servers: McpServers): Snapshot | undefined {
  const latest = attachmentsOf(sinceCompaction(trajectory.steps), SNAPSHOT_KIND).at(-1);
  if (latest === undefined) return undefined;

  const sections = latest.systemPrompt;
  if (
    !Array.isArray(sections) ||
    !sections.every((section): section is string => typeof section === "string")
  ) {
    refuseSnapshotShape("no systemPrompt list of strings");
  }

  const prompt = sections.join(SECTION_SEPARATOR);
  const { tools } = latest;
  if (tools === undefined) {
    return { prompt, tools: undefined, mcp: [], servers: new Set(), dropped: new Set() };
  }

  const definitions = Array.isArray(tools) ? tools.map(snapshotToolOf) : [];
  const named = definitions.filter(
    (definition): definition is NamedTool => definition !== undefined,
  );
  if (!Array.isArray(tools) || named.length !== definitions.length) {
    refuseSnapshotShape(
      "tools without a whole definition under schema (a name and an input_schema)",
    );
  }

  return { prompt, ...mcpToolsOf(named, servers) };
}

// A row's MCP tool the resume drops that the session also loaded through ToolSearch refuses by name, whether the
// record's definition rides being unmeasured; judged before the tool list is composed.
function refuseDroppedLoaded(snapshot: Snapshot | undefined, loaded: readonly NamedTool[]): void {
  const returned = loaded.filter((tool) => snapshot?.dropped.has(tool.name) === true);
  if (returned.length === 0) return;

  throw new Error(
    [
      `the session's latest ${SNAPSHOT_KIND} row names ${returned.map((tool) => tool.name).join(", ")} of an MCP server`,
      "the config file does not name, which the session also loaded through ToolSearch;",
      "whether the record's definition rides is unmeasured (GAPS mcp-row-tool); run with --live",
    ].join(" "),
  );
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

// A server the config file names with none of its tools in the latest snapshot row or in the deferred listing the
// delta rows leave refuses by file: what the harness sends for them follows a handshake no derivation performs
// (its tools the rows lack joined the turn's deferred listing in every capture, GAPS `mcp-row-tool`).
function refuseUnseenServers(
  servers: McpServers,
  snapshot: Snapshot | undefined,
  trajectory: TrajectoryWithSteps,
): void {
  if (servers.names.size === 0) return;

  const deltas = attachmentsOf(trajectory.steps, DEFERRED_DELTA_KIND);
  const listed = [...listedNames(deltas, "addedNames", "removedNames")]
    .filter(isMcpName)
    .map((name) => resolvedServer(name, servers, "the session's deferred-tool rows list"))
    .flatMap((resolved) => (resolved.kind === "server" ? [resolved.server] : []));
  const carried = [...(snapshot?.servers ?? []), ...listed];
  const unseen = difference([...servers.names.keys()], carried);
  if (unseen.length === 0) return;

  const keys = unseen.map((form) => servers.names.get(form) ?? form).join(", ");
  throw new Error(
    [
      `${servers.file} names the MCP server ${keys}, none of whose tools the latest ${SNAPSHOT_KIND} row carries`,
      "or the deferred listing lists; what the harness sends for them follows a handshake no derivation performs",
      "(GAPS mcp-row-tool); run with --live",
    ].join(" "),
  );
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

// The listed deferred tools the placement lacks, as the harness withdraws them (GAPS `listing-withdrawal`,
// `mcp-row-tool`): a name whose MCP server the config file names stays, the server taken to offer it; the MCP
// names lead, each group in code-unit order (fenced captures under fable with one, two and four names).
function withdrawnToolsOf(gone: readonly string[], servers: McpServers): string[] {
  const withdrawn = gone.filter(
    (name) =>
      !isMcpName(name) ||
      resolvedServer(name, servers, "the session's deferred-tool rows list").kind === "unserved",
  );
  const [mcp, builtIn] = partition(withdrawn, isMcpName);

  return [...mcp.sort(), ...builtIn.sort()];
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
  servers: McpServers,
): Announced {
  const rows = trajectory.steps.flatMap((step) => {
    const attachment = attachmentOf(step);

    return attachment === undefined ? [] : [attachment];
  });
  const ofKind = (kind: string): JsonObject[] => rows.filter((row) => row.type === kind);
  const agentDeltas = ofKind(AGENT_DELTA_KIND);
  const listedTools = listedNames(ofKind(DEFERRED_DELTA_KIND), "addedNames", "removedNames");
  const listedTypes = listedNames(agentDeltas, "addedTypes", "removedTypes");
  const withdrawnTools = withdrawnToolsOf(difference([...listedTools], listing), servers);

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
  directories: readonly string[],
): Resumed {
  if (situation === "opening") return NOTHING_RESUMED;

  const { steps } = trajectory;
  const snapshot = attachmentsOf(steps, ENVIRONMENT_ROW_KIND).at(-1)?.snapshot;
  const environment = isJsonObject(snapshot)
    ? environmentChange(snapshot, placement.workspace, slots, directories)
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
// environment piece again (`piece`, the profile's filled, formatted here alone where it goes out) as a context
// piece; the re-read notice and the memory reminder sent again as one user-side row, as the opening's files go;
// the date line as a system row.
function resumedRows(resumed: Resumed, piece: () => readonly SystemPiece[]): ResumedRows {
  const { environment, date, instructions } = resumed;
  let environmentRows: TurnAttachment[] = [];
  if (environment?.kind === "whole") {
    environmentRows = rowsOn("system", asBlocks(piece()), SYSTEM_TURN_KIND);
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
    const heading = withdrawnTools.some(isMcpName)
      ? WITHDRAWN_MCP_TOOLS_HEADING
      : WITHDRAWN_TOOLS_HEADING;
    withdrawals.deferred = {
      what: "deferred tools",
      names: withdrawnTools,
      text: withdrawalText(heading, withdrawnTools),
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
// place and refuses. The environment piece lists the launch's additional working directories (GAPS `settings-files`).
function contextPieces(
  pieces: readonly SystemPiece[],
  placement: Placement,
  { listing, agents, announced, directories }: TurnPieces,
): SystemPiece[] {
  const listed = (piece: SystemPiece, names: readonly string[]): SystemPiece => {
    if (piece.kind === "deferred") return withListedTools(piece, names);
    if (piece.kind === "skills") return { ...piece, text: withSkillListing(piece.text, placement) };
    if (piece.kind === "agents") return { ...piece, text: agents.text };
    if (piece.kind === "environment") {
      return { ...piece, text: withDirectories(piece.text, directories) };
    }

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
// environment piece again with the launch's directories, first of all; the re-read notice and the memory reminder
// sent again where the files would go; the date line where the date goes.
function openingAttachments(
  situation: Situation,
  messages: readonly WireMessage[],
  pieces: readonly SystemPiece[],
  placement: Placement,
  turnPieces: TurnPieces,
): TurnAttachment[] {
  const { task, announced, resumed, directories } = turnPieces;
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
  const changed = resumedRows(resumed, () =>
    ofKind("environment").map((piece) => ({
      ...piece,
      text: withDirectories(piece.text, directories),
    })),
  );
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
  const last = bodyMessages(exemplars.compact?.body ?? {}).at(-1);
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
          settings.mcpServers,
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
      resumed: resumedOf(trajectory, situation, placement, inputs.slots, settings.directories),
      directories: settings.directories,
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
// string's order, a tool the snapshot row names beside them right after the own tool it followed in the row, the
// row's MCP tools the resume keeps after those (GAPS `mcp-row-tool`), a tool loaded through ToolSearch at its
// name's place among the own where the string's deferred listing holds it and before the placeholder otherwise,
// the deferred-tool placeholder before the last, every definition the row's or the record's but the placeholder's.
// A row lacking an own tool or naming the placeholder refuses, as does an own tool without a name, which the
// resume's tool list cannot place: each a shape the derive cannot compose; so does a kept MCP tool beside a loaded
// tool the listing lacks, whose order no capture shows. A row's tool the session also loaded through ToolSearch
// goes as the row has it, a kept MCP tool included (`refuseDroppedLoaded` judged a dropped one).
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
  const mcp = snapshot?.mcp ?? [];
  const kept = new Set(mcp.map((tool) => tool.name));
  const extra = loaded.filter((tool) => !named.has(tool.name) && !kept.has(tool.name));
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
  if (mcp.length > 0 && after.length > 0) {
    const keptNames = mcp.map((tool) => tool.name).join(", ");
    const loadedNames = after.map((tool) => tool.name).join(", ");
    throw new Error(
      [
        `the session's latest ${SNAPSHOT_KIND} row names MCP tools of a named server (${keptNames})`,
        `and the session loaded ${loadedNames} through ToolSearch outside the string's listing;`,
        "the order between the two is unmeasured (GAPS mcp-row-tool); run with --live",
      ].join(" "),
    );
  }
  const ordered = [...definitions(undefined), ...ownGroups.flat(), ...mcp];
  if (placeholder === undefined) return [...ordered, ...after];

  return ordered.toSpliced(-1, 0, ...after, placeholder);
}

function withoutCache(block: Block): Block {
  const { cache_control: _cache, ...rest } = block;

  return rest;
}

// The harness marks the last block of the last message as the cache breakpoint before a compaction prompt is
// added, so the mark stays on the message before the one the prompt joined; the derive marks nothing earlier. A
// message with no blocks (the inserted per-turn control's) carries no mark, so the one before it takes it.
function withBreakpoint(messages: readonly ComposedMessage[], at: number): ComposedMessage[] {
  const marked = messages.findLastIndex(
    (message, index) => index <= at && message.content.length > 0,
  );

  return messages.map((message, index) => {
    const blocks = message.content.map(withoutCache);
    const last = blocks.at(-1);
    if (index !== marked || last === undefined) return { ...message, content: blocks };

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

// A user or system message of one plain text block goes out as a string; a block that carries anything else (a
// cache mark, a citation) and every response keep the list form, as every request of the probe showed; the
// per-turn control goes out as the message's own key.
function asSent(message: ComposedMessage): JsonObject {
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

function metadataOf(values: Values, sessionId: string, deviceId: string): JsonObject {
  return {
    user_id: JSON.stringify({
      device_id: deviceId,
      account_uuid: "",
      session_id: sessionId,
      cc_entrypoint: values.entrypoint,
    }),
  };
}

// The probe's head with the session's own id where the harness names the session; a head without the header (a
// profile of a version that sends none) is sent as measured.
function headOf(live: LiveRequest, sessionId: string): Head {
  const headers =
    live.headers[SESSION_HEADER] === undefined
      ? live.headers
      : { ...live.headers, [SESSION_HEADER]: sessionId };

  return { query: live.query, headers };
}

/**
 * Where the harness prints a slot: a path as it is wherever it refers to it, the workspace besides as its projects/
 * folder slug, which the memory directory the system prompt names carries; the model in the body's `model` and in
 * the model piece, by name and id or as the one sentence of an unnamed model; every other slot after its label in
 * the environment, date, or budget piece.
 */
export function slotSite(name: SlotName, value: string): SlotSites {
  const own = { before: "", text: value };
  if (name === "cwd") {
    return [own, { before: `${PROJECTS_DIR}/`, text: projectSlug(resolve(value)), form: "slug" }];
  }
  if (name === "model") {
    return [
      { at: "body.model", before: "", text: value },
      { before: MODEL_NAME_LABEL, text: value },
      { before: MODEL_ID_LABEL, text: value },
      { before: MODEL_SENTENCE_LABEL, text: `${value}.`, form: SENTENCE_FORM },
    ];
  }

  const label = SLOT_LABELS[name];

  return label === undefined ? [own] : [{ before: label, text: value }];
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

// The block the harness answers each call with on resume: the first result row in the written file for the call,
// on the chain or off (GAPS forked-chain), read off the rows the writer emits as the harness reads the file.
function firstAnswers(rows: readonly StoreRow[]): ReadonlyMap<string, Block> {
  return new Map(
    uniqBy(rows.flatMap(resultBlocksOf), (block) => block.tool_use_id).flatMap((block) =>
      typeof block.tool_use_id === "string" ? [[block.tool_use_id, block] as const] : [],
    ),
  );
}

/**
 * The request the harness would send next for `document`, at `turn`, placed in `placement`. `profile` arrives with
 * its slots filled by the profile module and was built under the model string the request names, so its turn body
 * carries the `model` the harness sends for that string, the layout the derive composes in, and the per-turn
 * control; `slots` holds the run's values, which a resume compares the session's rows against; an image's bytes
 * come from the document's blobs.
 *
 * @throws {Error} no main trajectory, a compaction request with no prompt, an image naming a blob the document lacks,
 *   rows recording auto mode, a snapshot row refused by name, an MCP tool of a plugin's server or beside a loaded
 *   tool the listing lacks, a configured MCP server with no tool in the latest snapshot row or the deferred
 *   listing, a withdrawal with no listing to place it in or on the turn after the harness's own compaction, or a
 *   settings file out of shape or unmeasured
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
  const answers = firstAnswers(written.rows);

  const settings = requestSettings(placement);
  if (settings.betasOff !== undefined) {
    throw new Error(
      `${refusedBy(settings.betasOff)}, which loads the deferred tools' schemas the profile does not keep (GAPS settings-files); run with --live`,
    );
  }

  const snapshot = snapshotOf(main, settings.mcpServers);
  refuseUnseenServers(settings.mcpServers, snapshot, main);
  const loaded = loadedToolsOf(main);
  refuseDroppedLoaded(snapshot, loaded);
  const exemplars = profile.request;
  // The live request of the turn's kind: its body is cloned below, and its head goes out as measured.
  const live =
    turn.type === "compact" && exemplars.compact !== null ? exemplars.compact : exemplars.turn;
  const { body } = live;
  const model = String(body.model ?? profile.model);
  const values: Values = {
    placement,
    entrypoint: entrypointOf(main, entrypointOfBody(body) ?? ""),
  };
  const turnMessages = bodyMessages(exemplars.turn.body);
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
  const { efforts } = written;
  const effort = effectiveEffort(settings, efforts, lastPerTurnEffort(written.rows), body, control);
  const controls: TurnControls | undefined =
    control === undefined ? undefined : { control, efforts, fallback: effort.fallback };
  // The body's own control follows the new turn's effort (a session at xhigh under the fence's high drew xhigh
  // there); the clone's stands where neither the session nor a settings file names one.
  const own: JsonObject =
    isJsonObject(body[CONTROL_KEY]) && effort.body !== undefined
      ? { [CONTROL_KEY]: { ...body[CONTROL_KEY], effort: effort.body } }
      : {};
  const shaped: JsonObject = { ...body, ...own };
  const tools = toolsOf(
    resumeTools(shaped.tools, snapshot, loaded, new Set(deferred.names)),
    settings,
  );
  const available = toolSetOf(tools, deferred);
  const composition = composeMessages(
    withOwnThinking(main, model),
    document.blobs,
    layout,
    available,
    (history) => turnItemsOf(inputs, history.prompts),
    answers,
    controls,
  );
  const messages = withTurnBreakpoint(composition.messages, turn);
  const system = withPrompt(withBillingSuffix(shaped.system, composition.firstText), snapshot);
  const sessionId = sessionIdOf(main.trajectory_id);
  const wire: JsonObject = {
    ...shaped,
    ...(system === undefined ? {} : { system }),
    ...(tools === undefined ? {} : { tools }),
    model,
    metadata: metadataOf(values, sessionId, settings.deviceId),
    messages: messages.map(asSent),
  };
  const parsed = anthropic.parse(wire, profile.harness, headOf(live, sessionId));

  return withOrigins(
    parsed,
    composedOrigins(messages, parsed.system?.length ?? 0, snapshot !== undefined),
  );
}
