// The codex derive's settle module through the derive: the compaction Codex runs before any turn once the count it
// seeds from the rollout reaches the configured thresholds, and the request settings the thread's last owned record
// and the home's config.toml settle, each rendered into the body as a fenced run of 0.180.0 measured Codex sends
// it. The rollouts and profiles are the hand-authored fixtures under tests/fixtures/sessions/codex.
import { expect, setDefaultTimeout, test } from "bun:test";
import { Buffer } from "node:buffer";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { getInUnsafe, setInUnsafe, updateInUnsafe } from "@thi.ng/paths";
import { omit } from "es-toolkit";
import { rootTrajectory } from "../../../../src/atif/document/model.ts";
import { type Step, VERBATIM_EXTENSION_NAMESPACE } from "../../../../src/atif/document/records.ts";
import type { StepExtension } from "../../../../src/harnesses/codex/harness/records.ts";
import type { deriveRequest } from "../../../../src/harnesses/codex/request/derive.ts";
import { unreportedItems } from "../../../../src/harnesses/codex/resumed/replay.ts";
import { read } from "../../../../src/harnesses/codex/session/read.ts";
import { extensionOf, threadIdOf } from "../../../../src/harnesses/codex/store/util.ts";
import type { SessionDocument, Turn } from "../../../../src/harnesses/contract/records/records.ts";
import type { Profile } from "../../../../src/profile/store/records.ts";
import { isJsonObject, type JsonObject } from "../../../../src/shared/json.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { planted } from "../../census/record-contract.ts";
import { PROFILE, readFixtureDocument, withSteps } from "../harness/fixtures.ts";
import {
  FIXTURES,
  firstText,
  fresh,
  GO_ON,
  inputOf,
  isUuid,
  keptRollout,
  PASSTHROUGH,
  PLACEMENT,
  PROFILE_LITE,
  PROFILE_OPENAI,
  RECORDED,
  requestFor,
  settingsEvent,
  settingsOf,
  texts,
  withPlacement,
} from "./helpers.ts";

setDefaultTimeout(STORE_CAP);

// A fresh thread's one exchange, the reply's usage summing to `total`, then a developer message after it where
// `trailing` says so.
function exchange(total: number, trailing = false): SessionDocument {
  return withSteps(fresh(), () => [
    { source: "user", content: [{ type: "text", text: "Hi." }] },
    {
      source: "agent",
      content: [{ type: "text", text: "Hello." }],
      metrics: { input_tokens: total - 40, output_tokens: 40 },
    },
    ...(trailing
      ? [{ source: "system", content: [{ type: "text", text: "Mind the plan." }] } as const]
      : []),
  ]);
}

// The text of the last input item the turn derives under `home`: the compaction prompt once the count reaches the
// limit, else the turn's own text.
async function lastText(
  document: SessionDocument,
  home: string,
  turn: Turn = GO_ON,
  profile: Profile = PROFILE,
): Promise<string | undefined> {
  return firstText(
    inputOf(await requestFor(document, profile, turn, { ...PLACEMENT, home }, RECORDED)).at(-1),
  );
}

// Codex compacts before any turn once the count reaches the limit (`run_pre_sampling_compact` runs before the
// input is recorded), so a user turn past it asks the compaction request too, its text held for after.
test("a user turn past the limit derives the compaction request, as the compact turn does", async () => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
  await withPlacement(
    { "home/config.toml": "model_auto_compact_token_limit = 128\n" },
    async (laid) => {
      const placement = { ...PLACEMENT, home: laid.home };
      const request = await requestFor(
        document,
        PROFILE,
        { type: "user", text: "Go on." },
        placement,
        RECORDED,
      );
      const input = inputOf(request);

      expect(input).toHaveLength(6);
      expect(firstText(input.at(-1))).toBe(PROFILE.wrapping.compaction_prompt);
      expect(request.tools).toEqual([]);
    },
  );
});

// Under the built-in provider the compaction goes through the provider's own route, which no fenced run measures,
// so a thread past its limit refuses by name on either turn kind; under the limit the user turn derives, its text's
// one token counting first (the fixture's count is 159).
test("under openai a thread past the limit refuses by name on a user turn and on a compact turn; under it the user turn derives", async () => {
  const document = await read(join(FIXTURES, "openai.jsonl"));
  await withPlacement(
    { "home/config.toml": "model_auto_compact_token_limit = 159\n" },
    async (laid) => {
      const placement = { ...PLACEMENT, home: laid.home };
      for (const turn of [{ type: "user", text: "x" }, { type: "compact" }] as const) {
        await expect(
          requestFor(document, PROFILE_OPENAI, turn, placement, RECORDED),
        ).rejects.toThrow(
          "under the provider openai Codex compacts through the provider's own route (compact_remote_v2), which the recorder cannot answer, so no fenced run measures it, --live included",
        );
      }
    },
  );
  await withPlacement(
    { "home/config.toml": "model_auto_compact_token_limit = 161\n" },
    async (laid) => {
      const placement = { ...PLACEMENT, home: laid.home };
      const input = inputOf(
        await requestFor(
          document,
          PROFILE_OPENAI,
          { type: "user", text: "x" },
          placement,
          RECORDED,
        ),
      );

      expect(input.at(-1)?.type).toBe("configuration_update");
    },
  );
});

// Codex compacts once the count reaches the automatic limit, which the configuration caps at nine tenths of
// `model_context_window` (`auto_compact_token_limit`), or the usable window, 95 percent of it
// (`usable_context_window`, `context_window_token_status`): a configured window alone judges a turn, and a
// configured limit above the cap yields to it.
test("a configured context window caps the automatic limit at nine tenths and judges a turn by itself", async () => {
  await withPlacement(
    {
      "home/config.toml": "model_context_window = 10000\nmodel_auto_compact_token_limit = 20000\n",
    },
    async (laid) => {
      // 9000 is the cap alone: under the usable window's 9500, at nine tenths of 10000; the asked text's two
      // tokens count first, so a total of 8998 reaches it.
      expect(await lastText(exchange(8998), laid.home)).toBe(PROFILE.wrapping.compaction_prompt);
      expect(await lastText(exchange(8997), laid.home)).toBe("Go on.");
    },
  );
  await withPlacement({ "home/config.toml": "model_context_window = 10000\n" }, async (laid) => {
    expect(await lastText(exchange(9500), laid.home)).toBe(PROFILE.wrapping.compaction_prompt);
    await expect(
      requestFor(
        exchange(140),
        PROFILE,
        { type: "compact" },
        { ...PLACEMENT, home: laid.home },
        RECORDED,
      ),
    ).resolves.toBeDefined();
  });
});

