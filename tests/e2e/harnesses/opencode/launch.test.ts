// The installed OpenCode against a store the writer filled, inside the tier's fence: a first turn has the harness
// bootstrap its own schema, the writer adds the fixture session, `resume` continues it with the history in the
// request, and `compact` summarizes it through the harness's own API. The binary is the tier's pinned opencode,
// installed or fetched into the tier's binary folder, and the fence the tier's, settled before the binary runs at
// all; a binary the tier cannot have skips or fails by its rule. A row the harness rejects, a flag it renamed, or a
// route it moved shows here and nowhere in the unit tier.
import { expect, setDefaultTimeout } from "bun:test";
import { mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { harness } from "../../../../src/harnesses/opencode/harness/harness.ts";
import { write } from "../../../../src/harnesses/opencode/session/write.ts";
import type { Recorded, ScriptedTurn } from "../../../../src/recorder/records.ts";
import { sandboxPlacement } from "../../../../src/sandbox/process/home.ts";
import { openSandbox } from "../../../../src/sandbox/process/run.ts";
import {
  buildStore,
  fixture,
  PROFILE,
  type RowsFixture,
  readStore,
  type SchemaFixture,
  tableRows,
} from "../../../harnesses/opencode/harness/store.ts";
import { CHILD_CAP, scaled } from "../../../helpers/host/constants.ts";
import { tierProof } from "../../helpers/tier.ts";

setDefaultTimeout(CHILD_CAP);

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
const NAME = `a store the writer filled resumes and compacts under the pinned ${BINARY} inside the fence`;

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

// The roles on the wire, as the harness sent them, off the one call a turn made.
function wireRoles(calls: readonly Recorded[]): string[] {
  expect(calls).toHaveLength(1);
  const body = JSON.parse(calls[0]?.body ?? "{}") as { messages?: { role: string }[] };

  return (body.messages ?? []).map((message) => message.role);
}

await tierProof(harness, NAME, scaled(300_000), async ({ fence, binary }) => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-e2e-"));
  const source = join(scratch.path, "source");
  buildStore(source, fixture<SchemaFixture>("schema.json"), fixture<RowsFixture>("session.json"));
  const document = await readStore(source);
  const [first] = document.trajectory.trajectories;
  if (first === undefined) throw new Error("the fixture has no trajectory");

  const trimmed = {
    blobs: document.blobs,
    trajectory: {
      ...document.trajectory,
      trajectories: [{ ...first, steps: first.steps.slice(0, 4) }],
    },
  };
  await using sandbox = await openSandbox({
    harness,
    homeLayout: "default",
    binary,
    configured: [],
    model: "example-model",
    workspace: { kind: "laid", files: () => [] },
    fence,
    notice: () => {},
  });
  writeFileSync(join(sandbox.workspace, "notes.txt"), "the note\n");

  // The harness creates its store on its first turn, so a fresh session's turn makes it before the writer adds
  // the fixture session to it.
  const started = await sandbox.run({
    turn: { type: "user", text: "Make the store." },
    sessionId: harness.session.mint(),
    turns: [turn("Made.")],
  });
  expect(started.exitCode, started.stderr).toBe(0);

  const files = await write(trimmed, PROFILE, sandboxPlacement(sandbox));
  const resumed = await sandbox.run({
    turn: { type: "user", text: "One more." },
    sessionId: files.sessionId,
    turns: [turn("Noted.")],
  });
  expect(resumed.exitCode, resumed.stderr).toBe(0);
  expect(wireRoles(resumed.calls)).toEqual(EXPECTED_ROLES);

  const compacted = await sandbox.run({
    turn: { type: "compact" },
    sessionId: files.sessionId,
    turns: [turn(SUMMARY)],
  });
  expect(compacted.exitCode, compacted.stderr).toBe(0);
  expect(compacted.calls).toHaveLength(1);
  const compaction = tableRows(files.paths[0] ?? "", "session_message", "seq").find(
    (row) => row.type === "compaction",
  );
  const data = JSON.parse(String(compaction?.data)) as { status: string; summary?: string };
  expect(data.status).toBe("completed");
  expect(data.summary).toBe(SUMMARY);
});
