// The contract's shared grammars, each as case tables. A printed reference names the directory a profile
// is cached under, so a parse that let a path separator or a second "@" through, or a print that spelled a ref
// differently from the input, would scatter the cache where no later lookup finds it. A token count before a
// compaction is one number a plug-in states beside its limit. A field path is spelled by the writers and read by the
// CLI's --drop-unsupported, which must agree on every key kind.
import { expect, type Mock, mock, test } from "bun:test";
import { join } from "node:path";
import type { AtifTrajectory, TrajectoryWithSteps } from "../../../src/atif/document/records.ts";
import type { SchemaKind } from "../../../src/atif/schema/position.ts";
import {
  documentKeys,
  type FieldKey,
  fieldKeys,
  fieldPath,
  keysBefore,
  schemaAt,
  trajectoryKeys,
  withoutFields,
} from "../../../src/harnesses/contract/paths.ts";
import {
  claimedPath,
  droppedBefore,
  type Harness,
  isDefaultLayout,
  laidPath,
  parseHarnessRef,
  pastLimit,
  printHarnessRef,
  reduceSession,
  type SessionDocument,
  underLimit,
  unlimited,
  versionNotice,
  WriteAfterDropError,
  withDropped,
  writeLessRefused,
} from "../../../src/harnesses/contract/records.ts";
import { UnsupportedFieldsError } from "../../../src/harnesses/contract/walk.ts";
import { harness as example } from "../../../src/harnesses/example/harness/harness.ts";
import { FRESH } from "../../../src/profile/probe/suite/fresh.ts";
import { twoTrajectories } from "../../helpers/atif/lineage.ts";
import { exampleProfile } from "../../helpers/profile/example.ts";
import { freeJsonPositions } from "../census/atif-schema.ts";

const ROUND_TRIPS = [
  ["claude-code", { name: "claude-code" }],
  ["claude-code@2.1.353", { name: "claude-code", version: "2.1.353" }],
  ["codex@latest", { name: "codex", version: "latest" }],
  ["example@0.1.0-rc.1+build.7", { name: "example", version: "0.1.0-rc.1+build.7" }],
] as const;

const MALFORMED = [
  "",
  "@2.1.353",
  "claude-code@",
  "Claude-Code",
  "claude code",
  "-code",
  "codex@1@2",
  "codex@../1",
  "codex/x@1",
  "codex@1 ",
  "codex@1\n",
  "codex@1..",
  "codex@1.",
];

test.each(ROUND_TRIPS)("%s parses to its parts and prints back byte-equal", (text, ref) => {
  expect(parseHarnessRef(text)).toEqual(ref);
  expect(printHarnessRef(parseHarnessRef(text))).toBe(text);
});

test.each(MALFORMED)("%j is refused rather than becoming a cache file name", (text) => {
  expect(() => parseHarnessRef(text)).toThrow("malformed harness reference");
});

// The reply before a compact step is one number a plug-in states beside the limit its env configures; a usage at
// or past the window for a harness compacted through its own command makes the harness compact inside the turn
// (two unscripted calls), and one under the limit for a harness compacted on overflow draws no compaction at all.
// Each case: the constructor call as written, and the number it gives or the words of its refusal.
const TOKEN_CASES: readonly [call: string, make: () => number, outcome: number | string][] = [
  ["underLimit(19_500, 20_000)", () => underLimit(19_500, 20_000), 19_500],
  ["underLimit(20_000, 20_000)", () => underLimit(20_000, 20_000), "needs it under the limit"],
  ["underLimit(95_000, 20_000)", () => underLimit(95_000, 20_000), "needs it under the limit"],
  ["pastLimit(95_000, 20_000)", () => pastLimit(95_000, 20_000), 95_000],
  ["pastLimit(20_000, 20_000)", () => pastLimit(20_000, 20_000), "needs it past the limit"],
  ["pastLimit(19_500, 20_000)", () => pastLimit(19_500, 20_000), "needs it past the limit"],
  ["unlimited(1200)", () => unlimited(1200), 1200],
  ["unlimited(0)", () => unlimited(0), "positive whole number"],
  ["unlimited(1.5)", () => unlimited(1.5), "positive whole number"],
];

test.each(TOKEN_CASES)("tokens before a compaction: %s", (_call, make, outcome) => {
  if (typeof outcome === "number") {
    expect(make()).toBe(outcome);
  } else {
    expect(make).toThrow(outcome);
  }
});

