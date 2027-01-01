// The tools the next-turn request sends and lists, as the harness builds them on resume: the latest prompt_snapshot
// row's definitions where the row had them, its MCP tools where the config file names their server, the ToolSearch-loaded
// tools the row lacks at their name's place among the own or before the placeholder, an own tool the row lacks at
// its place deferred and named for the derive's announcement (GAPS `prompt-snapshot`,
// `tool-order`, `tool-reference-result`), and the set a stored tool reference is held to. The deny rules whose effect no
// capture measured refuse here by file. A row without ToolSearch turns tool search off, and the list goes inline
// (`inlineTools`).

import { difference, intersection, partition, union, uniq } from "es-toolkit";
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
import {
  isMcpName,
  type McpName,
  type McpServers,
  type McpToolServer,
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
/** The tool the string carries for tool search; a snapshot row without it turns tool search off (GAPS `tool-order`). */
export const TOOL_SEARCH = "ToolSearch";
const RECORD_KIND = "deferred_tools_record";
// The flag on a tool the resume sends deferred: a loaded tool's record entry carries it, an own tool the row lacks gets it (GAPS `tool-order`).
const DEFER_LOADING = "defer_loading";

// The snapshot row's `systemPrompt` sections join as the prompt block's blank lines (measured on fifteen sections).
const SECTION_SEPARATOR = "\n\n";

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

  /** The row's MCP tools whose server the config file names, in the row's order; `resumeMcpTools` orders them with the loaded ones. */
  readonly mcp: readonly NamedTool[];

  /** The servers of the kept MCP tools, each in the form its tools carry. */
  readonly servers: ReadonlySet<string>;

  /** The names of the row's MCP tools whose server the file does not name, which the resume drops. */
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

/** The tools the session loaded through ToolSearch, in the order of their first reference, the MCP ones among them parted by the config file: a named server's, and a gone server's, whose definitions ride with the removal notice. */
export interface LoadedTools {
  readonly all: readonly NamedTool[];
  readonly served: readonly NamedTool[];
  readonly stale: readonly NamedTool[];
}

function isNamedTool(tool: JsonValue): tool is NamedTool {
  return isJsonObject(tool) && typeof tool.name === "string";
}

function isMcpTool(tool: NamedTool): tool is McpTool {
  return isMcpName(tool.name);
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

/**
 * The server an MCP name in `where` (a snapshot row, a deferred-tool row) belongs to, or none for a well-formed
 * name no configured server prefixes; a plugin's server, a name with no server and tool parts, and a name two
 * configured servers prefix are unmeasured and refuse.
 */
export function resolvedServer(name: McpName, servers: McpServers, where: string): FollowedServer {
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
// and sonnet-5-5): one whose server the config file names rides as the row defines it, kept here in the row's
// order and sorted on resume with the loaded ones (`resumeMcpTools`); one whose server it does not name is
// dropped, as the fence with no server dropped every one.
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

  return { mcp: kept, servers: served, dropped, tools };
}

/**
 * What the harness replays on resume from the latest prompt_snapshot row since its last compaction, under the
 * session's model string and under another, on a user turn and a compaction alike (GAPS `prompt-snapshot`): the
 * row's sections joined by a blank line as the prompt block, its `cliPrefix` as the identity block where it is
 * one of `REPLAYED_PREFIXES`, and its `tools`, where the row carries them, as the tool definitions. None for a
 * session without such a row (one verbatim wrote, or the turn after the harness's own compaction), whose prompt
 * and tools the harness builds afresh, as the profile's.
 * A row whose sections are not strings, whose cliPrefix is no string, or whose tools carry no whole definition,
 * is refused: the binary carries a refusal for a row that does not read as one, and what it sends then is
 * unmeasured beyond the numeric cliPrefix case (a number drew its own sentence and prompt, the row dropped
 * whole). The row's MCP tools are parted off by `servers`, the config file's. A row naming the placeholder,
 * which the harness adds itself, refuses before either tool list is composed from the row.
 */
export function snapshotOf(
  trajectory: TrajectoryWithSteps,
  servers: McpServers,
): Snapshot | undefined {
  const latest = attachmentsOf(sinceCompaction(trajectory.steps), SNAPSHOT_KIND).at(-1);
  if (latest === undefined) return undefined;

  const sections = latest.systemPrompt;
  if (
    !Array.isArray(sections) ||
    !sections.every((section): section is string => typeof section === "string")
  ) {
    refuseSnapshotShape("no systemPrompt list of strings");
  }

  const { cliPrefix } = latest;
  if (cliPrefix !== undefined && typeof cliPrefix !== "string") {
    refuseSnapshotShape("a cliPrefix that is no string");
  }

  const prompt = sections.join(SECTION_SEPARATOR);
  const prefix =
    cliPrefix !== undefined && REPLAYED_PREFIXES.has(cliPrefix) ? cliPrefix : undefined;
  const { tools } = latest;
  // An empty list reads as no tools: the string's own, tool search on (a hand-authored row under fable).
  if (tools === undefined || (Array.isArray(tools) && tools.length === 0)) {
    return { prompt, prefix, tools: undefined, mcp: [], servers: new Set(), dropped: new Set() };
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
  if (named.some((tool) => tool.name === DEFERRED_TOOL_PLACEHOLDER)) {
    throw new Error(
      `the session's latest ${SNAPSHOT_KIND} row names ${DEFERRED_TOOL_PLACEHOLDER}, which the harness adds itself; what it sends for such a row is unmeasured (GAPS tool-order); run with --live`,
    );
  }

  return { prompt, prefix, ...mcpToolsOf(named, servers) };
}

/**
 * A row's MCP tool the resume drops that the session also loaded through ToolSearch refuses by name, whether the
 * record's definition rides being unmeasured; judged before the tool list is composed.
 */
export function refuseDroppedLoaded(
  snapshot: Snapshot | undefined,
  loaded: readonly NamedTool[],
): void {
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
 * The loaded tools' MCP ones parted by the config file (GAPS `mcp-row-tool`): a named server's, and a gone server's,
 * whose definitions still ride (fenced resumes at 2.1.358 with the server removed) under the removal notice; a
 * plugin's, a malformed, or an ambiguous name refuses as a snapshot row's would.
 */
export function loadedToolsUnder(loaded: readonly NamedTool[], servers: McpServers): LoadedTools {
  const [served, stale] = partition(
    loaded.filter(isMcpTool),
    (tool) =>
      resolvedServer(tool.name, servers, "the session's deferred-tool record").kind === "server",
  );

  return { all: loaded, served, stale };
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

// The MCP tools the resume sends after the own tools, by name with letter case aside whatever the row's, the
// server's, or the references' order (GAPS `mcp-row-tool`; fenced at 2.1.358: `alpha`, `Beta`, `Gamma` from a server
// offering them as `Gamma`, `alpha`, `Beta`, loaded so): the row's kept ones, a loaded one of a named server among
// `extraNames`, and, with a named server's tool loaded (in the row or not), a gone server's loaded ones too
// (fenced: a gone server's tool beside a named server's); with no served one loaded they ride as loaded tools (no
// server named; a named server with none of its tools loaded).
function resumeMcpTools(
  snapshot: Snapshot | undefined,
  loaded: LoadedTools,
  extraNames: ReadonlySet<string>,
): NamedTool[] {
  const served = loaded.served.filter((tool) => extraNames.has(tool.name));
  const stale =
    loaded.served.length === 0 ? [] : loaded.stale.filter((tool) => extraNames.has(tool.name));

  return [...(snapshot?.mcp ?? []), ...served, ...stale].sort(byListedName);
}

/**
 * The tool list as the harness sends it on resume (measured in GAPS `tool-order`): the string's own tools in the
 * string's order, a tool the snapshot row names beside them right after the own tool it followed in the row, the
 * MCP tools `resumeMcpTools` gathers after those, a tool loaded through ToolSearch at its name's place among the
 * own where the string's deferred listing holds it and before the placeholder otherwise (a gone server's with no
 * served one loaded among them), the deferred-tool placeholder before the last, every definition the row's or the
 * record's but the placeholder's. An own tool the row lacks stands at its place as the string's own definition
 * under `defer_loading`, named in `added` (Write under fable and sonnet-5-5); one the session also loaded through
 * ToolSearch has two declarations to choose from, which no capture ranks, so it refuses, as does an own tool
 * without a name, which the list cannot place, and a kept MCP tool beside a loaded tool the listing lacks, whose
 * order no capture shows. A row's tool the
 * session also loaded through ToolSearch goes as the row has it, a kept MCP tool included (`refuseDroppedLoaded`
 * judged a dropped one).
 */
export function resumeTools(
  tools: JsonValue | undefined,
  snapshot: Snapshot | undefined,
  loaded: LoadedTools,
  listed: ReadonlySet<string>,
): ResumeTools {
  if (!Array.isArray(tools)) return { tools, added: [] };
  const ownDefinitions = new Map(
    tools.flatMap((tool) =>
      isNamedTool(tool) && tool.name !== DEFERRED_TOOL_PLACEHOLDER
        ? [[tool.name, tool] as const]
        : [],
    ),
  );
  const named = snapshot?.tools ?? ownDefinitions;
  const rowKept = new Set((snapshot?.mcp ?? []).map((tool) => tool.name));
  const extraNames = new Set(
    loaded.all.flatMap((tool) =>
      named.has(tool.name) || rowKept.has(tool.name) ? [] : [tool.name],
    ),
  );
  const mcp = resumeMcpTools(snapshot, loaded, extraNames);
  const mcpNames = new Set(mcp.map((tool) => tool.name));
  const extra = loaded.all.filter((tool) => extraNames.has(tool.name) && !mcpNames.has(tool.name));
  if (snapshot?.tools === undefined && extraNames.size === 0) return { tools, added: [] };

  const own = ownToolsOf(tools);
  const placeholder = own.find((tool) => tool.name === DEFERRED_TOOL_PLACEHOLDER);
  const ownNames = own.flatMap((tool) =>
    tool.name === DEFERRED_TOOL_PLACEHOLDER ? [] : [tool.name],
  );
  const ownSet = new Set(ownNames);
  const added = difference(ownNames, [...named.keys()]);
  const twice = intersection(
    added,
    extra.map((tool) => tool.name),
  );
  if (twice.length > 0) {
    throw new Error(
      `the session's latest ${SNAPSHOT_KIND} row lacks ${twice.join(", ")} of the model string's own tools, which the session also loaded through ${TOOL_SEARCH}; which declaration the harness sends is unmeasured (GAPS tool-order); run with --live`,
    );
  }

  // The row's tools grouped under the own tool each follows in the row, that own tool leading its group; those
  // before any own tool under none; an own tool the row lacks leads a group of its deferred self.
  let preceding: string | undefined;
  const groups = Map.groupBy(named, ([name]) => {
    if (ownSet.has(name)) preceding = name;

    return preceding;
  });
  const definitions = (key: string | undefined): JsonObject[] =>
    (groups.get(key) ?? []).map(([, definition]) => definition);
  const ownGroups = ownNames.map((name) =>
    named.has(name) ? definitions(name) : [{ [DEFER_LOADING]: true, ...ownDefinitions.get(name) }],
  );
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
        `the session's MCP tools (${keptNames}) ride after the own tools, and ${loadedNames},`,
        "loaded through ToolSearch outside the string's listing, has no measured place beside them",
        "(GAPS mcp-row-tool); run with --live",
      ].join(" "),
    );
  }
  const ordered = [...definitions(undefined), ...ownGroups.flat(), ...mcp];
  if (placeholder === undefined) return { tools: [...ordered, ...after], added };

  return { tools: ordered.toSpliced(-1, 0, ...after, placeholder), added };
}

/** A resume with tool search off: the string's own tools, each named, the snapshot row's definitions every sent tool takes, and the row's MCP tools the config file keeps. */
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
// `tool-order`): the string's own tools but ToolSearch and the placeholder, and every name of its deferred listing,
// in name order, each the row's definition, the binary's own for a name the row lacks (an own tool among them,
// GAPS `inline-own-tool`), which the profile's member request holds, then the row's MCP tools the config file
// keeps in name order (GAPS `mcp-row-tool`); a tool the row names beyond those is dropped. A profile without the
// member refuses, as does a name neither holds.
function inlineTools(
  { own, named, mcp }: InlineResume,
  listing: readonly string[],
  member: ReadonlyMap<string, JsonObject> | undefined,
): JsonObject[] {
  if (member === undefined) {
    throw new Error(
      `the session's latest ${SNAPSHOT_KIND} row lacks ${TOOL_SEARCH}, so the harness sends every tool inline as its own definition, and the profile keeps no ${INLINE_TOOLS_MEMBER} member with those definitions (GAPS inline-tools); run with --live`,
    );
  }

  const ownNames = own.flatMap((tool) =>
    tool.name === DEFERRED_TOOL_PLACEHOLDER || tool.name === TOOL_SEARCH ? [] : [tool.name],
  );
  const definitions: JsonObject[] = [];
  const missing: string[] = [];
  for (const name of union(ownNames, listing).toSorted()) {
    const definition = named.get(name) ?? member.get(name);
    if (definition === undefined) missing.push(name);
    else definitions.push(definition);
  }
  if (missing.length > 0) {
    throw new Error(
      `the session's latest ${SNAPSHOT_KIND} row lacks ${TOOL_SEARCH}, so the harness sends every tool inline, and lacks ${missing.join(", ")}, which the profile's ${INLINE_TOOLS_MEMBER} member lacks too (GAPS tool-order); run with --live`,
    );
  }

  return [...definitions, ...mcp.toSorted(byListedName)];
}

/** The resume's tool list: `inlineTools` where the row turned tool search off, which adds no tool, else `resumeTools`. */
export function toolListOf(
  tools: JsonValue | undefined,
  snapshot: Snapshot | undefined,
  inline: InlineResume | undefined,
  loaded: LoadedTools,
  deferred: DeferredListing,
  members: LiveRequests["members"],
): ResumeTools {
  if (inline !== undefined) {
    return { tools: inlineTools(inline, deferred.listing, memberToolsOf(members)), added: [] };
  }

  return resumeTools(tools, snapshot, loaded, new Set(deferred.names));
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
