// One hand-authored profile every profile test starts from, with one-field overrides, so a test shows only the
// field it is about.
import type { Gap, Profile, ProfileFields } from "../../src/profile/store/records.ts";
import { profileOf } from "../../src/profile/store/records.ts";

/** The fields of a profile for `example@1.0.0` whose probe found the cwd, model, and date slots. */
export const EXAMPLE_FIELDS: ProfileFields = {
  harness: { name: "example", version: "1.0.0" },
  binary: "/opt/example/bin/example",
  os: "linux",
  built_at: "2026-01-02T10:00:00.000Z",
  probe_digest: "sha256:0000000000000000000000000000000000000000000000000000000000000000",
  fence: "none",
  prompt: {
    text: "You are example, working in {cwd} on {date}.\nModel: {model}.",
    slots: ["cwd", "model", "date"],
    unstable: [],
  },
  tools: [
    {
      type: "function",
      name: "read_file",
      description: "Read a file.",
      parameters: { type: "object", properties: { path: { type: "string" } } },
    },
  ],
  wrapping: {
    first_turn_prefix: [{ type: "text", text: "<context>workspace</context>" }],
    first_turn_suffix: [],
    tool_result: { prefix: "", suffix: "" },
    compaction_prompt: "Summarize the conversation so far.",
  },
  request: {
    turn: {
      model: "{model}",
      system: "You are example, working in {cwd} on {date}.",
      messages: [],
    },
    compact: null,
  },
  exemplars: { user: { type: "user", id: "", text: "" } },
  side_calls: [],
};

/** A profile from the example fields, exact unless an open gap is given, with the settled gaps given. */
export function exampleProfile(
  overrides: Partial<ProfileFields> = {},
  open: string[] = [],
  settled: Gap[] = [],
): Profile {
  return profileOf(
    { ...EXAMPLE_FIELDS, ...overrides },
    {
      slots: [{ kind: "cwd", note: "found" }],
      unstable: [],
      open: open.map((kind) => ({ kind, note: `${kind} differs` })),
      unverified: [],
      settled,
    },
  );
}