// The CLI's --drop-unsupported drops what a writer's refusal named: the spelling the writers produce and the
// reading the CLI does are two functions that must agree on every key kind, or the wrong field is dropped.
const PATH_ROUND_TRIPS: readonly (readonly [string, readonly FieldKey[]])[] = [
  ["agent.version", ["agent", "version"]],
  ["steps[4].metrics.cache_read_tokens", ["steps", 4, "metrics", "cache_read_tokens"]],
  ['steps[2].extensions["com.example.other"]', ["steps", 2, "extensions", "com.example.other"]],
  [
    'steps[0].content[1].extensions["a \\"quoted\\" key"]',
    ["steps", 0, "content", 1, "extensions", 'a "quoted" key'],
  ],
  ["trajectories[1]", ["trajectories", 1]],
  ['steps[0].actions[0].arguments[""]', ["steps", 0, "actions", 0, "arguments", ""]],
  ["trajectories[1].steps[0].citations", ["trajectories", 1, "steps", 0, "citations"]],
  ['["not an identifier"].x', ["not an identifier", "x"]],
];

const MALFORMED_PATHS = [
  "",
  ".agent",
  "steps[0]metrics",
  'agent["x"]y',
  '["\\u"]',
  '["a\u0001b"]',
  "steps[]",
  "steps[01]",
  "steps[-1]",
  "steps[a]",
  "agent..version",
  'x["unterminated]',
];

test.each(PATH_ROUND_TRIPS)("%s spells its keys and reads back to them", (path, keys) => {
  expect(fieldKeys(path)).toEqual([...keys]);
  expect(fieldPath(...keys)).toBe(path);
});

test.each(MALFORMED_PATHS)("%j is not a field path", (path) => {
  expect(() => fieldKeys(path)).toThrow(/field path/);
});

test("dropping fields takes exactly the named paths, indices as given, an emptied extensions map with them and no other container, a record whole with its extension records, and leaves the input alone", () => {
  const given = twoTrajectories();
  const before = JSON.stringify(given);

  const stripped = withoutFields(given, [
    "status",
    "agent.model.provider",
    'extensions["com.example.one"]',
    "steps[0].content[1]",
    'steps[0].content[0].extensions["com.example.two"]',
    "steps[0].metrics.cost_usd",
    "steps[0].stop_reason",
    "steps[1].absent.field",
    "trajectories[0]",
  ]);

  expect(JSON.stringify(given)).toBe(before);
  expect(stripped.trajectories).toEqual([
    {
      type: "trajectory",
      trajectory_id: "root",
      trajectory: {
        agent: { name: "a", version: "1", model: { name: "m" } },
        extensions: { "com.github.vivswan.verbatim": { harness: {} } },
      },
      steps: [
        {
          source: "agent",
          content: [
            { type: "text", text: "hi" },
            { type: "text", text: "bye" },
          ],
          metrics: {},
        },
        { source: "user", content: [{ type: "text", text: "ok" }] },
      ],
    },
  ]);
  expect(stripped.extensions).toEqual([
    { type: "extension", trajectory_id: "root", extension: { namespace: "com.example", data: {} } },
  ]);
  expect(trajectoryKeys(given, 1)).toEqual([]);
  expect(trajectoryKeys(given, 0)).toEqual(["trajectories", 0]);
});

// The root is the second record of the fixture, so the header holding the undefined key is trajectories[1].
function withUndefinedTitle(document: AtifTrajectory): AtifTrajectory {
  const [child, root] = document.trajectories;
  if (child === undefined || root === undefined) throw new Error("two trajectories");

  return {
    ...document,
    trajectories: [child, { ...root, trajectory: { ...root.trajectory, title: undefined } }],
  };
}

test("a child's field drops under its record, a path named twice drops once, an own key holding undefined drops, and a record whose every step is dropped keeps an empty step list", () => {
  const given = twoTrajectories();

  const stripped = withoutFields(given, [
    "trajectories[0].steps[0].citations",
    "steps[0]",
    "steps[1]",
  ]);
  const twice = withoutFields(given, ["steps[0].content[0]", "steps[0].content[0]"]);
  const holding = withoutFields(withUndefinedTitle(given), ["title"]);

  expect(stripped.trajectories[0]?.steps).toEqual([
    { source: "user", content: [{ type: "text", text: "go" }] },
  ]);
  expect(stripped.trajectories[1]?.steps).toEqual([]);
  expect(twice.trajectories[1]?.steps[0]?.content).toEqual([
    { type: "data", data: { k: "v" } },
    { type: "text", text: "bye" },
  ]);
  expect(Object.keys(holding.trajectories[1]?.trajectory ?? {})).not.toContain("title");
  expect(withoutFields(given, [])).toBe(given);
});

