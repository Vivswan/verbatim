// The request's scratch placement is a temp root the command owns, and the ATIF reader's blobs reach the plug-in
// through sessionOf: a setup that fails after the root exists and leaves it behind is the leak the house rule
// names, and a tool argument that merely looks like a blob reference must never be read as one.
import { expect, test } from "bun:test";
import { accessSync, chmodSync, constants, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import type { AtifFile } from "../../src/atif/read.ts";
import {
  ATIF_SCHEMA_VERSION,
  type AtifTrajectory,
  type Sha256Urn,
} from "../../src/atif/records.ts";
import { layoutOf, placementLayout, placementOf, sessionOf } from "../../src/cli/util.ts";
import { harness as example } from "../../src/harnesses/example/harness.ts";
import type { Placement, PlacementPath } from "../../src/harnesses/records.ts";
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

test("a scratch placement makes its directories, the harness home where the plug-in lays it under the OS home, and removes the root when disposed", async () => {
  using root = tmpRoot("verbatim-util-");
  const configDir = {
    ...example,
    launch: { ...example.launch, homeUnder: (osHome: string) => join(osHome, ".cfg") },
  };

  const placement = await placementOf(configDir, {});

  expect(placement.home).toBe(join(placement.osHome, ".cfg"));
  expect(readdirSync(placement.osHome)).toEqual([".cfg"]);
  expect(readdirSync(placement.home)).toEqual([]);
  expect(readdirSync(placement.workspace)).toEqual([]);
  expect(root.entries().length).toBe(1);
  await placement[Symbol.asyncDispose]();
  expect(root.entries()).toEqual([]);
});

// A real OS home holds far more than a harness reads; the live run lays only the paths the plug-in names, so a
// stray file beside them, unreadable here, is never opened. The control walks a root whole and hits it.
test("the live placement lays the workspace whole and, under a home, only the paths the plug-in reads; a stray unreadable file beside them is never opened, where a whole-root walk fails on it", async () => {
  using root = tmpRoot("verbatim-util-");
  const placement = {
    home: join(root.path, "home"),
    osHome: join(root.path, "os-home"),
    workspace: join(root.path, "work"),
  };
  const put = (path: string, text: string): void => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  };
  put(join(placement.osHome, ".agents", "skills", "tide", "SKILL.md"), "tide");
  put(join(placement.osHome, "stray.txt"), "never read");
  put(join(placement.osHome, "unreadable.txt"), "never read");
  chmodSync(join(placement.osHome, "unreadable.txt"), 0o000);
  put(join(placement.home, "AGENTS.md"), "home rules");
  put(join(placement.home, "sessions", "old.jsonl"), "never read");
  put(join(placement.workspace, "src", "a.ts"), "a");
  const reads = (paths: PlacementPath[]) => ({ ...example, placementPaths: () => paths });

  const lay = await placementLayout(
    reads([
      { root: "osHome", path: ".agents/skills" },
      { root: "home", path: "AGENTS.md" },
      { root: "home", path: "missing" },
    ]),
    placement,
  );

  expect(lay(placement)).toEqual([
    { root: "workspace", path: "src/a.ts", text: "a" },
    { root: "osHome", path: ".agents/skills/tide/SKILL.md", text: "tide" },
    { root: "home", path: "AGENTS.md", text: "home rules" },
  ]);
  // A process that may read a mode-000 file (root) sees the whole-root walk reach the stray instead.
  const wholeRoot = placementLayout(reads([{ root: "osHome", path: "." }]), placement);
  if (canRead(join(placement.osHome, "unreadable.txt"))) {
    expect((await wholeRoot)(placement).map((file) => file.path)).toContain("stray.txt");
  } else {
    await expect(wholeRoot).rejects.toThrow(/EACCES/);
  }
});

