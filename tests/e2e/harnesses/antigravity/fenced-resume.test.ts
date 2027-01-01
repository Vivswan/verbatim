// The writer and the compaction are proven only by the real binary, inside the repository's own sandbox: a
// conversation verbatim wrote must resume under `agy --conversation <id> -p`, the request agy then sends must carry
// the written history, the `/compact` turn must send agy's summary instruction, and a fresh id must start a
// conversation. The binary is the tier's pinned agy, installed or fetched into the tier's binary folder, and the fence
// the tier's, settled before the binary runs at all; a binary the tier cannot have skips or fails by its rule.
import { expect, setDefaultTimeout } from "bun:test";
import { harness } from "../../../../src/harnesses/antigravity/harness/harness.ts";
import { readTrajectory } from "../../../../src/harnesses/antigravity/session/read.ts";
import { writeTrajectory } from "../../../../src/harnesses/antigravity/session/write.ts";
import type { Recorded, ScriptedTurn } from "../../../../src/recorder/records.ts";
import { fenceHolds } from "../../../../src/sandbox/fence/control/network.ts";
import { sandboxPlacement } from "../../../../src/sandbox/process/home.ts";
import { openSandbox } from "../../../../src/sandbox/process/run.ts";
import {
  fixtureDb,
  profileFixture,
  withScratch,
} from "../../../harnesses/antigravity/harness/shared.ts";
import { CHILD_CAP, scaled } from "../../../helpers/host/constants.ts";
import { tierProof } from "../../helpers/tier.ts";

setDefaultTimeout(CHILD_CAP);

const MODEL = "example-model";
const USAGE = {
  input_tokens: 1,
  output_tokens: 1,
  cache_read_tokens: 0,
  cache_write_tokens: 0,
  reasoning_tokens: 0,
};

function reply(text: string): ScriptedTurn {
  return { text, tool_calls: [], stop: "end_turn", usage: USAGE };
}

// The last request's messages, each as its parts' types or the first 60 characters of their text.
function lastRequest(calls: readonly Recorded[]): string[][] {
  return (calls.at(-1)?.request?.messages ?? []).map((message) =>
    message.parts.map((part) => (part.type === "text" ? part.text.slice(0, 60) : part.type)),
  );
}

const NAME =
  "a written conversation resumes and compacts under the pinned agy inside the fence, and a fresh id starts";
await tierProof(harness, NAME, scaled(300_000), async ({ fence, binary }) => {
  const profile = profileFixture();
  await using sandbox = await openSandbox({
    harness,
    homeLayout: "default",
    binary,
    model: MODEL,
    configured: [],
    workspace: { kind: "laid", files: () => [] },
    fence,
    notice: () => {},
  });
  await withScratch(async (dir) => {
    const document = await readTrajectory(fixtureDb(dir));
    const written = await writeTrajectory(document, profile, sandboxPlacement(sandbox));

    const resumed = await sandbox.run({
      turn: { type: "user", text: "Say hello." },
      sessionId: written.sessionId,
      turns: [reply("Resumed once more.")],
    });
    expect(resumed.exitCode, resumed.stderr).toBe(0);
    expect(resumed.check !== undefined && fenceHolds(resumed.check)).toBe(true);
    const messages = lastRequest(resumed.calls);
    expect(messages[0]?.[0]).toStartWith("<USER_REQUEST>\nRead notes.txt, then the missing one.");
    expect(messages[1]).toEqual(["Reading it.", "tool_call"]);
    expect(messages[2]).toEqual(["tool_result"]);
    expect(messages.at(-2)?.[0]).toStartWith("<USER_REQUEST>\nSay hello.");
    expect(messages.at(-1)?.[0]).toStartWith("The following is a <SYSTEM_MESSAGE>");

    const compacted = await sandbox.run({
      turn: { type: "compact" },
      sessionId: written.sessionId,
      turns: [reply("<summary>Read notes.txt; the missing file was missing.</summary>")],
    });
    expect(compacted.exitCode, compacted.stderr).toBe(0);
    const compaction = lastRequest(compacted.calls);
    expect(compaction.at(-3)?.[0]).toStartWith("<USER_REQUEST>\n/compact");
    expect(compaction.at(-1)?.[0]).toStartWith("You have been working on the task described above");

    const after = await readTrajectory(written.paths[0] as string);
    const last = after.trajectory.trajectories[0]?.steps.at(-1);
    expect(last?.compaction?.summary).toBe(
      "<summary>Read notes.txt; the missing file was missing.</summary>",
    );

    const started = await sandbox.run({
      turn: { type: "user", text: "Start here." },
      sessionId: crypto.randomUUID(),
      turns: [reply("Started.")],
    });
    expect(started.exitCode, started.stderr).toBe(0);
    expect(lastRequest(started.calls)[0]?.[0]).toStartWith("<USER_REQUEST>\nStart here.");
  });
});
