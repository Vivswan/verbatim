// The head names the written session, a fork's affinity and the project, and mints one trace context per request,
// both headers naming one span: a disagreement the request check cannot see, since it sets each header's unstable
// span aside on its own. The compile sends nothing, spells the Responses cache key as 2.7.0 does, and refuses by
// name a live option it sets differently.

import { expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { Message } from "@opencode/ai";
import { AI, ai } from "@opencode/ai/effect";
import * as anthropicEntry from "@opencode/ai/providers/anthropic";
import { model as anthropicModel } from "@opencode/ai/providers/anthropic";
import * as responsesEntry from "@opencode/ai/providers/openai/responses";
import * as compatibleEntry from "@opencode/ai/providers/openai-compatible";
import * as compatibleResponsesEntry from "@opencode/ai/providers/openai-compatible/responses";
import { supportsText } from "@opencode/core/model";
import { fromCatalogModel, withoutToolUpdates } from "@opencode/core/model-resolver";
import { decodeCompiledSnapshot } from "@opencode/core/models-dev";
import { bundled } from "@opencode/core/models-dev/bundled";
import { Session } from "@opencode/schema/session";
import { Hash } from "@opencode/util/hash";
import { Effect, Option, Schema } from "effect";
import { Headers, HttpTraceContext } from "effect/http";
import { omit, pick } from "es-toolkit";
import { rootTrajectory } from "../../../../src/atif/document/model.ts";
import { VERBATIM_EXTENSION_NAMESPACE } from "../../../../src/atif/document/records.ts";
import type { SessionDocument } from "../../../../src/harnesses/contract/records/records.ts";
import { RECORD_KEYS } from "../../../../src/harnesses/contract/walk/walk.ts";
import {
  BEDROCK_PROFILE_ONLY_IDS,
  OWN_PROVIDER,
  PACKAGES,
  providerEntryOf,
  providerFor,
  registeredRows,
} from "../../../../src/harnesses/opencode/harness/provider.ts";
import { headOf, languageModelOf } from "../../../../src/harnesses/opencode/request/wire.ts";
import { sessionIdOf } from "../../../../src/harnesses/opencode/session/write.ts";
import type { Profile } from "../../../../src/profile/store/records.ts";
import { DIALECTS } from "../../../../src/request/dialects.ts";
import type { Head } from "../../../../src/request/records.ts";
import type { JsonObject } from "../../../../src/shared/json.ts";
import { STORE_CAP, scaled } from "../../../helpers/host/constants.ts";
import { keysTo, planted } from "../../census/record-contract.ts";
import { expectUnwritable } from "../harness/refusals.ts";
import { PROFILE, RESPONSES_PROFILE } from "../harness/store.ts";
import { derive, scratch, wire } from "./helpers.ts";

setDefaultTimeout(STORE_CAP);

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
    // The betas follow the body the package compiled (anthropic-messages.ts requiredBetaHeaders), so the profile's
    // measured value yields to the compile's.
    "anthropic-beta": "interleaved-thinking-2025-05-14",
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

// A header the entry's configuration lays rides under the package's own and the harness's per-request ones (ai
// route/client.ts prepareRequest, send.ts), so the head gains it where the measured head lacks the name, with the
// value the compile's transport set, under the transport's lowercase name; a configured name the measured head
// carries is unmeasured and refused by name; a configured name the compile did not set is a defect named. The
// compile itself lays the entry's configured headers over the listing's own (languageModelOf merges the row's under
// the entry's, as core provider.ts mergeHeaders does), so the transport sets both.
test("the head gains a configured header the measured head lacks from the compile's headers, and refuses one the head carries", () => {
  const ids = {
    session: sessionId("ses_0000000000000000000000000a"),
    affinity: sessionId("ses_0000000000000000000000000a"),
  };
  const live: Head = { query: "", headers: { "anthropic-version": "2023-06-01" } };
  const compiled = (configured: Record<string, string>, headers: Record<string, string>) =>
    headOf(live, ids, "project", {
      provider: "example-gateway",
      api: "messages",
      body: {},
      headers,
      query: "",
      kind: "user",
      configured,
    }).headers;

  expect(
    compiled(
      { "X-Example-Gateway": "1" },
      { "anthropic-version": "2023-06-01", "x-example-gateway": "1", "x-api-key": "verbatim" },
    ),
  ).toEqual({ "anthropic-version": "2023-06-01", "x-example-gateway": "1" });
  expect(() =>
    compiled({ "Anthropic-Version": "2024-01-01" }, { "anthropic-version": "2024-01-01" }),
  ).toThrow(
    "the example-gateway entry sets the header anthropic-version, which the measured head carries; what the harness sends under the name is unmeasured; drop it or run with --live",
  );
  expect(() =>
    compiled({ "x-example-gateway": "1" }, { "anthropic-version": "2023-06-01" }),
  ).toThrow(
    "the compile set no x-example-gateway header under the example-gateway entry, whose configuration lays one",
  );

  const entry = providerEntryOf(OWN_PROVIDER, "example-model");
  const laid = languageModelOf({ ...entry, headers: { "X-Example-Gateway": "1" } });
  expect(laid.options?.http?.headers).toEqual({ "X-Example-Gateway": "1" });
  expect(languageModelOf(entry).options?.http?.headers).toBeUndefined();
  // Over a listing with headers of its own (a speed alias's betas), the configured headers ride over them: a
  // configured name replaces the listing's same name whatever its case.
  const fast = providerEntryOf(OWN_PROVIDER, "claude-opus-5-fast");
  expect(fast.model.headers).toEqual({ "anthropic-beta": "fast-mode-2026-02-01" });
  expect(
    languageModelOf({ ...fast, headers: { "X-Example-Gateway": "1" } }).options?.http?.headers,
  ).toEqual({ "anthropic-beta": "fast-mode-2026-02-01", "X-Example-Gateway": "1" });
  expect(
    languageModelOf({ ...fast, headers: { "Anthropic-Beta": "example-beta" } }).options?.http
      ?.headers,
  ).toEqual({ "Anthropic-Beta": "example-beta" });
});

// The copilot plug-in's request hook reads two headers off the body (plugin/provider/github-copilot.ts requestMetadata
// at v2.7.0): the initiator escalates to agent where the last message is not a plain user one (on Responses by the
// last input item's role, on Chat also where a tool message precedes it, on Messages where the user message holds
// tool results alone) and never back; the vision header is set where an image rides in any message, nested in a
// tool result or not. Under another entry the head is left alone, an alias of github-copilot among them: the plug-in's
// hooks filter on the provider id github-copilot itself (GithubCopilotPlugin registers them with that providerID).
test("under github-copilot the head carries x-initiator by the body's last message and copilot-vision-request by its images, as the hook sets them", () => {
  const ids = {
    session: sessionId("ses_0000000000000000000000000a"),
    affinity: sessionId("ses_0000000000000000000000000a"),
  };
  const live: Head = { query: "", headers: { "x-initiator": "user" } };
  const under = (
    api: string,
    body: JsonObject,
    provider = "github-copilot",
    kind: "user" | "compact" = "user",
  ) =>
    headOf(live, ids, "project", { provider, api, body, headers: {}, query: live.query, kind })
      .headers;
  const user = { role: "user", content: [{ type: "input_text", text: "hi" }] };
  const image = { role: "user", content: [{ type: "input_image", image_url: "data:" }] };

  expect(under("responses", { input: [user] })).toEqual({ "x-initiator": "user" });
  expect(under("responses", { input: [user, { role: "assistant", content: [] }] })).toEqual({
    "x-initiator": "agent",
  });
  expect(under("responses", { input: [image] })).toEqual({
    "x-initiator": "user",
    "copilot-vision-request": "true",
  });
  expect(
    under("responses", {
      input: [{ type: "function_call_output", output: [{ type: "input_image", image_url: "d" }] }],
    }),
  ).toEqual({ "x-initiator": "agent", "copilot-vision-request": "true" });
  expect(
    under("chat-completions", {
      messages: [
        { role: "tool", content: "ok" },
        { role: "user", content: [{ type: "text", text: "x" }] },
      ],
    }),
  ).toEqual({ "x-initiator": "agent" });
  expect(
    under("chat-completions", {
      messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "d" } }] }],
    }),
  ).toEqual({ "x-initiator": "user", "copilot-vision-request": "true" });
  expect(
    under("messages", {
      messages: [
        { role: "user", content: [{ type: "tool_result", tool_use_id: "t", content: [] }] },
      ],
    }),
  ).toEqual({ "x-initiator": "agent" });
  expect(
    under("messages", {
      messages: [
        {
          role: "user",
          content: [
            { type: "tool_result", tool_use_id: "t", content: [{ type: "image", source: {} }] },
            { type: "text", text: "and this" },
          ],
        },
      ],
    }),
  ).toEqual({ "x-initiator": "user", "copilot-vision-request": "true" });
  expect(
    under("messages", { messages: [{ role: "assistant", content: [] }] }, "anthropic"),
  ).toEqual({
    "x-initiator": "user",
  });
  expect(
    under("messages", { messages: [{ role: "assistant", content: [] }] }, "example-alias"),
  ).toEqual({
    "x-initiator": "user",
  });
  // A compaction turn is an interaction other than the agent loop, so the model.request hook sets agent whatever the
  // body's last message says (interactionType "conversation-compaction").
  expect(under("messages", { messages: [user] }, "github-copilot", "compact")).toEqual({
    "x-initiator": "agent",
  });
  expect(
    headOf({ query: "", headers: {} }, ids, "project", {
      provider: "github-copilot",
      api: "messages",
      body: { messages: [] },
      headers: {},
      query: "",
      kind: "user",
    }).headers,
  ).toEqual({ "x-initiator": "agent" });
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
  expectUnwritable(
    () => derive(withFork(place.document, source, '{"type":"after"}'), turn, place),
    `extensions["${VERBATIM_EXTENSION_NAMESPACE}"].record.fork_boundary`,
  );
  expectUnwritable(
    () => derive(withFork(place.document, "foreign", boundary), turn, place),
    `extensions["${VERBATIM_EXTENSION_NAMESPACE}"].record.fork_session_id`,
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
        { model: "example-responses-model" },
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
      { model: "example-responses-model" },
      including,
    ),
  ).toThrow('["include"] differ in value');
});

