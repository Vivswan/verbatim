// The tools the next-turn request sends and lists, as the harness builds them on resume from the session's rows:
// the latest prompt_snapshot row's definitions, its MCP entries of a named server or carrying `server` (the session
// supplies the tools; the file decides the served servers alone; an unnamed server's entry without the key is
// dropped), the ToolSearch-loaded tools, an own tool the row lacks deferred and named for the derive's
// announcement, and a tool the shape row declares beyond those (GAPS `prompt-snapshot`, `tool-order`,
// `mcp-row-tool`, `declared-tools`, `tool-reference-result`); `resumeTools` holds the placement rules, and
// `toolSetOf` the set a stored tool reference is held to. The deny rules whose effect no capture measured refuse
// here by file. A row without ToolSearch turns tool search off, and the list goes inline (`inlineTools`).

import type { SchemaObject } from "ajv";
import Ajv2020 from "ajv/dist/2020.js";
import { compact, difference, differenceBy, memoize, partition, uniq } from "es-toolkit";
import type {
  OutputContentPart,
  Step,
  TrajectoryWithSteps,
} from "../../../atif/document/records.ts";
import type { LiveRequests } from "../../../profile/store/records.ts";
import { isJsonObject, type JsonObject, type JsonValue } from "../../../shared/json.ts";
import type { Turn } from "../../contract/records/records.ts";
import { compareListedNames, INLINE_TOOLS_MEMBER } from "../harness/records.ts";
import type { AdmittedStep, AdmittedTrajectory } from "../session/admitted.ts";
import { faultText, reportedFault } from "../store/schema.ts";
import {
  isMcpName,
  type McpName,
  type McpServers,
  mcpToolServerOf,
  type RequestSettings,
  refusedBy,
  type Setting,
} from "./settings.ts";
import { attachmentsOf, inRowOrder, type Layout, sinceCompaction, TOOL_REFERENCE } from "./wire.ts";

/** The attachment kind of the row a prompt writes with the system prompt's sections and the tool definitions it sent. */
export const SNAPSHOT_KIND = "prompt_snapshot";

// The identity sentences a resume replays whole from the latest snapshot row's `cliPrefix` (GAPS `prompt-snapshot`).
const REPLAYED_PREFIXES: ReadonlySet<string> = new Set([
  "You are Claude Code, Anthropic's official CLI for Claude, running within the Claude Agent SDK.",
  "You are Claude Code, Anthropic's official CLI for Claude.",
]);

// The tool the harness lists to keep deferred loading on, which it adds beside the tools a snapshot row names.
const DEFERRED_TOOL_PLACEHOLDER = "DeferredToolPlaceholder";

// The tool whose presence in a snapshot row keeps tool search on at the resume; without it every tool goes inline, no `caller` and one beta fewer (GAPS `tool-order`).
const TOOL_SEARCH = "ToolSearch";
const RECORD_KIND = "deferred_tools_record";
// The flag on a tool the resume sends deferred: a loaded tool's record entry carries it, an own tool the row lacks gets it (GAPS `tool-order`).
const DEFER_LOADING = "defer_loading";

// The snapshot row's `systemPrompt` sections join as the prompt block's blank lines (measured on fifteen sections).
const SECTION_SEPARATOR = "\n\n";

// The row's fields the resume replays, at the shapes the harness writes them in, a tool entry ROW_ENTRY's apart.
const SNAPSHOT_ROW: SchemaObject = {
  type: "object",
  properties: {
    systemPrompt: { type: "array", items: { type: "string" } },
    cliPrefix: { type: "string" },
    tools: { type: "array" },
  },
  required: ["systemPrompt"],
};

// A row's tool entry: a whole wire definition under `schema`, a name and an `input_schema` (`rowEntryOf`).
const ROW_ENTRY: SchemaObject = {
  type: "object",
  properties: {
    schema: {
      type: "object",
      properties: { name: { type: "string" }, input_schema: { type: "object" } },
      required: ["name", "input_schema"],
    },
  },
  required: ["schema"],
};

// The validators are compiled on the first snapshot row read, so the CLI starts without them.
const snapshotValidators = memoize(() => {
  const ajv = new Ajv2020({ strict: true });

  return {
    row: ajv.compile<SnapshotRow>(SNAPSHOT_ROW),
    entry: ajv.compile<RowEntryShape>(ROW_ENTRY),
  };
});

// The tools whose bare deny rule does more or less than remove the tool, so the derive refuses them (GAPS
// `settings-files`): Read took the CLAUDE.md reminder with it in the one capture; ToolSearch's removal loads the MCP
// tools upfront by the MCP page, the built-in listing unmeasured; EndConversation's deny is exempt while another
// tool remains by the permissions page, unmeasured.
const DENIED_UNMEASURED: Readonly<Record<string, string>> = {
  Read: "which took the instruction reminder with it in the one capture",
  ToolSearch: "whose removal loads the MCP tools upfront, the built-in listing unmeasured",
  EndConversation: "whose deny the permissions page exempts while another tool remains, unmeasured",
};

