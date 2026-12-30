// The codex derive's settings module through the derive: the compaction Codex runs before any turn once the count it
// seeds from the rollout reaches the configured thresholds, and the request settings the thread's last owned record
// and the home's config.toml settle, each held to the profile's live body by name. The rollouts and profiles are
// the hand-authored fixtures under tests/fixtures/sessions/codex.
import { expect, test } from "bun:test";
import { join } from "node:path";
import { getInUnsafe } from "@thi.ng/paths";
import { rootTrajectory } from "../../../../src/atif/document/model.ts";
import { VERBATIM_EXTENSION_NAMESPACE } from "../../../../src/atif/document/records.ts";
import { deriveRequest } from "../../../../src/harnesses/codex/request/request.ts";
import { read } from "../../../../src/harnesses/codex/session/read.ts";
import { threadIdOf } from "../../../../src/harnesses/codex/store/util.ts";
import type { SessionDocument } from "../../../../src/harnesses/contract/records.ts";
import type { Profile } from "../../../../src/profile/store/records.ts";
import type { JsonObject } from "../../../../src/shared/json.ts";
import { planted } from "../../census/record-contract.ts";
import { PROFILE, withSteps } from "../harness/fixtures.ts";
import {
  FIXTURES,
  firstText,
  fresh,
  inputOf,
  keptRollout,
  PLACEMENT,
  PROFILE_OPENAI,
  RECORDED,
  withPlacement,
} from "./helpers.ts";

// Codex compacts before any turn once the count reaches the limit (`run_pre_sampling_compact` runs before the
// input is recorded), so a user turn past it asks the compaction request too, its text held for after.
test("a user turn past the limit derives the compaction request, as the compact turn does", async () => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
  await withPlacement({ "home/config.toml": "model_auto_compact_token_limit = 128\n" }, (laid) => {
    const placement = { ...PLACEMENT, home: laid.home };
    const request = deriveRequest(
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
  });
});

// Under the built-in provider the compaction goes through the provider's own route, which no fenced run measures,
// so a thread past its limit refuses by name on either turn kind; under the limit the user turn derives.
test("under openai a thread past the limit refuses by name on a user turn and on a compact turn; under it the user turn derives", async () => {
  const document = await read(join(FIXTURES, "openai.jsonl"));
  await withPlacement({ "home/config.toml": "model_auto_compact_token_limit = 159\n" }, (laid) => {
    const placement = { ...PLACEMENT, home: laid.home };
    for (const turn of [{ type: "user", text: "x" }, { type: "compact" }] as const) {
      expect(() => deriveRequest(document, PROFILE_OPENAI, turn, placement, RECORDED)).toThrow(
        "under the provider openai Codex compacts through the provider's own route (compact_remote_v2), which the recorder cannot answer, so no fenced run measures it, --live included",
      );
    }
  });
  await withPlacement({ "home/config.toml": "model_auto_compact_token_limit = 160\n" }, (laid) => {
    const placement = { ...PLACEMENT, home: laid.home };
    const input = inputOf(
      deriveRequest(document, PROFILE_OPENAI, { type: "user", text: "x" }, placement, RECORDED),
    );

    expect(input.at(-1)?.type).toBe("configuration_update");
  });
});

