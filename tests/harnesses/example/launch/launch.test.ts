// A fetched binary is what a probe of a pinned version runs: a copy that cannot resolve what it imports, one that
// a surrounding package.json could turn into CommonJS, one that ignores the endpoint and the model its
// environment names, or one labelled a version it does not report itself, would fail every pinned probe with the
// harness's own error and no pointer here.
import { aroundAll, describe, expect, onTestFinished, setDefaultTimeout, test, vi } from "bun:test";
import {
  mkdirSync,
  mkdtempDisposableSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  EXAMPLE_NAME,
  EXAMPLE_VERSION,
} from "../../../../src/harnesses/example/harness/records.ts";
import { continuous, launch } from "../../../../src/harnesses/example/launch/launch.ts";
import { read } from "../../../../src/harnesses/example/session/read.ts";
import { write } from "../../../../src/harnesses/example/session/write.ts";
import { startRecorder } from "../../../../src/recorder/server.ts";
import { runCollected } from "../../../../src/sandbox/process/util.ts";
import { placedAt } from "../../../helpers/contract/placement.ts";
import { SANDBOX_CAP } from "../../../helpers/host/constants.ts";
import { exampleProfile, scriptedRequests, sessionWith, textTurn } from "../harness/fixtures.ts";

// A fetch from a checkout bundles the script before the launcher runs, so the file runs under the sandbox cap.
setDefaultTimeout(SANDBOX_CAP);

// The two tests of the fetched copy share one fetch, into a folder whose package.json names CommonJS, since a copy
// that such a package.json turns into CommonJS is one of the faults above; the folder goes with the block, a
// failed fetch included, and a run of the refusals alone fetches nothing.
describe("the fetched launcher", () => {
  let fetched: Awaited<ReturnType<typeof launch.fetch>>;

  aroundAll(async (runSuite) => {
    using into = mkdtempDisposableSync(join(tmpdir(), "verbatim-launch-test-"));
    writeFileSync(join(into.path, "package.json"), '{ "type": "commonjs" }\n');
    fetched = await launch.fetch("9.9.9", into.path);
    await runSuite();
  }, SANDBOX_CAP);

  test("the fetched copy runs on its own, under a CommonJS package.json too: it reaches the endpoint its environment names with the model it names and grows the session", async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-launch-test-"));
    const home = join(scratch.path, "home");
    const workspace = join(scratch.path, "workspace");
    const log = join(scratch.path, "recorder");
    mkdirSync(workspace, { recursive: true });
    const written = await write(sessionWith([], null), exampleProfile(), placedAt(home, workspace));
    const session = written.paths[0] ?? "";

    let outcome: Awaited<ReturnType<typeof runCollected>>;
    {
      await using recorder = await startRecorder({
        directory: log,
        harness: { name: EXAMPLE_NAME, version: EXAMPLE_VERSION },
        turns: [textTurn("Hello.")],
        callsBefore: 0,
      });
      outcome = await runCollected(
        [process.execPath, fetched.path, `--session=${session}`, "--text=Say hello."],
        {
          cwd: workspace,
          env: {
            PATH: process.env.PATH,
            EXAMPLE_ENDPOINT: recorder.url,
            EXAMPLE_KEY: "example",
            EXAMPLE_KEY_HEADER: "authorization",
            EXAMPLE_MODEL: "env-model",
          },
        },
      );
    }

    expect(outcome.stderr).toBe("");
    expect(outcome.code).toBe(0);
    expect(
      (await scriptedRequests(join(log, "requests.jsonl"))).map((request) => request.model),
    ).toEqual(["env-model"]);
    expect((await read(session)).trajectory.trajectories[0]?.steps).toHaveLength(2);
  });

  test("a fetched launcher is the version it was fetched as by its own account, apart from the shipped script's", async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-launch-test-"));
    const installed = await launch.binary();
    if (installed === undefined)
      throw new Error("the shipped script is not here to compare against");

    const [fetchedSays, installedSays] = await Promise.all(
      [fetched, installed].map(async (binary) => {
        const result = await runCollected([process.execPath, binary.path, "--version"], {
          cwd: scratch.path,
          env: { PATH: process.env.PATH },
        });

        return result.stdout.trim();
      }),
    );

    expect(fetchedSays).toBe("9.9.9");
    expect(installedSays).not.toBe(fetchedSays);
  });
});

test.each([[""], ["9 9"], ["../x"]])(
  "fetch refuses the version %j, which no reference could print",
  async (version) => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-launch-test-"));

    await expect(launch.fetch(version, scratch.path)).rejects.toThrow(
      "malformed harness reference",
    );
  },
);

// One process takes each turn as one JSON-encoded line, so a text with a newline in it is one turn and one model
// call carrying the whole text, where a raw line per turn would make it two.
test("the one process takes a turn whose text holds a newline as one turn: one model call carrying the whole text", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-launch-test-"));
  const home = join(scratch.path, "home");
  const workspace = join(scratch.path, "workspace");
  const log = join(scratch.path, "recorder");
  mkdirSync(workspace, { recursive: true });
  const written = await write(sessionWith([], null), exampleProfile(), {
    home,
    userHome: scratch.path,
    workspace,
    tree: workspace,
  });
  const binary = await launch.binary();
  if (binary === undefined) throw new Error("the shipped script is not here to drive");
  const text = "Line one.\nLine two.";
  await using recorder = await startRecorder({
    directory: log,
    harness: { name: EXAMPLE_NAME, version: EXAMPLE_VERSION },
    turns: [textTurn("Hello.")],
    callsBefore: 0,
  });
  vi.stubEnv("EXAMPLE_ENDPOINT", recorder.url);
  vi.stubEnv("EXAMPLE_KEY", "example");
  vi.stubEnv("EXAMPLE_KEY_HEADER", "authorization");
  vi.stubEnv("EXAMPLE_MODEL", "env-model");
  onTestFinished(() => vi.unstubAllEnvs());

  const driven = await continuous({
    binary,
    home,
    userHome: scratch.path,
    workspace,
    sessionId: written.sessionId,
  });
  await driven.turn(text);
  await driven.close();

  const requests = await scriptedRequests(join(log, "requests.jsonl"));
  expect(requests).toHaveLength(1);
  expect(JSON.stringify(requests[0]?.messages?.at(-1))).toContain(JSON.stringify(text));
});

// The example's one read is the workspace's AGENTS.md. A link there pointing out of the workspace is the one path
// its walk reaches that a fence's fresh entry would hide, so it is declared from its real place, and the fence shows
// it there read-only; a regular file under the workspace, or none, declares nothing (GAPS symlink-out).
test("configuredPaths declares the target of a linked AGENTS.md outside the workspace, from its real place; a regular AGENTS.md, or none, declares nothing", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-example-configured-"));
  const root = realpathSync(scratch.path);
  const workspace = join(root, "workspace");
  mkdirSync(workspace);
  const placement = {
    home: join(root, "home"),
    userHome: join(root, "os-home"),
    workspace,
    tree: workspace,
  };

  expect(launch.configuredPaths(placement)).toEqual([]);

  writeFileSync(join(workspace, "AGENTS.md"), "Keep it short.\n");
  expect(launch.configuredPaths(placement)).toEqual([]);

  rmSync(join(workspace, "AGENTS.md"));
  writeFileSync(join(root, "shared.md"), "Shared rule.\n");
  symlinkSync(join("..", "shared.md"), join(workspace, "AGENTS.md"));
  expect(launch.configuredPaths(placement)).toEqual([
    { at: join(root, "shared.md"), from: join(root, "shared.md") },
  ]);
});
