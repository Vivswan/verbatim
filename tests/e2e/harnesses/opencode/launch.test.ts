// The installed OpenCode against a store the writer filled: the harness bootstraps its own schema, the writer
// adds the fixture session, `resume` continues it with the history in the request, and `compact` summarizes it
// through the harness's own API. Skipped with the binary's name where it is not on PATH. A row the harness
// rejects, a flag it renamed, or a route it moved shows here and nowhere in the unit tier.
import { expect, onTestFinished, test, vi } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import which from "which";
import { launch } from "../../../../src/harnesses/opencode/launch/launch.ts";
import { write } from "../../../../src/harnesses/opencode/session/write.ts";
import { readLog } from "../../../../src/recorder/log.ts";
import type { ScriptedTurn } from "../../../../src/recorder/records.ts";
import { startRecorder } from "../../../../src/recorder/server.ts";
import { runtimeRoot } from "../../../../src/sandbox/process/home.ts";
import { tempVariables } from "../../../../src/shared/temp.ts";
import { fixtureDocument, PROFILE, tableRows } from "../../../harnesses/opencode/harness/store.ts";
import { scaled } from "../../../helpers/host/constants.ts";

const BINARY = "opencode";
const SUMMARY = [
  "## Objective",
  "- Fix the typo.",
  "",
  "## Requirements",
  "- (none)",
  "",
  "## Decisions",
  "- (none)",
  "",
  "## Work State",
  "### Completed",
  "- Done.",
  "",
  "### Active",
  "- (none)",
  "",
  "### Blocked",
  "- (none)",
  "",
  "## Next Move",
  "1. (none)",
  "",
  "## Relevant Files",
  "- `notes.txt`: the note",
  "",
  "## Important Context",
  "- (none)",
].join("\n");
const EXPECTED_ROLES = ["user", "assistant", "user", "assistant", "user", "assistant", "user"];

function installed(): string | undefined {
  return which.sync(BINARY, { nothrow: true }) ?? undefined;
}

function turn(text: string): ScriptedTurn {
  return {
    text,
    tool_calls: [],
    stop: "end_turn",
    usage: {
      input_tokens: 300,
      output_tokens: 10,
      cache_read_tokens: 0,
      cache_write_tokens: 0,
      reasoning_tokens: 0,
    },
  };
}

/** The harness creates its store on any command; listing sessions is the one that makes no model call. */
function bootstrap(binaryPath: string, workspace: string, env: Record<string, string>): void {
  execFileSync(binaryPath, ["session", "list", "--standalone"], {
    cwd: workspace,
    env: { ...process.env, ...env },
    stdio: "ignore",
  });
}

test.skipIf(installed() === undefined)(
  `a store the writer filled resumes and compacts under the installed ${BINARY} (skipped where ${BINARY} is not on PATH)`,
  async () => {
    const binary = await launch.binary();
    if (binary === undefined) throw new Error(`${BINARY} is not on PATH`);
    const binaryPath = binary.path;
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-e2e-"));
    const root = scratch.path;
    const home = join(root, "home");
    const workspace = join(root, "workspace");
    mkdirSync(workspace, { recursive: true });
    writeFileSync(join(workspace, "notes.txt"), "the note\n");
    const document = await fixtureDocument();
    const [first] = document.trajectory.trajectories;
    if (first === undefined) throw new Error("the fixture has no trajectory");

    const trimmed = {
      blobs: document.blobs,
      trajectory: {
        ...document.trajectory,
        trajectories: [{ ...first, steps: first.steps.slice(0, 4) }],
      },
    };
    await using recorder = await startRecorder({
      directory: join(root, "log"),
      harness: { name: BINARY, version: binary.version },
      turns: [turn("Noted."), turn(SUMMARY)],
      callsBefore: 0,
    });
    using runtime = runtimeRoot();
    const env = await launch.env({
      home,
      osHome: home,
      workspace,
      recorderUrl: recorder.url,
      tempDir: join(root, "tmp"),
      runtimeDir: runtime.path,
      model: "example-model",
      sessionId: first.trajectory_id,
    });
    // The launchers spawn with process.env, which the inner program replaces inside the fence; here the launch's
    // environment and the test's own temp directory are stubbed over the test's for the commands.
    mkdirSync(join(root, "tmp"));
    for (const [name, value] of Object.entries({ ...env, ...tempVariables(join(root, "tmp")) })) {
      vi.stubEnv(name, value);
    }
    onTestFinished(() => vi.unstubAllEnvs());
    bootstrap(binaryPath, workspace, env);
    const files = await write(trimmed, PROFILE, {
      home,
      osHome: home,
      workspace,
      tree: workspace,
    });
    await launch.resume({
      binary,
      home,
      osHome: home,
      workspace,
      sessionId: files.sessionId,
      text: "One more.",
    });
    await launch.compact({ binary, home, osHome: home, workspace, sessionId: files.sessionId });
    const calls = (await readLog(recorder.log)).map(
      (call) => JSON.parse(call.body) as { messages: { role: string }[] },
    );
    expect(calls).toHaveLength(2);
    expect(calls[0]?.messages.map((message) => message.role)).toEqual(EXPECTED_ROLES);
    const compaction = tableRows(files.paths[0] ?? "", "session_message", "seq").find(
      (row) => row.type === "compaction",
    );
    const data = JSON.parse(String(compaction?.data)) as { status: string; summary?: string };
    expect(data.status).toBe("completed");
    expect(data.summary).toBe(SUMMARY);
  },
  scaled(300_000),
);
