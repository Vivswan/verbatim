# Gaps

Per harness, what verbatim fills by rule, what the harness itself varies, what still differs between the derived request and the live one, and what no probe has measured. A harness serves a derived `request` only while its `open` list is empty; until then `request` points at `--live`.

Every row below is unmeasured until the first `verbatim prefetch` of that harness: the slots and unstable kinds are the rules the build will apply, written from each harness's documented behavior, and the build's own measurement replaces them.

Every row starts with its kind in backticks. The end-to-end job matches these kinds against the `gaps` field of the profile it builds, and a kind the profile reports with no row here fails that job.

| List       | Holds                                                                                                                                                                      |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| slots      | values the harness's prompt carries that verbatim fills by a declared rule; a slot the prompt does not carry is found empty by the probe and listed as such in the profile |
| unstable   | the harness's own run-to-run variation, what differs between the two runs of one build (the README says how a build runs), listed and never counted as a difference        |
| open       | a remainder between the derived and the live request after the slots and the unstable spans; derived is off while this list is non-empty                                   |
| unverified | what no probe has measured for this harness; nothing here is assumed to hold                                                                                               |

## claude-code

### slots

- `cwd` the working directory the session claims
- `date` today's date
- `model` the model id
- `os` the operating system line
- `shell` the shell the harness reports
- `git` whether the workspace is a git repository, and its branch
- `home` paths under the harness's config directory
- `token-budget` the context budget the harness states

### unstable

- `uuid` record ids
- `timestamp` record timestamps
- `session-id` the session id

### open

Nothing measured yet.

### unverified

- `probe` the probe suite has not run against this harness; every slot above is a declared rule, not a measurement
- `injected-blocks` the blocks the harness adds on its own (file-changed notices, token reminders, environment, date) are reproduced by rule only where the probe diff proves it
- `compaction` forcing compaction through the auto-compact window and a reported usage is plausible and unmeasured

## codex

Settled by running codex-cli 0.179.0 in a private `CODEX_HOME` against the recorder inside the network fence (`unshare --user --map-root-user --net`, loopback raised). No vendor page documents these; the CLI reference and the configuration reference establish the commands and keys, and the probe, then the profile build against the installed binary, is the evidence for how this version behaves:

- `index` `exec resume <id>` reads the rollout file alone: a home holding only the file resumed, and a file stripped to its `session_meta`, `turn_context`, and `response_item` lines resumed too; an id with no file fails with "no rollout found for thread id"
- `compaction` auto-compaction fires at the start of the next resumed turn once the last reported `total_tokens` passed `model_auto_compact_token_limit` in config.toml: a run with the key set and a total over it compacted, the same thread resumed without the key did not, and it never fires inside the turn that crossed the limit
- `compaction-record` the record is one `compacted` line holding `message`, `replacement_history`, `replacement_history_metadata`, the window ids, and `latest_token_usage_record`; the compaction request carries the prompt as a user item with `tools: []` and `parallel_tool_calls: false`
- `resume` `exec resume` ran in the process's working directory: `-C <dir>` was accepted before `resume` and rejected after it, and the launcher passes no `-C`, running the binary in the workspace instead; the base developer item is sent with a name-based id Codex derives per thread, not the stored one; the headless flags are accepted both before `resume` (the documented place) and after it, and the launcher puts them before
- `config` `preferred_auth_method` is ignored at this version with a warning; `--ignore-user-config` would skip the config.toml in the temp home, so it is not passed; a `CODEX_HOME` under the system temp directory draws a warning about PATH aliases and nothing else
- `seed` a rollout holding one `session_meta` line without `base_instructions` starts a thread under the id in it on `exec resume`, Codex supplying its own prompt; the same line with a hand-written `base_instructions` is refused ("failed to read session metadata"), and a three-field line (`id`, `timestamp`, `cwd`) is refused too; a thread started this way records no base developer item in its rollout
- `base-instructions` the base developer step is the one source of the base instructions on write and in the derived request; `session_meta.base_instructions` and `agent.system_instructions` mirror it on read, and a document where the step and the mirror differ is refused by name
- `records` the line kinds at this version are `session_meta`, `turn_context`, `world_state`, `response_item` (with a `metadata` key), `event_msg`, `token_usage_record`, and `compacted`; the Responses request carries no `instructions`, the base instructions being the first developer item in `input`

