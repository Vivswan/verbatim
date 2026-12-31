// What the example harness's tests share, all hand-authored: a profile that captures the script's framing, with
// the live bodies a probe of it would have kept; a document with one trajectory; the scripted turns the recorder
// answers with.

import { join } from "node:path";
import { outputFileSync } from "fs-extra/esm";
import { rootTrajectory } from "../../../../src/atif/document/model.ts";
import {
  ATIF_SCHEMA_VERSION,
  type AtifTrajectory,
  type Step,
} from "../../../../src/atif/document/records.ts";
import { rulesDigest } from "../../../../src/harnesses/contract/harness/rules.ts";
import type { SessionDocument } from "../../../../src/harnesses/contract/records/records.ts";
import { harness } from "../../../../src/harnesses/example/harness/harness.ts";
import {
  EXAMPLE_COMPACTION_PROMPT,
  EXAMPLE_HEAD,
  EXAMPLE_NAME,
  EXAMPLE_PROMPT,
  EXAMPLE_TOOLS,
  EXAMPLE_VERSION,
  HOOK_EVENT,
  HOOKS_FILE,
  SESSION_SUFFIX,
  SETTINGS_FILES,
  TOOLS_FILE,
} from "../../../../src/harnesses/example/harness/records.ts";
import { renderSessionFile } from "../../../../src/harnesses/example/session/write.ts";
import type { Scope } from "../../../../src/profile/settings/read/records.ts";
import { probeDigest } from "../../../../src/profile/store/digest.ts";
import {
  type LiveRequests,
  PROBE_MODEL,
  type Profile,
  profileOf,
} from "../../../../src/profile/store/records.ts";
import { readLog } from "../../../../src/recorder/log.ts";
import type { ScriptedTurn } from "../../../../src/recorder/records.ts";
import type { FunctionTool, Metrics, Request } from "../../../../src/request/records.ts";
import type { JsonObject } from "../../../../src/shared/json.ts";

/** The model every test's document names. */
export const MODEL = "example-model";

/** The session id every test's document carries. */
export const SESSION_ID = "sess-example";

/** The one-turn steps the example's tests write. */
export const HELLO_STEPS = [
  { source: "user", content: [{ type: "text", text: "Hello." }] },
] as const;

/** The path of the one field the example's file has no place for in the after-compaction member. */
export const COUNT_PATH = "steps[7].compaction.tokens_before";

/** A tool a home's tools file adds beside the script's own, as a harness's plugins add tools; a profile built in a bare home lacks it. */
export const HOME_TOOL: FunctionTool = {
  type: "function",
  name: "list_files",
  description: "List the files under the workspace.",
  parameters: { type: "object", properties: {} },
};

/** Write `text` as the tools file under `home`, where the script and a live run's laying find it; the file's path. */
export function writeToolsFile(home: string, text: string): string {
  return writeHomeFile(home, TOOLS_FILE, text);
}

/** The command the hooks file of the tests names: it prints one line, which the live prompt ends with. */
export const HOOK_COMMAND = "echo Hook says hello.";

/** What `HOOK_COMMAND` writes, the line a prompt ends with once the script ran it. */
export const HOOK_OUTPUT = "Hook says hello.\n";

/** The file `MARKER_COMMAND` leaves in the directory it runs in: present once the script ran the hook there, absent after a derive. */
export const HOOK_MARKER = "hook.ran";

/** A command that leaves `HOOK_MARKER` where it runs. Every command the tests name is shell builtins alone: the unit tier's PATH is a scratch bin of a few tools (run_tests.ts's UNIT_TOOLS), cat not among them. */
export const MARKER_COMMAND = `: > ${HOOK_MARKER}`;

/** A command that writes two lines to stderr and exits 3: the hook the script refuses before any post, on one line carrying the last of the two. */
export const FAILING_COMMAND = "echo warned >&2; echo failed >&2; exit 3";

/** What follows the file's path in the script's refusal of `FAILING_COMMAND`, which a live turn's failure carries whole. */
export const FAILING_TAIL = ": the SessionStart hook exited 3: failed";

/** The hooks file's text naming `command` under the one event. */
export function hooksText(command: string): string {
  return JSON.stringify({ [HOOK_EVENT]: command });
}