// Codex seeds its count from the last token_count event whose info is not null (`last_token_info_from_rollout`),
// in the rollout as written: a usage record never counts, a null-info event is passed over, and the event the writer
// adds after a fresh response's usage record sits where the planner puts the response, so a kept event later in the
// file still decides.
test("the count is the last token_count event with info in the written order: a rollout without one counts zero, a trailing null-info event changes nothing, and a fresh response before a kept event yields to it", async () => {
  const document = await read(join(FIXTURES, "openai.jsonl"));
  const { path, lines } = keptRollout(document);
  const isCount = (line: { type: string; payload: JsonObject }): boolean =>
    line.type === "event_msg" && line.payload.type === "token_count";
  const eventless = planted(
    document,
    [...path, "lines"],
    lines.filter((line) => !isCount(line)),
  );
  const nulled = planted(
    document,
    [...path, "lines"],
    [
      ...lines,
      {
        timestamp: "2026-03-04T17:00:02.000Z",
        ordinal: 14,
        type: "event_msg",
        payload: { type: "token_count", info: null, rate_limits: null },
      },
    ],
  );
  // The reply's usage record removed and its metrics changed: the writer renders a fresh usage record and its
  // event at the reply's place, before the kept event at ordinal 13, which still reports 159.
  const extensionAt = ["trajectories", 0, "steps", 6, "extensions", VERBATIM_EXTENSION_NAMESPACE];
  const withoutUsage = omit(getInUnsafe(document.trajectory, extensionAt) as JsonObject, ["usage"]);
  const fresher = planted(
    planted(document, extensionAt, withoutUsage),
    ["trajectories", 0, "steps", 6, "metrics"],
    { input_tokens: 10, output_tokens: 1 },
  );
  const freshAlone = planted(
    fresher,
    [...path, "lines"],
    lines.filter((line) => !isCount(line)),
  );
  await withPlacement(
    { "home/config.toml": "model_auto_compact_token_limit = 159\n" },
    async (laid) => {
      const placement = { ...PLACEMENT, home: laid.home };
      const turn = { type: "user", text: "x" } as const;
      const refuses = async (given: SessionDocument) =>
        await expect(requestFor(given, PROFILE_OPENAI, turn, placement, RECORDED)).rejects.toThrow(
          "compact_remote_v2",
        );
      const derives = async (given: SessionDocument) =>
        expect(
          inputOf(await requestFor(given, PROFILE_OPENAI, turn, placement, RECORDED)).at(-1)?.type,
        ).toBe("configuration_update");

      await derives(eventless);
      await refuses(nulled);
      await refuses(fresher);
      await derives(freshAlone);
    },
  );
});

// A count whose event does not say it holds the retained reasoning has it added (`get_total_token_usage`): every
// reasoning item with encrypted content before the last user turn boundary, three quarters of its encoded length
// less 650 bytes at four bytes a token (4000 characters: 588 tokens); an event saying the count holds it adds none.
// The trailing `More.` past the boundary counts two tokens and the asked text `Go on.` two on top, so the count is
// 1592, and 1593 is one past it.
test("retained encrypted reasoning before the last user turn is added to a count that does not hold it, and not to one that does", async () => {
  const document = await read(join(FIXTURES, "reasoning-and-custom-tool.jsonl"));
  const { path, lines } = keptRollout(document);
  const total = 1000;
  // The person's second message makes the reasoning of the third step history before the last user turn; the event
  // the rollout keeps reports the count and whether it holds the retained reasoning. The event carries the whole
  // usage shape the reader wrote (extension.schema.json), so the walk admits the kept record.
  const usage = {
    input_tokens: 990,
    cached_input_tokens: 0,
    cache_write_input_tokens: 0,
    output_tokens: 10,
    reasoning_output_tokens: 0,
    total_tokens: total,
  };
  const says = (includes: boolean): SessionDocument =>
    planted(
      withSteps(document, (steps) => [
        ...steps,
        { source: "user", content: [{ type: "text", text: "More." }] },
      ]),
      [...path, "lines"],
      [
        ...lines,
        {
          timestamp: "2026-03-04T17:00:02.000Z",
          ordinal: 13,
          type: "event_msg",
          payload: {
            type: "token_count",
            info: {
              total_token_usage: usage,
              last_token_usage: usage,
              last_usage_includes_reasoning: includes,
              model_context_window: null,
            },
            rate_limits: null,
          },
        },
      ],
    );
  // The third step's reasoning part, whose signature the writer writes as the item's encrypted content, 4000
  // characters long.
  const encrypted = (given: SessionDocument): SessionDocument =>
    planted(
      given,
      ["trajectories", 0, "steps", 3, "content", 0, "reasoning", "signature"],
      "A".repeat(4000),
    );
  await withPlacement(
    { "home/config.toml": `model_auto_compact_token_limit = ${total + 588}\n` },
    async (laid) => {
      expect(await lastText(encrypted(says(false)), laid.home)).toBe(
        PROFILE.wrapping.compaction_prompt,
      );
      expect(await lastText(encrypted(says(true)), laid.home)).toBe("Go on.");
      expect(await lastText(says(false), laid.home)).toBe("Go on.");
    },
  );
  await withPlacement(
    { "home/config.toml": `model_auto_compact_token_limit = ${total + 592}\n` },
    async (laid) => {
      expect(await lastText(encrypted(says(false)), laid.home)).toBe(
        PROFILE.wrapping.compaction_prompt,
      );
    },
  );
  await withPlacement(
    { "home/config.toml": `model_auto_compact_token_limit = ${total + 593}\n` },
    async (laid) => {
      expect(await lastText(encrypted(says(false)), laid.home)).toBe("Go on.");
    },
  );
  // A trailing notice of an aborted turn is a user-role fragment, no turn boundary (`is_user_turn_boundary`): the
  // reasoning stays after the last user turn and counts for nothing.
  const aborted = planted(
    encrypted(says(false)),
    ["trajectories", 0, "steps", 5, "content", 0, "text"],
    "<turn_aborted>\nThe user interrupted.\n</turn_aborted>",
  );
  await withPlacement(
    { "home/config.toml": `model_auto_compact_token_limit = ${total + 588}\n` },
    async (laid) => {
      expect(await lastText(aborted, laid.home)).toBe("Go on.");
    },
  );
  // No event at all seeds no count: the retained reasoning alone is the count (`get_total_token_usage` with none).
  const eventless = encrypted(
    withSteps(document, (steps) => [
      ...steps,
      { source: "user", content: [{ type: "text", text: "More." }] },
    ]),
  );
  await withPlacement(
    { "home/config.toml": "model_auto_compact_token_limit = 592\n" },
    async (laid) => {
      expect(await lastText(eventless, laid.home)).toBe(PROFILE.wrapping.compaction_prompt);
    },
  );
  await withPlacement(
    { "home/config.toml": "model_auto_compact_token_limit = 593\n" },
    async (laid) => {
      expect(await lastText(eventless, laid.home)).toBe("Go on.");
    },
  );
});

