// The example's script with a compaction that asks again, as a harness judging a summary by its template does: a
// first reply without the heading is refused and the body posted once more, and a second miss ends the turn naming
// the reply, as such a harness gives up. Under the build's writer suite the recorder answers the generic summary
// first, so only a compaction scripted the probe's own summary second passes here (build.test.ts).

import { EXAMPLE_COMPACTION_PROMPT } from "../../../../src/harnesses/example/harness/records.ts";
import {
  type Answer,
  asProgram,
  main,
  type Send,
  sendOverHttp,
} from "../../../../src/harnesses/example/launch/script.ts";
import { isJsonObject } from "../../../../src/shared/json.ts";

// The heading a summary opens with to be taken; the generic summary lacks it, the test's probe replies carry it.
const SUMMARY_HEADING = "## Summary";

// The text of a message's content as the wire carries it: the string itself, or its text blocks joined.
function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";

  return content
    .flatMap((block) => (isJsonObject(block) && typeof block.text === "string" ? [block.text] : []))
    .join("");
}

// Whether `body` posts the compaction: its last message carries the compaction prompt.
function compacting(body: string): boolean {
  const request: unknown = JSON.parse(body);
  const messages = isJsonObject(request) && Array.isArray(request.messages) ? request.messages : [];
  const last = messages.at(-1);

  return isJsonObject(last) && contentText(last.content) === EXAMPLE_COMPACTION_PROMPT;
}

// The text a reply carries.
function replyText(answer: Answer): string {
  const message: unknown = JSON.parse(answer.text);

  return isJsonObject(message) ? contentText(message.content) : "";
}

const asking: Send = async (url, headers, body) => {
  const first = await sendOverHttp(url, headers, body);
  if (!compacting(body) || first.status !== 200 || replyText(first).startsWith(SUMMARY_HEADING)) {
    return first;
  }

  const second = await sendOverHttp(url, headers, body);
  const text = replyText(second);
  if (second.status === 200 && !text.startsWith(SUMMARY_HEADING)) {
    throw new Error(`the summary asked for again misses ${SUMMARY_HEADING}: ${text}`);
  }

  return second;
};

await asProgram(() => main(process.argv.slice(2), process.env, process.cwd(), undefined, asking));
