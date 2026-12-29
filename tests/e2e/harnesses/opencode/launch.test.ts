// The installed OpenCode against a store the writer filled: the harness bootstraps its own schema, the writer
// adds the fixture session, `resume` continues it with the history in the request, and `compact` summarizes it
// through the harness's own API. Skipped with the binary's name where it is not on PATH. A row the harness
// rejects, a flag it renamed, or a route it moved shows here and nowhere in the unit tier.
import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import which from "which";
import { launch } from "../../../../src/harnesses/opencode/launch/launch.ts";
import { locate } from "../../../../src/harnesses/opencode/session/locate.ts";
import { read } from "../../../../src/harnesses/opencode/session/read.ts";
import { write } from "../../../../src/harnesses/opencode/session/write.ts";
import type { Profile } from "../../../../src/profile/store/records.ts";
import type { ScriptedTurn } from "../../../../src/recorder/records.ts";
import { startRecorder } from "../../../../src/recorder/server.ts";
import {
  buildStore,
  fixture,
  type RowsFixture,
  type SchemaFixture,
  tableRows,
} from "../../../harnesses/opencode/harness/store.ts";

const BINARY = "opencode";
const PROFILE = fixture<Profile>("profile.json");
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
    const binaryPath = installed() ?? "";
    const version = execFileSync(binaryPath, ["--version"])
      .toString()
      .trim()
      .replace(/^opencode v?/, "");
    const binary = { path: binaryPath, version };
    const root = mkdtempSync(join(tmpdir(), "verbatim-opencode-e2e-"));
    const home = join(root, "home");
    const workspace = join(root, "workspace");
    const source = join(root, "source");
    try {
      mkdirSync(workspace, { recursive: true });
      writeFileSync(join(workspace, "notes.txt"), "the note\n");
      buildStore(
        source,
        fixture<SchemaFixture>("schema.json"),
        fixture<RowsFixture>("session.json"),
      );
      const document = await read(locate(source));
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
        harness: { name: BINARY, version },
        turns: [turn("Noted."), turn(SUMMARY)],
        callsBefore: 0,
      });
      const env = await launch.env({
        home,
        osHome: home,
        workspace,
        recorderUrl: recorder.url,
        model: "example-model",
      });
      bootstrap(binaryPath, workspace, env);
      const files = await write(trimmed, PROFILE, { home, workspace });
      await launch.resume({
        binary,
        home,
        osHome: home,
        workspace,
        sessionId: files.sessionId,
        text: "One more.",
      });
      await launch.compact({ binary, home, osHome: home, workspace, sessionId: files.sessionId });
      const calls = readFileSync(recorder.log, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(JSON.parse(line).body) as { messages: { role: string }[] });
      expect(calls).toHaveLength(2);
      expect(calls[0]?.messages.map((message) => message.role)).toEqual(EXPECTED_ROLES);
      const compaction = tableRows(files.paths[0] ?? "", "session_message", "seq").find(
        (row) => row.type === "compaction",
      );
      const data = JSON.parse(String(compaction?.data)) as { status: string; summary?: string };
      expect(data.status).toBe("completed");
      expect(data.summary).toBe(SUMMARY);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);
