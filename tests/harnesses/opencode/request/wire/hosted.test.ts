// What hosted.ts replays a provider-run call as: the provider's own item where the result encodes one it knows.

import { expect, setDefaultTimeout, test } from "bun:test";
import type { Step } from "../../../../../src/atif/document/records.ts";
import { DIALECTS } from "../../../../../src/request/dialects.ts";
import type { JsonObject } from "../../../../../src/shared/json.ts";
import { STORE_CAP } from "../../../../helpers/host/constants.ts";
import { RESPONSES_PROFILE } from "../../harness/store.ts";
import {
  derive,
  type Item,
  response,
  responsesInput,
  scratch,
  stored,
  USER_STEP,
  withSteps,
} from "../derive/helpers.ts";

setDefaultTimeout(STORE_CAP);

test("a call the provider ran itself replays as no call: its result goes as a user message in its place, and no output item follows (to-llm-message.ts, open-responses.ts)", async () => {
  using place = await scratch();
  const step = response(2, [
    { text: "Searching." },
    { call: "call_h", path: "/h", output: ["found"], executed: true },
    { text: "Done." },
  ]);
  const input = responsesInput(withSteps(place.document, [USER_STEP, step]), place);

  expect(input.map((item) => `${item.type}:${item.role ?? ""}`)).toEqual([
    "message:developer",
    "message:user",
    "message:assistant",
    "message:user",
    "message:assistant",
    "message:user",
  ]);
  expect(input[3]).toEqual({
    type: "message",
    role: "user",
    content: [{ type: "input_text", text: "found" }],
  });
});

test("an edited provider-run call takes the exemplar's executed flag, as the writer files it: a local call with its output", async () => {
  using place = await scratch();
  const edited = response(2, [
    { call: "call_h", path: "/h", output: ["found"], executed: true, edited: { path: "/x" } },
  ]);
  const input = responsesInput(withSteps(place.document, [USER_STEP, edited]), place);

  expect(input.map((item) => item.type)).toEqual([
    "message",
    "message",
    "function_call",
    "function_call_output",
    "message",
  ]);
  expect(input[2]).toMatchObject({ call_id: "call_h", arguments: JSON.stringify({ path: "/x" }) });
});

test("a provider-run call whose text result encodes the provider's own item replays that item, named by the call (to-llm-message.ts HOSTED_JSON_RESULT_KEY, open-responses.ts HostedToolItem)", async () => {
  using place = await scratch();
  const item = {
    type: "web_search_call",
    id: "ws_1",
    status: "completed",
    action: { type: "search", query: "q" },
  };
  const hosted = response(2, [
    { text: "Searching." },
    {
      call: "call_w",
      path: "/w",
      output: [JSON.stringify(item)],
      executed: true,
      native: { itemId: "ws_1", $opencodeJsonResult: true },
    },
    { text: "Done." },
  ]);
  const request = derive(
    stored(withSteps(place.document, [USER_STEP, hosted])),
    { type: "user", text: "More." },
    place,
    { model: "example-responses-model" },
    RESPONSES_PROFILE,
  );
  const input = DIALECTS["openai-responses"].render(request).input as JsonObject[];

  expect(input[3]).toEqual(item);
  expect(request.messages?.[3]?.origin).toEqual({ from: "action", step: 2, action: "call_w" });
  expect(input.map((entry) => entry.type)).toEqual([
    "message",
    "message",
    "message",
    "web_search_call",
    "message",
    "message",
  ]);
});

test(
  "under Responses a provider-run result replays as the provider's item only when its JSON is a hosted item the protocol or the OpenAI adapter knows, " +
    "under the result's item id, once per id in a response; a persistent-reasoning item is filtered out; " +
    "any other result is a user message of its text (open-responses.ts lowerMessages, openai-responses.ts PERSISTENT_ITEMS)",
  async () => {
    using place = await scratch();
    const hostedResult = (call: string, value: JsonObject): Item => ({
      call,
      path: "/h",
      output: [JSON.stringify(value)],
      executed: true,
      native: { itemId: String(value.id), $opencodeJsonResult: true },
    });
    const valid: JsonObject = {
      type: "web_search_call",
      id: "ws_1",
      status: "completed",
      action: { type: "search", query: "q" },
    };
    const itemsOf = (step: Step) => {
      const request = derive(
        stored(withSteps(place.document, [USER_STEP, step])),
        { type: "user", text: "More." },
        place,
        { model: "example-responses-model" },
        RESPONSES_PROFILE,
      );

      return {
        types: (DIALECTS["openai-responses"].render(request).input as JsonObject[]).map(
          (item) => item.type,
        ),
        origins: (request.messages ?? []).map((message) => message.origin),
      };
    };

    const twice = itemsOf(
      response(2, [
        hostedResult("call_a", valid),
        hostedResult("call_b", valid),
        { text: "Done." },
      ]),
    );
    expect(twice.types).toEqual(["message", "message", "web_search_call", "message", "message"]);
    expect(twice.origins[2]).toEqual({ from: "action", step: 2, action: "call_a" });

    const rejected = itemsOf(response(2, [hostedResult("call_c", { ...valid, status: 5 })]));
    expect(rejected.types).toEqual(["message", "message", "message", "message"]);
    expect(rejected.origins[2]).toEqual({ from: "action", step: 2, action: "call_c" });

    const unkeyed = itemsOf(response(2, [hostedResult("call_d", { ...valid, id: "ws1" })]));
    expect(unkeyed.types).toEqual(["message", "message", "message", "message"]);

    const clock = itemsOf(
      response(2, [
        hostedResult("call_e", { type: "clock_call", id: "cc_1", call_id: "x" }),
        { text: "Done." },
      ]),
    );
    expect(clock.types).toEqual(["message", "message", "message", "message"]);
    expect(clock.origins[2]).toEqual({ from: "step", step: 2 });

    const image = itemsOf(
      response(2, [
        hostedResult("call_f", {
          type: "image_generation_call",
          id: "ig_1",
          status: "completed",
          result: null,
        }),
      ]),
    );
    expect(image.types).toEqual(["message", "message", "image_generation_call", "message"]);

    // A type naming a prototype member is no hosted item: the result goes as a user message of its text.
    const proto = itemsOf(response(2, [hostedResult("call_g", { type: "toString", id: "x_1" })]));
    expect(proto.types).toEqual(["message", "message", "message", "message"]);
    expect(proto.origins[2]).toEqual({ from: "action", step: 2, action: "call_g" });
  },
);
