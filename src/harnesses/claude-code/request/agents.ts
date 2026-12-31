// The agent listing Claude Code puts in its system turn, computed from the placement as the harness computes it:
// the workspace's `.claude/agents/*.md`, then the config directory's `agents/*.md`, a name listed once under its
// first root, merged with the agents the binary itself bundles and sorted by name with letter case aside. Each
// entry is the frontmatter's name and description, then the tools it may use: its allow list, else everything but
// its deny list, else everything. Every rule here is what the 2.1.353 binary showed on a placement authored for it;
// the sub-agents page names the files and the fields and not the rendering.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { differenceBy, uniqBy } from "es-toolkit";
import { isDirectorySync } from "../../../shared/fs.ts";
import type { Placement } from "../../contract/records.ts";
import { compareListedNames } from "../harness/records.ts";
import { FRONTMATTER, fieldsOf } from "./frontmatter.ts";

/** The personal agents directory under the config directory. */
export const CONFIG_AGENTS_DIR = "agents";

const WORKSPACE_AGENTS_DIR = join(".claude", "agents");
const AGENT_SUFFIX = ".md";
const HEADER = "Available agent types for the Agent tool:\n";
const ENTRY_PREFIX = "- ";
const TOOLS_KEY = "tools";
const DISALLOWED_TOOLS_KEY = "disallowedTools";
const ALL_TOOLS = "All tools";
const EXCEPT = "All tools except ";
const ENTRY = /^- (?<name>[^:]+): /;

/** One agent as the listing names it. */
interface Agent {
  readonly name: string;
  readonly line: string;
}

/** The agent listing recomputed for a placement: the system turn's text with it, and the types it names in order; a text without a listing comes back as it is, with no types. */
export interface AgentListing {
  readonly text: string;
  readonly types: readonly string[];
}

// A tool list is a comma-separated string or a YAML list; empty is none given.
function toolNames(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String).filter((name) => name !== "");
  if (typeof value !== "string") return [];

  return value
    .split(",")
    .map((name) => name.trim())
    .filter((name) => name !== "");
}

function toolsText(fields: Record<string, unknown>): string {
  const allowed = toolNames(fields[TOOLS_KEY]);
  if (allowed.length > 0) return allowed.join(", ");

  const denied = toolNames(fields[DISALLOWED_TOOLS_KEY]);

  return denied.length > 0 ? `${EXCEPT}${denied.join(", ")}` : ALL_TOOLS;
}

/** The agent an agent file declares: frontmatter `name` or `fallback`, its description as given, and its tools. */
export function agentOfText(text: string, fallback: string): Agent {
  const match = FRONTMATTER.exec(text);
  const fields = (match === null ? {} : fieldsOf(match[1] ?? "")) ?? {};
  const name = typeof fields.name === "string" ? fields.name : fallback;
  const description = typeof fields.description === "string" ? fields.description : "";

  return { name, line: `${ENTRY_PREFIX}${name}: ${description} (Tools: ${toolsText(fields)})` };
}

// A regular file at the folder's path lists nothing, as a missing folder does.
function agentsIn(root: string): Agent[] {
  if (!isDirectorySync(root)) return [];

  const agents: Agent[] = [];
  for (const file of readdirSync(root)) {
    const path = join(root, file);
    if (!file.endsWith(AGENT_SUFFIX)) continue;
    if (statSync(path, { throwIfNoEntry: false })?.isFile() !== true) continue;

    agents.push(agentOfText(readFileSync(path, "utf8"), basename(file, AGENT_SUFFIX)));
  }

  return agents;
}

/** The agents the placement holds as the harness lists them: the workspace's, then the config directory's, a name listed once under its first root. */
export function placementAgents(placement: Placement): Agent[] {
  return uniqBy(
    [
      ...agentsIn(join(placement.tree, WORKSPACE_AGENTS_DIR)),
      ...agentsIn(join(placement.home, CONFIG_AGENTS_DIR)),
    ],
    (agent) => agent.name,
  );
}

// An entry runs from its dash to the next entry's: a description over several lines stays with its agent.
function entriesOf(lines: readonly string[]): Agent[] {
  const entries: Agent[] = [];
  for (const line of lines) {
    const name = ENTRY.exec(line)?.groups?.name;
    const last = entries.at(-1);
    if (name !== undefined || last === undefined) entries.push({ name: name ?? "", line });
    else entries[entries.length - 1] = { ...last, line: `${last.line}\n${line}` };
  }

  return entries;
}

/** The listing in a system turn's text: where it starts, its entries, and the lines after it; none without the header. */
interface Listing {
  readonly start: number;
  readonly entries: Agent[];
  readonly rest: string[];
}

function listingOf(text: string): Listing | undefined {
  const start = text.indexOf(HEADER);
  if (start === -1) return undefined;

  const lines = text.slice(start + HEADER.length).split("\n");
  const count = lines.indexOf("");

  return {
    start,
    entries: entriesOf(count === -1 ? lines : lines.slice(0, count)),
    rest: count === -1 ? [] : lines.slice(count),
  };
}

/**
 * `text`, a system turn cloned from the profile, with its agent listing recomputed for `placement`: the placement's
 * agents and the bundled ones, by name with letter case aside, and the types that listing names, taken from the
 * merged entries (a description may hold a blank line, where a reparse of the rendered lines would stop short).
 * Text without a listing is returned as it is, with no types.
 */
export function agentListingOf(text: string, placement: Placement): AgentListing {
  const listing = listingOf(text);
  if (listing === undefined) return { text, types: [] };

  const own = placementAgents(placement);
  const bundled = differenceBy(listing.entries, own, (agent) => agent.name);
  const entries = [...own, ...bundled].sort((a, b) => compareListedNames(a.name, b.name));
  const lines = [...entries.map((agent) => agent.line), ...listing.rest];

  return {
    text: `${text.slice(0, listing.start)}${HEADER}${lines.join("\n")}`,
    types: entries.map((agent) => agent.name),
  };
}
