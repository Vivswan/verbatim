# Gaps

Per harness, what verbatim fills by rule, what the harness itself varies, what still differs between the derived request and the live one, and what no probe has measured. A harness serves a derived `request` only while its `open` list is empty; until then `request` points at `--live`.

Until the first `verbatim prefetch` of a harness, its rows are rules written from documented behavior or from a plug-in's own fenced probe, as each section says; the build's own measurement replaces them.

Every row starts with its kind in backticks. The end-to-end job matches these kinds against the `gaps` field of the profile it builds, and a kind the profile reports with no row here fails that job.

| List       | Holds                                                                                                                                                                      |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| slots      | values the harness's prompt carries that verbatim fills by a declared rule; a slot the prompt does not carry is found empty by the probe and listed as such in the profile |
| unstable   | the harness's own run-to-run variation, what differs between the two runs of one build (the README says how a build runs), listed and never counted as a difference        |
| open       | a remainder between the derived and the live request after the slots and the unstable spans; derived is off while this list is non-empty                                   |
| unverified | what no probe has measured for this harness; nothing here is assumed to hold                                                                                               |

## claude-code

Measured on 2.1.353 with the plug-in's own fenced probe (`unshare --user --map-current-user --keep-caps --net`, loopback raised, the recorder in the model's place); the profile build has not run yet, so the slots and unstable kinds below are what that probe showed and the build's own two-run measurement replaces them.

### slots

- `cwd` the working directory: the environment block's primary working directory and the instruction-file paths
- `date` the date block of the system turn
- `model` the model block of the system turn and the response's `model`
- `os` the environment block's Platform line, node's platform name; the OS Version line, the kernel name and release, is cloned from the probe (see `os-version-line` under unverified)
- `shell` the environment block's Shell line
- `git` the environment block's "Is a git repository" line
- `home` the auto-memory file's path under the config directory
- `token-budget` not carried at 2.1.353: the probe's requests state no context budget
- `timezone` not carried at 2.1.353: the probe's requests state the local calendar date and no zone name; the slot is filled with the IANA zone name the runtime resolves, which no span takes until the live build marks one

### unstable

- `uuid` record ids
- `timestamp` record timestamps
- `session-id` the session id, in every row and in `metadata.user_id`
- `device-id` the `device_id` in `metadata.user_id`, generated per config directory at first start; the derive reads it from the config file's `userID`: inside a config directory `CLAUDE_CONFIG_DIR` names, else `.claude.json` beside the default config directory under `HOME`, both measured on 2.1.353 and documented by no page
- `message-id` the response ids the recorder assigns, stored on every assistant row
- `request-id` the `api-request` ids and digests

### open

