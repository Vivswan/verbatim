// The documents with no store behind them that the opencode tests share: the foreign one the differentials and
// the field census edit (one a user could hand to `to` with no extension of ours on it and every optional field
// the store carries present, so an edit of each is driven through to(from()) and the census sees each carried
// field on a document), the fresh one the writer tests hand to `to`, and the one whose results run past the
// store's output limits, with the cut each result takes spelled by hand from the fenced measurement (gaps
// `tool-output`), never from the writer's own rule.
import { sha256Urn } from "../../../../src/atif/document/blobs.ts";
import type { AtifTrajectory, Step } from "../../../../src/atif/document/records.ts";
import type { SessionDocument } from "../../../../src/harnesses/contract/records/records.ts";
import { harness } from "../../../../src/harnesses/opencode/harness/harness.ts";
import { fixtureProfile } from "../../../helpers/profile/fixtures.ts";

/** The workspace every foreign document names. */
export const WORKSPACE = "/home/example/project";

// A document with no mark of ours is written fresh, so its session row takes the planted profile's version, the
// plug-in's verified one, and reads back under it.
const WRITTEN_VERSION = fixtureProfile(harness).harness.version;

/** A one-pixel PNG, base64, the attachment the documents carry. */
export const PIXEL =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAADElEQVR4nGNgYGAAAAAEAAH2FzhVAAAAAElFTkSuQmCC";

/** A document a user could hand to `to`: every optional field present, an agent provider unlike the plug-in's, an assistant error, and a failed call. */
export function foreignDocument(): SessionDocument {
  const bytes = new Uint8Array(Buffer.from(PIXEL, "base64"));
  const digest = sha256Urn(bytes);
  const trajectory: AtifTrajectory = {
    meta: { schema_version: "ATIF-v2.0", document_type: "trajectories" },
    sessions: [
      {
        type: "session",
        session_id: "ses_foreign0000000000000000001",
        session: { title: "foreign", start_time: "2026-02-01T08:00:00.000Z" },
      },
    ],
    trajectories: [
      {
        type: "trajectory",
        session_id: "ses_foreign0000000000000000001",
        trajectory_id: "ses_foreign0000000000000000001",
        trajectory: {
          title: "foreign",
          start_time: "2026-02-01T08:00:00.000Z",
          agent: {
            name: "opencode",
            version: WRITTEN_VERSION,
            model: { name: "example-model", provider: "other-provider" },
          },
          environments: [{ cwd: WORKSPACE }],
        },
        steps: [
          {
            source: "user",
            start_time: "2026-02-01T08:00:00.000Z",
            content: [
              { type: "text", text: "Look at this." },
              {
                type: "image",
                source: {
                  digest,
                  media_type: "image/png",
                  size_bytes: bytes.byteLength,
                  filename: "dot.png",
                },
              },
            ],
          },
          {
            source: "agent",
            agent_name: "build",
            start_time: "2026-02-01T08:00:01.000Z",
            model: { name: "example-model", provider: "anthropic" },
            content: [
              { type: "text", text: "Checking." },
              { type: "action", action_id: "call_a" },
              { type: "action", action_id: "call_b" },
              { type: "action", action_id: "call_c" },
            ],
            actions: [
              {
                action_id: "call_a",
                name: "shell",
                arguments: { command: "printf hi" },
                output: [{ type: "text", text: "hi" }],
                start_time: "2026-02-01T08:00:01.200Z",
                end_time: "2026-02-01T08:00:01.400Z",
              },
              {
                action_id: "call_b",
                name: "read",
                arguments: { path: "/home/example/project/missing.txt" },
                errored: true,
                error: { code: "tool.execution", message: "File not found" },
                start_time: "2026-02-01T08:00:01.500Z",
                end_time: "2026-02-01T08:00:01.600Z",
              },
              {
                action_id: "call_c",
                name: "glob",
                arguments: { pattern: "*" },
                output: [{ type: "text", text: "dot.png" }],
                start_time: "2026-02-01T08:00:01.700Z",
                end_time: "2026-02-01T08:00:01.800Z",
              },
            ],
            metrics: {
              input_tokens: 700,
              output_tokens: 8,
              reasoning_tokens: 2,
              cache_read_tokens: 100,
              cache_write_tokens: 50,
              cost_usd: 0.01,
            },
            end_time: "2026-02-01T08:00:02.000Z",
            stop_reason: "tools",
          },
          {
            source: "agent",
            agent_name: "build",
            start_time: "2026-02-01T08:00:03.000Z",
            model: { name: "example-model", provider: "anthropic" },
            metrics: {
              input_tokens: 10,
              output_tokens: 0,
            },
            end_time: "2026-02-01T08:00:03.500Z",
            stop_reason: "errored",
            error: { code: "provider.transport", message: "connection reset" },
          },
          {
            source: "user",
            start_time: "2026-02-01T08:00:04.000Z",
            content: [{ type: "text", text: "Again." }],
          },
          {
            source: "system",
            start_time: "2026-02-01T08:00:04.100Z",
            compaction: { trigger: "auto" },
            metrics: {
              input_tokens: 400,
              output_tokens: 12,
            },
            error: { code: "compaction.failed", message: "off template" },
          },
          {
            source: "system",
            start_time: "2026-02-01T08:00:04.200Z",
            compaction: { trigger: "auto", summary: "## Objective\n- Look at the dot." },
            metrics: {
              input_tokens: 410,
              output_tokens: 20,
            },
          },
          {
            source: "agent",
            agent_name: "build",
            start_time: "2026-02-01T08:00:05.000Z",
            model: { name: "example-model", provider: "anthropic" },
            content: [{ type: "text", text: "A dot." }],
            metrics: {
              input_tokens: 120,
              output_tokens: 3,
            },
            end_time: "2026-02-01T08:00:05.500Z",
            stop_reason: "completed",
          },
        ],
      },
    ],
    extensions: [],
  };
  return { trajectory, blobs: new Map([[digest, bytes]]) };
}