/** Write `text` as the hooks file under `home`, where the script, the derive and a live run's laying find it; the file's path. */
export function writeHooksFile(home: string, text: string): string {
  return writeHomeFile(home, HOOKS_FILE, text);
}

/** The hooks file texts the one reader refuses, for the script and the derive alike, each with what follows the file's path in the refusal. */
export const REFUSED_HOOKS_FILES: readonly [name: string, text: string, tail: string][] = [
  ["text that is not JSON", "{", " is not a hooks file: "],
  ["a JSON list", "[]", " is not a hooks file: "],
  ["an object naming no SessionStart", "{}", " is not a hooks file: "],
  [
    "an object with a member beside SessionStart",
    '{"SessionStart":"true","PreToolUse":"true"}',
    " is not a hooks file: ",
  ],
  ["a SessionStart that is not a string", '{"SessionStart":["true"]}', " is not a hooks file: "],
  ["an empty command", '{"SessionStart":""}', ": SessionStart names no command"],
];

function writeHomeFile(home: string, under: string, text: string): string {
  const file = join(home, under);
  outputFileSync(file, text);

  return file;
}

/** Write `text` as the settings file of `scope` under `root` (a home for the user scope, a workspace otherwise), where the script and a live run's laying find it; the file's path. */
export function writeSettingsFile(root: string, scope: Scope, text: string): string {
  const file = join(root, SETTINGS_FILES[scope].path);
  outputFileSync(file, text);

  return file;
}

/** The usage every scripted turn reports; the example's tests do not look at it. */
export const USAGE: Metrics = {
  input_tokens: 10,
  output_tokens: 2,
  cache_read_tokens: 0,
  cache_write_tokens: 0,
  reasoning_tokens: 0,
};

// The wire the script puts its two tools on, written by hand from the Anthropic Messages tool shape; the live
// comparison in the sandbox tests is what proves it is what the script sends.
const LIVE_TOOLS: readonly JsonObject[] = [
  {
    name: "read_file",
    description: "Read a text file by its path under the workspace.",
    input_schema: {
      type: "object",
      properties: { path: { type: "string" } },
      required: ["path"],
    },
  },
  {
    name: "search_file",
    description: "Find the lines of a text file under the workspace that contain a phrase.",
    input_schema: {
      type: "object",
      properties: { path: { type: "string" }, phrase: { type: "string" } },
      required: ["path", "phrase"],
    },
  },
];

/** The live requests a probe of the bare suite would keep: a user turn and a compaction under the script's head, the model as its marker. */
export const LIVE_REQUESTS: LiveRequests = {
  turn: {
    ...EXAMPLE_HEAD,
    body: {
      model: "{model}",
      max_tokens: 1024,
      system: EXAMPLE_PROMPT,
      tools: LIVE_TOOLS,
      messages: [{ role: "user", content: "Say hello." }],
    },
  },
  compact: {
    ...EXAMPLE_HEAD,
    body: {
      model: "{model}",
      max_tokens: 1024,
      system: EXAMPLE_PROMPT,
      tools: LIVE_TOOLS,
      messages: [{ role: "user", content: EXAMPLE_COMPACTION_PROMPT }],
    },
  },
  members: {},
  process: null,
};

/** The example's derive digest, read once: exampleProfile and the profile helpers are synchronous for their callers, and the digest is a parse under the installed typescript's own process. */
export const EXAMPLE_RULES_DIGEST = await rulesDigest(harness.name);

/** A turn that says `text` and stops. */
export function textTurn(text: string): ScriptedTurn {
  return { text, tool_calls: [], stop: "end_turn", usage: USAGE };
}

/** A turn that calls read_file on `path` under the id call_1 and stops for the tool. */
export function readFileTurn(path: string): ScriptedTurn {
  return {
    text: "Reading it.",
    tool_calls: [{ id: "call_1", name: "read_file", arguments: { path } }],
    stop: "tool_use",
    usage: USAGE,
  };
}