/** The profile's deferred-tools listing and what the settings make of it: the names the profile lists, the task tools a switch adds, and the listing as it goes out (the added joined in name order, a bare deny rule's tool gone). */
export interface DeferredListing {
  readonly names: readonly string[];
  readonly added: readonly string[];
  readonly listing: readonly string[];
}

/** What the latest prompt_snapshot row replays on resume (`mcpToolsOf` parts the MCP tools off). */
export interface Snapshot {
  /** The prompt block's text. */
  readonly prompt: string;

  /** The identity block's text, the row's `cliPrefix` where it is one the resume replays; none leaves the string's own. */
  readonly prefix: string | undefined;

  /** The tool definitions by name where the row carries them, its MCP tools apart. */
  readonly tools: ReadonlyMap<string, NamedTool> | undefined;

  /** The row's MCP tools kept, in the row's order: a named server's, and an unnamed server's carrying `server`; `resumeTools` sorts them by name, a gone server's loaded ones apart. */
  readonly mcp: readonly NamedTool[];

  /** The configured servers among the row's MCP tools, each in the form its tools carry. */
  readonly servers: ReadonlySet<string>;

  /** The names of the row's MCP entries of an unnamed server without `server`, which the harness drops with no mention; `toolListOf` lets the shape row's declaration of one ride no more than the row's. */
  readonly dropped: ReadonlySet<string>;
}

/** The resume's tool list, and the own tools the row lacked, which the list carries deferred and the derive's system turn announces. */
export interface ResumeTools {
  readonly tools: JsonValue | undefined;
  readonly added: readonly string[];
}

/** A tool definition the derive can place: an object with a name. */
type NamedTool = JsonObject & { readonly name: string };

/** A placed tool whose name opens with the MCP prefix, so a server's or meant as one. */
type McpTool = NamedTool & { readonly name: McpName };

/** The tools the session loaded through ToolSearch. */
export interface LoadedTools {
  /** Every loaded tool in first-reference order, as its record entry defines it. */
  readonly all: readonly NamedTool[];

  /** The MCP tools among them of a server the config file does not name, which the removal notice lists. */
  readonly stale: readonly NamedTool[];
}

/** What the session supplies to the resume's tool list: its latest snapshot row as read, the tools it loaded through ToolSearch, and the tools its shape row declares (`declaredToolsOf`). */
export interface SessionTools {
  readonly snapshot: Snapshot | undefined;
  readonly loaded: LoadedTools;
  readonly declared: readonly NamedTool[];
}

/** The tools the shape row declares beyond the row's, the string's own and the loaded, the MCP ones apart. */
interface DeclaredBeyond {
  readonly mcp: readonly NamedTool[];
  readonly other: readonly NamedTool[];
}

function isNamedTool(tool: JsonValue): tool is NamedTool {
  return isJsonObject(tool) && typeof tool.name === "string";
}

/**
 * The tools the trajectory declares (`agent.tools`, the reader's reading of the session's last shape row: the
 * request the harness sent last), each as a wire definition of its name, description and input_schema.
 */
export function declaredToolsOf(trajectory: TrajectoryWithSteps): NamedTool[] {
  return (trajectory.trajectory.agent.tools ?? []).map(({ name, description, input_schema }) => ({
    name,
    ...(description === undefined ? {} : { description }),
    ...(input_schema === undefined ? {} : { input_schema }),
  }));
}

function isMcpTool(tool: NamedTool): tool is McpTool {
  return isMcpName(tool.name);
}

/** A snapshot row's tool entry as the derive reads it: the wire definition the harness replays, and whether the entry carries `server`, which decides an MCP entry's fate under a server the config file does not name. */
interface RowEntry {
  readonly definition: NamedTool;
  readonly keyed: boolean;
}

/** The latest snapshot row's replayed fields, as the shape read has them (`SNAPSHOT_ROW`). */
interface SnapshotRow {
  readonly systemPrompt: readonly string[];
  readonly cliPrefix?: string;
  readonly tools?: readonly JsonValue[];
}

/** A row's tool entry as the shape read has it (`ROW_ENTRY`): a whole definition under `schema`, and `server` as written, any string a harness-written MCP entry's. */
interface RowEntryShape {
  readonly schema: NamedTool & { readonly input_schema: JsonObject };
  readonly server?: JsonValue;
}