// The fold of a row into the entrypoint's model (wire.ts languageModelOf, resolvedModel) is the resolver's own
// (model-resolver.ts loadCatalogPackage, constructPackageModel, resolveCatalogModel, then resolveModel's strip), held
// here over every catalog model the entrypoints serve: the whole built model less the provider name (the resolver
// sets its canonical one, the port the entry's canonical or the entry id), the api (its base URL is the settings'),
// the auth (both carry the compile settings' type and key) and the transport settings, so a change of the vendor's
// fold or a row field the port drops fails here. The vendor module runs under bun in this test alone: its import
// graph carries the harness's package installer and a native addon the Node bundle cannot carry, so src ports the
// fold instead.
test(
  "the resolved model equals the resolver's over every catalog model the entrypoints serve, the alias rows' wire id, body and headers included, and the openai gpt row takes effort notes",
  () => {
    // What a provider entry refuses by name for a catalog row no request runs under: a model typed outside chat, and
    // a package that is no @opencode/ai entrypoint. Any other refusal is a defect of the census and fails the test.
    const OUTSIDE_A_REQUEST =
      /which no session's request takes|is no @opencode\/ai provider entrypoint/;
    // The transport settings the resolver adds and the compile's capturing transport never reads.
    const TRANSPORT_KEYS = ["timeout", "tls", "encoding"] as const;
    const settings = { baseURL: "http://127.0.0.1:9/v1", apiKey: "compile-key" };
    const entrypoints: Readonly<Record<string, unknown>> = {
      [PACKAGES.anthropic]: anthropicEntry,
      [PACKAGES.responses]: responsesEntry,
      [PACKAGES.compatible]: compatibleEntry,
      [PACKAGES.compatibleResponses]: compatibleResponsesEntry,
    };
    const entryOf = (provider: string, model: string) => {
      try {
        return providerEntryOf(provider, model);
      } catch (error) {
        if (OUTSIDE_A_REQUEST.test(String(error))) return undefined;
        throw error;
      }
    };
    // The resolver always sets the transport settings, so a row without headers or body leaves an empty http record
    // where the entrypoint set none: both read as none.
    const comparable = (model: object, http: Readonly<Record<string, unknown>> | undefined) => {
      const rest = http === undefined ? {} : omit(http, [...TRANSPORT_KEYS]);

      return {
        ...omit(model as Record<string, unknown>, ["provider", "api", "auth"]),
        options: {
          ...(model as { options?: Record<string, unknown> }).options,
          http: Object.keys(rest).length === 0 ? undefined : rest,
        },
      };
    };
    const served: string[] = [];
    // The rows as the harness registers them (registeredRows), which the test below holds to the raw snapshot.
    for (const row of registeredRows().values()) {
      for (const listed of row.models.values()) {
        const entry = entryOf(row.provider.id, listed.id);
        const module = entry === undefined ? undefined : entrypoints[entry.package];
        if (entry === undefined || module === undefined) continue;

        const theirs = withoutToolUpdates(
          Effect.runSync(
            fromCatalogModel(
              // The row's own settings under the compile's endpoint, as loadCatalogPackage hands them on.
              {
                ...listed,
                package: entry.package,
                settings: { ...listed.settings, ...settings },
              } as never,
              undefined,
              { loadPackage: () => Effect.succeed(module as never) },
            ),
          ),
        );
        const ours = languageModelOf(entry);
        expect(
          comparable(ours, ours.options?.http as Record<string, unknown> | undefined),
          `${row.provider.id}/${listed.id}`,
        ).toEqual(comparable(theirs, theirs.options?.http as Record<string, unknown> | undefined));
        served.push(`${row.provider.id}/${listed.id}`);
      }
    }
    // The rows the derive compiles through, and an alias row with a body and a header, are among the served: the
    // control on the loop above.
    expect(served).toEqual(
      expect.arrayContaining([
        "anthropic/claude-opus-5",
        "anthropic/claude-opus-5-fast",
        "openai/gpt-6.3-astra",
        "openai/gpt-6.1-sol-pro",
        "github-copilot/gpt-6.3-astra",
      ]),
    );
    // The catalog's word the layout relies on: a listed gpt row takes an effort note (its supportsEffortUpdates).
    expect(
      languageModelOf(providerEntryOf("openai", "gpt-6.3-astra")).capabilities?.reasoning?.updates,
    ).toBe(true);
    expect(
      languageModelOf(providerEntryOf("anthropic", "probe-model")).capabilities?.reasoning?.updates,
    ).toBeUndefined();
  },
  scaled(60_000),
);