/** A document a user could hand to `to` with no extension of ours on it. */
export const FRESH_TRAJECTORY: AtifTrajectory = {
  meta: { schema_version: "ATIF-v2.0", document_type: "trajectories" },
  sessions: [
    {
      type: "session",
      session_id: "ses_fresh00000000000000000000001",
      session: { start_time: "2026-02-01T08:00:00.000Z" },
    },
  ],
  trajectories: [
    {
      type: "trajectory",
      session_id: "ses_fresh00000000000000000000001",
      trajectory_id: "ses_fresh00000000000000000000001",
      trajectory: {
        start_time: "2026-02-01T08:00:00.000Z",
        agent: {
          name: "opencode",
          version: WRITTEN_VERSION,
          model: { name: "example-model", provider: "anthropic" },
        },
        environments: [{ cwd: WORKSPACE }],
      },
      steps: [
        {
          source: "user",
          start_time: "2026-02-01T08:00:00.000Z",
          content: [{ type: "text", text: "Say hi." }],
        },
        {
          source: "agent",
          agent_name: "build",
          start_time: "2026-02-01T08:00:01.000Z",
          model: { name: "example-model", provider: "anthropic" },
          content: [
            { type: "text", text: "Checking." },
            { type: "action", action_id: "call_shell_1" },
          ],
          actions: [
            {
              action_id: "call_shell_1",
              name: "shell",
              arguments: { command: "printf hi" },
              output: [{ type: "text", text: "hi" }],
              start_time: "2026-02-01T08:00:01.200Z",
              end_time: "2026-02-01T08:00:01.400Z",
            },
          ],
          metrics: {
            input_tokens: 500,
            output_tokens: 8,
          },
          end_time: "2026-02-01T08:00:02.000Z",
          stop_reason: "tools",
        },
        {
          source: "agent",
          agent_name: "build",
          start_time: "2026-02-01T08:00:03.000Z",
          model: { name: "example-model", provider: "anthropic" },
          content: [{ type: "text", text: "hi" }],
          metrics: {
            input_tokens: 520,
            output_tokens: 2,
          },
          end_time: "2026-02-01T08:00:04.000Z",
          stop_reason: "completed",
        },
      ],
    },
  ],
  extensions: [],
};

export const FRESH: SessionDocument = { trajectory: FRESH_TRAJECTORY, blobs: new Map() };

/** The lines of a log past the store's line limit (2000 at 2.7.0): one number per line. */
const LOG_LINES: readonly string[] = Array.from({ length: 2100 }, (_, index) => String(index + 1));

/** The log whole, as `seq 1 2100` prints it. */
export const WHOLE_LOG = `${LOG_LINES.join("\n")}\n`;

/** One line past the store's byte limit (50 KiB at 2.7.0), as a read of a minified file gives it. */
export const WIDE_LINE = `wide ${"x".repeat(60_000)}\n`;

/** The stored text of a log cut to `note`: the first thousand lines, the note, the last thousand, a blank line between each and no trailing newline. */
function storedLog(note: string): string {
  return [LOG_LINES.slice(0, 1000).join("\n"), note, LOG_LINES.slice(1100).join("\n")].join("\n\n");
}

/** The note the harness stores for the log, measured on a 2100-line shell result: the lines and bytes cut, and `file`. */
function logNote(file: string): string {
  return `[lines 1001-1100 of 2100 cut (500 bytes); full output saved to ${file}]`;
}