// A snapshot row's tool entry as the harness replays it: the wire definition under `schema` (a marked inner
// description and an added schema property came back; the outer `description` did not). An entry out of
// `ROW_ENTRY`'s shape is none, since a definition without its `input_schema` would render as a tool with no
// parameters; `snapshotOf` refuses the row for it.
function rowEntryOf(tool: JsonValue): RowEntry | undefined {
  const entry: unknown = tool;
  if (!snapshotValidators().entry(entry)) return undefined;

  return { definition: entry.schema, keyed: typeof entry.server === "string" };
}

function refuseSnapshotShape(what: string): never {
  throw new Error(
    `the session's latest ${SNAPSHOT_KIND} row does not read as one (${what}); what the harness sends for such a row is unmeasured (GAPS prompt-snapshot); run with --live`,
  );
}

/** A snapshot row's tools parted: the MCP tools kept with the configured servers among them, the MCP entries dropped, and every other tool by name. */
type PartedTools = Pick<Snapshot, "mcp" | "servers" | "tools" | "dropped"> & {
  readonly tools: ReadonlyMap<string, NamedTool>;
};

/**
 * The configured servers an MCP name of the session's tools evidences (`mcpToolServerOf`): the one that prefixes
 * it, each of two that do, none for a name no configured server prefixes, a plugin's or a malformed one among
 * them; a row entry under none rides only with `server` (`mcpToolsOf`; GAPS `mcp-row-tool`).
 */
export function serversOf(name: McpName, servers: McpServers): string[] {
  const resolved = mcpToolServerOf(name, servers);
  switch (resolved.kind) {
    case "server":
      return [resolved.server];
    case "ambiguous":
      return [...servers.names].flatMap(([form, key]) =>
        resolved.keys.includes(key) ? [form] : [],
      );
    default:
      return [];
  }
}

// A snapshot row's MCP entries, by their names (GAPS `mcp-row-tool`): one of a server the config file names rides as
// the row defines it, and so does one carrying `server`, retracted on resume (a harness-written entry; the key's
// value is never matched against the name or the file); one of an unnamed server without the key is dropped with
// no mention, as the harness drops a hand-authored row's (fenced resumes at 2.1.358). The kept ride in the row's
// order and sort on resume (`seatLoaded`), a gone server's loaded ones apart. The file decides the served servers
// alone (`serversOf`), which the withdrawal and the removal notice read.
function mcpToolsOf(entries: readonly RowEntry[], servers: McpServers): PartedTools {
  const kept: NamedTool[] = [];
  const dropped = new Set<string>();
  const served = new Set<string>();
  const tools = new Map<string, NamedTool>();
  for (const { definition, keyed } of entries) {
    const { name } = definition;
    if (!isMcpName(name)) {
      tools.set(name, definition);
      continue;
    }

    const named = serversOf(name, servers);
    if (named.length === 0 && !keyed) {
      dropped.add(name);
      continue;
    }

    kept.push(definition);
    for (const server of named) served.add(server);
  }

  return { mcp: kept, servers: served, tools, dropped };
}

/**
 * What the harness replays on resume from the latest prompt_snapshot row since its last compaction, under the
 * session's model string and under another, on a user turn and a compaction alike (GAPS `prompt-snapshot`): the
 * row's sections joined by a blank line as the prompt block, its `cliPrefix` as the identity block where it is
 * one of `REPLAYED_PREFIXES`, and its `tools`, where the row carries them, as the tool definitions. None for a
 * session without such a row (one verbatim wrote, or the turn after the harness's own compaction), whose prompt
 * and tools the harness builds afresh, as the profile's.
 * A row out of `SNAPSHOT_ROW`'s shape, or with a tool entry out of `ROW_ENTRY`'s, is refused: the binary carries a
 * refusal for a row that does not read as one, and what it sends then is unmeasured beyond the numeric cliPrefix
 * case (a number drew its own sentence and prompt, the row dropped whole). The row's MCP entries are parted off,
 * kept or dropped by `mcpToolsOf`, the config file's `servers` read among them. A row naming the placeholder, which
 * the harness adds itself, refuses before either tool list is composed from the row.
 */
