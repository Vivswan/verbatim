// The transcript mirror is the one independent witness of what the decoder reads out of the database; a decoder
// that misread a field would go unnoticed if the cross-check stopped comparing it or compared it loosely.
import { expect, setDefaultTimeout, test } from "bun:test";
import { readConversation } from "../../../../src/harnesses/antigravity/store/store.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { fixtureDb, TRANSCRIPT, withScratch } from "../harness/shared.ts";
import { mirrorDisagreements, readTranscript } from "./mirror.ts";

setDefaultTimeout(STORE_CAP);

test("the fixture transcript agrees with the fixture database on every compared field", async () => {
  const conversation = await withScratch((dir) => readConversation(fixtureDb(dir)));

  expect(mirrorDisagreements(conversation, readTranscript(TRANSCRIPT))).toEqual([]);
});

test("a mirror line that differs is reported by step and field, and a short mirror by count", async () => {
  const conversation = await withScratch((dir) => readConversation(fixtureDb(dir)));
  const transcript = readTranscript(TRANSCRIPT);
  const [first, second, ...rest] = transcript;
  const changed = [first, { ...second, content: "Something else.", input_tokens: 11 }, ...rest];

  expect(mirrorDisagreements(conversation, changed as typeof transcript)).toEqual([
    'step 1 content: store "Reading it.", mirror "Something else."',
    "step 1 input_tokens: store 10, mirror 11",
  ]);
  expect(mirrorDisagreements(conversation, transcript.slice(0, 12))).toEqual([
    "step count: store 13, mirror 12",
  ]);
});
