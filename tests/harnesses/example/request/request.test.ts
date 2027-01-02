// The derivation is the example's half of "exact by construction": a step kind mapped to the wrong message, an
// action lost because its step did not mark it inline, an action's error flag dropped, a compaction that did not
// restart the history, a compaction turn without the profile's prompt, a listed text spelled without the marker the
// wire carries, a field of the live body dropped from the clone, or an empty user text sent on to the provider's
// refusal would each make derived and live disagree while both still parsed; the placement's AGENTS.md fold is
// pinned live, in the sandbox tests. Every message names the step it renders, the turn, or the call its result
// answers, and the one system block the profile's prompt, which `request --map` and `--check` read.
import { expect, setDefaultTimeout, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempDisposableSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import type { Step } from "../../../../src/atif/document/records.ts";
import { ExternalRunError } from "../../../../src/harnesses/contract/harness/harness.ts";
import type { Placement, Turn } from "../../../../src/harnesses/contract/records/records.ts";
import { EXAMPLE_COMPACTION_PROMPT } from "../../../../src/harnesses/example/harness/records.ts";
import { deriveRequest, messagesFor } from "../../../../src/harnesses/example/request/request.ts";
import type { Message, Origin, Part } from "../../../../src/request/records.ts";
import { placedAt } from "../../../helpers/contract/placement.ts";
import { ownProfile } from "../../../helpers/contract/profile-reads.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import {
  exampleProfile,
  HOOK_MARKER,
  hooksText,
  LIVE_REQUESTS,
  MARKER_COMMAND,
  REFUSED_HOOKS_FILES,
  sessionWith,
  writeHooksFile,
} from "../harness/fixtures.ts";

setDefaultTimeout(STORE_CAP);

const PROFILE = exampleProfile();
const THANKS: Turn = { type: "user", text: "Thanks." };
const LISTED = { type: "text" } as const;
const TURN: Origin = { from: "turn" };
// A placement whose workspace holds nothing: the prompt stays the base.
const BARE: Placement = placedAt("/nonexistent/home", "/nonexistent/workspace");

function user(text: string): Step {
  return { source: "user", content: [{ type: "text", text }] };
}

function step(step: number): Origin {
  return { from: "step", step };
}

function userMessage(text: string, origin: Origin): Message {
  return { role: "user", parts: [{ type: "text", text }], origin };
}

function listedText(text: string): Part {
  return { type: "text", text, extras: LISTED };
}

const READ_CALL: Part = {
  type: "tool_call",
  id: "call_1",
  name: "read_file",
  arguments: { path: "notes.txt" },
};

const READ_RESULT: Message = {
  role: "user",
  parts: [{ type: "tool_result", call_id: "call_1", parts: [{ type: "text", text: "Milk" }] }],
  origin: { from: "action", step: 2, action: "call_1" },
};

const READ_ACTION = {
  action_id: "call_1",
  name: "read_file",
  arguments: { path: "notes.txt" },
  output: [{ type: "text", text: "Milk" }],
} as const;

const READ_STEP: Step = {
  source: "agent",
  content: [
    { type: "text", text: "Reading it." },
    { type: "action", action_id: "call_1" },
  ],
  actions: [READ_ACTION],
};

const UNMARKED_STEP: Step = { source: "agent", actions: [READ_ACTION] };

const FAILED_STEP: Step = {
  source: "agent",
  content: [{ type: "action", action_id: "call_2" }],
  actions: [
    {
      action_id: "call_2",
      name: "run_shell",
      arguments: { command: "false" },
      output: [{ type: "text", text: "exit 1" }],
      errored: true,
    },
  ],
};

const COMPACTED: Step = {
  source: "system",
  compaction: { trigger: "manual", boundary: "replace", summary: "They read notes.txt." },
  content: [{ type: "text", text: "They read notes.txt." }],
};