// Measured in the fence on 0.179.0 under gpt-6.3-astra and under the probe name: config.toml's key reaches the body
// as Codex renders it (`build_reasoning`, `create_text_param_for_request`, `get_service_tier`), the launcher's own
// provider carrying no `stream_options`. The synthetic fallback, which the live body shows by carrying no effort
// and no `text` (no catalog entry: no default level, no verbosity, no tiers), takes the effort and the summary
// alone; its configured verbosity is ignored, a `priority` tier dropped, `flex` kept, as Codex drops a tier the
// entry does not list (`supports_service_tier`) and ignores a verbosity the model lacks.
test("config.toml's effort, summary, verbosity and service tier reach the derived body as Codex sends them; the synthetic fallback takes the effort and the summary, ignores the verbosity and keeps flex", async () => {
  const lite = await read(join(FIXTURES, "lite.jsonl"));
  const plain = await read(join(FIXTURES, "text-turn.jsonl"));
  const liteBody = {
    reasoning: { effort: "low", context: "all_turns" },
    text: { verbosity: "low" },
    include: ["reasoning.encrypted_content"],
  };
  const plainBody = { reasoning: { summary: "auto" }, include: ["reasoning.encrypted_content"] };
  const cases: [string, SessionDocument, Profile, JsonObject, JsonObject][] = [
    ["", lite, PROFILE_LITE, liteBody, liteBody],
    [
      'model_reasoning_effort = "high"\n',
      lite,
      PROFILE_LITE,
      liteBody,
      {
        ...liteBody,
        reasoning: { effort: "high", context: "all_turns" },
      },
    ],
    [
      'model_reasoning_summary = "detailed"\n',
      lite,
      PROFILE_LITE,
      liteBody,
      {
        ...liteBody,
        reasoning: { effort: "low", summary: "detailed", context: "all_turns" },
      },
    ],
    [
      'model_verbosity = "high"\n',
      lite,
      PROFILE_LITE,
      liteBody,
      {
        ...liteBody,
        text: { verbosity: "high" },
      },
    ],
    [
      'service_tier = "flex"\n',
      lite,
      PROFILE_LITE,
      liteBody,
      { ...liteBody, service_tier: "flex" },
    ],
    ['service_tier = "default"\n', lite, PROFILE_LITE, liteBody, liteBody],
    ['service_tier = "ultrafast"\n', lite, PROFILE_LITE, liteBody, liteBody],
    ["", plain, PROFILE, plainBody, plainBody],
    [
      'model_reasoning_effort = "high"\n',
      plain,
      PROFILE,
      plainBody,
      {
        ...plainBody,
        reasoning: { summary: "auto", effort: "high" },
      },
    ],
    [
      'model_reasoning_summary = "none"\n',
      plain,
      PROFILE,
      plainBody,
      { ...plainBody, reasoning: {} },
    ],
    ['model_verbosity = "high"\n', plain, PROFILE, plainBody, plainBody],
    ['service_tier = "flex"\n', plain, PROFILE, plainBody, { ...plainBody, service_tier: "flex" }],
  ];
  for (const [config, document, profile, control, expected] of cases) {
    // The control: the profile's own body settings, before the settled keys.
    expect(
      settingsOf(
        await requestFor(document, profile, { type: "user", text: "x" }, PLACEMENT, RECORDED),
      ),
    ).toEqual(control);
    await withPlacement(config === "" ? {} : { "home/config.toml": config }, async (laid) => {
      const request = await requestFor(
        document,
        profile,
        { type: "user", text: "x" },
        { ...PLACEMENT, home: laid.home },
        RECORDED,
      );

      expect(settingsOf(request), config).toEqual(expected);
    });
  }
});

