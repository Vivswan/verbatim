// The request's placement through the library: the three roots a caller names are read as given and the rest are
// made under a temp root that goes when disposed, the harness home where the plug-in lays it under the OS home; a
// live run lays the workspace whole and, under the homes, only the paths the plug-in reads, each at the sandbox
// placement's entry; the sandbox's layout is default exactly for a harness home at the plug-in's place. A setup that
// fails after the temp root exists and leaves it behind is the leak the house rule names, and a stray unreadable
// file under a real home must never be opened.
import { expect, test } from "bun:test";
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
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import type { HomePath, Placement, Turn } from "../../../src/harnesses/contract/records.ts";
import { harness as example } from "../../../src/harnesses/example/harness/harness.ts";
import { EXAMPLE_PROMPT } from "../../../src/harnesses/example/harness/records.ts";
import { systemText } from "../../../src/request/records.ts";
import { makeHome } from "../../../src/sandbox/process/home.ts";
import { layoutOf, placementLayout, placementOf } from "../../../src/sandbox/process/placement.ts";
import type { Laid } from "../../../src/sandbox/process/records.ts";
import { exampleProfile, sessionWith } from "../../harnesses/example/harness/fixtures.ts";
import { tmpdirScope } from "../../helpers/host/env.ts";

const HI: Turn = { type: "user", text: "Hi." };
const BLOB = Buffer.from([0x89, 0x50, 0xff, 0xfe]);

// A regular file as the walk lays it: its bytes, and a plain file's mode, which `plant` gives every text it writes.
function file(root: Laid["root"], path: string, text: string): Laid {
  return { kind: "file", root, path, bytes: Buffer.from(text), mode: 0o644 };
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
  const placement = { home: workspace, osHome: workspace, workspace, tree: workspace };
  const lay = await placementLayout(example, placement);

  return lay(placement);
}

// The example's prompt derived from the tree a live run lays from `workspace`, so the AGENTS.md fold is what the
// harness's own read finds in the sandbox.
async function promptLaidFrom(workspace: string): Promise<string> {
  const lay = await placementLayout(example, {
    home: workspace,
    osHome: workspace,
    workspace,
    tree: workspace,
  });
  await using home = await makeHome("default", example.launch.homeUnder, lay);

  return systemText(example.deriveRequest(sessionWith([]), exampleProfile(), HI, home, {}));
}