function canRead(path: string): boolean {
  try {
    accessSync(path, constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

test("every root of a placement comes back resolved: a relative caller's root against the process's cwd, a slash-ended one, and the scratch ones", async () => {
  using root = tmpRoot("verbatim-util-");
  const given = join(root.path, "given-work");
  const home = join(root.path, "given-home");
  mkdirSync(given);
  mkdirSync(home);
  const relativeWorkspace = relative(process.cwd(), given);
  expect(relativeWorkspace.startsWith("/")).toBe(false);

  const placement = await placementOf(example, { workspace: relativeWorkspace, home: `${home}/` });

  expect(placement.workspace).toBe(given);
  expect(placement.home).toBe(home);
  expect(placement.osHome).toBe(resolve(placement.osHome));
  await placement[Symbol.asyncDispose]();
});

// A path the plug-in derives from the workspace (a memory file under the workspace's slug) is read at the caller's
// placement and laid at the sandbox's entry, where the binary, run in the sandbox workspace, looks for it.
test("a placement path derived from the workspace is laid at the sandbox placement's entry, a directory's files under it", async () => {
  using root = tmpRoot("verbatim-util-");
  const source: Placement = {
    home: join(root.path, "home"),
    osHome: join(root.path, "os-home"),
    workspace: join(root.path, "work-a"),
  };
  const destination: Placement = {
    home: join(root.path, "sandbox", "home"),
    osHome: join(root.path, "sandbox", "os-home"),
    workspace: join(root.path, "sandbox", "workspace"),
  };
  const slugged = {
    ...example,
    placementPaths: (placement: Placement): PlacementPath[] => [
      { root: "home", path: `projects/${basename(placement.workspace)}/MEMORY.md` },
      { root: "home", path: `projects/${basename(placement.workspace)}/skills` },
    ],
  };
  for (const [path, text] of [
    [join(source.home, "projects", "work-a", "MEMORY.md"), "memory"],
    [join(source.home, "projects", "work-a", "skills", "nod", "SKILL.md"), "nod"],
    [join(source.workspace, "notes.txt"), "notes"],
  ] as const) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }

  const lay = await placementLayout(slugged, source);

  expect(lay(destination)).toEqual([
    { root: "workspace", path: "notes.txt", text: "notes" },
    { root: "home", path: "projects/workspace/MEMORY.md", text: "memory" },
    { root: "home", path: "projects/workspace/skills/nod/SKILL.md", text: "nod" },
  ]);
});

// The sandbox's default layout runs the binary as a default install, which is right exactly when the caller's
// harness home is the plug-in's own place under the caller's OS home, in any spelling; a home elsewhere sits apart.
test("the live layout is default for a harness home at the plug-in's place under the OS home, apart for one elsewhere", () => {
  const configDir = {
    ...example,
    launch: { ...example.launch, homeUnder: (osHome: string) => join(osHome, ".cfg") },
  };
  const workspace = "/tmp/example-work";

  expect(
    layoutOf(configDir, { home: "/tmp/example-os/.cfg/", osHome: "/tmp/example-os", workspace }),
  ).toBe("default");
  expect(
    layoutOf(configDir, { home: "/tmp/example-custom", osHome: "/tmp/example-os", workspace }),
  ).toBe("apart");
  expect(layoutOf(example, { home: "/tmp/example-os", osHome: "/tmp/example-os", workspace })).toBe(
    "default",
  );
  expect(
    layoutOf(example, { home: "/tmp/example-custom", osHome: "/tmp/example-os", workspace }),
  ).toBe("apart");
});

test("a caller's root is read as given and never made, the plug-in's default under it included; disposal removes the scratch roots and never the caller's", async () => {
  using root = tmpRoot("verbatim-util-");
  const configDir = {
    ...example,
    launch: { ...example.launch, homeUnder: (osHome: string) => join(osHome, ".cfg") },
  };
  const given = join(root.path, "given-os-home");
  mkdirSync(given);

  const placement = await placementOf(configDir, { osHome: given });

  expect(placement.home).toBe(join(given, ".cfg"));
  expect(readdirSync(given)).toEqual([]);
  expect(placement.workspace.startsWith(root.path)).toBe(true);
  expect(root.entries().length).toBe(2);
  await placement[Symbol.asyncDispose]();
  expect(root.entries()).toEqual(["given-os-home"]);
});

test("a caller's root that is missing or a file is refused by its name before any scratch root is made", async () => {
  using root = tmpRoot("verbatim-util-");
  const file = join(root.path, "not-a-directory");
  writeFileSync(file, "");

  await expect(placementOf(example, { home: file })).rejects.toThrow(
    `the harness home ${file} is not a directory`,
  );
  await expect(placementOf(example, { osHome: join(root.path, "missing") })).rejects.toThrow(
    `the OS home ${join(root.path, "missing")} does not exist`,
  );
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