// On a resume naming the model, as the launcher's does, the app-server restores the thread's last owned settings
// record's summary and service tier whole over config.toml (`latest_persisted_model_settings`, `restore_summary`,
// `restore_service_tier` in `thread_processor.rs`) and no saved effort (`has_model_resume_override`), each measured
// in the fence: a record carries the request's own tier spelling, so its `fast` is dropped as a tier the catalog
// does not list, and a record without the key leaves none, config.toml's passed over; a summary brings
// `stream_options` under the built-in provider. A record of another thread is passed over, an ownerless one before
// any other's counts, and a record under the id the rollout was recorded under is this thread's, as the writer
// renames it.
test("the record settles the summary and the service tier over config.toml, never the effort; a record without the key leaves none; another thread's record is passed over, an ownerless one counts, a renamed thread keeps its own", async () => {
  const document = await read(join(FIXTURES, "openai.jsonl"));
  const { path, lines } = keptRollout(document);
  const thread = threadIdOf(rootTrajectory(document.trajectory).trajectory_id);
  const recorded = (
    settings: JsonObject,
    owner: string | null = thread,
    given: SessionDocument = document,
  ): SessionDocument =>
    planted(given, [...path, "lines"], [...lines, settingsEvent(owner, 14, settings)]);
  const derive = async (given: SessionDocument, home = PLACEMENT.home) =>
    settingsOf(
      await requestFor(
        given,
        PROFILE_OPENAI,
        { type: "user", text: "x" },
        { ...PLACEMENT, home },
        RECORDED,
      ),
    );
  const control = {
    reasoning: { effort: "low", context: "all_turns" },
    text: { verbosity: "low" },
    include: ["reasoning.encrypted_content"],
  };
  const summarized = {
    ...control,
    reasoning: { effort: "low", summary: "detailed", context: "all_turns" },
    stream_options: { reasoning_summary_delivery: "sequential_cutoff" },
  };

  expect(await derive(document)).toEqual(control);
  expect(await derive(recorded({ reasoning_summary: "detailed" }))).toEqual(summarized);
  await expect(derive(recorded({ service_tier: "priority" }))).rejects.toThrow(
    "the thread's last settings record (thread_settings_applied) names service_tier = \"priority\"; Codex sends priority where the model's catalog entry lists the tier (service_tiers), which no profile carries",
  );
  // A record naming auto settles a summary the catalog's default of none left unsent.
  expect(await derive(recorded({ reasoning_summary: "auto" }))).toEqual({
    ...summarized,
    reasoning: { effort: "low", summary: "auto", context: "all_turns" },
  });
  expect(await derive(recorded({ service_tier: "flex" }))).toEqual({
    ...control,
    service_tier: "flex",
  });
  expect(await derive(recorded({ service_tier: "fast" }))).toEqual(control);
  // The saved effort is not restored under a model override: the record's "high" settles nothing.
  expect(await derive(recorded({ reasoning_effort: "high" }))).toEqual(control);
  // The saved personality is assigned over config.toml's whatever the override (`thread_processor.rs`), and
  // "none" strips the Personality section from the instructions Codex renders and hashes (`model_info.rs`):
  // refused by name; "friendly" moves nothing and, like a record naming no personality, lifts config.toml's
  // "none"; a name outside the enum fails serde, so Codex skips that line and the record before it stands.
  await expect(derive(recorded({ personality: "none" }))).rejects.toThrow(
    'the thread\'s last settings record (thread_settings_applied) sets personality = "none"; Codex strips the Personality section',
  );
  expect(await derive(recorded({ personality: "friendly" }))).toEqual(control);
  await withPlacement({ "home/config.toml": 'personality = "none"\n' }, async (laid) => {
    await expect(derive(document, laid.home)).rejects.toThrow('sets personality = "none"');
    expect(await derive(recorded({ personality: "friendly" }), laid.home)).toEqual(control);
    expect(await derive(recorded({}), laid.home)).toEqual(control);
  });
  expect(await derive(recorded({ personality: "bogus", reasoning_summary: "detailed" }))).toEqual(
    control,
  );
  expect(
    await derive(
      recorded({ reasoning_summary: "detailed" }, "00000000-0000-4000-8000-0000000000ee"),
    ),
  ).toEqual(control);
  expect(await derive(recorded({ reasoning_summary: "detailed" }, null))).toEqual(summarized);
  // The trajectory renamed: its kept rollout was recorded under `thread`, which the writer renames to the new id,
  // so a record under the old id is this thread's.
  const renamed = planted(
    planted(document, ["trajectories", 0, "trajectory_id"], "00000000-0000-4000-8000-0000000000cc"),
    [...path.slice(0, 2), "trajectory_id"],
    "00000000-0000-4000-8000-0000000000cc",
  );
  expect(await derive(recorded({ reasoning_summary: "detailed" }, thread, renamed))).toEqual(
    summarized,
  );
  await withPlacement(
    {
      "home/config.toml":
        'model_reasoning_summary = "concise"\nservice_tier = "fast"\nmodel_reasoning_effort = "high"\n',
    },
    async (laid) => {
      // The record's summary and tier stand over config.toml's (its `fast` never consulted); the effort is config.toml's alone.
      expect(
        await derive(recorded({ reasoning_summary: "detailed", service_tier: "flex" }), laid.home),
      ).toEqual({
        ...summarized,
        reasoning: { effort: "high", summary: "detailed", context: "all_turns" },
        service_tier: "flex",
      });
      // A record without either key leaves none, config.toml's passed over.
      expect(await derive(recorded({}), laid.home)).toEqual({
        ...control,
        reasoning: { effort: "high", context: "all_turns" },
      });
    },
  );
});

// The settings record Codex restores is the last owned one in the rollout as written, which the writer orders by
// ordinal (`Lines.text`), not as the kept lines happen to be listed: two owned records listed newest first are read
// newest last.
test("the settings record is the last owned one in the written order, whatever order the kept lines are listed in", async () => {
  const document = await read(join(FIXTURES, "openai.jsonl"));
  const { path, lines } = keptRollout(document);
  const thread = threadIdOf(rootTrajectory(document.trajectory).trajectory_id);
  const listedNewestFirst = planted(
    document,
    [...path, "lines"],
    [...lines, settingsEvent(thread, 16, { service_tier: "flex" }), settingsEvent(thread, 15, {})],
  );

  expect(
    settingsOf(
      await requestFor(
        listedNewestFirst,
        PROFILE_OPENAI,
        { type: "user", text: "x" },
        PLACEMENT,
        RECORDED,
      ),
    ).service_tier,
  ).toBe("flex");
});

// The `[features]` switches, each measured in the fence under the built-in provider on 0.179.0: the effort update
// off drops the item closing the input and the stored one alike (`build_responses_request_base`); the kinds off
// leave every passthrough its stamp alone (`clear_content_item_kinds`); concurrent summaries off send a summary
// with no `stream_options`; token replay on adds `output.encrypted_content` to `include`. Under the launcher's own
// provider, whose body shows none of that work, the switches change nothing (the control).
test("the feature switches shape the effort update, the passthrough kinds, stream_options and include under the built-in provider, and nothing under the launcher's own", async () => {
  const document = await read(join(FIXTURES, "openai.jsonl"));
  const derive = (
    home: string,
    profile: Profile = PROFILE_OPENAI,
    given: SessionDocument = document,
  ) => requestFor(given, profile, { type: "user", text: "x" }, { ...PLACEMENT, home }, RECORDED);
  const updates = (request: ReturnType<typeof deriveRequest>) =>
    inputOf(request).filter((item) => item.type === "configuration_update");
  const passthroughs = (request: ReturnType<typeof deriveRequest>) =>
    inputOf(request).flatMap((item) =>
      isJsonObject(item[PASSTHROUGH]) ? [item[PASSTHROUGH]] : [],
    );

  // The control is derived in a laid home too, since the skill roots name the home and a changed root is a block.
  const control = await withPlacement({}, (laid) => derive(laid.home));
  expect(updates(control).map((item) => item.reasoning)).toEqual([
    { effort: "low" },
    { effort: "low" },
  ]);
  expect(passthroughs(control).every((entry) => Array.isArray(entry.content_item_kinds))).toBe(
    true,
  );
  await withPlacement({ "home/config.toml": 'model_reasoning_effort = "high"\n' }, async (laid) => {
    // The item closing the input carries the settled effort; the stored one keeps its own.
    expect(updates(await derive(laid.home)).map((item) => item.reasoning)).toEqual([
      { effort: "low" },
      { effort: "high" },
    ]);
  });
  await withPlacement(
    { "home/config.toml": "[features]\nreasoning_effort_override = false\n" },
    async (laid) => {
      expect(updates(await derive(laid.home))).toEqual([]);
    },
  );
  await withPlacement(
    { "home/config.toml": "[features]\ncontent_item_kinds = false\n" },
    async (laid) => {
      const items = inputOf(await derive(laid.home));
      const stripped = passthroughs(await derive(laid.home));

      expect(stripped.length).toBe(passthroughs(control).length);
      expect(
        stripped.some(
          (entry) =>
            entry.content_item_kinds !== undefined || entry.content_item_metadata !== undefined,
        ),
      ).toBe(false);
      // The stored base item keeps its stamp whole, and the fresh turn item its minted one.
      expect(items.find((item) => item.id === "msg_base_2")?.[PASSTHROUGH]).toEqual({
        turn_id: "00000000-0000-4000-8000-0000000000bb",
        create_time: 1772643600.2,
      });
      const turnItem = items.findLast((item) => item.type === "message" && item.role === "user");
      expect(Object.keys(turnItem?.[PASSTHROUGH] as JsonObject)).toEqual([
        "turn_id",
        "create_time",
      ]);
    },
  );
  await withPlacement(
    {
      "home/config.toml":
        'model_reasoning_summary = "detailed"\n[features]\nconcurrent_reasoning_summaries = false\n',
    },
    async (laid) => {
      expect(settingsOf(await derive(laid.home))).toEqual({
        reasoning: { effort: "low", summary: "detailed", context: "all_turns" },
        text: { verbosity: "low" },
        include: ["reasoning.encrypted_content"],
      });
    },
  );
  await withPlacement(
    { "home/config.toml": "[features]\noutput_token_replay = true\n" },
    async (laid) => {
      expect(settingsOf(await derive(laid.home)).include).toEqual([
        "reasoning.encrypted_content",
        "output.encrypted_content",
      ]);
    },
  );
  const plain = await read(join(FIXTURES, "text-turn.jsonl"));
  await withPlacement(
    {
      "home/config.toml":
        'model_reasoning_summary = "detailed"\n[features]\nreasoning_effort_override = false\ncontent_item_kinds = false\nconcurrent_reasoning_summaries = false\noutput_token_replay = true\nincremental_exec_tools = false\n',
    },
    async (laid) => {
      const request = await derive(laid.home, PROFILE, plain);

      expect(settingsOf(request)).toEqual({
        reasoning: { summary: "detailed" },
        include: ["reasoning.encrypted_content"],
      });
      expect(updates(request)).toEqual([]);
      expect(passthroughs(request)).toEqual([]);
    },
  );
});

