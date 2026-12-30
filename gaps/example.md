## example

The template plug-in, a script in the package that the unit tier builds in place of a real harness; tests/profile/build.test.ts holds this section to the build as the end-to-end tier holds the others, so a plug-in copied from the example starts with the contract in place.

### settled

- `declared-tools` the file carries `agent.tools`, so a declared tool the derived request does not offer (the script offers `read_file` alone) is refused by name before anything is served (`MissingToolsError`), `--live` the way; tests/api/request.test.ts plants `run_shell` on the fresh member, and the CLI test holds the hint
- `home-owned` `tools`: the one class the template declares: the tool definitions the home's tools file adds beside the script's own, which the derive clones from the profile, so a difference there is the home's; verify.test.ts plants the file and the check row counts it with exit 0, and a planted prompt change still fails as drift
- `atif-fields` the file holds the document as the ATIF writer spells it, less the one field its compaction record has no place for; `to` refuses it by its path before anything is written, and `--drop-unsupported` drops it (write.test.ts holds the read-back to the member less that path):
  - on a compaction: `tokens_before`, the count the script never measures
- `string-limit` the file holds the session as one JSON string, the one store that does, so a document the runtime cannot spell as one string (node builds none past 0x1fffffe8 characters) is refused by name with that limit, and a blob whose base64 alone passes it by its digest, nothing created; tests/scripts/large-session.test.ts measures both under the built CLI, where the shipped stores take the same user text row by row
