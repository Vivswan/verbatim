// The codex derive's settings module through the derive: the compaction Codex runs before any turn once the count it
// seeds from the rollout reaches the configured thresholds, and the request settings the thread's last owned record
// and the home's config.toml settle, each rendered into the body as a fenced run of 0.180.0 measured Codex sends
// it. The rollouts and profiles are the hand-authored fixtures under tests/fixtures/sessions/codex.
import { expect, setDefaultTimeout, test } from "bun:test";
import { Buffer } from "node:buffer";
import { chmodSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getInUnsafe, setInUnsafe } from "@thi.ng/paths";
import { attempt, omit, pick } from "es-toolkit";
import { rootTrajectory } from "../../../../src/atif/document/model.ts";
import { VERBATIM_EXTENSION_NAMESPACE } from "../../../../src/atif/document/records.ts";
import { harness } from "../../../../src/harnesses/codex/harness/harness.ts";
import { CODEX_VERSION } from "../../../../src/harnesses/codex/harness/records.ts";
import { deriveRequest } from "../../../../src/harnesses/codex/request/derive.ts";
import { unreportedItems } from "../../../../src/harnesses/codex/resumed/replay.ts";
import { read } from "../../../../src/harnesses/codex/session/read.ts";
import { threadIdOf } from "../../../../src/harnesses/codex/store/util.ts";
import {
  type ExternalRun,
  ExternalRunError,
} from "../../../../src/harnesses/contract/harness/harness.ts";
import type {
  Placement,
  SessionDocument,
  Turn,
} from "../../../../src/harnesses/contract/records/records.ts";
import { structuralDiff } from "../../../../src/profile/measure/diff.ts";
import { ownedVariation } from "../../../../src/profile/measure/unstable.ts";
import type { Profile } from "../../../../src/profile/store/records.ts";
import { isJsonObject, type JsonObject } from "../../../../src/shared/json.ts";
import { ownProfile } from "../../../helpers/contract/profile-reads.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { planted, without } from "../../census/record-contract.ts";
import { PROFILE, readFixtureDocument, withRoot, withSteps } from "../harness/fixtures.ts";
import {
  bodyOf,
  FIXTURES,
  firstText,
  fresh,
  inputOf,
  keptRollout,
  layRepositories,
  metadataOf,
  PASSTHROUGH,
  PLACEMENT,
  PROFILE_LITE,
  PROFILE_OPENAI,
  RECORDED,
  requestFor,
  settingsEvent,
  texts,
  withPlacement,
  worldStatePath,
} from "./helpers.ts";

setDefaultTimeout(STORE_CAP);

const GO_ON: Turn = { type: "user", text: "Go on." };

// The placement tests start from a stepless document the walk admits whole, no model name on it since a stepless
// document writes no turn context to carry one (NO_TURN_LINE), and name the model through the slot, as the CLI's
// request does after its one drop (`requestFor`).
const stepless = () =>
  withRoot(fresh(), (root) => ({
    ...root,
    trajectory: { ...root.trajectory, agent: { name: "codex" } },
  }));
const NAMED = { ...RECORDED, model: "m" };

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

