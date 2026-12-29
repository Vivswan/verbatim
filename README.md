# verbatim

Agent trajectories ([ATIF](https://github.com/harbor-framework/atif)) to and from a coding agent's own session, and the exact request that agent would send next. No agent runs live and no model is called.

```text
ATIF file               --to-->       harness session      (Claude Code, Codex, OpenCode, Antigravity)
ATIF file               <--from--     harness session
ATIF file + next turn   --request-->  the request the harness sends to the model
```

```bash
npx -y @vivswan/verbatim --help
```

```ts
import { request, resolveHarness } from "@vivswan/verbatim";

const harness = await resolveHarness({ harness: { name: "claude-code" } });
const next = await request({
  harness,
  atif: "run.atif.jsonl",
  turn: { type: "user", text: "continue" },
});
```

The library offers one function per command and per mode of one (`request --live` is `live: true`), each taking one options record and returning one result record; the two listings, `harnesses` and `inventory`, take none and `harnesses` returns the list itself, `serializeAtif` returns bytes, and `writeAtif` returns nothing.

A settled harness from `resolveHarness` is what the operations that run or read a version take, so a caller settles once; `src/api/index.ts` is the whole surface.

| Command                                                         | In                          | Out                                                            |
| --------------------------------------------------------------- | --------------------------- | -------------------------------------------------------------- |
| `verbatim to <harness> --atif run.atif.jsonl --home H`          | ATIF                        | the session, in a home the harness resumes                     |
| `verbatim from <harness> --home H --out run.atif.jsonl`         | a session in a harness home | ATIF, with a `blobs/` directory or a `.atif.tar.zst` beside it |
| `verbatim request <harness> --atif run.atif.jsonl --turn "..."` | ATIF and a turn             | the next request, as JSON                                      |

`request` derives for a placement of three roots. `--home` is the harness's own home (its config directory, or the home its store hangs from) and defaults to its place under `--os-home`, the `HOME` the harness reads its `~/...` paths by; `--workspace` is the session's cwd.

`--os-home` and `--workspace` default to new temp directories, so a real home enters a request only when named: `verbatim request codex --atif run.atif.jsonl --turn "continue" --home ~/.codex --os-home ~`.

`to` refuses by default any field the harness's store cannot carry, naming every such field at once by its path from the root trajectory down (`agent.identifier`, `steps[4].metrics.cost_usd`, `steps[2].extensions["com.example.other"]`, another record whole as `trajectories[1]`) and writing nothing; `verbatim to <harness> --atif run.atif.jsonl --home H --drop-unsupported` drops exactly those fields, writes the session, and lists each dropped path on stderr. Each harness's `atif-fields` row in [GAPS.md](GAPS.md) names what it cannot carry.

Hand-written example, shortened:

```bash
verbatim request claude-code --atif run.atif.jsonl --turn "continue"
```

```json
{
  "harness": { "name": "claude-code", "version": "2.1.0" },
  "model": "claude-sonnet-4-5",
  "system": [{ "text": "You are Claude Code, ...", "origin": { "from": "prompt" } }],
  "tools": [
    { "name": "Read", "description": "Reads a file ...", "parameters": { "type": "object" } }
  ],
  "messages": [
    {
      "role": "user",
      "parts": [{ "type": "text", "text": "Rename the config loader." }],
      "origin": { "from": "step", "step": 1 }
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
      ],
      "origin": { "from": "action", "step": 2, "action": "call_1" }
    },
    {
      "role": "user",
      "parts": [
        {
          "type": "tool_result",
          "call_id": "call_1",
          "parts": [{ "type": "text", "text": "export function loadConfig() ..." }]
        }
      ],
      "origin": { "from": "action", "step": 2, "action": "call_1" }
    },
    {
      "role": "user",
      "parts": [{ "type": "text", "text": "continue" }],
      "origin": { "from": "turn" }
    }
  ],
  "params": { "max_tokens": 32000 }
}
```

A real one carries the whole system prompt and every tool as the harness sends them. `request --as` renders a provider's shape instead (`wire`, `anthropic`, `openai-responses`, or `openai-chat`); the wire is the provider's bytes alone.

Every message and system block of a derived request names what it was rendered from in `origin`: the ATIF step, one call of it (a message that is exactly one call or one result), the turn, or a block the harness puts in (a reminder, the system turn), which an injected part names by its kind too.

`request --map` (`requestMap` in the library) prints that mapping instead of the request: a line per system block, per message, and per part with a place of its own.

With `--live` it maps the real binary's request back through the derived request for the same placement, each message by the derived one it pairs with in sequence: the same message, else the one agreeing in side, part kinds, and calls (anywhere when it has calls, in its gap when it has none), the closest in text first.

A live message with no such pair maps by its call ids and the order where a derived message of its side left over in the same gap stands against it (a call the trajectory holds claims it first, a result by such a call alone, then a text by its closeness; an empty item claims nothing), and has no step where nothing does.

System blocks pair by sequence by their texts alone, the same, else the closest in the gap, none with nothing in common, and nothing stands against a block. Without a derived request every message maps by its call ids and the order:

```text
system[0]    the profile's prompt
messages[0]  step 1
messages[1]  step 2, action call_1
messages[2]  step 2, action call_1
messages[3]  the turn
```

`request --check` runs the derived and the live request and prints what differs between them on the wire, a difference inside an aligned message headed by the step it came from, one outside any (a message only the live request holds) by its path alone:

```text
--- messages[2].content[0].content (step 2, action call_1)	derived
+++ messages[2].content[0].content (step 2, action call_1)	live
```

`params` holds what the dialects share: `max_tokens`, `stream`, `reasoning`, and `temperature`, which the two OpenAI dialects take; any other provider key rides in the nearest record's `extras`, so a rendered body differs from the parsed one only in key order.

The Anthropic Messages API (version 2026-10-21) takes no sampling parameters: a `temperature`, `top_k`, or `top_p` on an Anthropic body stays in `params.extras` and renders back unchanged, and a neutral `temperature` renders only in the OpenAI shapes.

## How the request is exact

```text
verbatim prefetch <harness>    builds the profile once per harness version, from the harness binary installed
                               on your machine, ahead of time or on the first `to` or `request`
  the harness runs twice in a sandbox, a recorder playing the model
  what both runs agree on is the profile; what differs (ids, timestamps) is listed as unstable

verbatim to                    reads the profile
verbatim request               derived from the profile; served only where the build proved it byte-equal to live,
                               else it refuses and names the open gap kinds
verbatim request --live        the real binary, exact by construction
```

## Harnesses

| Harness       | `to` (ATIF to session)             | `from` (session to ATIF)   | `request` (next turn)              |
| ------------- | ---------------------------------- | -------------------------- | ---------------------------------- |
| `claude-code` | [yes](GAPS.md#claude-code)         | [yes](GAPS.md#claude-code) | [see GAPS.md](GAPS.md#claude-code) |
| `codex`       | [yes](GAPS.md#codex)               | [yes](GAPS.md#codex)       | [see GAPS.md](GAPS.md#codex)       |
| `opencode`    | [yes](GAPS.md#opencode)            | [yes](GAPS.md#opencode)    | [see GAPS.md](GAPS.md#opencode)    |
| `antigravity` | [see GAPS.md](GAPS.md#antigravity) | [yes](GAPS.md#antigravity) | [see GAPS.md](GAPS.md#antigravity) |

ATIF v2.0 is read and written; v1.8 is read. [GAPS.md](GAPS.md) says, per harness, what is filled by rule, what varies run to run, what is open, and what no run has verified. [CONTRIBUTING.md](https://github.com/Vivswan/verbatim/blob/main/CONTRIBUTING.md) says how to work in the repository and how a harness is added.