// The keys a reduced path had on the document before the drops: an index counts the elements its list kept
// before it, at every depth of the path.
test("keysBefore maps a reduced path through nested removals in one step", () => {
  const removed = new Map<string, Set<number>>([
    [JSON.stringify(["steps", 0, "actions"]), new Set([0])],
    [JSON.stringify(["steps", 0, "actions", 1, "output"]), new Set([0])],
  ]);
  expect(keysBefore(removed, ["steps", 0, "actions", 0, "output", 0, "text"])).toEqual([
    "steps",
    0,
    "actions",
    1,
    "output",
    1,
    "text",
  ]);
  expect(keysBefore(removed, ["steps", 0, "content", 0])).toEqual(["steps", 0, "content", 0]);
  expect(keysBefore(new Map(), ["steps", 2])).toEqual(["steps", 2]);
});

const CONFIG_UNDER = (userHome: string): string => join(userHome, ".cfg");

// A layout read as default when it is not starts the binary with nothing naming its home.
const LAYOUTS: readonly [layout: string, isDefault: boolean, home: string][] = [
  ["the plug-in's place under the user home", true, "/run/user-home/.cfg"],
  ["that place with a dot segment and a trailing slash", true, "/run/user-home/./.cfg/"],
  ["a harness home beside the user home", false, "/run/harness-home"],
  ["a sibling of the user home sharing its name as a prefix", false, "/run/user-home-2/.cfg"],
  [
    "a sibling of the plug-in's place sharing its name as a prefix",
    false,
    "/run/user-home/.cfg-work",
  ],
  ["a home nested under the plug-in's place", false, "/run/user-home/.cfg/sub"],
];

test.each(LAYOUTS)("%s is the default layout: %j", (_layout, isDefault, home) => {
  const placement = { home, userHome: "/run/user-home", workspace: "/run/work" };

  expect(isDefaultLayout(placement, CONFIG_UNDER)).toBe(isDefault);
});

// The walks read the schema by a field's position, so a key is told from a property and a payload from a record by
// where it sits, whatever the key's name; the cases below are the collisions the old name rule got wrong, and the
// enumeration is the independent reading the lookups are held to at every free position.
const SCHEMA_READINGS: readonly (readonly [path: string, kind: SchemaKind])[] = [
  ["trajectories[0].trajectory.agent.model.parameters", "free"],
  ["trajectory.agent", "none"],
  ["steps[0].actions[0].arguments", "free"],
  ['steps[0].actions[0].arguments[""]', "free"],
  ["trajectories[1].steps[0].actions[0].arguments", "free"],
  ["trajectories[0].trajectory.agent.tools[2].input_schema", "free"],
  ["agent.tools[2].input_schema", "free"],
  [
    "steps[0].actions[0].canonical.multi.actions[0].multi.actions[0].elicitation.requested_schema",
    "free",
  ],
  ["steps[0].actions[0].canonical.script_exec.arguments", "list"],
  ["steps[0].actions[0].canonical.skill_script.arguments[0]", "scalar"],
  ["steps[0].modified_fields", "keyed"],
  ["steps[0].modified_fields.arguments", "fields"],
  ["steps[0].modified_fields.arguments.truncation.extensions", "namespaces"],
  ["steps[0].modified_fields.extensions", "fields"],
  ["steps[0].modified_fields.extensions.truncation.extensions", "namespaces"],
  ["steps[0].extensions", "namespaces"],
  ['steps[0].extensions["com.example"]', "free"],
  ['steps[0].extensions["com.example"].extensions', "free"],
  ["extensions", "namespaces"],
  ["extensions[0]", "fields"],
  ["extensions[0].extension.data", "free"],
  ["extensions[0].extension.data.extensions", "free"],
  ["meta.extensions", "namespaces"],
  ["steps[0].content", "list"],
  ["steps[0].source", "scalar"],
  ["steps[0].start_time", "timestamp"],
  ["steps[0].actions[0].end_time", "timestamp"],
  ["steps[0].actions[0].approval.decision_time", "timestamp"],
  ["trajectories[1].trajectory.end_time", "timestamp"],
  ["sessions[0].session.start_time", "timestamp"],
  ["meta.create_time", "timestamp"],
  ["steps[0].actions[0].arguments.start_time", "free"],
  ["steps[0].nothing", "none"],
  ["steps[0].nothing.extensions", "none"],
];