// Measured in the fence on 0.179.0: `skills.max_context_tokens = 1` trimmed the listing to no rows, 5000 left it
// whole; `skill_metadata_budget` (`ext/skills/src/render.rs`) takes the key, capped at 10000, in place of the
// window's two percent, so the derive judges the listing against it and names it in the refusal.
test("skills.max_context_tokens is the listing's budget: a wide one derives the listing whole, a budget of one refuses by name", async () => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
  const derive = (config: string) =>
    withPlacement({ "home/config.toml": config }, async (laid) =>
      firstText(
        inputOf(
          await requestFor(
            document,
            PROFILE,
            { type: "user", text: "Go on." },
            { ...PLACEMENT, home: laid.home },
            RECORDED,
          ),
        ).at(-1),
      ),
    );

  await expect(derive("[skills]\nmax_context_tokens = 5000\n")).resolves.toBe("Go on.");
  await expect(derive("[skills]\nmax_context_tokens = 1\n")).rejects.toThrow(
    "against the 1 Codex gives it (skills.max_context_tokens); Codex then omits rows",
  );
});

// Codex's usage boundary sits after the last model item on a resumed thread (`reset_last_usage_boundary` in
// `context_manager/history.rs`) and the items past it count by their own estimate; the asked text's estimate counts
// only where the history holds an item and no developer message stands past the boundary (`can_compact_for_input`
// in `session/context_window.rs`). Measured in the fence on gpt-6.3-astra (limit 244800) with a 32-byte developer
// message after the reply: a count of 244792 drew the compaction request and 244791 the turn, at 0.180.0 as at
// 0.179.0; with no model output under a limit of 1, 0.180.0 drew the compaction request where 0.179.0 drew the turn.
test("the items past the last model item count by their estimate; a developer message among them leaves the asked text uncounted; no model output counts it, an empty history nothing", async () => {
  await withPlacement({ "home/config.toml": "model_context_window = 10000\n" }, async (laid) => {
    // `Go on.` counts two tokens toward the cap of 9000.
    expect(await lastText(exchange(8998), laid.home)).toBe(PROFILE.wrapping.compaction_prompt);
    expect(await lastText(exchange(8997), laid.home)).toBe("Go on.");
    // `Mind the plan.` counts four tokens of its own and leaves the asked text uncounted.
    expect(await lastText(exchange(8996, true), laid.home)).toBe(
      PROFILE.wrapping.compaction_prompt,
    );
    expect(await lastText(exchange(8995, true), laid.home)).toBe("Go on.");
  });
  // An empty history counts nothing; an unanswered one has its boundary at its end (`history.rs`), so its own
  // five tokens count for nothing and the asked text's two alone are judged.
  const unanswered = withSteps(fresh(), () => [
    { source: "system", content: [{ type: "text", text: "Mind the plan." }] },
    { source: "user", content: [{ type: "text", text: "Hi." }] },
  ]);
  for (const [limit, text] of [
    [1, PROFILE.wrapping.compaction_prompt],
    [2, PROFILE.wrapping.compaction_prompt],
    [3, "Go on."],
  ] as const) {
    await withPlacement(
      { "home/config.toml": `model_auto_compact_token_limit = ${limit}\n` },
      async (laid) => {
        expect(await lastText(fresh(), laid.home)).toBe("Go on.");
        expect(await lastText(unanswered, laid.home)).toBe(text);
      },
    );
  }
});