// The catalog registers as the harness does (plugin/models-dev.ts snapshots, provider.ts index): a deprecated listing
// and a bedrock listing served through an inference profile alone are dropped, so a configured model the catalog then
// lacks starts from the vendor's default row and no provider is inferred from a dropped listing, and the last listing
// of a doubly listed id stands for it; the raw snapshot, decoded by the vendor's own decoder, is the independent source.
test("the catalog registers as the harness does: a deprecated alias falls to the default row, a bedrock profile-only id infers no provider, a doubly listed id resolves to its last listing", async () => {
  if (typeof bundled === "string") throw new Error("the bundled catalog is a bare string");
  const raw = await Effect.runPromise(decodeCompiledSnapshot(bundled));
  const listings = (provider: string, id: string) =>
    (raw.find((row) => row.info.id === provider)?.models ?? []).filter((model) => model.id === id);

  // openai/gpt-4o-fast is a deprecated alias of gpt-4o with a priority tier: the harness registers none, and a
  // session naming it compiles gpt-4o-fast itself with no tier.
  expect(
    listings("openai", "gpt-4o-fast").map((model) => [model.status, String(model.modelID)]),
  ).toEqual([["deprecated", "gpt-4o"]]);
  const fallen = languageModelOf(providerEntryOf("openai", "gpt-4o-fast"));
  expect(String(fallen.id)).toBe("gpt-4o-fast");
  expect(fallen.options?.http?.body).toBeUndefined();

  // amazon-bedrock/anthropic.claude-opus-5 is an active listing the harness drops (BEDROCK_PROFILE_ONLY_IDS), so a
  // document naming the id under no provider is refused, not inferred as bedrock's.
  expect(
    listings("amazon-bedrock", "anthropic.claude-opus-5").map((model) => model.status),
  ).toEqual(["active"]);
  expect(registeredRows().get("amazon-bedrock")?.models.has("anthropic.claude-opus-5")).toBe(false);
  expect(() => providerFor("anthropic.claude-opus-5", "agent.model")).toThrow(
    'no provider entry lists "anthropic.claude-opus-5"',
  );

  // Every registered row keeps exactly the active listings the vendor's own text predicate admits (model.ts
  // supportsText, run here under bun), a chat listing the catalog types otherwise kept as is, the bedrock row's
  // profile-only listings gone, filtered before the last listing of an id is taken, as the harness filters and
  // then indexes; the ported bedrock list names seven listings of this snapshot, each dropped.
  const profileOnly = (row: string, model: { id: unknown; modelID?: unknown }) =>
    row === "amazon-bedrock" && BEDROCK_PROFILE_ONLY_IDS.has(String(model.modelID ?? model.id));
  for (const row of raw) {
    const kept = registeredRows().get(row.info.id);
    if (kept === undefined) continue;
    const admitted = row.models.filter(
      (model) =>
        model.status !== "deprecated" &&
        ((model.type ?? "chat") !== "chat" || supportsText(model)) &&
        !profileOnly(row.info.id, model),
    );
    const expected = [...new Map(admitted.map((model) => [model.id, model])).values()];
    expect([...kept.models.keys()]).toEqual(expected.map((model) => model.id));
  }
  const bedrock = raw.find((row) => row.info.id === "amazon-bedrock")?.models ?? [];
  expect(bedrock.filter((model) => profileOnly("amazon-bedrock", model))).toHaveLength(7);

  // superbot-gg/superbot-fast is listed twice, the plain listing last, which the harness's index keeps.
  expect(
    listings("superbot-gg", "superbot-fast").map((model) => [String(model.modelID), model.body]),
  ).toEqual([
    ["superbot", { service_tier: "priority" }],
    ["superbot-fast", undefined],
  ]);
  const last = languageModelOf(providerEntryOf("superbot-gg", "superbot-fast"));
  expect(String(last.id)).toBe("superbot-fast");
  expect(last.options?.http?.body).toBeUndefined();
});