// The launcher lays the fence's config.toml whole, so a home's reasoning and service settings reach no fenced run:
// a key set to what the live body shows derives, any other value refuses by the key's name.
test("config.toml's reasoning summary, effort, verbosity and service tier are held to the live body by name", async () => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
  const derive = (home: string) =>
    deriveRequest(document, PROFILE, { type: "user", text: "x" }, { ...PLACEMENT, home }, RECORDED);
  await withPlacement({ "home/config.toml": 'model_reasoning_summary = "auto"\n' }, (laid) => {
    expect(inputOf(derive(laid.home)).length).toBeGreaterThan(0);
  });
  await withPlacement({ "home/config.toml": 'model_reasoning_summary = "detailed"\n' }, (laid) => {
    expect(() => derive(laid.home)).toThrow(
      `${join(laid.home, "config.toml")} sets model_reasoning_summary = "detailed", where the profile's live body carries reasoning.summary "auto"; ` +
        "the launcher lays the fence's config.toml whole and seeds no settings record, so no fenced run measures a turn under that value",
    );
  });
  await withPlacement({ "home/config.toml": 'model_reasoning_effort = "high"\n' }, (laid) => {
    expect(() => derive(laid.home)).toThrow("reasoning.effort unset");
  });
  await withPlacement({ "home/config.toml": 'model_verbosity = "high"\n' }, (laid) => {
    expect(() => derive(laid.home)).toThrow("text.verbosity unset");
  });
  await withPlacement({ "home/config.toml": 'service_tier = "flex"\n' }, (laid) => {
    expect(() => derive(laid.home)).toThrow("service_tier unset");
  });
});

// On a resume that names the model, as the launcher's does, the app-server restores the thread's last owned
// settings record's reasoning summary and service tier over the config (`latest_persisted_model_settings`,
// `restore_summary`, `restore_service_tier`) and no saved effort (`has_model_resume_override`): the record settles
// the two, config.toml the effort; a record of another thread is passed over, an ownerless one before any other's
// counts, and a record under the id the rollout was recorded under is this thread's, as the writer renames it.
test("the thread's last owned settings record settles the reasoning summary and the service tier, never the effort; another thread's record is passed over, an ownerless one counts, a renamed thread keeps its own", async () => {
  const document = await read(join(FIXTURES, "openai.jsonl"));
  const { path, lines } = keptRollout(document);
  const thread = threadIdOf(rootTrajectory(document.trajectory).trajectory_id);
  // Every field the snapshot carries (`ThreadSettingsSnapshot`), hand-written; `owner` null writes no thread_id.
  const recorded = (
    settings: JsonObject,
    owner: string | null = thread,
    given: SessionDocument = document,
  ): SessionDocument =>
    planted(
      given,
      [...path, "lines"],
      [
        ...lines,
        {
          timestamp: "2026-03-04T17:00:02.000Z",
          ordinal: 14,
          type: "event_msg",
          payload: {
            type: "thread_settings_applied",
            ...(owner === null ? {} : { thread_id: owner }),
            thread_settings: {
              model: "example-lite-model",
              model_provider_id: "openai",
              approval_policy: "never",
              approvals_reviewer: "user",
              permission_profile: { type: "disabled" },
              cwd: "/home/example/project",
              collaboration_mode: {
                mode: "default",
                settings: {
                  model: "example-lite-model",
                  reasoning_effort: null,
                  developer_instructions: null,
                },
              },
              disabled_plugin_ids: [],
              ...settings,
            },
          },
        },
      ],
    );
  const derive = (given: SessionDocument, home = PLACEMENT.home) =>
    deriveRequest(
      given,
      PROFILE_OPENAI,
      { type: "user", text: "x" },
      { ...PLACEMENT, home },
      RECORDED,
    );
  const names = (key: string, value: string) =>
    `the thread's last settings record (thread_settings_applied) names ${key} = "${value}", where the profile's live body carries`;

  expect(() => derive(recorded({ reasoning_summary: "detailed" }))).toThrow(
    `${names("reasoning_summary", "detailed")} reasoning.summary "none"`,
  );
  expect(() => derive(recorded({ service_tier: "flex" }))).toThrow(
    `${names("service_tier", "flex")} service_tier unset`,
  );
  // The saved effort is not restored under a model override: the record's "high" settles nothing.
  expect(inputOf(derive(recorded({ reasoning_effort: "high" })))).not.toHaveLength(0);
  expect(
    inputOf(
      derive(recorded({ reasoning_summary: "detailed" }, "00000000-0000-4000-8000-0000000000ee")),
    ),
  ).not.toHaveLength(0);
  expect(() => derive(recorded({ reasoning_summary: "detailed" }, null))).toThrow(
    "names reasoning_summary",
  );
  // The trajectory renamed: its kept rollout was recorded under `thread`, which the writer renames to the new id,
  // so a record under the old id is this thread's.
  const renamed = planted(
    planted(document, ["trajectories", 0, "trajectory_id"], "00000000-0000-4000-8000-0000000000cc"),
    [...path.slice(0, 2), "trajectory_id"],
    "00000000-0000-4000-8000-0000000000cc",
  );
  expect(() => derive(recorded({ reasoning_summary: "detailed" }, thread, renamed))).toThrow(
    "names reasoning_summary",
  );
  await withPlacement({ "home/config.toml": 'model_reasoning_summary = "detailed"\n' }, (laid) => {
    // The record, naming no summary, stands over config.toml's.
    expect(inputOf(derive(recorded({}), laid.home))).not.toHaveLength(0);
  });
});