### slots

- `cwd` the working directory in the session's metadata, each turn context, the AGENTS.md heading, and the environment context
- `date` today's date in the environment context
- `model` the model id in each turn context, each usage record, and the request
- `shell` the shell the environment context names
- `home` the skill roots under the harness's home and the workspace
- `timezone` the IANA zone the environment context names

### unstable

- `uuid` thread, turn, window, and item ids
- `timestamp` line timestamps and the `create_time` of each item's passthrough
- `session-id` the thread id, also the cache key and the ids in `client_metadata`
- `installation-id` the id Codex writes into its home on first run and sends in `client_metadata`

### open

- `resume-delta` what Codex re-injects at the next turn when the world differs from the rollout's last `world_state`: with the lines present and only the home moved, one developer item with the skills block; with no such lines, a developer item (skills, permissions, a skills update) and a user item (AGENTS.md, environment context)
- `base-parts` a base instructions step that carries any part past the base text has no derived request: Codex rebuilds the base item on every turn, and what it sends for the other parts is unverified, so the derivation refuses by name while `to` writes the item as the trajectory has it
- `resume-placement` until that delta is derived, the derivation refuses a placement or a day other than the recorded one, and a trajectory without a stored environment context (one `to` wrote from elsewhere); `to` rewrites the cwd in `session_meta` and each `turn_context` only, the stored blocks and `world_state` keeping their text
- `arguments-text` a call whose arguments the model wrote as something other than a JSON object has no neutral form; `to` carries the text verbatim and the derivation refuses by the call id
- `responses-apart` the store tells two responses apart only by the usage record or tool output between them, so `to` refuses an agent step without metrics or output that another agent step follows, rather than write a file that reads back as one step
- `compaction-usage` a compaction response's own tokens have no record line of their own; Codex's thread totals count them, and `to` writes every record's totals as the sum of the records before it, so a thread total Codex counted past that sum is not reproduced
- `compaction-content` a `compacted` line holds the summary message and the replacement history only, so an ATIF compaction step's own content and actions are not written
- `atif-fields` the rollout has no field for these, so `to` writes none of them (the differential in write.test.ts holds this list to the ATIF schema both ways):
  - on a step: `event_ids`, `original_trajectory_id`, `original_trajectory_reason`, `agent_name`, `citations`, `error`, `stop_reason`, `modified_fields`, `extensions` (another vendor's)
  - on an action: `event_ids`, `type`, `parent_action_id`, `executor`, `environment_name`, `task_id`, `task_detached`, `errored` (read back only as a non-zero exit code in the output text), `error`, `uri`, `approval`, `canonical`, `model`, `metrics`, `modified_fields`, `extensions`
  - on metrics: `cost_usd`, `cost_source`, `retry_count`, `time_to_first_token_ms`, `duration_ms`, `prompt_token_ids`, `completion_token_ids`, `logprobs`, `granular`, `extensions`; and metrics on a step that is no agent step, since the usage record is the only line that holds them
  - on a compaction: `trigger`, `boundary`, `event_id_start`, `event_id_end`, `step_id_start`, `step_id_end`, `tokens_before`, `tokens_after`, `compaction_trajectory_id`, `extensions`, and the step's own content, actions, and metrics; a compaction without a summary writes an empty one
  - on a trajectory: `parent_reason`, `parent_event_id`, `parent_action_id`, `parent_step_id`, `parent_steps_excluded`, `ancestor_trajectory_ids`, `child_trajectory_ids`, `trajectory_depth`, `version`, `title`, `principal`, `status`, `error`, `end_time` (read back as the last line's time), `environments`, `first_step_id`, `final_metrics`, `tags`, `notes`, `modified_fields`, `extensions`
  - on the agent: `version` (read back as the binary's), `role`, `identifier`, `skills`, `mcp_servers`, `subagents`, `tools`, `modified_fields`, `extensions`; a model on a step without metrics, since the usage record is the only line that names it
  - a custom tool call's arguments past `input` (one without an `input` writes an empty one); the identities past the first of the items a person's or the harness's step was read from, since such a step is one message item
  - refused by name, on a trajectory: `parent_trajectory_id` (it is then no root to write)
  - refused by name, on a step's model: `provider`, `version`, `reasoning_effort`, `reasoning_budget`, `context_window_tokens`, `supported_modalities`, `parameters`, `identifier`, `extensions` (a usage record names a model, nothing more)
  - refused by name, on the agent's model: `version`, `reasoning_effort`, `reasoning_budget`, `context_window_tokens`, `supported_modalities`, `parameters`, `identifier`, `extensions` (the name reaches the turn contexts and the provider `session_meta.model_provider`, nothing more)
  - refused by name, edits: an action part that names no action of its step; actions on a step that is neither the model's nor a compaction (only a response holds a call item); a kept usage record whose step deleted its model name or response id, which the rollout requires
- `compaction-turn` `compact` is one more resumed turn with a fixed text, since compaction fires only at the start of a turn; the app server's `thread/compact/start` exists at this version and is unused
- `line-times` a line carries one timestamp, so `to` gives a call its action's start, an output its action's end, and the step's start and end to its first and last lines otherwise; a step's envelope time on a line an action's own time names, and the end of a one-line step, are not stored
- `block-by-text` the store marks no harness block; one rule tells a block from a person's text (never the model's output, never a line with a retained source, else by the block's opening text), the reader on a line and the writer and the derivation on a step's parts, so a block edited past its opening reads back as the person's on both sides

### unverified

- `probe` the probe suite has not run under the sandbox; the slots above are what the injected blocks carried, not a measurement over two runs
- `reasoning` the stored reasoning item is read in the Responses API's shape (`summary`, `content`, `encrypted_content`); the recorder emits none, so no rollout with one has come from the binary
- `custom-tool` `custom_tool_call` items appear only with a model the binary knows; the fenced probe's fallback metadata offered `exec_command`, `write_stdin`, `view_image`, `list_agent_models`, and three namespace tools, no `apply_patch`
- `additional-tools` the `additional_tools` item is read whole; its shape has not been seen
- `numbering` the sampling rules the writer applies to fresh items (a response samples through the item before it, a person's item through the end of the last response), the usage record a `compacted` line's `latest_token_usage_record` names (the record before it, or the compaction response's own), and `root_turn_id` equal to `turn_id` on every record the writer makes follow the hand-authored fixtures until the live build's rollouts settle them
- `compaction-retention` which items Codex keeps across a compaction (read here as every user-role item and every all-block developer item past the base, of the context before it, so a second compaction carries forward what the first did and the first's summary) follows the hand-authored fixture, which has one compaction
- `model-provider` whether a resume accepts a `session_meta` without `model_provider`, which `to` writes for a trajectory whose agent names no provider
- `metadata` whether a resume accepts the `history_sequence` and `sampled_through_sequence` the writer synthesizes for a fresh item, and items without a passthrough
- `image` `view_image` on the probe's SVG; the binary returned an `input_image` data URL for a PNG
- `subagent` `multi_agent_v1` threads as sibling trajectories
- `git` the environment context inside a git repository
- `token-budget` no budget line appears in any block at this version; `model_context_window` rides only in events
- `tarball` the platform package's registry URL (`@openai/codex/-/codex-<version>-<os>-<arch>.tgz`) and its gzip framing are what one download of 0.179.0 showed; tar's extract detects the compression itself
- `fetch` the npm platform package is verified for linux-x64 (`package/vendor/x86_64-unknown-linux-musl/bin/codex`); the other platforms follow the package's convention
- `web-search` `web_search = "disabled"` in config.toml stands in for `-c web_search=disabled`

## opencode

Measured against OpenCode 2.6.7, the version the vendor's install script put down on 2026-12-27 (it installs the latest `@opencode/cli-<target>` npm package; `--version` pins).

The store is `~/.local/share/opencode/opencode.db` in WAL mode: `session_v2`, `session_message` (`type` in `user`, `assistant`, `compaction`, `idle`; `seq` from `event_sequence`), `session_part` (`text` and `tool` parts, the tool's call and result in one row), plus `project`.

The request is Anthropic Messages at `/v1/messages?beta=true`: four system blocks, the first and last cache-marked, the last tool cache-marked, and the last content block of the last message cache-marked.

### slots

- `cwd` the working directory and workspace root in the environment block, and the workspace instruction file's path
- `date` the `Today's date:` line, in `Date.toDateString()` form
- `model` the model block's name and id
- `os` the `Platform:` line
- `home` the memory file's path under the config directory
- `git` the `Is directory a git repo:` line

### unstable

- `message-id` message and part ids
- `timestamp` the time fields of a message, a part, and the session row
- `session-id` the session id
- `project-id` the project id, a digest of the directory by a scheme of the harness's own; the writer mints its own and the harness adds a second project row for the directory on resume, which the session's resume does not depend on

### open

Nothing measured yet: the probe suite has not run through the profile build.

### unverified

- `probe` the probe suite has not run through the profile build; the rules above were written from a probe driven by hand against the recorder
- `reasoning` no probe produced a reasoning part; its row shape and its rendering are unverified
- `subagent` no probe ran the subagent tool; a child session reads as a sibling trajectory with its parent, the link to the calling action is unverified
- `skills` the workspace `.opencode/skill` directory was probed and the harness watched three more: `skills` in the workspace, `skill` and `skills` under the config directory; the vendor's skills page documents only the plural ones plus `.claude/skills` and `.agents/skills`, which are unprobed
- `skill-precedence` the vendor's skills page ranks sources by family, a later one replacing an earlier skill of the same id: built-in, `.claude/skills`, `.agents/skills`, the config directory's `skills`, the project's `.opencode/skills`, then config entries; this plug-in scans the config directory's `skill` and `skills` and then the workspace's `skill` and `skills`, in that order, and the rank of a singular directory against its plural is unmeasured
- `totals` the session row's token columns equalled the assistant messages' sums in the probe; whether a compaction call's tokens count toward them is unmeasured, and the writer sums agent steps only
- `instructions` the two instruction files probed are the config directory's AGENTS.md and the workspace's AGENTS.md; CLAUDE.md and the `instructions` config key are watched by the harness and unprobed
- `title` the harness updates a resumed session's title when `--title` is passed; the launch passes it only when the session is new, and a resumed session's title is unmeasured
- `fetch` the npm tarball route is the installer's own and is unexercised by a test
- `checkpoint` the post-compaction request was seen with exactly the kept user turn in its recent context; a compaction that keeps anything else is refused by the derivation until measured
- `docs` the `run` flags other than `--standalone`, the `OPENCODE_CONFIG` variable, and the title, summary, and compaction agent pins are measured against the binary; the vendor's CLI, config, and providers pages (read 2026-12-27) document the background service, `--standalone`, `providers` with `settings.baseURL`, `agents`, `model`, `update`, `compaction`, and `instructions` but not those
- `routes` the server page documents the compact route, the experimental wait route, and `location[directory]` as a query most routes take; its effect on those two, the password `serve` prints, and the basic-auth user `opencode` are measured, not documented
- `attachments` only image attachments were probed; the writer and the derivation refuse any other media part by name
- `pending` a call with neither output nor error is stored with status `pending` and no content, the writer's choice for an unanswered call until the live build shows what the harness writes
- `errored-flag` an action marked `errored` without error details, or carrying details with `errored: false`, is refused by name: the store holds a failed call only with its error, and invents none
- `result-kinds` a call's result is stored as text items only; a result part of any other kind, on an answered or a failed call, is refused by name, and a stored result item of another kind is refused on read
- `unnamed-action` an action the step's content never names is refused with `action <id> has no part in the step's content; the store places a call by its part, so an unnamed call has no position`; a round trip would otherwise hand back a marker the user never wrote
- `listing-escaping` skill names and descriptions enter the listing as the probe showed them, unescaped; a name with XML characters is unmeasured
- `slot-format` the harness prints the date as `Sun Dec 27 2026` and the git line as `no`, where the shared slot rules render `YYYY-MM-DD` and `false`; until a rule renders per harness, the build will not mark those two slots in this prompt
- `checkpoint-text` the checkpoint block's framing text and its `[User]:` line are the probe's capture; the live profile build measures them again
- `archive` the install tarball's `package/bin/opencode` layout was seen for linux-x64 only
- `error-output` a failed call that also produced text is derived with that text inside the error JSON's `content` array, the key the probe's error framing carried empty; no live request showed a failed call with text, and the live build settles the shape

### settled

- `install` the vendor's script installs the latest line without a pin (2.6.7 on 2026-12-27), from `@opencode/cli-<os>-<arch>` on the npm registry; `--version` pins
- `resume` `opencode run --session <id>` creates the session when the id is new and continues it when it exists; a store the writer built from the profile's schema exemplar resumed with its history in the request, an image attachment and a compaction checkpoint included
- `seed` the harness starts offline: its model catalog fetch fails and the bundled catalog serves; the fenced run's five requests equalled the unfenced run's byte for byte after ids and paths
- `quiet` `--title=<text>` skips the title call (five requests with it, seven without: the title call and its retry); `update: "disable"` and `share: "disabled"` in the config; `--standalone` keeps the harness from starting its background service, which otherwise outlives the run
- `compaction` the model's `limit.context` in the provider config is the threshold: an answer reporting 19500 input tokens against a 20000 limit triggered it and 2000 did not; a summary off the harness's template fails the compaction
- `compaction-timing` the compaction after an overflowing final answer starts after the session goes idle, and `run` exits on idle, so the reliable trigger is the next turn's first call
- `compaction-route` `POST /api/session/{id}/compact` on `opencode serve` compacts headless and `POST /api/experimental/session/{id}/wait` returns when it is done, both called with the workspace as the `location[directory]` query and basic auth with the password `serve` prints
- `store` the writer needs `project`, `session_v2`, `session_message`, `session_part`, and `event_sequence`; the harness creates `instruction_state` and its blobs itself on resume

## antigravity

Measured by hand-driven runs of agy 1.6.4 inside the `unshare` fence against the recorder, through agy's gateway mode (`AGY_LLM_GATEWAY_*`, Chat Completions) with no account; each line is one observation and the control that would have shown it false.

- `home`: `HOME` alone moves the store to `<home>/.gemini/antigravity-cli`. Control: the fenced temp home held the conversation, and the real home was never read.
- `resume`: `agy --conversation <id> -p` continues a conversation inside the fence with nothing but the gateway reachable. Control: with loopback down the gateway call failed with "network is unreachable" and the run ended in ERROR_MESSAGE steps, so an attempt to leave the fence is loud.
- `writer`: a conversation verbatim wrote resumes the same way, and the captured request's messages are byte-equal to agy's own resume of the conversation it wrote itself, the local-time slot aside. Control: the same comparison against a run whose first user step lacked agy's configuration snapshot differed in one block, the settings change, so the comparison does see a missing field.
- `quiet`: the environment sets `AGY_CLI_DISABLE_AUTO_UPDATE=true` (https://antigravity.google/docs/cli/troubleshooting/), and agy writes `telemetry_force_disabled` into a fresh home itself with no account. Control: a run without the variable showed the updater attempting and failing inside the fence (`updater/update_status.json`).
- `fetch`: the vendor's install script pins no version; it installs whatever `manifests/<os>_<arch>.json` names, so `fetch` refuses any other version by name. Control: the script's own text, read in full.
- `build`: the profile build of 1.6.4 on 2026-12-27 fetched the binary (the manifest named 1.6.4 and its sha512 held), ran both probe suites twice inside the `unshare` fence, attempted to write each fidelity-suite member through the writer, which refused each, and stored the profile with `derived_exact` false; the remainder is under open. Control: a build before the module recorded a refused write stopped at `trajectory.status` and wrote nothing.
- `compaction`: `agy --conversation <id> -p "/compact"` compacts headless, as https://antigravity.google/docs/commands/compact/ documents: the request carries the history, the `/compact` turn, the notice, and agy's summary instruction; the store gains a CHECKPOINT step; the next turn opens with a `<CONTEXT_SUMMARY>` block instead of the history. Control: the recorder captured the compaction request inside the fence and the checkpoint decoded from the database; a plain turn produced neither.
- `store`: the store is read through the `.proto` closure the agy-reader project recovered from the 1.6.4 release binary, compiled into `src/harnesses/antigravity/session/descriptor.json` by `scripts/build_antigravity_descriptor.ts` at a pinned upstream commit; the transcript mirror under `brain/<id>/.system_generated/logs/` is the cross-check, never the source. Control: every field the mirror prints agreed with the decoded database on the probe's conversations.

### slots

- `cwd` the workspace path in the `Active Workspaces` line, the rule file paths, and the workspace skill paths of the system prompt
- `home` the home path in the `App Data Directory` line and the built-in skill paths of the system prompt
- `model` the gateway model id in the request body's `model` field; the first turn's `<USER_SETTINGS_CHANGE>` block was in no measured body, so the derive writes it by the hand-driven rule
- `os` the platform name in the `OS version` line of the prompt's user information and in the `run_command` tool's description
- `shell` the login shell's name in the `run_command` tool's description, beside the platform
- `git` no git state: the build marked the word `false` in two tool descriptions (`Leave false (the default)`), so a workspace holding `.git` would fill `true` there and open a `tools` gap, and a plug-in has no way to decline a slot
- `date` found in no measured field: the day stands only inside the wall-clock stamps, which the finder does not split; the derive fills the day at midnight (`messages` under open)

### unstable

- `unstable` the conversation id, spelled twice in the system prompt (the `Conversation ID` line and the artifact directory path), is the one span the two builds disagreed on; the derive writes the id the session is written under in its place (`conversation-id`); the time stamps in the messages are no span the build marks (`messages` under open)

### open

- `messages` after the rules, every captured turn differs from the derived one in its time stamps alone: the new turn's `The current local time is:` line and, on a resumed turn, the restart notice's `timestamp=`, both the wall clock, where the derive fills the date slot at midnight; the comparison honors unstable spans in the system blocks alone, so the derived request stays off
- `writer` the build's write of each fidelity-suite member refuses, as the profile notes per member: fresh, long, after-compaction, and with-image at `trajectory.status`, with-subagent as a second trajectory; every path behind those first refusals is under `suite`
- `suite` the refusals behind `writer`, peeled in turn per member: fresh, long, after-compaction, with-image, and with-subagent (once its second trajectory is gone) refuse `trajectory.status`, `trajectory.agent.model`, and a `stop_reason` outside agy's enum (`completed`, `tool_use`); long and after-compaction an error code that is no decimal (`ENOENT`); after-compaction a compaction's `trigger`, `boundary`, `tokens_before`, and text; with-image an image output part; with-subagent an action's `canonical`; pending `atif-fields`

### unverified

- `wrapping` the build reads the first user text as a block of its own and found none: agy wraps it in `<USER_REQUEST>` with the time and the settings change, so the profile's first-turn wrapping is empty and the derive writes the turn by its own rule
- `compaction` the other-placement suite has no compact step, so its compaction request is unmeasured; the fresh suite's is the measured one (the `compaction` observation above)
- `conversation-id` the writer names a conversation by the document's session id, else its trajectory id, whichever is a UUID, and the derive writes that id where the prompt names the conversation; a document with neither gets a minted id, so its prompt's id lines differ from the live ones
- `compaction-opening` the compaction request opens with the compaction body's first message (`Continue` on 1.6.4) in place of the first history message, measured on a history that opens with a user turn; a history opening with a context summary is unmeasured, and the derive keeps its summary in place
- `model-switch` a trajectory whose agent names no model asks for the last model a step names, the rule every reader shares, in the request and in the first turn's settings-change block; what agy prints there for a conversation that switched models is unmeasured
- `resume-start` agy refuses to resume an id it never saw ("conversation not found"), so a session the home lacks is written empty under that id and agy starts it on the first turn, which carries no restart notice (measured); that the request then equals a plain `agy -p` run's is unmeasured
- `thinking-replay` how a stored thinking text goes back through the gateway is unmeasured; the derived request omits it
- `error-replay` whether an ERROR_MESSAGE step is replayed in later requests is unmeasured; the derived request omits it
- `rule-files` a workspace AGENTS.md and, in the other suite, a GEMINI.md were each read into the rules block; the order with both present and ancestor directories are unmeasured, and the derive lists GEMINI.md before AGENTS.md
- `skills` the skills list is rebuilt from `.agents/skills/*/SKILL.md` in the workspace, sorted by name among the built-in ones, as both suites showed with one workspace skill each; two or more are unmeasured
- `memory` agy keeps no memory file kind, so the suite has no memory step
- `atif-fields` the store has a home only for the fields the reader exposes, listed under `atif-kept`; the writer refuses any other ATIF field by its path, and drops extensions outside the verbatim namespace, document-level extensions, and blobs without a word, pending one policy for every plug-in
- `atif-kept` a trajectory's agent name and version, start time, and environment cwd; a step's source, times, content, actions, model name, five token counts, response id, error code and message, stop reason, and compaction summary; an action's id, name, arguments, text output, errored flag, error, and times; a part's text, reasoning text and signature, and action marker
- `compaction-fields` agy's checkpoint holds the summary and nothing else a compaction may say (trigger, boundary, token counts); the `/compact` user step before it is the trigger, and the writer refuses any other compaction field by its path
- `context-summary` the `<CONTEXT_SUMMARY>` block after a compaction lists the user requests before it, the `/compact` turn included, as agy's checkpoint captures them; whether agy caps that list, and what it sends when a conversation holds more than one checkpoint, is unmeasured
- `rule-locations` only a workspace `AGENTS.md` and `GEMINI.md` are read; the other locations agy documents are not: `.agents/AGENTS.md`, `.agents/GEMINI.md`, `.agents/rules/*.md`, `.agents/rules.json`, `.agents/skills.json`, the legacy `.agent/` tree, `~/.gemini/GEMINI.md`, `~/.gemini/AGENTS.md`, `~/.gemini/config/AGENTS.md`, `~/.gemini/config/GEMINI.md`, `~/.gemini/config/rules`, `~/.gemini/config/skills`, `~/.agents/skills`, and plugins
- `model-name` the store keeps agy's placeholder for the gateway model (`MODEL_PLACEHOLDER_M341`), not the gateway name; the ATIF step's model name is that placeholder, and the mirror carries the gateway name; a model name outside agy's enum is written to the step's `model_info.model_name`, which agy's own steps do not carry, and whether agy replays such a step is unmeasured
- `subagents` a subagent's conversation is its own database; it is not read as a sibling trajectory
- `headless-listing` since 1.6.4 a conversation created with `-p` shows in `/resume` and the Agent View (showHeadlessSessions is on by default) but stays out of `@conversation:` autocomplete, `session/list` under `agy acp`, and search until resumed interactively, per the CLI changelog; `locate` reads the directory and is unaffected
- `changed-steps` a step unchanged since the reader produced it (times by instant, extensions aside) is written from the record it retained, so agy's own fields (render info, retry info, the error effect, the configuration snapshot) survive; a step changed in ATIF is rendered from the ATIF and the profile's blanked exemplar, and those fields are dropped for that step
- `read-back` before anything is written the whole conversation is decoded back and read as the reader would read it, and the first field that is not the document as given (extensions aside, times by instant to every digit) refuses by path: an empty text the wire drops, an enum's zero name, a fraction digit or leap second the store cannot keep, a result a neighbouring step would claim
- `header-fields` the trajectory row, metadata, and side tables come from the record while the header's own fields are unchanged since read (the agent and the environments are the writer's and do not count), with only the ids, the first workspace URI, and the start rewritten; a changed header renders from the exemplar, and its further workspace URIs, source, and side tables are gone
- `part-boundaries` agy keeps one response text, one thinking text, and one signature per model step, in the reader's order (reasoning, text, action markers), one message per system step, one result text per action, and the user's text parts as items; the read-back refuses a changed step that has more, or has them out of that order, by the first part's path
- `empty-lists` the reader gives no key where the store holds nothing, so a changed step's `content: []`, `actions: []`, or an action's `output: []` refuses by that path; the same with no key reads back as given
- `zero-counts` agy's wire drops a zero token count and a zero error code, keeps an error code in 32 bits, and keeps a count as a decimal a JSON number past the safe integers cannot spell; the writer refuses a rendered step whose metrics carry a 0 or a count past 2^53, or whose error code is 0 or above 4294967295, naming the path
- `parallel-results` the results of parallel calls are read by id and written back in the order the store held them; which order agy sends them in when they were stored out of call order is unmeasured
- `side-tables` gen_metadata, executor_metadata, parent_references, and battle_mode_infos ride on the trajectory's record as read and are written back whole; agy decodes them on resume (a row that is not its protobuf makes it report the conversation as not found), so only rows read from agy's own store are ever written, and a trajectory from elsewhere writes them empty, which the fenced start of a fresh id shows agy accepts
- `media` agy's store carries images through its own media store, which no probe has exercised; a document's blobs are not written
