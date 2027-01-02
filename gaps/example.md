## example

The template plug-in, a script in the package that the unit tier builds in place of a real harness; tests/profile/build/build.test.ts holds this section's settled rows to the build, and the release tier's own helper test (tests/e2e/helpers/listed.test.ts) holds every kind the build reports to a row, as the tier holds the other sections, so a plug-in copied from the example starts with the contract in place.

### slots

- `model` the model id the script asks for, the one slot its builds find

### unverified

- `wrapping` the build reads fewer than two distinct tool results to take a framing from, as every build of the script reports
- `bound-workspace` a workspace AGENTS.md that is a link to a target outside the tree: the derive follows it as the user's machine does, the launch declares the target at its real place (`configuredPaths`) and every fence binds it read-only there, so `--check` reads the same bytes; still uncovered: the directory a link text passes through by `..`, which nothing declares (a spelling under the solo-tool rule)

### settled

- `read-paths` what the derive reads for a request laid in the workspace `/home/example/project` and the user home `/home/example`, as the library's `readings` lists it and the sandbox lays a live run from it: under each directory relative to it, elsewhere absolute; a location the placement's own configuration names, or a folder that stands there, adds its entries (readings.test.ts holds the list to the derive's reads and to these spans):
  - under the workspace: `AGENTS.md`
  - under the user home: `.example/tools.json`, `.example/hooks.json`
- `declared-tools` the file carries `agent.tools`, so the derived request offers the declared tools as listed and as recorded, the script's definition filling what a declaration of its own tool lacks, the profile's list where the file declares none; the live script offers its own and the home's tools file's, so a check counts a declared tool the script lacks as tools drift; one the file offers compares exactly
  - tests/api/request/request.test.ts plants `run_shell`, which the script lacks, and `list_files`, which a tools file offers, once as declared and once with a drifted description, an entry under `body.tools`
- `home-owned` `tools`: the one class the template declares: the tool definitions the home's tools file adds beside the script's own, which the derive clones from the profile, so a difference there is the home's; verify.test.ts plants the file and the check row counts it with exit 0, and a planted prompt change still fails as drift
- `external-runs` the script starts the command `.example/hooks.json` names under `SessionStart` outside the process (`/bin/sh -c` in the workspace, each live turn that makes a model call), and its output ends the prompt after the AGENTS.md text; the derive refuses the file by name as `ExternalRunError`, pointing at `--live`; a file of another shape, or a command exiting otherwise than 0, refuses by name; the tests hold both sides
- `continuous-history` `request --history continuous` clones from the process body the build keeps of the script's `--turns` mode (one JSON-encoded text per line of stdin, so a text with newlines is one turn; `done` per turn), whose requests carry `metadata.user_id` `one process` and nothing else a resume's lack; the build holds the derive to that process's own later turns (tests/profile/build/build.test.ts)
- `atif-fields` the file holds the document as the ATIF writer spells it, less the one field its compaction record has no place for; `to` refuses it by its path before anything is written, and `--drop-unsupported` drops it (write.test.ts holds the read-back to the member less that path):
  - on a compaction: `tokens_before`, the count the script never measures
- `symlink-out` the script reads the workspace's AGENTS.md through a link out of the workspace, and the derive reads it through the placement's view: this host's placement follows the link to the host's file, which the launch declares and the fence binds read-only; a fence's table shows the tree bound at the claim, so the link resolves inside the fence
  - held by test: a derive over a fence's table whose fresh entry hides the target quotes nothing, one carrying the target at its spelling quotes its text
- `string-limit` the file holds the session as one JSON string, the one store that does, so a document the runtime cannot spell as one string (node builds none past 0x1fffffe8 characters) is refused by name with that limit, and a blob whose base64 alone passes it by its digest, nothing created; tests/scripts/build/large-session.test.ts measures both under the built CLI, where the shipped stores take the same user text row by row
- `probe-only` none: `EXAMPLE_ENDPOINT`, `EXAMPLE_KEY`, `EXAMPLE_KEY_HEADER`, `EXAMPLE_HEADERS`, and `EXAMPLE_MODEL` are the endpoint's and the model's on both runs; the script has no context knob
- `key-header` the script sends `EXAMPLE_KEY` under the header `EXAMPLE_KEY_HEADER` names, `x-api-key` bare or `authorization` as `Bearer`; script.test.ts reads each off the recorder's credential names