// Codex compacts once the count reaches the automatic limit, which the configuration caps at nine tenths of
// `model_context_window` (`auto_compact_token_limit`), or the usable window, 95 percent of it
// (`usable_context_window`, `context_window_token_status`): a configured window alone judges a turn, and a
// configured limit above the cap yields to it.
test("a configured context window caps the automatic limit at nine tenths and judges a turn by itself", async () => {
  const exchange = (input: number): SessionDocument =>
    withSteps(fresh(), () => [
      { source: "user", content: [{ type: "text", text: "Hi." }] },
      {
        source: "agent",
        content: [{ type: "text", text: "Hello." }],
        metrics: { input_tokens: input, output_tokens: 40 },
      },
    ]);
  const lastText = (document: SessionDocument, home: string): string | undefined =>
    firstText(
      inputOf(
        deriveRequest(
          document,
          PROFILE,
          { type: "user", text: "Go on." },
          { ...PLACEMENT, home },
          RECORDED,
        ),
      ).at(-1),
    );
  await withPlacement(
    {
      "home/config.toml": "model_context_window = 10000\nmodel_auto_compact_token_limit = 20000\n",
    },
    (laid) => {
      // 9000 is the cap alone: under the usable window's 9500, at nine tenths of 10000.
      expect(lastText(exchange(8960), laid.home)).toBe(PROFILE.wrapping.compaction_prompt);
      expect(lastText(exchange(8959), laid.home)).toBe("Go on.");
    },
  );
  await withPlacement({ "home/config.toml": "model_context_window = 10000\n" }, (laid) => {
    expect(lastText(exchange(9460), laid.home)).toBe(PROFILE.wrapping.compaction_prompt);
    expect(() =>
      deriveRequest(
        exchange(100),
        PROFILE,
        { type: "compact" },
        { ...PLACEMENT, home: laid.home },
        RECORDED,
      ),
    ).not.toThrow();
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
  const { usage: _usage, ...withoutUsage } = getInUnsafe(
    document.trajectory,
    extensionAt,
  ) as JsonObject;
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
  await withPlacement({ "home/config.toml": "model_auto_compact_token_limit = 159\n" }, (laid) => {
    const placement = { ...PLACEMENT, home: laid.home };
    const turn = { type: "user", text: "x" } as const;
    const refuses = (given: SessionDocument) =>
      expect(() => deriveRequest(given, PROFILE_OPENAI, turn, placement, RECORDED)).toThrow(
        "compact_remote_v2",
      );
    const derives = (given: SessionDocument) =>
      expect(
        inputOf(deriveRequest(given, PROFILE_OPENAI, turn, placement, RECORDED)).at(-1)?.type,
      ).toBe("configuration_update");

    derives(eventless);
    refuses(nulled);
    refuses(fresher);
    derives(freshAlone);
  });
});

// The settings record Codex restores is the last owned one in the rollout as written, which the writer orders by
// ordinal (`Lines.text`), not as the kept lines happen to be listed: two owned records listed newest first are read
// newest last.
test("the settings record is the last owned one in the written order, whatever order the kept lines are listed in", async () => {
  const document = await read(join(FIXTURES, "openai.jsonl"));
  const { path, lines } = keptRollout(document);
  const thread = threadIdOf(rootTrajectory(document.trajectory).trajectory_id);
  const record = (ordinal: number, settings: JsonObject) => ({
    timestamp: `2026-03-04T17:00:0${ordinal - 13}.000Z`,
    ordinal,
    type: "event_msg",
    payload: {
      type: "thread_settings_applied",
      thread_id: thread,
      thread_settings: {
        model: "example-lite-model",
        model_provider_id: "openai",
        approval_policy: "never",
        approvals_reviewer: "user",
        permission_profile: { type: "disabled" },
        cwd: "/home/example/project",
        collaboration_mode: {
          mode: "default",
          settings: {
            model: "example-lite-model",
            reasoning_effort: null,
            developer_instructions: null,
          },
        },
        disabled_plugin_ids: [],
        ...settings,
      },
    },
  });
  const listedNewestFirst = planted(
    document,
    [...path, "lines"],
    [...lines, record(16, { service_tier: "flex" }), record(15, {})],
  );

  expect(() =>
    deriveRequest(
      listedNewestFirst,
      PROFILE_OPENAI,
      { type: "user", text: "x" },
      PLACEMENT,
      RECORDED,
    ),
  ).toThrow('names service_tier = "flex"');
});

// Codex's integer keys refuse a float (`Option<i64>`), and the limit's scope is one of two: `total` is the scope
// modelled, `body_after_prefix` charges the body past a prefill baseline the derivation has no copy of.
test("config.toml's window as a float, a limit scope of body_after_prefix, and an unknown scope are refused by name; the total scope derives", async () => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
  const derive = (home: string) =>
    deriveRequest(document, PROFILE, { type: "user", text: "x" }, { ...PLACEMENT, home }, RECORDED);
  await withPlacement({ "home/config.toml": "model_context_window = 10000.0\n" }, (laid) => {
    expect(() => derive(laid.home)).toThrow(
      "sets model_context_window to 10000; Codex reads a positive integer there",
    );
  });
  await withPlacement(
    { "home/config.toml": 'model_auto_compact_token_limit_scope = "body_after_prefix"\n' },
    (laid) => {
      expect(() => derive(laid.home)).toThrow(
        'sets model_auto_compact_token_limit_scope = "body_after_prefix"; Codex then counts the body past the window\'s prefill',
      );
    },
  );
  await withPlacement(
    { "home/config.toml": 'model_auto_compact_token_limit_scope = "half"\n' },
    (laid) => {
      expect(() => derive(laid.home)).toThrow("Codex reads total or body_after_prefix there");
    },
  );
  await withPlacement(
    {
      "home/config.toml":
        'model_auto_compact_token_limit_scope = "total"\nmodel_auto_compact_token_limit = 129\n',
    },
    (laid) => {
      expect(inputOf(derive(laid.home))).not.toHaveLength(0);
    },
  );
});

// A count whose event does not say it holds the retained reasoning has it added (`get_total_token_usage`): every
// reasoning item with encrypted content before the last user turn boundary, three quarters of its encoded length
// less 650 bytes at four bytes a token (4000 characters: 588 tokens); an event saying the count holds it adds none.
test("retained encrypted reasoning before the last user turn is added to a count that does not hold it, and not to one that does", async () => {
  const document = await read(join(FIXTURES, "reasoning-and-custom-tool.jsonl"));
  const { path, lines } = keptRollout(document);
  const total = 1000;
  // The person's second message makes the reasoning of the third step history before the last user turn; the event
  // the rollout keeps reports the count and whether it holds the retained reasoning.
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
              total_token_usage: { input_tokens: 990, output_tokens: 10, total_tokens: total },
              last_token_usage: { input_tokens: 990, output_tokens: 10, total_tokens: total },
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
  const lastText = (given: SessionDocument, home: string): string | undefined =>
    firstText(
      inputOf(
        deriveRequest(
          given,
          PROFILE,
          { type: "user", text: "Go on." },
          { ...PLACEMENT, home },
          RECORDED,
        ),
      ).at(-1),
    );
  await withPlacement(
    { "home/config.toml": `model_auto_compact_token_limit = ${total + 588}\n` },
    (laid) => {
      expect(lastText(encrypted(says(false)), laid.home)).toBe(PROFILE.wrapping.compaction_prompt);
      expect(lastText(encrypted(says(true)), laid.home)).toBe("Go on.");
      expect(lastText(says(false), laid.home)).toBe("Go on.");
    },
  );
  await withPlacement(
    { "home/config.toml": `model_auto_compact_token_limit = ${total + 589}\n` },
    (laid) => {
      expect(lastText(encrypted(says(false)), laid.home)).toBe("Go on.");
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
    (laid) => {
      expect(lastText(aborted, laid.home)).toBe("Go on.");
    },
  );
  // No event at all seeds no count: the retained reasoning alone is the count (`get_total_token_usage` with none).
  const eventless = encrypted(
    withSteps(document, (steps) => [
      ...steps,
      { source: "user", content: [{ type: "text", text: "More." }] },
    ]),
  );
  await withPlacement({ "home/config.toml": "model_auto_compact_token_limit = 588\n" }, (laid) => {
    expect(lastText(eventless, laid.home)).toBe(PROFILE.wrapping.compaction_prompt);
  });
  await withPlacement({ "home/config.toml": "model_auto_compact_token_limit = 589\n" }, (laid) => {
    expect(lastText(eventless, laid.home)).toBe("Go on.");
  });
});

// The `[features]` switches are on by default and measured on: a home switching one off where the live body shows
// its work (the effort update, the items' kinds) names a request no fenced run measured; one the body shows no work
// of, or switched on, changes nothing.
test("a feature switch turned off under a body that shows its work is refused by name; one switched on, or whose work the body does not show, derives", async () => {
  const document = await read(join(FIXTURES, "openai.jsonl"));
  const derive = (home: string) =>
    deriveRequest(
      document,
      PROFILE_OPENAI,
      { type: "user", text: "x" },
      { ...PLACEMENT, home },
      RECORDED,
    );
  await withPlacement(
    { "home/config.toml": "[features]\nreasoning_effort_override = false\n" },
    (laid) => {
      expect(() => derive(laid.home)).toThrow(
        "sets features.reasoning_effort_override = false, where the profile's live body carries the configuration_update item closing the input",
      );
    },
  );
  await withPlacement(
    { "home/config.toml": "[features]\ncontent_item_kinds = false\n" },
    (laid) => {
      expect(() => derive(laid.home)).toThrow("sets features.content_item_kinds = false");
    },
  );
  await withPlacement(
    {
      "home/config.toml":
        "[features]\nreasoning_effort_override = true\nconcurrent_reasoning_summaries = false\n",
    },
    (laid) => {
      expect(inputOf(derive(laid.home))).not.toHaveLength(0);
    },
  );
});

// The parser hands integers as bigint, so a refusal naming one spells its digits: an integer under the scope key,
// under a request setting, and under a feature switch each refuses by name rather than failing to print.
test("an integer under the scope key, a request setting, or a feature switch is refused by name", async () => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
  const derive = (home: string) =>
    deriveRequest(document, PROFILE, { type: "user", text: "x" }, { ...PLACEMENT, home }, RECORDED);
  await withPlacement(
    { "home/config.toml": "model_auto_compact_token_limit_scope = 1\n" },
    (laid) => {
      expect(() => derive(laid.home)).toThrow(
        "sets model_auto_compact_token_limit_scope to 1; Codex reads total or body_after_prefix there",
      );
    },
  );
  await withPlacement({ "home/config.toml": "model_reasoning_effort = 1\n" }, (laid) => {
    expect(() => derive(laid.home)).toThrow(
      "sets model_reasoning_effort = 1, where the profile's live body carries reasoning.effort unset",
    );
  });
  await withPlacement(
    { "home/config.toml": "[features]\nreasoning_effort_override = 0\n" },
    (laid) => {
      expect(() => derive(laid.home)).toThrow(
        "sets features.reasoning_effort_override to 0; Codex reads a boolean there",
      );
    },
  );
  // An integer nested in a list spells its digits too.
  await withPlacement({ "home/config.toml": "model_reasoning_effort = [1]\n" }, (laid) => {
    expect(() => derive(laid.home)).toThrow(
      "sets model_reasoning_effort = [1], where the profile's live body carries reasoning.effort unset",
    );
  });
});

// A configured service tier reaches the wire as Codex spells it: `default` is no tier, `fast` is `priority`.
test("service_tier default against an unset live tier and fast against a live priority hold; fast against an unset tier refuses", async () => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
  const priority: Profile = {
    ...PROFILE,
    request: { ...PROFILE.request, turn: { ...PROFILE.request.turn, service_tier: "priority" } },
  };
  const derive = (profile: Profile, home: string) =>
    deriveRequest(document, profile, { type: "user", text: "x" }, { ...PLACEMENT, home }, RECORDED);
  await withPlacement({ "home/config.toml": 'service_tier = "default"\n' }, (laid) => {
    expect(inputOf(derive(PROFILE, laid.home))).not.toHaveLength(0);
  });
  await withPlacement({ "home/config.toml": 'service_tier = "fast"\n' }, (laid) => {
    expect(() => derive(PROFILE, laid.home)).toThrow(
      'sets service_tier = "fast", where the profile\'s live body carries service_tier unset',
    );
    expect(inputOf(derive(priority, laid.home))).not.toHaveLength(0);
  });
});