function canRead(path: string): boolean {
  try {
    accessSync(path, constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

test("a scratch placement makes its directories, the harness home where the plug-in lays it under the OS home, and removes the root when disposed", async () => {
  using root = tmpdirScope("verbatim-placement-");
  const configDir = {
    ...example,
    launch: { ...example.launch, homeUnder: (osHome: string) => join(osHome, ".cfg") },
  };

  const placement = await placementOf(configDir, {});

  expect(placement.home).toBe(join(placement.osHome, ".cfg"));
  expect(readdirSync(placement.osHome)).toEqual([".cfg"]);
  expect(readdirSync(placement.home)).toEqual([]);
  expect(readdirSync(placement.workspace)).toEqual([]);
  expect(root.leftovers().length).toBe(1);
  await placement[Symbol.asyncDispose]();
  expect(root.leftovers()).toEqual([]);
});

// A real OS home holds far more than a harness reads; the live run lays only the paths the plug-in names, so a
// stray file beside them, unreadable here, is never opened. The control walks a root whole and hits it.
test("the live placement lays the workspace whole and, under a home, only the paths the plug-in reads; a stray unreadable file beside them is never opened, where a whole-root walk fails on it", async () => {
  using root = tmpdirScope("verbatim-placement-");
  const placement = {
    home: join(root.path, "home"),
    osHome: join(root.path, "os-home"),
    workspace: join(root.path, "work"),
    tree: join(root.path, "work"),
  };
  plant(join(placement.osHome, ".agents", "skills", "tide", "SKILL.md"), "tide");
  plant(join(placement.osHome, "stray.txt"), "never read");
  plant(join(placement.osHome, "unreadable.txt"), "never read");
  chmodSync(join(placement.osHome, "unreadable.txt"), 0o000);
  plant(join(placement.home, "AGENTS.md"), "home rules");
  plant(join(placement.home, "sessions", "old.jsonl"), "never read");
  plant(join(placement.workspace, "src", "a.ts"), "a");
  const reads = (paths: HomePath[]) => ({ ...example, placementPaths: () => paths });

  const lay = await placementLayout(
    reads([
      { root: "osHome", path: ".agents/skills" },
      { root: "home", path: "AGENTS.md" },
      { root: "home", path: "missing" },
    ]),
    placement,
  );

  expect(lay(placement)).toEqual([
    file("workspace", "src/a.ts", "a"),
    file("osHome", ".agents/skills/tide/SKILL.md", "tide"),
    file("home", "AGENTS.md", "home rules"),
  ]);
  // A process that may read a mode-000 file (root) sees the whole-root walk reach the stray instead.
  const wholeRoot = placementLayout(reads([{ root: "osHome", path: "." }]), placement);
  if (canRead(join(placement.osHome, "unreadable.txt"))) {
    expect((await wholeRoot)(placement).map((file) => file.path)).toContain("stray.txt");
  } else {
    await expect(wholeRoot).rejects.toThrow(/EACCES/);
  }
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
  expect(placement.osHome).toBe(resolve(placement.osHome));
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
    osHome: join(root.path, "os-home"),
    workspace: join(root.path, "work-a"),
    tree: join(root.path, "work-a"),
  };
  const destination: Placement = {
    home: join(root.path, "sandbox", "home"),
    osHome: join(root.path, "sandbox", "os-home"),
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
    file("workspace", "notes.txt", "notes"),
    file("home", "projects/workspace/MEMORY.md", "memory"),
    file("home", "projects/workspace/skills/nod/SKILL.md", "nod"),
    file("home", "prompts/compact.md", "compact"),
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
    layoutOf(configDir, {
      home: "/tmp/example-os/.cfg/",
      osHome: "/tmp/example-os",
      workspace,
      tree: workspace,
    }),
  ).toBe("default");
  expect(
    layoutOf(configDir, {
      home: "/tmp/example-custom",
      osHome: "/tmp/example-os",
      workspace,
      tree: workspace,
    }),
  ).toBe("apart");
  expect(
    layoutOf(example, {
      home: "/tmp/example-os",
      osHome: "/tmp/example-os",
      workspace,
      tree: workspace,
    }),
  ).toBe("default");
  expect(
    layoutOf(example, {
      home: "/tmp/example-custom",
      osHome: "/tmp/example-os",
      workspace,
      tree: workspace,
    }),
  ).toBe("apart");
});

test("a caller's root is read as given and never made, the plug-in's default under it included; disposal removes the scratch roots and never the caller's", async () => {
  using root = tmpdirScope("verbatim-placement-");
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
  expect(root.leftovers().length).toBe(2);
  await placement[Symbol.asyncDispose]();
  expect(root.leftovers()).toEqual(["given-os-home"]);
});

test("a caller's root that is missing or a file is refused by its name before any scratch root is made", async () => {
  using root = tmpdirScope("verbatim-placement-");
  const file = join(root.path, "not-a-directory");
  writeFileSync(file, "");

  await expect(placementOf(example, { home: file })).rejects.toThrow(
    `the harness home ${file} is not a directory`,
  );
  await expect(placementOf(example, { osHome: join(root.path, "missing") })).rejects.toThrow(
    `the OS home ${join(root.path, "missing")} does not exist`,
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
    file("workspace", "docs/RULES.md", "inside rules"),
  ]);
  expect(await workspaceLayout(outside)).toEqual([file("workspace", "AGENTS.md", "shared rules")]);
  expect(await promptLaidFrom(inside)).toBe(`${EXAMPLE_PROMPT}\n\ninside rules`);
  expect(await promptLaidFrom(outside)).toBe(`${EXAMPLE_PROMPT}\n\nshared rules`);
});

// Read as UTF-8 text, 89 50 ff fe came back as ef bf bd 50 ef bf bd ef bf bd.
test("a file's bytes reach the layout and the laid tree unchanged", async () => {
  using root = tmpdirScope("verbatim-placement-");
  const workspace = join(root.path, "work");
  plant(join(workspace, "blob.bin"), BLOB);

  const lay = await placementLayout(example, {
    home: workspace,
    osHome: workspace,
    workspace,
    tree: workspace,
  });
  await using home = await makeHome("default", example.launch.homeUnder, lay);

  expect(lay(home)).toEqual([
    { kind: "file", root: "workspace", path: "blob.bin", bytes: BLOB, mode: 0o644 },
  ]);
  expect(readFileSync(join(home.workspace, "blob.bin"))).toEqual(BLOB);
});

// Written with no mode, a script the user runs as ./run lost its executable bit in the sandbox. The copy is the
// sandbox's own: a launcher rewrites a laid config, so a read-only file is laid writable by its owner.
test("an executable file keeps its mode through the layout and the laid tree, and a read-only one is laid writable by its owner", async () => {
  using root = tmpdirScope("verbatim-placement-");
  const workspace = join(root.path, "work");
  plant(join(workspace, "run"), "#!/bin/sh\n");
  chmodSync(join(workspace, "run"), 0o755);
  plant(join(workspace, "config.toml"), "model = 'x'\n");
  chmodSync(join(workspace, "config.toml"), 0o444);

  const lay = await placementLayout(example, {
    home: workspace,
    osHome: workspace,
    workspace,
    tree: workspace,
  });
  await using home = await makeHome("default", example.launch.homeUnder, lay);

  expect(lay(home)).toEqual([
    {
      kind: "file",
      root: "workspace",
      path: "config.toml",
      bytes: Buffer.from("model = 'x'\n"),
      mode: 0o644,
    },
    {
      kind: "file",
      root: "workspace",
      path: "run",
      bytes: Buffer.from("#!/bin/sh\n"),
      mode: 0o755,
    },
  ]);
  expect(statSync(join(home.workspace, "run")).mode & 0o777).toBe(0o755);
  expect(statSync(join(home.workspace, "config.toml")).mode & 0o777).toBe(0o644);
});

// A directory is made by what is laid under it, so an empty one went missing: a link to it dangled in the sandbox,
// and a harness that tells an empty skills directory from a missing one read the other state.
test("an empty directory is laid on its own, in the workspace and as a listed home path, so a link to one resolves", async () => {
  using root = tmpdirScope("verbatim-placement-");
  const workspace = workspaceWith(root.path, { alias: { link: "empty" } });
  mkdirSync(join(workspace, "empty"));
  const osHome = join(root.path, "os-home");
  mkdirSync(join(osHome, ".agents", "skills"), { recursive: true });
  const skills = {
    ...example,
    placementPaths: (): HomePath[] => [{ root: "osHome", path: ".agents/skills" }],
  };
  const placement = { home: workspace, osHome, workspace, tree: workspace };

  const lay = await placementLayout(skills, placement);
  await using home = await makeHome("default", example.launch.homeUnder, lay);

  expect(lay(placement)).toEqual([
    link("workspace", "alias", "empty"),
    { kind: "directory", root: "workspace", path: "empty" },
    { kind: "directory", root: "osHome", path: ".agents/skills" },
  ]);
  expect(statSync(join(home.workspace, "alias")).isDirectory()).toBe(true);
  expect(readdirSync(join(home.osHome, ".agents", "skills"))).toEqual([]);
});

// What can sit at a path, by how the walk reaches it, and what the sandbox then holds: one table over the tree the
// walk follows, so a new edge is a cell here, never a test of its own. The reaches: walked under the workspace,
// behind a link out of it, named by a plug-in's list under the home, and behind a link in the tree, through which
// nothing is reached, since that link is laid once, as a link. A file readable only through group or other bits
// (another user's 0o044) is a cell one user cannot make, so it has no row.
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
    out: "refused at work/into/self",
    listed: [linkAt("self/self", ".")],
    inLink: NOTHING,
  },
  ancestor: {
    walked: "refused at work/nest/up",
    out: "refused at work/into/nest/up",
    listed: "refused at home/nest/up",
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

function cellOf(entry: Laid, under: string): Cell {
  const path = entry.path.slice(under.length);
  if (entry.kind === "link") return { kind: "link", path, link: entry.link };
  if (entry.kind === "directory") return { kind: "directory", path };

  return {
    kind: "file",
    path,
    text: Buffer.from(entry.bytes).toString("utf8"),
    mode: entry.mode.toString(8),
  };
}

function refusalOf(root: string, error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const [path] = message.split(" is a symlink cycle");

  return `refused at ${relative(root, path ?? message)}`;
}

// One cell: the kind planted where the reach has it, the layout taken, and the entries at the kind's name alone.
// The directory the ancestor kind reaches holds a file nobody may read, so a walk that left its tree would fail on
// it instead of matching its row; a link to an ancestor is refused before anything above is opened.
async function observe(kind: Kind, reach: Reach): Promise<Outcome> {
  using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-matrix-"));
  await using servers = new AsyncDisposableStack();
  const work = join(root.path, "work");
  const home = join(root.path, "home");
  const dir = join(root.path, REACHES[reach].plantIn);
  for (const made of [work, home, dir]) mkdirSync(made, { recursive: true });
  const locked = join(root.path, REACHES[reach].above, "locked");
  plant(locked, "never read");
  chmodSync(locked, 0o000);
  if (reach === "out") symlinkSync(dir, join(work, "into"));
  if (reach === "inLink") symlinkSync("real", join(work, "alias"));
  const name = await PLANTERS[kind](dir, servers);
  const under = `${REACHES[reach].under}${name}`;
  const cellRoot = reach === "listed" ? "home" : "workspace";
  const plugin = {
    ...example,
    placementPaths: (): HomePath[] => (reach === "listed" ? [{ root: "home", path: name }] : []),
  };
  const placement = { home, osHome: home, workspace: work, tree: work };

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
