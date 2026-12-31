// The head names the written session, a fork's affinity and the project, and mints one trace context per request,
// both headers naming one span: a disagreement the request check cannot see, since it sets each header's unstable
// span aside on its own. The compile sends nothing, spells the Responses cache key as 2.7.0 does, and refuses by
// name a live option it sets differently.

import { expect, spyOn, test } from "bun:test";
import { Message } from "@opencode/ai";
import { AI, ai } from "@opencode/ai/effect";
import { model as anthropicModel } from "@opencode/ai/providers/anthropic";
import { Session } from "@opencode/schema/session";
import { Hash } from "@opencode/util/hash";
import { Effect, Option, Schema } from "effect";
import { Headers, HttpTraceContext } from "effect/http";
import { omit, pick } from "es-toolkit";
import { rootTrajectory } from "../../../../src/atif/document/model.ts";
import { VERBATIM_EXTENSION_NAMESPACE } from "../../../../src/atif/document/records.ts";
import type { SessionDocument } from "../../../../src/harnesses/contract/records.ts";
import { RECORD_KEYS } from "../../../../src/harnesses/contract/walk.ts";
import { HARNESS_NAME } from "../../../../src/harnesses/opencode/harness/records.ts";
import { headOf } from "../../../../src/harnesses/opencode/request/wire.ts";
import { sessionIdOf } from "../../../../src/harnesses/opencode/session/write.ts";
import type { Profile } from "../../../../src/profile/store/records.ts";
import { DIALECTS } from "../../../../src/request/dialects.ts";
import type { Head } from "../../../../src/request/records.ts";
import type { JsonObject } from "../../../../src/shared/json.ts";
import { keysTo, planted } from "../../census/record-contract.ts";
import { PROFILE, RESPONSES_PROFILE } from "../harness/store.ts";
import { derive, scratch, wire } from "./helpers.ts";

const sessionId = Schema.decodeUnknownSync(Session.ID);

// The three headers that carry the session the provider's cache follows (session/model-request.ts).
const AFFINITY_HEADERS = ["x-session-affinity", "x-session-id", "x-opencode-session"];

function withFork(
  document: SessionDocument,
  source: string,
  boundary: string | null,
): SessionDocument {
  const forked = planted(document, keysTo(RECORD_KEYS).header("fork_session_id"), source);

  return planted(forked, keysTo(RECORD_KEYS).header("fork_boundary"), boundary);
}

// The head is the probe's with the writer's own ids where the harness names the session and the project, and a
// trace context minted here where it sends one (measured on 2.6.7); two derivations mint two.
test("the head names the written session in four headers and the project in one, and mints a trace context of its own per request", async () => {
  using place = await scratch();
  const turn = { type: "user", text: "And now?" } as const;
  const root = rootTrajectory(place.document.trajectory);
  const sessionId = sessionIdOf(root);
  const { b3, traceparent, ...fixed } = derive(place.document, turn, place).headers;
  const again = derive(place.document, turn, place).headers;

  expect(derive(place.document, turn, place).query).toBe("beta=true");
  expect(fixed).toEqual({
    ...omit(PROFILE.request.turn.headers, ["b3", "traceparent"]),
    "x-opencode-session": sessionId,
    "x-opencode-session-id": sessionId,
    "x-session-affinity": sessionId,
    "x-session-id": sessionId,
    // The harness's own scheme for a directory under no repository (measured on 2.6.7).
    "x-opencode-project": Hash.fast(`directory:${place.workspace}`),
  });
  expect(b3).toMatch(/^[0-9a-f]{32}-[0-9a-f]{16}-1-[0-9a-f]{16}$/);
  expect(traceparent).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
  expect(again.b3).not.toBe(b3);
});

// One trace context in two spellings: a reader takes the same sampled span from either header (effect's own W3C
// and B3 decoders), and the B3 tail is the span's parent, a span of its own. A head without the pair gains none.
test("the b3 and traceparent headers decode to one sampled span, the b3 tail another span's id; a head lacking a header never gains it", () => {
  const ids = {
    session: sessionId("ses_0000000000000000000000000a"),
    affinity: sessionId("ses_0000000000000000000000000a"),
  };
  const live: Head = { query: "beta=true", headers: { b3: "", traceparent: "" } };
  const { headers } = headOf(live, ids, "project");
  const w3c = Option.getOrThrow(HttpTraceContext.w3c(Headers.fromInput(headers)));
  const b3 = Option.getOrThrow(HttpTraceContext.b3(Headers.fromInput(headers)));
  const fields = ["traceId", "spanId", "sampled"] as const;
  const parent = headers.b3?.split("-")[3];

  expect(pick(b3, fields)).toEqual(pick(w3c, fields));
  expect(w3c.sampled).toBe(true);
  expect(parent).toMatch(/^[0-9a-f]{16}$/);
  expect(parent).not.toBe(w3c.spanId);
  expect(
    headOf({ query: "beta=true", headers: { "x-opencode-project": "" } }, ids, "project"),
  ).toEqual({
    query: "beta=true",
    headers: { "x-opencode-project": "project" },
  });
});

// A fork names itself in one header and its source in the three the provider's cache follows
// (session/affinity.ts); the boundary column is JSON text decoded as session/info.ts decodes it: a JSON null is no
// fork, and text that is no boundary refuses the record by path.
test("a fork with a boundary names itself in x-opencode-session-id and its source in the three affinity headers; a null boundary or an empty source is no fork, a column outside its grammar refuses", async () => {
  using place = await scratch();
  const turn = { type: "user", text: "And now?" } as const;
  const own = sessionIdOf(rootTrajectory(place.document.trajectory));
  const source = "ses_0000000000000000000000000a";
  const boundary = JSON.stringify({ type: "before", messageID: "msg_0000000000000000000000000b" });
  const affinity = (document: SessionDocument): string[] => {
    const { headers } = derive(document, turn, place);

    return AFFINITY_HEADERS.map((name) => headers[name] ?? "");
  };
  const forked = withFork(place.document, source, boundary);
  expect(derive(forked, turn, place).headers["x-opencode-session-id"]).toBe(own);
  expect(affinity(forked)).toEqual([source, source, source]);
  expect(affinity(withFork(place.document, source, "null"))).toEqual([own, own, own]);
  expect(affinity(withFork(place.document, source, null))).toEqual([own, own, own]);
  expect(affinity(place.document)).toEqual([own, own, own]);
  expect(() => derive(withFork(place.document, source, '{"type":"after"}'), turn, place)).toThrow(
    `${HARNESS_NAME} cannot write extensions["${VERBATIM_EXTENSION_NAMESPACE}"].record.fork_boundary: the column is no fork boundary: JSON null, or {type: before | through, messageID}`,
  );
  expect(() => derive(withFork(place.document, "foreign", boundary), turn, place)).toThrow(
    `${HARNESS_NAME} cannot write extensions["${VERBATIM_EXTENSION_NAMESPACE}"].record.fork_session_id: the column is no session id: one opening with ses`,
  );
  expect(affinity(withFork(place.document, "", boundary))).toEqual([own, own, own]);
});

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
