// The request's placement through the library: the three roots a caller names are read as given and the rest are
// made under a temp root that goes when disposed, the harness home where the plug-in lays it under the user home.
//
// A live run lays the workspace whole and, under the homes, only the paths the plug-in reads, each at the sandbox
// placement's entry; the sandbox's layout is default exactly for a harness home at the plug-in's place.
//
// A setup that
// fails after the temp root exists and leaves it behind is the leak the house rule names, and a stray unreadable
// file under a caller's home must never be opened.
import { expect, setDefaultTimeout, test } from "bun:test";
import { once } from "node:events";
import {
  accessSync,
  chmodSync,
  constants,
  mkdirSync,
  mkdtempDisposableSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { harness as antigravity } from "../../../src/harnesses/antigravity/harness/harness.ts";
import { harness as codex } from "../../../src/harnesses/codex/harness/harness.ts";
import type { HomePath, Placement, Turn } from "../../../src/harnesses/contract/records/records.ts";
import { harness as example } from "../../../src/harnesses/example/harness/harness.ts";
import { EXAMPLE_PROMPT } from "../../../src/harnesses/example/harness/records.ts";
import { harness as opencode } from "../../../src/harnesses/opencode/harness/harness.ts";
import { systemText } from "../../../src/request/records.ts";
import { makeHome } from "../../../src/sandbox/process/home.ts";
import {
  laidReachableSync,
  layoutOf,
  placementLayout,
  placementOf,
} from "../../../src/sandbox/process/placement.ts";
import type { Laid } from "../../../src/sandbox/process/records.ts";
import { exampleProfile, sessionWith } from "../../harnesses/example/harness/fixtures.ts";
import { placedAt } from "../../helpers/contract/placement.ts";
import { ownProfile } from "../../helpers/contract/profile-reads.ts";
import { CHILD_CAP } from "../../helpers/host/constants.ts";
import { tmpdirScope } from "../../helpers/host/env.ts";
import { byteNamesTaken } from "../../helpers/host/fs.ts";

setDefaultTimeout(CHILD_CAP);

const HI: Turn = { type: "user", text: "Hi." };
const BLOB = Buffer.from([0x89, 0x50, 0xff, 0xfe]);
const BYTE_NAMES = byteNamesTaken();

// A regular file as the walk lays it: copied from its source when the tree is made, with a plain file's mode, which
// `plant` gives every text it writes.
function copy(root: Laid["root"], path: string, from: string, mode = 0o644): Laid {
  return { kind: "copy", root, path, from, mode };
}

// A link as the walk lays it.
function link(root: Laid["root"], path: string, text: string): Laid {
  return { kind: "link", root, path, link: text };
}

// A text written at `path` with a plain file's mode, whatever the umask, so a laid mode is exact.
function plant(path: string, text: string | Buffer): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  chmodSync(path, 0o644);
}

// The path of `name` under `dir` with one byte outside UTF-8 appended, as the file system takes it.
function byteName(dir: string, name: string): Buffer {
  return Buffer.concat([Buffer.from(`${dir}/${name}`), Buffer.from([0xe9])]);
}

// A workspace whose files and links are given by their paths under it; a text is written, a link is made.
function workspaceWith(
  root: string,
  entries: Readonly<Record<string, { text: string } | { link: string }>>,
): string {
  const workspace = join(root, "work");
  for (const [path, entry] of Object.entries(entries)) {
    if ("text" in entry) {
      plant(join(workspace, path), entry.text);
      continue;
    }

    mkdirSync(dirname(join(workspace, path)), { recursive: true });
    symlinkSync(entry.link, join(workspace, path));
  }

  return workspace;
}

// What the walk lays of a caller's workspace alone; the example lists no path under either home.
async function workspaceLayout(workspace: string): Promise<Laid[]> {
  const placement = placedAt(workspace, workspace);
  const lay = await placementLayout(example, placement);

  return lay(placement);
}

// The example's prompt derived from the tree a live run lays from `workspace`, so the AGENTS.md fold is what the
// harness's own read finds in the sandbox.
async function promptLaidFrom(workspace: string): Promise<string> {
  const lay = await placementLayout(example, placedAt(workspace, workspace));
  await using home = await makeHome("default", example.launch.homeUnder, lay);

  return systemText(
    example.deriveRequest(
      sessionWith([]),
      ownProfile(exampleProfile()),
      HI,
      home.paths,
      {},
      "resumed",
    ),
  );
}