/** A profile that captured the script's framing from the bare suite, with `request` as the live bodies kept. */
export function exampleProfile(request: LiveRequests = LIVE_REQUESTS): Profile {
  return profileOf(
    {
      harness: { name: EXAMPLE_NAME, version: EXAMPLE_VERSION },
      model: PROBE_MODEL,
      binary: "script.ts",
      os: "linux 6.0",
      built_at: "2026-01-02T00:00:00Z",
      probe_digest: probeDigest(harness, PROBE_MODEL),
      rules_digest: EXAMPLE_RULES_DIGEST,
      fence: "none",
      prompt: { text: EXAMPLE_PROMPT, slots: [], unstable: [] },
      tools: EXAMPLE_TOOLS,
      wrapping: {
        first_turn: { blocks_before: [], text: { prefix: "", suffix: "" }, blocks_after: [] },
        tool_result: { prefix: "", suffix: "" },
        compaction_prompt: EXAMPLE_COMPACTION_PROMPT,
      },
      request,
      exemplars: {},
      side_calls: [],
      model_labels: [],
      unstable_leaves: [],
      owned_leaves: [],
      settings: null,
      sessions: {
        turn: "session-fixture",
        compact: request.compact === null ? null : "session-fixture-compaction",
        members: {},
        process: null,
      },
    },
    { slots: [], unstable: [], open: [], unverified: [], settled: [] },
  );
}

/** A document with one session and one trajectory holding `steps`, naming `model`, or no model for null. */
export function documentWith(steps: readonly Step[], model: string | null = MODEL): AtifTrajectory {
  const agent =
    model === null ? { name: "example-agent" } : { name: "example-agent", model: { name: model } };

  return {
    meta: { schema_version: ATIF_SCHEMA_VERSION, document_type: "trajectories" },
    sessions: [{ type: "session", session_id: SESSION_ID, session: {} }],
    trajectories: [
      {
        type: "trajectory",
        session_id: SESSION_ID,
        trajectory_id: "traj-example",
        trajectory: { agent },
        steps,
      },
    ],
    extensions: [],
  };
}

/** A session document over `documentWith`'s trajectory, with no blobs. */
export function sessionWith(steps: readonly Step[], model: string | null = MODEL): SessionDocument {
  return { trajectory: documentWith(steps, model), blobs: new Map() };
}

/** A session-only document: `documentWith`'s session record and no trajectory, which every writer refuses. */
export function sessionOnly(): AtifTrajectory {
  return { ...documentWith([]), trajectories: [] };
}

/**
 * The session-only document as a session file under `dir`, named by its session id as the store lays it, and its
 * path: hand-authored, since no writer writes one.
 */
export function sessionOnlyFile(dir: string): string {
  const file = { home: dir, document: { trajectory: sessionOnly(), blobs: new Map() } };

  return writeHomeFile(
    dir,
    `${SESSION_ID}${SESSION_SUFFIX}`,
    renderSessionFile(file, EXAMPLE_VERSION),
  );
}

/**
 * The parsed request of every call in a requests.jsonl, each of which must have got a scripted turn.
 *
 * @throws {Error} a call got anything but a scripted turn
 */
export async function scriptedRequests(log: string): Promise<Request[]> {
  return (await readLog(log)).map((call) => {
    if (call.answer !== "scripted") {
      throw new Error(`a call was answered ${call.answer}, not scripted: ${call.body}`);
    }

    return call.request;
  });
}

/** `document` with `cwd` recorded as its root trajectory's first environment, wherever the root sits in the list: how a trajectory claims a cwd. */
export function withRecordedCwd(document: AtifTrajectory, cwd: string): AtifTrajectory {
  const root = rootTrajectory(document);

  return {
    ...document,
    trajectories: document.trajectories.map((record) =>
      record === root
        ? { ...record, trajectory: { ...record.trajectory, environments: [{ cwd }] } }
        : record,
    ),
  };
}

/**
 * A document with two session records: the first carrying every field the schema offers, the times and the rollup
 * as declared and a foreign namespace, the second a bare title.
 */
export function withSessionRecords(steps: readonly Step[]): AtifTrajectory {
  return {
    ...documentWith(steps),
    sessions: [
      {
        type: "session",
        session_id: SESSION_ID,
        session: {
          title: "A title",
          principal: { identifier: "example-user" },
          tags: ["example"],
          extensions: { "com.example.vendor": { example: true } },
          start_time: "2026-03-05T01:00:00.000Z",
          end_time: "2026-03-05T03:00:00.000Z",
          final_metrics: { total_steps: 99 },
        },
      },
      { type: "session", session_id: "a-second-session", session: { title: "A second record" } },
    ],
  };
}