// Codex's integer keys refuse a float (`Option<i64>`), and the limit's scope is one of two: `total` is the scope
// modelled, `body_after_prefix` charges the body past a prefill baseline the derivation has no copy of.
test("config.toml's window as a float, a limit scope of body_after_prefix, and an unknown scope are refused by name; the total scope derives", async () => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
  const derive = (home: string) =>
    requestFor(document, PROFILE, { type: "user", text: "x" }, { ...PLACEMENT, home }, RECORDED);
  await withPlacement({ "home/config.toml": "model_context_window = 10000.0\n" }, async (laid) => {
    await expect(derive(laid.home)).rejects.toThrow(
      "sets model_context_window to 10000; Codex reads an integer there",
    );
  });
  await withPlacement(
    { "home/config.toml": 'model_auto_compact_token_limit_scope = "body_after_prefix"\n' },
    async (laid) => {
      await expect(derive(laid.home)).rejects.toThrow(
        'sets model_auto_compact_token_limit_scope = "body_after_prefix"; Codex then counts the body past the window\'s prefill',
      );
    },
  );
  await withPlacement(
    { "home/config.toml": 'model_auto_compact_token_limit_scope = "half"\n' },
    async (laid) => {
      await expect(derive(laid.home)).rejects.toThrow(
        "Codex reads total or body_after_prefix there",
      );
    },
  );
  await withPlacement(
    {
      "home/config.toml":
        'model_auto_compact_token_limit_scope = "total"\nmodel_auto_compact_token_limit = 129\n',
    },
    async (laid) => {
      expect(inputOf(await derive(laid.home))).not.toHaveLength(0);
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

// Hand-authored examples of the measured inert cases, one per forwarded key; an empty `[tools.update_plan]` is
// the switch at its default, off.
const INERT_CONFIG = [
  'developer_instructions = "Prefer short answers."',
  "include_permissions_instructions = true",
  "include_apps_instructions = false",
  "include_collaboration_mode_instructions = false",
  "experimental_use_unified_exec_tool = false",
  'personality = "friendly"',
  "daybreak = true",
  "model_post_turn_compact_threshold_percent = 50",
  "tool_output_token_limit = 100",
  'oss_provider = "ollama"',
  "[tools]",
  "web_search = true",
  "[tools.update_plan]",
  "[tools.experimental_request_user_input]",
  "enabled = true",
  "[agents]",
  "max_depth = 2",
  'default_subagent_model = "gpt-5.5"',
  "interrupt_message = false",
  "[memories]",
  "use_memories = false",
  "dedicated_tools = true",
  "[tool_suggest]",
  'discoverables = [{ type = "plugin", id = "example" }]',
  "[code_mode]",
  "heartbeat_interval_s = 5",
  "[goals]",
  "max_goal_token_budget = 1000",
  "[marketplaces.local]",
  'source_type = "local"',
  "[browser_use]",
  "allow_history_access = false",
  "[responses]",
  'process_mode = "after_complete_response"',
  "[orchestrator.mcp]",
  "enabled = false",
  "[cloud.skills]",
  "enabled = false",
  "",
].join("\n");

// The texts of the blocks the derivation injected at this turn under `kind`: the items it minted, whose origin is
// the injection itself, the history's recorded blocks (a step's) aside.
function injectedTexts(request: ReturnType<typeof deriveRequest>, kind: string): string[] {
  return (request.messages ?? [])
    .filter((message) => message.origin?.from === "injected")
    .flatMap((message) =>
      message.parts.flatMap((part) =>
        part.type === "text" && part.origin?.from === "injected" && part.origin.kind === kind
          ? [part.text]
          : [],
      ),
    );
}

/** The keys of a body the thread's settings shape, read off a derived request. */
function settingsOf(request: ReturnType<typeof deriveRequest>): JsonObject {
  return pick(bodyOf(request), ["reasoning", "text", "service_tier", "stream_options", "include"]);
}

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

// The home's config.toml of the project-layer tests, the four request settings at values a layer can beat.
const HOME =
  'model_reasoning_effort = "low"\nmodel_reasoning_summary = "concise"\nmodel_verbosity = "low"\nservice_tier = "default"\n';

// The lite body under HOME alone, the model the launcher's.
const LITE_BODY = {
  reasoning: { effort: "low", summary: "concise", context: "all_turns" },
  text: { verbosity: "low" },
  include: ["reasoning.encrypted_content"],
  model: "example-lite-model",
};

// The home's config.toml written to trust `directory` at `level`: `top` (HOME unless given), then `lines`, then
// the projects table.
function trusting(laid: Placement, directory: string, level: string, lines = "", top = HOME): void {
  writeFileSync(
    join(laid.home, "config.toml"),
    `${top}${lines}[projects.${JSON.stringify(directory)}]\ntrust_level = "${level}"\n`,
  );
}

// The settled keys of a derived body with its model, read off the request.
function settingsUnder(request: ReturnType<typeof deriveRequest>): JsonObject {
  return { ...settingsOf(request), model: String(bodyOf(request).model) };
}

// A read document claims the cwd `request` places it at (its recorded one, which the walk holds to the placement's
// workspace); these derive it at the laid tree, so the document claims that workspace.
function claiming(document: SessionDocument, placement: Placement): SessionDocument {
  return withRoot(document, (own) => ({
    ...own,
    trajectory: { ...own.trajectory, environments: [{ cwd: placement.workspace }] },
  }));
}

// Measured in the fence on 0.180.0 under gpt-6.3-astra on a written thread (GAPS project-layer): a trusted layer's
// settings win over the home's as the loader merges the layer over it, and the same layer untrusted changes
// nothing. The layers merge before any value is read (`effective_config` in config/src/state.rs), so a home level
// the derive refuses (`ultra`, which Codex accepts and resolves against a catalog the derive lacks) under a trusted
// layer's `high` derives `high`, and refuses only where the layer is untrusted; a layer's `default` clears the
// home's `flex`. The launcher's `--model` masks a layer's `model` on both sides, and the loader's denylist (`profile`
// among it) is stripped before any rule reads the layer.
test("a trusted layer's effort, summary, verbosity and tier settle the body over the home's, a home ultra under a trusted high and a layer default over a home flex included; untrusted it changes nothing; model and the denylist are stripped", async () => {
  const lite = await readFixtureDocument("lite.jsonl");
  const layer =
    'model_reasoning_effort = "high"\nmodel_reasoning_summary = "detailed"\nmodel_verbosity = "high"\nservice_tier = "flex"\n' +
    'model = "other-model"\nprofile = "legacy"\n';
  const settled = (level: string, top = HOME, text = layer) =>
    withPlacement({ "workspace/.codex/config.toml": text }, (laid) => {
      trusting(laid, laid.workspace, level, "", top);

      return settingsUnder(
        deriveRequest(claiming(lite, laid), ownProfile(PROFILE_LITE), GO_ON, laid, RECORDED),
      );
    });
  const layered = {
    ...LITE_BODY,
    reasoning: { effort: "high", summary: "detailed", context: "all_turns" },
    text: { verbosity: "high" },
    service_tier: "flex",
  };

  expect(await settled("untrusted")).toEqual(LITE_BODY);
  expect(await settled("trusted")).toEqual(layered);
  const ultra = HOME.replace('"low"\n', '"ultra"\n');
  expect(await settled("trusted", ultra)).toEqual(layered);
  await expect(settled("untrusted", ultra)).rejects.toThrow(
    /config\.toml sets model_reasoning_effort to "ultra"; Codex resolves ultra against the model/,
  );
  expect(
    await settled("trusted", HOME.replace('"default"\n', '"flex"\n'), 'service_tier = "default"\n'),
  ).toEqual(LITE_BODY);
});

// The layers stack from the project root down (`load_config_layers_state`): a trusted `.hg` root above the tree is
// the project root, its own layer is read first, and its trust entry enables the workspace's layer below it
// (`decision_for_dir` tries the project root after the directory), so both layers' keys settle the body whether
// or not the workspace has an entry of its own.
test("a trusted marker root above the tree is read with its layer and trusts the workspace's layer below it, both layers' keys settling the body", async () => {
  const lite = await readFixtureDocument("lite.jsonl");
  const above = (trustWorkspace: boolean) =>
    withPlacement(
      { "workspace/.codex/config.toml": 'model_reasoning_effort = "high"\n' },
      (laid) => {
        const root = dirname(laid.tree);
        mkdirSync(join(root, ".hg"));
        mkdirSync(join(root, ".codex"));
        writeFileSync(
          join(root, ".codex", "config.toml"),
          'model_reasoning_summary = "detailed"\n',
        );
        const workspace = trustWorkspace
          ? `[projects.${JSON.stringify(laid.workspace)}]\ntrust_level = "trusted"\n`
          : "";
        trusting(laid, root, "trusted", `project_root_markers = [".hg"]\n${workspace}`);

        return settingsUnder(
          deriveRequest(claiming(lite, laid), ownProfile(PROFILE_LITE), GO_ON, laid, RECORDED),
        );
      },
    );
  const both = {
    ...LITE_BODY,
    reasoning: { effort: "high", summary: "detailed", context: "all_turns" },
  };

  expect(await above(true)).toEqual(both);
  expect(await above(false)).toEqual(both);
});

// The loader merges the layers before it deserializes the merged table once (`merge_toml_values`, then
// `effective_config` in config/src/state.rs), so a lower layer's value Codex could not read stands only where no
// higher layer sets the key: a trusted root layer's `model = 123` under the workspace layer's `model = "m"`
// derives, and alone refuses by the root layer's file.
test("a trusted parent layer's unreadable model is replaced by the child layer's string before any key is judged, and refuses only where the child sets none", async () => {
  const lite = await readFixtureDocument("lite.jsonl");
  const outcome = (child: string): Promise<string> =>
    withPlacement({ "workspace/.codex/config.toml": child }, (laid) => {
      const root = dirname(laid.tree);
      mkdirSync(join(root, ".hg"));
      mkdirSync(join(root, ".codex"));
      writeFileSync(join(root, ".codex", "config.toml"), "model = 123\n");
      trusting(laid, root, "trusted", 'project_root_markers = [".hg"]\n');
      const [error] = attempt(() =>
        deriveRequest(claiming(lite, laid), ownProfile(PROFILE_LITE), GO_ON, laid, RECORDED),
      );

      return error === null ? "derived" : (error as Error).message.replace(root, "<root>");
    });

  expect(await outcome('model = "m"\n')).toBe("derived");
  expect(await outcome("# no model\n")).toBe(
    "<root>/.codex/config.toml sets model to 123; Codex reads a string there",
  );
});

// The home's own run table refuses as ExternalRunError whatever a trusted layer sets: a layer's `[features]`, which
// refuses by name as unmeasured, does not stand in front of the home's `[mcp_servers]`, which the derive's callers
// tell apart by its error.
test("the home's run table refuses as ExternalRunError ahead of a trusted layer's refused key", async () => {
  const lite = await readFixtureDocument("lite.jsonl");
  await withPlacement(
    { "workspace/.codex/config.toml": "[features]\nweb_search_request = false\n" },
    (laid) => {
      trusting(laid, laid.workspace, "trusted", '[mcp_servers.docs]\ncommand = "docs-server"\n');
      const [error] = attempt(() =>
        deriveRequest(claiming(lite, laid), ownProfile(PROFILE_LITE), GO_ON, laid, RECORDED),
      );

      expect(error).toBeInstanceOf(ExternalRunError);
      expect((error as ExternalRunError).run).toMatchObject({
        kind: "server",
        file: join(laid.home, "config.toml"),
        key: "mcp_servers",
      });
    },
  );
});

// Measured in the fence (GAPS project-layer): on a written thread with a workspace AGENTS.md, a trusted layer's
// `project_doc_max_bytes` of 9 cuts the document at the byte and its `include_environment_context = false` sends no
// fresh block, while its `responses_api_metadata` entry, on the loader's denylist, never reaches the turn metadata
// the home's entry rides in; untrusted, the project loads no document (its own rule) and the block is sent. A
// layer's zero loads no document over the home's budget.
test("a trusted layer's document budget cuts the workspace AGENTS.md and its environment switch sends no fresh block, its metadata entry stripped while the home's rides; the same layer untrusted loads no document and sends the block", async () => {
  const metadataProfile: Profile = {
    ...PROFILE,
    request: {
      ...PROFILE.request,
      turn: {
        ...PROFILE.request.turn,
        body: {
          ...PROFILE.request.turn.body,
          client_metadata: {
            "x-codex-turn-metadata": JSON.stringify({ turn_id: "t", analytics_enabled: "false" }),
          },
        },
      },
    },
  };
  const documents = (level: string, budget = 9) =>
    withPlacement(
      {
        "workspace/AGENTS.md": "# Example project\n\nAnswer in one line.\n",
        "workspace/.codex/config.toml": `project_doc_max_bytes = ${budget}\ninclude_environment_context = false\n[responses_api_metadata]\nteam = "layer"\n`,
      },
      (laid) => {
        trusting(
          laid,
          laid.workspace,
          level,
          'project_doc_max_bytes = 32768\n[responses_api_metadata]\nowner = "home"\n',
        );
        const request = deriveRequest(stepless(), ownProfile(metadataProfile), GO_ON, laid, NAMED);
        const all = inputOf(request).flatMap(texts);
        const metadata = String(metadataOf(request)["x-codex-turn-metadata"]);

        return {
          agents: all.find((text) => text.startsWith("# AGENTS.md instructions")),
          environment: all.some((text) => text.includes("<environment_context>")),
          homeExtra: metadata.includes('"owner":"home"'),
          layerExtra: metadata.includes("team"),
        };
      },
    );

  expect(await documents("trusted")).toEqual({
    agents: expect.stringContaining("<INSTRUCTIONS>\n# Example\n</INSTRUCTIONS>"),
    environment: false,
    homeExtra: true,
    layerExtra: false,
  });
  expect(await documents("untrusted")).toEqual({
    agents: undefined,
    environment: true,
    homeExtra: true,
    layerExtra: false,
  });
  expect((await documents("trusted", 0)).agents).toBeUndefined();
});

// The layers merge before the home's values are read (`effective_config` in config/src/state.rs), so a home switch
// off its shape under a trusted layer's boolean derives the layer's, and refuses by the home's file only where the
// layer is untrusted.
test("a home switch off its shape derives a trusted layer's boolean over it and refuses by the home's file only where the layer is untrusted", async () => {
  const offShape = (level: string) =>
    withPlacement(
      { "workspace/.codex/config.toml": "include_environment_context = false\n" },
      (laid) => {
        trusting(laid, laid.workspace, level, 'include_environment_context = "no"\n');
        const [error, request] = attempt(() =>
          deriveRequest(stepless(), ownProfile(PROFILE), GO_ON, laid, NAMED),
        );

        return request === null
          ? (error as Error).message.replace(join(laid.home, "config.toml"), "<home>")
          : inputOf(request)
              .flatMap(texts)
              .some((text) => text.includes("<environment_context>"));
      },
    );

  expect(await offShape("trusted")).toBe(false);
  expect(await offShape("untrusted")).toBe(
    '<home> sets include_environment_context to "no"; Codex\'s loader reads boolean there',
  );
});

// Each refusal names the layer's file: the home's measured effect for the instructions keys (a layer's text became
// the base developer item, measured), `ultra`, a level Codex accepts and resolves against the catalog the derive
// lacks, the `priority` tier's, a `model` that is no string (the loader reads one before the launcher's flag masks
// the key), the launcher's own `web_search` and `analytics` a layer can still reach, a forwarded key the fence
// measured in the home alone, and a key the home never forwards, which reaches the fence in the layer's file as
// laid (`approval_policy = "untrusted"` stops 0.180.0 at load).
test("a trusted layer's refusals name its file: the instructions keys, ultra, a priority tier, a model that is no string, the launcher's web_search and analytics, an unmeasured forwarded key and an unforwarded key", async () => {
  const lite = await readFixtureDocument("lite.jsonl");
  const refusal = (text: string, home = HOME) =>
    withPlacement({ "workspace/.codex/config.toml": text }, (laid) => {
      trusting(laid, laid.workspace, "trusted", "", home);
      const [error] = attempt(() =>
        deriveRequest(claiming(lite, laid), ownProfile(PROFILE_LITE), GO_ON, laid, RECORDED),
      );

      return (error as Error).message.replace(
        join(laid.workspace, ".codex", "config.toml"),
        "<layer>",
      );
    });
  const announced = "Codex then takes the model's base instructions from it";

  expect(await refusal('instructions = "Answer in verse."\n')).toStartWith(
    `<layer> sets instructions; ${announced}`,
  );
  expect(await refusal('model_instructions_file = "prompt.md"\n')).toStartWith(
    `<layer> sets model_instructions_file; ${announced}`,
  );
  expect(await refusal("instructions = 123\n")).toStartWith(
    "<layer> sets instructions to 123; Codex's loader reads",
  );
  // The file's text comes before the key's (`base_instructions.or(file).or(cfg.instructions)`, core/src/config/mod.rs):
  // a trusted layer's file key over the home's `instructions` is the one the refusal names.
  expect(
    await refusal('model_instructions_file = "prompt.md"\n', 'instructions = "Home."\n'),
  ).toStartWith(`<layer> sets model_instructions_file; ${announced}`);
  expect(await refusal('model_reasoning_effort = "ultra"\n')).toStartWith(
    '<layer> sets model_reasoning_effort to "ultra"; Codex resolves ultra against the model',
  );
  expect(await refusal('service_tier = "fast"\n')).toStartWith(
    '<layer> sets service_tier = "fast"; Codex sends priority where the model',
  );
  expect(await refusal("model = 123\n")).toBe(
    "<layer> sets model to 123; Codex reads a string there",
  );
  const launcherKeys: [string, string][] = [
    ['web_search = "live"\n', "web_search"],
    ["[analytics]\nenabled = true\n", "analytics"],
  ];
  for (const [text, key] of launcherKeys) {
    expect(await refusal(text), key).toBe(
      `<layer> sets ${key} in a project layer, over the launcher's own ${key}, which no fenced run measured, so use --live`,
    );
  }
  const unmeasured: [string, string][] = [
    ["[features]\nfast_mode = false\n", "features"],
    ["model_context_window = 1000\n", "model_context_window"],
  ];
  for (const [text, key] of unmeasured) {
    expect(await refusal(text), key).toBe(
      `<layer> sets ${key} in a project layer, which no fenced run measured there (the home's config.toml alone was), so use --live`,
    );
  }
  expect(await refusal("[skills]\nmax_context_tokens = 500\n")).toBe(
    "<layer> sets skills.max_context_tokens in a project layer, which no fenced run measured there (the home's config.toml alone was), so use --live",
  );
  expect(await refusal('approval_policy = "untrusted"\n')).toBe(
    "<layer> sets approval_policy in a project layer, which reaches the fence with the tree where the home's approval_policy is not forwarded, unmeasured, so use --live",
  );
});

// Codex reads every config layer through one strict read (`read_file_text`, `load_user_config_layer` for the home):
// a home config.toml that is a directory, or whose bytes are not UTF-8, stops it before any turn as a layer's
// does, so the derive refuses both by name where it once read the directory as absent and the bytes with U+FFFD in
// place; a plain file is the control.
test("a home config.toml that is a directory or not UTF-8 refuses by name as a layer's does, and a plain one derives", async () => {
  const lite = await readFixtureDocument("lite.jsonl");
  const outcome = (lay: (file: string) => void): Promise<string> =>
    withPlacement({}, (laid) => {
      const file = join(laid.home, "config.toml");
      lay(file);
      const [error, request] = attempt(() =>
        deriveRequest(claiming(lite, laid), ownProfile(PROFILE_LITE), GO_ON, laid, RECORDED),
      );

      return request === null
        ? (error as Error).message.replace(file, "<home>")
        : JSON.stringify(settingsOf(request).text);
    });

  expect(await outcome((file) => mkdirSync(file))).toBe(
    "<home> cannot be read (EISDIR), which stops Codex before any turn, so no request is sent",
  );
  expect(await outcome((file) => writeFileSync(file, Buffer.from([0x23, 0x20, 0xff, 0x0a])))).toBe(
    "<home> is not UTF-8, which stops Codex before any turn, so no request is sent",
  );
  expect(await outcome((file) => writeFileSync(file, 'model_verbosity = "high"\n'))).toBe(
    '{"verbosity":"high"}',
  );
});

// The loader merges a layer's `[skills]` table over the home's key by key (`merge_toml_values`), so a trusted
// layer's `include_instructions = false` hides the listing as the home's does (measured at 0.180.0, GAPS
// project-layer) while the home's `max_context_tokens` beside it still reads; the same layer untrusted leaves the
// switch on, so the listing itself goes where the workspace's differs from the stored one. A window opened anew
// renders every section absent (`render_full`), so the switch leaves the listing's part out with nothing in its
// place, where the untrusted control lists. A home `skills = []` or `skills = false` under the layer's table reads
// as the table alone (`merge_toml_values_at_path`); the library's own merge wrote the table's keys onto the array.
test("a trusted layer's skills.include_instructions = false hides the listing over the home's skills table, on a window opened anew too and over a home skills value that is no table; untrusted over the home's table it sends the listing", async () => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
  const skillsBlocks = (
    level: string,
    started = document,
    home = "[skills]\nmax_context_tokens = 9000\n",
  ) =>
    withPlacement(
      { "workspace/.codex/config.toml": "[skills]\ninclude_instructions = false\n" },
      async (laid) => {
        trusting(laid, laid.workspace, level, home, "");
        const request = await requestFor(
          started,
          PROFILE,
          { type: "user", text: "Hi." },
          laid,
          RECORDED,
        );

        return (request.messages ?? [])
          .filter((message) => message.origin?.from === "injected")
          .flatMap((message) =>
            message.parts.flatMap((part) =>
              part.type === "text" &&
              part.origin?.from === "injected" &&
              String(part.origin.kind).includes("skills")
                ? [[part.origin.kind, part.text.split("\n")[1]]]
                : [],
            ),
          );
      },
    );

  expect(await skillsBlocks("trusted")).toEqual([
    ["skills_instructions", "## Host skills update"],
    ["selected_skills", "## Skills update"],
  ]);
  expect(await skillsBlocks("untrusted")).toEqual([["skills_instructions", "## Skills"]]);
  expect(await skillsBlocks("trusted", fresh())).toEqual([]);
  expect(await skillsBlocks("untrusted", fresh())).toEqual([["skills_instructions", "## Skills"]]);
  for (const home of ["skills = []\n", "skills = false\n"]) {
    expect(await skillsBlocks("trusted", fresh(), home), home).toEqual([]);
  }
});

// Measured on 0.180.0 in a container fence, the trusted layer against the same layer untrusted (GAPS project-layer):
// a layer's `include_environment_context_time = false` sent the environment block without its date and timezone
// lines, `model_auto_compact_token_limit = 1` drew the compaction request, and `compact_prompt` beside it was that
// request's text; `personality` and the collaboration switch moved nothing at those inputs from the layer or the
// home. The derive reads each off the merged table as it reads the home's key (a layer's `none` meets the home's
// refusal, named by the layer's file); under the control the stored block stands and none goes.
test("a trusted layer's time switch, compaction limit and prompt settle the request as the home's do, personality and the collaboration switch derive, a layer's none refuses by its file, untrusted changes nothing", async () => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
  const under = (level: string, layer: string) =>
    withPlacement({ "workspace/.codex/config.toml": layer }, async (laid) => {
      trusting(laid, laid.workspace, level, "", "");
      const request = await requestFor(
        document,
        PROFILE,
        { type: "user", text: "Go on." },
        laid,
        RECORDED,
      );

      // The laid root differs between two placements, so the skills roots it names are read under one name.
      const root = dirname(laid.home);
      const input = inputOf(request);

      return {
        environment: injectedTexts(request, "environment_context").join("\n"),
        items: input.map((item) => [
          item.role,
          ...texts(item).map((text) => text.replaceAll(root, "<root>")),
        ]),
        last: firstText(input.at(-1)),
      };
    });
  const timeOff = "include_environment_context_time = false\n";
  const compaction =
    'model_auto_compact_token_limit = 1\ncompact_prompt = "Layer compact prompt."\n';
  const removed = 'personality = "friendly"\ninclude_collaboration_mode_instructions = false\n';

  const timeless = (await under("trusted", timeOff)).environment;
  expect(timeless).toContain('<current_date status="unavailable" />');
  expect(timeless).not.toContain("<timezone>");
  expect((await under("untrusted", timeOff)).environment).toBe("");
  expect((await under("trusted", compaction)).last).toBe("Layer compact prompt.");
  expect((await under("untrusted", compaction)).last).toBe("Go on.");
  expect(await under("trusted", removed)).toEqual(await under("untrusted", removed));
  await expect(under("trusted", 'personality = "none"\n')).rejects.toThrow(
    /workspace\/\.codex\/config\.toml sets personality = "none"; Codex strips the Personality section/,
  );
});

// The loader folds the home's table through each trusted layer in order (`effective_config` in config/src/state.rs
// over `merge_toml_values`): a layer's `[skills]` table merges key by key, so the home's `max_context_tokens = 1`
// stands under a trusted layer's `include_instructions = true` and the listing refuses by that budget as with no
// layer; a root layer's `skills = false` between them replaces the home's table whole, so the workspace's table above
// it carries no budget and the listing derives under Codex's own; the wide budget is the control.
test("a trusted layer's skills table keeps the home's budget beside it, and a root layer replacing the table drops it, as the loader folds the layers in order", async () => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
  const lastText = (budget: number, root?: string) =>
    withPlacement(
      { "workspace/.codex/config.toml": "[skills]\ninclude_instructions = true\n" },
      async (laid) => {
        const parent = dirname(laid.tree);
        if (root !== undefined) {
          mkdirSync(join(parent, ".hg"));
          mkdirSync(join(parent, ".codex"));
          writeFileSync(join(parent, ".codex", "config.toml"), root);
        }
        const markers = root === undefined ? "" : 'project_root_markers = [".hg"]\n';
        const rootTrust =
          root === undefined
            ? ""
            : `[projects.${JSON.stringify(parent)}]\ntrust_level = "trusted"\n`;
        trusting(
          laid,
          laid.workspace,
          "trusted",
          `${markers}[skills]\nmax_context_tokens = ${budget}\n${rootTrust}`,
          "",
        );
        const request = await requestFor(
          document,
          PROFILE,
          { type: "user", text: "Go on." },
          laid,
          RECORDED,
        );

        return firstText(inputOf(request).at(-1));
      },
    );

  await expect(lastText(5000)).resolves.toBe("Go on.");
  await expect(lastText(1)).rejects.toThrow(
    "against the 1 Codex gives it (skills.max_context_tokens); Codex then omits rows",
  );
  await expect(lastText(1, "skills = false\n")).resolves.toBe("Go on.");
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

// A value Codex's loader refuses (an enum field, a boolean switch, the features table, a string tier, the legacy
// `profile` key), a key or a switch no fenced run measured, and an effort level sent otherwise than as given
// (`ultra` resolved against the catalog entry, `persistent` as `disabled`, a custom string as given with no effort
// update) each refuse by name, config.toml read whole before any record (Codex's loader runs first); a `priority`
// tier refuses by name from either source, since the catalog entry decides it. The parser hands integers as
// bigint, so a refusal naming one spells its digits.
test("a loader-refused value, an unmeasured key or switch, a catalog-resolved effort level, a priority tier and the legacy profile key are refused by name, digits spelled, before any record is read", async () => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
  const derive = (home: string) =>
    requestFor(document, PROFILE, { type: "user", text: "x" }, { ...PLACEMENT, home }, RECORDED);
  const refusals: [string, string][] = [
    [
      'model_reasoning_effort = "ultra"\n',
      'sets model_reasoning_effort to "ultra"; Codex resolves ultra against the model\'s catalog entry (its multi-agent effort, else its highest level), which no profile carries, so use --live',
    ],
    [
      'model_reasoning_effort = "persistent"\n',
      'sets model_reasoning_effort to "persistent"; Codex sends persistent as disabled, measured on the body alone and not on the effort update',
    ],
    [
      'model_reasoning_effort = "future"\n',
      'sets model_reasoning_effort to "future"; Codex sends a non-empty level outside none, minimal, low, medium, high, xhigh, max as given and closes the input with no effort update',
    ],
    [
      "model_reasoning_effort = 1\n",
      "sets model_reasoning_effort to 1; Codex reads a string there",
    ],
    [
      "model_reasoning_effort = [1]\n",
      "sets model_reasoning_effort to [1]; Codex reads a string there",
    ],
    [
      'model_reasoning_summary = "brief"\n',
      'sets model_reasoning_summary to "brief"; Codex reads one of auto, concise, detailed, none there',
    ],
    [
      'model_verbosity = "loud"\n',
      'sets model_verbosity to "loud"; Codex reads one of low, medium, high there',
    ],
    ["service_tier = 1\n", "sets service_tier to 1; Codex reads a string there"],
    [
      'service_tier = "fast"\n',
      'sets service_tier = "fast"; Codex sends priority where the model\'s catalog entry lists the tier (service_tiers), which no profile carries, so set service_tier to flex or default, or use --live',
    ],
    ['service_tier = "priority"\n', 'sets service_tier = "priority"; Codex sends priority where'],
    ["features = 1\n", "sets features to 1; Codex reads a table there"],
    ["features = 2026-03-04\n", "sets features to"],
    [
      "[features]\nreasoning_effort_override = 0\n",
      "sets features.reasoning_effort_override to 0; Codex reads a boolean there",
    ],
    [
      "[features]\nweb_search_request = true\n",
      "sets features.web_search_request, a switch no fenced run measured, so use --live",
    ],
    [
      'profile = "p"\n',
      `sets profile = "p"; Codex ${CODEX_VERSION} refuses the legacy profile key and exits before any turn (use --profile with a <name>.config.toml), so no request is sent`,
    ],
    [
      'instructions = "Be brief."\n',
      "sets instructions; Codex then takes the model's base instructions from it",
    ],
    [
      'model_instructions_file = "/home/example/instructions.md"\n',
      "sets model_instructions_file; Codex then takes the model's base instructions from it",
    ],
    [
      '[mcp_servers.docs]\ncommand = "docs-server"\n',
      "sets mcp_servers, a table of MCP servers, each enabled one adding its namespace to the deferred tool namespaces after a handshake (measured: a <tools> block adding mcp__<name>), " +
        "its transport shape (mcp_types.rs) not encoded here; the derive starts no MCP server outside the process (GAPS request-settings); run with --live, which leaves it to the harness",
    ],
    [
      '[mcp_servers.docs]\ncommand = "docs-server"\nenabled = false\n',
      "sets mcp_servers, a table of MCP servers",
    ],
    [
      "[apps._default]\nenabled = false\n",
      "sets apps; its loader shape (AppsConfigToml, a table of typed app entries) is not encoded here, so use --live",
    ],
    ['[plugins."example@local"]\nenabled = false\n', "sets plugins, a table of plug-ins"],
    [
      '[computer_use]\ndefault_app_access = "deny"\n',
      "sets computer_use; its loader shape (ComputerUseConfigToml, typed per platform) is not encoded here, so use --live",
    ],
    [
      "[hooks.state.example]\nenabled = false\n",
      "sets hooks, a table of hooks, which Codex runs once reviewed and trusted, the table refusing by presence, whatever its shape (HooksToml, the hooks file's events beside a state map); the derive starts no hook outside the process",
    ],
    [
      "[agents]\nmax_threads = 2\nmax_concurrent_threads_per_session = 2\n",
      "sets agents.max_concurrent_threads_per_session and agents.max_threads, two names of one field, which Codex's loader refuses as a duplicate",
    ],
    [
      "[agents]\nmax_depth = 2147483648\n",
      "sets agents.max_depth to 2147483648; Codex's loader reads a value between -2147483648n and 2147483647n there",
    ],
    [
      "[code_mode]\nheartbeat_interval_s = 4294967296\n",
      "sets code_mode.heartbeat_interval_s to 4294967296; Codex's loader reads a value between 0n and 4294967295n there",
    ],
    [
      "[tools.update_plan]\nenabled = true\n",
      "sets tools.update_plan.enabled = true; Codex then declares update_plan in an incremental tools update item and re-sends the history in its own item shape, which the derivation has no copy of (measured), so use --live",
    ],
    [
      "[tools.experimental_request_user_input]\nenabled = false\n",
      "sets tools.experimental_request_user_input.enabled = false; Codex then withdraws request_user_input_async in a developer item",
    ],
    [
      "[tools.update_plan]\nenabled = 1\n",
      "sets tools.update_plan.enabled to 1; Codex's loader reads boolean there",
    ],
    ["[tools]\nfuture = true\n", "sets tools.future, which no fenced run measured, so use --live"],
    ["tools = 1\n", "sets tools to 1; Codex's loader reads a table there"],
    [
      "[tools]\nweb_search = 1\n",
      "sets tools.web_search to 1; Codex's loader reads a boolean or a table there",
    ],
    [
      "[tools]\nweb_search = 2026-01-01\n",
      'sets tools.web_search to "2026-01-01"; Codex\'s loader reads a boolean or a table there',
    ],
    [
      "[agents]\nenabled = false\n",
      "sets agents.enabled = false; Codex then withdraws the multi_agent_v1 namespace in a <tools> block behind an incremental tools update item",
    ],
    ["[agents]\nenabled = 1\n", "sets agents.enabled to 1; Codex's loader reads boolean there"],
    [
      "[agents]\nmax_concurrent_threads_per_session = 0\n",
      "sets agents.max_concurrent_threads_per_session to 0; Codex's loader reads a value between 1n and 18446744073709551615n there",
    ],
    [
      'personality = "invalid"\n',
      'sets personality to "invalid"; Codex\'s loader reads "none" | "friendly" | "pragmatic" there',
    ],
    [
      'personality = "none"\n',
      'sets personality = "none"; Codex strips the Personality section from the model\'s instructions before rendering and hashing them, which no fenced run measured, so use --live',
    ],
    [
      "[goals]\nmax_goal_token_budget = 0\n",
      "sets goals.max_goal_token_budget to 0; Codex's loader reads a value between 1n and 9223372036854775807n there",
    ],
    [
      "[goals]\nmax_goal_token_budget = 9223372036854775808\n",
      "sets goals.max_goal_token_budget to 9223372036854775808; Codex's loader reads a value between 1n and 9223372036854775807n there",
    ],
    [
      "[tools]\nupdate_plan = false\n",
      "sets tools.update_plan to false; Codex's loader reads a table there",
    ],
    [
      "include_permissions_instructions = { enabled = true }\n",
      'sets include_permissions_instructions to {"enabled":true}; Codex\'s loader reads boolean there',
    ],
    [
      "model_post_turn_compact_threshold_percent = 101\n",
      "sets model_post_turn_compact_threshold_percent to 101; Codex's loader reads a value between 0n and 100n there",
    ],

    [
      '[agents.researcher]\ndescription = "Research-focused role."\n',
      "sets agents.researcher, which no fenced run measured, so use --live",
    ],
    [
      "[agents]\nconstructor = 1\n",
      "sets agents.constructor, which no fenced run measured, so use --live",
    ],
    [
      '[skills]\ncatalog_layout = "descriptions"\n',
      'sets skills.catalog_layout = "descriptions"; Codex then renders the skills listing in that catalog layout (measured: a grouped listing with other prose and entries), which the derivation renders in the legacy layout alone, so use --live',
    ],
    [
      "[skills.bundled]\nenabled = false\n",
      'sets skills.bundled; Codex then seeds its bundled skills or not by the switch and lists what remains (measured: a "No host skills are currently available" notice with none)',
    ],
    [
      "[skills]\nmax_context_tokens = 0\n",
      "sets skills.max_context_tokens to 0; Codex's loader reads a value between 1n and 18446744073709551615n there",
    ],
    [
      "[skills]\ninclude_instructions = 1\n",
      "sets skills.include_instructions to 1; Codex's loader reads boolean there",
    ],
    [
      '[memories]\nversion = "v2"\n',
      "sets memories.version, which no fenced run measured, so use --live",
    ],
    [
      'model_catalog_json = "/home/example/catalog.json"\n',
      "sets model_catalog_json; Codex then takes the model's catalog entry from that file, which decides the request's shape (the route, the tools, the context window)",
    ],
    [
      'project_doc_fallback_filenames = ["NOTES.md"]\n',
      "sets project_doc_fallback_filenames; Codex then reads the named files as project documents where a directory holds no AGENTS.md (candidate_filenames in agents_md.rs), which no fenced run measured, so use --live",
    ],
    [
      'include_environment_context = "no"\n',
      'sets include_environment_context to "no"; Codex\'s loader reads boolean there',
    ],
    [
      "include_permissions_instructions = false\n",
      "sets include_permissions_instructions = false; Codex then sends no permissions block and orders a fresh thread's developer blocks otherwise (measured), which the derivation does not model, so use --live",
    ],
    [
      "include_permissions_instructions = 1\n",
      "sets include_permissions_instructions to 1; Codex's loader reads boolean there",
    ],
    ["compact_prompt = 1\n", "sets compact_prompt to 1; Codex's loader reads string there"],
    [
      'experimental_compact_prompt_file = "/home/example/missing-compact.md"\n',
      'sets experimental_compact_prompt_file = "/home/example/missing-compact.md", which cannot be read; Codex stops before any turn, so no request is sent',
    ],
    [
      "responses_api_metadata = 1\n",
      "sets responses_api_metadata to 1; Codex's loader reads a table there",
    ],
    [
      '[responses_api_metadata]\n"1team" = "example"\n',
      'sets responses_api_metadata."1team"; Codex reads keys of at most 64 bytes opening on a letter, of letters, digits, _, . and -',
    ],
    [
      '[responses_api_metadata]\nthread_id = "example"\n',
      "sets responses_api_metadata.thread_id, a key Codex reserves for the turn metadata it writes itself",
    ],
    [
      "[responses_api_metadata]\nteam = 1\n",
      "sets responses_api_metadata.team to 1; Codex's loader reads string there",
    ],
    [
      `[responses_api_metadata]\nteam = "${"x".repeat(129)}"\n`,
      "sets responses_api_metadata.team to a value of 129 bytes; Codex reads at most 128",
    ],
    [
      `[responses_api_metadata]\n${Array.from({ length: 17 }, (_, i) => `k${i} = "v"`).join("\n")}\n`,
      "sets responses_api_metadata with 17 entries; Codex reads at most 16",
    ],
    [
      "project_doc_max_bytes = -1\n",
      "sets project_doc_max_bytes to -1; Codex reads a non-negative integer there",
    ],
    [
      "model_auto_compact_token_limit_scope = 1\n",
      "sets model_auto_compact_token_limit_scope to 1; Codex reads total or body_after_prefix there",
    ],
    ["[features]\nfast_mode = 1\n", "sets features.fast_mode to 1; Codex reads a boolean there"],
    [
      'model_reasoning_effort = ""\n',
      'sets model_reasoning_effort to ""; Codex reads a non-empty level there',
    ],
    [
      "model_auto_compact_token_limit = 9223372036854775808\n",
      "sets model_auto_compact_token_limit to 9223372036854775808; Codex reads an integer there",
    ],
    [
      '[projects."/home/example/project"]\ntrust_level = "friendly"\n',
      'sets projects."/home/example/project".trust_level to "friendly"; Codex reads one of trusted, untrusted there',
    ],
    ["projects = 1\n", "sets projects to 1; Codex reads a table there"],
  ];
  for (const [config, message] of refusals) {
    await withPlacement({ "home/config.toml": config }, async (laid) => {
      await expect(derive(laid.home), config).rejects.toThrow(message);
    });
  }
  // The record would settle the summary, and config.toml's value is refused all the same: Codex loads the file first.
  const openai = await read(join(FIXTURES, "openai.jsonl"));
  const { path, lines } = keptRollout(openai);
  const thread = threadIdOf(rootTrajectory(openai.trajectory).trajectory_id);
  const detailed = planted(
    openai,
    [...path, "lines"],
    [...lines, settingsEvent(thread, 14, { reasoning_summary: "detailed" })],
  );
  await withPlacement(
    { "home/config.toml": 'model_reasoning_summary = "brief"\n' },
    async (laid) => {
      await expect(
        requestFor(
          detailed,
          PROFILE_OPENAI,
          { type: "user", text: "x" },
          { ...PLACEMENT, home: laid.home },
          RECORDED,
        ),
      ).rejects.toThrow('sets model_reasoning_summary to "brief"');
    },
  );
  // config.toml is read before the turn is chosen: a due compaction meets a refused budget all the same.
  await withPlacement(
    { "home/config.toml": 'model_auto_compact_token_limit = 1\nproject_doc_max_bytes = "many"\n' },
    async (laid) => {
      await expect(
        requestFor(
          document,
          PROFILE,
          { type: "compact" },
          { ...PLACEMENT, home: laid.home },
          RECORDED,
        ),
      ).rejects.toThrow('sets project_doc_max_bytes to "many"');
    },
  );
  // A record's summary outside the enum fails the line's decoding, which skips the line: config.toml's stands.
  const brief = planted(
    openai,
    [...path, "lines"],
    [...lines, settingsEvent(thread, 14, { reasoning_summary: "brief" })],
  );
  await withPlacement(
    { "home/config.toml": 'model_reasoning_summary = "detailed"\n' },
    async (laid) => {
      expect(
        settingsOf(
          await requestFor(
            brief,
            PROFILE_OPENAI,
            { type: "user", text: "x" },
            { ...PLACEMENT, home: laid.home },
            RECORDED,
          ),
        ).reasoning,
      ).toEqual({ effort: "low", summary: "detailed", context: "all_turns" });
    },
  );
  // Under the built-in provider too, whose profile holds no compaction body to demand first.
  await withPlacement(
    { "home/config.toml": 'model_auto_compact_token_limit = 1\nproject_doc_max_bytes = "many"\n' },
    async (laid) => {
      await expect(
        requestFor(
          openai,
          PROFILE_OPENAI,
          { type: "compact" },
          { ...PLACEMENT, home: laid.home },
          RECORDED,
        ),
      ).rejects.toThrow('sets project_doc_max_bytes to "many"');
    },
  );
});

// Measured in the fence on 0.179.0 under gpt-6.3-astra and the launcher's provider, a laid home carrying each key
// against the control home on a resumed thread (GAPS `request-settings` names the values): these keys move nothing
// in the request, so the derivation reads nothing from them; the launcher's forwarding of them is the launch
// boundary test's. An empty config.toml is the control, a home with one settling its own compaction thresholds;
// the two derivations differ only in what the derive mints (the v7 ids, the turn's start), the codex grammar's own.
test("the config.toml keys measured inert derive as an empty config.toml does", async () => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
  await withPlacement(
    { "home/config.toml": "", "home/installation_id": "00000000-0000-4000-8000-00000000ee01\n" },
    async (laid) => {
      const derive = async () =>
        bodyOf(
          await requestFor(
            document,
            PROFILE,
            { type: "user", text: "x" },
            { ...PLACEMENT, home: laid.home },
            RECORDED,
          ),
        );
      const control = await derive();
      writeFileSync(join(laid.home, "config.toml"), INERT_CONFIG);
      const entries = structuralDiff(control, await derive());
      const owned = ownedVariation(
        { paths: entries.map((entry) => entry.path), namer: harness },
        entries,
      );

      expect(entries.filter((entry) => !owned(entry))).toEqual([]);
      expect(entries.length).toBeGreaterThan(0);
    },
  );
});