// Codex's due check (`token_limit_reached` in `session/context_window.rs`) takes the limit from the model's catalog
// entry where config.toml sets none: nine tenths of its context window, whose usable 95 percent the profile's
// token_count exemplar names (the probe ran under no override); a kept event names the window its own run had, so
// it is passed over. The asked text's estimate, its bytes over four rounded up, counts first (`pending_tokens` in
// `turn.rs`). Measured in the fence on gpt-6.3-astra (window 272000) under a config.toml with neither key, the turn
// text `Go on.`: a count of 244799 drew the compaction request at 0.180.0, where 0.179.0 drew the turn.
test("with neither threshold key the exemplar's catalog window judges the turn with the asked text's tokens; a kept event's window is passed over, a larger window and a windowless exemplar refuse", async () => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
  const { path, lines } = keptRollout(document);
  const at = lines.findIndex(
    (line) => line.type === "event_msg" && line.payload.type === "token_count",
  );
  const counting = (total: number, window: number | null = 258400): SessionDocument =>
    planted(
      planted(document, [...path, "lines", at, "payload", "info", "model_context_window"], window),
      [...path, "lines", at, "payload", "info", "last_token_usage", "total_tokens"],
      total,
    );
  await withPlacement({ "home/config.toml": 'model_verbosity = "low"\n' }, async (laid) => {
    // The exemplar names 258400, the usable 95 percent of 272000; nine tenths of that is 244800: `Go on.` counts
    // two tokens toward it, a compact turn's `Continue.` three.
    expect(await lastText(counting(244798), laid.home, GO_ON)).toBe(
      PROFILE.wrapping.compaction_prompt,
    );
    expect(await lastText(counting(244797), laid.home, GO_ON)).toBe("Go on.");
    expect(await lastText(counting(244797), laid.home, { type: "compact" })).toBe(
      PROFILE.wrapping.compaction_prompt,
    );
    expect(await lastText(counting(244796), laid.home, { type: "compact" })).toBe("Continue.");
    // The kept event's own window, a past override's 10000, judges nothing: the catalog's does.
    expect(await lastText(counting(244800, 9500), laid.home, GO_ON)).toBe(
      PROFILE.wrapping.compaction_prompt,
    );
    expect(await lastText(counting(9500, 9500), laid.home, GO_ON)).toBe("Go on.");
    // An exemplar naming no window leaves the catalog unread: a compact turn refuses at the judgment, a user turn
    // passes it and refuses at the skills listing's budget.
    const exemplar = PROFILE.exemplars["event_msg.token_count"] as JsonObject;
    const unwindowed: Profile = {
      ...PROFILE,
      exemplars: {
        ...PROFILE.exemplars,
        "event_msg.token_count": setInUnsafe(
          exemplar,
          ["payload", "info", "model_context_window"],
          null,
        ),
      },
    };
    await expect(
      lastText(counting(244800), laid.home, { type: "compact" }, unwindowed),
    ).rejects.toThrow(
      "sets neither model_auto_compact_token_limit nor model_context_window and the profile's token_count exemplar names no model_context_window",
    );
    await expect(lastText(counting(244800), laid.home, GO_ON, unwindowed)).rejects.toThrow(
      "sets no model_context_window and the profile's token_count exemplar names no model_context_window; Codex then sizes the skills listing by an 8000-character budget of its own",
    );
  });
  // A configured limit above nine tenths of the catalog's window yields to it, as to a configured window's.
  await withPlacement(
    { "home/config.toml": "model_auto_compact_token_limit = 300000\n" },
    async (laid) => {
      expect(await lastText(counting(244800), laid.home, GO_ON)).toBe(
        PROFILE.wrapping.compaction_prompt,
      );
    },
  );
  // A limit past the safe integers is still an `i64` Codex loads, and the cap resolves it.
  await withPlacement(
    { "home/config.toml": "model_auto_compact_token_limit = 9223372036854775807\n" },
    async (laid) => {
      expect(await lastText(counting(244798), laid.home, GO_ON)).toBe(
        PROFILE.wrapping.compaction_prompt,
      );
      expect(await lastText(counting(244797), laid.home, GO_ON)).toBe("Go on.");
    },
  );
  // A configured window past the catalog's is capped by the model's maximum, which no profile carries.
  await withPlacement({ "home/config.toml": "model_context_window = 300000\n" }, async (laid) => {
    await expect(lastText(counting(100), laid.home, GO_ON)).rejects.toThrow(
      "sets model_context_window to 300000, past the model's catalog window; Codex caps it at the model's maximum, which no profile carries",
    );
  });
});

// The rollout reader decodes each line as `RolloutLine` and skips one it cannot (`Err(_) => continue` in
// `rollout/src/list.rs`), so the record Codex restores is the last owned one among the decodable lines: a line whose
// summary is outside its enum, whose tier is no string, whose effort is empty, whose plugin list is no list of
// strings, whose thread id is no UUID, or which carries no `thread_settings` table leaves the record before it standing (an ownerless one, which a decoded line
// naming another thread would have passed over). One naming the owner in upper case or without hyphens, one
// setting an effort Codex parses as custom, one without the fields the writer supplies, and one setting nothing of
// its own decode.
test("a settings line the reader cannot decode is skipped and the record before it stands; the owner in any UUID spelling, a custom effort, the writer's fields absent and a bare record decode", async () => {
  const document = await read(join(FIXTURES, "openai.jsonl"));
  const { path, lines } = keptRollout(document);
  const thread = threadIdOf(rootTrajectory(document.trajectory).trajectory_id);
  const earlier = settingsEvent(null, 14, { reasoning_summary: "detailed", service_tier: "flex" });
  const settledUnder = async (last: JsonObject): Promise<JsonObject> =>
    settingsOf(
      await requestFor(
        planted(document, [...path, "lines"], [...lines, earlier, last]),
        PROFILE_OPENAI,
        { type: "user", text: "x" },
        PLACEMENT,
        RECORDED,
      ),
    );
  const stands = { effort: "low", summary: "detailed", context: "all_turns" };
  const skipped = [
    settingsEvent(thread, 15, { reasoning_summary: "brief" }),
    settingsEvent(thread, 15, { service_tier: 1 }),
    settingsEvent(thread, 15, { reasoning_effort: "" }),
    settingsEvent(thread, 15, { disabled_plugin_ids: "plugin" }),
    settingsEvent(thread, 15, { disabled_plugin_ids: [1] }),
    settingsEvent("not-a-uuid", 15, { reasoning_summary: "concise" }),
    {
      ...settingsEvent(thread, 15, {}),
      payload: { type: "thread_settings_applied", thread_id: thread },
    },
    {
      ...settingsEvent(thread, 15, {}),
      payload: {
        type: "thread_settings_applied",
        thread_id: thread,
        thread_settings: { model: "m" },
      },
    },
  ];
  for (const line of skipped) {
    const settled = await settledUnder(line as JsonObject);
    expect(settled.reasoning, JSON.stringify(line.payload)).toEqual(stands);
    expect(settled.service_tier, JSON.stringify(line.payload)).toBe("flex");
  }
  // A decoded line naming another thread passes the ownerless record over: the catalog's summary, no tier.
  const foreign = await settledUnder(
    settingsEvent("00000000-0000-4000-8000-0000000000ff", 15, { reasoning_summary: "concise" }),
  );
  expect(foreign.reasoning).toEqual({ effort: "low", context: "all_turns" });
  expect(foreign.service_tier).toBeUndefined();
  // A decodable owned record replaces the earlier one whole, the owner read in any spelling Codex parses.
  const concise = { effort: "low", summary: "concise", context: "all_turns" };
  const owned = async (line: JsonObject): Promise<void> => {
    const settled = await settledUnder(line);
    expect(settled.reasoning, JSON.stringify(line.payload)).toEqual(concise);
    expect(settled.service_tier, JSON.stringify(line.payload)).toBeUndefined();
  };
  await owned(settingsEvent(thread.toUpperCase(), 15, { reasoning_summary: "concise" }));
  await owned(settingsEvent(thread.replaceAll("-", ""), 15, { reasoning_summary: "concise" }));
  await owned(
    settingsEvent(thread, 15, { reasoning_effort: "custom-level", reasoning_summary: "concise" }),
  );
  const written = settingsEvent(thread, 15, { reasoning_summary: "concise" });
  await owned({
    ...written,
    payload: {
      ...written.payload,
      thread_settings: omit(written.payload.thread_settings as JsonObject, [
        "cwd",
        "model_provider_id",
      ]),
    },
  });
  expect((await settledUnder(settingsEvent(thread, 15, {}))).service_tier).toBeUndefined();
});

