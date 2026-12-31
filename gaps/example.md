## example

The template plug-in, a script in the package that the unit tier builds in place of a real harness; tests/profile/build/build.test.ts holds this section's settled rows to the build, and the release tier's own helper test (tests/e2e/helpers/listed.test.ts) holds every kind the build reports to a row, as the tier holds the other sections, so a plug-in copied from the example starts with the contract in place.

### slots

- `model` the model id the script asks for, the one slot its prompt and request carry; the settings member's `/scratch_directory` operation carries `{cwd}`, the workspace the derive fills as a file applies it, an operation's marker and no slot row

### unverified

- `wrapping` the build reads fewer than two distinct tool results to take a framing from, as every build of the script reports
- `bound-workspace` a workspace AGENTS.md that is a link to a target outside the tree: the derive follows it as the user's machine does; bwrap and `unshare` carry a target outside the entries they make fresh (the claim's top-level entry and the covered `/tmp`, GAPS.md's fresh-entry rule), every fence one a configured bind carries, the container nothing else, so `--check` differs on such a workspace until the fence carries it

### settled

- `settings-files` the build reads the example's published schema against the script's bytes and probes each key in the files the script reads: `greeting` and `scratch_directory` set the request's metadata, `hide_tools` takes tools off the list, `retries` reads quiet and the script refuses it under 1, `verbose` reads quiet, `unknown_to_binary` is absent; the derive applies the measured ops, and a key the surface lacks, a value the build did not probe, or one the script refused refuses by name pointing at `--live` (tests/profile/build/build.test.ts holds each)
- `declared-tools` the file carries `agent.tools`, so the derived request offers the declared tools as listed and as recorded, the script's definition filling what a declaration of its own tool lacks, the profile's list where the file declares none; the live script offers its own and the home's tools file's, so a check counts a declared tool the script lacks as tools drift; one the file offers compares exactly
  - tests/api/request/request.test.ts plants `run_shell`, which the script lacks, and `list_files`, which a tools file offers, once as declared and once with a drifted description, an entry under `body.tools`
- `home-owned` `tools`: the one class the template declares: the tool definitions the home's tools file adds beside the script's own, which the derive clones from the profile, so a difference there is the home's; verify.test.ts plants the file and the check row counts it with exit 0, and a planted prompt change still fails as drift
- `external-runs` the script starts the command `.example/hooks.json` names under `SessionStart` outside the process (`/bin/sh -c` in the workspace, each live turn that makes a model call), and its output ends the prompt after the AGENTS.md text; the derive refuses the file by name as `ExternalRunError`, pointing at `--live`; a file of another shape, or a command exiting otherwise than 0, refuses by name; the tests hold both sides
- `continuous-history` `request --history continuous` clones from the process body the build keeps of the script's `--turns` mode (one JSON-encoded text per line of stdin, so a text with newlines is one turn; `done` per turn), whose requests carry `metadata.user_id` `one process` and nothing else a resume's lack; the build holds the derive to that process's own later turns (tests/profile/build/build.test.ts)
- `atif-fields` the file holds the document as the ATIF writer spells it, less the one field its compaction record has no place for; `to` refuses it by its path before anything is written, and `--drop-unsupported` drops it (write.test.ts holds the read-back to the member less that path):
  - on a compaction: `tokens_before`, the count the script never measures
- `string-limit` the file holds the session as one JSON string, the one store that does, so a document the runtime cannot spell as one string (node builds none past 0x1fffffe8 characters) is refused by name with that limit, and a blob whose base64 alone passes it by its digest, nothing created; tests/scripts/build/large-session.test.ts measures both under the built CLI, where the shipped stores take the same user text row by row
- `probe-only` none: `EXAMPLE_ENDPOINT`, `EXAMPLE_KEY`, `EXAMPLE_KEY_HEADER`, `EXAMPLE_HEADERS`, and `EXAMPLE_MODEL` are the endpoint's and the model's on both runs; the script has no context knob
- `key-header` the script sends `EXAMPLE_KEY` under the header `EXAMPLE_KEY_HEADER` names, `x-api-key` bare or `authorization` as `Bearer`; script.test.ts reads each off the recorder's credential names