export function snapshotOf(
  trajectory: TrajectoryWithSteps,
  servers: McpServers,
): Snapshot | undefined {
  const latest = attachmentsOf(sinceCompaction(trajectory.steps), SNAPSHOT_KIND).at(-1);
  if (latest === undefined) return undefined;

  const { row } = snapshotValidators();
  const value: unknown = latest;
  if (!row(value)) refuseSnapshotShape(faultText(reportedFault(row.errors, value)));

  const { systemPrompt, cliPrefix, tools } = value;
  const prompt = systemPrompt.join(SECTION_SEPARATOR);
  const prefix =
    cliPrefix !== undefined && REPLAYED_PREFIXES.has(cliPrefix) ? cliPrefix : undefined;
  // An empty list reads as no tools: the string's own, tool search on (a hand-authored row under fable).
  if (tools === undefined || tools.length === 0) {
    return { prompt, prefix, tools: undefined, mcp: [], servers: new Set(), dropped: new Set() };
  }

  const entries = tools.map(rowEntryOf);
  const read = compact(entries);
  if (read.length !== entries.length) {
    refuseSnapshotShape(
      "tools without a whole definition under schema, a name and an input_schema",
    );
  }
  if (read.some(({ definition }) => definition.name === DEFERRED_TOOL_PLACEHOLDER)) {
    throw new Error(
      `the session's latest ${SNAPSHOT_KIND} row names ${DEFERRED_TOOL_PLACEHOLDER}, which the harness adds itself; what it sends for such a row is unmeasured (GAPS tool-order); run with --live`,
    );
  }

  return { prompt, prefix, ...mcpToolsOf(read, servers) };
}

/**
 * An MCP deny rule removed nothing where no MCP tool stood; beside one, inline or deferred (a profile's or a stored
 * shape's), it is unmeasured and refuses by file.
 */
export function mcpRuleRefusal(rule: Setting): Error {
  return new Error(
    `${refusedBy(rule)} with ${JSON.stringify(rule.value)}, an MCP rule beside a request carrying an MCP tool, unmeasured (GAPS settings-files); run with --live`,
  );
}

/**
 * The deny rules whose effect at this turn no capture measured refuse by file. Measured: a bare rule's tool leaves
 * the tools and the listing at an opening's user turn. Unmeasured: a later turn, where the stored listing stands
 * (the harness adds a withdrawal note to it, seen under auto alone), and a compaction's request; a denied Read,
 * ToolSearch, or EndConversation (`DENIED_UNMEASURED`); a rule naming a tool the task switch adds; and rules that
 * would empty the listing, whose heading alone no capture shows.
 */