// Measured in the fence on 0.179.0: with `include_environment_context = false` the live turn carried no environment
// block where the control's did; with `include_environment_context_time = false` a thread whose cwd had moved drew
// the block with `<current_date status="unavailable" />` in place of its date and timezone lines. From the source
// (`environment.rs`): the removal element stands only where the previous snapshot had a date (none on a fresh
// thread, whose block then has neither line), and a block re-sent for the date and zone alone, the cwd and shell
// standing, carries neither of those lines (`updates` empty), the filesystem line staying.
test("include_environment_context off sends no environment block, and its time switch off drops the date and timezone lines on a fresh thread and marks the date removed on a thread that saw one, its standing lines left out", async () => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
  const environment = (config: string, started: SessionDocument) =>
    withPlacement({ "home/config.toml": config }, async (laid) =>
      injectedTexts(
        await requestFor(
          started,
          PROFILE,
          { type: "user", text: "Hi." },
          { ...PLACEMENT, home: laid.home },
          RECORDED,
        ),
        "environment_context",
      ),
    );
  const timeOff = "include_environment_context_time = false\n";

  expect((await environment("", fresh()))[0]).toContain("<current_date>2026-03-04</current_date>");
  expect(await environment("include_environment_context = false\n", fresh())).toEqual([]);
  expect(await environment(timeOff, fresh())).toEqual([
    [
      "<environment_context>",
      "  <cwd>/home/example/project</cwd>",
      "  <shell>bash</shell>",
      '  <filesystem><workspace_roots><root>/home/example/project</root></workspace_roots><permission_profile type="disabled"><file_system type="unrestricted" /></permission_profile></filesystem>',
      "</environment_context>",
    ].join("\n"),
  ]);
  // The stored environment stands under the control, so no block goes; with the time off the date and the zone
  // moved and the block goes without the standing cwd and shell lines.
  expect(await environment("", document)).toEqual([]);
  expect(await environment(timeOff, document)).toEqual([
    [
      "<environment_context>",
      '  <current_date status="unavailable" />',
      '  <filesystem><workspace_roots><root>/home/example/project</root></workspace_roots><permission_profile type="disabled"><file_system type="unrestricted" /></permission_profile></filesystem>',
      "</environment_context>",
    ].join("\n"),
  ]);
  expect(await environment("include_environment_context = false\n", document)).toEqual([]);
});

