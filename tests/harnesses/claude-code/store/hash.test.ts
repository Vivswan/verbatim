// The request index names a message by SHA-256 over its canonical JSON, the keys sorted deep, and a kept number
// literal (a lossless read of an integer past 2^53 - 1, which the harness itself spells in those digits) must enter
// that text as its digits: a sort that copies the literal's wrapper into a plain object hashes `{"rawJSON":"..."}`
// in its place, and the row naming that message is then pruned as unanswerable. The control is the same block
// with a plain number, which no wrapper carries.
import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { messageHash } from "../../../../src/harnesses/claude-code/store/hash.ts";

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
