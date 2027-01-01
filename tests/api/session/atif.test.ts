// The ATIF input every operation takes, a file or a document in memory, reaches the plug-in through sessionOf: the
// two read to one document, the rules over the whole document judging the derived lineage.
//
// The blobs are the ones the document names: a tool argument that merely looks like a blob reference is never
// read as one, a walk that forgets a Modifiable owner drops a truncation blob in silence, and a blob in memory that
// does not hash to its digest is refused as one beside a file is.
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sessionOf } from "../../../src/api/session/atif.ts";
import { blobPath, sha256Urn } from "../../../src/atif/document/blobs.ts";
import {
  ATIF_SCHEMA_VERSION,
  type AtifTrajectory,
  type Sha256Urn,
} from "../../../src/atif/document/records.ts";
import { writeAtifFile } from "../../../src/atif/v2/write.ts";
import { deltaGrandchild } from "../../helpers/atif/lineage.ts";
import { rejection } from "../../helpers/atif/refusal.ts";
import { STORE_CAP } from "../../helpers/host/constants.ts";

setDefaultTimeout(STORE_CAP);

const MEDIA_BYTES = new Uint8Array([1]);
const MEDIA = sha256Urn(MEDIA_BYTES);
const ARGUMENT_BYTES = new Uint8Array([2]);
const ARGUMENT = sha256Urn(ARGUMENT_BYTES);
// One truncation blob per Modifiable owner the schema has, each with its own digest, so the walk that forgets an
// owner drops a known digest.
const OWNERS = ["trajectory", "agent", "subagent", "step", "part", "action", "output"] as const;

function bytesFor(owner: (typeof OWNERS)[number]): Uint8Array {
  return new TextEncoder().encode(owner);
}

function digestFor(owner: (typeof OWNERS)[number]): Sha256Urn {
  return sha256Urn(bytesFor(owner));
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

test("every Modifiable owner's truncation blob is collected: a walk that forgets one drops its digest", async () => {
  const blobs = new Map(OWNERS.map((owner) => [digestFor(owner), bytesFor(owner)]));

  const session = await sessionOf({ trajectory: documentWithEveryOwner(), blobs });

  expect([...session.blobs.keys()].sort()).toEqual(OWNERS.map(digestFor).sort());
});

test("a document in memory reads as the file written from it, a Delta grandchild's inherited steps included: the blobs its media sources name, never a tool argument's, and a blob that does not hash to its digest refused", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-api-atif-"));
  const path = join(scratch.path, "run.atif.jsonl");
  await writeAtifFile(path, documentWith(), new Map([[MEDIA, MEDIA_BYTES]]));
  // The argument's digest holds bytes that do not hash to it: a store asked for it would refuse, so the one way
  // the read passes is to never ask.
  const blobs = new Map([
    [MEDIA, MEDIA_BYTES],
    [ARGUMENT, MEDIA_BYTES],
  ]);

  const fromMemory = await sessionOf({ trajectory: documentWith(), blobs });
  const fromFile = await sessionOf(path);

  expect([...fromMemory.blobs.keys()]).toEqual([MEDIA]);
  expect(fromMemory).toEqual(fromFile);

  const lineage = join(scratch.path, "lineage.atif.jsonl");
  await writeAtifFile(lineage, deltaGrandchild());
  const grandchild = await sessionOf({ trajectory: deltaGrandchild(), blobs: new Map() });
  expect(grandchild).toEqual(await sessionOf(lineage));
  expect(grandchild.trajectory.trajectories[2]?.trajectory.parent_step_id).toBe(2);

  writeFileSync(join(scratch.path, blobPath(MEDIA)), ARGUMENT_BYTES);
  const tamperedInMemory = await rejection(
    sessionOf({ trajectory: documentWith(), blobs: new Map([[MEDIA, ARGUMENT_BYTES]]) }),
  );
  const tamperedBesideFile = await rejection(sessionOf(path));
  expect(tamperedInMemory.rule).toBe("blob-digest-mismatch");
  expect(tamperedBesideFile.rule).toBe("blob-digest-mismatch");
});