// The skills listing is rendered under two percent of the model's context window (`skill_metadata_budget`): config.toml's
// `model_context_window` where set, else the catalog window the exemplar's usable 95 percent names; the exemplar's
// system row fits the catalog's 5440 tokens and a window of 100 tokens leaves 2, which Codex fills by omitting rows,
// a rendering the derivation refuses by name. An untrusted project's own root lists its skill as a trusted one's
// does (measured at 0.180.0 on both root kinds): trust gates no root.
test("the skills listing refuses by name where a configured window's budget would omit rows, and lists an untrusted project's skills", async () => {
  const skills = (
    config: string,
    files: Readonly<Record<string, string>> = {},
  ): Promise<string | undefined> =>
    withPlacement({ ...files, "home/config.toml": config }, async (laid) =>
      inputOf(await requestFor(fresh(), PROFILE, { type: "user", text: "Hi." }, laid, RECORDED))
        .flatMap((item) => texts(item))
        .find((text) => text.startsWith("<skills_instructions>")),
    );
  const greet = {
    "workspace/.agents/skills/greet/SKILL.md": "---\nname: greet\ndescription: Greets.\n---\nHi.\n",
  };

  expect(await skills("")).toContain("- skill-creator: (file: r0/skill-creator/SKILL.md)");
  expect(await skills("model_context_window = 272000\n")).toContain(
    "- skill-creator: (file: r0/skill-creator/SKILL.md)",
  );
  await expect(skills("model_context_window = 100\n")).rejects.toThrow(
    "against the 2 Codex gives it (two percent of the context window); Codex then omits rows",
  );
  expect(await skills("", greet)).toContain("- greet: (file: r1/greet/SKILL.md)");
  const both = {
    ...greet,
    "workspace/.codex/skills/proj/SKILL.md": "---\nname: proj\ndescription: Project.\n---\nHi.\n",
  };
  await withPlacement(both, async (laid) => {
    writeFileSync(
      join(laid.home, "config.toml"),
      `[projects.${JSON.stringify(laid.workspace)}]\ntrust_level = "untrusted"\n`,
    );
    const listing = inputOf(
      await requestFor(fresh(), PROFILE, { type: "user", text: "Hi." }, laid, RECORDED),
    )
      .flatMap((item) => texts(item))
      .find((text) => text.startsWith("<skills_instructions>"));

    expect(listing).toContain("- greet: (file: r2/greet/SKILL.md)");
    expect(listing).toContain("- proj: (file: r0/proj/SKILL.md)");
  });
});

// A tool search output past the usage boundary counts its tools' compact JSON (`json_content_bytes`, history.rs);
// the tool search call before it is model-generated and sets the boundary (ITEM_KINDS through kindOf), so only
// the output counts.
test("a trailing tool search output counts its tools' compact JSON bytes over four", () => {
  const history = (tools: JsonObject[]): JsonObject[] => [
    { type: "message", role: "user", content: [{ type: "input_text", text: "Find a tool." }] },
    { type: "tool_search_call", call_id: "c1", execution: "server", arguments: { query: "f" } },
    { type: "tool_search_output", call_id: "c1", status: "completed", execution: "server", tools },
  ];
  const integral = [{ type: "function", name: "f", parameters: { type: "object", minimum: 1 } }];
  const bytes = Buffer.byteLength(JSON.stringify(integral), "utf8");

  expect(unreportedItems(history(integral)).tokens).toBe(BigInt(Math.ceil(bytes / 4)));
});

// The fixture's last token_count event counts 128 tokens of context; Codex compacts at the start of the resumed turn
// only once that count reaches config.toml's limit, else the turn runs plain under the compaction turn's text. The
// home is laid for its config.toml, which moves the system skills root: a compacting turn still carries no block,
// since the compaction runs before the context updates are recorded; the workspace stays the recorded one.
test("a compaction turn past the limit: the live compaction body with the prompt item as it is, no tools, no parallel calls", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  await withPlacement(
    { "home/config.toml": "model_auto_compact_token_limit = 128\n" },
    async (laid) => {
      const placement = { ...PLACEMENT, home: laid.home };
      const request = await requestFor(document, PROFILE, { type: "compact" }, placement, RECORDED);
      const input = inputOf(request);

      expect(input).toHaveLength(6);
      expect(input.at(-1)).toEqual({
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: PROFILE.wrapping.compaction_prompt }],
      });
      expect(request.tools).toEqual([]);
      expect(request.params.extras).toMatchObject({ parallel_tool_calls: false });
    },
  );
});

// The fixture's count is 128 and the compact turn's own text, `Continue.`, counts three tokens toward the limit.
test("a compaction turn under the limit runs plain: the turn body with the tools, parallel calls, and the compaction turn's text under a fresh id", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  await withPlacement(
    { "home/config.toml": "model_auto_compact_token_limit = 132\n" },
    async (laid) => {
      const placement = { ...PLACEMENT, home: laid.home };
      const request = await requestFor(document, PROFILE, { type: "compact" }, placement, RECORDED);
      const input = inputOf(request);

      expect(input.at(-1)).toMatchObject({
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: "Continue." }],
      });
      expect(isUuid(input.at(-1)?.id, 7, "msg_")).toBe(true);
      expect(request.tools).toHaveLength(2);
      expect(request.params.extras).toMatchObject({ parallel_tool_calls: true });
    },
  );
});

