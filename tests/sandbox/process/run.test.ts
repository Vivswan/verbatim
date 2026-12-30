// The sandbox is the probe's and `request --live`'s whole path: the example harness through the temp tree, the
// fence, the inner program, and the recorder.
//
// A request that never reached requests.jsonl, a session the harness did not grow, an exit code that hid a failed
// plug-in, a placement file the script did not see or the derivation did not fold, a fence that broke loopback, a
// result accepted without the control its fence needs, or a derived request that drifted from the live one would
// each pass a probe that still ran.
//
// A fence that mounted a fetched codex's bin/ alone would leave the ripgrep and the resources it reads beside
// itself outside the container; one that mounted an npm launcher's package alone would leave the platform package
// it resolves outside; one that took any package.json above a binary as its package would mount a home.
import { expect, setDefaultTimeout, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempDisposableSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type {
  Binary,
  Harness,
  Placement,
  SessionDocument,
  Turn,
} from "../../../src/harnesses/contract/records.ts";
import { harness as example } from "../../../src/harnesses/example/harness/harness.ts";
import {
  EXAMPLE_COMPACTION_PROMPT,
  EXAMPLE_NAME,
  EXAMPLE_PROMPT,
  EXAMPLE_TOOLS,
  EXAMPLE_VERSION,
} from "../../../src/harnesses/example/harness/records.ts";
import { probe } from "../../../src/harnesses/example/launch/probe.ts";
import {
  deriveRequest,
  promptFor,
  requestOf,
} from "../../../src/harnesses/example/request/request.ts";
import { locate } from "../../../src/harnesses/example/session/locate.ts";
import { laidText } from "../../../src/profile/probe/runner/records.ts";
import type { Fence } from "../../../src/profile/store/records.ts";
import { cacheRoot } from "../../../src/profile/store/records.ts";
import { readLog } from "../../../src/recorder/log.ts";
import { NONE_NOTICE, NONE_UNPLACED } from "../../../src/sandbox/fence/backends/none.ts";
import type { FenceChoice } from "../../../src/sandbox/fence/select/records.ts";
import { sandboxPlacement } from "../../../src/sandbox/process/home.ts";
import type { SandboxOptions } from "../../../src/sandbox/process/records.ts";
import {
  insideResultOf,
  mountsFor,
  openSandbox,
  type Sandbox,
} from "../../../src/sandbox/process/run.ts";
import { packageRoot } from "../../../src/sandbox/process/util.ts";
import { within } from "../../../src/shared/fs.ts";
import {
  documentWith,
  exampleProfile,
  MODEL,
  readFileTurn,
  scriptedRequests,
  sessionWith,
  textTurn,
} from "../../harnesses/example/harness/fixtures.ts";
import { SANDBOX_CAP } from "../../helpers/host/constants.ts";
import { type TmpdirScope, tmpdirScope, withVariable } from "../../helpers/host/env.ts";
import { withoutOrigins } from "../../request/fixtures.ts";
import { CLAIM, measuredClaim } from "./fixtures.ts";

// Most tests run the example as the sandbox's process, so the file runs under the sandbox cap.
setDefaultTimeout(SANDBOX_CAP);

const HELLO: Turn = { type: "user", text: "--hello: say hello." };
const NOTES_QUESTION: Turn = { type: "user", text: "What does notes.txt say?" };
const COMPACT: Turn = { type: "compact" };
const BINARY = (await example.launch.binary()) ?? { path: "", version: EXAMPLE_VERSION };
const FILES = (placement: Placement) =>
  probe.flatMap((suite) => suite.files(placement)).map(laidText);
const PROFILE = exampleProfile();

function options(fence: FenceChoice, notices: string[]): SandboxOptions {
  return {
    harness: example,
    homeLayout: "default",
    binary: BINARY,
    model: MODEL,
    files: FILES,
    fence,
    notice: (line) => notices.push(line),
  };
}

async function seeded(sandbox: Sandbox): Promise<string> {
  const written = await example.session.write(sessionWith([]), PROFILE, sandboxPlacement(sandbox));

  return written.sessionId;
}

// The session as the plug-in reads it back after a run, which a run that exited 0 must have written.
async function sessionAfter(sandbox: Sandbox, sessionId: string): Promise<SessionDocument> {
  const document = await example.session.read(sandbox.home, sessionId);
  if (document === undefined) throw new Error(`no session ${sessionId} under ${sandbox.home}`);

  return document;
}

test("a user turn, its text opening with a dash: one scripted request in requests.jsonl, equal to the derived one with the placed AGENTS.md folded in, and a session one turn longer", async () => {
  const notices: string[] = [];
  await using sandbox = await openSandbox(options("none", notices));
  const sessionId = await seeded(sandbox);

  const run = await sandbox.run({ turn: HELLO, sessionId, turns: [textTurn("Hello.")] });

  expect(run.stderr).toBe("");
  expect(run.exitCode).toBe(0);
  expect(run.fence).toBe("none");
  expect(run.check).toBeUndefined();
  expect(run.recorderUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  const [request] = await scriptedRequests(run.requestsLog);
  expect(request).toEqual(
    withoutOrigins(deriveRequest(sessionWith([]), PROFILE, HELLO, sandboxPlacement(sandbox), {})),
  );
  expect(request?.system?.[0]?.text).toContain("Keep every answer under ten words.");
  expect((await sessionAfter(sandbox, sessionId)).trajectory.trajectories[0]?.steps).toEqual([
    { source: "user", content: [{ type: "text", text: "--hello: say hello." }] },
    { source: "agent", content: [{ type: "text", text: "Hello." }], stop_reason: "end_turn" },
  ]);
  expect(notices).toHaveLength(1);
});

test("a tool turn: the tool reads the placed file, its result opens the second request, and both requests derive exactly", async () => {
  await using sandbox = await openSandbox(options("none", []));
  const sessionId = await seeded(sandbox);

  const run = await sandbox.run({
    turn: NOTES_QUESTION,
    sessionId,
    turns: [readFileTurn("notes.txt"), textTurn("It lists milk, eggs, and bread.")],
  });

  expect(run.stderr).toBe("");
  expect(run.exitCode).toBe(0);
  const after = await sessionAfter(sandbox, sessionId);
  const steps = after.trajectory.trajectories[0]?.steps ?? [];
  expect(steps).toHaveLength(3);
  expect(steps[1]).toEqual({
    source: "agent",
    content: [
      { type: "text", text: "Reading it." },
      { type: "action", action_id: "call_1" },
    ],
    actions: [
      {
        action_id: "call_1",
        name: "read_file",
        arguments: { path: "notes.txt" },
        output: [{ type: "text", text: "Milk, eggs, bread.\n" }],
      },
    ],
    stop_reason: "tool_use",
  });

  const midway = documentWith(steps.slice(0, 2));
  const framing = {
    harness: { name: EXAMPLE_NAME, version: EXAMPLE_VERSION },
    prompt: promptFor(EXAMPLE_PROMPT, sandbox.workspace),
    tools: EXAMPLE_TOOLS,
    compactionPrompt: EXAMPLE_COMPACTION_PROMPT,
  };
  expect(await scriptedRequests(run.requestsLog)).toEqual([
    withoutOrigins(
      deriveRequest(sessionWith([]), PROFILE, NOTES_QUESTION, sandboxPlacement(sandbox), {}),
    ),
    requestOf(midway, framing, undefined, MODEL),
  ]);
});

// The serials the run's recorder gave its calls, off the log's lines.
async function serialsLogged(log: string): Promise<number[]> {
  return (await readLog(log)).map((call) => call.serial);
}

test("a second run in one sandbox numbers its calls past the first's, so no answer id repeats within a session", async () => {
  await using sandbox = await openSandbox(options("none", []));
  const sessionId = await seeded(sandbox);

  const first = await sandbox.run({
    turn: NOTES_QUESTION,
    sessionId,
    turns: [readFileTurn("notes.txt"), textTurn("It lists milk, eggs, and bread.")],
  });
  const second = await sandbox.run({ turn: HELLO, sessionId, turns: [textTurn("Hello.")] });

  expect(await serialsLogged(first.requestsLog)).toEqual([1, 2]);
  expect(await serialsLogged(second.requestsLog)).toEqual([3]);
});

test("a compaction turn: the request ends in the compaction prompt and the reply becomes a compaction step", async () => {
  await using sandbox = await openSandbox(options("none", []));
  const sessionId = await seeded(sandbox);

  const run = await sandbox.run({ turn: COMPACT, sessionId, turns: [textTurn("Nothing yet.")] });

  expect(run.stderr).toBe("");
  expect(run.exitCode).toBe(0);
  const [request] = await scriptedRequests(run.requestsLog);
  expect(request).toEqual(
    withoutOrigins(deriveRequest(sessionWith([]), PROFILE, COMPACT, sandboxPlacement(sandbox), {})),
  );
  expect(request?.messages?.at(-1)).toEqual({
    role: "user",
    parts: [{ type: "text", text: EXAMPLE_COMPACTION_PROMPT }],
  });
  expect((await sessionAfter(sandbox, sessionId)).trajectory.trajectories[0]?.steps).toEqual([
    {
      source: "system",
      compaction: { trigger: "manual", boundary: "replace", summary: "Nothing yet." },
      content: [{ type: "text", text: "Nothing yet." }],
    },
  ]);
});

test("through the fence auto picks here, the recorder answers from inside and the control is on record", async () => {
  const notices: string[] = [];
  await using sandbox = await openSandbox(options("auto", notices));
  const sessionId = await seeded(sandbox);

  const run = await sandbox.run({ turn: HELLO, sessionId, turns: [textTurn("Hello.")] });

  expect(run.stderr).toBe("");
  expect(run.exitCode).toBe(0);
  expect(run.fence).toBe(sandbox.fence);
  expect(run.os).not.toBe("");
  expect(await scriptedRequests(run.requestsLog)).toHaveLength(1);
  if (sandbox.fence !== "none") {
    expect(run.check).toMatchObject({ loopback: true, outbound: { reading: "unreachable" } });
  }
  expect(notices).toHaveLength(1);
});

test("a resume of a session the home holds none of starts one under that id, from an empty history", async () => {
  await using sandbox = await openSandbox(options("none", []));

  const run = await sandbox.run({ turn: HELLO, sessionId: "fresh-1", turns: [textTurn("Hello.")] });

  expect(run.stderr).toBe("");
  expect(run.exitCode).toBe(0);
  const [request] = await scriptedRequests(run.requestsLog);
  expect(request?.model).toBe(MODEL);
  expect(request?.messages).toEqual([
    { role: "user", parts: [{ type: "text", text: HELLO.text }] },
  ]);
  const after = (await sessionAfter(sandbox, "fresh-1")).trajectory;
  expect(after.sessions[0]?.session_id).toBe("fresh-1");
  expect(after.trajectories[0]?.steps).toHaveLength(2);
});

test("a plug-in that fails inside ends the run with exit 1 and the reason on stderr, the recorder having started", async () => {
  await using sandbox = await openSandbox(options("none", []));
  const broken = locate(sandbox.home, "broken");
  mkdirSync(dirname(broken), { recursive: true });
  writeFileSync(broken, "not a session");

  const run = await sandbox.run({ turn: HELLO, sessionId: "broken", turns: [] });

  expect(run.exitCode).toBe(1);
  expect(run.stderr).toContain("the example script exited 1");
  expect(run.recorderUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  expect(existsSync(run.requestsLog)).toBe(false);
  expect(run.calls).toEqual([]);
});

const SEED_REFUSES: Harness = {
  ...example,
  launch: {
    ...example.launch,
    seed: async () => {
      throw new Error("seed refused");
    },
  },
};

const LEFTOVER_CASES: readonly [name: string, act: (tmp: TmpdirScope) => Promise<void>][] = [
  [
    "a successful run",
    async (tmp) => {
      await using sandbox = await openSandbox(options("none", []));
      const sessionId = await seeded(sandbox);
      await sandbox.run({ turn: HELLO, sessionId, turns: [textTurn("Hello.")] });

      expect(tmp.leftovers()).toHaveLength(1);
    },
  ],
  [
    "a run whose plug-in failed inside",
    async () => {
      await using sandbox = await openSandbox(options("none", []));
      const broken = locate(sandbox.home, "broken");
      mkdirSync(dirname(broken), { recursive: true });
      writeFileSync(broken, "not a session");
      await sandbox.run({ turn: HELLO, sessionId: "broken", turns: [] });
    },
  ],
  [
    "a seed the plug-in refused",
    async () => {
      const opening = openSandbox({ ...options("none", []), harness: SEED_REFUSES });

      await expect(opening).rejects.toThrow("seed refused");
    },
  ],
];

test.each(LEFTOVER_CASES)("after %s, nothing is left under the temp root", async (_name, act) => {
  using tmp = tmpdirScope("verbatim-run-test-");
  await act(tmp);

  expect(tmp.leftovers()).toEqual([]);
});

// Hand-written result records, as the inner program's file would hold them.
const RECORDER = { url: "http://127.0.0.1:1", log: "/recorder/requests.jsonl" };
const PASSED = { loopback: true, outbound: { reading: "unreachable", code: "ENETUNREACH" } };
const FAILED = { loopback: true, outbound: { reading: "reachable", code: "ECONNREFUSED" } };
const RAN_FENCED = { outcome: "ran", os: "linux 6.0", recorder: { ...RECORDER, check: PASSED } };
const RAN_BARE = { outcome: "ran", os: "linux 6.0", recorder: RECORDER };

const MISFITS: readonly [name: string, record: unknown, fence: Fence, message: string][] = [
  ["a fenced result with no control", RAN_BARE, "unshare", "without the control it needs"],
  [
    "a fenced result whose control failed",
    { ...RAN_FENCED, recorder: { ...RECORDER, check: FAILED } },
    "unshare",
    "without the control it needs",
  ],
  ["an unfenced result carrying a control", RAN_FENCED, "none", "carrying a control"],
];

test.each(MISFITS)("%s is refused by the outer process", (_name, record, fence, message) => {
  expect(() => insideResultOf(record, fence)).toThrow(message);
});

test("a result that fits its fence is accepted: a passing control under a fence, none under none", () => {
  expect(insideResultOf(RAN_FENCED, "unshare").outcome).toBe("ran");
  expect(insideResultOf(RAN_BARE, "none").outcome).toBe("ran");
});

function binaryAt(path: string, root?: string): Binary {
  return root === undefined ? { path, version: "1" } : { path, version: "1", root };
}

// A system temp directory inside this checkout puts every layout below under the package root, which the fence
// rightly covers once, so the layouts are not observable there.
const INSIDE_PACKAGE = within(packageRoot(), realpathSync(tmpdir()));

test.skipIf(INSIDE_PACKAGE)(
  "a fenced run mounts the binary's install by its layout: a declared root; an npm package and the optional dependencies installed for it; else its directory, or the file alone in an image bin directory; a cache inside stays writable",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-mounts-test-"));
    const real = realpathSync(scratch.path);
    const root = join(scratch.path, "root");
    const into = join(scratch.path, "into");
    const vendor = join(into, "package", "vendor", "t");
    const alone = join(scratch.path, "alone");
    const work = join(scratch.path, "work");
    const modules = join(scratch.path, "lib", "node_modules");
    const launcher = join(modules, "@example", "launcher");
    const store = join(scratch.path, "store", "launcher-plat");
    const tool = join(modules, "tool");
    const nested = join(tool, "node_modules", "@example", "nested");
    mkdirSync(join(root, "inside"), { recursive: true });
    mkdirSync(join(vendor, "bin"), { recursive: true });
    mkdirSync(alone);
    mkdirSync(join(work, "tools"), { recursive: true });
    mkdirSync(join(launcher, "bin"), { recursive: true });
    mkdirSync(store, { recursive: true });
    mkdirSync(join(tool, "bin"), { recursive: true });
    writeFileSync(join(into, "package", "package.json"), "{}\n");
    writeFileSync(join(vendor, "bin", "codex"), "");
    symlinkSync(join("package", "vendor", "t", "bin", "codex"), join(into, "codex"));
    writeFileSync(join(alone, "claude"), "");
    writeFileSync(join(root, "inside", "tool"), "");
    writeFileSync(join(work, "package.json"), "{}\n");
    writeFileSync(join(work, "tools", "claude"), "");
    // An npm launcher as its package declares it: one optional dependency per platform, the host's installed beside
    // it, here through a link as pnpm lays it, the others absent.
    const optionalDependencies = {
      "@example/launcher-plat": "1.0.0",
      "@example/launcher-other": "1.0.0",
    };
    writeFileSync(join(launcher, "package.json"), JSON.stringify({ optionalDependencies }));
    writeFileSync(join(launcher, "bin", "launcher.js"), "");
    writeFileSync(join(store, "package.json"), "{}\n");
    symlinkSync(store, join(modules, "@example", "launcher-plat"));
    writeFileSync(join(tool, "package.json"), "{}\n");
    writeFileSync(join(tool, "bin", "tool"), "");
    // A launcher nested under another package, its platform package hoisted to the top, where node finds its
    // manifest; a nearer directory of that name without one is not the package.
    mkdirSync(join(nested, "bin"), { recursive: true });
    mkdirSync(join(nested, "node_modules", "@example", "nested-plat"), { recursive: true });
    mkdirSync(join(modules, "@example", "nested-plat"));
    writeFileSync(join(modules, "@example", "nested-plat", "package.json"), "{}\n");
    const hoisted = { "@example/nested-plat": "1.0.0" };
    writeFileSync(join(nested, "package.json"), JSON.stringify({ optionalDependencies: hoisted }));
    writeFileSync(join(nested, "bin", "nested.js"), "");
    mkdirSync(join(modules, ".bin"));
    writeFileSync(join(modules, ".bin", "shim"), "");

    await withVariable("XDG_CACHE_HOME", join(scratch.path, "cache-home"), async () => {
      expect(mountsFor(root, binaryAt(join(into, "codex"), vendor))).toEqual({
        writable: [join(real, "root")],
        readOnly: [packageRoot(), join(real, "into", "package", "vendor", "t")],
      });
      expect(mountsFor(root, binaryAt(join(launcher, "bin", "launcher.js"))).readOnly).toEqual([
        packageRoot(),
        join(real, "lib", "node_modules", "@example", "launcher"),
        join(real, "lib", "node_modules", "@example", "launcher-plat"),
      ]);
      expect(mountsFor(root, binaryAt(join(tool, "bin", "tool"))).readOnly).toEqual([
        packageRoot(),
        join(real, "lib", "node_modules", "tool"),
      ]);
      expect(mountsFor(root, binaryAt(join(nested, "bin", "nested.js"))).readOnly).toEqual([
        packageRoot(),
        join(real, "lib", "node_modules", "tool", "node_modules", "@example", "nested"),
        join(real, "lib", "node_modules", "@example", "nested-plat"),
      ]);
      // A package.json above a bare binary, a project's or a home's, is not the binary's package.
      expect(mountsFor(root, binaryAt(join(work, "tools", "claude"))).readOnly).toEqual([
        packageRoot(),
        join(real, "work", "tools"),
      ]);
      expect(mountsFor(root, binaryAt(join(alone, "claude"))).readOnly).toEqual([
        packageRoot(),
        join(real, "alone"),
      ]);
      // /usr/bin is one of the image's own bin directories: a host keeping env there sees the file alone; one that
      // links it into a store has nothing of its own in those directories to show.
      if (realpathSync("/usr/bin/env") === "/usr/bin/env") {
        expect(mountsFor(root, binaryAt("/usr/bin/env")).readOnly).toEqual([
          packageRoot(),
          "/usr/bin/env",
        ]);
      }
      expect(mountsFor(root, binaryAt(join(modules, ".bin", "shim"))).readOnly).toEqual([
        packageRoot(),
        join(real, "lib", "node_modules"),
      ]);
      expect(mountsFor(root, BINARY).readOnly).toEqual([packageRoot()]);
      expect(mountsFor(root, binaryAt(join(root, "inside", "tool"))).readOnly).toEqual([
        packageRoot(),
      ]);
    });

    // The cache under the binary's directory: both mounted, the directory read-only and the cache writable inside it.
    await withVariable("XDG_CACHE_HOME", join(alone, ".cache"), async () => {
      mkdirSync(cacheRoot(process.env), { recursive: true });

      expect(mountsFor(root, binaryAt(join(alone, "claude")))).toEqual({
        writable: [join(real, "root"), realpathSync(cacheRoot(process.env))],
        readOnly: [packageRoot(), join(real, "alone")],
      });
    });
  },
);

// A run that claims a path for its workspace: under none the sandbox says the claim did not hold and runs in its
// own tree; under a fence passing the placement control the script's cwd is the claim and holds the laid files,
// the host having nothing there; under one failing it, the reason is on record and the run goes on in the tree.
// The fence auto picks here is measured once, so each case runs or skips by that measurement, never by a guess.
const CLAIMING = await measuredClaim(CLAIM, BINARY);
const PLACED = CLAIMING.placed;

test("under none, a claimed workspace stays in the sandbox's own tree: the outcome and the notice say why, the paths agree, and the run goes on there", async () => {
  const notices: string[] = [];
  await using sandbox = await openSandbox({ ...options("none", notices), workspaceAt: CLAIM });

  expect(sandbox.placing).toEqual({ at: CLAIM, placed: false, reason: NONE_UNPLACED });
  expect(sandbox.workspace).toBe(sandbox.tree);
  expect(notices).toEqual([
    `${NONE_NOTICE}; the workspace stays in the sandbox's own tree, not at ${CLAIM}: ${NONE_UNPLACED}`,
  ]);
  const sessionId = await seeded(sandbox);
  const run = await sandbox.run({ turn: HELLO, sessionId, turns: [textTurn("Hello.")] });
  expect(run.exitCode).toBe(0);
  const [request] = await scriptedRequests(run.requestsLog);
  expect(request?.system?.[0]?.text).toContain("Keep every answer under ten words.");
});

const SHOWN_AT_CLAIM =
  "through the fence auto picks here, a claimed workspace is shown at the claim: the script reads the laid files at its cwd there, the request derives for that placement, and the host is left as it was";

test.skipIf(!PLACED)(`${SHOWN_AT_CLAIM}${CLAIMING.skipped}`, async () => {
  const stood = existsSync(CLAIM);
  const notices: string[] = [];
  await using sandbox = await openSandbox({ ...options("auto", notices), workspaceAt: CLAIM });

  expect(sandbox.placing).toEqual({ at: CLAIM, placed: true });
  expect(sandbox.workspace).toBe(CLAIM);
  expect(sandbox.tree).toBe(join(sandbox.root, "workspace"));
  expect(notices).toEqual([
    `isolate: ${sandbox.fence} (${CLAIMING.tool}), the workspace at ${CLAIM}`,
  ]);
  const sessionId = await seeded(sandbox);
  // The file is asked for by the claim's own path: the script answers it only from a cwd at the claim, since it
  // reads nothing outside the workspace it stands in.
  const run = await sandbox.run({
    turn: NOTES_QUESTION,
    sessionId,
    turns: [readFileTurn(`${CLAIM}/notes.txt`), textTurn("It lists milk, eggs, and bread.")],
  });
  expect(run.stderr).toBe("");
  expect(run.exitCode).toBe(0);
  const [request] = await scriptedRequests(run.requestsLog);
  expect(request?.system?.[0]?.text).toContain("Keep every answer under ten words.");
  expect(request).toEqual(
    withoutOrigins(
      deriveRequest(sessionWith([]), PROFILE, NOTES_QUESTION, sandboxPlacement(sandbox), {}),
    ),
  );
  const steps = (await sessionAfter(sandbox, sessionId)).trajectory.trajectories[0]?.steps ?? [];
  expect(steps[1]?.actions?.[0]?.output).toEqual([{ type: "text", text: "Milk, eggs, bread.\n" }]);
  expect(existsSync(CLAIM)).toBe(stood);
});

const KEPT_IN_TREE =
  "through the fence auto picks here, which shows no tree at the claim, the run stays in the sandbox's own tree with the reason on record";
const SKIP_KEPT =
  PLACED || CLAIMING.fence === "none"
    ? ` (skipped: ${PLACED ? "the fence shows the tree at the claim" : "no fence works here"})`
    : "";

test.skipIf(PLACED || CLAIMING.fence === "none")(`${KEPT_IN_TREE}${SKIP_KEPT}`, async () => {
  const notices: string[] = [];
  await using sandbox = await openSandbox({ ...options("auto", notices), workspaceAt: CLAIM });

  expect(sandbox.placing).toMatchObject({ at: CLAIM, placed: false });
  expect(sandbox.placing?.placed === false && sandbox.placing.reason !== "").toBe(true);
  expect(sandbox.workspace).toBe(sandbox.tree);
  expect(notices[0]).toContain(
    `; the workspace stays in the sandbox's own tree, not at ${CLAIM}: `,
  );
  const sessionId = await seeded(sandbox);
  const run = await sandbox.run({ turn: HELLO, sessionId, turns: [textTurn("Hello.")] });
  expect(run.stderr).toBe("");
  expect(run.exitCode).toBe(0);
  const [request] = await scriptedRequests(run.requestsLog);
  expect(request?.system?.[0]?.text).toContain("Keep every answer under ten words.");
});