test("schemaAt reads a field's kind by its position, document keys and the grammar's alike, and calls free every position the schema enumeration finds", () => {
  for (const [path, kind] of SCHEMA_READINGS) {
    expect([path, schemaAt(fieldKeys(path))]).toEqual([path, kind]);
  }
  // The enumeration is the independent reading: not empty, and with the one position everyone knows.
  const free = [...freeJsonPositions()];
  expect(free).toContain("steps[].actions[].arguments");
  const misread = free.filter(
    (position) => schemaAt(fieldKeys(position.replaceAll("[]", "[0]"))) !== "free",
  );
  expect(misread).toEqual([]);
});

// The grammar spells a root trajectory's header fields bare and the header's own key never, so a bare `trajectory`
// is a header field and the key is read only after an explicit `trajectories[k]`: the document's own keys and the
// grammar's resolve through the one place.
test("documentKeys reads the header's own key after trajectories[k] alone, and a bare trajectory as a header field", () => {
  const document = twoTrajectories();
  expect(documentKeys(document, "trajectories[0].trajectory.agent")).toEqual([
    "trajectories",
    0,
    "trajectory",
    "agent",
  ]);
  expect(documentKeys(document, "trajectory.agent")).toEqual([
    "trajectories",
    1,
    "trajectory",
    "trajectory",
    "agent",
  ]);
  expect(documentKeys(document, "trajectories[0].steps[1]")).toEqual([
    "trajectories",
    0,
    "steps",
    1,
  ]);
  expect(documentKeys(document, "trajectories[0]")).toEqual(["trajectories", 0]);
  expect(documentKeys(document, "agent.model")).toEqual([
    "trajectories",
    1,
    "trajectory",
    "agent",
    "model",
  ]);
});

// A record's own ids sit beside `trajectory` and `steps`, not in the header, and the grammar spells them like the
// rest: bare for the root, under `trajectories[k]` otherwise. The example writer once spelled the root's id as
// `trajectories[0].trajectory_id` because the bare key read as a header field.
test("documentKeys reads trajectory_id and session_id as the record's own keys, bare for the root and under trajectories[k]", () => {
  const document = twoTrajectories();
  expect(documentKeys(document, "trajectory_id")).toEqual(["trajectories", 1, "trajectory_id"]);
  expect(documentKeys(document, "trajectories[0].session_id")).toEqual([
    "trajectories",
    0,
    "session_id",
  ]);
});

// Only a map the schema types as namespaces is absence when emptied: a record named extensions inside a tool's
// JSON is the tool's own, and stays as the empty record the drop left it.
test("withoutFields takes an emptied extensions map by its position, and leaves an emptied record named extensions inside tool JSON", () => {
  const document = twoTrajectories();
  const root = document.trajectories[1] as TrajectoryWithSteps;
  const given: AtifTrajectory = {
    ...document,
    trajectories: [
      document.trajectories[0] as TrajectoryWithSteps,
      {
        ...root,
        steps: [
          {
            source: "agent",
            actions: [
              {
                action_id: "c1",
                name: "t",
                arguments: { extensions: { x: 1 } },
                extensions: { "com.example": { y: 2 } },
              },
            ],
          },
        ],
      },
    ],
  };
  const left = withoutFields(given, [
    "steps[0].actions[0].arguments.extensions.x",
    'steps[0].actions[0].extensions["com.example"]',
  ]);
  expect(left.trajectories[1]?.steps[0]?.actions?.[0]).toEqual({
    action_id: "c1",
    name: "t",
    arguments: { extensions: {} },
  });
});

// The one drop runs under two attempts, the store's write (`writeLessRefused`) and its admission (`reduceSession`),
// through one rule. A writer that refuses a path the document does not hold has a defect, named before any drop or
// second attempt; otherwise a false drop would be listed and the document written, or derived on, unchanged.
const TARGET = {
  home: "/home/user/h",
  userHome: "/home/user/h",
  workspace: "/home/user/w",
  tree: "/home/user/w",
};

const WHOLE = { trajectory: FRESH.trajectory, blobs: new Map() };

/** The attempt a drop runs under: the store member that answers it, and the shared function that drives it. */
type Attempt = readonly [
  name: string,
  member: "write" | "admit",
  run: (stub: Pick<Harness, "name" | "session">, document: SessionDocument) => Promise<unknown>,
];

