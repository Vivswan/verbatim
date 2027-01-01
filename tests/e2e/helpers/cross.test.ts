// The cross member's pieces against hand-written suites and documents: the opening suite is one segment, the earlier
// of two user turns that script a call, with that suite's files; a session counts only with an answered call and
// text of its own; the session's texts are its own turns' after the last compaction, injected parts aside; and a
// request lacking one of them in a text part is caught, a tool's argument or result not standing in.
import { expect, setDefaultTimeout, test } from "bun:test";
import { type Action, VERBATIM_EXTENSION_NAMESPACE } from "../../../src/atif/document/records.ts";
import type { ProbeSuite, ToolCall } from "../../../src/profile/probe/runner/records.ts";
import { segmentsOf } from "../../../src/profile/probe/runner/segments.ts";
import { documentWith } from "../../harnesses/example/harness/fixtures.ts";
import { STORE_CAP } from "../../helpers/host/constants.ts";
import {
  incompleteSession,
  missingTexts,
  openingSuite,
  pinnedOutcome,
  sessionTexts,
} from "./cross.ts";

setDefaultTimeout(STORE_CAP);

const PLACEMENT = {
  home: "/tmp/home/.example",
  userHome: "/tmp/home",
  workspace: "/tmp/work",
  tree: "/tmp/work",
};
const CALL: ToolCall = { name: "read", arguments: {}, expect: { result_contains: "x" } };
const MUTE: ProbeSuite = {
  name: "mute",
  steps: [
    { type: "user", text: "Say hello." },
    { type: "model", text: "Hello.", tool_calls: [] },
  ],
  files: () => [{ root: "workspace", path: "mute.txt", text: "mute\n" }],
};
const CALLING: ProbeSuite = {
  name: "calling",
  steps: [
    { type: "user", text: "Say hello." },
    { type: "model", text: "Hello.", tool_calls: [] },
    { type: "user", text: "Read first." },
    { type: "model", text: "Reading.", tool_calls: [CALL] },
    { type: "model", text: "Read.", tool_calls: [] },
    { type: "user", text: "Read second." },
    { type: "model", text: "Reading again.", tool_calls: [CALL] },
  ],
  files: () => [{ root: "workspace", path: "notes.txt", text: "x\n" }],
};

test("the opening suite is one segment, the earlier user turn whose replies script a call, with its suite's files", () => {
  const suite = openingSuite({ name: "p", probe: () => [MUTE, CALLING] }, "probe-model");

  // The whole segment, its call with its arguments and expectation and the reply after it, reaches the runner.
  expect(suite.steps).toEqual(CALLING.steps.slice(2, 5));
  expect(segmentsOf(suite)).toHaveLength(1);
  expect(suite.files(PLACEMENT)).toEqual(CALLING.files(PLACEMENT));
  expect(() => openingSuite({ name: "p", probe: () => [MUTE] }, "probe-model")).toThrow(
    "no probe suite of p scripts a tool call after a user turn",
  );
});

test("a session's texts are its user and agent texts after the last compaction, injected parts and blanks aside", () => {
  const document = documentWith([
    { source: "user", content: [{ type: "text", text: "before" }] },
    { source: "agent", compaction: { trigger: "auto", summary: "s" } },
    {
      source: "user",
      content: [
        {
          type: "text",
          text: "injected",
          extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { injected: { kind: "reminder" } } },
        },
        { type: "text", text: "Read it." },
        { type: "text", text: "  " },
      ],
    },
    { source: "system", content: [{ type: "text", text: "system" }] },
    {
      source: "agent",
      content: [
        { type: "text", text: "Reading it." },
        { type: "action", action_id: "c" },
      ],
    },
  ]);

  expect(sessionTexts(document)).toEqual(["Read it.", "Reading it."]);
});

test("a session counts with an answered call and text of its own, and is named for what it lacks", () => {
  const call: Action = { action_id: "c", name: "read", arguments: {} };
  const answered: Action = { ...call, output: [{ type: "text", text: "out" }] };
  const asked = { source: "user", content: [{ type: "text", text: "Read it." }] } as const;
  expect(
    incompleteSession(documentWith([asked, { source: "agent", actions: [answered] }])),
  ).toBeUndefined();
  expect(incompleteSession(documentWith([asked, { source: "agent", actions: [call] }]))).toBe(
    "the session holds no call with an output",
  );
  expect(incompleteSession(documentWith([{ source: "agent", actions: [answered] }]))).toBe(
    "the session holds no text of its own",
  );
});

test("the texts a request lacks in its text parts are named, a tool's argument or result standing in for none", () => {
  const request = {
    messages: [
      { role: "user", parts: [{ type: "text", text: "<wrapped>Read it.</wrapped>" }] },
      {
        role: "assistant",
        parts: [{ type: "tool_call", id: "c", name: "read", arguments: { note: "Reading it." } }],
      },
      {
        role: "user",
        parts: [{ type: "tool_result", call_id: "c", parts: [{ type: "text", text: "Done." }] }],
      },
    ],
  };

  expect(missingTexts(request, ["Read it."])).toEqual([]);
  expect(missingTexts(request, ["Read it.", "Reading it.", "Done."])).toEqual([
    "Reading it.",
    "Done.",
  ]);
  expect(missingTexts({ messages: "none" }, ["Read it."])).toEqual(["Read it."]);
});

test("a pin is met by its refusal as a whole line alone; a conversion and another refusal fail and say which", () => {
  const pinned = "no trajectory in the document";
  expect(pinnedOutcome(pinned, { code: 1, stderr: `verbatim to: ${pinned}\n` })).toEqual({
    outcome: "refused",
  });
  expect(
    pinnedOutcome(pinned, {
      code: 1,
      stderr: `verbatim to: dropped steps[1].stop_reason: no field\nverbatim to: ${pinned}\n`,
    }),
  ).toEqual({ outcome: "refused" });
  expect(pinnedOutcome(pinned, { code: 0, stderr: "" })).toEqual({
    outcome: "failed",
    failure: `the pair converted, yet a refusal is pinned for it: ${pinned}`,
  });
  expect(pinnedOutcome(pinned, { code: 1, stderr: "verbatim to: another refusal\n" })).toEqual({
    outcome: "failed",
    failure: "the refusal is not the pinned one:\nverbatim to: another refusal\n",
  });
  // The message as a substring of a longer line is no match.
  expect(
    pinnedOutcome(pinned, { code: 1, stderr: `verbatim to: ${pinned} at steps[2]\n` }).outcome,
  ).toBe("failed");
});
