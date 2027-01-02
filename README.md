# verbatim

Agent trajectories ([ATIF](https://github.com/harbor-framework/atif)) to and from a coding agent's own session, and the exact request that agent would send next. No model is called: when the harness runs, a recorder plays the model.

```text
ATIF file               --to-->       harness session      (Claude Code, Codex, OpenCode, Antigravity)
ATIF file               <--from--     harness session
ATIF file + next turn   --request-->  the request the harness sends to the model
```

```bash
npx -y @vivswan/verbatim --help
```

Each GitHub release also carries one single executable per platform with Node 24 inside, `verbatim-x86_64-unknown-linux-gnu`, `verbatim-aarch64-unknown-linux-gnu`, `verbatim-x86_64-apple-darwin`, `verbatim-aarch64-apple-darwin` and `verbatim-x86_64-pc-windows-msvc.exe`, with their digests in `checksums.txt`.

The executable runs every command as the npm package does and bundles no harness: each harness arrives by the first-run fetch of its verified version into the cache, exactly as under npm. The macOS files carry an ad hoc signature and the Windows file none, so a browser download meets the system's first-run warning.

```ts
import { request, resolveHarness } from "@vivswan/verbatim";

const harness = await resolveHarness({ harness: { name: "claude-code" } });
const next = await request({
  harness,
  atif: "run.atif.jsonl",
  turn: { type: "user", text: "continue" },
  live: true,
});
```

The library offers one function per command, `request` taking `live: true` for `--live`, with `requestCheck` for `--check` and `requestMap` for `--map` as functions of their own, each taking one options record and returning one result record (`profileBuild` one per model string, at least one); the two listings, `harnesses` and `inventory`, take none and `harnesses` returns the list itself, `serializeAtif` streams bytes and `writeAtif` resolves to nothing.

`readings` lists the paths a harness's derive reads under a workspace and a user home, once per kind it reads each as (an instruction file, a rule or skill root, a hook, settings or config file, the memory file, an agent folder), relative to its directory or absolute elsewhere: what the sandbox lays a live run from, spelled for one placement in each harness page's `read-paths` row.

`from` returns the session as a stream of its trajectories: the claude-code store completes them one at a time, so a claude-code session larger than the heap writes, while the other plug-ins read a session whole and offer the one-shot stream. `await sessionDocumentOf(await from(options))` folds it into the document the other functions take, and a consumer of the stream itself draws each trajectory's steps whole before asking for the next.

A settled harness from `resolveHarness` is what the operations that run or read a version take, so a caller settles once; `src/api/entry/index.ts` is the whole surface.

`to`, `request`, `requestCheck`, and `requestMap` take `atif` as a file's path or as the folded document, read as a file written from it would be, so a malformed document is refused as a malformed file is, and a `from` to `request` loop needs no ATIF file between the two.

| Command                                                                | In                               | Out                                                                                    |
| ---------------------------------------------------------------------- | -------------------------------- | -------------------------------------------------------------------------------------- |
| `verbatim to <harness> --atif run.atif.jsonl --home H`                 | ATIF                             | the session, in a home the harness resumes                                             |
| `verbatim from <harness> --home H --out run.atif.jsonl`                | a session in a harness home      | ATIF, its blobs in a `blobs/` directory beside it, or one `.atif.tar.zst` with `--tar` |
| `verbatim request <harness> --atif run.atif.jsonl --turn "..." --live` | ATIF and a turn                  | the next request, as JSON                                                              |
| `verbatim verify <harness> session.jsonl`                              | a session file the harness wrote | one verdict table per file: lay, from, to, derived, check                              |

`verify` takes a session file as the harness itself wrote it and runs the whole chain on it: the file laid into a scratch home where that harness's store expects it, `from`, `to` into a second scratch home, `request` derived, and `request --check` in the fence.

The table carries counts and classes only, never the session's content: a step that fails is a row naming the error's class, and the exit is 1 when any row failed. `verify --json` adds each failed step's reason, the first line the reader gave.

The check row sets the home's own content aside: a difference under a wire path the harness's `home-owned` row in [GAPS.md](GAPS.md) declares (the tool list a home's plugins extend) is counted by class on the row, `home-owned: tools 1`, and fails nothing; what is left is drift, and fails.

A leaf the launcher owns (the harness's `launcher-owned` row in [GAPS.md](GAPS.md)) leaves the comparison first and is named on the row the same way, `launcher-owned: entrypoint at body.metadata.user_id`, so a path declared under both owners counts for the home only when a difference past the launcher's token remains.

`--out-dir` keeps the homes and the ATIF file, one empty folder per file name; `--id` names the session where one file holds several; `--home` hands the request a copy of the harness's own home, since a check against a scratch home differs by that home's listings, tools, and device id.

| Harness       | The file                                                                                       | Laid at                                                                                                                                                                               |
| ------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `claude-code` | one projects jsonl, with the sibling `<session id>/` folder of its subagents when it has one   | `projects/<the recorded cwd as a slug>/<session id>.jsonl`                                                                                                                            |
| `codex`       | one rollout jsonl                                                                              | `sessions/YYYY/MM/DD/rollout-<stamp>-<id>.jsonl`: its own name under its own day when that name is one codex lists for the thread, else a fresh name under its session_meta's UTC day |
| `antigravity` | one conversation database, `<id>.db`, with `brain/<id>/` beside it when given                  | `conversations/<id>.db` and `brain/<id>/` under the store                                                                                                                             |
| `opencode`    | one database, with its `-wal` and `-shm` sidecars and the `blobs/` folder beside it when there | the store's database path under the data directory                                                                                                                                    |

`request` derives for a placement of three roots. `--home` is the harness's own home (its config directory, or the home its store hangs from) and defaults to its place under `--user-home`, the `HOME` the harness reads its `~/...` paths by; `--workspace` is where the workspace's files come from; the session's cwd is the trajectory's recorded one, else that directory, where a live run's fence shows the files.

`--user-home` and `--workspace` default to new temp directories, so a caller's home enters a request only when named, apart from what a harness reads above the session's cwd where that cwd stands on this host (an instruction file, a skill root, a repository marker: each harness's `ancestors` row under [gaps/](gaps/)): `verbatim request codex --atif run.atif.jsonl --turn "continue" --home ~/.codex --user-home ~ --live`.

`to` and `verify` take `--user-home` the same way, since a harness that resolves a session's provider from the user's configuration (opencode) reads it there for the write, the derive and the check.

`to --workspace` names the directory the written session claims as its cwd, over the trajectory's recorded cwd: the session is written as the harness would have recorded it there, every row and project entry carrying the directory, and a session that moved between directories while it ran is refused; with no directory named the session claims the recorded cwd, else the process's.

`to` and `request` refuse by default any field the harness's store cannot carry, naming every such field at once by its path from the root trajectory down (`agent.identifier`, `steps[4].metrics.cost_usd`, `steps[2].extensions["com.example.other"]`, another record whole as `trajectories[1]`): `to` writes no session and `request` builds no request.

`verbatim to <harness> --atif run.atif.jsonl --home H --drop-unsupported` drops exactly those fields, writes the session, and lists each dropped path on stderr. Each harness's `atif-fields` row in [GAPS.md](GAPS.md) names what it cannot carry, and its `cross-harness` row counts what it drops of each other harness's fixture session on the way through ATIF.

`request --drop-unsupported` derives from exactly the document `to` would write for the same claimed workspace (the store judging it against the workspace the request claims: the trajectory's recorded cwd, else the workspace given, else the empty temp one), and `--live` and `--check` write that session, claiming the recorded cwd where the fence shows the workspace there (below); the library's `to` and `request` results carry those fields as `dropped`.

Hand-written example, shortened:

```bash
verbatim request claude-code --atif run.atif.jsonl --turn "continue" --live
```

```json
{
  "harness": { "name": "claude-code", "version": "2.1.0" },
  "dialect": "anthropic",
  "query": "beta=true",
  "headers": {
    "content-type": "application/json",
    "anthropic-version": "2023-06-01",
    "anthropic-beta": "interleaved-thinking-2025-05-14",
    "x-claude-code-session-id": "..."
  },
  "model": "claude-sonnet-4-5",
  "system": [{ "text": "You are Claude Code, ..." }],
  "tools": [
    {
      "type": "function",
      "name": "Read",
      "description": "Reads a file ...",
      "parameters": { "type": "object" }
    }
  ],
  "messages": [
    {
      "role": "user",
      "parts": [{ "type": "text", "text": "Rename the config loader." }]
    },
    {
      "role": "assistant",
      "parts": [
        {
          "type": "tool_call",
          "id": "call_1",
          "name": "Read",
          "arguments": { "file_path": "src/config.ts" }
        }
      ]
    },
    {
      "role": "user",
      "parts": [
        {
          "type": "tool_result",
          "call_id": "call_1",
          "parts": [{ "type": "text", "text": "export function loadConfig() ..." }]
        }
      ]
    },
    {
      "role": "user",
      "parts": [{ "type": "text", "text": "continue" }]
    }
  ],
  "params": { "max_tokens": 32000 }
}
```

A real one carries the whole system prompt, every tool, and every header as the harness sends them.

`--live` runs the harness binary against the recorder under the fence `--fence` picks (`auto` takes the first whose control passes here, else, with no cwd claimed, none with a notice).

A harness named alone is its verified version (the `version` cell of the table below), its binary fetched once into the cache's `binaries/` folder on the first run that needs it and never the one on PATH; `<harness>@installed` is the binary on PATH at the version it reports, and `<harness>@<version>` that version, the binary on PATH when it reports it, else fetched.

A stored profile built under other probe suites, slot rules, declared leaves, or derive rules, or a file of another build's shape, is rebuilt on first use, naming what changed.

A live run whose trajectory records a cwd, or whose caller names a directory, has the fence show the workspace at that path, so the session claims it and the harness runs there; a directory the caller names is bound as it stands under an upper that takes the run's writes, whatever its size, and is left as it was.

`auto` then takes the first fence passing that placement control too.

Where no fence can, the run refuses and names each fence's reason, never running in another tree; `--fence none` refuses a claim outright, since it runs in the host's tree. What a fence needs from the host to show a tree is in [GAPS.md](GAPS.md).

`request --history` says how the harness met the steps before the turn (`history` in the library). `resumed`, the default, is a process opened on the written session at the turn, as `--live` runs one: its session-start pieces (the project file, the memory index, the context pieces) ride with the turn.

`continuous` is one process from the first step: those pieces ride with the first step, and the turn carries only what a running process adds. A session claude-code or opencode itself wrote composes from its own rows under the resumed history and is gated by that history's open rows, whatever `--history` says; antigravity's store records no history, so a session it wrote follows `--history`.

`--check` and `--live` give the resumed history alone and refuse the other by name. A plug-in that derives the resumed history alone refuses by its `continuous-history` row in [GAPS.md](GAPS.md).

`--live --keep-session <dir>` (`keepSession` in the library) copies the session files the harness left in the sandbox home into `<dir>` once the request is captured and before the sandbox goes, laid as the store lays them under a home, so `from --home <dir>` reads the session as the harness left it. The directory is made when absent and refused unless empty. Without `--live` the flag is refused.

`request --as` renders a provider's shape instead: `wire` is the provider's body as sent; `anthropic`, `openai-responses`, or `openai-chat` is the path, the query, the headers, and the body in that provider's words.

The query and the headers are the harness's own as the build measured them under the model string: every header sent (the content type, the API version, the betas, the user agent, its client and session headers; the derive fills the user agent's entrypoint and the session header) but the credential (`x-api-key`, `authorization`) and the connection's own (`host`, `content-length`, `connection` and the options it names, `keep-alive`, `proxy-connection`, `te`, `transfer-encoding`, `upgrade`).

Another provider's shape is the request respelled in that provider's words: a key only the harness's dialect has, a header of its provider (`anthropic-beta`), a part the shape cannot spell, or a signature another provider cannot verify is refused by its path, and `--drop-unsupported` drops each and lists it, as `to` does. A field the shape requires and the request lacks (Anthropic's `max_tokens`) is refused outright.

What the shape carries otherwise than given is listed as `mapped` on stderr and refuses nothing: a tool result moved to right after its call's turn, a call id or tool name respelled in the shape's letters.

Every message and system block of a derived request names what it was rendered from in `origin`; a live request, parsed from the provider's bytes, carries none. `origin.from` is one of:

- `prompt`: the profile's system prompt
- `step`: the ATIF step, by id
- `part`: one content part of a step, by index, where the message's own origin does not cover it
- `action`: one call of a step, on a message that is exactly one call or one result
- `turn`: the turn asked for, the user's text or the compaction prompt
- `injected`: a block the harness puts in (a reminder, the system turn), by its `kind`; an injected part names its kind the same way

`request --map` (`requestMap` in the library) prints that mapping instead of the request: a line per system block, per message, and per part with a place of its own. With `--live` it maps the real binary's request back through the derived request for the same placement:

```text
system[0]    the profile's prompt
messages[0]  step 1
messages[1]  step 2, action call_1
messages[2]  step 2, action call_1
messages[3]  the turn
```

A live message takes the first derived message these rules give it, in sequence:

1. the same message;
2. else one agreeing in side, part kinds, and calls (anywhere when it has calls; in its gap when it has none and a word of text), the closest in text first;
3. else, where a derived message of its side left over in the same gap stands against it (a call the trajectory holds claims it first, a result by such a call alone, then a text by its closeness; an empty item claims nothing), its own call ids and the order;
4. else no step.

System blocks pair by sequence by their texts alone: the same, else the closest in the gap, and nothing with nothing in common. Nothing stands against a block. Where the plug-in cannot build the derived request, a notice says so and every message maps by its call ids and the order.

`request --check` runs the derived and the live request and prints what differs between them on the wire, each leaf named from the live request's root (`body.<path>` for the body, `headers.<name>`, `query`). What heads a leaf:

- a difference inside an aligned message: the step it came from
- a header or the query: its path alone
- an item one request's list alone holds (a message, a tool): its index on that side and that side's label, `live only` or `derived only`, with the step where the derived request holds it

The report's shape:

```text
--- body.messages[2].content[0].content (step 2, action call_1)	derived
+++ body.messages[2].content[0].content (step 2, action call_1)	live
```

A leaf the plug-in declares the launcher's own, where the two sides differ inside the declared token alone (Claude Code's entrypoint at its three sites, measured: a `-p` run rewrites a session's `cli` to `sdk-cli`), is named by class at the report's end, `launcher-owned: entrypoint at body.metadata.user_id, body.system[0].text, headers.user-agent`; [GAPS.md](GAPS.md) holds a `launcher-owned` row per harness whose launcher owns one.

A batch of tool results the live side holds in another order (one turn's parallel results as they landed, the `result-order` row) is derived once more in that order and compared again; equal is a reorder, not a difference, named after the launcher-owned lines: `reordered within one batch, the result-order reorder: body.messages[2].content`.

The exit is 1 on any difference remaining after the set-asides the `request` row names below (the slots, the unstable spans, the leaves the launcher owns, a batch's order), 0 on none.

A call carries `arguments`, the object the model's text encodes, or `arguments_text`, that text itself where it encodes no object (`not json`) or where the call is a Responses custom tool's, whose input is text whatever it encodes, never both; the Responses dialect sends the text as the model wrote it, and the Anthropic and chat dialects take the object form alone and refuse such a call by its id.

`params` holds what the dialects share: `max_tokens`, `stream`, `reasoning`, and `temperature`, which the two OpenAI dialects take; any other provider key rides in the nearest record's `extras`, so a rendered body differs from the parsed one only in key order.

The Anthropic Messages API (version 2026-10-21) takes no sampling parameters: a `temperature`, `top_k`, or `top_p` on an Anthropic body stays in `params.extras` and renders back unchanged, and a neutral `temperature` renders only in the OpenAI shapes.

## How the request is exact

```text
verbatim profile build <harness>  builds the profile once per harness version and model string (--model, else the
                                  probe name), ahead of time or on the first `to` or `request` under that string:
                                  the binary is fetched once into the cache unless the reference names the one on
                                  PATH; built again on first use when the probe suites, slot rules, declared leaves,
                                  or derive rules changed since the build, or the file is of another build's shape
  the harness runs twice in a sandbox, a recorder playing the model, and once more as one process fed every turn
                                  where the plug-in drives one (the continuous history's own body)
  what both runs agree on is the profile; what differs (ids, timestamps) is listed as unstable

verbatim to                       reads the profile, and one per model string the session's request index records
verbatim request                  derived from the profile; served under a history only where the build's derived
                                  request equalled the probe's after the slots, the unstable spans, the leaves the
                                  launcher owns, and a batch's order (the resumed one at a resume, the continuous
                                  one at the probe's own later turns), else it refuses and names the open kinds
verbatim request --live           the real binary, exact by construction
```

The cache's tree, under `$XDG_CACHE_HOME/verbatim`, else `~/.cache/verbatim` on Linux and macOS and `%LOCALAPPDATA%\verbatim` on Windows:

```text
profiles/<harness>@<version>/
  <model>.json                   one profile per model string
  <model>@<provider>.json        the same under a provider the harness declares
kept/<harness>@<version>/
  <model>/                       `--keep`: evidence/ of the build
  <model>@<provider>/            the same under a provider
binaries/<harness>@<version>/    fetched once, reused by later builds and runs
```

A fetch writes into a sibling of its `binaries/` folder and renames it into place, so a failed fetch leaves nothing there and two runs fetching one version at once keep the folder one of them placed. Nothing under `binaries/` is copied into a profile, an artifact, the package, or `kept/`: a profile names its binary's path, and `profile build --keep` keeps the build's evidence alone.

A harness whose version pins none of what it fetches (the example's shipped program, which every version runs) names the digest of what it writes, kept in the folder's record, so a folder fetched before the program changed is fetched again the next time a build or live run asks for the binary.

## Harnesses

| Harness       | `version` (verified) | `to` (ATIF to session)     | `from` (session to ATIF)   | `request` (next turn)                           | `models` (gated)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ------------- | -------------------- | -------------------------- | -------------------------- | ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `claude-code` | `2.1.358`            | [yes](gaps/claude-code.md) | [yes](gaps/claude-code.md) | [`--live`; derived served](gaps/claude-code.md) | `claude-opus-4-7`, `claude-opus-4-6`, `claude-sonnet-4-6`, `claude-haiku-4-5`, `claude-haiku-4-5-20251001`, `claude-opus-4-5`, `claude-opus-4-5-20251101`, `claude-fable-5`, `claude-mythos-5`, `claude-opus-5`, `claude-opus-4-8`, `claude-mythos-5-1`, `claude-sonnet-5-6`, `claude-sonnet-5-5`, `claude-fable-5-2`, `claude-mythos-5-2`, `claude-opus-5-6`, `claude-opus-5-5`, `claude-haiku-5-5`, `claude-fable-5-1`, `claude-sonnet-5`                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `codex`       | `0.180.0`            | [yes](gaps/codex.md)       | [yes](gaps/codex.md)       | [`--live`; derived served](gaps/codex.md)       | `gpt-6.3-astra`, `gpt-6.2-sol`, `gpt-6.2-astra`, `gpt-6.1-terra`, `gpt-6.1-sol`, `gpt-6-astra`, `gpt-6-sol`, `gpt-6-luna`, `gpt-5.6-sol`, `gpt-5.6-terra`, `gpt-5.6-luna`, `gpt-5.5`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `opencode`    | `2.7.0`              | [yes](gaps/opencode.md)    | [yes](gaps/opencode.md)    | [`--live`; derived served](gaps/opencode.md)    | `claude-opus-5-6`, `claude-sonnet-5-6`, `claude-haiku-5-5`, `claude-opus-5-5`, `claude-sonnet-5-5`, `claude-fable-5-2`, `claude-mythos-5-2`, `claude-fable-5-1`, `claude-mythos-5-1`, `claude-fable-5`, `claude-mythos-5`, `claude-opus-5`, `claude-sonnet-5`, `claude-opus-4-8`, `claude-opus-4-7`, `claude-opus-4-6`, `claude-sonnet-4-6`, `claude-haiku-4-5`, `claude-haiku-4-5-20251001`, `claude-opus-4-5`, `claude-opus-4-5-20251101`, `gemini-4-carbon`, `gemini-4-hydrogen`, `gemini-4-neon`, `gemini-helium`, `gemini-4-argon`, `gemini-3.8-flash`, `gemini-3.7-flash`, `gemini-3.6-flash`, `gemini-3.5-flash`, `gemini-3.1-flash-lite`, `gemini-3.1-pro`, `gemini-3.1-pro-preview`, `gpt-6.3-astra`, `gpt-6.2-astra`, `gpt-6.2-sol`, `gpt-6.1-sol`, `gpt-6.1-terra`, `gpt-6-astra`, `gpt-6-luna`, `gpt-6-sol`, `gpt-5.6-luna`, `gpt-5.6-sol`, `gpt-5.6-terra`, `gpt-5.5` |
| `antigravity` | `1.6.7`              | [yes](gaps/antigravity.md) | [yes](gaps/antigravity.md) | [`--live`; derived served](gaps/antigravity.md) | `gemini-4-argon`, `gemini-4-carbon`, `gemini-4-hydrogen`, `gemini-4-neon`, `gemini-3.8-flash`, `gemini-3.7-flash`, `gemini-3.6-flash`, `gemini-3.5-flash`, `gemini-helium`, `gemini-3.1-flash-lite`, `gemini-3.1-pro-preview`, `gemini-3.1-pro`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

The `models` cells are each harness's own catalog at the pin, never an endpoint's: claude-code, codex and antigravity list the models their harness's own published list names in service, never one account's, and opencode lists the union of those three under its wire rule; `bun run pins:catalog <harness>` reads each ([CONTRIBUTING](https://github.com/Vivswan/verbatim/blob/main/CONTRIBUTING.md)'s pins paragraphs).

The gate is the profile a build writes: each `open` row names the history it applies to, derived `request` under a history is served while no row names it or both, and it refuses naming the kinds otherwise.

Claude Code's request follows the model string it is asked for (GAPS `model-string`), so its profile is built under the exact string a request names and serves that string alone.

One trajectory file serves every harness: `trajectory.agent.model` is the recorded model and `request --model` the model under test. Each writer keeps the recorded model where its store has a line for it: a step naming its own model keeps that, and codex writes it on the turn context each user turn opens (a response's own rides its usage record), refusing it where no turn opens (gone under `--drop-unsupported`).

The switch from the recorded model is each harness's own: antigravity announces it, codex announces it in a `<model_switch>` developer item on an ordinary window and refuses by name where the announcement is unmeasured (their `model-switch` rows in GAPS.md), claude-code and opencode derive under the new string (claude-code's `prompt-snapshot` row).

OpenCode's request follows the model string too, and the wire follows the provider entry the session runs under (GAPS `wire`): the entry's package, from the user's configuration over the catalog the binary carries, picks Anthropic Messages, OpenAI Responses, or Chat Completions, and the prompt file and tool list follow the model id (GAPS `model-string`).

Name the provider in the model string, `--model <provider>/<id>[#variant]`, as opencode spells a model reference: the provider before the first `/` is the one the request runs under (a recorded model naming none takes it, one naming its own keeps it) and the string past it the model under test; `--model <id>[#variant]` runs under the session's provider, a gpt id under `anthropic` in Messages, the harness's own.

An entry of the user's own (a gateway under a name of their choosing) derives through the profile of the catalog row speaking its package, its configured headers on the head, its base URL and key never in the request.

A session under another catalog entry than the launcher's own (`anthropic`) is refused by name at the request until the plug-in declares a profile under it; an entry of the user's own is served through the catalog row speaking its package, and refused by name where no profile identity speaks it (GAPS `wire`).

The body itself is spelled by OpenCode's own request compiler (`@opencode/ai` 2.7.0, the package the binary ships), so the derive builds the harness's canonical message list and no table of provider spellings (GAPS `dialect-spelling`).

GAPS.md records what the builds measured, and each harness's `open` list there holds what stayed open at the versions measured. `--live`, `--check`, and `--map --live` run the real binary, and `--compact` has a live route on all four.

The `version` cell is the version the plug-in is verified at: the one its shapes were measured at, which the release tier runs (tests/e2e/release/pins.json) and the CLI's refusals and notices name (`the verified version is <name>@<version>`), so a caller never reads GAPS.md for it; the nightly's bump moves it with the pin.

The `request` cell above follows that measurement: the release tier builds each harness's profiles at its verified version, under the probe name, and under each string its `models` cell lists, each under its family's route (the provider identity the family names in the pins, else the launcher's own), one job each, and a job fails when the cell says derived is served and its profile is not exact.

The reverse, a cell saying off while every profile is exact, is held by a whole run of the tier, which has every profile at once.

The `models` cell lists the strings the tiers build beyond the probe name (tests/e2e/release/pins.json). The release gate builds each family's first string; the nightly run, and a push to main whose pins file no green catalog build has seen, build every listed string. Under each, the derived request's query, headers, and body must equal the live request's on the probe suite, inside the fence, at the verified version.

Any other string builds its own profile on first use (`profile build --model` builds it ahead). Derived `request` under a history is refused until no open row of that profile names it; `--live` and `--check` run either way.

A string the harness shows an id under (antigravity's catalog labels, measured into the profile's `model_labels`) runs under that id: the id's profile is the one `profile build` stores, asked under either string, and the one the gate reads and serves, for the derive, `--live` and `--check` alike; a label under several ids refuses naming them ([model-labels](gaps/antigravity.md)).

A harness that sends another request shape under one of its own provider identities (Codex under its built-in `openai` provider, which a ChatGPT login runs) gets a profile under that provider too, built on first use for a trajectory whose agent names it (`profile build --provider` builds it ahead); GAPS names each such provider under its harness.

A derived request carries the tools the trajectory's agent declares, as the session recorded them, an MCP tool of a server the launch does not serve included: the profile supplies the framing, the session the tools. A check compares the tool list leaf by leaf, nothing set aside; each harness's `declared-tools` row in GAPS.md says where its store carries the declaration.

ATIF v2.0 is read and written; v1.8 is read. A trajectory's `status` is derived from its last step's stop reason, as the spec's reference derives it, unless the store's kept end state settles it (codex's end event); `to` and `request` refuse a declared value other than the one the session gives back, naming both values and the way out.

[GAPS.md](GAPS.md) says, per harness, what is filled by rule, what varies run to run, what is open, and what no run has verified. [CONTRIBUTING.md](https://github.com/Vivswan/verbatim/blob/main/CONTRIBUTING.md) says how to work in the repository and how a harness is added.