/** The text the harness stores for the log, measured on a 2100-line shell result. */
export function cutLog(file: string): string {
  return storedLog(logNote(file));
}

/** The text the harness stores when the cut log over `recorded` is itself the result, by the rule measured on the log: 2003 lines, the thousand either side kept, the cut the note line and the newline before and the two after it. */
export function cutExcerpt(recorded: string, file: string): string {
  return storedLog(
    `[lines 1001-1003 of 2003 cut (${logNote(recorded).length + 3} bytes); full output saved to ${file}]`,
  );
}

/** The text the harness stores for the wide line, measured on a 60000-byte single-line result: 25600 bytes either side of the note, the trailing newline gone, the cut rounded to kilobytes. */
export function cutWide(file: string): string {
  return [
    WIDE_LINE.slice(0, 25_600),
    `[part of line 1 of 1 cut (9 KB); full output saved to ${file}]`,
    WIDE_LINE.slice(WIDE_LINE.length - 25_600, WIDE_LINE.length - 1),
  ].join("\n\n");
}

/** The call ids of the long-results document, each call after the one before it. */
export const LONG_CALLS = {
  shell: "call_log_1",
  wide: "call_wide_1",
  short: "call_short_1",
} as const;

function resultStep(
  at: number,
  text: string,
  call: {
    readonly id: string;
    readonly name: string;
    readonly args: Record<string, string>;
    readonly output: string;
  },
): Step {
  const start = `2026-02-01T08:00:${String(at).padStart(2, "0")}.000Z`;

  return {
    source: "agent",
    agent_name: "build",
    start_time: start,
    model: { name: "example-model", provider: "anthropic" },
    content: [
      { type: "text", text },
      { type: "action", action_id: call.id },
    ],
    actions: [
      {
        action_id: call.id,
        name: call.name,
        arguments: call.args,
        output: [{ type: "text", text: call.output }],
        start_time: `2026-02-01T08:00:${String(at).padStart(2, "0")}.200Z`,
        end_time: `2026-02-01T08:00:${String(at).padStart(2, "0")}.400Z`,
      },
    ],
    metrics: { input_tokens: 500, output_tokens: 8 },
    end_time: `2026-02-01T08:00:${String(at + 1).padStart(2, "0")}.000Z`,
    stop_reason: "tools",
  };
}

/** A document from elsewhere whose results run past the limits: a shell command's log past the line limit, a read past the byte limit, and a short read beside them. */
export const LONG_RESULTS_TRAJECTORY: AtifTrajectory = {
  meta: { schema_version: "ATIF-v2.0", document_type: "trajectories" },
  sessions: [
    {
      type: "session",
      session_id: "ses_long000000000000000000000001",
      session: { start_time: "2026-02-01T08:00:00.000Z" },
    },
  ],
  trajectories: [
    {
      type: "trajectory",
      session_id: "ses_long000000000000000000000001",
      trajectory_id: "ses_long000000000000000000000001",
      trajectory: {
        start_time: "2026-02-01T08:00:00.000Z",
        agent: {
          name: "opencode",
          version: WRITTEN_VERSION,
          model: { name: "example-model", provider: "anthropic" },
        },
        environments: [{ cwd: WORKSPACE }],
      },
      steps: [
        {
          source: "user",
          start_time: "2026-02-01T08:00:00.000Z",
          content: [{ type: "text", text: "Show me the log, the bundle and the note." }],
        },
        resultStep(1, "Printing the log.", {
          id: LONG_CALLS.shell,
          name: "shell",
          args: { command: "seq 1 2100" },
          output: WHOLE_LOG,
        }),
        resultStep(3, "Reading the bundle.", {
          id: LONG_CALLS.wide,
          name: "read",
          args: { path: `${WORKSPACE}/bundle.min.js` },
          output: WIDE_LINE,
        }),
        resultStep(5, "Reading the note.", {
          id: LONG_CALLS.short,
          name: "read",
          args: { path: `${WORKSPACE}/notes.txt` },
          output: "1: a short note\n",
        }),
        {
          source: "agent",
          agent_name: "build",
          start_time: "2026-02-01T08:00:07.000Z",
          model: { name: "example-model", provider: "anthropic" },
          content: [{ type: "text", text: "The log has 2100 lines." }],
          metrics: { input_tokens: 520, output_tokens: 6 },
          end_time: "2026-02-01T08:00:08.000Z",
          stop_reason: "completed",
        },
      ],
    },
  ],
  extensions: [],
};

export const LONG_RESULTS: SessionDocument = {
  trajectory: LONG_RESULTS_TRAJECTORY,
  blobs: new Map(),
};