// Measured in the fence on 0.179.0 with `skills.include_instructions = false`: a thread whose world held both
// skills sections drew the host notice where its listing stands and the selected environment's notice after the
// tools block (`HIDDEN_HOST_SKILLS_BODY`, `HIDDEN_EXECUTOR_SKILLS_BODY` in `ext/skills/src/world_state.rs`; the
// selected environment's section is an extension's, registered after the built-in sections), each under its own
// content kind. From the source: a section already hidden with no body sends nothing again; the selected
// environment's section takes a retained listing in the history for a section whose snapshot is gone (Unknown,
// `render_history_diff`), the host's not (no legacy matcher); a thread with neither snapshot nor listing sends none.
test("skills.include_instructions off sends the host notice in the listing's place and the selected one after the tools block; a retained listing stands in for a missing snapshot; hidden or absent sections send nothing", async () => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
  const blocks = (started: SessionDocument, profile = PROFILE) =>
    withPlacement(
      { "home/config.toml": "[skills]\ninclude_instructions = false\n" },
      async (laid) =>
        (
          (
            await requestFor(
              started,
              profile,
              { type: "user", text: "Hi." },
              { ...PLACEMENT, home: laid.home },
              RECORDED,
            )
          ).messages ?? []
        )
          .filter((message) => message.origin?.from === "injected")
          .flatMap((message) =>
            message.parts.flatMap((part) =>
              part.type === "text" && part.origin?.from === "injected"
                ? [[part.origin.kind, part.text.split("\n")[1]]]
                : [],
            ),
          ),
    );
  const state = worldStatePath(document, true);
  const { path, lines } = keptRollout(document);
  const hidden = planted(
    planted(document, [...state, "skills"], { includeInstructions: false }),
    [...state, "host_skills"],
    { includeInstructions: false },
  );
  const unstored = planted(
    document,
    [...path, "lines"],
    lines.filter((line) => line.type !== "world_state"),
  );

  // Both sections known, the permissions and tools standing: the host notice, then the selected environment's.
  expect(await blocks(document)).toEqual([
    ["skills_instructions", "## Host skills update"],
    ["selected_skills", "## Skills update"],
  ]);
  // The permissions and tools moved in the same turn (the lite fixture, whose profile declares deferred
  // namespaces): the host notice leads the developer run before the permissions, the selected environment's
  // follows the tools block (`add_section` order, `session/world_state.rs`).
  const lite = await readFixtureDocument("lite.jsonl");
  const liteState = worldStatePath(lite, true);
  const moved = without(without(lite, [...liteState, "permissions"]), [...liteState, "tools"]);
  expect((await blocks(moved, PROFILE_LITE)).map(([kind]) => kind)).toEqual([
    "skills_instructions",
    "permissions_instructions",
    "tools",
    "selected_skills",
  ]);
  expect(await blocks(hidden)).toEqual([]);
  // No snapshot at all: the history's listing makes the selected environment's section Unknown, the host's absent;
  // every other block goes as a first context's.
  expect((await blocks(unstored)).filter(([kind]) => String(kind).includes("skills"))).toEqual([
    ["selected_skills", "## Skills update"],
  ]);
  // A thread with no snapshot and no listing in its history: neither section sends anything, and nothing stands
  // in the listing's place (measured on a window opened anew: the permissions block opens the developer item).
  expect((await blocks(fresh())).map(([kind]) => kind)).toEqual([
    "permissions_instructions",
    "environment_context",
  ]);
  // A window opened anew renders every section absent (`render_full`), so the listing its history retains draws
  // no notice.
  const opened = withSteps(lite, (steps) => steps.slice(0, 3));
  expect(
    (await blocks(opened, PROFILE_LITE)).filter(([kind]) => String(kind).includes("skills")),
  ).toEqual([]);
});

