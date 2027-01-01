// The request index names a message by SHA-256 over its canonical JSON, every key of the message as sent sorted
// deep, and a kept number literal (a lossless read of an integer past 2^53 - 1, which the harness itself spells in
// those digits) must enter that text as its digits: a sort that copies the literal's wrapper into a plain object
// hashes `{"rawJSON":"..."}` in its place, and the row naming that message is then pruned as unanswerable. The
// control is the same block with a plain number, which no wrapper carries. A system message sent with the per-turn
// control hashes with it (a harness-written session at 2.1.353 under a per-turn-effort string recorded the hash of
// the whole message, `output_config` included, not of its role and content), else the first request of every such
// session is pruned.
import { expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { messageHash } from "../../../../src/harnesses/claude-code/store/hash.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";

setDefaultTimeout(STORE_CAP);

const DIGITS = "100000000000000000000";

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

test("a block carrying a kept number literal hashes as the canonical text with the literal's digits; a plain number as its own", () => {
  const canonical = (digits: string) =>
    `{"content":[{"id":"toolu_1","input":{"big":${digits},"path":"/w/a.txt"},"name":"Read","type":"tool_use"}],"role":"assistant"}`;
  const block = (big: unknown) => ({
    type: "tool_use",
    name: "Read",
    input: { path: "/w/a.txt", big },
    id: "toolu_1",
  });

  expect(messageHash({ role: "assistant", content: [block(JSON.rawJSON(DIGITS))] })).toBe(
    sha256(canonical(DIGITS)),
  );
  expect(messageHash({ role: "assistant", content: [block(7)] })).toBe(sha256(canonical("7")));
});

test("a message sent with a key beside its role and content hashes with that key in sorted place; one with the key absent as role and content alone", () => {
  const block = { type: "text", text: "# Environment" };
  const control = { effort: "high" };

  expect(messageHash({ role: "system", content: [block], output_config: control })).toBe(
    sha256(
      '{"content":[{"text":"# Environment","type":"text"}],"output_config":{"effort":"high"},"role":"system"}',
    ),
  );
  expect(messageHash({ role: "system", content: [block], output_config: undefined })).toBe(
    sha256('{"content":[{"text":"# Environment","type":"text"}],"role":"system"}'),
  );
});
