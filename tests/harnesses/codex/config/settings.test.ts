// The keys of config.toml as the loader reads them, through the derive: a value the loader refuses, a key or switch
// no fenced run measured, the measured inert keys, the switches that move a block, the compaction prompt, the root
// markers, the document budget and the projects trust, each as a fenced run of 0.180.0 measured Codex sends it.
// The rollouts and profiles are the hand-authored fixtures under tests/fixtures/sessions/codex.
import { expect, setDefaultTimeout, test } from "bun:test";
import { Buffer } from "node:buffer";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { rootTrajectory } from "../../../../src/atif/document/model.ts";
import { harness } from "../../../../src/harnesses/codex/harness/harness.ts";
import { CODEX_VERSION } from "../../../../src/harnesses/codex/harness/records.ts";
import { read } from "../../../../src/harnesses/codex/session/read.ts";
import { threadIdOf } from "../../../../src/harnesses/codex/store/util.ts";
import type {
  Placement,
  SessionDocument,
} from "../../../../src/harnesses/contract/records/records.ts";
import { structuralDiff } from "../../../../src/profile/measure/diff.ts";
import { ownedVariation } from "../../../../src/profile/measure/unstable.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { planted, without } from "../../census/record-contract.ts";
import { PROFILE, readFixtureDocument, withSteps } from "../harness/fixtures.ts";
import {
  bodyOf,
  FIXTURES,
  firstText,
  fresh,
  injectedTexts,
  inputOf,
  keptRollout,
  layRepositories,
  PLACEMENT,
  PROFILE_LITE,
  PROFILE_OPENAI,
  RECORDED,
  requestFor,
  settingsEvent,
  settingsOf,
  texts,
  trusting,
  withPlacement,
  worldStatePath,
} from "../request/helpers.ts";

setDefaultTimeout(STORE_CAP);