const ATTEMPTS: readonly Attempt[] = [
  [
    "writeLessRefused",
    "write",
    (stub, document) =>
      writeLessRefused(stub, document, exampleProfile(), TARGET, async () => new Map()),
  ],
  [
    "reduceSession",
    "admit",
    (stub, document) => reduceSession(stub, document, exampleProfile(), TARGET, true),
  ],
];

/** A stub store whose `member` fails each attempt with the next of `failures`; the mock counts the attempts. */
function failing(
  member: Attempt[1],
  failures: readonly Error[],
): { stub: Pick<Harness, "name" | "session">; attempts: Mock<(...args: never[]) => unknown> } {
  if (member === "write") {
    const write = mock<typeof example.session.write>();
    for (const failure of failures) write.mockRejectedValueOnce(failure);

    return { stub: { name: "stub", session: { ...example.session, write } }, attempts: write };
  }

  const admit = mock<typeof example.session.admit>();
  for (const failure of failures) admit.mockThrowOnce(failure);

  return { stub: { name: "stub", session: { ...example.session, admit } }, attempts: admit };
}

test.each(ATTEMPTS)(
  "%s refuses a refusal naming a path the document does not hold, by writer and path, and asks the store once",
  async (_name, member, run) => {
    const { stub, attempts } = failing(member, [
      new UnsupportedFieldsError("stub", [{ path: "steps[99].a", why: "a field no member has" }]),
    ]);

    await expect(run(stub, WHOLE)).rejects.toThrow(
      "the stub writer refused steps[99].a, which the document does not hold, a defect of that writer",
    );
    expect(attempts).toHaveBeenCalledTimes(1);
  },
);

// A failure after the drop carries the dropped fields, so a caller lists the drop before the error as `to` does: the
// failure is the cause, kept whole, and the message its own, or for a writer that refuses again (its own defect) the
// defect spelled out; the second refusal names another path, so the fields reported are the first drop's.
const REFUSED = [{ path: "agent.model", why: "planted" }];

const AGAIN = new UnsupportedFieldsError("stub", [{ path: "agent.version", why: "planted again" }]);

const FULL = new Error("the home is full");

const FAILURES: readonly (readonly [name: string, failure: Error, message: string])[] = [
  [
    "a second refusal",
    AGAIN,
    "the stub writer refused again after dropping what it named, which is a defect of that writer: agent.version",
  ],
  ["a failure that is no refusal", FULL, "the home is full"],
];

test.each(
  ATTEMPTS.flatMap(([name, member, run]) =>
    FAILURES.map(
      ([failing, failure, message]) => [name, failing, member, run, failure, message] as const,
    ),
  ),
)(
  "%s wraps %s after the drop in WriteAfterDropError with the dropped fields, the failure its cause",
  async (_name, _failing, member, run, failure, message) => {
    const { stub } = failing(member, [new UnsupportedFieldsError("stub", REFUSED), failure]);

    const thrown = run(stub, WHOLE);
    await expect(thrown).rejects.toBeInstanceOf(WriteAfterDropError);
    await expect(thrown).rejects.toMatchObject({ dropped: REFUSED, cause: failure, message });
  },
);

// The drop before a later failure rides on the error itself, as WriteAfterDropError carries its own: an Error takes it
// once and keeps the first list, a WriteAfterDropError keeps the list it has, and a value that is no Error, or an
// empty drop, passes as given; `droppedBefore` reads the list back, none where there is none.
test("withDropped puts the dropped fields on an error once and leaves one carrying its own, a non-error, or an empty drop as given", () => {
  const dropped = [{ path: "agent.model", why: "planted" }];
  const again = [{ path: "agent.version", why: "again" }];
  const plain = new Error("the turn failed");

  expect(withDropped(plain, dropped)).toBe(plain);
  expect(droppedBefore(withDropped(plain, again))).toEqual(dropped);
  expect(
    droppedBefore(withDropped(new WriteAfterDropError(dropped, plain, "failed"), again)),
  ).toEqual(dropped);
  expect(withDropped("text", dropped)).toBe("text");
  expect(droppedBefore(withDropped(new Error("none"), []))).toEqual([]);
  expect(droppedBefore("text")).toEqual([]);
});

