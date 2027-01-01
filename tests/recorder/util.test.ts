// The shared pieces against the provider's documented shapes: an OpenAI error envelope missing a field the SDKs
// read would pass the recorder and fail inside the harness.
import { expect, setDefaultTimeout, test } from "bun:test";
import { openaiChatVoice } from "../../src/recorder/openai-chat.ts";
import { openaiResponsesVoice } from "../../src/recorder/openai-responses.ts";
import type { Stamp, Voice } from "../../src/recorder/records.ts";
import { STORE_CAP } from "../helpers/host/constants.ts";

setDefaultTimeout(STORE_CAP);

const STAMP: Stamp = { serial: 7, time: new Date("2026-01-02T03:04:05Z") };
const VOICES: readonly [name: string, voice: Voice][] = [
  ["openai-responses", openaiResponsesVoice],
  ["openai-chat", openaiChatVoice],
];

test.each(VOICES)(
  "a body the %s dialect refuses gets the OpenAI error envelope",
  (_name, voice) => {
    expect(voice.error("input must be a list", STAMP)).toStrictEqual({
      error: {
        message: "input must be a list",
        type: "invalid_request_error",
        param: null,
        code: null,
      },
    });
  },
);