// `output_token_replay` is off by default and measured off: switched on under a body whose `include` lacks
// `output.encrypted_content`, it names a request no fenced run measured; switched off it changes nothing.
test("output_token_replay switched on under a body without output.encrypted_content is refused by name; switched off it derives", async () => {
  const document = await read(join(FIXTURES, "openai.jsonl"));
  const derive = (home: string) =>
    deriveRequest(
      document,
      PROFILE_OPENAI,
      { type: "user", text: "x" },
      { ...PLACEMENT, home },
      RECORDED,
    );
  await withPlacement(
    { "home/config.toml": "[features]\noutput_token_replay = true\n" },
    (laid) => {
      expect(() => derive(laid.home)).toThrow(
        "sets features.output_token_replay = true, where the profile's live body lacks output.encrypted_content among include, measured with the switch off",
      );
    },
  );
  await withPlacement(
    { "home/config.toml": "[features]\noutput_token_replay = false\n" },
    (laid) => {
      expect(inputOf(derive(laid.home))).not.toHaveLength(0);
    },
  );
  // Codex appends the member under the built-in provider alone (`output_token_replay_enabled && is_openai`): under
  // the launcher's own provider the switch shapes nothing.
  const plain = await read(join(FIXTURES, "text-turn.jsonl"));
  await withPlacement(
    { "home/config.toml": "[features]\noutput_token_replay = true\n" },
    (laid) => {
      expect(
        inputOf(
          deriveRequest(
            plain,
            PROFILE,
            { type: "user", text: "x" },
            { ...PLACEMENT, home: laid.home },
            RECORDED,
          ),
        ),
      ).not.toHaveLength(0);
    },
  );
});