// smol-toml reads a TOML date as a `Date`, an object with no own keys, which a struct decoder reads as an empty
// table; Codex's loader reads a table there and refuses the date (`config_toml.rs`), so every table shape refuses
// what is no table, at the top level and nested, where a real table derives as the control home does.
test("a TOML date at a table key refuses as no table, at the top level and under a nested table, where a real table derives", async () => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
  await withPlacement(
    { "home/installation_id": "00000000-0000-4000-8000-00000000ee02\n" },
    async (laid) => {
      const derive = async (config: string) => {
        writeFileSync(join(laid.home, "config.toml"), config);

        return bodyOf(
          await requestFor(
            document,
            PROFILE,
            { type: "user", text: "x" },
            { ...PLACEMENT, home: laid.home },
            RECORDED,
          ),
        );
      };
      const control = await derive("");

      await expect(derive("agents = 2026-01-01\n")).rejects.toThrow(
        'sets agents to "2026-01-01"; Codex\'s loader reads a table there',
      );
      await expect(derive("[tools]\nupdate_plan = 2026-01-01\n")).rejects.toThrow(
        'sets tools.update_plan to "2026-01-01"; Codex\'s loader reads a table there',
      );
      const entries = structuralDiff(
        control,
        await derive("[agents]\nmax_depth = 2\n\n[tools.update_plan]\n"),
      );
      const owned = ownedVariation(
        { paths: entries.map((entry) => entry.path), namer: harness },
        entries,
      );
      expect(entries.filter((entry) => !owned(entry))).toEqual([]);
    },
  );
});

// Measured on a window opened anew (`assemble_initial_context` in `session/mod.rs`): the home's
// `developer_instructions` is the first fragment of its developer bundle (`DeveloperInstructions`, the kind
// `generic.developer_instructions`), the skills listing and the permissions block behind it in the same developer
// item, the environment in a user item of its own; a resumed window renders the world's difference and takes none
// (measured on a resumed thread, a written one with no stored world, and one opened behind a turn reference).
// Codex reads the key off the merged table (`cfg.developer_instructions`, core/src/config/mod.rs), so a trusted
// layer's text opens the bundle as the home's does and over it, and the same layer untrusted leaves the home's.
test("developer_instructions opens the developer bundle of a window opened anew with the listing behind it, a trusted layer's over the home's and an untrusted one's not, and nothing on a resumed one", async () => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
  const layer = 'developer_instructions = "Layer text."\n';
  const items = (
    started: SessionDocument,
    level?: string,
    home = 'developer_instructions = "Be brief."\n',
  ) =>
    withPlacement(
      level === undefined ? {} : { "workspace/.codex/config.toml": layer },
      async (laid) => {
        if (level === undefined) writeFileSync(join(laid.home, "config.toml"), home);
        else trusting(laid, laid.workspace, level, "", home);

        return inputOf(
          await requestFor(started, PROFILE, { type: "user", text: "Hi." }, laid, RECORDED),
        ).map((item) => [item.role, ...texts(item).map((text) => text.slice(0, 20))]);
      },
    );
  const opened = (text: string) => [
    ["developer", text, "<skills_instructions", "<permissions instruc"],
    ["user", "<environment_context"],
  ];

  expect((await items(fresh())).slice(1, 3)).toEqual(opened("Be brief."));
  expect((await items(fresh(), "trusted")).slice(1, 3)).toEqual(opened("Layer text."));
  expect((await items(fresh(), "trusted", "")).slice(1, 3)).toEqual(opened("Layer text."));
  expect((await items(fresh(), "untrusted")).slice(1, 3)).toEqual(opened("Be brief."));
  expect((await items(document)).flat()).not.toContain("Be brief.");
  expect((await items(document, "trusted")).flat()).not.toContain("Layer text.");
});

