// The documents with no store behind them that the opencode tests share: the foreign one the differentials and
// the field census edit (one a user could hand to `to` with no extension of ours on it and every optional field
// the store carries present, so an edit of each is driven through to(from()) and the census sees each carried
// field on a document), and the fresh one the writer tests hand to `to`.
import { sha256Urn } from "../../../../src/atif/document/blobs.ts";
import type { AtifTrajectory } from "../../../../src/atif/document/records.ts";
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
