// The example's probe: a bare session first, whose workspace holds no file, so the prompt the build captures is the
// base one; then a placed session, whose workspace holds an AGENTS.md the script folds into its prompt and the
// file its tool call reads, walking user text, model text, one tool call with its result, one more user turn,
// and a compaction.

import type { ProbeSuite } from "../../../profile/probe/runner/records.ts";

const NOTES_FILE = "notes.txt";
const NOTES_TEXT = "Milk, eggs, bread.\n";

/** The example's probe, bare before placed. */
export const probe: readonly ProbeSuite[] = [
  {
    name: "bare",
    steps: [
      { type: "user", text: "Say hello." },
      { type: "model", text: "Hello.", tool_calls: [] },
      { type: "compact" },
    ],
    files: () => [],
  },
  {
    name: "placed",
    steps: [
      { type: "user", text: "Say hello." },
      { type: "model", text: "Hello.", tool_calls: [] },
      { type: "user", text: `What does ${NOTES_FILE} say?` },
      {
        type: "model",
        text: "Reading it.",
        tool_calls: [
          {
            name: "read_file",
            arguments: { path: NOTES_FILE },
            expect: { result_contains: NOTES_TEXT.trim() },
          },
        ],
      },
      { type: "model", text: "It lists milk, eggs, and bread.", tool_calls: [] },
      { type: "user", text: "Thanks, that is all." },
      { type: "model", text: "You are welcome.", tool_calls: [] },
      { type: "compact" },
    ],
    files: () => [
      { root: "workspace", path: "AGENTS.md", text: "Keep every answer under ten words.\n" },
      { root: "workspace", path: NOTES_FILE, text: NOTES_TEXT },
    ],
  },
];
