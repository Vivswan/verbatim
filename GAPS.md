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

### slots

- `cwd` the working directory in the session's metadata and environment context
- `date` today's date
- `model` the model id
- `os` the operating system line
- `shell` the shell the environment context names
- `git` whether the workspace is a git repository, and its branch
- `home` paths under the harness's home directory
- `token-budget` the context budget the harness states

### unstable

- `uuid` rollout and item ids
- `timestamp` record timestamps
- `session-id` the thread id

### open

Nothing measured yet.

### unverified

- `probe` the probe suite has not run against this harness; every slot above is a declared rule, not a measurement
- `compaction` there is no headless trigger; the auto-compact limit key and the compaction record's shape are unverified
- `index` whether the session index database matters for a headless resume of a written session is unverified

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

### slots

- `cwd` the working directory the conversation claims
- `date` today's date
- `model` the model id
- `os` the operating system line
- `shell` the shell the harness reports
- `git` whether the workspace is a git repository, and its branch
- `home` paths under the harness's home directory
- `token-budget` the context budget the harness states

### unstable

- `step-id` step ids
- `timestamp` step timestamps
- `conversation-id` the conversation id

### open

Nothing measured yet.

### unverified

- `probe` the probe suite has not run against this harness; every slot above is a declared rule, not a measurement
- `writer` nothing writes the conversation database but the harness; `to` and `request` ship only once a written conversation resumes inside the fence and the captured request carries the history, and refuse with that reason until then; `from` and `prefetch` ship either way
- `resume` whether resuming a conversation headless also asks the vendor's backend is unverified
- `store` the step records are a private protobuf schema, read through a recovered description
- `compaction` no compaction trigger is known

## example

The example harness is a script verbatim ships; it has no prompt slots and nothing that varies between runs. Its rows below are the sandbox's own unverified facts, which every harness's build runs through.

### slots

Nothing: the example's prompt carries no slot.

### unstable

Nothing: the example writes no ids and no timestamps.

### open

Nothing measured yet.

### unverified

- `fence-unshare` `--map-current-user` and `--keep-caps` are documented in unshare(1); the first util-linux release carrying each is unverified, and a machine whose unshare lacks one fails the control with unshare's own message
- `fence-netns` the control reads a routable connect from a fresh network namespace as having no route (ENETUNREACH) at once, and does not accept EHOSTUNREACH, which a router can answer on a connected host; it is measured on every run and asserted nowhere else
- `fence-container` the container backends (docker with `--user`, podman with `--userns=keep-id`, both with `--pull=never`, so the `node:24-slim` image must already be present) are unverified until a run with a container runtime