const CASES: readonly [
  name: string,
  steps: readonly Step[],
  turn: Turn,
  messages: readonly Message[],
][] = [
  [
    "a user step, an agent step with a call, its result, a closing agent step, then the turn",
    [
      user("Open notes.txt"),
      READ_STEP,
      { source: "agent", content: [{ type: "text", text: "It says Milk." }] },
    ],
    THANKS,
    [
      userMessage("Open notes.txt", step(1)),
      { role: "assistant", parts: [listedText("Reading it."), READ_CALL], origin: step(2) },
      READ_RESULT,
      { role: "assistant", parts: [{ type: "text", text: "It says Milk." }], origin: step(3) },
      userMessage("Thanks.", TURN),
    ],
  ],
  [
    "an action its step never marked inline still becomes a call and a result",
    [user("Open notes.txt"), UNMARKED_STEP],
    THANKS,
    [
      userMessage("Open notes.txt", step(1)),
      { role: "assistant", parts: [READ_CALL], origin: READ_RESULT.origin },
      READ_RESULT,
      userMessage("Thanks.", TURN),
    ],
  ],
  [
    "an agent step with neither text nor calls sends no assistant message",
    [user("Open notes.txt"), { source: "agent", content: [] }],
    THANKS,
    [userMessage("Open notes.txt", step(1)), userMessage("Thanks.", TURN)],
  ],
  [
    "an errored action's result carries is_error",
    [user("Run false"), FAILED_STEP],
    THANKS,
    [
      userMessage("Run false", step(1)),
      {
        role: "assistant",
        parts: [
          { type: "tool_call", id: "call_2", name: "run_shell", arguments: { command: "false" } },
        ],
        origin: { from: "action", step: 2, action: "call_2" },
      },
      {
        role: "user",
        parts: [
          {
            type: "tool_result",
            call_id: "call_2",
            parts: [{ type: "text", text: "exit 1" }],
            is_error: true,
          },
        ],
        origin: { from: "action", step: 2, action: "call_2" },
      },
      userMessage("Thanks.", TURN),
    ],
  ],
  [
    "a compaction step restarts the history from its summary, which names the compaction step",
    [user("Open notes.txt"), READ_STEP, COMPACTED, user("And now?")],
    THANKS,
    [
      userMessage("They read notes.txt.", step(3)),
      userMessage("And now?", step(4)),
      userMessage("Thanks.", TURN),
    ],
  ],
  [
    "a compaction turn ends on the profile's compaction prompt, which is the turn",
    [user("Open notes.txt"), READ_STEP],
    { type: "compact" },
    [
      userMessage("Open notes.txt", step(1)),
      { role: "assistant", parts: [listedText("Reading it."), READ_CALL], origin: step(2) },
      READ_RESULT,
      userMessage(EXAMPLE_COMPACTION_PROMPT, TURN),
    ],
  ],
];

test.each(CASES)("%s", (_name, steps, turn, messages) => {
  const derived = deriveRequest(sessionWith(steps), ownProfile(PROFILE), turn, BARE, {});

  expect(derived.messages).toEqual(messages);
  expect(derived.system?.map((block) => block.origin)).toEqual([{ from: "prompt" }]);
});

test("a step's results of two calls are one user message, which names the step and not one call", () => {
  const two: Step = {
    source: "agent",
    actions: [
      READ_ACTION,
      { ...READ_ACTION, action_id: "call_9", arguments: { path: "todo.txt" } },
    ],
  };

  const derived = deriveRequest(
    sessionWith([user("Both."), two]),
    ownProfile(PROFILE),
    THANKS,
    BARE,
    {},
  );

  expect(derived.messages?.[2]?.origin).toEqual(step(2));
  expect(derived.messages?.[2]?.parts.map((part) => part.type)).toEqual([
    "tool_result",
    "tool_result",
  ]);
  expect(derived.messages?.[1]?.origin).toEqual(step(2));
});

test("the clone keeps what the live body carries beyond the recomputed fields, and takes the trajectory's model", () => {
  const profile = exampleProfile({
    ...LIVE_REQUESTS,
    turn: {
      ...LIVE_REQUESTS.turn,
      body: { ...LIVE_REQUESTS.turn.body, metadata: { user_id: "u" } },
    },
  });

  const derived = deriveRequest(
    sessionWith([], "other-model"),
    ownProfile(profile),
    THANKS,
    BARE,
    {},
  );

  expect(derived.model).toBe("other-model");
  expect(derived.params).toEqual({ max_tokens: 1024, extras: { metadata: { user_id: "u" } } });
});

test("a compaction turn with no live compaction body to clone is refused, as is a trajectory naming no model", () => {
  const profile = exampleProfile({ ...LIVE_REQUESTS, compact: null });

  expect(() =>
    deriveRequest(sessionWith([]), ownProfile(profile), { type: "compact" }, BARE, {}),
  ).toThrow("no compaction request");
  expect(() => deriveRequest(sessionWith([], null), ownProfile(PROFILE), THANKS, BARE, {})).toThrow(
    "names no model",
  );
});

test.each([
  ["a user step with no text", [user("")], THANKS, "a user step has no text"],
  [
    "a compaction with an empty summary",
    [{ source: "system", compaction: { summary: "" } } as Step],
    THANKS,
    "a compaction summary has no text",
  ],
  ["a user turn with no text", [], { type: "user", text: "" } as Turn, "the user turn has no text"],
])(
  "%s is refused, since the provider refuses a message with no content",
  (_name, steps, turn, message) => {
    expect(() => deriveRequest(sessionWith(steps), ownProfile(PROFILE), turn, BARE, {})).toThrow(
      message,
    );
  },
);

test("the caller's model slot stands over the trajectory's", () => {
  const derived = deriveRequest(sessionWith([]), ownProfile(PROFILE), THANKS, BARE, {
    model: "fixed-model",
  });

  expect(derived.model).toBe("fixed-model");
});

test("a user text opening with a slash is a command the script answers itself: the derive refuses it by name, as the live turn draws no call", () => {
  const placement: Placement = placedAt("/home/user", "/home/user/project");

  expect(() =>
    deriveRequest(
      sessionWith([]),
      ownProfile(exampleProfile()),
      { type: "user", text: "/help" },
      placement,
      {},
    ),
  ).toThrow(
    'the example answers "/help" itself and makes no model call, so there is no request to derive',
  );
});