function canRead(path: string): boolean {
  try {
    accessSync(path, constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

test("a scratch placement makes its directories, the harness home where the plug-in lays it under the user home, and removes the root when disposed", async () => {
  using root = tmpdirScope("verbatim-placement-");
  const configDir = {
    ...example,
    launch: { ...example.launch, homeUnder: (userHome: string) => join(userHome, ".cfg") },
  };

  const placement = await placementOf(configDir, {});

  expect(placement.home).toBe(join(placement.userHome, ".cfg"));
  expect(readdirSync(placement.userHome)).toEqual([".cfg"]);
  expect(readdirSync(placement.home)).toEqual([]);
  expect(readdirSync(placement.workspace)).toEqual([]);
  expect(root.leftovers().length).toBe(1);
  await placement[Symbol.asyncDispose]();
  expect(root.leftovers()).toEqual([]);
});

// A caller's home holds far more than a harness reads; the live run lays only the paths the plug-in names, so a
// stray file beside them, unreadable here, is never opened. The control lists the stray directory itself, and meets
// the unreadable file where the tree is made.
test("the live placement lays the workspace whole and, under a home, only the paths the plug-in reads; a stray unreadable file beside them is reached only when its directory is listed and the tree is made", async () => {
  using root = tmpdirScope("verbatim-placement-");
  const placement = {
    home: join(root.path, "home"),
    userHome: join(root.path, "user-home"),
    workspace: join(root.path, "work"),
    tree: join(root.path, "work"),
  };
  plant(join(placement.userHome, ".agents", "skills", "tide", "SKILL.md"), "tide");
  plant(join(placement.userHome, "stray", "stray.txt"), "never read");
  plant(join(placement.userHome, "stray", "unreadable.txt"), "never read");
  chmodSync(join(placement.userHome, "stray", "unreadable.txt"), 0o000);
  plant(join(placement.home, "AGENTS.md"), "home rules");
  plant(join(placement.home, "sessions", "old.jsonl"), "never read");
  plant(join(placement.workspace, "src", "a.ts"), "a");
  const reads = (paths: HomePath[]) => ({ ...example, placementPaths: () => paths });

  const lay = await placementLayout(
    reads([
      { root: "userHome", path: ".agents/skills" },
      { root: "home", path: "AGENTS.md" },
      { root: "home", path: "missing" },
    ]),
    placement,
  );

  expect(lay(placement)).toEqual([
    copy("workspace", "src/a.ts", join(placement.workspace, "src", "a.ts")),
    copy(
      "userHome",
      ".agents/skills/tide/SKILL.md",
      join(placement.userHome, ".agents", "skills", "tide", "SKILL.md"),
    ),
    copy("home", "AGENTS.md", join(placement.home, "AGENTS.md")),
  ]);
  // The control lists the stray directory and so walks the stray beside the listed paths. The walk opens no file,
  // so the unreadable one is reached only where the tree is made, and a process that may read a mode-000 file
  // (root) lays it there instead.
  const strays = await placementLayout(reads([{ root: "userHome", path: "stray" }]), placement);
  expect(
    strays(placement)
      .filter((file) => file.root === "userHome")
      .map((file) => file.path),
  ).toEqual(["stray/stray.txt", "stray/unreadable.txt"]);
  if (!canRead(join(placement.userHome, "stray", "unreadable.txt"))) {
    await expect(makeHome("default", example.launch.homeUnder, strays)).rejects.toThrow(/EACCES/);
  }
  expect(root.leftovers()).toEqual(["home", "user-home", "work"]);
});

test("every root of a placement comes back resolved: a relative caller's root against the process's cwd, a slash-ended one, and the scratch ones", async () => {
  using root = tmpdirScope("verbatim-placement-");
  const given = join(root.path, "given-work");
  const home = join(root.path, "given-home");
  mkdirSync(given);
  mkdirSync(home);
  const relativeWorkspace = relative(process.cwd(), given);
  expect(relativeWorkspace.startsWith("/")).toBe(false);

  const placement = await placementOf(example, { workspace: relativeWorkspace, home: `${home}/` });

  expect(placement.workspace).toBe(realpathSync(given));
  expect(placement.home).toBe(home);
  expect(placement.userHome).toBe(resolve(placement.userHome));
  await placement[Symbol.asyncDispose]();
});

// A path the plug-in derives from the workspace (a memory file under the workspace's slug) is read at the caller's
// placement and laid where its `at` puts it for the sandbox's, where the binary, run in the sandbox workspace,
// looks for it. A path the caller's own configuration names is read there and laid at its own path, where the
// laid configuration names it: Codex stopped on a compaction prompt file its config.toml named beside itself,
// which no layout had laid, and the sandbox home holds no configuration to list it from when the layout is made.
test("a placement path moves by its at() for the sandbox placement, a directory's files under it; one the caller's configuration names is laid at its own path", async () => {
  using root = tmpdirScope("verbatim-placement-");
  const source: Placement = {
    home: join(root.path, "home"),
    userHome: join(root.path, "user-home"),
    workspace: join(root.path, "work-a"),
    tree: join(root.path, "work-a"),
  };
  const destination: Placement = {
    home: join(root.path, "sandbox", "home"),
    userHome: join(root.path, "sandbox", "user-home"),
    workspace: join(root.path, "sandbox", "workspace"),
    tree: join(root.path, "sandbox", "workspace"),
  };
  const slug = (placement: Placement, name: string) =>
    `projects/${basename(placement.workspace)}/${name}`;
  const slugged = {
    ...example,
    placementPaths: (placement: Placement): HomePath[] => [
      { root: "home", path: slug(placement, "MEMORY.md"), at: (other) => slug(other, "MEMORY.md") },
      { root: "home", path: slug(placement, "skills"), at: (other) => slug(other, "skills") },
      ...readFileSync(join(placement.home, "names.txt"), "utf8")
        .trim()
        .split("\n")
        .map((path) => ({ root: "home", path }) as const),
    ],
  };
  for (const [path, text] of [
    [join(source.home, "projects", "work-a", "MEMORY.md"), "memory"],
    [join(source.home, "projects", "work-a", "skills", "nod", "SKILL.md"), "nod"],
    [join(source.home, "names.txt"), "prompts/compact.md\n"],
    [join(source.home, "prompts", "compact.md"), "compact"],
    [join(source.workspace, "notes.txt"), "notes"],
  ] as const) {
    plant(path, text);
  }

  const lay = await placementLayout(slugged, source);

  expect(lay(destination)).toEqual([
    copy("workspace", "notes.txt", join(source.workspace, "notes.txt")),
    copy(
      "home",
      "projects/workspace/MEMORY.md",
      join(source.home, "projects", "work-a", "MEMORY.md"),
    ),
    copy(
      "home",
      "projects/workspace/skills/nod/SKILL.md",
      join(source.home, "projects", "work-a", "skills", "nod", "SKILL.md"),
    ),
    copy("home", "prompts/compact.md", join(source.home, "prompts", "compact.md")),
  ]);
});

// The sandbox's default layout runs the binary as a default install, which is right exactly when the caller's
// harness home is the plug-in's own place under the caller's user home, in any spelling; a home elsewhere sits apart.
test("the live layout is default for a harness home at the plug-in's place under the user home, apart for one elsewhere", () => {
  const configDir = {
    ...example,
    launch: { ...example.launch, homeUnder: (userHome: string) => join(userHome, ".cfg") },
  };
  const workspace = "/tmp/example-work";

  expect(
    layoutOf(configDir, {
      home: "/tmp/example-os/.cfg/",
      userHome: "/tmp/example-os",
      workspace,
      tree: workspace,
    }),
  ).toBe("default");
  expect(
    layoutOf(configDir, {
      home: "/tmp/example-custom",
      userHome: "/tmp/example-os",
      workspace,
      tree: workspace,
    }),
  ).toBe("apart");
  expect(layoutOf(example, placedAt("/tmp/example-os", workspace))).toBe("default");
  expect(
    layoutOf(example, {
      home: "/tmp/example-custom",
      userHome: "/tmp/example-os",
      workspace,
      tree: workspace,
    }),
  ).toBe("apart");
});

test("a caller's root is read as given and never made, the plug-in's default under it included; disposal removes the scratch roots and never the caller's", async () => {
  using root = tmpdirScope("verbatim-placement-");
  const configDir = {
    ...example,
    launch: { ...example.launch, homeUnder: (userHome: string) => join(userHome, ".cfg") },
  };
  const given = join(root.path, "given-user-home");
  mkdirSync(given);

  const placement = await placementOf(configDir, { userHome: given });

  expect(placement.home).toBe(join(given, ".cfg"));
  expect(readdirSync(given)).toEqual([]);
  expect(placement.workspace.startsWith(root.path)).toBe(true);
  expect(root.leftovers().length).toBe(2);
  await placement[Symbol.asyncDispose]();
  expect(root.leftovers()).toEqual(["given-user-home"]);
});

test("a caller's root that is missing or a file is refused by its name before any scratch root is made", async () => {
  using root = tmpdirScope("verbatim-placement-");
  const file = join(root.path, "not-a-directory");
  writeFileSync(file, "");

  await expect(placementOf(example, { home: file })).rejects.toThrow(
    `the harness home ${file} is not a directory`,
  );
  await expect(placementOf(example, { userHome: join(root.path, "missing") })).rejects.toThrow(
    `the user home ${join(root.path, "missing")} does not exist`,
  );
  expect(root.leftovers()).toEqual(["not-a-directory"]);
});

// A repository whose CLAUDE.md is a symlink to AGENTS.md reached the sandbox without it, so the live request lacked
// text the derived one carried. A link to a path in the workspace is laid as the same link, since a harness's own
// walk may tell a link from a file; one pointing out of it is laid as what it points at, which is all the sandbox has.
test("a symlinked AGENTS.md is in the layout, the same link for a target in the workspace and the file for one outside it, and its text reaches the example's derived request from the laid tree", async () => {
  using root = tmpdirScope("verbatim-placement-");
  const shared = join(root.path, "shared-rules.md");
  plant(shared, "shared rules");
  const inside = workspaceWith(join(root.path, "inside"), {
    "docs/RULES.md": { text: "inside rules" },
    "AGENTS.md": { link: "docs/RULES.md" },
  });
  const outside = workspaceWith(join(root.path, "outside"), { "AGENTS.md": { link: shared } });

  expect(await workspaceLayout(inside)).toEqual([
    link("workspace", "AGENTS.md", "docs/RULES.md"),
    copy("workspace", "docs/RULES.md", join(inside, "docs", "RULES.md")),
  ]);
  expect(await workspaceLayout(outside)).toEqual([
    copy("workspace", "AGENTS.md", join(outside, "AGENTS.md")),
  ]);
  expect(await promptLaidFrom(inside)).toBe(`${EXAMPLE_PROMPT}\n\ninside rules`);
  expect(await promptLaidFrom(outside)).toBe(`${EXAMPLE_PROMPT}\n\nshared rules`);
});

// Read as UTF-8 text, 89 50 ff fe came back as ef bf bd 50 ef bf bd ef bf bd.
test("a file's bytes reach the laid tree unchanged, the layout naming the file they are copied from", async () => {
  using root = tmpdirScope("verbatim-placement-");
  const workspace = join(root.path, "work");
  plant(join(workspace, "blob.bin"), BLOB);

  const lay = await placementLayout(example, placedAt(workspace, workspace));
  await using home = await makeHome("default", example.launch.homeUnder, lay);

  expect(lay(home.paths)).toEqual([copy("workspace", "blob.bin", join(workspace, "blob.bin"))]);
  expect(readFileSync(join(home.paths.workspace, "blob.bin"))).toEqual(BLOB);
});

// A directory is made by what is laid under it, so an empty one went missing and a link to it dangled in the
// sandbox. The matrix meets an empty directory first in its directory; here the sorted walk meets it after its link,
// with an entry already laid before it, so a count read against the whole list instead of the directory's own
// entries would miss it.
test("an empty directory met after its link in the sorted walk is laid on its own, so the link resolves", async () => {
  using root = tmpdirScope("verbatim-placement-");
  const workspace = workspaceWith(root.path, { alias: { link: "empty" } });
  mkdirSync(join(workspace, "empty"));

  expect(await workspaceLayout(workspace)).toEqual([
    link("workspace", "alias", "empty"),
    { kind: "directory", root: "workspace", path: "empty" },
  ]);
});

// A reader laying one corner of the tree visits an entry once, as the fence does, so a corner the fence lays under
// its bound is laid under a bound of the corner's own size; a link on the way to the corner redirects the way and
// lays nothing of its target beyond it. Two links out of the corner reach one directory, the second through its
// parent: what the first laid is counted once on the way through the second (the parent, left with nothing of its
// own to lay, is laid as a directory), so the corner's nine entries fit a bound of nine and refuse one of eight.
test("the reachable laying visits each entry once and lays the corner alone: a link on the way redirects, a descendant reached before its parent counts once, and a bound the corner's size is enough", () => {
  using root = tmpdirScope("verbatim-placement-");
  const workspace = join(root.path, "ws");
  mkdirSync(join(workspace, "tools", "skills", "greet"), { recursive: true });
  writeFileSync(join(workspace, "tools", "skills", "greet", "SKILL.md"), "x");
  writeFileSync(join(workspace, "tools", "other.txt"), "y");
  symlinkSync("tools", join(workspace, ".agents"));
  mkdirSync(join(workspace, "shared", "one"), { recursive: true });
  writeFileSync(join(workspace, "shared", "one", "SKILL.md"), "z");
  symlinkSync(join("..", "..", "shared", "one"), join(workspace, "tools", "skills", "a"));
  symlinkSync(join("..", "..", "shared"), join(workspace, "tools", "skills", "b"));
  const real = realpathSync.native(workspace);
  const corner = join(real, ".agents", "skills");

  expect(() => laidReachableSync("workspace", real, corner, 8)).toThrow("more than 8 entries");
  expect(
    laidReachableSync("workspace", real, corner, 9)
      .map((entry) => entry.path)
      .sort(),
  ).toEqual([
    ".agents",
    "shared",
    "shared/one/SKILL.md",
    "tools/skills/a",
    "tools/skills/b",
    "tools/skills/greet/SKILL.md",
  ]);
});

// What can sit at a path, by how the walk reaches it, and what the sandbox then holds: one table over the tree the
// walk follows, so a new edge is a cell here, never a test of its own. The reaches: walked under the workspace,
// behind a link out of it, named by a plug-in's list under the home, and behind a link in the tree, through which
// nothing is reached, since that link is laid once, as a link. A file readable only through group or other bits
// (another user's 0o044) is a cell one user cannot make, so it has no row. The executable row carries an incident:
// a script laid with no mode lost its executable bit; what the laid tree then holds is home.test.ts's.
type Reach = "walked" | "out" | "listed" | "inLink";
type Kind =
  | "file"
  | "executable"
  | "readOnly"
  | "directory"
  | "empty"
  | "linkFile"
  | "linkDir"
  | "dangling"
  | "loop"
  | "socket"
  | "linkSocket"
  | "cycle"
  | "ancestor";

/** One laid entry as the table spells it: bytes as text and the mode in octal, a link's text, or a directory. */
type Cell =
  | { readonly kind: "file"; readonly path: string; readonly text: string; readonly mode: string }
  | { readonly kind: "link"; readonly path: string; readonly link: string }
  | { readonly kind: "directory"; readonly path: string };

/** What a cell lays, or the refusal by the path that reached it. */
type Outcome = readonly Cell[] | string;

const NOTHING: readonly Cell[] = [];

function bytesAt(path: string, mode: string): Cell {
  return { kind: "file", path, text: "text", mode };
}

function linkAt(path: string, link: string): Cell {
  return { kind: "link", path, link };
}

function directoryAt(path: string): Cell {
  return { kind: "directory", path };
}

const MATRIX: Record<Kind, Record<Reach, Outcome>> = {
  file: {
    walked: [bytesAt("file", "644")],
    out: [bytesAt("file", "644")],
    listed: [bytesAt("file", "644")],
    inLink: NOTHING,
  },
  executable: {
    walked: [bytesAt("run", "755")],
    out: [bytesAt("run", "755")],
    listed: [bytesAt("run", "755")],
    inLink: NOTHING,
  },
  readOnly: {
    walked: [bytesAt("notes", "644")],
    out: [bytesAt("notes", "644")],
    listed: [bytesAt("notes", "644")],
    inLink: NOTHING,
  },
  directory: {
    walked: [bytesAt("dir/inner", "644")],
    out: [bytesAt("dir/inner", "644")],
    listed: [bytesAt("dir/inner", "644")],
    inLink: NOTHING,
  },
  empty: {
    walked: [directoryAt("empty")],
    out: [directoryAt("empty")],
    listed: [directoryAt("empty")],
    inLink: NOTHING,
  },
  linkFile: {
    walked: [linkAt("to-file", "file")],
    out: [bytesAt("to-file", "644")],
    listed: [bytesAt("to-file", "644")],
    inLink: NOTHING,
  },
  linkDir: {
    walked: [linkAt("to-dir", "dir")],
    out: [bytesAt("to-dir/inner", "644")],
    listed: [bytesAt("to-dir/inner", "644")],
    inLink: NOTHING,
  },
  dangling: { walked: NOTHING, out: NOTHING, listed: NOTHING, inLink: NOTHING },
  loop: { walked: NOTHING, out: NOTHING, listed: NOTHING, inLink: NOTHING },
  socket: { walked: NOTHING, out: NOTHING, listed: NOTHING, inLink: NOTHING },
  linkSocket: { walked: NOTHING, out: NOTHING, listed: NOTHING, inLink: NOTHING },
  cycle: {
    walked: [linkAt("self", ".")],
    out: "refused at work/into/self -> outside/sub",
    listed: [linkAt("self/self", ".")],
    inLink: NOTHING,
  },
  ancestor: {
    walked: "refused at work/nest/up -> .",
    out: "refused at work/into/nest/up -> outside",
    listed: "refused at home/nest/up -> .",
    inLink: NOTHING,
  },
};

/** Where a reach plants a kind, under the scratch root; the path the walk lays it under; and the directory two levels above it, which the ancestor kind reaches and nothing may open. */
interface ReachPlan {
  readonly plantIn: string;
  readonly under: string;
  readonly above: string;
}

// The link out lands one directory deep in `outside`, so an ancestor two levels up is `outside` itself, above the
// descent and beside no other tree: a check against the tree's root alone would enter it.
const REACHES: Record<Reach, ReachPlan> = {
  walked: { plantIn: "work", under: "", above: "" },
  out: { plantIn: "outside/sub", under: "into/", above: "outside" },
  listed: { plantIn: "home", under: "", above: "" },
  inLink: { plantIn: "work/real", under: "alias/", above: "" },
};

async function listenAt(path: string, servers: AsyncDisposableStack): Promise<void> {
  const server = servers.use(createServer().listen(path));
  await once(server, "listening");
}

// Each kind planted in `dir`, with what it needs beside it, by the name the cell is read at.
const PLANTERS: Record<Kind, (dir: string, servers: AsyncDisposableStack) => Promise<string>> = {
  file: async (dir) => {
    plant(join(dir, "file"), "text");
    return "file";
  },
  executable: async (dir) => {
    plant(join(dir, "run"), "text");
    chmodSync(join(dir, "run"), 0o755);
    return "run";
  },
  readOnly: async (dir) => {
    plant(join(dir, "notes"), "text");
    chmodSync(join(dir, "notes"), 0o444);
    return "notes";
  },
  directory: async (dir) => {
    plant(join(dir, "dir", "inner"), "text");
    return "dir";
  },
  empty: async (dir) => {
    mkdirSync(join(dir, "empty"));
    return "empty";
  },
  linkFile: async (dir) => {
    plant(join(dir, "file"), "text");
    symlinkSync("file", join(dir, "to-file"));
    return "to-file";
  },
  linkDir: async (dir) => {
    plant(join(dir, "dir", "inner"), "text");
    symlinkSync("dir", join(dir, "to-dir"));
    return "to-dir";
  },
  dangling: async (dir) => {
    symlinkSync("missing", join(dir, "gone"));
    return "gone";
  },
  loop: async (dir) => {
    symlinkSync("loop-b", join(dir, "loop-a"));
    symlinkSync("loop-a", join(dir, "loop-b"));
    return "loop-a";
  },
  socket: async (dir, servers) => {
    await listenAt(join(dir, "service.sock"), servers);
    return "service.sock";
  },
  linkSocket: async (dir, servers) => {
    await listenAt(join(dir, "service.sock"), servers);
    symlinkSync("service.sock", join(dir, "to-sock"));
    return "to-sock";
  },
  cycle: async (dir) => {
    symlinkSync(dir, join(dir, "self"));
    return "self";
  },
  ancestor: async (dir) => {
    mkdirSync(join(dir, "nest"));
    symlinkSync(join("..", ".."), join(dir, "nest", "up"));
    return "nest";
  },
};

// A file's text is read where the lay copies it from; a suite's own bytes, which the walk never lays, read as they are.
function cellOf(entry: Laid, under: string): Cell {
  const path = entry.path.slice(under.length);
  if (entry.kind === "link") return { kind: "link", path, link: entry.link };
  if (entry.kind === "directory") return { kind: "directory", path };

  const text =
    entry.kind === "copy"
      ? readFileSync(entry.from, "utf8")
      : Buffer.from(entry.bytes).toString("utf8");

  return { kind: "file", path, text, mode: entry.mode.toString(8) };
}

// A cycle's refusal names the link as walked and the directory above it leads back to; any other refusal is
// spelled whole, so a changed message shows in the table.
const CYCLE = /^(.*) is a symlink cycle: it leads back to (.*), a directory above it$/;

function refusalOf(root: string, error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const cycle = CYCLE.exec(message);
  if (cycle === null) return `refused: ${message}`;

  const [, link = "", target = ""] = cycle;

  return `refused at ${relative(root, link)} -> ${relative(root, target) || "."}`;
}

// One cell: the kind planted where the reach has it, the layout taken, and the entries at the kind's name alone.
// The directory the ancestor kind reaches holds a directory an unprivileged walk cannot list, so one that left its
// tree would fail listing it instead of matching its row; a link to an ancestor is refused before anything above
// is opened.
async function observe(kind: Kind, reach: Reach): Promise<Outcome> {
  using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-matrix-"));
  await using servers = new AsyncDisposableStack();
  const work = join(root.path, "work");
  const home = join(root.path, "home");
  const dir = join(root.path, REACHES[reach].plantIn);
  for (const made of [work, home, dir]) mkdirSync(made, { recursive: true });
  const locked = join(root.path, REACHES[reach].above, "locked");
  mkdirSync(locked);
  chmodSync(locked, 0o000);
  // Listable again before the root goes, whose recursive removal lists what it removes.
  servers.defer(() => chmodSync(locked, 0o755));
  if (reach === "out") symlinkSync(dir, join(work, "into"));
  if (reach === "inLink") symlinkSync("real", join(work, "alias"));
  const name = await PLANTERS[kind](dir, servers);
  const under = `${REACHES[reach].under}${name}`;
  const cellRoot = reach === "listed" ? "home" : "workspace";
  const plugin = {
    ...example,
    placementPaths: (): HomePath[] => (reach === "listed" ? [{ root: "home", path: name }] : []),
  };
  const placement = placedAt(home, work);

  let lay: (destination: Placement) => Laid[];
  try {
    lay = await placementLayout(plugin, placement);
  } catch (error) {
    return refusalOf(root.path, error);
  }

  return lay(placement)
    .filter((entry) => entry.root === cellRoot)
    .filter((entry) => entry.path === under || entry.path.startsWith(`${under}/`))
    .map((entry) => cellOf(entry, REACHES[reach].under));
}

test("the layout matrix: every kind of path, by how the walk reaches it, lays what the table says", async () => {
  const observed: Record<string, Record<string, Outcome>> = {};
  for (const [kind, reaches] of Object.entries(MATRIX) as [Kind, Record<Reach, Outcome>][]) {
    observed[kind] = {};
    for (const reach of Object.keys(reaches) as Reach[]) {
      observed[kind][reach] = await observe(kind, reach);
    }
  }

  expect(observed).toEqual(MATRIX);
});

// A derive canonicalizes some of what it reads under the tree (a skill root, say), so the tree is the real path of
// the directory named, and such a path is still named under the workspace; the claim keeps its spelling.
test("the tree is the real path of the workspace named, through a link too; with nothing recorded it is the workspace, and a claim stands over it as spelled", async () => {
  using root = tmpdirScope("verbatim-placement-");
  const nested = join(root.path, "nested");
  const files = join(nested, "inner");
  const link = join(root.path, "link");
  mkdirSync(files, { recursive: true });
  symlinkSync(join("nested", "inner"), link);

  await using unclaimed = await placementOf(example, { workspace: link });
  await using claimed = await placementOf(example, { workspace: link }, "/home/example/project");
  // A `..` after the link is walked as the kernel walks it, from the link's target, not from its own parent; the
  // spelling is kept apart from `join`, which would collapse it before the placement saw it.
  await using above = await placementOf(example, { workspace: `${link}/..` });

  expect(unclaimed.tree).toBe(realpathSync(files));
  expect(unclaimed.workspace).toBe(unclaimed.tree);
  expect(claimed.tree).toBe(realpathSync(files));
  expect(claimed.workspace).toBe("/home/example/project");
  expect(above.tree).toBe(realpathSync(nested));
});

// A derive on this host finds a repository above the tree (opencode's project id, codex's and antigravity's
// instruction walks) where a fenced run, which has the tree alone, finds none: a workspace inside a repository is
// refused where the placement is made, before either side reads it. A linked worktree marks its root with a `.git`
// file, which git honors as the directory.
test("a workspace inside a repository, a .git directory or a linked worktree's .git file above it and none at it, is refused naming both paths and leaving no scratch root; one that is a repository, or sits in none, is placed", async () => {
  using root = tmpdirScope("verbatim-placement-");
  const repository = join(root.path, "mono");
  const linked = join(root.path, "linked");
  const own = join(root.path, "own");
  const plain = join(root.path, "plain");
  const insideMono = join(repository, "packages", "inside");
  const insideLinked = join(linked, "sub");
  for (const dir of [
    join(repository, ".git"),
    insideMono,
    insideLinked,
    join(own, ".git"),
    plain,
  ]) {
    mkdirSync(dir, { recursive: true });
  }
  writeFileSync(join(linked, ".git"), "gitdir: /home/user/mono/.git/worktrees/linked\n");

  for (const [workspace, above] of [
    [insideMono, repository],
    [insideLinked, linked],
  ] as const) {
    await expect(placementOf(example, { workspace })).rejects.toThrow(
      `the workspace ${realpathSync(workspace)} is inside the repository at ${realpathSync(above)}, which the fence does not carry: name a workspace that is a repository or stands in none`,
    );
  }
  expect(root.leftovers()).toEqual(["linked", "mono", "own", "plain"]);

  await using owned = await placementOf(example, { workspace: own });
  await using alone = await placementOf(example, { workspace: plain });
  expect(owned.tree).toBe(realpathSync(own));
  expect(alone.tree).toBe(realpathSync(plain));
});

// A cwd recorded at a home directory, hundreds of thousands of entries, was walked until the caller's outer
// timeout ended the run with no verdict. The bound holds per laid tree, the workspace or one listed path, and the
// count is every directory entry the walk visits, a directory's own included.
test("a tree past the bound is refused naming the bound and the entry the walk stopped at; one at the bound lays whole; a listed home path has a bound of its own", async () => {
  using root = tmpdirScope("verbatim-placement-");
  const workspace = workspaceWith(root.path, {
    "a.txt": { text: "a" },
    "b/c.txt": { text: "c" },
    "d.txt": { text: "d" },
  });
  const userHome = join(root.path, "user-home");
  for (const name of ["one", "two", "three", "four"]) plant(join(userHome, ".agents", name), name);
  const skills = {
    ...example,
    placementPaths: (): HomePath[] => [{ root: "userHome", path: ".agents" }],
  };
  const placement = { home: workspace, userHome, workspace, tree: workspace };
  const empty = join(root.path, "empty");
  mkdirSync(empty);

  await expect(placementLayout(example, placement, 3)).rejects.toThrow(
    `${workspace} has more than 3 entries: the walk stopped at ${join(workspace, "d.txt")}`,
  );
  await expect(
    placementLayout(skills, { home: empty, userHome, workspace: empty, tree: empty }, 3),
  ).rejects.toThrow(
    `${join(userHome, ".agents")} has more than 3 entries: the walk stopped at ${join(userHome, ".agents", "two")}`,
  );
  expect((await placementLayout(skills, placement, 4))(placement)).toEqual([
    copy("workspace", "a.txt", join(workspace, "a.txt")),
    copy("workspace", "b/c.txt", join(workspace, "b", "c.txt")),
    copy("workspace", "d.txt", join(workspace, "d.txt")),
    copy("userHome", ".agents/four", join(userHome, ".agents", "four")),
    copy("userHome", ".agents/one", join(userHome, ".agents", "one")),
    copy("userHome", ".agents/three", join(userHome, ".agents", "three")),
    copy("userHome", ".agents/two", join(userHome, ".agents", "two")),
  ]);
});

// A tree entry gone between the walk's listing and its read ended a run on a raw ENOENT. The walk reads no file;
// the lay copies each from the path the walk named, so one gone by then is refused by that path, and the temp tree
// goes with the refusal.
test("a file gone since the walk listed it is refused by its path when the tree is laid, and nothing is left behind", async () => {
  using root = tmpdirScope("verbatim-placement-");
  const workspace = workspaceWith(root.path, {
    "kept.txt": { text: "kept" },
    "gone.txt": { text: "gone" },
  });
  const placement = placedAt(workspace, workspace);
  const lay = await placementLayout(example, placement);
  rmSync(join(workspace, "gone.txt"));

  await expect(makeHome("default", example.launch.homeUnder, lay)).rejects.toThrow(
    `${join(workspace, "gone.txt")} is gone: the tree changed since the walk listed it`,
  );
  expect(root.leftovers()).toEqual(["work"]);
});

// A name outside UTF-8 has no text any path string carries: decoded, it names no file, so a walk that read it would
// stat a path that is not there, pass a link by as dangling, or lay its twin named with the replacement character
// in its place. The listing refuses the bytes before any entry is read, whatever kind the entry is and whatever
// stands beside it. A file system that takes no such name (APFS) has no case to show.
test.skipIf(!BYTE_NAMES)(
  "an entry named outside UTF-8 is refused by its bytes before anything is read, whatever its kind and whatever stands beside it",
  async () => {
    using root = tmpdirScope("verbatim-placement-");
    const planters: Record<string, (work: string, outside: string) => void> = {
      file: (work) => writeFileSync(byteName(work, "menu"), "x"),
      directory: (work) => mkdirSync(byteName(work, "dir")),
      "link to a file in the tree": (work) => {
        plant(join(work, "target.txt"), "text");
        symlinkSync("target.txt", byteName(work, "sym"));
      },
      "link to a file out of the tree": (work, outside) => {
        plant(join(outside, "secret.txt"), "text");
        symlinkSync(join(outside, "secret.txt"), byteName(work, "ext"));
      },
      "file beside its twin named with the replacement character": (work) => {
        plant(join(work, "menu\uFFFD"), "twin");
        writeFileSync(byteName(work, "menu"), "x");
      },
    };
    const refusals: Record<string, string> = {};
    for (const [kind, make] of Object.entries(planters)) {
      const work = join(root.path, "work", kind);
      const outside = join(root.path, "outside", kind);
      mkdirSync(work, { recursive: true });
      mkdirSync(outside, { recursive: true });
      make(work, outside);
      const placement = placedAt(work, work);
      try {
        await placementLayout(example, placement);
        refusals[kind] = "laid";
      } catch (error) {
        refusals[kind] = (error instanceof Error ? error.message : String(error)).replace(
          work,
          "<work>",
        );
      }
    }

    const expected = (name: string) =>
      `an entry of <work> is named outside UTF-8 (${byteName("", name).subarray(1).toString("hex")}), which no path string carries`;
    expect(refusals).toEqual({
      file: expected("menu"),
      directory: expected("dir"),
      "link to a file in the tree": expected("sym"),
      "link to a file out of the tree": expected("ext"),
      "file beside its twin named with the replacement character": expected("menu"),
    });
  },
);
// The repository refusal follows the plug-in's own markers, the ones its walks stop at above the workspace: opencode's
// project resolve reads `.hg` beside `.git`, antigravity's walk a `.jj` directory, codex's `.git` alone (its
// `project_root_markers` default), so a workspace under a Mercurial repository is refused for opencode and placed for
// the others, and one under a jj repository the other way about.
test("the repository refusal is by the plug-in's markers: a workspace under .hg is refused for opencode and placed for codex and antigravity; one under a .jj directory is refused for antigravity and placed for opencode", async () => {
  using root = tmpdirScope("verbatim-placement-");
  const hg = join(root.path, "hg");
  const jj = join(root.path, "jj");
  const underHg = join(hg, "sub");
  const underJj = join(jj, "sub");
  for (const dir of [join(hg, ".hg"), underHg, join(jj, ".jj"), underJj]) {
    mkdirSync(dir, { recursive: true });
  }
  const refused = (workspace: string, above: string): string =>
    `the workspace ${realpathSync(workspace)} is inside the repository at ${realpathSync(above)}, which the fence does not carry: name a workspace that is a repository or stands in none`;

  await expect(placementOf(opencode, { workspace: underHg })).rejects.toThrow(refused(underHg, hg));
  for (const plugin of [codex, antigravity]) {
    await using placed = await placementOf(plugin, { workspace: underHg });
    expect(placed.tree).toBe(realpathSync(underHg));
  }
  await expect(placementOf(antigravity, { workspace: underJj })).rejects.toThrow(
    refused(underJj, jj),
  );
  await using placed = await placementOf(opencode, { workspace: underJj });
  expect(placed.tree).toBe(realpathSync(underJj));
});
