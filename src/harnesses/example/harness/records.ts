// The example harness's constants and shapes: its name and version, the environment it reads, where it keeps
// sessions, the prompt, tools, and compaction prompt its script sends, which a profile built from it captures, and
// the shape its file spells a document in.

import { join } from "node:path";
import type { AtifTrajectory, Step } from "../../../atif/document/records.ts";
import type { Scope } from "../../../profile/settings/read/records.ts";
import { anthropic } from "../../../request/anthropic.ts";
import type { FunctionTool, HarnessId, Head, Tool } from "../../../request/records.ts";
import type { PlacementPath, SessionDocument } from "../../contract/records/records.ts";
import verified from "./verified-version.json" with { type: "json" };

/** The CLI's name for the harness and its folder. */
export const EXAMPLE_NAME = "example";

/** The version the shipped script reports, from verified-version.json as every plug-in keeps its own. */
export const EXAMPLE_VERSION = verified.version;

/** The shipped script, named by its path under src/ without the extension, as the sandbox resolves one. */
export const EXAMPLE_SCRIPT = "harnesses/example/launch/script";

/** The environment variable naming the endpoint's base URL, which the script appends `/v1/messages` to. */
export const ENDPOINT_VAR = "EXAMPLE_ENDPOINT";

/** The environment variable carrying the endpoint's key, which every request sends under the header `KEY_HEADER_VAR` names. */
export const KEY_VAR = "EXAMPLE_KEY";

/** The environment variable naming the header the key goes under: `x-api-key`, or `authorization` as `Bearer <key>`. */
export const KEY_HEADER_VAR = "EXAMPLE_KEY_HEADER";

/** The environment variable carrying the endpoint's extra headers as one JSON object of lines; absent is none. */
export const HEADERS_VAR = "EXAMPLE_HEADERS";

/** The environment variable naming the model every request asks for, over the session's own; a session naming none keeps it. */
export const MODEL_VAR = "EXAMPLE_MODEL";

/** Where sessions live under a home. */
export const SESSIONS_DIR = join(".example", "sessions");

/** What a session file's name ends in; the rest is the session id. */
export const SESSION_SUFFIX = ".json";

/** What a session id may be: one path segment of plain characters, so it names a file and nothing beyond it. */
export const SESSION_ID_GRAMMAR = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** The file under a home whose function tools the script offers beside its own, as a harness's plugins add tools; none when absent. */
export const TOOLS_FILE = join(".example", "tools.json");

/** The file under a home naming the one command the script starts outside the process at a live turn, as a harness starts its hooks; none when absent. */
export const HOOKS_FILE = join(".example", "hooks.json");

/** The hooks file's one member, the event the command runs at: the start of a turn, before the first post; the key the derive's refusal names. */
export const HOOK_EVENT = "SessionStart";

/** The settings files the script reads by scope, in the order their keys merge (a later file's over an earlier one's): the user's under the home, the project's and the user's own for the project under the workspace. */
export const SETTINGS_FILES: Readonly<Record<Scope, PlacementPath>> = {
  user: { root: "home", path: join(".example", "settings.json") },
  project: { root: "workspace", path: join(".example", "settings.json") },
  local: { root: "workspace", path: join(".example", "settings.local.json") },
};

/** The heading the script's settings report opens with on stderr in text output mode, each file it did not load on an indented line under it. */
export const SETTINGS_NOT_LOADED = "Settings not loaded:";

/** The script's output modes: `json` prints its answers alone, `text` prints its settings report on stderr beside them; the request is the same. */
export type OutputMode = "json" | "text";

/** Every output mode, as the `--output` flag names them. */
export const OUTPUT_MODES: readonly OutputMode[] = ["json", "text"];

/** What a user text the script answers itself opens with, as a harness answers its slash commands: no model call, the session untouched. */
export const LOCAL_COMMAND_PREFIX = "/";

/** The workspace file whose text the script appends to its prompt when present. */
export const AGENTS_FILE = "AGENTS.md";

/** The prompt every request opens with. */
export const EXAMPLE_PROMPT =
  "You are the example harness. Answer in one short sentence; read a file with read_file when asked about one.";

/** The label of the line under the prompt naming the workspace's directories, as a harness's context names its working tree's state; absent where the workspace holds none. */
export const EXAMPLE_DIRECTORIES_LABEL = "Directories: ";

/** The label of the day line a dated example prints under its prompt (the unit tier's dated script); the shipped script prints no day, so the label is the site the declaration names. */
export const EXAMPLE_DAY_LABEL = "Today: ";

/** The user message a compaction turn ends with. */
export const EXAMPLE_COMPACTION_PROMPT =
  "Summarize the conversation so far in one paragraph. The summary replaces it.";

/** The output budget every request asks for. */
export const EXAMPLE_MAX_TOKENS = 1024;

/**
 * The head the script sends every request under: no query, the dialect's content type, and the API version it
 * speaks; the key rides beside them and no record keeps it. The script posts through node's http client, which
 * adds the connection's own headers alone, so a profile built from it measures this head and nothing more.
 */
export const EXAMPLE_HEAD: Head = {
  query: "",
  headers: { "content-type": anthropic.contentType, "anthropic-version": "2023-06-01" },
};

/** The tool the script offers and runs first: a file's text. */
export const READ_FILE_TOOL: FunctionTool = {
  type: "function",
  name: "read_file",
  description: "Read a text file by its path under the workspace.",
  parameters: {
    type: "object",
    properties: { path: { type: "string" } },
    required: ["path"],
  },
};

/** The second tool the script offers and runs: the lines of a file that hold a phrase. */
export const SEARCH_FILE_TOOL: FunctionTool = {
  type: "function",
  name: "search_file",
  description: "Find the lines of a text file under the workspace that contain a phrase.",
  parameters: {
    type: "object",
    properties: { path: { type: "string" }, phrase: { type: "string" } },
    required: ["path", "phrase"],
  },
};

/** The tools the script offers on its own, before the home's tools file adds to them. */
export const EXAMPLE_TOOLS: readonly Tool[] = [READ_FILE_TOOL, SEARCH_FILE_TOOL];

/** One session as the store keeps it: the home it was written under, and the document with its blobs. */
export interface SessionFile {
  readonly home: string;
  readonly document: SessionDocument;
}

/** What frames a request around the trajectory: whose it is, its prompt, its tools, and its compaction prompt. */
export interface Framing {
  readonly harness: HarnessId;
  readonly prompt: string;
  readonly tools: readonly Tool[];
  readonly compactionPrompt: string;
}

// A step as the file spells it: its compaction without the count the script never measures.
function storedStep(step: Step): Step {
  if (step.compaction?.tokens_before === undefined) return step;

  const { tokens_before: _count, ...compaction } = step.compaction;

  return { ...step, compaction };
}

/**
 * The document as the file spells it, written and read alike: every step's compaction without `tokens_before`,
 * the one field the writer refuses (`unsupportedFields`), so a document that passes the walk is spelled as given.
 */
export function storedTrajectory(trajectory: AtifTrajectory): AtifTrajectory {
  return {
    ...trajectory,
    trajectories: trajectory.trajectories.map((record) => ({
      ...record,
      steps: record.steps.map(storedStep),
    })),
  };
}

/** What the script puts in `metadata.user_id` in `--turns` mode, so a request of one process tells itself apart from a resume's on the wire. */
export const TURNS_MODE = "one process";