// The example harness runs the document's root trajectory, wherever the document lists it: a child listed first
// lends neither its model nor its history.
test("a child trajectory listed before the root lends neither its model nor its history, and the root's model is read by the shared rule: its last model-bearing step where its agent names none", () => {
  const given = sessionWith(
    [
      { source: "user", content: [{ type: "text", text: "root message" }] },
      {
        source: "agent",
        content: [{ type: "text", text: "noted" }],
        model: { name: "step-model" },
      },
    ],
    null,
  );
  const [root] = given.trajectory.trajectories;
  if (root === undefined) throw new Error("the fixture has no trajectory");

  const child = {
    ...root,
    trajectory_id: "traj-child",
    trajectory: {
      ...root.trajectory,
      parent_trajectory_id: root.trajectory_id,
      agent: { ...root.trajectory.agent, model: { name: "child-model" } },
    },
    steps: [
      { source: "user" as const, content: [{ type: "text" as const, text: "child message" }] },
    ],
  };
  const childFirst = { ...given.trajectory, trajectories: [child, root] };
  const derived = deriveRequest(
    { ...given, trajectory: childFirst },
    ownProfile(PROFILE),
    THANKS,
    BARE,
    {},
  );
  expect(derived.model).toBe("step-model");
  const texts = messagesFor(childFirst, undefined, EXAMPLE_COMPACTION_PROMPT).map((message) =>
    message.parts.map((part) => ("text" in part ? part.text : "")).join(""),
  );
  expect(texts).toContain("root message");
  expect(texts).not.toContain("child message");
});

// The home's hooks file names a command the script starts outside the process and folds the output of into its
// prompt, which the derive never runs: the file refuses the derive by name with the flag that leaves it to the
// harness and the command's marker stays absent from the workspace (script.test.ts sees the script leave it), a
// file of another shape refuses by name as it would the script, and the same home without it derives.
test("a home whose hooks file names a command refuses the derive as ExternalRunError naming the file and SessionStart and pointing at --live, the command not run; a malformed file refuses by name; the same home without it derives", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-example-hooks-"));
  const home = join(scratch.path, "home");
  const workspace = join(scratch.path, "workspace");
  mkdirSync(workspace);
  const placement: Placement = placedAt(home, workspace);
  const derive = () => deriveRequest(sessionWith([]), ownProfile(PROFILE), THANKS, placement, {});
  const file = writeHooksFile(home, hooksText(MARKER_COMMAND));

  expect(derive).toThrow(ExternalRunError);
  expect(derive).toThrow(
    `${file} sets SessionStart, whose command's output the script folds into its prompt; the derive starts no hook outside the process (GAPS external-runs); run with --live, which leaves it to the harness`,
  );
  expect(existsSync(join(workspace, HOOK_MARKER))).toBe(false);
  for (const [name, text, tail] of REFUSED_HOOKS_FILES) {
    writeHooksFile(home, text);
    expect(derive, name).toThrow(`${file}${tail}`);
  }

  rmSync(file);
  expect(derive().messages).toEqual([userMessage("Thanks.", TURN)]);
});

// A derive reads the workspace through the placement's mount table, so it quotes what the harness has at the claim:
// this host's own placement follows a link out of the workspace to the file on this host; a fence's table whose
// fresh entry hides that file quotes nothing, as the fenced harness has nothing there; a table carrying the file at
// its spelling quotes it again (GAPS symlink-out).
test("the derive reads AGENTS.md through the placement's mount table: this host's placement follows a link out of the workspace, a fence's fresh entry hiding the target quotes nothing, and a table carrying the target at its spelling quotes it", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-example-derive-"));
  const root = realpathSync(scratch.path);
  const workspace = join(root, "workspace");
  const shared = join(root, "shared.md");
  mkdirSync(workspace);
  writeFileSync(shared, "Shared rule.\n");
  symlinkSync(join("..", "shared.md"), join(workspace, "AGENTS.md"));
  const entry = `${sep}${root.split(sep)[1]}`;
  const host: Placement = {
    home: join(root, "home"),
    userHome: join(root, "os-home"),
    workspace,
    tree: workspace,
  };
  const tree = { at: workspace, from: workspace };
  const hidden: Placement = { ...host, mounts: { base: "host", fresh: [entry], binds: [tree] } };
  const shown: Placement = {
    ...host,
    mounts: { base: "host", fresh: [entry], binds: [tree, { at: shared, from: shared }] },
  };
  const prompt = (placement: Placement): string | undefined =>
    deriveRequest(sessionWith([user("Hi.")]), ownProfile(PROFILE), THANKS, placement, {})
      .system?.[0]?.text;

  expect(prompt(host)).toBe(`${PROFILE.prompt.text}\n\nShared rule.\n`);
  expect(prompt(hidden)).toBe(PROFILE.prompt.text);
  expect(prompt(shown)).toBe(`${PROFILE.prompt.text}\n\nShared rule.\n`);
});