export function refuseDenyUnmeasured(
  settings: RequestSettings,
  later: boolean,
  deferred: DeferredListing,
): void {
  const [mcpRule] = settings.denied.mcp;
  if (mcpRule !== undefined && deferred.names.some(isMcpName)) throw mcpRuleRefusal(mcpRule);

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

// The tool a ToolSearch result's part references, where it is one.
function referencedName(part: OutputContentPart): string | undefined {
  if (part.type !== "data" || part.data.type !== TOOL_REFERENCE) return undefined;

  return typeof part.data.tool_name === "string" ? part.data.tool_name : undefined;
}

// The names the session's ToolSearch results reference, each at its first reference block, the results in the
// order their rows stand in the file (the plans the walk admitted), as the messages carry them.
function referencedNames(steps: readonly AdmittedStep[]): string[] {
  const parts = steps.flatMap((step) =>
    step.kind === "response" ? inRowOrder(step.plan).flatMap((action) => action.output ?? []) : [],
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

/**
 * The tools the session loaded through ToolSearch, in the order of their first reference, each its record entry;
 * a reference no row defines names a tool the run lacks, whose reference the result drops.
 */
export function loadedToolsOf(trajectory: AdmittedTrajectory): NamedTool[] {
  const entries = recordedEntries(trajectory.entry.steps);

  return referencedNames(trajectory.steps).flatMap((name) => {
    const entry = entries.get(name);

    return entry === undefined ? [] : [entry];
  });
}

/**
 * The loaded tools, and among them the MCP tools of a server the config file does not name (GAPS `mcp-row-tool`),
 * which ride outside the base list under the removal notice; a plugin's or a malformed name reads as such a
 * server's (`serversOf`).
 */
export function loadedToolsUnder(loaded: readonly NamedTool[], servers: McpServers): LoadedTools {
  const stale = loaded.filter(
    (tool) => isMcpTool(tool) && serversOf(tool.name, servers).length === 0,
  );

  return { all: loaded, stale };
}

/**
 * The names the resume's removal notice lists (GAPS `mcp-row-tool`): the snapshot row's MCP tools kept under a
 * server the config file does not name (the entries carrying `server`) and the loaded ones of such a server, by
 * name with letter case aside, each once; the row's keep their definitions in the list, retracted rather than
 * dropped (harness-written sessions fenced at 2.1.358).
 */
export function retractedNamesOf(
  { snapshot, loaded }: SessionTools,
  servers: McpServers,
): string[] {
  const row = (snapshot?.mcp ?? []).filter(
    (tool) => isMcpTool(tool) && serversOf(tool.name, servers).length === 0,
  );

  return uniq([...row, ...loaded.stale].map((tool) => tool.name)).sort(compareListedNames);
}

// A loaded name's place among the own tools by name order: before the first own tool whose name sorts after it.
function placeByName(ownNames: readonly string[], name: string): number {
  const after = ownNames.findIndex((own) => own > name);

  return after === -1 ? ownNames.length : after;
}

// The string's own tools, each with its name; one without (a server tool the string carries opaque) has no place
// the resume's tool list can give it, so it refuses.
function ownToolsOf(tools: readonly JsonValue[]): readonly NamedTool[] {
  if (!tools.every(isNamedTool)) {
    throw new Error(
      "the model string's own tools hold one without a name, which the resume's tool list cannot place; what the harness sends then is unmeasured (GAPS tool-order); run with --live",
    );
  }

  return tools;
}

// The order the resume lists MCP tools in, by name with letter case aside (`compareListedNames`).
function byListedName(a: NamedTool, b: NamedTool): number {
  return compareListedNames(a.name, b.name);
}

// `tools` grouped under the placed tool each follows in its list (an own tool, or a loaded one standing among the
// own), that tool leading its group; those before any placed tool under none.
function groupedAfter(
  tools: readonly NamedTool[],
  placed: ReadonlySet<string>,
): Map<string | undefined, NamedTool[]> {
  let preceding: string | undefined;

  return Map.groupBy(tools, (tool) => {
    if (placed.has(tool.name)) preceding = tool.name;

    return preceding;
  });
}

/** What places an own tool's group: the row's definitions by name, the loaded tools' record entries by name, and an own tool's recorded definition. */
interface OwnPlacing {
  readonly named: ReadonlyMap<string, NamedTool>;
  readonly loaded: ReadonlyMap<string, NamedTool>;
  readonly recorded: (name: string) => NamedTool | undefined;
}

// An own tool's group: its row definition with its followers where the row has it; its record entry where the
// session loaded it through ToolSearch instead (GAPS `declared-tools`); else its deferred self leading the followers.
function ownGroupOf(
  name: string,
  followers: readonly NamedTool[],
  { named, loaded, recorded }: OwnPlacing,
): JsonObject[] {
  if (named.has(name)) return [...followers];

  const entry = loaded.get(name);
  if (entry !== undefined) return [entry, ...followers];

  return [{ ...recorded(name), [DEFER_LOADING]: true }, ...followers];
}

/** The tools under a placed tool (`key`; none for those before every placed tool): its whole group, and the shape row's beyond the row alone. */
interface Followers {
  readonly group: (key: string | undefined) => NamedTool[];
  readonly beyond: (key: string | undefined) => NamedTool[];
}

// The group under the placed tool each follows in its list (an own tool, or a loaded one standing among the own):
// the row's tools, then the shape row's beyond them (`beyond`). A declared tool after a loaded one follows it as
// declared wherever the loaded one stands, beside the own or listed in the row.
function followersOf(
  named: ReadonlyMap<string, NamedTool>,
  declared: readonly NamedTool[],
  beyond: readonly NamedTool[],
  placed: ReadonlySet<string>,
  loaded: ReadonlySet<string>,
): Followers {
  const rowGroups = groupedAfter([...named.values()], placed);

  // A loaded tool the row lists among its tools leads the declared tools after it where it stands in the row.
  const rowLoaded = new Set(
    [...named.keys()].filter((name) => loaded.has(name) && !placed.has(name)),
  );

  const declaredGroups = groupedAfter(declared, new Set([...placed, ...rowLoaded]));
  const beyondNames = new Set(beyond.map((tool) => tool.name));
  const beyondOf = (key: string | undefined): NamedTool[] =>
    (declaredGroups.get(key) ?? []).filter((tool) => beyondNames.has(tool.name));
  const inRow = (tool: NamedTool): NamedTool[] => {
    if (!rowLoaded.has(tool.name)) return [tool];

    return [tool, ...beyondOf(tool.name)];
  };

  return {
    group: (key) => [...(rowGroups.get(key) ?? []).flatMap(inRow), ...beyondOf(key)],
    beyond: beyondOf,
  };
}

// The tools the shape row declares beyond the row's, the string's own and the loaded (a session of one prompt, whose
// snapshot row carries no tools, declaring an orchestrator's MCP tools), the MCP ones apart.
function declaredBeyond(
  { snapshot, loaded, declared }: SessionTools,
  named: ReadonlyMap<string, NamedTool>,
  own: ReadonlyMap<string, NamedTool>,
): DeclaredBeyond {
  const present = new Set([
    DEFERRED_TOOL_PLACEHOLDER,
    ...named.keys(),
    ...own.keys(),
    ...(snapshot?.mcp ?? []).map((tool) => tool.name),
    ...loaded.all.map((tool) => tool.name),
  ]);
  const [mcp, other] = partition(
    declared.filter((tool) => !present.has(tool.name)),
    isMcpTool,
  );

  return { mcp, other };
}

/** The loaded tools' seats, as `seatLoaded` gives them. */
interface LoadedSeating {
  /** The base list's MCP tools in listing order: the row's but a gone server's loaded ones, the shape row's beyond it, a named server's loaded ones the row lacks. */
  readonly mcp: readonly NamedTool[];

  /** The loaded tools the base list lacks, in load order, which `resumeTools` seats: a gone server's as the record defines them, and the built-ins the string lacks. */
  readonly extra: readonly NamedTool[];

  /** Whether any loaded tool joins the list at all. */
  readonly touched: boolean;
}

// The base list's MCP tools sort by name with letter case aside whatever the row's, the server's or the references'
// order (GAPS `mcp-row-tool`; fenced at 2.1.358: `alpha`, `Beta`, `Gamma` from a server offering them as `Gamma`,
// `alpha`, `Beta`, loaded so). A gone server's loaded tool is none of them, the row listing it or not: the harness
// restores it from the record outside the base list (fenced at 2.1.358 with the server removed from the config file).
function seatLoaded(
  { snapshot, loaded }: SessionTools,
  named: ReadonlyMap<string, NamedTool>,
  own: ReadonlyMap<string, NamedTool>,
  declaredMcp: readonly NamedTool[],
): LoadedSeating {
  const gone = new Set(loaded.stale.map((tool) => tool.name));
  // A gone server's loaded tool leaves the row's place for `extra`; the row's unloaded tools stay in the base list.
  const row = (snapshot?.mcp ?? []).filter((tool) => !gone.has(tool.name));
  const rowNames = new Set(row.map((tool) => tool.name));
  const joining = loaded.all.filter(
    (tool) => !named.has(tool.name) && !own.has(tool.name) && !rowNames.has(tool.name),
  );
  const [served, extra] = partition(joining, (tool) => isMcpTool(tool) && !gone.has(tool.name));
  const mcp = [...row, ...declaredMcp, ...served].sort(byListedName);

  return { mcp, extra, touched: joining.length > 0 };
}

/**
 * The tool list as the harness sends it on resume, every definition the row's or the record's, the placeholder's
 * and an own tool's the row lacks being the shape row's as the session recorded them, else the string's own (GAPS
 * `tool-order`, `mcp-row-tool`, `declared-tools`; fenced resumes at 2.1.358):
 *   the string's own tools in the string's order, a row's tool right after the own tool it followed in the row
 *   an own tool the row lacks at its place under `defer_loading`, named in `added`; one loaded through ToolSearch
 *   there as the record defines it
 *   a loaded own tool the string's deferred listing names at its name's place among the own
 *   the MCP tools `seatLoaded` sorts by name: the row's, the shape row's beyond it, a named server's loaded ones
 *   the deferred-tool placeholder before the last tool of that base list
 *   right before the placeholder, in load order: a gone server's loaded tools as the record defines them, the row
 *   listing them or not, and a loaded built-in the listing lacks
 * A tool the shape row declares beyond all those follows the own or loaded tool it followed in the declaration where
 * that tool leads a group, a sorted MCP tool leading none (GAPS `declared-tools`, `declared-after-loaded-mcp`); an
 * own tool without a name, which the list cannot place, refuses.
 */
function resumeTools(
  tools: JsonValue | undefined,
  session: SessionTools,
  listed: ReadonlySet<string>,
): ResumeTools {
  const { snapshot, loaded, declared } = session;
  // A profile with no tool list sends the session's declared tools as the shape row lists them.
  if (!Array.isArray(tools))
    return { tools: declared.length === 0 ? tools : [...declared], added: [] };
  const ownDefinitions = new Map(
    tools.flatMap((tool) =>
      isNamedTool(tool) && tool.name !== DEFERRED_TOOL_PLACEHOLDER
        ? [[tool.name, tool] as const]
        : [],
    ),
  );
  // An own tool the row has no definition for goes as the shape row recorded it, its description and schema over
  // the string's own framing fields (`defer_loading` among them, which the reader's declaration does not carry).
  const declaredByName = new Map(declared.map((tool) => [tool.name, tool] as const));
  const recorded = (name: string): NamedTool | undefined => {
    const own = ownDefinitions.get(name);

    return own === undefined ? undefined : { ...own, ...declaredByName.get(name) };
  };
  const named =
    snapshot?.tools ??
    new Map(
      [...ownDefinitions].map(([name, own]) => [name, { ...own, ...declaredByName.get(name) }]),
    );
  const beyond = declaredBeyond(session, named, ownDefinitions);
  const { mcp, extra, touched } = seatLoaded(session, named, ownDefinitions, beyond.mcp);
  const recordedOwn = [...ownDefinitions.keys(), DEFERRED_TOOL_PLACEHOLDER].some((name) =>
    declaredByName.has(name),
  );
  const untouched = !touched && beyond.mcp.length + beyond.other.length === 0 && !recordedOwn;
  if (snapshot?.tools === undefined && untouched) return { tools, added: [] };

  const own = ownToolsOf(tools);
  const framing = own.find((tool) => tool.name === DEFERRED_TOOL_PLACEHOLDER);
  const placeholder =
    framing === undefined
      ? undefined
      : { ...framing, ...declaredByName.get(DEFERRED_TOOL_PLACEHOLDER) };
  const ownNames = own.flatMap((tool) =>
    tool.name === DEFERRED_TOOL_PLACEHOLDER ? [] : [tool.name],
  );
  const loadedByName = new Map(loaded.all.map((tool) => [tool.name, tool] as const));
  const loadedNames = new Set(loadedByName.keys());
  const added = difference(ownNames, [...named.keys(), ...loadedNames]);

  // The tools that lead a group: the own, and the loaded ones riding as loaded.
  const placed = new Set([...ownNames, ...extra.map((tool) => tool.name)]);
  const followers = followersOf(named, declared, beyond.other, placed, loadedNames);
  const ownGroups = ownNames.map((name) =>
    ownGroupOf(name, followers.group(name), { named, loaded: loadedByName, recorded }),
  );
  const riding: NamedTool[] = [];
  for (const tool of extra) {
    const group = [tool, ...followers.beyond(tool.name)];
    if (listed.has(tool.name) && !isMcpTool(tool)) {
      // A placed name counts for the next, so two in one gap stand in name order, the registry's (measured one per
      // gap).
      const at = placeByName(ownNames, tool.name);
      ownGroups.splice(at, 0, group);
      ownNames.splice(at, 0, tool.name);
    } else {
      riding.push(...group);
    }
  }
  const base = [...followers.group(undefined), ...ownGroups.flat(), ...mcp];
  if (placeholder === undefined) return { tools: [...base, ...riding], added };

  return {
    tools: [...base.slice(0, -1), ...riding, placeholder, ...base.slice(-1)],
    added,
  };
}

/** A resume with tool search off: the string's own tools, each named, the snapshot row's definitions every sent tool takes, and the row's MCP tools kept. */
export interface InlineResume {
  readonly own: readonly NamedTool[];
  readonly named: ReadonlyMap<string, JsonObject>;
  readonly mcp: readonly NamedTool[];
}

/**
 * The resume with tool search off, where the snapshot row lacks ToolSearch and the string's own tools have it (GAPS
 * `tool-order`), which `inlineTools` composes for, `withoutCallers` strips for, and the derive's `headOf` drops the
 * beta for. Nothing where the row keeps ToolSearch, the string never had it, or there is no row.
 */
export function inlineResumeOf(
  tools: JsonValue | undefined,
  snapshot: Snapshot | undefined,
): InlineResume | undefined {
  const named = snapshot?.tools;
  if (snapshot === undefined || named === undefined || named.has(TOOL_SEARCH)) return undefined;
  if (!Array.isArray(tools)) return undefined;

  return tools.some((tool) => isNamedTool(tool) && tool.name === TOOL_SEARCH)
    ? { own: ownToolsOf(tools), named, mcp: snapshot.mcp }
    : undefined;
}

// The binary's own definitions of the tools it sends inline, by name: the profile's inline-tools member request
// (`Harness.suite`), none where the profile keeps no such member.
function memberToolsOf(
  members: LiveRequests["members"],
): ReadonlyMap<string, JsonObject> | undefined {
  const member = members[INLINE_TOOLS_MEMBER];
  if (member === undefined) return undefined;

  const tools = Array.isArray(member.body.tools) ? member.body.tools : [];

  return new Map(tools.flatMap((tool) => (isNamedTool(tool) ? [[tool.name, tool] as const] : [])));
}

// The tool list as the harness sends it with tool search off (measured under fable and sonnet-5-5, GAPS
// `tool-order`): the string's own tools but ToolSearch and the placeholder, every name of its deferred listing, and
// every tool the shape row declares beyond them (a row's tool beyond both, which the live drops there; GAPS
// `declared-tools`), in name order, each the row's definition, the shape row's for a name the row lacks, the
// binary's own for a name neither defines (an own tool among them, GAPS `inline-own-tool`), which the profile's
// member request holds, then the row's MCP tools and the shape row's beyond them in name order (GAPS
// `mcp-row-tool`). A profile without the member refuses, as does a name none holds.
function inlineTools(
  { own, named, mcp }: InlineResume,
  listing: readonly string[],
  member: ReadonlyMap<string, JsonObject> | undefined,
  declared: readonly NamedTool[],
): JsonObject[] {
  if (member === undefined) {
    throw new Error(
      `the session's latest ${SNAPSHOT_KIND} row lacks ${TOOL_SEARCH}, so the harness sends every tool inline as its own definition, and the profile keeps no ${INLINE_TOOLS_MEMBER} member with those definitions (GAPS inline-tools); run with --live`,
    );
  }

  const aside = new Set([DEFERRED_TOOL_PLACEHOLDER, TOOL_SEARCH]);
  const ownNames = own.flatMap((tool) => (aside.has(tool.name) ? [] : [tool.name]));
  const [declaredMcp, declaredOther] = partition(
    declared.filter((tool) => !aside.has(tool.name)),
    isMcpTool,
  );
  const declaredByName = new Map(declaredOther.map((tool) => [tool.name, tool] as const));
  // A name the row lacks goes as the shape row recorded it over the member's framing fields, else as the member's.
  const recorded = (name: string): JsonObject | undefined => {
    const own = member.get(name);
    const declared = declaredByName.get(name);

    return declared === undefined ? own : { ...own, ...declared };
  };
  const definitions: JsonObject[] = [];
  const missing: string[] = [];
  for (const name of uniq([...ownNames, ...listing, ...declaredByName.keys()]).toSorted()) {
    const definition = named.get(name) ?? recorded(name);
    if (definition === undefined) missing.push(name);
    else definitions.push(definition);
  }
  if (missing.length > 0) {
    throw new Error(
      [
        `the session's latest ${SNAPSHOT_KIND} row lacks ${TOOL_SEARCH}, so the harness sends every tool inline,`,
        `and lacks ${missing.join(", ")}, which neither the shape row's declaration nor the profile's`,
        `${INLINE_TOOLS_MEMBER} member defines (GAPS tool-order); run with --live`,
      ].join(" "),
    );
  }

  const beyond = differenceBy(declaredMcp, mcp, (tool) => tool.name);

  return [...definitions, ...[...mcp, ...beyond].toSorted(byListedName)];
}

/**
 * The resume's tool list over what the session supplies: `inlineTools` where the row turned tool search off, which
 * adds no tool, else `resumeTools`. A row entry the harness dropped is declared by neither, unless the session
 * loaded the tool through ToolSearch, which rides on the record's rule.
 */
export function toolListOf(
  tools: JsonValue | undefined,
  session: SessionTools,
  inline: InlineResume | undefined,
  deferred: DeferredListing,
  members: LiveRequests["members"],
): ResumeTools {
  // The shape row's declaration of a dropped entry records the request that carried it, and rides no more than
  // the row's, whichever list composes; one the session loaded through ToolSearch rides on the record's rule
  // (GAPS `mcp-row-tool`).
  const loaded = new Set(session.loaded.all.map((tool) => tool.name));
  const dropped = session.snapshot?.dropped ?? new Set<string>();
  const declared = session.declared.filter(
    (tool) => !dropped.has(tool.name) || loaded.has(tool.name),
  );
  if (inline !== undefined) {
    const list = inlineTools(inline, deferred.listing, memberToolsOf(members), declared);

    return { tools: list, added: [] };
  }

  return resumeTools(tools, { ...session, declared }, new Set(deferred.names));
}

/**
 * The tools a resume adds are announced on a user turn under the bare system-turns layout (Write under fable and
 * sonnet-5-5, Edit and Write under fable); a compaction turn or another layout refuses by name, unmeasured.
 */
export function refuseAdditionUnmeasured(
  added: readonly string[],
  turn: Turn,
  layout: Layout,
): void {
  if (added.length === 0) return;

  if (turn.type === "compact") {
    throw new Error(
      `the session's latest ${SNAPSHOT_KIND} row lacks ${added.join(", ")} of the model string's own tools, which the harness announces on a user turn; what the compaction request carries is unmeasured (GAPS tool-order); run with --live`,
    );
  }
  if (layout !== "system-turns") {
    const place = `the announcement's place under the ${layout} layout is unmeasured`;
    throw new Error(
      `the session's latest ${SNAPSHOT_KIND} row lacks ${added.join(", ")} of the model string's own tools, which the harness announces in a bare system turn; ${place} (GAPS tool-order); run with --live`,
    );
  }
}

/**
 * The tools the harness has under the string and the settings, which a stored tool reference is held to (GAPS
 * `tool-reference-result`): the body's own as they go out, the deferred-tool placeholder among them being no
 * tool, and the deferred listing as the settings leave it.
 */
export function toolSetOf(
  tools: JsonValue | undefined,
  deferred: DeferredListing,
): ReadonlySet<string> {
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
