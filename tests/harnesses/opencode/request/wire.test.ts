// The compile against the profile fixture: its transport sends nothing, the Responses cache key is the session's
// affinity as 2.7.0 spells it, and a live option the compiler sets differently is refused by name. A drift in the
// first would reach the network from a unit test; one in the others would show only as a `request --check` diff.

import { expect, spyOn, test } from "bun:test";
import { Message } from "@opencode/ai";
import { AI, ai } from "@opencode/ai/effect";
import { model as anthropicModel } from "@opencode/ai/providers/anthropic";
import { Effect } from "effect";
import { VERBATIM_EXTENSION_NAMESPACE } from "../../../../src/atif/document/records.ts";
import type { SessionDocument } from "../../../../src/harnesses/contract/records.ts";
import type { Profile } from "../../../../src/profile/store/records.ts";
import { DIALECTS } from "../../../../src/request/dialects.ts";
import type { JsonObject } from "../../../../src/shared/json.ts";
import { RESPONSES_PROFILE } from "../harness/store.ts";
import { derive, scratch, wire } from "./helpers.ts";

test("the compile sends nothing: a fetch that records its calls sees none from the derive, and sees the one the package's own fetch layer makes", async () => {
  using place = await scratch();
  using fetched = spyOn(globalThis, "fetch").mockImplementation(((
    input: string | URL | Request,
  ) => {
    throw new Error(
      `the stub answers nothing: ${input instanceof Request ? input.url : String(input)}`,
    );
  }) as unknown as typeof fetch);
  const urls = () =>
    fetched.mock.calls.map(([input]) => (input instanceof Request ? input.url : String(input)));

  const body = wire(place.document, { type: "user", text: "And now?" }, place);
  expect((body.messages as JsonObject[]).length).toBeGreaterThan(0);
  expect(urls()).toEqual([]);

  // The control: the same request through the package's fetch layer reaches the stub.
  const request = ai.request({
    model: anthropicModel("example-model", {
      baseURL: "http://example.invalid/v1",
      apiKey: "example-key",
    }),
    messages: [Message.make({ role: "user", content: [{ type: "text", text: "And now?" }] })],
  });
  const outcome = await Effect.runPromiseExit(
    ai.generate(request).pipe(Effect.provide(AI.layerFetch)),
  );
  expect(outcome._tag).toBe("Failure");
  expect(urls()).toEqual(["http://example.invalid/v1/messages?beta=true"]);
});

test("the Responses cache key is the session's affinity as 2.7.0 sends it: the fork source's id where the session row keeps one, a ses_ id of 64 hex digits without its prefix, any key cut to 64 characters", async () => {
  using place = await scratch();
  const [root] = place.document.trajectory.trajectories;
  if (root === undefined) throw new Error("the fixture has no trajectory");
  const header = (root.trajectory.extensions?.[VERBATIM_EXTENSION_NAMESPACE]?.record ??
    {}) as JsonObject;
  const withRoot = (trajectory_id: string, record: JsonObject): SessionDocument => ({
    ...place.document,
    trajectory: {
      ...place.document.trajectory,
      trajectories: [
        {
          ...root,
          trajectory_id,
          trajectory: {
            ...root.trajectory,
            extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { record: { ...header, ...record } } },
          },
        },
      ],
    },
  });
  const keyOf = (document: SessionDocument) =>
    DIALECTS["openai-responses"].render(
      derive(
        document,
        { type: "user", text: "More." },
        place,
        { model: "gpt-6.3-astra" },
        RESPONSES_PROFILE,
      ),
    ).prompt_cache_key;
  const hex64 = "0123456789abcdef".repeat(4);

  expect(
    keyOf(
      withRoot(root.trajectory_id, {
        fork_session_id: "ses_fork00000000000000000000001",
        fork_boundary: JSON.stringify({
          type: "before",
          messageID: "msg_0000000000000000000000000b",
        }),
      }),
    ),
  ).toBe("ses_fork00000000000000000000001");
  expect(
    keyOf(
      withRoot(root.trajectory_id, {
        fork_session_id: "ses_fork00000000000000000000001",
        fork_boundary: null,
      }),
    ),
  ).toBe(root.trajectory_id);
  expect(keyOf(withRoot(`ses_${hex64}`, {}))).toBe(hex64);
  expect(keyOf(withRoot(`ses_${"a".repeat(70)}`, {}))).toBe(`ses_${"a".repeat(60)}`);
});

test("a live option the compile sets differently is refused by name, nested values compared", async () => {
  using place = await scratch();
  const including: Profile = {
    ...RESPONSES_PROFILE,
    request: {
      ...RESPONSES_PROFILE.request,
      turn: {
        ...RESPONSES_PROFILE.request.turn,
        body: {
          ...RESPONSES_PROFILE.request.turn.body,
          include: ["reasoning.encrypted_content", "message.output_text.logprobs"],
        },
      },
    },
  };
  expect(() =>
    derive(
      place.document,
      { type: "user", text: "x" },
      place,
      { model: "gpt-6.3-astra" },
      including,
    ),
  ).toThrow('["include"] differ in value');
});