// A derive reads a file under the tree and names it where the harness has it; a home laid inside the tree is still
// the home's, as the sandbox lays the homes apart from the workspace, and a tree inside a home is still the tree.
test("claimedPath names a tree file under the workspace, a home's file inside the tree and any path outside it as they are, and the tree's files when the tree sits inside a home", () => {
  const homeInside = {
    home: "/t/home/.h",
    userHome: "/t/home",
    workspace: "/home/example/project",
    tree: "/t",
  };
  expect(claimedPath(homeInside, "/t/src/CLAUDE.md")).toBe("/home/example/project/src/CLAUDE.md");
  expect(claimedPath(homeInside, "/t/home/.h/skills/a/SKILL.md")).toBe(
    "/t/home/.h/skills/a/SKILL.md",
  );
  expect(claimedPath(homeInside, "/t/home/notes.md")).toBe("/t/home/notes.md");
  expect(claimedPath(homeInside, "/elsewhere/AGENTS.md")).toBe("/elsewhere/AGENTS.md");

  const treeInside = {
    home: "/o/.h",
    userHome: "/o",
    workspace: "/home/example/project",
    tree: "/o/proj",
  };
  expect(claimedPath(treeInside, "/o/proj/AGENTS.md")).toBe("/home/example/project/AGENTS.md");
  expect(claimedPath(treeInside, "/o/.h/config.toml")).toBe("/o/.h/config.toml");

  // The claim is named as spelled: a recorded cwd of `/bin/..` denotes `/usr` on a host whose `/bin` is a link,
  // and the harness prints it as recorded, so no normalization touches it; the tree itself is the workspace.
  const spelled = { home: "/h", userHome: "/h", workspace: "/bin/..", tree: "/usr" };
  expect(claimedPath(spelled, "/usr/CLAUDE.md")).toBe("/bin/../CLAUDE.md");
  expect(claimedPath(spelled, "/usr")).toBe("/bin/..");
  const slashed = { ...spelled, workspace: "/from/atif/" };
  expect(claimedPath(slashed, "/usr/CLAUDE.md")).toBe("/from/atif/CLAUDE.md");
});

// The inverse of claimedPath: a path spelled under the workspace's recorded spelling is read under the tree,
// whatever separator the workspace ends in and with a `..` kept as spelled, since two harnesses map settings
// entries and git metadata through it.
test("laidPath reads a workspace path under the tree by its components, the workspace itself as the tree, and any other path as it is", () => {
  const placement = { home: "/h", userHome: "/h", workspace: "/home/example/project", tree: "/t" };

  expect(laidPath(placement, "/home/example/project/docs")).toBe("/t/docs");
  expect(laidPath(placement, "/home/example/project")).toBe("/t");
  expect(laidPath(placement, "/home/example/projects/docs")).toBe("/home/example/projects/docs");
  expect(laidPath(placement, "/elsewhere/docs")).toBe("/elsewhere/docs");
  expect(
    laidPath({ ...placement, workspace: "/home/example/project/" }, "/home/example/project/docs"),
  ).toBe("/t/docs");
  const spelled = { ...placement, workspace: "/repo/link/.." };
  expect(laidPath(spelled, "/repo/link/../docs")).toBe("/t/docs");
  expect(laidPath(spelled, "/repo/docs")).toBe("/repo/docs");
  expect(laidPath({ ...placement, workspace: "/" }, "/docs")).toBe("/t/docs");
  // A session whose cwd is the user home: the harness home's files are the home's, the rest of the home the tree's.
  const atHome = {
    home: "/home/example/.claude",
    userHome: "/home/example",
    workspace: "/home/example",
    tree: "/t",
  };
  expect(laidPath(atHome, "/home/example/.claude/skills")).toBe("/home/example/.claude/skills");
  expect(laidPath(atHome, "/home/example/docs")).toBe("/t/docs");
});

// The line `from` prints is built here from what the store said: each version but the verified one, once, in the
// store's own order (never sorted), and nothing when the store said no other or stamps none.
test("versionNotice names each other version in the store's order, and is silent with none", () => {
  const trajectory = twoTrajectories();
  const plugin = (verifiedVersion: string) => ({ ...example, verifiedVersion });

  expect(
    versionNotice(plugin("2"), { trajectory, blobs: new Map(), writtenBy: ["3", "2", "1"] }),
  ).toBe("example session written by 3, 1; this plug-in is verified at 2");
  expect(
    versionNotice(plugin("1"), { trajectory, blobs: new Map(), writtenBy: ["1"] }),
  ).toBeUndefined();
  expect(versionNotice(plugin("1"), { trajectory, blobs: new Map() })).toBeUndefined();
});
