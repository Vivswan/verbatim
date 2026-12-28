// The request's scratch placement is a temp root the command owns, and the ATIF reader's blobs reach the plug-in
// through sessionOf: a setup that fails after the root exists and leaves it behind is the leak the house rule
// names, and a tool argument that merely looks like a blob reference must never be read as one.
import { expect, test } from "bun:test";
import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AtifFile } from "../../src/atif/read.ts";
import {
  ATIF_SCHEMA_VERSION,
  type AtifTrajectory,
  type Sha256Urn,
} from "../../src/atif/records.ts";
import { placementOf, sessionOf } from "../../src/cli/util.ts";
import { tmpRoot } from "./tmp-root.ts";

const MEDIA =
  "urn:sha256:1111111111111111111111111111111111111111111111111111111111111111" as Sha256Urn;
const ARGUMENT =
  "urn:sha256:2222222222222222222222222222222222222222222222222222222222222222" as Sha256Urn;
// One truncation blob per Modifiable owner the schema has, each with its own digest, so the walk that forgets an
// owner drops a known digest.
const OWNERS = ["trajectory", "agent", "subagent", "step", "part", "action", "output"] as const;

function digestFor(owner: (typeof OWNERS)[number]): Sha256Urn {
  const index = OWNERS.indexOf(owner) + 3;
  return `urn:sha256:${String(index).repeat(64)}` as Sha256Urn;
}

function truncated(owner: (typeof OWNERS)[number]) {
  return {
    modified_fields: {
      text: { truncation: { blob: { digest: digestFor(owner), media_type: "text/plain" } } },
    },
  };
}

function documentWithEveryOwner(): AtifTrajectory {
  return {
    meta: { schema_version: ATIF_SCHEMA_VERSION, document_type: "trajectories" },
    sessions: [],
    trajectories: [
      {
        type: "trajectory",
        trajectory_id: "t",
        trajectory: {
          ...truncated("trajectory"),
          agent: {
            name: "a",
            ...truncated("agent"),
            subagents: [{ name: "s", ...truncated("subagent") }],
          },
        },
        steps: [
          {
            source: "agent",
            ...truncated("step"),
            content: [{ type: "text", text: "x", ...truncated("part") }],
            actions: [
              {
                action_id: "c",
                name: "tool",
                ...truncated("action"),
                output: [{ type: "text", text: "y", ...truncated("output") }],
              },
            ],
          },
        ],
      },
    ],
    extensions: [],
  };
}

function fileOf(document: AtifTrajectory, has: (digest: Sha256Urn) => boolean): AtifFile {
  return {
    document,
    warnings: [],
    format: "atif-v2",
    blobs: { get: (digest: Sha256Urn) => (has(digest) ? new Uint8Array([1]) : undefined) },
  } as unknown as AtifFile;
}

function documentWith(): AtifTrajectory {
  return {
    meta: { schema_version: ATIF_SCHEMA_VERSION, document_type: "trajectories" },
    sessions: [],
    trajectories: [
      {
        type: "trajectory",
        trajectory_id: "t",
        trajectory: { agent: { name: "a" } },
        steps: [
          {
            source: "agent",
            content: [{ type: "image", source: { digest: MEDIA, media_type: "image/png" } }],
            actions: [{ action_id: "c", name: "tool", arguments: { digest: ARGUMENT } }],
          },
        ],
      },
    ],
    extensions: [],
  };
}

test("a scratch placement makes its two directories and removes the root when disposed", async () => {
  using root = tmpRoot("verbatim-util-");

  const placement = await placementOf(undefined, undefined);

  expect(readdirSync(placement.home)).toEqual([]);
  expect(readdirSync(placement.workspace)).toEqual([]);
  expect(root.entries().length).toBe(1);
  await placement[Symbol.asyncDispose]();
  expect(root.entries()).toEqual([]);
});

test("a home that is a regular file fails the setup, and the scratch root made before it is gone", async () => {
  using root = tmpRoot("verbatim-util-");
  const file = join(root.path, "not-a-directory");
  writeFileSync(file, "");

  await expect(placementOf(file, undefined)).rejects.toThrow();
  expect(root.entries()).toEqual(["not-a-directory"]);
});

test("every Modifiable owner's truncation blob is collected: a walk that forgets one drops its digest", () => {
  const session = sessionOf(fileOf(documentWithEveryOwner(), () => true));

  expect([...session.blobs.keys()].sort()).toEqual(OWNERS.map(digestFor).sort());
});

test("sessionOf takes the blobs the media sources name and never reads a tool argument as one", () => {
  const asked: Sha256Urn[] = [];
  const file = {
    document: documentWith(),
    warnings: [],
    format: "atif-v2",
    blobs: {
      get: (digest: Sha256Urn) => {
        asked.push(digest);
        return digest === MEDIA ? new Uint8Array([1]) : undefined;
      },
    },
  } as unknown as AtifFile;

  const session = sessionOf(file);

  expect([...session.blobs.keys()]).toEqual([MEDIA]);
  expect(asked).toEqual([MEDIA]);
});