// A trajectory from elsewhere writes its last response's count into the token_count event Codex reads on resume,
// so that count decides the compact turn on both sides.
test("a fresh last response decides the compact turn by its own count: the compaction body past the limit, the plain turn under it", async () => {
  const exchange = (input: number): SessionDocument =>
    withSteps(fresh(), () => [
      { source: "user", content: [{ type: "text", text: "Hi." }] },
      {
        source: "agent",
        content: [{ type: "text", text: "Hello." }],
        metrics: { input_tokens: input, output_tokens: 40 },
      },
    ]);
  await withPlacement(
    { "home/config.toml": "model_auto_compact_token_limit = 20000\n" },
    async (laid) => {
      const placement = { ...PLACEMENT, home: laid.home };
      const over = await requestFor(
        exchange(95000),
        PROFILE,
        { type: "compact" },
        placement,
        RECORDED,
      );
      const under = await requestFor(
        exchange(100),
        PROFILE,
        { type: "compact" },
        placement,
        RECORDED,
      );

      expect(over.tools).toEqual([]);
      expect(firstText(inputOf(over).at(-1))).toBe(PROFILE.wrapping.compaction_prompt);
      expect(under.tools).toHaveLength(2);
      expect(firstText(inputOf(under).at(-1))).toBe("Continue.");
    },
  );
});

// A home with no config.toml has run Codex only under the launcher, whose config sets the limit a live run compacts
// at, so a compact turn there is judged at that limit, the fixture's 128 counted tokens under it; a config.toml the
// home holds without the key leaves the limit to nine tenths of the catalog window the profile's exemplar names.
test("a compaction turn in a home with no config.toml is judged at the launcher's limit: the plain turn under it", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  const request = await requestFor(document, PROFILE, { type: "compact" }, PLACEMENT, RECORDED);

  expect(firstText(inputOf(request).at(-1))).toBe("Continue.");
  expect(request.tools).toHaveLength(2);
});

test("a compaction turn in a home whose config.toml sets no limit is judged at nine tenths of the catalog window the profile's exemplar names: the plain turn under it", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  await withPlacement({ "home/config.toml": 'model = "example"\n' }, async (laid) => {
    const placement = { ...PLACEMENT, home: laid.home };
    const request = await requestFor(document, PROFILE, { type: "compact" }, placement, RECORDED);

    expect(firstText(inputOf(request).at(-1))).toBe("Continue.");
    expect(request.tools).toHaveLength(2);
  });
});

// Codex restores the history before it seeds the count and chooses the turn (`apply_rollout_reconstruction`, then
// `last_token_info_from_rollout`, session/mod.rs L2043-2070), and counts retained reasoning before the last
// instruction boundary of that history (history.rs L1358-1382): a reasoning item of the first turn counts once a
// second user turn stands behind it, and counts for nothing again once a rollback drops that turn. The fixture's
// only usage is a kept record, so the count is the retained reasoning alone; a 4000-character signature is 588
// tokens by Codex's estimate against a limit of 500.
test("a rolled-back second turn leaves the first turn's reasoning uncounted: the asked user turn runs, where the standing second turn compacts", async () => {
  const document = await readFixtureDocument("reasoning-and-custom-tool.jsonl");
  const { path, lines } = keptRollout(document);
  const steps = rootTrajectory(document.trajectory).steps;
  const reasoned = steps.findIndex((step) =>
    (step.content ?? []).some((part) => part.type === "reasoning"),
  );
  const user = steps.find((step) => step.source === "user");
  const kept = user === undefined ? undefined : extensionOf<StepExtension>(user)?.items[0];
  if (reasoned < 0 || kept === undefined)
    throw new Error("the fixture has a reasoning step and a kept user item");
  const signed = (signature: string): SessionDocument =>
    withSteps(document, (all) =>
      updateInUnsafe(all, [reasoned], (step: Step) => {
        const record = extensionOf<StepExtension>(step);
        if (record === undefined) throw new Error("the reasoning step keeps no record");

        return {
          ...step,
          content: (step.content ?? []).map((part) =>
            part.type === "reasoning"
              ? { ...part, reasoning: { ...part.reasoning, signature } }
              : part,
          ),
          extensions: {
            [VERBATIM_EXTENSION_NAMESPACE]: {
              ...record,
              items: record.items.map((item) =>
                item.item.type === "reasoning"
                  ? { ...item, item: { ...item.item, encrypted_content: signature } }
                  : item,
              ),
            } as unknown as JsonObject,
          },
        };
      }),
    );
  // A second user turn kept at ordinals 13 and 14, and a rollback of one turn at 15 where asked.
  const secondTurn = (target: SessionDocument, rolledBack: boolean): SessionDocument => {
    const second: Step = {
      source: "user",
      content: [{ type: "text", text: "Second." }],
      extensions: {
        [VERBATIM_EXTENSION_NAMESPACE]: {
          items: [
            {
              line: { ...kept.line, timestamp: "2026-03-04T15:02:00.000Z", ordinal: 14 },
              item: {
                type: "message",
                role: "user",
                content: [{ type: "input_text", text: "Second." }],
                id: "msg_user_2",
              },
            },
          ],
        } as unknown as JsonObject,
      },
    };
    const events = [
      {
        timestamp: "2026-03-04T15:01:59.000Z",
        ordinal: 13,
        type: "event_msg",
        payload: { type: "task_started", turn_id: "00000000-0000-4000-8000-0000000000c2" },
      },
      ...(rolledBack
        ? [
            {
              timestamp: "2026-03-04T15:02:01.000Z",
              ordinal: 15,
              type: "event_msg",
              payload: { type: "thread_rolled_back", num_turns: 1 },
            },
          ]
        : []),
    ];

    return withSteps(planted(target, [...path, "lines"], [...lines, ...events]), (all) => [
      ...all,
      second,
    ]);
  };
  const long = "s".repeat(4000);
  await withPlacement(
    { "home/config.toml": "model_auto_compact_token_limit = 500\n" },
    async (laid) => {
      const placement = { ...PLACEMENT, home: laid.home };
      const lastText = async (target: SessionDocument) =>
        firstText(
          inputOf(
            await requestFor(
              target,
              PROFILE,
              { type: "user", text: "Go on." },
              placement,
              RECORDED,
            ),
          ).at(-1),
        );

      expect(await lastText(secondTurn(signed(long), true))).toBe("Go on.");
      expect(await lastText(signed(long))).toBe("Go on.");
      expect(await lastText(secondTurn(signed("short"), true))).toBe("Go on.");
      expect(
        (await lastText(secondTurn(signed(long), false)))?.startsWith(
          "You are performing a CONTEXT",
        ),
      ).toBe(true);
    },
  );
});