- `dangling-user-turn` a written session that ends in a user turn without a response: the harness's resume closed it with a response of its own (model `<synthetic>`, text "No response requested.") before the new turn, which the composition does not add
- `adjacent-user-rows` two user rows in a row (a compaction summary and the turn after it) went to the model as one user message with two text blocks, the summary with a trailing newline; the composition keeps them as two messages
- `compaction-tail` the compaction request omits the messages it preserves verbatim after the summary: the manual compaction in the probe left out the last response, the automatic one kept it; the derived compaction request appends the prompt to the whole conversation
- `listings` the deferred-tool and agent listings of the system turn are cloned from the probe; a placement with its own agents under .claude/agents, or a home with plugins, differs (the skill listing is computed from the placement's SKILL.md files, the bundled entries cloned)

### unverified

- `subagent-write` whether the harness's resume reads a sidechain verbatim wrote is unmeasured; the probe showed only the harness's own `subagents/agent-<id>.jsonl` with its `.meta.json`
- `multi-result-row` a user row carrying two tool results was not seen: the harness wrote one row per result, and the reader refuses a row with more
- `store-serialization` the rows' key order and the string-or-blocks form of a message's content are reproduced as the probe showed them; a row shape the probe did not exercise (a user message with an image, a redacted thinking block) is carried whole but its exact bytes are unverified
- `platform-packages` the npm platform package was checked for linux-x64 only; the other seven suffixes are taken from the wrapper package's optional dependencies
- `after-compaction-order` the request after a compaction is composed as the probe showed it: the summary with the reminders written around it, its system turn, then the rows the boundary names as preserved and the turn the harness had not answered, then what follows; one automatic compaction is the evidence until the live profile build diffs the suite
- `is-sandbox` `IS_SANDBOX=1` is set as the facts list it; the environment reference does not document it, and the probe ran the same with it
- `small-fast-model` `ANTHROPIC_SMALL_FAST_MODEL` is not set: the 2.1.353 binary names only `ANTHROPIC_SMALL_FAST_MODEL_AWS_REGION`, and the environment reference lists the variable as replaced by `ANTHROPIC_DEFAULT_HAIKU_MODEL`, which is set
- `skill-frontmatter` a skill without a description is listed by the first non-empty line of its body, and one with malformed frontmatter with no fields and no description even when its body has a line, as the skills page reads; neither was in the probe
- `skill-when-to-use` `when_to_use` is appended to the description in the listing, as the skills page says; the separator the harness puts between them is not stated, and one space is written
- `skill-listing-text` the combined description is cut at 1,536 characters and its angle brackets shown as entities, as the skills page says, the cut taken before the escaping since the page does not order the two; the characters the harness drops from a skill name and how a skill reached through more than one folder is listed once are not stated
- `foreign-system-step` a system step from another harness with text and no compaction is written as a user row marked meta, the store's shape for context that is not a request; what the harness sends for it on resume is unmeasured
- `skill-paths` a skill with `paths:` in its frontmatter activates only for matching files, as the skills page says; whether its entry stays in the listing is not stated there, and the listing keeps it
- `skill-order` several skills in one folder listed in folder-name order, which in the probe was also their creation order; a skill whose description is a multi-line block is listed as the frontmatter gives it
- `os-version-line` the environment block's OS Version line is the probe machine's kernel name and release, cloned as it is; the live build's two runs on one machine do not vary it, so a request derived on another machine carries the probe's line until the live diff says what the harness prints there
- `store-fields` the store facts the writer relies on come from the probe and no page: one assistant row per response block with `apiBlockIndex`, the rows of one response sharing `message.id`, `toolInputStreamMs` on a call's row, `sourceToolAssistantUUID` on a result row naming the row of its call, and a `call-started` row with `toolUseId`, `promptUuid`, and `lastRowUuid`
- `memory-limit` the memory reminder quotes the first 200 lines or 25 KB of the memory file, whichever comes first, as the memory page says; where a cut falls inside a line is not stated, and that line is dropped whole
- `instruction-comments` block-level HTML comments are left out of the instruction reminder and comments inside code fences kept, as the memory page says; a comment opens where a line starts with `<!--`, closes wherever `-->` falls, and the text after the closer is kept, which the page does not decide
- `summary-row-form` a compaction summary row whose content is a text block rather than a string is read as a system step of its own, not folded onto its boundary; the probe wrote a string
- `locate-before-first-turn` a session asked for before the harness wrote it has a path directly under projects/, since its folder is the workspace's and the locator is not told the workspace; the path does not exist, which is what the probe runner reads

A session read from one workspace and written for another gets the target workspace as the `cwd` of every row and its folder under projects/, since `--workspace` is the cwd the session claims; the same workspace writes the rows byte for byte.

Settled by the probe, each with its control:

- `--permission-prompts none` is accepted at 2.1.353; `--permission-prompts bogus` is refused naming `host, none`
- `CLAUDE_CODE_AUTO_COMPACT_WINDOW=100000` with a reported input usage of 99500 on the turn before starts the next turn with a `compact_boundary` of trigger `auto`; without the variable, the same usage starts no compaction
- `/compact` through `claude -p --resume` writes a boundary of trigger `manual`
- with `HOME` and `CLAUDE_CONFIG_DIR` apart (2.1.353, the `unshare` fence, the recorder as the model), the skill listing, the memory reminder, and the `device_id` with its `.claude.json` all came from the config directory. Control: a skill and a memory file under the OS home's `.claude` were not read, and the same files under the config directory were
- with the variable unset (the same binary and fence), the binary read the skills and the memory file under `<HOME>/.claude`, wrote the session there, and kept `.claude.json` beside it under `HOME`, its `userID` the request's `device_id`. Control: no `.claude.json` appeared inside `<HOME>/.claude`; the launcher sets the variable only off that layout
- the prompt follows `--`: under a scratch config directory with no network, `claude -p --output-format json -- -v` took `-v` as the prompt (exit 1, a JSON result with `terminal_reason` `api_error` and no version line), where `claude -p --output-format json -v` printed `2.1.353 (Claude Code)` and exited 0; `turnArgs` puts `--` before every prompt
- `claude -p --resume` accepts a session verbatim wrote from another harness's trajectory, chain rows only: it answered the new turn, opened the session with the instruction and attribution reminders and the system turn as for a fresh one, dropped the turns before the synthesized compaction boundary, and appended its own rows after the written ones
- a workspace whose converted name passes 200 characters gets a projects/ folder named by the first 200 characters, a dash, and the Java-style 32-bit hash of the full path in base 36: three paths of 210, 235, and 250 converted characters matched, and sha256, sha1, md5, fnv1a, djb2, and cyrb53 over the path or the slug did not

## codex

Measured by the profile build of codex-cli 0.179.0: the binary from the npm platform package, run inside the `unshare` fence against the recorder, the two probe suites twice and the writer suite once, then `request --check` over `from` of the probe's own rollouts. No vendor page documents these; where a row names the Codex source it is the `rust-v0.179.0` tag:

- `index` `exec resume <id>` reads the rollout file alone: a home holding only the file resumed, and a file stripped to its `session_meta`, `turn_context`, and `response_item` lines resumed too; an id with no file fails with "no rollout found for thread id"
- `compaction` auto-compaction fires at the start of the next resumed turn once the last reported `total_tokens` passed `model_auto_compact_token_limit` in config.toml: the probe's compact step, after a reply whose synthetic usage reports 95000 input and 40 output tokens, drew the compaction request first; it never fires inside the turn that crossed the limit
- `compaction-record` the record is one `compacted` line holding `message`, `replacement_history`, `replacement_history_metadata`, `retained_context`, the window ids, and `latest_token_usage_record`; the compaction request carries the prompt as a user item without an id, with `tools: []` and `parallel_tool_calls: false`
- `compaction-replay` Codex applies its own `compacted` line on resume: the next turn carried the replacement history (the first user message, fresh block items with new ids, the other user messages, the summary) and window 1. A `compacted` line `to` built was not applied: Codex sent the full history before it and kept window 0
- `resume` `exec resume` ran in the process's working directory: `-C <dir>` was accepted before `resume` and rejected after it, and the launcher passes no `-C`, running the binary in the workspace instead; the headless flags are accepted both before `resume` (the documented place) and after it, and the launcher puts them before
- `base-instructions` the base developer step is the one source of the base instructions on write and in the derived request; `session_meta.base_instructions` and `agent.system_instructions` mirror it on read, and a disagreement is refused by name. Codex rebuilds the item on every request under `msg_` plus the v5 UUID of the text under the v5 UUID of the thread id in the OID namespace (thread-context-ids in the source; three threads checked)
- `world-state` Codex records a `world_state` per key and, at a turn, injects the blocks whose state moved: the skills listing and the permissions in one developer item, the AGENTS.md text and the environment in one user item; every block where the rollout keeps no state. Both follow the history: the developer item first in a thread's first context, the user item first after a stored state
- `skills` the roots in Codex's order: the home's `skills`, the OS home's `.agents/skills` (see `os-home`), the home's `skills/.system`, then `.agents/skills` from the project root (`.git`) down to the workspace; a root with a listable skill has an alias; entries `- name: (file: rN/path/SKILL.md)` go system root first, project roots, user roots, by name in byte order (`render.rs`; one project root measured)
- `os-home` measured on 0.179.0 with `HOME` and `CODEX_HOME` apart inside the `unshare` fence: the `.agents/skills` root listed was `HOME`'s with its skill, a skill under `CODEX_HOME/.agents/skills` was not listed, and the `skills` root, the system root, and the AGENTS.md stayed under `CODEX_HOME`; the derivation reads each from the placement root the binary does, held by test
- `skill-interface` `policy.allow_implicit_invocation: false` in `agents/openai.yaml` hides a skill (three of the seven installed); an interface file YAML refuses hides nothing, and a `SKILL.md` that is a directory is no skill, both measured against the binary
- `skill-parser` a SKILL.md counts as Codex's parser accepts it (`skills/src/parser.rs` in the source, held by test): frontmatter between `---` lines, a non-empty description, a name of at most 64 characters falling back to the directory, a plain scalar read as its own text (`007`, `0x10`); a text the deserializer refuses is repaired (a `: ` scalar quoted) and read again
- `skill-roots` a host root is walked as the source walks it (`loader/discovery.rs`): six directories deep, hidden directories not entered, directory symlinks followed once, file symlinks passed over, every `SKILL.md` found and named by its real directory when unnamed, one reached twice listed under its first root; the system root one level, direct children alone; held by test, since the suite places skills one level down
- `agents-md` the block holds the home's AGENTS.md trimmed, then the project documents (`AGENTS.override.md` before `AGENTS.md`, root down to the workspace) after `--- project-doc ---`; a text the model had seen another of is announced as a replacement, a text gone as a removal under a heading without the directory (`agents_md.rs` in the source)
- `agents-md-budget` the project documents share Codex's default `project_doc_max_bytes` of 32768: the one that crosses it is cut at the byte and later ones are skipped (`agents_md.rs` in the source, held by test at the boundary); the home's instructions are outside it
- `environment` the environment context is re-sent when the date, the timezone, or the shell moved; `from` of the probe's rollout, rewritten by `to` to another sandbox and resumed by `exec resume` without `-C`, drew the skills block and the AGENTS.md removal and no environment block, so the derivation treats a moved cwd as no trigger (see `resume-cwd`)
- `ids` the writer mints an item's id as the v5 UUID, under the thread, of its step's place, kind, and count, passing over every id the document names, so two writes carry the same item and thread ids (the file name follows the start time); a trajectory id that is no valid UUID becomes a v5 thread id, an upper-case one its lower-case self; turn ids are v7
- `config` `preferred_auth_method` is ignored at this version with a warning; `--ignore-user-config` would skip the config.toml in the temp home, so it is not passed; a `CODEX_HOME` under the system temp directory draws a warning about PATH aliases and nothing else
- `seed` a rollout holding one `session_meta` line without `base_instructions` starts a thread under the id in it on `exec resume`, Codex supplying its own prompt; the same line with a hand-written `base_instructions` is refused ("failed to read session metadata"), and a three-field line (`id`, `timestamp`, `cwd`) is refused too; a thread started this way records no base developer item in its rollout
- `records` the line kinds at this version are `session_meta`, `turn_context`, `world_state`, `response_item` (with a `metadata` key), `event_msg`, `token_usage_record`, and `compacted`; the Responses request carries no `instructions`, the base instructions being the first developer item in `input`, so the profile's prompt is empty
- `image` `view_image` on the probe's SVG answers "unable to process image: invalid or unsupported image data"; the probe's files are text, so no image part was produced
- `fetch` the npm platform package `@openai/codex/-/codex-<version>-<os>-<arch>.tgz` unpacked for linux-x64 to `package/vendor/x86_64-unknown-linux-musl/bin/codex`, which reported the version; the other platforms follow the package's convention
- `tools` the request offers `exec_command`, `write_stdin`, `view_image`, `list_agent_models` as functions and `message_user`, `multi_agent_v1`, `goals` as namespaces; the recorder's fallback model metadata offered no `apply_patch`

### slots

- `cwd` the workspace path in the AGENTS.md heading, the environment context and its workspace root, and the probe's own call arguments and outputs in the live request
- `home` the skill roots under the harness's home
- `model` the model id in the request and in the turn metadata
- `date` today's date in the environment context
- `shell` the shell the environment context names
- `timezone` the IANA zone the environment context names
- `git` the word `false` where two tool descriptions and the turn metadata spell it; Codex writes no git state at this version, so a workspace holding `.git` would fill `true` into that prose, which the sandbox never exercises

### unstable

Nothing measured: codex sends no system prompt, so the build's two-run comparison has no text to compare; the ids Codex mints per turn are the `open` rows below.

### open

- `input` the ids Codex mints at the turn: the turn item's and the two injected items' (UUIDv7, random on its side); on the writer suite's compact turn the turn item itself (see `tools`); after a `compacted` line `to` built, the whole list: Codex sends the full history before that line where the derivation sends its replacement history (see `compaction-replay`)
- `client_metadata` `turn_id`, `root_turn_id`, and the `x-codex-turn-metadata` string, which carries them with a fresh context window id and the turn's start time; after a `compacted` line `to` built, `x-codex-window-id` too: Codex keeps window 0 where the derivation counts that compaction as window 1
- `tools` the writer suite's compact turn, and `request --compact` on a session whose last reported total is under the 20000 limit, ran as plain turns with the tools: the writer suite's synthetic usage reports 1200 input tokens on the turn before, where the probe runner reports 95000 before a compact step; Codex compacts only past the limit
- `parallel_tool_calls` the same turn: `true` where the compaction request sends `false`

### unverified

- `compaction` the second probe suite has no compact step, so the build measures one compaction, the first suite's
- `reasoning` the stored reasoning item is read in the Responses API's shape (`summary`, `content`, `encrypted_content`); the recorder emits none, so no rollout with one has come from the binary
- `custom-tool` `custom_tool_call` items appear only with a model the binary knows; the fallback metadata offered none
- `additional-tools` the `additional_tools` item is read whole; its shape has not been seen
- `numbering` the sampling rules the writer applies to fresh items, the usage record a `compacted` line names, and `root_turn_id` equal to `turn_id` on every record the writer makes follow the hand-authored fixtures; Codex resumed every rollout the writer built
- `compaction-retention` Codex's own replacement history puts the first user message first, then the fresh block items, the other user messages, and the summary; the writer orders the blocks first and rewrites a kept history that way, which `compaction-replay` shows Codex does not read back
- `other-roots` the admin root (`/etc/codex/skills`), a project `.codex/skills`, plugin manifests that prefix a skill's name, and the walk's caps (2000 directories, 20000 entries) are in the source and not in the derivation; the sandbox has none of them
- `resume-cwd` why a rollout resumed in another workspace drew no environment block: Codex's `environment.rs` compares the cwd, and the launcher's `exec resume` passes no `-C`, so the mechanism (the resume keeping the rollout's cwd, or another) is unverified
- `first-context-order` the developer item before the user item in a thread's first context, the user item first after a stored state, are the two measured combinations; a stored state with every block moved is unmeasured
- `agents-md-trim` the home's AGENTS.md reaches the block trimmed: the measured bytes say so, the code that trims it in Codex's config loading was not read
- `skill-descriptions` the listing carries no descriptions under the fallback model metadata; a model Codex knows has a budget from its context window (`render.rs` in the source) and may list them
- `agents-md-docs` one of the two files alone and documents above the workspace under `.git` follow the source; the build laid both files in the workspace and the home
- `environment-triggers` the date, the timezone, and the shell as triggers come from the source, which also compares the shell version, whether the date is UTC, the network, the filesystem, and the layout, none of which the derivation compares; the build measured the first context and a moved cwd
- `compaction-delta` whether the blocks a turn injects precede a compaction that fires at its start; the derivation puts them before the compaction prompt
- `model-provider` whether a resume accepts a `session_meta` without `model_provider`, which `to` writes for a trajectory whose agent names no provider
- `metadata` whether a resume accepts the `history_sequence` and `sampled_through_sequence` the writer synthesizes for a fresh item, and items without a passthrough
- `subagent` `multi_agent_v1` threads as sibling trajectories
- `git` the environment context inside a git repository, and the `git` slot's word above
- `token-budget` no budget line appears in any block at this version; `model_context_window` rides only in events
- `web-search` `web_search = "disabled"` in config.toml stands in for `-c web_search=disabled`

### settled

What `to` and the derivation refuse or leave out by design, each held by the differential in write.test.ts:

- `base-parts` a base instructions step that carries any part past the base text has no derived request: Codex rebuilds the base item on every turn, and what it sends for the other parts is unverified, so the derivation refuses by name while `to` writes the item as the trajectory has it
- `arguments-text` a call whose arguments the model wrote as something other than a JSON object has no neutral form; `to` carries the text verbatim and the derivation refuses by the call id
- `responses-apart` the store tells two responses apart only by the usage record or tool output between them, so `to` refuses an agent step without metrics or output that another agent step follows, rather than write a file that reads back as one step
- `compaction-usage` a compaction response's own tokens have no record line of their own; Codex's thread totals count them, and `to` writes every record's totals as the sum of the records before it, so a thread total Codex counted past that sum is not reproduced
- `compaction-content` a `compacted` line holds the summary message and the replacement history only, so an ATIF compaction step's own content and actions are not written
- `atif-fields` the rollout has no field for these, so `to` writes none of them (the differential in write.test.ts holds this list to the ATIF schema both ways):
  - on a step: `event_ids`, `original_trajectory_id`, `original_trajectory_reason`, `agent_name`, `citations`, `error`, `stop_reason`, `modified_fields`, `extensions` (another vendor's)
  - on an action: `event_ids`, `type`, `parent_action_id`, `executor`, `environment_name`, `task_id`, `task_detached`, `errored` (read back only as a non-zero exit code in the output text), `error`, `uri`, `approval`, `canonical`, `model`, `metrics`, `modified_fields`, `extensions`
  - on metrics: `cost_usd`, `cost_source`, `retry_count`, `time_to_first_token_ms`, `duration_ms`, `prompt_token_ids`, `completion_token_ids`, `logprobs`, `granular`, `extensions`; and metrics on a step that is no agent step, since the usage record is the only line that holds them
  - on a compaction: `trigger`, `boundary`, `event_id_start`, `event_id_end`, `step_id_start`, `step_id_end`, `tokens_before`, `tokens_after`, `compaction_trajectory_id`, `extensions`, and the step's own content, actions, and metrics; a compaction without a summary writes an empty one
  - on a trajectory: `parent_trajectory_id` (the document's first trajectory without one is the thread, else its first), `parent_reason`, `parent_event_id`, `parent_action_id`, `parent_step_id`, `parent_steps_excluded`, `ancestor_trajectory_ids`, `child_trajectory_ids`, `trajectory_depth`, `version`, `title`, `principal`, `status`, `error`, `end_time` (read back as the last line's time), `environments`, `first_step_id`, `final_metrics`, `tags`, `notes`, `modified_fields`, `extensions`
  - on the agent: `version` (read back as the binary's), `role`, `identifier`, `skills`, `mcp_servers`, `subagents`, `tools`, `modified_fields`, `extensions`; a model on a step without metrics, since the usage record is the only line that names it
  - a custom tool call's arguments past `input` (one without an `input` writes an empty one); the identities past the first of the items a person's or the harness's step was read from, since such a step is one message item
  - refused by name, on a step's model: `provider`, `version`, `reasoning_effort`, `reasoning_budget`, `context_window_tokens`, `supported_modalities`, `parameters`, `identifier`, `extensions` (a usage record names a model, nothing more)
  - refused by name, on the agent's model: `version`, `reasoning_effort`, `reasoning_budget`, `context_window_tokens`, `supported_modalities`, `parameters`, `identifier`, `extensions` (the name reaches the turn contexts and the provider `session_meta.model_provider`, nothing more)
  - refused by name, edits: an action part that names no action of its step; actions on a step that is neither the model's nor a compaction (only a response holds a call item); a kept usage record whose step deleted its model name or response id, which the rollout requires
- `compaction-turn` `compact` is one more resumed turn with a fixed text, since compaction fires only at the start of a turn; the app server's `thread/compact/start` exists at this version and is unused
- `line-times` a line carries one timestamp, so `to` gives a call its action's start, an output its action's end, and the step's start and end to its first and last lines otherwise; a step's envelope time on a line an action's own time names, and the end of a one-line step, are not stored
- `block-by-text` the store marks no harness block; one rule tells a block from a person's text (never the model's output, never a line with a retained source, else by the block's opening text, the AGENTS.md block by its whole heading form), the reader on a line, the writer and the derivation on a step's parts, so a block edited past its opening reads back as the person's

## opencode

Measured against OpenCode 2.6.7, the version the vendor's install script put down on 2026-12-27 (it installs the latest `@opencode/cli-<target>` npm package; `--version` pins).

The store is `~/.local/share/opencode/opencode.db` in WAL mode: `session_v2`, `session_message` (`type` in `user`, `assistant`, `compaction`, `idle`; `seq` from `event_sequence`), `session_part` (`text` and `tool` parts, the tool's call and result in one row), plus `project`.

The request is Anthropic Messages at `/v1/messages?beta=true`: four system blocks, the first and last cache-marked, the last tool cache-marked, and the last content block of the last message cache-marked.

The probe suite ran through the profile build on 2026-12-27, first with the runner adjusted locally for a database store and then through the unmodified runner once the plug-in minted the session id and named the store's files itself. The second build repeated the first's rows: the six prompt slots, no unstable span, and the writer refusals under `open`.

Every row below is that build's measurement of the 2.6.7 binary unless it says otherwise; the vendor's pages document none of it, so another version is unmeasured until its own build.

### slots

- `cwd` the working directory and workspace root in the environment block, the workspace instruction file's path, and the paths tool results quote
- `date` the `Today's date:` line, in `Date.toDateString()` form
- `model` the model block's name and id
- `os` the `Platform:` line
- `home` the home path in the config directory's instruction line, `Instructions from: <home>/.config/opencode/AGENTS.md`; in the sandbox's default layout the harness home and the OS home are one directory, since both of this harness's trees hang from `HOME`, and with `XDG_DATA_HOME` apart the derive rebuilds the line from the OS home; the build at 2.6.7 honored the XDG variables the sandbox sets
- `git` the `Is directory a git repo:` line, measured as `no`; `yes` is the plug-in's rendering for a git workspace, unverified (`git-workspace`)
- `shell` the login shell's name after `Commands run on Linux using` in the shell tool's description, the one place it is printed (measured as `bash`, and as `sh` with `SHELL=/bin/sh`); `Linux` there is the platform's own spelling, which the `os` slot does not mark

### unstable

- `message-id` message and part ids
- `timestamp` the time fields of a message, a part, and the session row
- `session-id` the session id
- `project-id` the project id, a digest of the directory by a scheme of the harness's own; the writer mints its own and the harness adds a second project row for the directory on resume, which the session's resume does not depend on

The two runs' prompts agreed to the byte: none of these reaches the request.

### open

- `writer` every member of the build's suite (fresh, long, after-compaction, with-image, with-subagent) is refused at `trajectories[0].trajectory.status`, the first field the store has no home for; behind it stand the agent name and version, the compaction's boundary, token count, and text, the action's canonical overlay, the child's parent action and reason, and the image result (`atif-fields`); derived stays off while this row stands

### unverified

- `reasoning` no probe produced a reasoning part; its row shape and its rendering are unverified, and the writer refuses one by its path
- `subagent` no probe ran the subagent tool; a child session reads as a sibling trajectory with its parent, and the link to the calling action is unverified; the build's with-subagent member, written from elsewhere, resumed with its history
- `skills` the workspace `.opencode/skill` directory was probed and the harness watched three more: `skills` in the workspace, `skill` and `skills` under the config directory; the vendor's skills page documents only the plural ones plus `.claude/skills` and `.agents/skills`, which are unprobed
- `skill-precedence` the vendor's skills page ranks sources by family, a later one replacing an earlier skill of the same id: built-in, `.claude/skills`, `.agents/skills`, the config directory's `skills`, the project's `.opencode/skills`, then config entries; this plug-in scans the config directory's `skill` and `skills` and then the workspace's `skill` and `skills`, in that order, and the rank of a singular directory against its plural is unmeasured
- `instructions` the two instruction files probed are the config directory's AGENTS.md and the workspace's AGENTS.md; CLAUDE.md and the `instructions` config key are watched by the harness and unprobed
- `fetch` the npm tarball route is the installer's own: every prefetch of this measurement fetched `@opencode/cli-linux-x64` 2.6.7 from it and the binary printed `opencode v2.6.7`; `latest` is read at the registry's `@opencode%2Fcli-<target>/latest` route, which answered on 2026-12-27 with the version it names; no test fetches either live
- `docs` the `run` flags other than `--standalone`, the `OPENCODE_CONFIG` variable, and the title, summary, and compaction agent pins are measured against the binary; the vendor's CLI, config, and providers pages (read 2026-12-27) document the background service, `--standalone`, `providers` with `settings.baseURL`, `agents`, `model`, `update`, `compaction`, and `instructions` but not those
- `routes` the server page documents the compact route, the experimental wait route, and `location[directory]` as a query most routes take; its effect on those two, the password `serve` prints, and the basic-auth user `opencode` are measured, not documented
- `attachments` only image attachments were probed; the writer and the derivation refuse any other media part by name
- `pending` the probe answers every call, so an unanswered one is unmeasured: the writer stores it with status `pending` and no content, and the derivation sends no result for it
- `errored-flag` an action marked `errored` without error details, or carrying details with `errored: false`, is refused by name: the store holds a failed call only with its error, and invents none
- `result-kinds` a call's result is stored as text items only; a result part of any other kind, on an answered or a failed call, is refused by name (the `writer` row above), and a stored result item of another kind is refused on read
- `unnamed-action` an action the step's content never names, and a content part naming an action the step lacks, are both refused by name before a row is written; the harness's own store places every call by its part, so no live run holds either
- `listing-escaping` skill names and descriptions enter the listing as the probe showed them, unescaped; a name with XML characters is unmeasured
- `git-workspace` no probe member runs in a git workspace, so a derive for one is unmeasured: the plug-in renders `yes` on the env line, the one site the git slot marks; the earlier adjusted build, before the site narrowed the mark, had marked the `no` rendering at eleven places beyond that line (`If there is {git} exact match` in the edit tool's description among them)
- `overflow-bound` the compaction leaves the last user turn out of its request once the last reply overflowed; the bound is measured, not derived: one 95000-token reply was over it with a 20000 context and under it with 100000 (output 4000), so the derivation uses context less output; the docs state window less a buffer (15 percent, at least 16000); cached tokens and inclusivity are unmeasured
- `kept-tools` a compaction whose recent context would hold a tool call, an attachment, or an earlier compaction is refused by the derivation; the probe kept a user text and an assistant text only
- `compaction-again` an overflowed compaction with no user turn after the last completed one is refused by the derivation as unmeasured
- `auto-compaction` a user turn after a reply reporting 95000 input tokens against the 100000 context opened with the harness's own compaction, which the recorder's generic summary failed (`compaction.failed`), so `request --live` on such a session fails; what starts it, when the same reply drew none inside its own turn, is unmeasured; the docs' threshold (window less a buffer of at least 16000) puts 95000 over 84000
- `atif-fields` the store has a home only for the fields the reader exposes, listed under `atif-kept`; the writer refuses any other ATIF field by its path, an extension outside verbatim's namespace, a document-level extension record, and the header's `create_time` included, and lets a field the file derives (lineage, status, end time, rollups) pass while it equals the derivation
- `atif-kept` a trajectory's parent id, title, start time, agent model name and provider, and environment cwd (the placement's); a user step's time, one text part, and the image parts after it; an agent step's agent name, times, model, content, actions, token counts and cost, error, and stop reason; a compaction step's time, trigger, summary, metrics, and error; an action's id, name, arguments, text output, errored flag, error, and times
- `atif-named` the agent's name is the harness's own and its version the profile's: the store names neither, so another name or version is refused by path rather than rewritten; the profile build's own suite trajectories name agent `verbatim-probe` at version `0` and are refused with them, the `writer` row naming the first field the walk meets
- `compaction-fields` the compaction row holds the trigger as its reason and the summary, nothing else a compaction may say (boundary, token counts, event or step bounds, a text part); the writer refuses any other compaction field by its path
- `archive` the install tarball's `package/bin/opencode` layout was seen for linux-x64 only

### settled

- `install` the vendor's script installs the latest line without a pin (2.6.7 on 2026-12-27), from `@opencode/cli-<os>-<arch>` on the npm registry; `--version` pins
- `resume` `opencode run --session <id>` creates the session when the id is new and continues it when it exists; a store the writer built from the profile's schema exemplar resumed with its history in the request, an image attachment and a compaction checkpoint included
- `decode` a row the harness cannot decode fails the turn with a 500: a session model without a provider, an assistant `finish` outside `stop`, `length`, `tool-calls`, `content-filter`, `error`, `unknown`, or a compaction `reason` outside `auto`, `manual`; the writer fills the plug-in's provider and translates or refuses those words
- `variant` the harness writes no `variant` on a message's model; the `variant: "default"` the writer once invented made its compaction summarize the last user turn instead of keeping it (19 messages in the request against 17 for the same session), so the writer carries a variant only where the record kept one
- `seed` the harness starts offline: its model catalog fetch fails and the bundled catalog serves; the fenced run's five requests equalled the unfenced run's byte for byte after ids and paths
- `quiet` `--title=<text>` on a new session skips the title call; an untitled session the store already holds is named through a model call at its next turn whatever `--title` says, so the writer titles every session it writes; `update: "disable"` and `share: "disabled"` in the config; `--standalone` keeps the harness from starting its background service, which otherwise outlives the run
- `title` a session the store holds with a title keeps it on resume; the writer gives an untitled trajectory the title `verbatim session`
- `compaction` the in-turn bound is measured, not derived: an answer reporting 19500 input tokens against a 20000 context (output 4000) triggered it, 2000 did not, and 95000 against 100000 did not; the derivation uses context less output, which fits all three; the docs (https://opencode.ai/docs/compaction) state window less a buffer (15 percent, at least 16000); a summary off the harness's template fails the compaction
- `compaction-timing` an overflowing final answer triggers the compaction inside the same `run`, before it exits: the turn's own recorder log held the summary call and its retry
- `compaction-route` `POST /api/session/{id}/compact` on `opencode serve` compacts headless and `POST /api/experimental/session/{id}/wait` returns when it is done, both called with the workspace as the `location[directory]` query and basic auth with the password `serve` prints
- `compaction-request` the compaction request carries the whole history and then the compaction prompt; once the last reply overflowed, it carries the history before the last user turn instead, which the harness keeps
- `compaction-idle` a compaction asked of a history that ends on a completed compaction draws no model call from the harness; the derivation refuses it by name
- `compaction-prompt` once the history holds a checkpoint, the compaction prompt opens with the harness's update preamble (`Update the existing checkpoint in the conversation above into one consolidated summary.`) in place of the first paragraph, the rest unchanged; the derivation carries that preamble
- `model-column` the harness leaves the session row's `model` null for a session it creates through `run`; the writer sets it from the trajectory's agent model, and the written sessions' requests matched the derive with it
- `checkpoint` a compaction names the last user message as `keepID`, with and without overflow (both rows showed it); the next turn's checkpoint renders every message from it as `[User]: text` and `[Assistant]: text`, blank-line separated, inside `<recent-context>`, measured after the overflowing one and matched by the derive after the other; a compaction written from elsewhere names none, and its checkpoint is the summary alone
- `slot-format` the harness prints the date as `Sun Dec 27 2026` and the git line as `no`; the plug-in renders both, and the build marked both in the prompt; `yes` for a git workspace is unverified
- `error-output` a failed call that also produced text is sent as the error JSON with that text inside its `content` array; the build's long member carries one
- `totals` the session row's token columns add every model call's tokens, the compaction calls' included; a failed compaction leaves no row but still counts, so the writer's sum of the steps it has can trail the harness's by that call
- `store` the writer needs `project`, `session_v2`, `session_message`, `session_part`, and `event_sequence`; the harness creates `instruction_state` and its blobs itself on resume

## antigravity

Measured by hand-driven runs of agy 1.6.4 inside the `unshare` fence against the recorder, through agy's gateway mode (`AGY_LLM_GATEWAY_*`, Chat Completions) with no account; each line is one observation and the control that would have shown it false.

- `home`: `HOME` alone moves the store to `<home>/.gemini/antigravity-cli` (measured on 1.6.4; no page names a variable that moves it), so the placement's harness home and OS home are one directory, and the plug-in refuses a run or a derivation where they differ (held by test). Control: the fenced temp home held the conversation, and the real home was never read.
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
- `git` no git state: the build marked the word `false` in two tool descriptions (`Leave false (the default)`), so a workspace holding `.git` would fill `true` there and open a `tools` gap
- `date` found in no measured field: the day stands only inside the wall-clock stamps, which the finder does not split; the derive fills the day at midnight (`messages` under open)

### unstable

- `conversation-id` the conversation id, spelled twice in the system prompt (the `Conversation ID` line and the artifact directory path), is the one span the two builds disagreed on in the prompt; the derive writes the id the session is written under in its place (`conversation-id`)
- `timestamp` the wall clock agy stamps into the new turn's `The current local time is:` line and a resumed turn's restart notice, in ISO 8601 form with the machine's offset; the 2026-12-27 build saw the two runs differ there (the `messages` gap under open). The plug-in now names that span by its ISO grammar, so a build aligns inside it; not yet remeasured

### open

- `messages` in the 2026-12-27 build each turn differed from the derived one in its time stamps alone, the new turn's `The current local time is:` line and a resumed turn's `timestamp=`, where the derive fills the date slot at midnight; the comparison honored system-block spans alone. The build now names those stamps (`timestamp` under unstable), not yet remeasured; `request --check` passes no message spans, so they still differ there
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
