// The codex derive under the built-in openai provider: the passthrough every item carries there as the profile's
// live body shows it, a stored item's as stored less what Codex never replays, a fresh item's minted, the effort
// update that closes the input, and the compaction refused where the provider's profile holds no compacted record.
// The rollouts and profiles are the hand-authored fixtures under tests/fixtures/sessions/codex.
import { expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import { getInUnsafe, setInUnsafe } from "@thi.ng/paths";
import { omit } from "es-toolkit";
import { VERBATIM_EXTENSION_NAMESPACE } from "../../../../src/atif/document/records.ts";
import { harness } from "../../../../src/harnesses/codex/harness/harness.ts";
import { sentItem } from "../../../../src/harnesses/codex/request/wire.ts";
import { read } from "../../../../src/harnesses/codex/session/read.ts";
import { write } from "../../../../src/harnesses/codex/session/write.ts";
import { writeLessRefused } from "../../../../src/harnesses/contract/harness/harness.ts";
import type { SessionDocument } from "../../../../src/harnesses/contract/records/records.ts";
import { UnsupportedFieldsError } from "../../../../src/harnesses/contract/walk/walk.ts";
import { SUITE_TRAJECTORIES } from "../../../../src/profile/probe/suite/trajectories.ts";
import { underModel } from "../../../../src/profile/probe/suite/util.ts";
import type { Profile } from "../../../../src/profile/store/records.ts";
import type { JsonObject } from "../../../../src/shared/json.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { planted } from "../../census/record-contract.ts";
import { PROFILE, withSteps } from "../harness/fixtures.ts";
import {
  FIXTURES,
  firstText,
  fresh,
  inputOf,
  isUuid,
  metadataOf,
  PASSTHROUGH,
  PLACEMENT,
  PROFILE_LITE,
  PROFILE_OPENAI,
  passthroughOf,
  RECORDED,
  requestFor,
  withPlacement,
} from "./helpers.ts";

setDefaultTimeout(STORE_CAP);

/** The plain route under openai: the launcher's plain profile (no tools declaration opens its body) with the passthrough on every item and no provenance, as the plain route's live body shows it. */
function plainOpenaiProfile(): Profile {
  const plainInput = PROFILE.request.turn.body.input as JsonObject[];
  const plainKind = (at: number): string => {
    if (at === 0) return "model.base_instructions";

    return at === plainInput.length - 1 ? "user.text" : "unknown";
  };

  return {
    ...PROFILE,
    provider: "openai",
    request: {
      ...PROFILE.request,
      turn: {
        ...PROFILE.request.turn,
        body: {
          ...PROFILE.request.turn.body,
          input: plainInput.map((item, at) => ({
            ...item,
            [PASSTHROUGH]: {
              turn_id: "00000000-0000-7000-8000-0000000000aa",
              create_time: 1772643600.1,
              content_item_kinds: [plainKind(at)],
            },
          })),
        },
      },
    },
  };
}

// The built-in provider keeps Codex's own request shape (measured on 0.179.0 under openai_base_url): a stored item
// goes with its passthrough as stored, a stored message without content kinds gets `unknown` per element, a fresh
// item is stamped with the turn's id and creation time and classified by its blocks, and the turn's reasoning
// effort closes the input; the live body under the launcher's own provider shows none of it, so the same rollout
// derives there without the passthrough and without the stored effort update.
test("under the openai profile the stored passthroughs stand, the fresh items are stamped and classified, and the effort update closes the input", async () => {
  const document = await read(join(FIXTURES, "openai.jsonl"));
  const request = await requestFor(
    document,
    PROFILE_OPENAI,
    { type: "user", text: "And now?" },
    PLACEMENT,
    RECORDED,
  );
  const input = inputOf(request);
  const turnId = String(metadataOf(request).turn_id);
  const stored = input.slice(0, 7);
  const fresh = input.slice(7);

  expect(stored.map((item) => [item.type, firstText(item)?.slice(0, 12) ?? ""])).toEqual([
    ["additional_tools", ""],
    ["message", "You are an e"],
    ["message", "<skills_inst"],
    ["message", "# AGENTS.md "],
    ["message", "Say hello."],
    ["configuration_update", ""],
    ["message", "Hello from t"],
  ]);
  // The stored passthroughs as the fixture has them, the item without a passthrough field left as stored.
  expect(stored.map((item) => passthroughOf(item)?.content_item_kinds)).toEqual([
    undefined,
    ["model.base_instructions"],
    ["host_skills.instructions", "permissions.instructions", "tools.deferred_namespaces"],
    ["agents_md.instructions", "environments.environment_context"],
    ["user.text"],
    undefined,
    ["unknown"],
  ]);
  expect(passthroughOf(stored[4])?.turn_id).toBe("00000000-0000-4000-8000-0000000000bb");

  // At the recorded world nothing is injected: the turn's text, stamped and classified, then the effort update.
  expect(fresh.map((item) => [item.type, item.role ?? "", firstText(item) ?? ""])).toEqual([
    ["message", "user", "And now?"],
    ["configuration_update", "", ""],
  ]);
  expect(passthroughOf(fresh[0])).toEqual({
    turn_id: turnId,
    create_time: expect.any(Number),
    content_item_kinds: ["user.text"],
    content_item_metadata: [{ provenance: { type: "user" } }],
  });
  expect(fresh[1]).toEqual({ type: "configuration_update", reasoning: { effort: "low" } });
  expect(isUuid(turnId, 7)).toBe(true);
});

test("under the launcher's own profile the same openai rollout derives without the passthroughs and without the stored effort update", async () => {
  const document = await read(join(FIXTURES, "openai.jsonl"));
  const input = inputOf(
    await requestFor(
      document,
      PROFILE_LITE,
      { type: "user", text: "And now?" },
      PLACEMENT,
      RECORDED,
    ),
  );

  expect(input.map((item) => item.type)).toEqual([
    "additional_tools",
    "message",
    "message",
    "message",
    "message",
    "message",
    "message",
  ]);
  expect(input.some((item) => PASSTHROUGH in item)).toBe(false);
});

// On the plain route Codex clears the provenance from every item (`clear_content_item_metadata`) and removes a
// passthrough the clearing leaves empty; a stored item keeps what else its passthrough held.
test("under openai on the plain route a stored call's provenance goes, and its passthrough whole when nothing else stood in it", async () => {
  const document = await read(join(FIXTURES, "tool-calls.jsonl"));
  // The fixture's first call, `call_1`, is the second item of its agent step.
  const at = [
    "trajectories",
    0,
    "steps",
    3,
    "extensions",
    VERBATIM_EXTENSION_NAMESPACE,
    "items",
    1,
    "item",
    PASSTHROUGH,
  ];
  expect(getInUnsafe(document.trajectory, at.slice(0, -1))).toMatchObject({
    type: "function_call",
    call_id: "call_1",
  });
  const provenance = [{ provenance: { type: "tool", namespace: "functions" } }];
  const callOf = async (given: SessionDocument): Promise<JsonObject | undefined> =>
    inputOf(
      await requestFor(
        given,
        plainOpenaiProfile(),
        { type: "user", text: "Next." },
        PLACEMENT,
        RECORDED,
      ),
    ).find((item) => item.type === "function_call" && item.call_id === "call_1");

  const bare = await callOf(planted(document, at, { content_item_metadata: provenance }));
  expect(bare).toBeDefined();
  expect(bare !== undefined && PASSTHROUGH in bare).toBe(false);
  expect(
    passthroughOf(
      await callOf(
        planted(document, at, {
          turn_id: "00000000-0000-4000-8000-0000000000bb",
          content_item_metadata: provenance,
        }),
      ),
    ),
  ).toEqual({ turn_id: "00000000-0000-4000-8000-0000000000bb" });
});

// A retained <command_sessions> fragment under the built-in provider: Codex renders the block anew as a developer
// item of its own before the turn's other items, under the harness provenance (measured in the fence).
test("under openai a retained command_sessions fragment renders anew as the turn's first item, attributed to the harness", async () => {
  const document = await read(join(FIXTURES, "openai.jsonl"));
  const blocks = ["trajectories", 0, "steps", 2, "content"];
  const parts = getInUnsafe(document.trajectory, blocks) as JsonObject[];
  const sessions = planted(document, blocks, [
    ...parts,
    { type: "text", text: "<command_sessions>running 1</command_sessions>" },
  ]);
  const items = inputOf(
    await requestFor(sessions, PROFILE_OPENAI, { type: "user", text: "x" }, PLACEMENT, RECORDED),
  );
  const fresh = items.findIndex(
    (item) =>
      item.role === "developer" &&
      Array.isArray(item.content) &&
      JSON.stringify(item.content).includes("<command_sessions>none</command_sessions>"),
  );
  expect(fresh).toBeGreaterThan(0);
  expect(items[fresh]?.content).toEqual([
    { type: "input_text", text: "<command_sessions>none</command_sessions>" },
  ]);
  expect(items[fresh]?.internal_chat_message_metadata_passthrough).toMatchObject({
    content_item_kinds: ["exec.command_sessions"],
    content_item_metadata: [{ provenance: { hook: false, type: "harness" } }],
  });
  expect(items.slice(fresh + 1).map((item) => item.role)).toEqual(["user"]);
});

// A stored effort update replays only with the flag Codex set on its line (`is_api_message`), and of two adjacent
// the latest alone is sent (`dedup_by` in `build_responses_request_base`).
test("under openai a stored effort update without harness_authored_configuration goes unsent, and of two adjacent the latest alone is sent", async () => {
  const document = await read(join(FIXTURES, "openai.jsonl"));
  const updates = async (given: SessionDocument): Promise<unknown[]> =>
    inputOf(
      await requestFor(given, PROFILE_OPENAI, { type: "user", text: "x" }, PLACEMENT, RECORDED),
    )
      .filter((item) => item.type === "configuration_update")
      .map((item) => (item.reasoning as JsonObject).effort);
  const stored = [
    "trajectories",
    0,
    "steps",
    5,
    "extensions",
    VERBATIM_EXTENSION_NAMESPACE,
    "items",
    0,
  ];

  expect(await updates(document)).toEqual(["low", "low"]);
  const unflagged = planted(document, [...stored, "line", "metadata"], {
    history_sequence: 6,
    sampled_through_sequence: 0,
    client_authored: false,
  });
  expect(await updates(unflagged)).toEqual(["low"]);
  const doubled = withSteps(document, (steps) => {
    const fifth = steps[5];
    if (fifth === undefined) throw new Error("the fixture has no sixth step");

    return [
      ...steps.slice(0, 6),
      setInUnsafe(
        fifth,
        ["extensions", VERBATIM_EXTENSION_NAMESPACE, "items", 0, "item", "reasoning", "effort"],
        "high",
      ),
      ...steps.slice(6),
    ];
  });
  expect(await updates(doubled)).toEqual(["high", "low"]);
});

// Under a profile with no compacted record (built under openai, where Codex compacts through the provider's own
// route) a compaction step is refused by name through the writer, so every caller writing under that profile (the
// writer suite, `request` under the provider's) meets one refusal and a drop removes the step's compaction; `to`
// writes under the launcher's own profile, which holds the record.
test("under openai a trajectory with a compaction step is refused by the writer at the step's compaction, and written less it on a drop", async () => {
  const entry = SUITE_TRAJECTORIES.find((suite) => suite.name === "after-compaction");
  if (entry === undefined) throw new Error("no after-compaction member");
  const document: SessionDocument = {
    trajectory: underModel(entry.trajectory, PROFILE_OPENAI.model, "openai"),
    blobs: new Map(),
  };
  await withPlacement({}, async (laid) => {
    const refusal = write(document, PROFILE_OPENAI, laid);
    await expect(refusal).rejects.toBeInstanceOf(UnsupportedFieldsError);
    await expect(refusal).rejects.toHaveProperty(
      "paths",
      expect.arrayContaining([expect.stringMatching(/^steps\[\d+\](\.compaction.*)?$/)]),
    );
    const dropped = await writeLessRefused(
      harness,
      document,
      PROFILE_OPENAI,
      laid,
      async () => new Map(),
    );
    expect(dropped.dropped.map((field) => field.why).join("\n")).toContain(
      "holds no compacted record",
    );
  });
});

// A stored message without content kinds reaches the provider with `unknown` per element (`to_annotated_content`
// in codex-rs/context-fragments), measured on a written session resumed under openai; on the plain route the
// provenance is cleared from every item (`clear_content_item_metadata`), which the live body shows by carrying
// none, so the derivation drops a stored one and mints none.
test("under openai a stored message without kinds gets unknown per element, and a plain-route body drops every provenance", async () => {
  const document = await read(join(FIXTURES, "openai.jsonl"));
  const withoutKinds = planted(
    document,
    [
      "trajectories",
      0,
      "steps",
      4,
      "extensions",
      VERBATIM_EXTENSION_NAMESPACE,
      "items",
      0,
      "item",
      PASSTHROUGH,
    ],
    { turn_id: "00000000-0000-4000-8000-0000000000bb" },
  );
  const attributed = inputOf(
    await requestFor(
      withoutKinds,
      PROFILE_OPENAI,
      { type: "user", text: "x" },
      PLACEMENT,
      RECORDED,
    ),
  );
  expect(passthroughOf(attributed[4])).toEqual({
    turn_id: "00000000-0000-4000-8000-0000000000bb",
    content_item_kinds: ["unknown"],
  });

  const plain = plainOpenaiProfile();
  const request = await requestFor(
    fresh(),
    plain,
    { type: "user", text: "x" },
    PLACEMENT,
    RECORDED,
  );
  const bare = inputOf(request);
  expect(bare.map((item) => item.type)).toEqual(bare.map(() => "message"));
  expect(bare.every((item) => passthroughOf(item)?.content_item_metadata === undefined)).toBe(true);
  // The plain route's base item is rebuilt per request, never recorded: its kind alone, no stamp.
  expect(passthroughOf(bare[0])).toEqual({ content_item_kinds: ["model.base_instructions"] });
  expect(passthroughOf(bare[1])).toEqual({
    turn_id: String(metadataOf(request).turn_id),
    create_time: expect.any(Number),
    content_item_kinds: expect.any(Array),
  });
  expect(passthroughOf(bare.at(-1))?.content_item_kinds).toEqual(["user.text"]);
});

// Codex reads three passthrough keys back from no rollout (`skip_deserializing`: a Code Mode cell's id and the
// host's record of executed calls) and writes the token count to no wire (`skip_serializing`), so a stored item
// carrying them reaches the provider without them, the rest as stored.
test("under openai a stored item's cell id, executed calls, completeness claim and token count go unsent", async () => {
  const document = await read(join(FIXTURES, "openai.jsonl"));
  const recorded = planted(
    document,
    [
      "trajectories",
      0,
      "steps",
      4,
      "extensions",
      VERBATIM_EXTENSION_NAMESPACE,
      "items",
      0,
      "item",
      PASSTHROUGH,
    ],
    {
      turn_id: "00000000-0000-4000-8000-0000000000bb",
      create_time: 1772643600.4,
      content_token_count: 12,
      content_item_kinds: ["user.text"],
      cell_id: "cell-1",
      executed_tool_calls: [{ name: "exec" }],
      tool_calls_complete: true,
    },
  );
  const input = inputOf(
    await requestFor(recorded, PROFILE_OPENAI, { type: "user", text: "x" }, PLACEMENT, RECORDED),
  );

  expect(passthroughOf(input[4])).toEqual({
    turn_id: "00000000-0000-4000-8000-0000000000bb",
    create_time: 1772643600.4,
    content_item_kinds: ["user.text"],
  });
});

// A new window's pair is recorded before it is sent, so its base item carries the turn's stamp; a legacy window's
// pair is rebuilt per request and carries its kind and provenance alone (measured on a to-written session).
test("under openai a new window's base item is stamped, every injected block is classified, and a legacy window's base is classified alone", async () => {
  const request = await requestFor(
    fresh(),
    PROFILE_OPENAI,
    { type: "user", text: "x" },
    PLACEMENT,
    RECORDED,
  );
  const anew = inputOf(request);
  const turnId = String(metadataOf(request).turn_id);
  const [, base, developer, environment] = anew;
  expect(anew.map((item) => item.type)).toEqual([
    "additional_tools",
    "message",
    "message",
    "message",
    "message",
    "configuration_update",
  ]);
  expect(passthroughOf(base)).toEqual({
    turn_id: turnId,
    create_time: expect.any(Number),
    content_item_kinds: ["model.base_instructions"],
    content_item_metadata: [{ provenance: { type: "harness", hook: false } }],
  });
  // The first context's developer item carries the skills, the permissions, and the deferred namespaces, the
  // user item the environment (no AGENTS.md at this placement).
  expect(passthroughOf(developer)).toEqual({
    turn_id: turnId,
    create_time: expect.any(Number),
    content_item_kinds: [
      "host_skills.instructions",
      "permissions.instructions",
      "tools.deferred_namespaces",
    ],
    content_item_metadata: [
      { provenance: { type: "skills" } },
      { provenance: { type: "harness", hook: false } },
      { provenance: { type: "tool", namespace: "tool_search" } },
    ],
  });
  expect(passthroughOf(environment)).toEqual({
    turn_id: turnId,
    create_time: expect.any(Number),
    content_item_kinds: ["environments.environment_context"],
    content_item_metadata: [{ provenance: { type: "harness", hook: false } }],
  });

  const legacy = inputOf(
    await requestFor(
      withSteps(fresh(), () => [{ source: "user", content: [{ type: "text", text: "Hi." }] }]),
      PROFILE_OPENAI,
      { type: "user", text: "x" },
      PLACEMENT,
      RECORDED,
    ),
  );
  expect(legacy[1]?.type).toBe("message");
  expect(passthroughOf(legacy[1])).toEqual({
    content_item_kinds: ["model.base_instructions"],
    content_item_metadata: [{ provenance: { type: "harness", hook: false } }],
  });
  // A user step written with no passthrough reaches the provider classified as unknown.
  expect(passthroughOf(legacy[2])).toEqual({ content_item_kinds: ["unknown"] });
});

// A rollout line's `id_allocation` is consumed into the item's id on reading and never sent, and an id with no
// allocation and no kind prefix is a provider's opaque one, removed before sending; an id the allocation vouches for
// stays whatever its spelling.
test("a stored item's id_allocation goes unsent, an opaque id without one goes, and one with an allocation stays", async () => {
  const document = await read(join(FIXTURES, "openai.jsonl"));
  const at = [
    "trajectories",
    0,
    "steps",
    4,
    "extensions",
    VERBATIM_EXTENSION_NAMESPACE,
    "items",
    0,
    "item",
  ];
  const allocation = { prefix: "msg", salt: "item", counter: 42 };
  const fourth = async (given: SessionDocument): Promise<JsonObject | undefined> =>
    inputOf(
      await requestFor(given, PROFILE_OPENAI, { type: "user", text: "x" }, PLACEMENT, RECORDED),
    )[4];

  const allocated = await fourth(planted(document, [...at, "id_allocation"], allocation));
  expect(allocated).toBeDefined();
  expect(allocated !== undefined && "id_allocation" in allocated).toBe(false);
  expect(allocated?.id).toBe(getInUnsafe(document.trajectory, [...at, "id"]));
  const opaque = await fourth(planted(document, [...at, "id"], "opaque"));
  expect(opaque !== undefined && "id" in opaque).toBe(false);
  expect(
    (
      await fourth(
        planted(planted(document, [...at, "id"], "opaque"), [...at, "id_allocation"], allocation),
      )
    )?.id,
  ).toBe("opaque");
});

// Under the launcher's own provider Codex clears the top-level `encrypted_content` of everything but reasoning and
// compaction, and a call's `encrypted_function_args` (the non-OpenAI branch of `client.rs`); under openai all stay.
test("under the launcher's own provider a message's encrypted content and a call's encrypted arguments go, a reasoning item's stays; under openai all stay", async () => {
  const calls = await read(join(FIXTURES, "tool-calls.jsonl"));
  const callAt = [
    "trajectories",
    0,
    "steps",
    3,
    "extensions",
    VERBATIM_EXTENSION_NAMESPACE,
    "items",
    1,
    "item",
  ];
  const messageAt = [
    "trajectories",
    0,
    "steps",
    3,
    "extensions",
    VERBATIM_EXTENSION_NAMESPACE,
    "items",
    0,
    "item",
  ];
  const sealed = planted(
    planted(calls, [...callAt, "encrypted_function_args"], "args-sealed"),
    [...messageAt, "encrypted_content"],
    "message-sealed",
  );
  const own = inputOf(
    await requestFor(sealed, PROFILE, { type: "user", text: "Next." }, PLACEMENT, RECORDED),
  );
  const call = own.find((item) => item.type === "function_call" && item.call_id === "call_1");
  expect(call !== undefined && "encrypted_function_args" in call).toBe(false);
  expect(own.some((item) => item.encrypted_content !== undefined)).toBe(false);
  const underOpenai = inputOf(
    await requestFor(
      sealed,
      plainOpenaiProfile(),
      { type: "user", text: "Next." },
      PLACEMENT,
      RECORDED,
    ),
  );
  expect(underOpenai.find((item) => item.call_id === "call_1")?.encrypted_function_args).toBe(
    "args-sealed",
  );
  expect(underOpenai.some((item) => item.encrypted_content === "message-sealed")).toBe(true);

  const reasoned = await read(join(FIXTURES, "reasoning-and-custom-tool.jsonl"));
  // A reasoning item's content is its step's reasoning part's signature, which the writer writes as the item's.
  const signatureAt = ["trajectories", 0, "steps", 3, "content", 0, "reasoning", "signature"];
  const withReasoning = inputOf(
    await requestFor(
      planted(reasoned, signatureAt, "reasoning-sealed"),
      PROFILE,
      { type: "user", text: "Next." },
      PLACEMENT,
      RECORDED,
    ),
  );
  expect(withReasoning.find((item) => item.type === "reasoning")?.encrypted_content).toBe(
    "reasoning-sealed",
  );
});

// serde writes `ResponseItem::Reasoning` (protocol/src/models.rs L1196-1209) with `summary` always, `content` under
// `skip_serializing_if = "should_serialize_reasoning_content"`, a predicate true for a list holding no
// `reasoning_text` entry and false for `None` or a list holding one, so the field is skipped for a text-only or empty
// list and written (null for `None`) otherwise; `encrypted_content` always, null where none. The builder renders an
// unsummarized reasoning part as `reasoning_text` content, which the wire carries, under either provider.
test("a reasoning item goes to the wire as serde writes it: reasoning_text content and a null content written, text-only or empty content skipped, encrypted_content null where none", () => {
  const own = { attributed: false, metadata: "none", effortUpdate: undefined } as const;
  const openai = { attributed: true, metadata: "kinds", effortUpdate: undefined } as const;
  const thought = {
    type: "reasoning",
    id: "rs_1",
    summary: [],
    content: [{ type: "reasoning_text", text: "weighing" }],
  };
  const quoted = {
    type: "reasoning",
    id: "rs_2",
    summary: [{ type: "summary_text", text: "**Plan**" }],
    content: [{ type: "text", text: "shown" }],
    encrypted_content: "enc",
  };

  for (const shape of [own, openai]) {
    expect(sentItem(thought, shape)).toEqual({ ...thought, encrypted_content: null });
    expect(sentItem(quoted, shape)).toEqual(omit(quoted, ["content"]));
    expect(sentItem({ ...quoted, content: [] }, shape)).toEqual(omit(quoted, ["content"]));
    expect(sentItem(omit(quoted, ["content"]), shape)).toEqual({ ...quoted, content: null });
    expect(sentItem({ ...quoted, content: null }, shape)).toEqual({ ...quoted, content: null });
  }
});
