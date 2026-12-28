# verbatim

verbatim converts an agent trajectory ([ATIF](https://github.com/harbor-framework/atif)) into a coding-agent harness's own session, reads a harness session back into ATIF, and returns the request that harness sends to the model at the next turn, without running the agent live and without calling a model.

```bash
npx -y @vivswan/verbatim --help
```

One trajectory in, the next-turn request out:

```bash
verbatim request claude-code --atif run.atif.jsonl --turn "continue"
```

```json
{
  "harness": { "name": "claude-code", "version": "2.1.0" },
  "model": "claude-sonnet-4-5",
  "system": "You are Claude Code, ...",
  "tools": [
    { "name": "Read", "description": "Reads a file ...", "parameters": { "type": "object" } }
  ],
  "messages": [
    { "role": "user", "parts": [{ "type": "text", "text": "Rename the config loader." }] },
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
    { "role": "user", "parts": [{ "type": "text", "text": "continue" }] }
  ],
  "params": { "max_tokens": 32000 }
}
```

The output above is a hand-written example, shortened: a real one carries the harness's whole system prompt and every tool definition as the harness sends them, and `request --as` renders it in a provider's wire shape instead of this neutral one.

`params` holds the settings the dialects share: `max_tokens`, `stream`, `reasoning`, and `temperature`, which the two OpenAI dialects take. Any other provider key rides in the nearest record's `extras`, so a rendered body differs from the parsed one only in key order.

The Anthropic Messages API (version 2026-10-21) takes no sampling parameters. A `temperature`, `top_k`, or `top_p` on an Anthropic body stays in `params.extras` and renders back unchanged, and a `temperature` set on the neutral record renders in the OpenAI shapes alone.

| Command                      | In                                  | Out                                                                     |
| ---------------------------- | ----------------------------------- | ----------------------------------------------------------------------- |
| `verbatim to <harness>`      | an ATIF file                        | the harness's session, written into a harness home its own resume finds |
| `verbatim from <harness>`    | a session in a harness home         | an ATIF file, with a `blobs/` directory or a `.atif.tar.zst` beside it  |
| `verbatim request <harness>` | an ATIF file and the next user turn | the request the harness sends to the model, as JSON                     |

ATIF v2.0 is read and written; v1.8 is read.

`to` and `request` read a profile that verbatim builds once per harness version from the harness binary installed on your machine, on first use or ahead of time with `verbatim prefetch <harness>`. That one build runs the harness twice in a sandbox with a recorder in the model's place: what the two runs agree on is the profile, and what differs between them (ids, timestamps) is listed as unstable.

A derived `request` is served only where that build showed it byte-equal to the live request. Otherwise `request` refuses, names the open gap kinds, and `request --live` runs the real binary instead.

| Harness       | to                                 | from                       | request                            |
| ------------- | ---------------------------------- | -------------------------- | ---------------------------------- |
| `claude-code` | [yes](GAPS.md#claude-code)         | [yes](GAPS.md#claude-code) | [yes](GAPS.md#claude-code)         |
| `codex`       | [yes](GAPS.md#codex)               | [yes](GAPS.md#codex)       | [yes](GAPS.md#codex)               |
| `opencode`    | [yes](GAPS.md#opencode)            | [yes](GAPS.md#opencode)    | [see GAPS.md](GAPS.md#opencode)    |
| `antigravity` | [see GAPS.md](GAPS.md#antigravity) | [yes](GAPS.md#antigravity) | [see GAPS.md](GAPS.md#antigravity) |

[GAPS.md](GAPS.md) lists, per harness, what is filled by rule, what varies run to run, what is still open, and what no run has verified. [CONTRIBUTING.md](https://github.com/Vivswan/verbatim/blob/main/CONTRIBUTING.md) says how to work in the repository and how a harness is added.