// Measured in the fence on 0.179.0 on a thread past its limit: the compaction request's prompt was config.toml's
// `compact_prompt` as written, and the file's text under `experimental_compact_prompt_file`, each trimmed. From the
// source (`compact_prompt` in `config/mod.rs`, `try_read_non_empty_file`): the file is read first whatever the key
// says, an unreadable or empty one stopping Codex before any turn, then the key's text wins where a trim leaves
// any; a relative path Codex resolves against the config.toml's directory (measured: it stopped on that name under
// the sandbox home) and a leading `~` against the user home, where the placement lays the file; one that walks above
// its root by its text refuses by name (`../home/compact.md` re-enters the home's own name on this host and resolves
// elsewhere in the sandbox), and a directory refuses as Codex stops on one. The trim is Rust's `str::trim`,
// Unicode's White_Space: U+0085 goes where JavaScript's trim keeps it, and U+FEFF stays where JavaScript's trim
// takes it.
test("compact_prompt and its file set the compaction prompt, the key over the file and a blank key yielding to it; the file is read beside config.toml or, after a ~, under the user home, else refused; the trim is Rust's", async () => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
  const lastText = (
    config: (home: string) => string,
    file: string | undefined,
    at: string = "home/compact.md",
  ) =>
    withPlacement(file === undefined ? {} : { [at]: file }, async (laid) => {
      writeFileSync(join(laid.home, "config.toml"), config(laid.home));

      return firstText(
        inputOf(
          await requestFor(
            document,
            PROFILE,
            { type: "user", text: "Go on." },
            { ...PLACEMENT, home: laid.home, userHome: laid.userHome },
            RECORDED,
          ),
        ).at(-1),
      );
    });
  const past = "model_auto_compact_token_limit = 128\n";
  const file = (home: string) =>
    `experimental_compact_prompt_file = ${JSON.stringify(join(home, "compact.md"))}\n`;

  expect(await lastText(() => past, undefined)).toBe(PROFILE.wrapping.compaction_prompt);
  expect(await lastText(() => `${past}compact_prompt = "  Sum it up.  "\n`, undefined)).toBe(
    "Sum it up.",
  );
  expect(await lastText((home) => `${past}${file(home)}`, "From a file.\n")).toBe("From a file.");
  expect(
    await lastText((home) => `${past}compact_prompt = " "\n${file(home)}`, "From a file.\n"),
  ).toBe("From a file.");
  expect(
    await lastText((home) => `${past}compact_prompt = "Mine."\n${file(home)}`, "From a file.\n"),
  ).toBe("Mine.");
  expect(
    await lastText((home) => `${past}compact_prompt = "\\u0085"\n${file(home)}`, "From a file.\n"),
  ).toBe("From a file.");
  expect(await lastText((home) => `${past}${file(home)}`, "\uFEFFFrom a file.\n")).toBe(
    "\uFEFFFrom a file.",
  );
  await expect(lastText((home) => `${past}${file(home)}`, " \n")).rejects.toThrow(
    "a file empty after a trim; Codex stops before any turn, so no request is sent",
  );
  // The file is read strictly (`file-system/src/lib.rs`): one that is not UTF-8 stops Codex as a missing one does.
  await expect(
    withPlacement({}, (laid) => {
      writeFileSync(join(laid.home, "compact.md"), Buffer.from([0x53, 0xff, 0x0a]));
      writeFileSync(join(laid.home, "config.toml"), `${past}${file(laid.home)}`);

      return requestFor(
        document,
        PROFILE,
        { type: "user", text: "Go on." },
        { ...PLACEMENT, home: laid.home },
        RECORDED,
      );
    }),
  ).rejects.toThrow(
    ": the file is not UTF-8, which stops Codex before any turn, so no request is sent",
  );
  // The file is read whatever the key says: a missing one stops Codex under a nonblank key too.
  await expect(
    lastText((home) => `${past}compact_prompt = "Mine."\n${file(home)}`, undefined),
  ).rejects.toThrow("which cannot be read; Codex stops before any turn, so no request is sent");
  expect(
    await lastText(
      () => `${past}experimental_compact_prompt_file = "./sub/../compact.md"\n`,
      "From a file.\n",
    ),
  ).toBe("From a file.");
  expect(
    await lastText(
      () => `${past}experimental_compact_prompt_file = "~/prompts/compact.md/"\n`,
      "From the user home.\n",
      "user-home/prompts/compact.md",
    ),
  ).toBe("From the user home.");
  // A backslash is a name's character on Unix, which Codex keeps: the file named with one is read, not its plain
  // neighbour.
  expect(
    await lastText(
      () => `${past}experimental_compact_prompt_file = "compact.md\\\\"\n`,
      "With a backslash.\n",
      "home/compact.md\\",
    ),
  ).toBe("With a backslash.");
  for (const escaping of ["../home/compact.md", "~/../user-home/compact.md", ".", "~"]) {
    await expect(
      lastText(
        () => `${past}experimental_compact_prompt_file = ${JSON.stringify(escaping)}\n`,
        "From a file.\n",
      ),
    ).rejects.toThrow(
      `sets experimental_compact_prompt_file = ${JSON.stringify(escaping)}, a path Codex resolves against`,
    );
  }
  await expect(
    lastText(
      () => `${past}experimental_compact_prompt_file = "prompts"\n`,
      "x",
      "home/prompts/inner",
    ),
  ).rejects.toThrow(
    'sets experimental_compact_prompt_file = "prompts", a directory; Codex reads a file there and stops before any turn',
  );
  // A user turn under the limit keeps its own text, the prompt untouched.
  expect(await lastText(() => 'compact_prompt = "Sum it up."\n', undefined)).toBe("Go on.");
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

// From the source (`agents_md_paths` in `agents_md.rs`, `find_project_root` in `ext/skills/src/host_roots.rs`,
// `project_root_markers_from_config`): the project root is the nearest directory from the workspace up holding one
// of `project_root_markers` (`.git` where the key is absent), the AGENTS.md files from it down to the workspace
// are read, and an empty list walks no parent; the fence on this host lays no tree above the workspace, so the
// rule is pinned here on a workspace below a parent repository.
test("project_root_markers decide the project root the AGENTS.md walk starts from: the default .git, another marker, and an empty list walking no parent", async () => {
  const agentsBlock = (config: string) =>
    withPlacement(
      {
        "workspace/.git/HEAD": "ref: refs/heads/main\n",
        "workspace/AGENTS.md": "# Parent\n",
        "workspace/.hg/requires": "\n",
        "workspace/~/.codex/keep": "",
        "workspace/sub/AGENTS.md": "# Child\n",
        "home/config.toml": config,
      },
      async (laid) => {
        const sub = join(laid.workspace, "sub");

        return inputOf(
          await requestFor(
            fresh(),
            PROFILE,
            { type: "user", text: "Hi." },
            { ...laid, workspace: sub, tree: sub },
            RECORDED,
          ),
        )
          .flatMap((item) => texts(item))
          .find((text) => text.startsWith("# AGENTS.md instructions"));
      },
    );

  expect(await agentsBlock("")).toContain("# Parent\n\n\n# Child");
  expect(await agentsBlock('project_root_markers = [".hg"]\n')).toContain("# Parent");
  expect(await agentsBlock("project_root_markers = []\n")).not.toContain("# Parent");
  expect(await agentsBlock("project_root_markers = []\n")).toContain("# Child");
  expect(await agentsBlock('project_root_markers = [".svn"]\n')).not.toContain("# Parent");
  // The AGENTS.md walk joins a marker literally (PathUri::join), so `~/.codex` names the parent's own `~` folder.
  expect(await agentsBlock('project_root_markers = ["~/.codex"]\n')).toContain("# Parent");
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

// `project_doc_max_bytes` is the byte budget of the AGENTS.md text (`load_project_instructions` in `agents_md.rs`):
// zero loads no project document, and a smaller budget cuts the document at the byte. A workspace the `projects`
// table marks untrusted (`active_project.is_untrusted`) loads none either, looked up by the cwd's exact path or the
// repository root's (`get_active_project`); for a linked worktree the root is the main repository's
// (`resolve_root_git_project_for_trust`), found through the `.git` file's gitdir, its `gitdir` and `commondir`.
test("config.toml's project_doc_max_bytes bounds the AGENTS.md block, and a projects entry marking the workspace or its main repository untrusted drops it", async () => {
  const agentsBlock = (
    config: (laid: Placement) => string,
    lay: (laid: Placement) => void = () => undefined,
  ) =>
    withPlacement(
      { "workspace/AGENTS.md": "# Example project\n\nAnswer in one line.\n" },
      async (laid) => {
        writeFileSync(join(laid.home, "config.toml"), config(laid));
        lay(laid);
        const request = await requestFor(
          fresh(),
          PROFILE,
          { type: "user", text: "Hi." },
          laid,
          RECORDED,
        );

        return inputOf(request)
          .flatMap((item) => texts(item))
          .find((text) => text.startsWith("# AGENTS.md instructions"));
      },
    );
  const untrusted = (path: string) =>
    `[projects.${JSON.stringify(path)}]\ntrust_level = "untrusted"\n`;
  // A linked worktree of a main repository beside the workspace, as git lays one out; the tree is the workspace.
  const linked = (laid: Placement): string => layRepositories(laid.userHome, laid.tree);

  expect(await agentsBlock(() => "")).toContain(
    "<INSTRUCTIONS>\n# Example project\n\nAnswer in one line.\n\n</INSTRUCTIONS>",
  );
  expect(await agentsBlock(() => "project_doc_max_bytes = 0\n")).toBeUndefined();
  expect(await agentsBlock(() => "project_doc_max_bytes = 9\n")).toContain(
    "<INSTRUCTIONS>\n# Example\n</INSTRUCTIONS>",
  );
  // The budget is a `usize`: the largest integer TOML writes loads, the document's own length bounding it.
  expect(await agentsBlock(() => "project_doc_max_bytes = 9223372036854775807\n")).toContain(
    "Answer in one line.",
  );
  expect(await agentsBlock((laid) => untrusted(laid.workspace))).toBeUndefined();
  expect(
    await agentsBlock(
      (laid) => `[projects.${JSON.stringify(laid.workspace)}]\ntrust_level = "trusted"\n`,
    ),
  ).toContain("Answer in one line.");
  expect(await agentsBlock(() => untrusted("/home/example/elsewhere"))).toContain(
    "Answer in one line.",
  );
  expect(await agentsBlock((laid) => `[projects.${JSON.stringify(laid.workspace)}]\n`)).toContain(
    "Answer in one line.",
  );
  // A linked worktree's trust root is its main repository's; the worktree's own path stays a key as the cwd.
  expect(
    await agentsBlock((laid) => untrusted(join(laid.userHome, "main")), linked),
  ).toBeUndefined();
  expect(await agentsBlock((laid) => untrusted(laid.workspace), linked)).toBeUndefined();
  expect(await agentsBlock(() => untrusted("/home/example/elsewhere"), linked)).toContain(
    "Answer in one line.",
  );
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

// A layer reached through a link whose target stands under the claim alone is read through that placement, as
// Codex reads the discovered path, where the host path dangles and would read as an empty layer: a trusted one
// whose file is not TOML stops the derive, the file named by the directory's `.codex` as Codex spells it
// (`dot_codex_abs`, config/src/loader/mod.rs), never by the link's target.
test("a trusted layer linked to a target under the claim is read through the claim: a file there that is not TOML refuses", async () => {
  await withPlacement(
    { "workspace/.git/HEAD": "ref: refs/heads/main\n", "workspace/local/config.toml": "[broken\n" },
    (laid) => {
      symlinkSync("/claimed/project/local", join(laid.workspace, ".codex"));
      writeFileSync(
        join(laid.home, "config.toml"),
        'model_auto_compact_token_limit = 1000000\n[projects."/claimed/project"]\ntrust_level = "trusted"\n',
      );
      const placement = { ...laid, workspace: "/claimed/project" };

      expect(() => deriveRequest(stepless(), ownProfile(PROFILE), GO_ON, placement, NAMED)).toThrow(
        /^\/claimed\/project\/\.codex\/config\.toml(:\d+:\d+)? is not TOML/,
      );
    },
  );
});

// Codex opens a layer's file by its complete name and follows a link at the file as at the folder
// (`read_file_text`, file-system/src/lib.rs): a config.toml or hooks.json that links to a target standing under the
// claim alone is read there, where the host path dangles and would read as an absent file.
test("a layer's config.toml or hooks.json that links to a target under the claim is read through the claim", async () => {
  const trusting =
    'model_auto_compact_token_limit = 1000000\n[projects."/claimed/project"]\ntrust_level = "trusted"\n';
  await withPlacement(
    { "workspace/.git/HEAD": "ref: refs/heads/main\n", "workspace/broken.toml": "[broken\n" },
    (laid) => {
      mkdirSync(join(laid.workspace, ".codex"));
      symlinkSync("/claimed/project/broken.toml", join(laid.workspace, ".codex", "config.toml"));
      writeFileSync(join(laid.home, "config.toml"), trusting);
      const placement = { ...laid, workspace: "/claimed/project" };

      expect(() => deriveRequest(stepless(), ownProfile(PROFILE), GO_ON, placement, NAMED)).toThrow(
        /^\/claimed\/project\/\.codex\/config\.toml(:\d+:\d+)? is not TOML/,
      );
    },
  );
  await withPlacement(
    {
      "workspace/.git/HEAD": "ref: refs/heads/main\n",
      "workspace/hooks.json": JSON.stringify({
        hooks: { UserPromptSubmit: [{ hooks: [{ type: "command", command: "echo context" }] }] },
      }),
    },
    (laid) => {
      mkdirSync(join(laid.workspace, ".codex"));
      symlinkSync("/claimed/project/hooks.json", join(laid.workspace, ".codex", "hooks.json"));
      writeFileSync(join(laid.home, "config.toml"), trusting);
      const placement = { ...laid, workspace: "/claimed/project" };

      expect(
        refusedRun(() => deriveRequest(stepless(), ownProfile(PROFILE), GO_ON, placement, NAMED)),
      ).toMatchObject({
        kind: "hook",
        file: "/claimed/project/.codex/hooks.json",
        key: "hooks.UserPromptSubmit",
      });
    },
  );
  // The walk's outcome holds: a link leaving the claim dangles there whatever its host spelling reaches (a
  // malformed config.toml and a hooks file beside the tree on this host are never read), and a link to a directory
  // standing under the claim alone stops Codex, which opens no directory as a file.
  await withPlacement(
    {
      "workspace/.git/HEAD": "ref: refs/heads/main\n",
      "workspace/local/.keep": "",
      "workspace/dir/.keep": "",
      "config.toml": "[broken\n",
      "hooks.json": JSON.stringify({
        hooks: { UserPromptSubmit: [{ hooks: [{ type: "command", command: "echo context" }] }] },
      }),
    },
    (laid) => {
      symlinkSync("/claimed/project/local", join(laid.workspace, ".codex"));
      symlinkSync(join("..", "..", "config.toml"), join(laid.workspace, "local", "config.toml"));
      symlinkSync(join("..", "..", "hooks.json"), join(laid.workspace, "local", "hooks.json"));
      writeFileSync(join(laid.home, "config.toml"), trusting);
      const placement = { ...laid, workspace: "/claimed/project" };
      const derive = () => deriveRequest(stepless(), ownProfile(PROFILE), GO_ON, placement, NAMED);

      expect(() => derive()).not.toThrow();
      rmSync(join(laid.workspace, "local", "config.toml"));
      symlinkSync("/claimed/project/dir", join(laid.workspace, "local", "config.toml"));
      expect(() => derive()).toThrow(
        "/claimed/project/.codex/config.toml cannot be read (EISDIR), which stops Codex before any turn",
      );
      // A file that is not regular stops Codex too (`open_regular_file`).
      rmSync(join(laid.workspace, "local", "config.toml"));
      symlinkSync("/dev/null", join(laid.workspace, "local", "config.toml"));
      expect(() => derive()).toThrow(
        "/claimed/project/.codex/config.toml cannot be read (not a regular file), which stops Codex before any turn",
      );
      // A hooks file that is not regular is none (`discovery.rs` reads a regular file alone): a FIFO with no
      // writer is passed over where opening it would wait forever.
      rmSync(join(laid.workspace, "local", "config.toml"));
      rmSync(join(laid.workspace, "local", "hooks.json"));
      const fifo = join(laid.workspace, "fifo");
      expect(Bun.spawnSync(["mkfifo", fifo]).exitCode).toBe(0);
      symlinkSync("/claimed/project/fifo", join(laid.workspace, "local", "hooks.json"));
      expect(() => derive()).not.toThrow();
    },
  );
});

// The hooks discovery passes a metadata or read failure over (`discovery.rs`): a trusted layer's hooks.json that
// links into a directory this user cannot search is none, where the file behind it would fire. Pinned where this
// user is not root, whom no mode refuses; the mode is restored before the placement is removed.
test("a trusted layer's hooks.json linking into a directory this user cannot search is none", async () => {
  if (process.getuid?.() === 0) return;
  await withPlacement({ "workspace/AGENTS.md": "# Example project\n" }, (placement) => {
    const closed = join(placement.tree, "closed");
    mkdirSync(closed);
    writeFileSync(
      join(closed, "hooks.json"),
      JSON.stringify({
        hooks: { UserPromptSubmit: [{ hooks: [{ type: "command", command: "echo context" }] }] },
      }),
    );
    mkdirSync(join(placement.tree, ".codex"));
    symlinkSync("../closed/hooks.json", join(placement.tree, ".codex", "hooks.json"));
    writeFileSync(
      join(placement.home, "config.toml"),
      `model_auto_compact_token_limit = 1000000\n[projects.${JSON.stringify(placement.workspace)}]\ntrust_level = "trusted"\n`,
    );
    const derive = () => deriveRequest(stepless(), ownProfile(PROFILE), GO_ON, placement, NAMED);
    expect(refusedRun(derive)).toMatchObject({ kind: "hook", key: "hooks.UserPromptSubmit" });

    chmodSync(closed, 0);
    try {
      expect(() => derive()).not.toThrow();
    } finally {
      chmodSync(closed, 0o755);
    }
  });
});

// The loader raises a layer's config.toml it cannot read whatever the trust (`read_file_text`: `NotFound` alone is
// an empty layer), so the derive refuses by its path; the control reads the same file for its run table. Pinned
// where this user is not root, whom no mode refuses; the mode is restored before the placement is removed.
test("a layer's config.toml this user cannot read refuses by its path, trusted or not, where the readable file refuses by its run table", async () => {
  if (process.getuid?.() === 0) return;
  await withPlacement(
    {
      "workspace/AGENTS.md": "# Example project\n",
      "workspace/.codex/config.toml": '[mcp_servers.docs]\ncommand = "docs-server"\n',
    },
    (placement) => {
      const layerFile = join(placement.tree, ".codex", "config.toml");
      const trust = (level: string): void =>
        writeFileSync(
          join(placement.home, "config.toml"),
          `model_auto_compact_token_limit = 1000000\n[projects.${JSON.stringify(placement.workspace)}]\ntrust_level = "${level}"\n`,
        );
      const derive = () => deriveRequest(stepless(), ownProfile(PROFILE), GO_ON, placement, NAMED);

      trust("trusted");
      expect(refusedRun(derive)).toMatchObject({
        kind: "server",
        file: layerFile,
        key: "mcp_servers",
      });
      chmodSync(layerFile, 0);
      try {
        expect(() => derive()).toThrow(`${layerFile} cannot be read (EACCES)`);
        trust("untrusted");
        expect(() => derive()).toThrow(`${layerFile} cannot be read (EACCES)`);
      } finally {
        chmodSync(layerFile, 0o644);
      }
      expect(() => derive()).not.toThrow();
    },
  );
});

/** The run a derive refuses with, as ExternalRunError; a derive that does not refuse fails here. */
function refusedRun(derive: () => unknown): ExternalRun {
  const [refused] = attempt(derive);
  expect(refused).toBeInstanceOf(ExternalRunError);

  return (refused as ExternalRunError).run;
}

// The derive starts nothing outside the process (GAPS request-settings): a run table in the home's config.toml
// refuses as ExternalRunError naming the file and key and pointing at --live, where the launcher forwards the key
// and Codex starts it; the workspace's .codex/config.toml, the one project layer the fence holds, which 0.180.0
// loads where the projects table trusts the workspace or the checkout root (decision_for_dir, an entry without a
// level deciding nothing), refuses the same way, while an unmarked or untrusted layer is disabled on both sides,
// and the control derives with the AGENTS.md quoted. A trusted marker root above a tree read in place is the
// project root: its own layer is read first, and its entry trusts the workspace's layer below. A layer file that
// cannot be read stops Codex whatever the trust; a missing one is an empty layer.
test("a run table refuses as ExternalRunError from the home's config.toml and from a layer trusted by its directory, the checkout root or a marker root above the tree read in place; an untrusted layer and one without a run table derive", async () => {
  const layer = '[mcp_servers.docs]\ncommand = "docs-server"\n';
  await withPlacement(
    {
      "workspace/AGENTS.md": "# Example project\n\nAnswer briefly.\n",
      "workspace/.codex/config.toml": layer,
    },
    (placement) => {
      const home = join(placement.home, "config.toml");
      const layerFile = join(placement.tree, ".codex", "config.toml");
      const project = (key: string, level?: string): string =>
        `[projects.${JSON.stringify(key)}]\n${level === undefined ? "" : `trust_level = "${level}"\n`}`;
      const derive = () => deriveRequest(stepless(), ownProfile(PROFILE), GO_ON, placement, NAMED);
      const quoted = (): string => JSON.stringify(inputOf(derive()));
      const configure = (...lines: string[]): void =>
        writeFileSync(home, ["model_auto_compact_token_limit = 1000000", ...lines, ""].join("\n"));
      const runOf = (): ExternalRun => refusedRun(derive);

      expect(quoted()).toContain("Answer briefly.");
      configure('[plugins."example@local"]\nenabled = false');
      expect(runOf()).toMatchObject({ kind: "plug-in", file: home, key: "plugins" });
      configure(project(placement.workspace, "untrusted"));
      expect(() => derive()).not.toThrow();

      configure(project(placement.workspace, "trusted"));
      const [refused] = attempt(derive);
      expect(refused).toBeInstanceOf(ExternalRunError);
      expect((refused as Error).message).toBe(
        `${join(placement.workspace, ".codex", "config.toml")} sets mcp_servers, a table of MCP servers, ` +
          "each enabled one adding its namespace to the deferred tool namespaces after a handshake (measured: a <tools> block adding mcp__<name>), " +
          "its transport shape (mcp_types.rs) not encoded here; the derive starts no MCP server outside the process (GAPS request-settings); run with --live, which leaves it to the harness",
      );
      writeFileSync(layerFile, "# a layer naming no run\n");
      expect(quoted()).toContain("Answer briefly.");

      // A trusted `.hg` root above the tree read in place, with a layer of its own, its entry trusting the
      // workspace's layer under a level-less entry of its own: the two layers merge before the run tables are
      // judged, so the check's order names the first (`hooks` before `plugins`), each by the file that set it.
      const root = dirname(placement.tree);
      const rootFile = join(root, ".codex", "config.toml");
      mkdirSync(join(root, ".hg"), { recursive: true });
      mkdirSync(join(root, ".codex"), { recursive: true });
      writeFileSync(rootFile, '[plugins."example@local"]\nenabled = false\n');
      writeFileSync(layerFile, "[hooks.state.example]\nenabled = false\n");
      configure(
        'project_root_markers = [".hg"]',
        project(placement.workspace),
        project(root, "trusted"),
      );
      expect(runOf()).toMatchObject({ kind: "hook", file: layerFile, key: "hooks" });
      writeFileSync(layerFile, "");
      expect(runOf()).toMatchObject({ kind: "plug-in", file: rootFile, key: "plugins" });
      writeFileSync(rootFile, "");
      writeFileSync(layerFile, "[hooks.state.example]\nenabled = false\n");
      expect(runOf()).toMatchObject({ kind: "hook", file: layerFile, key: "hooks" });
      // The workspace's own entry decides before the root's (`decision_for_dir`): untrusted, its layer is disabled
      // under the trusted root.
      configure(
        'project_root_markers = [".hg"]',
        project(placement.workspace, "untrusted"),
        project(root, "trusted"),
      );
      expect(() => derive()).not.toThrow();
      configure(project(placement.workspace, "trusted"));
      expect(runOf()).toMatchObject({ kind: "hook", file: layerFile, key: "hooks" });

      // A directory at the layer file's path cannot be read and stops Codex, trusted or not; bytes that are not
      // UTF-8 do too; an absent file is an empty layer.
      configure(project(placement.workspace, "untrusted"));
      rmSync(layerFile);
      mkdirSync(layerFile);
      expect(() => derive()).toThrow(/EISDIR/);
      rmSync(layerFile, { recursive: true });
      writeFileSync(join(placement.tree, ".codex", "settings"), "");
      symlinkSync(join(placement.tree, ".codex", "settings", "config.toml"), layerFile);
      expect(() => derive()).toThrow(/ENOTDIR/);
      rmSync(layerFile);
      writeFileSync(layerFile, Buffer.from([0x23, 0x20, 0xff, 0x0a]));
      expect(() => derive()).toThrow(`${layerFile} is not UTF-8`);
      rmSync(layerFile);
      expect(() => derive()).not.toThrow();

      // A `.git` directory without HEAD is no project root (discover_project_root): the walk passes it and the
      // marker root's trust reaches the layer; with a HEAD inside, the tree is its own root and that trust does not.
      writeFileSync(layerFile, layer);
      mkdirSync(join(placement.tree, ".git"), { recursive: true });
      configure('project_root_markers = [".git", ".hg"]', project(root, "trusted"));
      expect(runOf()).toMatchObject({ kind: "server", file: layerFile, key: "mcp_servers" });
      writeFileSync(join(placement.tree, ".git", "HEAD"), "ref: refs/heads/main\n");
      expect(() => derive()).not.toThrow();

      // An absolute marker names its own path (absolutize), so standing anywhere it makes the tree its own root and
      // the parent's trusted layer is never read; the same marker spelled beside each directory reaches the parent,
      // whose layer alone names a run once the workspace's is emptied.
      rmSync(join(placement.tree, ".git"), { recursive: true });
      writeFileSync(layerFile, "");
      writeFileSync(join(root, "MARK"), "");
      writeFileSync(join(root, ".codex", "config.toml"), layer);
      configure(
        `project_root_markers = [${JSON.stringify(join(root, "MARK"))}]`,
        project(root, "trusted"),
      );
      expect(() => derive()).not.toThrow();
      configure('project_root_markers = ["MARK"]', project(root, "trusted"));
      expect(runOf()).toMatchObject({
        file: join(root, ".codex", "config.toml"),
        key: "mcp_servers",
      });
      // A marker is resolved as a path, so a trailing separator on a file's name still finds the file.
      configure('project_root_markers = ["MARK/"]', project(root, "trusted"));
      expect(runOf()).toMatchObject({
        file: join(root, ".codex", "config.toml"),
        key: "mcp_servers",
      });
      // A marker opening with `~` is read against the user home (AbsolutePathBuf::join), so one standing there
      // makes the tree its own root and the parent's trusted layer is never read.
      mkdirSync(join(placement.userHome, ".codex"), { recursive: true });
      configure('project_root_markers = ["~/.codex", ".hg"]', project(root, "trusted"));
      expect(() => derive()).not.toThrow();

      // An absolute marker under the claimed workspace is looked up where the tree holds it, as Codex sees the
      // marker at its cwd: standing there, the tree is its own root; missing there, the walk climbs to the parent.
      const claim = "/home/example/project";
      const claimed = { ...placement, workspace: claim };
      writeFileSync(join(placement.tree, "MARK"), "");
      configure(
        `project_root_markers = [${JSON.stringify(`${claim}/MARK`)}, ".hg"]`,
        project(root, "trusted"),
      );
      expect(() =>
        deriveRequest(stepless(), ownProfile(PROFILE), GO_ON, claimed, NAMED),
      ).not.toThrow();
      configure(
        `project_root_markers = [${JSON.stringify(`${claim}/MISSING`)}, ".hg"]`,
        project(root, "trusted"),
      );
      expect(
        refusedRun(() => deriveRequest(stepless(), ownProfile(PROFILE), GO_ON, claimed, NAMED)),
      ).toMatchObject({
        file: join(root, ".codex", "config.toml"),
        key: "mcp_servers",
      });
    },
  );
});

// In a linked worktree Codex puts the main checkout's `.codex/config.toml` hooks table in place of the worktree
// layer's own (merge_root_checkout_project_hooks), a missing worktree file being an empty layer that still takes
// them, and removes the worktree's hooks where the main checkout has none; the other run tables stay the layer's.
test("a linked worktree's layer takes the main checkout's hooks table, named by that file, and loses its own where the main checkout has none, while its MCP servers table stays its own", async () => {
  await withPlacement({ "workspace/AGENTS.md": "# Example project\n" }, (placement) => {
    const root = dirname(placement.tree);
    const main = layRepositories(root, placement.tree);
    const home = join(placement.home, "config.toml");
    const mainFile = join(main, ".codex", "config.toml");
    const layerFile = join(placement.tree, ".codex", "config.toml");
    const derive = () => deriveRequest(stepless(), ownProfile(PROFILE), GO_ON, placement, NAMED);
    const runOf = (): ExternalRun => refusedRun(derive);
    writeFileSync(
      home,
      `model_auto_compact_token_limit = 1000000\n[projects.${JSON.stringify(main)}]\ntrust_level = "trusted"\n`,
    );
    mkdirSync(join(placement.tree, ".codex"), { recursive: true });
    mkdirSync(join(main, ".codex"), { recursive: true });

    writeFileSync(mainFile, "[hooks.state.example]\nenabled = false\n");
    expect(runOf()).toMatchObject({ kind: "hook", file: mainFile, key: "hooks" });

    writeFileSync(mainFile, "# no hooks here\n");
    writeFileSync(layerFile, "[hooks.state.example]\nenabled = false\n");
    expect(() => derive()).not.toThrow();

    writeFileSync(layerFile, '[mcp_servers.docs]\ncommand = "docs-server"\n');
    expect(runOf()).toMatchObject({ kind: "server", file: layerFile, key: "mcp_servers" });
  });
});

// Codex spells a trust key by the path's canonical spelling first (normalized_project_trust_keys), so a workspace
// reached through a link is trusted under its real path; the control, the link's own path trusted, decides too.
test("a workspace reached through a link is trusted under its real path, the canonical key first", async () => {
  await withPlacement(
    { "workspace/.codex/config.toml": '[mcp_servers.docs]\ncommand = "docs-server"\n' },
    (placement) => {
      const link = join(dirname(placement.tree), "link");
      symlinkSync(placement.tree, link);
      const linked = { ...placement, workspace: link, tree: link };
      const derive = () => deriveRequest(stepless(), ownProfile(PROFILE), GO_ON, linked, NAMED);
      const trust = (key: string): void =>
        writeFileSync(
          join(placement.home, "config.toml"),
          `model_auto_compact_token_limit = 1000000\n[projects.${JSON.stringify(key)}]\ntrust_level = "trusted"\n`,
        );

      for (const key of [placement.workspace, link]) {
        trust(key);
        const [refused] = attempt(derive);
        expect(refused, key).toBeInstanceOf(ExternalRunError);
        expect((refused as ExternalRunError).run).toMatchObject({
          kind: "server",
          file: join(link, ".codex", "config.toml"),
          key: "mcp_servers",
        });
      }

      // The canonical key decides before the given one: the real path trusted beside the link untrusted refuses,
      // and the reverse derives.
      const levels = (real: string, linked: string): void =>
        writeFileSync(
          join(placement.home, "config.toml"),
          `model_auto_compact_token_limit = 1000000\n[projects.${JSON.stringify(placement.workspace)}]\ntrust_level = "${real}"\n` +
            `[projects.${JSON.stringify(link)}]\ntrust_level = "${linked}"\n`,
        );
      levels("trusted", "untrusted");
      expect(attempt(derive)[0]).toBeInstanceOf(ExternalRunError);
      levels("untrusted", "trusted");
      expect(() => derive()).not.toThrow();

      // The active project's trust reads the canonical spelling first too (ProjectTrustLookup::from_paths): with
      // the real path untrusted the AGENTS.md beside the layer leaves the request, with it trusted it stays.
      writeFileSync(join(placement.tree, "AGENTS.md"), "# Linked project\n");
      rmSync(join(placement.tree, ".codex", "config.toml"));
      expect(JSON.stringify(inputOf(derive()))).not.toContain("Linked project");
      levels("trusted", "untrusted");
      expect(JSON.stringify(inputOf(derive()))).toContain("Linked project");
    },
  );
});

// A layer under a laid tree is trusted under the claim and named by its claimed path, as the harness names it; a
// claim standing on no host is canonicalized lexically, so one spelled with a trailing separator is trusted under
// the path without it.
test("a trusted layer under a laid tree refuses by its claimed path, a trailing separator on the claim canonicalized away", async () => {
  await withPlacement(
    { "workspace/.codex/config.toml": '[mcp_servers.docs]\ncommand = "docs-server"\n' },
    (placement) => {
      const claimed = join(dirname(placement.tree), "claimed");
      const laid = { ...placement, workspace: `${claimed}/` };
      writeFileSync(
        join(placement.home, "config.toml"),
        `model_auto_compact_token_limit = 1000000\n[projects.${JSON.stringify(claimed)}]\ntrust_level = "trusted"\n`,
      );
      expect(
        refusedRun(() => deriveRequest(stepless(), ownProfile(PROFILE), GO_ON, laid, NAMED)),
      ).toMatchObject({
        file: join(claimed, ".codex", "config.toml"),
        key: "mcp_servers",
      });
    },
  );
});

// The hooks page places a hooks.json beside config.toml, in the home and in a trusted project's .codex; Codex runs
// its hooks once reviewed and trusted, so the file refuses as a run outside the process by its first event, a file
// naming no event, or one Codex discards for certain, passing.
test("a hooks.json in the home or in a trusted layer refuses as ExternalRunError by its first event; one naming no event, or one Codex cannot read as UTF-8 or JSON, derives", async () => {
  await withPlacement({ "workspace/AGENTS.md": "# Example project\n" }, (placement) => {
    const hooks = JSON.stringify({
      hooks: { UserPromptSubmit: [{ hooks: [{ type: "command", command: "echo context" }] }] },
    });
    const derive = () => deriveRequest(stepless(), ownProfile(PROFILE), GO_ON, placement, NAMED);
    const home = join(placement.home, "hooks.json");
    writeFileSync(
      join(placement.home, "config.toml"),
      "model_auto_compact_token_limit = 1000000\n",
    );

    writeFileSync(home, hooks);
    expect(refusedRun(derive)).toMatchObject({
      kind: "hook",
      file: home,
      key: "hooks.UserPromptSubmit",
    });
    // A firing event with one entry refuses by name whatever the entry's shape, the refusal wider than Codex's
    // acceptance (a group as a map or as serde's list, a unit variant mapped to an object, a duplicate key, a
    // negative zero, a lone surrogate, a bare number): the derive never says Codex discards a file it would load,
    // and --live leaves the file to Codex.
    for (const entry of [
      '{"hooks":[{"type":"command","command":"echo context"}]}',
      '[null,[{"type":"command","command":"echo context"}]]',
      '{"hooks":[{"type":"command","command":"echo context","onFailure":{"block":{}}}]}',
      '{"hooks":[],"hooks":[{"type":"command","command":"echo context"}]}',
      '{"hooks":[{"type":"command","command":"echo context","timeout":-0}]}',
      '{"hooks":[{"type":"command","command":"\\ud800"}]}',
      "1",
    ]) {
      writeFileSync(home, `{"hooks":{"SessionStart":[${entry}]}}`);
      expect(refusedRun(derive), entry).toMatchObject({
        kind: "hook",
        file: home,
        key: "hooks.SessionStart",
      });
    }
    // A positional file (serde takes a struct as a list of its fields in declaration order: the description, then
    // the events, SessionStart the eighth) refuses by the event at its index.
    writeFileSync(
      home,
      '[null,[[],[],[],[],[],[],[],[{"hooks":[{"type":"command","command":"echo context"}]}]]]',
    );
    expect(refusedRun(derive)).toMatchObject({
      kind: "hook",
      file: home,
      key: "hooks.SessionStart",
    });
    // An empty hooks member, an event with no entry, a key naming no event, and a file Codex discards for certain
    // (not UTF-8, not JSON) pass over.
    for (const text of [
      JSON.stringify({ hooks: {} }),
      JSON.stringify({ hooks: { UserPromptSubmit: [] } }),
      JSON.stringify({
        hooks: { UserPromptExpansion: [{ hooks: [{ type: "command", command: "echo context" }] }] },
      }),
      Buffer.concat([
        Buffer.from('{"hooks":{"UserPromptSubmit":[{"hooks":[{"type":"command","command":"echo '),
        Buffer.from([0xff]),
        Buffer.from('"}]}]}}'),
      ]),
      "{",
    ]) {
      writeFileSync(home, text);
      expect(() => derive(), text.toString()).not.toThrow();
    }
    rmSync(home);

    const layer = join(placement.tree, ".codex", "hooks.json");
    mkdirSync(join(placement.tree, ".codex"), { recursive: true });
    writeFileSync(layer, hooks);
    expect(() => derive()).not.toThrow();
    writeFileSync(
      join(placement.home, "config.toml"),
      `model_auto_compact_token_limit = 1000000\n[projects.${JSON.stringify(placement.workspace)}]\ntrust_level = "trusted"\n`,
    );
    expect(refusedRun(derive)).toMatchObject({
      kind: "hook",
      file: join(placement.workspace, ".codex", "hooks.json"),
      key: "hooks.UserPromptSubmit",
    });
  });
});

// In a linked worktree Codex reads the hooks file from the main checkout's hooks folder (`hooks_config_folder`,
// discovery.rs), never the worktree's own: the main checkout's hooks.json refuses, the worktree's own passes.
test("a trusted linked worktree's hooks.json is the main checkout's, the worktree's own passing", async () => {
  await withPlacement({ "workspace/AGENTS.md": "# Example project\n" }, (placement) => {
    const root = dirname(placement.tree);
    const main = layRepositories(root, placement.tree);
    const hooks = JSON.stringify({
      hooks: { UserPromptSubmit: [{ hooks: [{ type: "command", command: "echo context" }] }] },
    });
    const derive = () => deriveRequest(stepless(), ownProfile(PROFILE), GO_ON, placement, NAMED);
    writeFileSync(
      join(placement.home, "config.toml"),
      `model_auto_compact_token_limit = 1000000\n[projects.${JSON.stringify(main)}]\ntrust_level = "trusted"\n`,
    );
    mkdirSync(join(placement.tree, ".codex"), { recursive: true });
    mkdirSync(join(main, ".codex"), { recursive: true });

    writeFileSync(join(placement.tree, ".codex", "hooks.json"), hooks);
    expect(() => derive()).not.toThrow();
    writeFileSync(join(main, ".codex", "hooks.json"), hooks);
    expect(refusedRun(derive)).toMatchObject({
      kind: "hook",
      file: join(main, ".codex", "hooks.json"),
      key: "hooks.UserPromptSubmit",
    });
  });
});

// The hooks file is named as Codex spells the folder, the directory's `.codex` under the claim, where the tree's
// spelling reaches it through a link and the file is read at the link's target on this host.
test("a trusted layer's hooks.json under a claim is named by the claimed folder where the tree is spelled through a link", async () => {
  await withPlacement({ "workspace/AGENTS.md": "# Example project\n" }, (laid) => {
    const link = join(dirname(laid.tree), "link");
    symlinkSync(laid.tree, link);
    const placement = { ...laid, workspace: "/claimed/project", tree: link };
    writeFileSync(
      join(placement.home, "config.toml"),
      'model_auto_compact_token_limit = 1000000\n[projects."/claimed/project"]\ntrust_level = "trusted"\n',
    );
    mkdirSync(join(laid.tree, ".codex"), { recursive: true });
    writeFileSync(
      join(laid.tree, ".codex", "hooks.json"),
      JSON.stringify({
        hooks: { UserPromptSubmit: [{ hooks: [{ type: "command", command: "echo context" }] }] },
      }),
    );

    expect(
      refusedRun(() => deriveRequest(stepless(), ownProfile(PROFILE), GO_ON, placement, NAMED)),
    ).toMatchObject({
      kind: "hook",
      file: "/claimed/project/.codex/hooks.json",
      key: "hooks.UserPromptSubmit",
    });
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
