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

### slots

- `cwd` the session row's directory
- `date` today's date
- `model` the model id
- `os` the operating system line
- `shell` the shell the harness reports
- `git` whether the workspace is a git repository, and its branch
- `home` paths under the harness's data directory
- `token-budget` the context limit the model's configuration states

### unstable

- `message-id` message and part ids
- `timestamp` the time fields of a message
- `session-id` the session id

### open

Nothing measured yet.

### unverified

- `probe` the probe suite has not run against this harness; every slot above is a declared rule, not a measurement
- `schema` the session tables of the installed version are read as the probe finds them; an unknown schema refuses and names the version
- `resume` a headless run that continues a written session by its id is unverified
- `quiet` the update and share switches are unverified
- `compaction` the compaction agent triggers on context usage against the configured limit; unmeasured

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