// Codex's integer keys refuse a float (`Option<i64>`), and the limit's scope is one of two: `total` is the scope
// modelled, `body_after_prefix` charges the body past a prefill baseline the derivation has no copy of.
test("config.toml's window as a float, a limit scope of body_after_prefix, and an unknown scope are refused by name; the total scope derives", async () => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
  const derive = (home: string) =>
    requestFor(document, PROFILE, { type: "user", text: "x" }, { ...PLACEMENT, home }, RECORDED);
  await withPlacement({ "home/config.toml": "model_context_window = 10000.0\n" }, async (laid) => {
    await expect(derive(laid.home)).rejects.toThrow(
      "sets model_context_window to 10000; Codex's loader reads an integer there",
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
        'Codex\'s loader reads "total" | "body_after_prefix" there',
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

// Codex's loader runs before any record is restored, so a value it refuses stops the derive whatever the record says:
// an enum field, a boolean switch, the features table, a string tier, the legacy `profile` key.
// A key or a switch no fenced run measured refuses by name, a structured feature's table among them.
// The parser hands integers as bigint, so a refusal naming one spells its digits.
//
// The measured limits refuse by name.
// `ultra` resolves against the catalog entry.
// `persistent` sends as `disabled`.
// A custom level other than `disabled` sends as given, no effort update.
// `priority` needs the catalog entry.
// Under `fast_mode` off Codex drops the configured priority tier (measured), unmodelled here.
// After the discovery's keys, a run table refuses ahead of any other.
// Two refused keys name the earlier one in the declared order, whatever the file's: the table's for the keys, a
// table's declared sub-keys then its undeclared ones as the file spells them, and after every key the compaction
// prompt file, the personality and the tier.
test("a loader-refused value, an unmeasured key or switch, a catalog-resolved effort level, a priority tier and the legacy profile key are refused by name, digits spelled, whatever the retained record says", async () => {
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
      "sets model_reasoning_effort to 1; Codex's loader reads string there",
    ],
    [
      "model_reasoning_effort = [1]\n",
      "sets model_reasoning_effort to [1]; Codex's loader reads string there",
    ],
    [
      'model_reasoning_summary = "brief"\n',
      'sets model_reasoning_summary to "brief"; Codex\'s loader reads "auto" | "concise" | "detailed" | "none" there',
    ],
    [
      'model_verbosity = "loud"\n',
      'sets model_verbosity to "loud"; Codex\'s loader reads "low" | "medium" | "high" there',
    ],
    ["service_tier = 1\n", "sets service_tier to 1; Codex's loader reads string there"],
    [
      'service_tier = "fast"\n',
      'sets service_tier = "fast"; Codex sends priority where the model\'s catalog entry lists the tier (service_tiers), which no profile carries, so set service_tier to flex or default, or use --live',
    ],
    ['service_tier = "priority"\n', 'sets service_tier = "priority"; Codex sends priority where'],
    ["features = 1\n", "sets features to 1; Codex's loader reads a table there"],
    ["features = 2026-03-04\n", "sets features to"],
    [
      "[features]\nreasoning_effort_override = 0\n",
      "sets features.reasoning_effort_override to 0; Codex's loader reads boolean there",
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
      'sets responses_api_metadata["1team"]; Codex reads keys of at most 64 bytes opening on a letter, of letters, digits, _, . and -',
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
      "sets project_doc_max_bytes to -1; Codex's loader reads a value between 0n and 18446744073709551615n there",
    ],
    [
      "model_auto_compact_token_limit_scope = 1\n",
      'sets model_auto_compact_token_limit_scope to 1; Codex\'s loader reads "total" | "body_after_prefix" there',
    ],
    [
      "[features]\nfast_mode = 1\n",
      "sets features.fast_mode to 1; Codex's loader reads boolean there",
    ],
    [
      'model_reasoning_effort = ""\n',
      'sets model_reasoning_effort to ""; Codex reads a non-empty level there',
    ],
    [
      "model_auto_compact_token_limit = 9223372036854775808\n",
      "sets model_auto_compact_token_limit to 9223372036854775808; Codex's loader reads a value between -9223372036854775808n and 9223372036854775807n there",
    ],
    [
      '[projects."/home/example/project"]\ntrust_level = "friendly"\n',
      'sets projects["/home/example/project"].trust_level to "friendly"; Codex\'s loader reads "trusted" | "untrusted" there',
    ],
    ["projects = 1\n", "sets projects to 1; Codex's loader reads a table there"],
    [
      "[features.code_mode]\nenabled = true\n",
      "sets features.code_mode, a switch no fenced run measured, so use --live",
    ],
    [
      'service_tier = "fast"\n[features]\nfast_mode = false\n',
      'sets service_tier = "fast" under features.fast_mode = false; Codex then drops the configured priority tier (measured)',
    ],
    [
      'service_tier = "priority"\n[features]\nfast_mode = false\n',
      'sets service_tier = "priority" under features.fast_mode = false; Codex then drops the configured priority tier (measured)',
    ],
    ["instructions = 123\n", "sets instructions to 123; Codex's loader reads string there"],
    [
      'profile = "p"\n[mcp_servers.docs]\ncommand = "docs-server"\n',
      "sets mcp_servers, a table of MCP servers",
    ],
    [
      'model_reasoning_effort = 1\n[mcp_servers.docs]\ncommand = "docs-server"\n',
      "sets mcp_servers, a table of MCP servers",
    ],
    [
      "project_root_markers = 1\nprojects = 1\n",
      "sets project_root_markers to 1; Codex's loader reads",
    ],
    ['profile = "p"\nservice_tier = 1\n', 'sets profile = "p"; Codex'],
    ['service_tier = 1\nprofile = "p"\n', 'sets profile = "p"; Codex'],
    [
      'instructions = "Be brief."\nmodel_reasoning_effort = 1\n',
      "sets instructions; Codex then takes the model's base instructions from it",
    ],
    [
      'model_reasoning_effort = 1\ninstructions = "Be brief."\n',
      "sets instructions; Codex then takes the model's base instructions from it",
    ],
    [
      "model_reasoning_effort = 1\ntools = 1\n",
      "sets tools to 1; Codex's loader reads a table there",
    ],
    [
      "tools = 1\nmodel_reasoning_effort = 1\n",
      "sets tools to 1; Codex's loader reads a table there",
    ],
    [
      'instructions = "Be brief."\nmodel_instructions_file = "/home/example/prompt.md"\n',
      "sets model_instructions_file; Codex then takes the model's base instructions from it",
    ],
    [
      'model_instructions_file = "/home/example/prompt.md"\ninstructions = "Be brief."\n',
      "sets model_instructions_file; Codex then takes the model's base instructions from it",
    ],
    // Two keys each refusing alone name the earlier in the table's order, in either TOML order.
    [
      'project_doc_fallback_filenames = ["README.md"]\nmodel_catalog_json = "models.json"\n',
      "sets model_catalog_json; Codex then takes the model's catalog entry from that file",
    ],
    [
      'model_catalog_json = "models.json"\nproject_doc_fallback_filenames = ["README.md"]\n',
      "sets model_catalog_json; Codex then takes the model's catalog entry from that file",
    ],
    [
      'model_auto_compact_token_limit_scope = "body_after_prefix"\nskills.catalog_layout = "descriptions"\n',
      'sets skills.catalog_layout = "descriptions"; Codex then renders the skills listing in that catalog layout',
    ],
    [
      'skills.catalog_layout = "descriptions"\nmodel_auto_compact_token_limit_scope = "body_after_prefix"\n',
      'sets skills.catalog_layout = "descriptions"; Codex then renders the skills listing in that catalog layout',
    ],
    [
      'model_reasoning_effort = "ultra"\nresponses_api_metadata.thread_id = "example"\n',
      "sets responses_api_metadata.thread_id, a key Codex reserves for the turn metadata it writes itself",
    ],
    [
      'responses_api_metadata.thread_id = "example"\nmodel_reasoning_effort = "ultra"\n',
      "sets responses_api_metadata.thread_id, a key Codex reserves for the turn metadata it writes itself",
    ],
    // A table's sub-keys off their shape name the first in the shape's declared order: `features` the inert
    // `fast_mode` first, `tools` its `web_search`.
    [
      "[features]\nfast_mode = 1\nreasoning_effort_override = 1\n",
      "sets features.fast_mode to 1; Codex's loader reads boolean there",
    ],
    [
      "[features]\nreasoning_effort_override = 1\nfast_mode = 1\n",
      "sets features.fast_mode to 1; Codex's loader reads boolean there",
    ],
    [
      "tools.update_plan.enabled = 1\ntools.web_search = 1\n",
      "sets tools.web_search to 1; Codex's loader reads a boolean or a table there",
    ],
    [
      "tools.web_search = 1\ntools.update_plan.enabled = 1\n",
      "sets tools.web_search to 1; Codex's loader reads a boolean or a table there",
    ],
    // A table's measured sub-keys follow the same declared order; the undeclared ones come after, as the file
    // spells them.
    [
      'skills.bundled.enabled = false\nskills.catalog_layout = "descriptions"\n',
      'sets skills.catalog_layout = "descriptions"; Codex then renders the skills listing in that catalog layout',
    ],
    [
      'skills.catalog_layout = "descriptions"\nskills.bundled.enabled = false\n',
      'sets skills.catalog_layout = "descriptions"; Codex then renders the skills listing in that catalog layout',
    ],
    [
      "tools.update_plan.enabled = true\ntools.experimental_request_user_input.enabled = false\n",
      "sets tools.experimental_request_user_input.enabled = false; Codex then withdraws request_user_input_async",
    ],
    [
      "tools.experimental_request_user_input.enabled = false\ntools.update_plan.enabled = true\n",
      "sets tools.experimental_request_user_input.enabled = false; Codex then withdraws request_user_input_async",
    ],
    [
      "features.web_search_request = true\nfeatures.code_mode.enabled = true\n",
      "sets features.web_search_request, a switch no fenced run measured, so use --live",
    ],
    [
      "features.code_mode.enabled = true\nfeatures.web_search_request = true\n",
      "sets features.code_mode, a switch no fenced run measured, so use --live",
    ],
    // Under a list of tables and a record of tables the element's and the value's declared order holds too, and
    // a required sub-key the table lacks ranks by its declared place, named as absent.
    [
      "skills.config = [{ name = 1, path = 1, enabled = true }]\n",
      "sets skills.config[0].path to 1; Codex's loader reads string there",
    ],
    [
      "skills.config = [{ path = 1, name = 1, enabled = true }]\n",
      "sets skills.config[0].path to 1; Codex's loader reads string there",
    ],
    [
      "marketplaces.local = { last_updated = 1, auto_update = 1 }\n",
      "sets marketplaces.local.auto_update to 1; Codex's loader reads boolean there",
    ],
    [
      "marketplaces.local = { auto_update = 1, last_updated = 1 }\n",
      "sets marketplaces.local.auto_update to 1; Codex's loader reads boolean there",
    ],
    [
      "skills.config = [{ name = 1 }]\n",
      "sets skills.config[0].name to 1; Codex's loader reads string there",
    ],
    [
      "tool_suggest.discoverables = [{ id = 1 }]\n",
      "sets tool_suggest.discoverables[0] without type, which Codex's loader requires there",
    ],
    [
      "tool_suggest.discoverables = [{}]\n",
      "sets tool_suggest.discoverables[0] without type, which Codex's loader requires there",
    ],
    // After every key: the compaction prompt file at the reader's end, then the settle's personality, then its tier.
    [
      'experimental_compact_prompt_file = "/home/example/missing-compact.md"\nmodel_catalog_json = "models.json"\n',
      "sets model_catalog_json; Codex then takes the model's catalog entry from that file",
    ],
    [
      'model_catalog_json = "models.json"\nexperimental_compact_prompt_file = "/home/example/missing-compact.md"\n',
      "sets model_catalog_json; Codex then takes the model's catalog entry from that file",
    ],
    [
      'experimental_compact_prompt_file = "/home/example/missing-compact.md"\nservice_tier = "fast"\n',
      'sets experimental_compact_prompt_file = "/home/example/missing-compact.md", which cannot be read',
    ],
    [
      'service_tier = "fast"\nexperimental_compact_prompt_file = "/home/example/missing-compact.md"\n',
      'sets experimental_compact_prompt_file = "/home/example/missing-compact.md", which cannot be read',
    ],
    [
      'personality = "none"\nservice_tier = "fast"\n',
      'sets personality = "none"; Codex strips the Personality section',
    ],
    [
      'service_tier = "fast"\npersonality = "none"\n',
      'sets personality = "none"; Codex strips the Personality section',
    ],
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

// From the source (`agents_md_paths` in `agents_md.rs`, `find_project_root` in `ext/skills/src/host_roots.rs`,
// `project_root_markers_from_config`): the project root is the nearest directory from the workspace up holding one
// of `project_root_markers` (`.git` where the key is absent), the AGENTS.md files from it down to the workspace
// are read, and an empty list walks no parent; the derive climbs the claim's own ancestors through the view, so
// the rule is pinned here on a workspace claimed at its own path below a parent repository.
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
