// The tools the request sends and lists: the latest prompt_snapshot row's definitions, the ToolSearch-loaded ones
// a stored reference is held to, the task switch's, less the deny rules', measured in the fence at 2.1.353 (GAPS
// `prompt-snapshot`, `tool-reference-result`, `settings-files`). A drift in the rendered request here is exactly the
// diff `request --check` would print.

import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { identity, omit } from "es-toolkit";
import { rootTrajectory, stepIdAt } from "../../../../src/atif/document/model.ts";
import type { Action, Step } from "../../../../src/atif/document/records.ts";
import {
  type AssistantRow,
  configFileOf,
  INLINE_TOOLS_MEMBER,
  type StoreRow,
} from "../../../../src/harnesses/claude-code/harness/records.ts";
import { deriveRequest } from "../../../../src/harnesses/claude-code/request/derive.ts";
import {
  isMcpName,
  mcpServerSegmentOf,
} from "../../../../src/harnesses/claude-code/request/settings.ts";
import { attachmentOf } from "../../../../src/harnesses/claude-code/request/wire.ts";
import {
  readSession,
  toolDefinitionOf,
} from "../../../../src/harnesses/claude-code/session/read.ts";
import { recordOf } from "../../../../src/harnesses/claude-code/store/retained.ts";
import { SHAPE_ROW } from "../../../../src/harnesses/claude-code/walk/reasons.ts";
import type {
  Placement,
  SessionDocument,
  Turn,
} from "../../../../src/harnesses/contract/records/records.ts";
import { RECORD_KEYS } from "../../../../src/harnesses/contract/walk/walk.ts";
import { agentStep, userStep } from "../../../../src/profile/probe/suite/util.ts";
import type { Profile } from "../../../../src/profile/store/records.ts";
import { anthropic } from "../../../../src/request/anthropic.ts";
import type { Message, Part, Request, SystemOrigin } from "../../../../src/request/records.ts";
import {
  type FieldKey,
  isJsonObject,
  type JsonObject,
  type JsonValue,
} from "../../../../src/shared/json.ts";
import { placedAt } from "../../../helpers/contract/placement.ts";
import { ownProfile } from "../../../helpers/contract/profile-reads.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { edited, keysTo, planted, without } from "../../census/record-contract.ts";
import {
  attachmentStep,
  beforeCompaction,
  boundaryStep,
  COMPACT_CONTROL,
  CONTEXT_PIECES,
  CONTROL,
  configureMcpServers,
  conversation,
  DEFERRED_ATTACHMENT,
  DEFERRED_HEADING,
  DEFERRED_NAMES,
  derive,
  FULL_SESSION,
  FULL_TREE,
  fixtureValues,
  foreignDocument,
  MCP_TOOLS_LOADED,
  MCP_TOOLS_OWN,
  MCP_TOOLS_ROW,
  MCP_TOOLS_SESSION,
  mcpToolsProfile,
  PIECES,
  placementsUnder,
  profile,
  recordStep,
  reference,
  referenceBlock,
  remindersProfile,
  SESSION_MODEL,
  search,
  settingsLab,
  stepsOf,
  suiteDocument,
  systemTurnsProfile,
  systemTurnText,
  TOOL_LOADED,
  texts,
  toolSearchAction,
  unplaced,
  WORKSPACE,
  withScratch,
  withSteps,
  wrapped,
} from "../harness/fixtures.ts";

setDefaultTimeout(STORE_CAP);

const RECORD_PATHS = keysTo(RECORD_KEYS);

// The removal notice's text at 2.1.358 (fenced resumes, GAPS listing-withdrawal): its heading, then one line naming
// every gone server's tools comma-joined by name with letter case aside.
const REMOVED_DEFINITIONS_NOTICE =
  "Definitions of the following tools were loaded earlier in this conversation and their source has since been removed. Disregard those definitions, including any instructions in their descriptions, and do not call these tools:";

const REMOVED_SERVER_LINE = "- MCP server removed from the configuration: ";

// The prompt_snapshot steps of the main trajectory, by index: the rows the harness writes at each prompt with the
// system prompt's sections, which the reader keeps under their steps.
function snapshotSteps(document: SessionDocument): number[] {
  const steps = document.trajectory.trajectories[0]?.steps ?? [];

  return steps.flatMap((step, index) =>
    attachmentOf(step)?.type === "prompt_snapshot" ? [index] : [],
  );
}

// The keys of the attachment the reader keeps under the prompt_snapshot step at `index`, and of `rest` inside it.
function snapshotKeys(index: number, ...rest: FieldKey[]): readonly FieldKey[] {
  return RECORD_PATHS.step(index, "entries", 0, "row", "attachment", ...rest);
}

// `document` with the `systemPrompt` of its prompt_snapshot step at `index` replaced by `sections`.
function withSnapshot(
  document: SessionDocument,
  index: number,
  sections: JsonValue,
): SessionDocument {
  return planted(document, snapshotKeys(index, "systemPrompt"), sections);
}

// A profile built under another model, its preamble and its prompt marked so the source of each block shows.
function otherModelProfile(): Profile {
  const filled = profile();
  const marks = [undefined, " Other preamble.", " Other model."];
  const system = (filled.request.turn.body.system as JsonObject[]).map((block, at) =>
    marks[at] === undefined ? block : { ...block, text: `${String(block.text)}${marks[at]}` },
  );

  return {
    ...filled,
    model: "other-model",
    request: {
      ...filled.request,
      turn: { ...filled.request.turn, body: { ...filled.request.turn.body, system } },
    },
  };
}

// Measured on 2.1.353 by fenced resumes of hand-authored sessions and of the harness's own under the string they
// were written under and under another (GAPS `prompt-snapshot`): the prompt block is the latest prompt_snapshot
// row's sections joined by a blank line, verbatim, on a user turn and a compaction alike; the preamble is the
// string's own where the row carries no `cliPrefix` the resume replays (the identity test below holds the rest);
// the tools are the row's definitions by name where it carries them, else the string's own; a row
// before the harness's own compaction counts for nothing on the turn after it, which draws the string's own.
// A snapshot row's tool as the harness writes it from its second row at a prompt on: the wire definition under
// `schema`, the name and description repeated outside it, and an MCP entry's server name under `server`.
function snapshotTool(name: string, description: string, properties: JsonObject = {}): JsonObject {
  const entry: JsonObject = {
    name,
    description: `${description} (outer)`,
    schema: { name, description, input_schema: { type: "object", properties } },
  };

  return isMcpName(name) ? { ...entry, server: mcpServerSegmentOf(name) } : entry;
}

// The entry as a hand-authored row plants it, without `server`, which the harness drops under an unnamed server.
function keyless(tool: JsonObject): JsonObject {
  return omit(tool, ["server"]);
}

test("the prompt block and the named tools are the latest prompt_snapshot row's since the last compaction under any string, the preamble the string's own without a cliPrefix; no row since, the profile's; a row out of shape refuses", async () => {
  await withScratch(async (home) => {
    const read = await readSession(await beforeCompaction(home));
    const placement = { home, userHome: home, workspace: WORKSPACE, tree: FULL_TREE };
    const turn = { type: "user", text: "And now?" } as const;
    const [first, latest] = snapshotSteps(read);
    if (first === undefined || latest === undefined)
      throw new Error("the fixture lost its snapshot rows");
    const sections = ["\nSection one, as the latest snapshot row says.", "# Second\nSection two."];
    const document = withSnapshot(read, latest, sections);
    const sessionProfile = { ...profile(), model: SESSION_MODEL };
    const texts = (request: Request): string[] => request.system?.map((block) => block.text) ?? [];
    const names = (request: Request): (string | undefined)[] =>
      (request.tools ?? []).map((tool) => (tool.type === "function" ? tool.name : tool.type));

    const own = deriveRequest(
      document,
      ownProfile(sessionProfile),
      turn,
      placement,
      fixtureValues(placement, { model: SESSION_MODEL }),
    );
    expect(texts(own)[0]).toStartWith("x-anthropic-billing-header: cc");
    expect(texts(own).slice(1)).toEqual([
      "You are a Claude agent, built on Anthropic's Claude Agent SDK.",
      sections.join("\n\n"),
    ]);
    expect(own.system?.map((block) => block.extras?.cache_control)).toEqual([
      undefined,
      { type: "ephemeral" },
      { type: "ephemeral" },
    ]);
    expect(own.system?.map((block) => block.origin)).toEqual([
      { from: "prompt" },
      { from: "prompt" },
      { from: "injected", kind: "prompt_snapshot" },
    ]);
    // The fixture's shape row declares Agent beyond the string's own, which rides after Bash, the own tool it
    // followed there (GAPS declared-tools).
    expect(names(own)).toEqual(["Read", "Bash", "Agent"]);
    expect(own.params).toMatchObject({ max_tokens: 32000, stream: true });

    const other = deriveRequest(
      document,
      ownProfile(otherModelProfile()),
      turn,
      placement,
      fixtureValues(placement, { model: "other-model" }),
    );
    expect(texts(other).slice(1)).toEqual([
      "You are a Claude agent, built on Anthropic's Claude Agent SDK. Other preamble.",
      sections.join("\n\n"),
    ]);
    expect(names(other)).toEqual(["Read", "Bash", "Agent"]);
    const compact = deriveRequest(
      document,
      ownProfile(otherModelProfile()),
      { type: "compact" },
      placement,
      fixtureValues(placement, { model: "other-model" }),
    );
    expect(texts(compact).at(-1)).toBe(sections.join("\n\n"));

    const earlier = deriveRequest(
      withSnapshot(read, first, ["Not this one."]),
      ownProfile(otherModelProfile()),
      turn,
      placement,
      fixtureValues(placement, { model: "other-model" }),
    );
    expect(texts(earlier).at(-1)).toBe(
      "\nYou are an agent working with the user toward their goals.\n\n# Tools\nUse Read to read files and Bash to run commands.",
    );

    // The full session's shape row declares Agent beyond the string's own, which rides after Bash, the own tool
    // it followed there (GAPS declared-tools); the foreign document declares nothing.
    for (const [noRow, declared] of [
      [foreignDocument(), ["Read", "Bash"]],
      [await readSession(FULL_SESSION), ["Read", "Bash", "Agent"]],
    ] as const) {
      const fresh = deriveRequest(
        noRow,
        ownProfile(otherModelProfile()),
        turn,
        placement,
        fixtureValues(placement, { model: "other-model" }),
      );
      expect(texts(fresh).at(-1)).toEndWith(" Other model.");
      expect(fresh.system?.at(-1)?.origin).toEqual({ from: "prompt" });
      expect(names(fresh)).toEqual([...declared]);
    }
    // Under a profile whose own tools are the three the shape row declares, the derive sends them as the shape row
    // recorded them (its descriptions), not as the profile defines them (GAPS declared-tools).
    const recordedOwn = deriveRequest(
      read,
      ownProfile(ownProfileOf(["Read", "Bash", "Agent"].map(ownTool))),
      turn,
      placement,
      fixtureValues(placement, { model: SESSION_MODEL }),
    );
    expect(toolLines(recordedOwn)).toEqual([
      "Read: Reads a file from the local filesystem.",
      "Bash: Executes a bash command.",
      "Agent: Launch a new agent.",
    ]);

    // The row's tools replace the string's own definitions by name, the inner definition and not the outer text,
    // in the string's own order (a reversed row drew the string's order); an own tool the row lacks rides deferred.
    const descriptions = (request: Request): (string | undefined)[] =>
      (request.tools ?? []).map((tool) =>
        tool.type === "function" ? tool.description : undefined,
      );
    const toolRow = (tools: JsonObject[]): SessionDocument =>
      declaring(
        edited(document, snapshotKeys(latest), (row: JsonObject) => ({ ...row, tools })),
        rowWires(tools),
      );
    const named = toolRow([
      snapshotTool("Bash", "Runs, as the snapshot says.", { command: { type: "string" } }),
      snapshotTool("Read", "Reads, as the snapshot says."),
    ]);
    const swapped = deriveRequest(
      named,
      ownProfile(otherModelProfile()),
      turn,
      placement,
      fixtureValues(placement, { model: "other-model" }),
    );
    expect(names(swapped)).toEqual(["Read", "Bash"]);
    expect(descriptions(swapped)).toEqual([
      "Reads, as the snapshot says.",
      "Runs, as the snapshot says.",
    ]);
    expect(swapped.tools?.[1]).toMatchObject({
      type: "function",
      parameters: { type: "object", properties: { command: { type: "string" } } },
    });
    expect(
      descriptions(
        deriveRequest(
          named,
          ownProfile(sessionProfile),
          turn,
          placement,
          fixtureValues(placement, { model: SESSION_MODEL }),
        ),
      ),
    ).toEqual(["Reads, as the snapshot says.", "Runs, as the snapshot says."]);
    // An empty tools list reads as a row without tools (measured: the string's own, tool search on, nothing added);
    // the control declares the same nothing.
    const emptied = deriveRequest(
      toolRow([]),
      ownProfile(sessionProfile),
      turn,
      placement,
      fixtureValues(placement, { model: SESSION_MODEL }),
    );
    expect(toolLines(emptied)).toEqual(
      toolLines(
        deriveRequest(
          without(toolRow([]), snapshotKeys(latest, "tools")),
          ownProfile(sessionProfile),
          turn,
          placement,
          fixtureValues(placement, { model: SESSION_MODEL }),
        ),
      ),
    );
    expect(toolLines(emptied).some((line) => line.endsWith("(deferred)"))).toBe(false);
    // A row lacking both own tools draws each deferred at its place after the row's leading extra.
    const lackingBoth = deriveRequest(
      toolRow([snapshotTool("Grep", "Searches.")]),
      ownProfile(otherModelProfile()),
      turn,
      placement,
      fixtureValues(placement, { model: "other-model" }),
    );
    expect(
      (lackingBoth.tools ?? []).map((tool) =>
        tool.type === "function" ? [tool.name, tool.extras?.defer_loading === true] : [tool.type],
      ),
    ).toEqual([
      ["Grep", false],
      ["Read", true],
      ["Bash", true],
    ]);
    const partials: JsonObject[] = [{ name: "Read" }, { name: "Read", schema: { name: "Read" } }];
    for (const partial of partials) {
      expect(() =>
        deriveRequest(
          toolRow([partial]),
          ownProfile(otherModelProfile()),
          turn,
          placement,
          fixtureValues(placement, { model: "other-model" }),
        ),
      ).toThrow("tools without a whole definition");
    }

    expect(() =>
      deriveRequest(
        withSnapshot(read, latest, "not a list"),
        ownProfile(sessionProfile),
        turn,
        placement,
        fixtureValues(placement, { model: SESSION_MODEL }),
      ),
    ).toThrow("latest prompt_snapshot row");
  });
});

/** The facts the identity test reads off a derived request's system blocks: the identity block's text and origin, and the origins of the prompt block and the header. */
interface SystemShape {
  readonly identity: {
    readonly text: string | undefined;
    readonly origin: SystemOrigin | undefined;
  };
  readonly prompt: SystemOrigin | undefined;
  readonly header: SystemOrigin | undefined;
}

function systemShapeOf(request: Request): SystemShape {
  const [header, identity, prompt] = request.system ?? [];

  return {
    identity: { text: identity?.text, origin: identity?.origin },
    prompt: prompt?.origin,
    header: header?.origin,
  };
}

// The shape a snapshot row draws: the identity block the sentence the resume replays where there is one, else the
// string's own (the marked one of `otherModelProfile`'s turn body, the fixture's of its compaction body), the prompt
// block the row's, the header the profile's.
function expectedShape(turn: Turn, replayed: string | undefined): SystemShape {
  const own =
    turn.type === "compact"
      ? "You are a Claude agent, built on Anthropic's Claude Agent SDK."
      : "You are a Claude agent, built on Anthropic's Claude Agent SDK. Other preamble.";
  const injected = { from: "injected", kind: "prompt_snapshot" } as const;
  const kept = { from: "prompt" } as const;

  return {
    identity:
      replayed === undefined ? { text: own, origin: kept } : { text: replayed, origin: injected },
    prompt: injected,
    header: kept,
  };
}

test("the identity block is the latest prompt_snapshot row's cliPrefix where it is one of the binary's own sentences, else the string's own, on a user turn and a compaction alike; a non-string refuses", async () => {
  // Measured on 2.1.353 and 2.1.358 by fenced resumes of hand-authored sessions, one field varied per run (GAPS
  // `prompt-snapshot`): the two Claude Code sentences came back verbatim; an arbitrary sentence, the SDK sentence
  // with words after it or without its period, an empty string, and the sentence on an earlier row alone each
  // drew the string's own; a number drew the string's own sentence and prompt, the row dropped whole.
  await withScratch(async (home) => {
    const read = await readSession(await beforeCompaction(home));
    const placement = { home, userHome: home, workspace: WORKSPACE, tree: FULL_TREE };
    const [first, latest] = snapshotSteps(read);
    if (first === undefined || latest === undefined)
      throw new Error("the fixture lost its snapshot rows");
    const profile = otherModelProfile();
    const sdk =
      "You are Claude Code, Anthropic's official CLI for Claude, running within the Claude Agent SDK.";
    const cli = "You are Claude Code, Anthropic's official CLI for Claude.";
    const turns: readonly Turn[] = [{ type: "user", text: "And now?" }, { type: "compact" }];
    const derive = (document: SessionDocument, turn: Turn): Request =>
      deriveRequest(
        document,
        ownProfile(profile),
        turn,
        placement,
        fixtureValues(placement, { model: "other-model" }),
      );
    // Each case: the row the field goes on, its value, and the sentence replayed, none for the string's own.
    const cases: readonly (readonly [string, number, string, string | undefined])[] = [
      ["the SDK sentence", latest, sdk, sdk],
      ["the CLI sentence", latest, cli, cli],
      ["an arbitrary sentence", latest, "You are a hand-authored preamble.", undefined],
      ["the SDK sentence with words after it", latest, `${sdk} Extra words.`, undefined],
      ["the SDK sentence without its period", latest, sdk.slice(0, -1), undefined],
      ["an empty string", latest, "", undefined],
      ["the SDK sentence on an earlier row alone", first, sdk, undefined],
    ];

    for (const [name, index, value, replayed] of cases) {
      const document = planted(read, snapshotKeys(index, "cliPrefix"), value);
      for (const turn of turns) {
        expect(systemShapeOf(derive(document, turn)), `${name} on a ${turn.type} turn`).toEqual(
          expectedShape(turn, replayed),
        );
      }
    }

    expect(() =>
      derive(planted(read, snapshotKeys(latest, "cliPrefix"), 7), { type: "compact" }),
    ).toThrow("cliPrefix that is no string");
  });
});

// A wire definition of the string's own, as the profile's turn body carries it.
function ownTool(name: string): JsonObject {
  return {
    name,
    description: `${name} (own)`,
    input_schema: { type: "object", properties: {} },
  };
}

// Each tool of a request as one line: its name and description, a deferred one marked; a server tool its type.
function toolLines(request: Request): string[] {
  return (request.tools ?? []).map((tool) =>
    tool.type === "function"
      ? `${tool.name}: ${tool.description}${tool.extras?.defer_loading === true ? " (deferred)" : ""}`
      : tool.type,
  );
}

// The removal notice's one line naming `names`, whole.
function removedServerLine(...names: readonly string[]): string {
  return `${REMOVED_SERVER_LINE}${names.join(", ")}`;
}

// The removal-notice lines of a request's system turn, each whole: the harness writes one naming every gone
// server's tools (GAPS listing-withdrawal), so a name beside the expected ones or a second line fails the comparison
// against the one expected line; none where the turn carries no notice.
function removalNoticeLines(request: Request): string[] {
  return systemTurnText(request)
    .split("\n")
    .filter((line) => line.startsWith(REMOVED_SERVER_LINE));
}

// The names among `names` the system turn mentions anywhere, so a dropped entry is held to no mention at all.
function mentionedIn(request: Request, names: readonly string[]): string[] {
  const turn = systemTurnText(request);

  return names.filter((name) => turn.includes(name));
}

// `document` with `step` inserted before its last step.
function withStepBeforeLast(document: SessionDocument, step: Step): SessionDocument {
  const steps = document.trajectory.trajectories[0]?.steps ?? [];

  return withSteps(document, steps.toSpliced(-1, 0, step));
}

// `document` with `names` loaded through ToolSearch before its last step: a result referencing each, then a record
// defining each.
function loadedThrough(document: SessionDocument, names: readonly string[]): SessionDocument {
  return withStepBeforeLast(
    withStepBeforeLast(document, agentStep("Loading.", [toolSearchAction("s1", names, 1)])),
    recordStep("00000000-0000-4000-8000-0000000000c2", names),
  );
}

/** The fixture session before its compaction, read back under `home`, with its latest snapshot row's tools replaced per call and its shape row declaring them. */
interface SnapshotRowFixture {
  readonly read: SessionDocument;
  readonly placement: Placement;

  /** `document` (the read session by default) with the latest snapshot row's tools replaced by `names`, each as the row defines it through `entry` (the harness's own entry by default), and declared as a session that sent them does. */
  readonly rowOf: (
    names: readonly string[],
    document?: SessionDocument,
    entry?: (tool: JsonObject) => JsonObject,
  ) => SessionDocument;
}

// The wire definitions a planted snapshot row's tools carry under `schema`, which its shape row declares.
function rowWires(tools: readonly JsonObject[]): JsonObject[] {
  return tools.flatMap((tool) => (isJsonObject(tool.schema) ? [tool.schema] : []));
}

// `document` declaring `tools` as a session whose request sent them does: on its last shape row (a side row the
// reader keeps before a response's first row) and, as the reader derives them, on `agent.tools`; a planted row
// beside the fixture's own shape row would pair what no session pairs.
function declaring(document: SessionDocument, tools: readonly JsonObject[]): SessionDocument {
  const shapeRows = stepsOf(document).flatMap((step, index) =>
    (recordOf(step)?.entries ?? []).flatMap((entry, position) =>
      entry.before.flatMap((row, before) =>
        row.type === SHAPE_ROW
          ? [RECORD_PATHS.step(index, "entries", position, "before", before)]
          : [],
      ),
    ),
  );
  const last = shapeRows.at(-1);
  if (last === undefined) throw new Error("the fixture lost its shape row");

  return planted(
    planted(document, [...last, "shape", "tools"], tools),
    ["trajectories", 0, "trajectory", "agent", "tools"],
    tools.map(toolDefinitionOf),
  );
}

async function snapshotRowFixture(
  home: string,
  edit?: (row: StoreRow) => StoreRow,
): Promise<SnapshotRowFixture> {
  const read = await readSession(await beforeCompaction(home, [], edit));
  const placement = { home, userHome: home, workspace: WORKSPACE, tree: FULL_TREE };
  const latest = snapshotSteps(read).at(-1);
  if (latest === undefined) throw new Error("the fixture lost its snapshot rows");

  return {
    read,
    placement,
    rowOf: (names, document = read, entry = identity) => {
      const tools = names.map((name) => entry(snapshotTool(name, `${name}, as the row says.`)));

      return declaring(
        edited(document, snapshotKeys(latest), (row: JsonObject) => ({ ...row, tools })),
        rowWires(tools),
      );
    },
  };
}

// The fixture profile under the session's own model, its turn body's tools replaced by `tools`; the compaction
// body keeps the fixture's two.
function ownProfileOf(tools: readonly JsonObject[]): Profile {
  const fixture = { ...profile(), model: SESSION_MODEL };

  return {
    ...fixture,
    request: {
      ...fixture.request,
      turn: { ...fixture.request.turn, body: { ...fixture.request.turn.body, tools } },
    },
  };
}

// The harness's tool list on resume from a row naming tools beside the string's own (measured on 2.1.353 by fenced
// resumes with a planted row, GAPS `tool-order`), which nothing but this test holds the derive to: the own tools in
// the string's order, an extra right after the own tool it followed in the row, the placeholder before the last; an
// own tool the row lacks at its place, deferred, with the system turn announcing it (a row without Write under fable
// and sonnet-5-5).
test(
  "a snapshot row's extra tools follow the own tool each followed in the row, the own in the string's order, the placeholder before the last; " +
    "an own tool the row lacks rides deferred at its place with the announcement and its block; a compaction turn under such a row, a row naming the placeholder, and an own tool without a name refuse",
  async () => {
    await withScratch(async (home) => {
      const { placement, rowOf } = await snapshotRowFixture(home);
      const turn = { type: "user", text: "And now?" } as const;
      const ownTools = ["Agent", "Bash", "DeferredToolPlaceholder", "Write"].map(ownTool);
      const own = ownProfileOf(ownTools);
      const sent = (names: readonly string[], profile = own): string[] =>
        toolLines(
          deriveRequest(
            rowOf(names),
            ownProfile(profile),
            turn,
            placement,
            fixtureValues(placement, { model: SESSION_MODEL }),
          ),
        );

      // Each case: the row's order, then the list the harness sends for it.
      const cases: [string, readonly string[], readonly string[]][] = [
        [
          "extras after Write and after Agent, the own reversed",
          ["Write", "AskUserQuestion", "Bash", "Agent", "EnterPlanMode"],
          ["Agent", "EnterPlanMode", "Bash", "Write", "DeferredToolPlaceholder", "AskUserQuestion"],
        ],
        [
          "an extra leading",
          ["EnterPlanMode", "Agent", "Bash", "Write"],
          ["EnterPlanMode", "Agent", "Bash", "DeferredToolPlaceholder", "Write"],
        ],
        [
          "two extras after the last own tool keep their relative order, the run split by the placeholder before the last",
          ["Agent", "Bash", "Write", "AskUserQuestion", "EnterPlanMode"],
          ["Agent", "Bash", "Write", "AskUserQuestion", "DeferredToolPlaceholder", "EnterPlanMode"],
        ],
        [
          "the control: no extra, the own reversed",
          ["Write", "Bash", "Agent"],
          ["Agent", "Bash", "DeferredToolPlaceholder", "Write"],
        ],
      ];
      for (const [label, row, expected] of cases) {
        expect(sent(row), label).toEqual(
          expected.map((name) =>
            name === "DeferredToolPlaceholder"
              ? `${name}: ${name} (own)`
              : `${name}: ${name}, as the row says.`,
          ),
        );
      }

      // A row lacking own tools (Bash here; Write, then Edit and Write, in the fenced resumes) draws each at its place
      // from the string's own definition with `defer_loading`, the system turn's text naming them one per line in the
      // string's order and one `tool_addition` block per name after the text, the turn's cache mark on the last.
      // The system turn's text ends in the announcement (the listings the session's rows never announced lead it),
      // and the blocks after the text are the additions; each with the tool lines.
      const announced = (lacking: Request): [string | undefined, readonly Part[], string[]] => {
        const [text, ...blocks] = (lacking.messages ?? []).at(-1)?.parts ?? [];
        const tail = text?.type === "text" ? text.text.split("\n\n").at(-1) : undefined;

        return [tail, blocks, toolLines(lacking)];
      };
      const block = (name: string, last: boolean): Part => ({
        type: "opaque",
        body: {
          type: "tool_addition",
          tool: { type: "tool_reference", name },
          ...(last ? { cache_control: { type: "ephemeral" } } : {}),
        },
        origin: { from: "injected", kind: "system-turn" },
      });
      const lackingBash = deriveRequest(
        rowOf(["Write", "Agent", "AskUserQuestion"]),
        ownProfile(own),
        turn,
        placement,
        fixtureValues(placement, { model: SESSION_MODEL }),
      );
      expect(announced(lackingBash)).toEqual([
        "The following tools just became available and are ready to use:\nBash",
        [block("Bash", true)],
        [
          "Agent: Agent, as the row says.",
          "AskUserQuestion: AskUserQuestion, as the row says.",
          "Bash: Bash (own) (deferred)",
          "DeferredToolPlaceholder: DeferredToolPlaceholder (own)",
          "Write: Write, as the row says.",
        ],
      ]);
      expect((lackingBash.messages ?? []).at(-1)).toMatchObject({
        extras: { role: "system" },
        origin: { from: "injected", kind: "system-turn" },
      });
      expect(
        announced(
          deriveRequest(
            rowOf(["Agent"]),
            ownProfile(own),
            turn,
            placement,
            fixtureValues(placement, { model: SESSION_MODEL }),
          ),
        ),
      ).toEqual([
        "The following tools just became available and are ready to use:\nBash\nWrite",
        [block("Bash", false), block("Write", true)],
        [
          "Agent: Agent, as the row says.",
          "Bash: Bash (own) (deferred)",
          "DeferredToolPlaceholder: DeferredToolPlaceholder (own)",
          "Write: Write (own) (deferred)",
        ],
      ]);
      // The deferred flag is the derive's, whatever the string's own definition says of it: an own tool the row lacks
      // rides deferred under a definition carrying `defer_loading` false too (GAPS deferred-own-framing).
      const inlineBash = ownProfileOf(
        ownTools.map((tool) => (tool.name === "Bash" ? { ...tool, defer_loading: false } : tool)),
      );
      expect(sent(["Write", "Agent"], inlineBash)).toEqual([
        "Agent: Agent, as the row says.",
        "Bash: Bash (own) (deferred)",
        "DeferredToolPlaceholder: DeferredToolPlaceholder (own)",
        "Write: Write, as the row says.",
      ]);
      // Under a model switch with a budget, the announcement stands after the model piece and the deferred listing
      // and before the budget, as the fenced resumes placed it (after the model piece under sonnet-5-5, before the
      // budget under fable).
      const switched = systemTurnsProfile([
        PIECES.environment,
        PIECES.model,
        PIECES.deferred,
        PIECES.budget,
        PIECES.date,
      ]);
      const switchedOwn = {
        ...switched,
        request: {
          ...switched.request,
          turn: {
            ...switched.request.turn,
            body: { ...switched.request.turn.body, tools: ownTools },
          },
        },
      };
      const combined = deriveRequest(
        rowOf(["Write", "Agent"]),
        ownProfile(switchedOwn),
        turn,
        placement,
        fixtureValues(placement, {}),
      );
      const [text, ...blocks] = (combined.messages ?? []).at(-1)?.parts ?? [];
      const pieces = text?.type === "text" ? text.text.split("\n\n") : [];
      expect(pieces).toHaveLength(4);
      expect(pieces[0]).toBe(PIECES.model);
      expect(pieces[1]).toStartWith(
        "The following deferred tools are now available via ToolSearch.\n",
      );
      expect(pieces[2]).toBe(
        "The following tools just became available and are ready to use:\nBash",
      );
      expect(pieces[3]).toBe(PIECES.budget);
      expect(blocks).toEqual([block("Bash", true)]);
      // The compaction request's announcement is unmeasured, as is the reminders layout's, so both refuse by name
      // (the compaction body's own tools are the fixture's two).
      expect(() =>
        deriveRequest(
          rowOf(["Write", "Agent"]),
          ownProfile(own),
          { type: "compact" },
          placement,
          fixtureValues(placement, { model: SESSION_MODEL }),
        ),
      ).toThrow(
        "lacks Read, Bash of the model string's own tools, which the harness announces on a user turn; what the compaction request carries is unmeasured",
      );
      const remindersOwn = {
        ...own,
        request: {
          ...own.request,
          turn: {
            ...own.request.turn,
            body: {
              ...own.request.turn.body,
              messages: remindersProfile(SESSION_MODEL).request.turn.body.messages ?? [],
            },
          },
        },
      };
      expect(() =>
        deriveRequest(
          rowOf(["Write", "Agent"]),
          ownProfile(remindersOwn),
          turn,
          placement,
          fixtureValues(placement, { model: SESSION_MODEL }),
        ),
      ).toThrow("the announcement's place under the reminders layout is unmeasured");
      const wrappedTurns = systemTurnsProfile([...CONTEXT_PIECES, PIECES.date].map(wrapped));
      const wrappedOwn = {
        ...own,
        request: {
          ...own.request,
          turn: {
            ...own.request.turn,
            body: {
              ...own.request.turn.body,
              messages: wrappedTurns.request.turn.body.messages ?? [],
            },
          },
        },
      };
      expect(() =>
        deriveRequest(
          rowOf(["Write", "Agent"]),
          ownProfile(wrappedOwn),
          turn,
          placement,
          fixtureValues(placement, { model: SESSION_MODEL }),
        ),
      ).toThrow("the announcement's place under the wrapped-system-turns layout is unmeasured");
      expect(() => sent(["Agent", "Bash", "DeferredToolPlaceholder", "Write"])).toThrow(
        "names DeferredToolPlaceholder",
      );

      // An own tool without a name (a server tool the string carries opaque) has no place the row can give it.
      const opaque = {
        ...own,
        request: {
          ...own.request,
          turn: {
            ...own.request.turn,
            body: {
              ...own.request.turn.body,
              tools: [...ownTools, { type: "web_search_20250305" }],
            },
          },
        },
      };
      expect(() =>
        deriveRequest(
          rowOf(["Agent", "Bash", "Write"]),
          ownProfile(opaque),
          turn,
          placement,
          fixtureValues(placement, { model: SESSION_MODEL }),
        ),
      ).toThrow("without a name");
    });
  },
);

// The store writes `caller: {type: "direct"}` on every tool_use block of a response; the fixture's rows carry none,
// so a test of what the resume does with it adds it to each.
function withCallers(row: StoreRow): StoreRow {
  if (row.type !== "assistant") return row;

  const assistant = row as AssistantRow;
  const content = assistant.message.content.map((block) =>
    block.type === "tool_use" ? { ...block, caller: { type: "direct" } } : block,
  );

  return { ...assistant, message: { ...assistant.message, content } };
}

// A snapshot row without ToolSearch, where the string's own tools have it, resumes with tool search off (fenced
// resumes of a planted row under fable and sonnet-5-5, GAPS tool-order and tool-caller), which nothing but this test
// holds the derive to: every tool inline in name order with the row's definitions and no placeholder, and no `caller`
// on any tool_use block, where the control row keeps the string's list and the callers the store wrote.
test(
  "a snapshot row without ToolSearch sends the own tools and the deferred listing inline in name order with the row's definitions and no caller on a tool_use block; " +
    "the member's definition for a name the row lacks; a profile without the member, or a name neither holds, refuses; with ToolSearch kept an own tool the row lacks rides deferred at its place",
  async () => {
    await withScratch(async (home) => {
      const { placement, rowOf } = await snapshotRowFixture(home, withCallers);
      const turn = { type: "user", text: "And now?" } as const;
      // The string's own tools with ToolSearch among them and the placeholder deferred, as the fenced controls carry
      // it; its deferred listing is the fixture's, WebFetch alone; its beta set carries the advanced-tool-use beta
      // between the fixture's two.
      const placeholder = { ...ownTool("DeferredToolPlaceholder"), defer_loading: true };
      const searchOn = ownProfileOf([
        ...["Agent", "Bash", "ToolSearch"].map(ownTool),
        placeholder,
        ownTool("Write"),
      ]);
      const betas = "example-beta-2026-01-01,advanced-tool-use-2025-11-20,fixture-beta-2026-02-02";
      const bare = {
        ...searchOn,
        request: {
          ...searchOn.request,
          turn: {
            ...searchOn.request.turn,
            headers: { ...searchOn.request.turn.headers, "anthropic-beta": betas },
          },
        },
      };
      // The profile's inline-tools member request: the binary's own definition of every tool it sends inline.
      const memberTool = (name: string): JsonObject => ({
        name,
        description: `${name}, as the member says.`,
        input_schema: { type: "object", properties: {} },
      });
      const memberOf = (names: readonly string[]): Profile => ({
        ...bare,
        request: {
          ...bare.request,
          members: {
            [INLINE_TOOLS_MEMBER]: {
              query: "",
              headers: {},
              body: { tools: names.map(memberTool) },
            },
          },
        },
      });
      const own = memberOf(["Agent", "Bash", "WebFetch", "Write"]);
      const requestOf = (names: readonly string[], under: Profile = own): Request =>
        deriveRequest(
          rowOf(names),
          ownProfile(under),
          turn,
          placement,
          fixtureValues(placement, {}),
        );
      // Each tool_call's `caller` key: its value where the key is present, "absent" where the block has none.
      const callers = (request: Request): JsonValue[] =>
        (request.messages ?? []).flatMap((message) =>
          message.parts.flatMap((part) => {
            if (part.type !== "tool_call") return [];

            const extras = part.extras ?? {};

            return ["caller" in extras ? extras.caller : "absent"];
          }),
        );
      const rowLine = (name: string): string => `${name}: ${name}, as the row says.`;

      // The off row names an extra beyond the own tools and the listing, which the live drops there and the derive
      // carries as the session declares it, in name order (GAPS declared-tools).
      const off = requestOf(["Write", "WebFetch", "AskUserQuestion", "Bash", "Agent"]);
      expect(toolLines(off)).toEqual(
        ["Agent", "AskUserQuestion", "Bash", "WebFetch", "Write"].map(rowLine),
      );
      // The control: a row naming the string's own tools, as the harness writes one, resumes with tool search on.
      const on = requestOf(["Agent", "Bash", "ToolSearch", "Write"]);
      expect(toolLines(on)).toEqual([
        rowLine("Agent"),
        rowLine("Bash"),
        rowLine("ToolSearch"),
        "DeferredToolPlaceholder: DeferredToolPlaceholder (own) (deferred)",
        rowLine("Write"),
      ]);
      expect(callers(on).length).toBeGreaterThan(0);
      expect(callers(on)).toEqual(callers(on).map(() => ({ type: "direct" })));
      expect(callers(off)).toEqual(callers(on).map(() => "absent"));
      expect(on.headers["anthropic-beta"]).toBe(betas);
      expect(off.headers["anthropic-beta"]).toBe("example-beta-2026-01-01,fixture-beta-2026-02-02");
      // The turn's system message announces the deferred listing with tool search on and not with it off (fenced
      // resumes of a hand-authored session the harness reads as its own, under fable); the fixture's heading spells
      // the listing's opening. Without the derive's piece filter under such a row the off case announces it.
      const announcesListing = (request: Request): boolean =>
        texts((request.messages ?? []).at(-1)).some((text) =>
          text.includes("deferred tools are now available via ToolSearch"),
        );
      expect(announcesListing(on)).toBe(true);
      expect(announcesListing(off)).toBe(false);

      // A name the row lacks, deferred or own, comes from the member request as the binary's own (a planted row
      // without ToolSearch and Write under fable); a profile without the member, or a name neither holds, refuses.
      const memberLine = (name: string): string => `${name}: ${name}, as the member says.`;
      expect(toolLines(requestOf(["Write", "Bash", "Agent"]))).toEqual([
        rowLine("Agent"),
        rowLine("Bash"),
        memberLine("WebFetch"),
        rowLine("Write"),
      ]);
      expect(toolLines(requestOf(["WebFetch", "Bash", "Agent"]))).toEqual([
        rowLine("Agent"),
        rowLine("Bash"),
        rowLine("WebFetch"),
        memberLine("Write"),
      ]);
      // A profile without the member refuses the tool-search-off resume whether or not the row holds every name.
      expect(() => requestOf(["Write", "Bash", "Agent"], bare)).toThrow(
        "the profile keeps no inline-tools member",
      );
      expect(() =>
        requestOf(["Write", "WebFetch", "AskUserQuestion", "Bash", "Agent"], bare),
      ).toThrow("the profile keeps no inline-tools member");
      expect(() => requestOf(["Write", "Bash", "Agent"], memberOf(["Agent"]))).toThrow(
        "lacks WebFetch, which neither the shape row's declaration nor the profile's inline-tools member defines",
      );
      expect(() =>
        requestOf(["Agent", "Bash", "DeferredToolPlaceholder", "WebFetch", "Write"]),
      ).toThrow("names DeferredToolPlaceholder");
      // With ToolSearch kept in the row and the string alike, a row lacking an own tool draws it deferred at its place
      // and the system turn announces it with its block (GAPS tool-order), so a suppression keyed on ToolSearch fails here.
      const kept = requestOf(["ToolSearch", "Bash", "Agent"]);
      expect(toolLines(kept)).toEqual([
        rowLine("Agent"),
        rowLine("Bash"),
        rowLine("ToolSearch"),
        "DeferredToolPlaceholder: DeferredToolPlaceholder (own) (deferred)",
        "Write: Write (own) (deferred)",
      ]);
      const announcement = (kept.messages ?? []).at(-1);
      expect(announcement).toMatchObject({ extras: { role: "system" } });
      expect(texts(announcement).at(-1)).toEndWith(
        "The following tools just became available and are ready to use:\nWrite",
      );
      expect(announcement?.parts.at(-1)).toEqual({
        type: "opaque",
        body: {
          type: "tool_addition",
          tool: { type: "tool_reference", name: "Write" },
          cache_control: { type: "ephemeral" },
        },
        origin: { from: "injected", kind: "system-turn" },
      });
    });
  },
);

// The derive holds a stored reference to the string's own tools: the fixture profile's inline Read and Bash and
// its deferred WebFetch stand, a name none of them has goes, and the text the composer adds names its kind.
test("a derived ToolSearch result keeps the references to the profile's inline and deferred tools, drops the rest, and names the loaded text as injected", async () => {
  const steps = [
    userStep("Load it."),
    agentStep("Searching.", [
      search("s1", [reference("WebFetch"), reference("Bash"), reference("TaskCreate")]),
    ]),
    agentStep("Done."),
  ];
  const document = suiteDocument("search-derive-doc", steps);
  await withScratch((scratch) => {
    const placement = placedAt(scratch, scratch);
    const request = derive(document, { type: "user", text: "Next." }, placement, {});
    const results = request.messages?.find((message) => message.parts[0]?.type === "tool_result");
    const [result, text] = results?.parts ?? [];

    expect(results?.origin).toEqual({
      from: "step",
      step: stepIdAt(rootTrajectory(document.trajectory), 1),
    });
    expect(result?.type === "tool_result" ? result.parts : undefined).toEqual([
      { type: "opaque", body: referenceBlock("WebFetch") },
      { type: "opaque", body: referenceBlock("Bash") },
    ]);
    expect(text).toEqual({
      type: "text",
      text: TOOL_LOADED,
      origin: { from: "injected", kind: "tool-loaded" },
      extras: { type: "text" },
    });
  });
});

// The tool set a stored reference is held to follows the settings as the tools and the listing do: a bare deny rule
// on an inline tool (Bash) and on a deferred one (WebFetch) drops their references and keeps WebSearch's.
test("a bare deny rule drops a stored reference to its tool, inline or deferred, and an undenied deferred tool's reference stays with the loaded text", async () => {
  const document = suiteDocument("search-deny-doc", [
    userStep("Load it."),
    agentStep("Searching.", [
      search("s1", [reference("Bash"), reference("WebFetch"), reference("WebSearch")]),
    ]),
    agentStep("Done."),
  ]);
  const referenced = (request: Request): JsonObject[] => {
    const results = request.messages?.find((message) => message.parts[0]?.type === "tool_result");
    const [result] = results?.parts ?? [];

    return (
      (result?.type === "tool_result" ? result.parts : [])?.flatMap((part) =>
        part.type === "opaque" ? [part.body] : [],
      ) ?? []
    );
  };
  await withScratch(async (scratch) => {
    const lab = await settingsLab(scratch);
    expect(referenced(lab.at(document))).toEqual(
      ["Bash", "WebFetch", "WebSearch"].map(referenceBlock),
    );

    lab.set(lab.files.project, { permissions: { deny: ["WebFetch", "Bash"] } });
    const denied = lab.at(document);
    expect(referenced(denied)).toEqual([referenceBlock("WebSearch")]);
    expect(
      texts(denied.messages?.find((message) => message.parts[0]?.type === "tool_result")),
    ).toEqual([TOOL_LOADED]);
  });
});

// A snapshot row's unloaded MCP tools ride as the row defines them whatever the config file names, an unnamed
// server's only where the entry carries `server` (the session supplies the tools: a session under an orchestrator's
// server, resumed with none). Nothing but this test holds the derive to their order: after the own tools by name
// with letter case aside whatever the row's (fenced resumes of a planted row under fable and sonnet-5-5 with a
// stdio server named in the user-home's config file: the server offered zeta before alpha), the placeholder before
// the last, on a user turn and a compaction alike, the turn's last message naming an unnamed server's row tools in
// the removal notice, that line whole. The file decides the served servers alone: a server is matched in the form
// its tools' names carry (`my.server` as `my_server`, the permissions page), the one configured name prefixing the
// tool's rest (`a__b` beside `a`, the changelog's names). A server the file names with none of its tools in the
// row, the shape row's declaration or the deferred listing refuses by file, as its tools reach the request through
// a handshake the derive does not perform; a row's tool a `deferred_tools_delta` row lists counts as listed.
test(
  "a snapshot row's unloaded MCP tools ride after the own tools in name order with the row's definitions whatever the config file names, the placeholder before the last, on a compaction too, the notice naming an unnamed server's; " +
    "a server with no tool in the rows refuses; two servers prefixing one name count each as seen; a plugin's server and a bare MCP name read as unserved, the tool riding with its entry keyed; an unnamed server's entry without `server` drops",
  async () => {
    await withScratch(async (home) => {
      const { read, placement, rowOf } = await snapshotRowFixture(home);
      const turn = { type: "user", text: "And now?" } as const;
      // The compaction body's tools are the turn body's too, so a compaction turn reads the same own list.
      const withTools = (tools: readonly JsonObject[]): Profile => {
        const profile = ownProfileOf(tools);
        const { compact } = profile.request;

        return {
          ...profile,
          request: {
            ...profile.request,
            compact: compact === null ? null : { ...compact, body: { ...compact.body, tools } },
          },
        };
      };
      const own = withTools(["Agent", "Bash", "DeferredToolPlaceholder", "Write"].map(ownTool));
      const requestOf = (
        names: readonly string[],
        profile = own,
        at: Turn = turn,
        document = read,
        entry: (tool: JsonObject) => JsonObject = identity,
      ): Request =>
        deriveRequest(
          rowOf(names, document, entry),
          ownProfile(profile),
          at,
          placement,
          fixtureValues(placement, { model: SESSION_MODEL }),
        );
      const sent = (...args: Parameters<typeof requestOf>): string[] =>
        toolLines(requestOf(...args));
      // The whole message sequence, the turn's own rows included; the tools are compared apart.
      const messagesOf = (request: Request): readonly Message[] | undefined => request.messages;
      const rowLine = (name: string): string => `${name}: ${name}, as the row says.`;
      const { root, path } = configFileOf(placement);
      const configFile = join(placement[root], path);
      // Beta after alpha is the reverse of their code-unit order, so the pair pins the case rule for row tools, which
      // is measured on loaded tools alone (GAPS mcp-row-tool); delta is another server's.
      const alpha = "mcp__example__alpha";
      const beta = "mcp__example__Beta";
      const delta = "mcp__other__delta";
      const row = ["Agent", "Bash", alpha, "Write", beta, delta];
      const controlRow = ["Agent", "Bash", "Write"];
      const control = ["Agent", "Bash", "DeferredToolPlaceholder", "Write"].map((name) =>
        name === "DeferredToolPlaceholder" ? `${name}: ${name} (own)` : rowLine(name),
      );
      const controlMessages = messagesOf(requestOf(controlRow));
      expect(controlMessages?.length).toBeGreaterThan(0);
      // The messages before the turn's last, which carries the notice for a gone server's tools; the control's are
      // read once, before a server is named, since a named server with no tool in the rows refuses.
      const leading = (messages: readonly Message[] | undefined): readonly Message[] | undefined =>
        messages?.slice(0, -1);
      const leadingControl = leading(controlMessages);

      // No config file: every MCP tool rides as the row defines it, after the own tools in name order, the
      // placeholder before the last; the row's order counts for nothing; the compaction request carries the same
      // list; one MCP tool stands last alone. The turn's last message names the row's tools of every unnamed server
      // in the removal notice (a harness-written row's stay, retracted; GAPS mcp-row-tool), the rest the control's.
      const placeholderLine = "DeferredToolPlaceholder: DeferredToolPlaceholder (own)";
      const ridden = [
        rowLine("Agent"),
        rowLine("Bash"),
        rowLine("Write"),
        rowLine(alpha),
        rowLine(beta),
        placeholderLine,
        rowLine(delta),
      ];
      expect(sent(row)).toEqual(ridden);
      expect(leading(messagesOf(requestOf(row)))).toEqual(leadingControl);
      expect(removalNoticeLines(requestOf(row))).toEqual([removedServerLine(alpha, beta, delta)]);
      expect(removalNoticeLines(requestOf(controlRow))).toEqual([]);
      expect(sent(["Agent", "Bash", "Write", beta, delta, alpha])).toEqual(ridden);
      expect(sent(row, own, { type: "compact" })).toEqual(ridden);
      expect(sent(["Agent", "Bash", "Write", beta])).toEqual([
        ...control.slice(0, 2),
        rowLine("Write"),
        placeholderLine,
        rowLine(beta),
      ]);

      // An unnamed server's entry without `server` (a hand-authored row's) drops with no mention, the shape row's
      // declaration of it counting for nothing; one carrying the key stays, retracted, each entry on its own, two of
      // one server parting (fenced resumes at 2.1.358 of the hand-authored session: its keyless entries dropped, the
      // keyed ones kept).
      const dropped = requestOf(row, own, turn, read, keyless);
      expect(toolLines(dropped)).toEqual(control);
      expect(removalNoticeLines(dropped)).toEqual([]);
      expect(mentionedIn(dropped, [alpha, beta, delta])).toEqual([]);
      const alphaKeyed = (tool: JsonObject): JsonObject =>
        tool.name === alpha ? tool : keyless(tool);
      const mixed = requestOf(row, own, turn, read, alphaKeyed);
      expect(toolLines(mixed)).toEqual([
        rowLine("Agent"),
        rowLine("Bash"),
        rowLine("Write"),
        placeholderLine,
        rowLine(alpha),
      ]);
      expect(removalNoticeLines(mixed)).toEqual([removedServerLine(alpha)]);
      expect(mentionedIn(mixed, [beta, delta])).toEqual([]);
      // Under a profile whose turn body carries no tool list the derive sends the declared tools as the shape row
      // lists them, and a dropped entry's declaration counts for nothing there too.
      const bare: Profile = {
        ...own,
        request: {
          ...own.request,
          turn: { ...own.request.turn, body: omit(own.request.turn.body, ["tools"]) },
        },
      };
      expect(sent(row, bare)).toEqual(row.map(rowLine));
      expect(sent(row, bare, turn, read, keyless)).toEqual(controlRow.map(rowLine));
      // A dropped entry the session also loaded through ToolSearch keeps its declaration there: the record's rule
      // carries the tool, the row's key or not.
      expect(
        sent([...controlRow, alpha], bare, turn, loadedThrough(read, [alpha]), keyless),
      ).toEqual([...controlRow, alpha].map(rowLine));

      // The file names `example`: the same list, the file deciding no membership; the notice names `other`'s alone.
      configureMcpServers(placement, "example");
      expect(sent(row)).toEqual(ridden);
      expect(leading(messagesOf(requestOf(row)))).toEqual(leadingControl);
      expect(removalNoticeLines(requestOf(row))).toEqual([removedServerLine(delta)]);
      // A named server's entry rides without the key (the planted rows the file named), the unnamed server's
      // without it drops, and no notice goes out.
      const namedPlanted = requestOf(row, own, turn, read, keyless);
      expect(toolLines(namedPlanted)).toEqual([
        rowLine("Agent"),
        rowLine("Bash"),
        rowLine("Write"),
        rowLine(alpha),
        placeholderLine,
        rowLine(beta),
      ]);
      expect(removalNoticeLines(namedPlanted)).toEqual([]);
      expect(mentionedIn(namedPlanted, [delta])).toEqual([]);
      // With tool search off (a row without ToolSearch where the string's own tools have it) the row's MCP tools
      // follow the inline list in name order, the row's definitions (fable, GAPS mcp-row-tool); the profile keeps
      // the inline-tools member, as a built one does (GAPS inline-tools).
      const searchable = withTools(
        ["Agent", "Bash", "ToolSearch", "DeferredToolPlaceholder", "Write"].map(ownTool),
      );
      const searchOn: Profile = {
        ...searchable,
        request: {
          ...searchable.request,
          members: {
            [INLINE_TOOLS_MEMBER]: {
              query: "",
              headers: {},
              // WebFetch carries a framing field beside its definition, which a declaration is laid over.
              body: {
                tools: [
                  ...["Agent", "Bash", "Write"].map(ownTool),
                  { ...ownTool("WebFetch"), input_examples: [{ url: "https://example.com" }] },
                ],
              },
            },
          },
        },
      };
      expect(sent(["Write", beta, "WebFetch", "Agent", alpha, "Bash", delta], searchOn)).toEqual(
        ["Agent", "Bash", "WebFetch", "Write", alpha, beta, delta].map(rowLine),
      );
      // With tool search off the same per-entry rule, the derive's: the unnamed server's keyless entry drops.
      expect(
        sent(
          ["Write", beta, "WebFetch", "Agent", alpha, "Bash", delta],
          searchOn,
          turn,
          read,
          keyless,
        ),
      ).toEqual(["Agent", "Bash", "WebFetch", "Write", alpha, beta].map(rowLine));

      // A server is matched in the form its tools carry: `my.server`'s tools are `mcp__my_server__`; the one
      // configured name prefixing the rest decides the server, `a__b`'s `lookup` or `a`'s `b__lookup`, and both
      // configured count each as seen.
      const dotted = "mcp__my_server__list";
      configureMcpServers(placement, "my.server");
      expect(sent([...controlRow, dotted])).toEqual([
        ...control.slice(0, 2),
        rowLine("Write"),
        "DeferredToolPlaceholder: DeferredToolPlaceholder (own)",
        rowLine(dotted),
      ]);
      const nested = "mcp__a__b__lookup";
      for (const name of ["a__b", "a"]) {
        configureMcpServers(placement, name);
        expect(sent([...controlRow, nested]), name).toEqual([
          ...control.slice(0, 2),
          rowLine("Write"),
          "DeferredToolPlaceholder: DeferredToolPlaceholder (own)",
          rowLine(nested),
        ]);
      }
      // Two configured names prefixing one tool count each as seen, the tool riding as the row defines it.
      configureMcpServers(placement, "a", "a__b");
      expect(sent([...controlRow, nested])).toEqual([
        ...control.slice(0, 2),
        rowLine("Write"),
        placeholderLine,
        rowLine(nested),
      ]);

      // A row's tool the session also loaded through ToolSearch (a result referencing it, a record defining it) goes
      // as the row has it with its server named, and as the record has it, before the placeholder, with it gone.
      const loaded = loadedThrough(read, [alpha]);
      configureMcpServers(placement, "example");
      // A loaded tool of a server the file does not name rides right before the placeholder, the placeholder before
      // the row's served one, the base list's last.
      expect(sent([...controlRow, alpha], own, turn, loadedThrough(read, [alpha, delta]))).toEqual([
        ...control.slice(0, 2),
        rowLine("Write"),
        `${delta}: ${delta}, as the record says. (deferred)`,
        "DeferredToolPlaceholder: DeferredToolPlaceholder (own)",
        rowLine(alpha),
      ]);
      expect(sent([...controlRow, alpha], own, turn, loaded)).toEqual([
        ...control.slice(0, 2),
        rowLine("Write"),
        "DeferredToolPlaceholder: DeferredToolPlaceholder (own)",
        rowLine(alpha),
      ]);
      // With `example` gone, the row's loaded tool leaves the base list for the seat before the placeholder, the
      // record's definition, which the harness restores, over the row's.
      configureMcpServers(placement, "docs");
      expect(sent([...controlRow, alpha, "mcp__docs__lookup"], own, turn, loaded)).toEqual([
        ...control.slice(0, 2),
        rowLine("Write"),
        `${alpha}: ${alpha}, as the record says. (deferred)`,
        placeholderLine,
        rowLine("mcp__docs__lookup"),
      ]);

      // An own tool the row lacks that the session loaded through ToolSearch stands at its own place as the record
      // defines it, and a tool the shape row declares after it follows it there (GAPS declared-tools).
      configureMcpServers(placement);
      const withRead = withTools(
        ["Agent", "Bash", "Read", "DeferredToolPlaceholder", "Write"].map(ownTool),
      );
      const loadedRead = declaring(
        rowOf(controlRow, loadedThrough(read, ["Read"])),
        rowWires(
          ["Agent", "Bash", "Read", "Extra", "Write"].map((name) =>
            snapshotTool(name, `${name}, as the shape row says.`),
          ),
        ),
      );
      expect(
        toolLines(
          deriveRequest(
            loadedRead,
            ownProfile(withRead),
            turn,
            placement,
            fixtureValues(placement, { model: SESSION_MODEL }),
          ),
        ),
      ).toEqual([
        rowLine("Agent"),
        rowLine("Bash"),
        "Read: Read, as the record says. (deferred)",
        "Extra: Extra, as the shape row says.",
        placeholderLine,
        rowLine("Write"),
      ]);

      // A row's MCP tool beside a tool ToolSearch loaded outside the string's deferred listing (Grep, the listing being
      // WebFetch alone): no capture shows the order, and the derive rides the loaded tool right before the placeholder
      // as it does a gone server's (GAPS mcp-row-tool).
      const loadedGrep = loadedThrough(read, ["Grep"]);
      configureMcpServers(placement, "example");
      expect(sent([...controlRow, alpha], own, turn, loadedGrep)).toEqual([
        ...control.slice(0, 2),
        rowLine("Write"),
        "Grep: Grep, as the record says. (deferred)",
        placeholderLine,
        rowLine(alpha),
      ]);

      // With tool search off, a tool the session loaded through ToolSearch from a server the config file no longer
      // names rides only where the shape row declares it (the inline list is the row's, the listing's and the
      // declaration's), with no notice, and a delta row beside it changes nothing (GAPS tool-order): the row's list.
      configureMcpServers(placement);
      const inlineRow = ["Write", "WebFetch", "Agent", "Bash"];
      const inlineLines = ["Agent", "Bash", "WebFetch", "Write"].map(rowLine);
      const inlineLoaded = requestOf(inlineRow, searchOn, turn, loadedThrough(read, [alpha]));
      const inlineListed = requestOf(
        inlineRow,
        searchOn,
        turn,
        withStepBeforeLast(
          loadedThrough(read, [alpha]),
          attachmentStep("00000000-0000-4000-8000-0000000000c3", {
            type: "deferred_tools_delta",
            addedNames: ["WebFetch"],
            removedNames: [],
          }),
        ),
      );
      for (const request of [inlineLoaded, inlineListed]) {
        expect(toolLines(request)).toEqual(inlineLines);
        expect(removalNoticeLines(request)).toEqual([]);
      }
      // The inline list takes the shape row's declaration too: a listed tool the row lacks as the shape row defines
      // it rather than the member's, a tool beyond the own tools and the listing, and an MCP tool only the shape
      // row declares after the list (GAPS declared-tools).
      const shaped = (name: string): string => `${name}: ${name}, as the shape row says.`;
      const declaredInline = declaring(
        rowOf(["Write", "Agent", "Bash"]),
        rowWires(
          ["Write", "Agent", "Bash", "WebFetch", "AskUserQuestion", alpha].map((name) =>
            snapshotTool(name, `${name}, as the shape row says.`),
          ),
        ),
      );
      const derivedInline = deriveRequest(
        declaredInline,
        ownProfile(searchOn),
        turn,
        placement,
        fixtureValues(placement, { model: SESSION_MODEL }),
      );
      expect(toolLines(derivedInline)).toEqual([
        rowLine("Agent"),
        shaped("AskUserQuestion"),
        rowLine("Bash"),
        shaped("WebFetch"),
        rowLine("Write"),
        shaped(alpha),
      ]);
      // The declaration's description and schema lie over the member's definition, its framing field kept.
      expect(
        derivedInline.tools?.find((tool) => tool.type === "function" && tool.name === "WebFetch"),
      ).toMatchObject({
        description: "WebFetch, as the shape row says.",
        extras: { input_examples: [{ url: "https://example.com" }] },
      });
      // The control row under the file: no tool of the server is in the row or the deferred listing, so the request
      // refuses by file; a delta row listing one of its tools as deferred counts, and the control's list stands.
      configureMcpServers(placement, "example");
      expect(() => sent(controlRow)).toThrow(
        `${configFile} sets mcpServers.example, none of whose tools the latest prompt_snapshot row carries, the shape row declares or the deferred listing lists, ` +
          "so what the harness sends for it follows a handshake; the derive starts no MCP server outside the process (GAPS mcp-row-tool); run with --live",
      );
      // A tool of the server only the shape row declares stands for it, and rides (GAPS declared-tools).
      const declaredOnly = declaring(
        rowOf(controlRow),
        rowWires(
          [...controlRow, alpha].map((name) =>
            snapshotTool(name, `${name}, as the shape row says.`),
          ),
        ),
      );
      expect(
        toolLines(
          deriveRequest(
            declaredOnly,
            ownProfile(own),
            turn,
            placement,
            fixtureValues(placement, { model: SESSION_MODEL }),
          ),
        ),
      ).toEqual([
        ...control.slice(0, 2),
        rowLine("Write"),
        placeholderLine,
        `${alpha}: ${alpha}, as the shape row says.`,
      ]);
      const listed = withStepBeforeLast(
        read,
        attachmentStep("00000000-0000-4000-8000-0000000000c1", {
          type: "deferred_tools_delta",
          addedNames: [alpha],
          removedNames: [],
        }),
      );
      expect(sent(controlRow, own, turn, listed)).toEqual(control);
      // With tool search off the delta row counts for nothing: the server's tools would ride inline from the row,
      // and the control row holds none, so the request refuses by file.
      expect(() => sent(controlRow, searchOn, turn, listed)).toThrow(
        `${configFile} sets mcpServers.example, none of whose tools the latest prompt_snapshot row carries or the shape row declares, and a deferred-tool row counts for nothing with tool search off, ` +
          "so what the harness sends for it follows a handshake; the derive starts no MCP server outside the process (GAPS mcp-row-tool); run with --live",
      );
      configureMcpServers(placement, "example", "docs");
      expect(() => sent(row)).toThrow("sets mcpServers.docs, none of whose tools");

      // A plugin's server, read on the segment before the first separator of a name no configured server prefixes
      // (a configured server named `plugin` keeps its tool), and an MCP name with no server and tool parts (a
      // trailing separator among them) read as unserved: the row's tool rides as the row defines it, its entry keyed
      // as the harness writes it.
      configureMcpServers(placement, "plugin");
      expect(sent([...controlRow, "mcp__plugin__lookup"])).toEqual([
        ...control.slice(0, 2),
        rowLine("Write"),
        placeholderLine,
        rowLine("mcp__plugin__lookup"),
      ]);
      expect(
        sent([...controlRow, "mcp__plugin_pack_tools__lookup", "mcp__plugin__lookup"]),
      ).toEqual([
        ...control.slice(0, 2),
        rowLine("Write"),
        rowLine("mcp__plugin__lookup"),
        placeholderLine,
        rowLine("mcp__plugin_pack_tools__lookup"),
      ]);
      configureMcpServers(placement);
      for (const bare of ["mcp__lookup", "mcp__example__", "mcp____lookup"]) {
        expect(sent([...controlRow, bare]), bare).toEqual([
          ...control.slice(0, 2),
          rowLine("Write"),
          placeholderLine,
          rowLine(bare),
        ]);
      }
    });
  },
);

// The hand-authored MCP-tools session: its snapshot row carries the string's own tools and three MCP tools of a
// server no config file names, one more of them the session loaded through ToolSearch (a `deferred_tools_record`
// row defines it; the session carries no delta row), and its last shape row declares them all. The derive carries
// the row's MCP tools after the own tools by name, the placeholder before the last of them and the loaded one right
// before the placeholder, each as the row or the record defines it (the session supplies the tools, GAPS
// declared-tools, mcp-row-tool). A
// session of one prompt has the same shape row but a snapshot row without tools (the harness writes them from its
// second row on): the own and the row's MCP tools then ride as the shape row defines them, the loaded one still as
// the record does, so the list is the same. The shape row describes the loaded tool unlike the record, so the same
// list pins which definition it took.
test("the MCP-tools session derives its row's MCP tools after the own tools by name, the loaded one before the placeholder as the record defines it, from its snapshot row or its shape row alike", async () => {
  await withScratch(async (home) => {
    const placement = { home, userHome: home, workspace: WORKSPACE, tree: FULL_TREE };
    const read = await readSession(MCP_TOOLS_SESSION);
    const [index] = snapshotSteps(read);
    if (index === undefined) throw new Error("the fixture lost its snapshot row");
    const derivedOf = (document: SessionDocument): Request =>
      deriveRequest(
        document,
        ownProfile(mcpToolsProfile()),
        { type: "user", text: "Next." },
        placement,
        fixtureValues(placement, { model: SESSION_MODEL }),
      );
    const sent = (document: SessionDocument): string[] => toolLines(derivedOf(document));
    const rowLine = (name: string): string => `${name}: ${name}, as the row says.`;
    const own = MCP_TOOLS_OWN.filter((name) => name !== "DeferredToolPlaceholder");
    const listing = (loadedLine: string): string[] => [
      ...own.map(rowLine),
      rowLine("mcp__example__background_wait"),
      rowLine("mcp__example__request_input"),
      loadedLine,
      // The placeholder takes the shape row's description over the profile's framing, its flag kept.
      "DeferredToolPlaceholder: Reserved placeholder that keeps deferred tool loading active; never call this tool. (deferred)",
      rowLine("mcp__example__send_note"),
    ];
    const expected = listing(
      `${MCP_TOOLS_LOADED}: ${MCP_TOOLS_LOADED}, as the record says. (deferred)`,
    );

    expect(sent(read)).toEqual(expected);
    expect(sent(without(read, snapshotKeys(index, "tools")))).toEqual(expected);
    // The removal notice names the row's three and the loaded one, by name, the server unnamed.
    expect(removalNoticeLines(derivedOf(read))).toEqual([
      removedServerLine(
        "mcp__example__background_wait",
        "mcp__example__request_input",
        "mcp__example__send_note",
        MCP_TOOLS_LOADED,
      ),
    ]);
    // The same row with its `server` keys stripped, the hand-authored shape the box measured before the fixture
    // carried them: the three entries drop with no mention, the shape row's declaration of them counting for
    // nothing, while the record's loaded tool stays, retracted, the notice naming it alone.
    const stripped = edited(read, snapshotKeys(index, "tools"), (tools: JsonValue[]) =>
      tools.map((tool) => (isJsonObject(tool) ? keyless(tool) : tool)),
    );
    expect(sent(stripped)).toEqual([
      ...own.slice(0, -1).map(rowLine),
      `${MCP_TOOLS_LOADED}: ${MCP_TOOLS_LOADED}, as the record says. (deferred)`,
      "DeferredToolPlaceholder: Reserved placeholder that keeps deferred tool loading active; never call this tool. (deferred)",
      rowLine("Write"),
    ]);
    expect(removalNoticeLines(derivedOf(stripped))).toEqual([removedServerLine(MCP_TOOLS_LOADED)]);
    expect(mentionedIn(derivedOf(stripped), MCP_TOOLS_ROW)).toEqual([]);

    // The loaded tool under a plugin's server name, in every row that spells it and in a delta row listing it: no
    // configured server prefixes it (the file names `example`, which the row's tools stand for), so it reads as
    // unserved wherever it stands and the derive composes, the withdrawal listing it under the MCP heading.
    configureMcpServers(placement, "example");
    const plugin = "mcp__plugin_pack_tools__thread_wait";
    const renamed: SessionDocument = {
      ...read,
      trajectory: JSON.parse(
        JSON.stringify(read.trajectory).replaceAll(MCP_TOOLS_LOADED, plugin),
      ) as SessionDocument["trajectory"],
    };
    const listedPlugin = withStepBeforeLast(
      renamed,
      attachmentStep("00000000-0000-4000-8000-0000000000d1", {
        type: "deferred_tools_delta",
        addedNames: [plugin],
        removedNames: [],
      }),
    );
    const derived = deriveRequest(
      listedPlugin,
      ownProfile(mcpToolsProfile()),
      { type: "user", text: "Next." },
      placement,
      fixtureValues(placement, { model: SESSION_MODEL }),
    );
    expect(toolLines(derived)).toEqual(
      listing(`${plugin}: ${plugin}, as the record says. (deferred)`),
    );
    expect(systemTurnText(derived)).toContain(
      `The following deferred tools are no longer available. Do not search for them \u2014 ToolSearch will return no match:\n${plugin}`,
    );
    // The row's three are `example`'s, named in the file, so the notice names the plugin's tool alone.
    expect(removalNoticeLines(derived)).toEqual([removedServerLine(plugin)]);
  });
});

// A session whose only attachment row is a prompt_snapshot opens afresh (a fenced resume of a hand-authored session
// under fable: every context piece, the date and the attribution reminder came), and with tool search off the
// deferred-tools piece is left out (the same session with a row naming no tool of the string's; a row keeping tool
// search on the control).
test("a session with a prompt_snapshot row alone opens afresh; with tool search off the opening has no deferred-tools piece, with it on the piece stays", async () => {
  await withScratch((scratch) => {
    const { placement } = placementsUnder(scratch);
    const turn = { type: "user", text: "Say it again." } as const;
    const base = systemTurnsProfile([...CONTEXT_PIECES, PIECES.date]);
    const ownNames = ["Agent", "Bash", "ToolSearch", "DeferredToolPlaceholder", "Write"];
    const memberTool = (name: string): JsonObject => ({
      name,
      description: `${name}, as the member says.`,
      input_schema: { type: "object", properties: {} },
    });
    const own: Profile = {
      ...base,
      request: {
        ...base.request,
        turn: {
          ...base.request.turn,
          body: { ...base.request.turn.body, tools: ownNames.map(ownTool) },
        },
        members: {
          [INLINE_TOOLS_MEMBER]: {
            query: "",
            headers: {},
            body: { tools: ["Agent", "Bash", "WebFetch", "WebSearch", "Write"].map(memberTool) },
          },
        },
      },
    };
    const snapshotRow = (tools: readonly JsonObject[]): Step =>
      attachmentStep("00000000-0000-4000-8000-0000000000a1", {
        type: "prompt_snapshot",
        systemPrompt: ["Prompt."],
        tools: [...tools],
      });
    const snapshotOnly = (tools: readonly JsonObject[]): SessionDocument =>
      suiteDocument("snapshot-only-doc", [
        userStep("Say hello."),
        snapshotRow(tools),
        agentStep("Hello."),
      ]);
    const unknown = snapshotTool("verbatim_unknown_tool", "Unknown, as the row says.");
    const systemTurnOf = (request: Request): string | undefined =>
      texts((request.messages ?? []).at(-1))[0];

    const off = deriveRequest(
      snapshotOnly([unknown]),
      ownProfile(own),
      turn,
      placement,
      fixtureValues(placement, {}),
    );
    expect(texts((off.messages ?? []).at(-2))[0]).toStartWith("<system-reminder>\nAttribution");
    expect(systemTurnOf(off)).toBe(
      [PIECES.environment, PIECES.model, PIECES.agents, PIECES.skills, PIECES.date].join("\n\n"),
    );
    expect(toolLines(off)).toEqual(
      ["Agent", "Bash", "WebFetch", "WebSearch", "Write"].map(
        (name) => `${name}: ${name}, as the member says.`,
      ),
    );

    const onRow = ownNames
      .filter((name) => name !== "DeferredToolPlaceholder")
      .map((name) => snapshotTool(name, `${name}, as the row says.`));
    const on = deriveRequest(
      snapshotOnly(onRow),
      ownProfile(own),
      turn,
      placement,
      fixtureValues(placement, {}),
    );
    expect(systemTurnOf(on)).toBe(
      [
        PIECES.environment,
        PIECES.model,
        PIECES.deferred,
        PIECES.agents,
        PIECES.skills,
        PIECES.date,
      ].join("\n\n"),
    );

    // A deferred_tools_delta row beside a tool-search-off row changes nothing: the turn sends no deferred listing
    // and withdraws none of the row's names (a fenced opening and a continuing turn at 2.1.358, GAPS
    // `tool-order`). With tool search on the row reads as the harness's own opening, so the turn continues: the
    // listing cut to the names the row has not listed, then the agents and skills listings. The environment row
    // makes the session the harness's own; without it a delta row alone opens afresh, the whole listing sent
    // (measured in the fence, GAPS `prompt-snapshot`).
    const withDelta = (
      tools: readonly JsonObject[],
      delta: JsonObject = DEFERRED_ATTACHMENT,
    ): SessionDocument =>
      suiteDocument("snapshot-delta-doc", [
        userStep("Say hello."),
        attachmentStep("00000000-0000-4000-8000-0000000000a2", {
          type: "environment",
          snapshot: {},
        }),
        attachmentStep("00000000-0000-4000-8000-0000000000a3", delta),
        snapshotRow(tools),
        agentStep("Hello."),
      ]);
    const turnAfter = (document: SessionDocument): string | undefined =>
      systemTurnOf(
        deriveRequest(document, ownProfile(own), turn, placement, fixtureValues(placement, {})),
      );
    expect(turnAfter(withDelta([unknown]))).toBe([PIECES.agents, PIECES.skills].join("\n\n"));
    // A delta row naming a tool the listing lacks draws that tool's withdrawal with tool search on, and nothing
    // with it off, where the row's other names would have been listed.
    const goneDelta: JsonObject = {
      type: "deferred_tools_delta",
      addedNames: ["verbatim_gone_tool"],
      removedNames: [],
    };
    expect(turnAfter(withDelta([unknown], goneDelta))).toBe(
      [PIECES.agents, PIECES.skills].join("\n\n"),
    );
    expect(turnAfter(withDelta(onRow, goneDelta))).toContain(
      "The following deferred tools are no longer available in this session. Do not search for them \u2014 ToolSearch will return no match:\nverbatim_gone_tool",
    );
    // An opening (no environment row) with the delta row beside the tool-search-off row sends what the opening
    // without it sends.
    const openingWithDelta = suiteDocument("snapshot-delta-opening-doc", [
      userStep("Say hello."),
      attachmentStep("00000000-0000-4000-8000-0000000000a6", goneDelta),
      snapshotRow([unknown]),
      agentStep("Hello."),
    ]);
    expect(turnAfter(openingWithDelta)).toBe(systemTurnOf(off));
    // A delta row before a boundary or since it leaves the continuing turn after the boundary (the environment row
    // makes the session the harness's own) as a session with no such row derives it under the tool-search-off
    // row: neither a listing nor a withdrawal is sent with tool search off.
    const deltaStep = attachmentStep("00000000-0000-4000-8000-0000000000a4", goneDelta);
    const acrossBoundary = (delta: "none" | "before" | "since"): SessionDocument =>
      suiteDocument("snapshot-delta-compacted-doc", [
        userStep("Say hello."),
        attachmentStep("00000000-0000-4000-8000-0000000000a5", {
          type: "environment",
          snapshot: {},
        }),
        ...(delta === "before" ? [deltaStep] : []),
        agentStep("Hello."),
        boundaryStep(),
        ...(delta === "since" ? [deltaStep] : []),
        snapshotRow([unknown]),
        userStep("Again."),
        agentStep("Hello again."),
      ]);
    const withoutDelta = turnAfter(acrossBoundary("none"));
    expect(withoutDelta).toBeDefined();
    expect(turnAfter(acrossBoundary("before"))).toBe(withoutDelta);
    expect(turnAfter(acrossBoundary("since"))).toBe(withoutDelta);
    expect(
      systemTurnOf(
        deriveRequest(
          withDelta(onRow),
          ownProfile(own),
          turn,
          placement,
          fixtureValues(placement, {}),
        ),
      ),
    ).toBe(
      [
        [DEFERRED_HEADING, ...DEFERRED_NAMES.filter((name) => name !== "WebFetch")].join("\n"),
        PIECES.agents,
        PIECES.skills,
      ].join("\n\n"),
    );
  });
});

// A tool loaded during the session through ToolSearch rides the resume's tool list (three probe suites the harness
// ran itself in the fence, each read back and resumed under fable, one under sonnet-5-5): an own tool's name the
// string's deferred listing holds at its name's place among the own tools, a named server's MCP tool among the MCP
// tools by name, any other right before the placeholder in the order the `tool_reference` blocks first appear, the
// placeholder before the base list's last tool, each defined by its `deferred_tools_record` entry, `defer_loading`
// included, or by the snapshot row where it lists the tool, an own tool or a named server's MCP tool (GAPS
// tool-order, mcp-row-tool).
test("ToolSearch-loaded tools join the list: an own one among the own by name, a named server's among the MCP tools by name, any other before the placeholder in reference order; an unrecorded reference loads nothing", async () => {
  await withScratch((scratch) => {
    const { placement } = placementsUnder(scratch);
    const turn = { type: "user", text: "Next." } as const;
    // The string: CronCreate, a name the listing carries, so a listed tool and the model string meet in one piece;
    // the own tools with Read between Bash and Write, so a listed tool's place among them differs from the place
    // before the placeholder.
    const MODEL = "CronCreate";
    const listing = `The following deferred tools are now available via ToolSearch.\n${MODEL}\nWebFetch`;
    const base = systemTurnsProfile([PIECES.environment, PIECES.model, listing, PIECES.date]);
    const ownNames = ["Agent", "Bash", "Read", "DeferredToolPlaceholder", "Write"];
    const own: Profile = {
      ...base,
      model: MODEL,
      request: {
        ...base.request,
        turn: {
          ...base.request.turn,
          body: { ...base.request.turn.body, model: MODEL, tools: ownNames.map(ownTool) },
        },
      },
    };
    const search = toolSearchAction;
    const loaded = (searches: readonly Action[], recorded: readonly string[]): SessionDocument =>
      suiteDocument("loaded-doc", [
        userStep("Load them."),
        agentStep("Loading.", searches),
        recordStep("00000000-0000-4000-8000-0000000000a1", recorded),
        agentStep("Loaded."),
      ]);
    const sent = (document: SessionDocument, where = placement, profile = own): string[] =>
      toolLines(
        deriveRequest(document, ownProfile(profile), turn, where, fixtureValues(where, {})),
      );
    const ownLine = (name: string): string => `${name}: ${name} (own)`;
    const recordLine = (name: string): string => `${name}: ${name}, as the record says. (deferred)`;
    const lines = (names: readonly string[]): string[] =>
      names.map((name) => (ownNames.includes(name) ? ownLine(name) : recordLine(name)));
    const cronPlaced = lines(["Agent", "Bash", MODEL, "Read", "DeferredToolPlaceholder", "Write"]);

    expect(sent(loaded([search("s1", [MODEL], 1)], [MODEL]))).toEqual(cronPlaced);
    // Two unlisted names with no server named: right before the placeholder in the stored rows' order (the second
    // call's row first), each once, not the record's order.
    const alpha = "mcp__example__alpha";
    const beta = "mcp__example__beta";
    const two = [search("s1", [alpha, beta], 9), search("s2", [beta], 8)];
    expect(sent(loaded(two, [alpha, beta]))).toEqual(
      lines(["Agent", "Bash", "Read", beta, alpha, "DeferredToolPlaceholder", "Write"]),
    );
    // An MCP name the string's deferred listing holds moves nothing: a gone server's loaded tool rides before the
    // placeholder, never at its name's place among the own (the session's listing rows naming it moved nothing in
    // the fence; the profile's listing is the derive's rule).
    const listingMcp = systemTurnsProfile([
      PIECES.environment,
      PIECES.model,
      `${listing}\n${alpha}`,
      PIECES.date,
    ]);
    const listedMcp: Profile = {
      ...listingMcp,
      model: MODEL,
      request: {
        ...listingMcp.request,
        turn: {
          ...listingMcp.request.turn,
          body: { ...listingMcp.request.turn.body, model: MODEL, tools: ownNames.map(ownTool) },
        },
      },
    };
    expect(sent(loaded([search("s1", [alpha], 1)], [alpha]), placement, listedMcp)).toEqual(
      lines(["Agent", "Bash", "Read", alpha, "DeferredToolPlaceholder", "Write"]),
    );
    // A reference no record row defines names a tool the run lacks, whose reference the result drops: not loaded.
    expect(sent(loaded([search("s1", ["Grep"], 1)], []))).toEqual(lines(ownNames));
    // No placeholder: an unlisted loaded tool follows the own tools; an own tool without a name refuses as such.
    const toolsOf = (names: readonly string[]): Profile => ({
      ...own,
      request: {
        ...own.request,
        turn: {
          ...own.request.turn,
          body: { ...own.request.turn.body, tools: names.map(ownTool) },
        },
      },
    });
    const bare = toolsOf(["Agent", "Bash", "Write"]);
    expect(sent(loaded([search("s1", [alpha], 1)], [alpha]), placement, bare)).toEqual(
      lines(["Agent", "Bash", "Write", alpha]),
    );
    const opaque = {
      ...bare,
      request: {
        ...bare.request,
        turn: {
          ...bare.request.turn,
          body: {
            ...bare.request.turn.body,
            tools: [
              ...(bare.request.turn.body.tools as JsonObject[]),
              { type: "web_search_20250305" },
            ],
          },
        },
      },
    };
    expect(() => sent(loaded([search("s1", [alpha], 1)], [alpha]), placement, opaque)).toThrow(
      "the resume's tool list cannot place",
    );

    // The row lacking Read, beside a load of Read or of an MCP name.
    const lackingRead = (
      searches: readonly Action[],
      recorded: readonly string[],
    ): SessionDocument =>
      withStepBeforeLast(
        loaded(searches, recorded),
        attachmentStep("00000000-0000-4000-8000-0000000000a2", {
          type: "prompt_snapshot",
          systemPrompt: ["Prompt."],
          tools: ["Agent", "Bash", "Write"].map((name) =>
            snapshotTool(name, `${name}, as the row says.`),
          ),
        }),
      );
    // An own tool the row lacks that the session also loaded through ToolSearch stands at its own place as the
    // record defines it, the session's own definition; a gone server's loaded tool rides right before the placeholder.
    expect(sent(lackingRead([search("s1", ["Read"], 1)], ["Read"]))).toEqual([
      "Agent: Agent, as the row says.",
      "Bash: Bash, as the row says.",
      recordLine("Read"),
      ownLine("DeferredToolPlaceholder"),
      "Write: Write, as the row says.",
    ]);
    expect(sent(lackingRead([search("s1", [alpha], 1)], [alpha]))).toEqual([
      "Agent: Agent, as the row says.",
      "Bash: Bash, as the row says.",
      "Read: Read (own) (deferred)",
      recordLine(alpha),
      ownLine("DeferredToolPlaceholder"),
      "Write: Write, as the row says.",
    ]);

    // A workspace path carrying the listing's heading: the pieces are cut from the probe's body, so the listing stays whole.
    const heading = join(scratch, "The following deferred tools are now available via ToolSearch");
    mkdirSync(heading);
    const there = placedAt(scratch, heading);
    expect(sent(loaded([search("s1", [MODEL], 1)], [MODEL]), there)).toEqual(cronPlaced);

    // A named server's loaded tools sort among the MCP tools after the own tools by name with letter case aside
    // (`alpha` before `Beta`, where code-unit order and the references put `Beta` first); a gone server's ride right
    // before the placeholder in reference order, the placeholder before the base list's last tool, whatever the file
    // names beside (fenced resumes at 2.1.358 under fable, GAPS mcp-row-tool).
    const upper = "mcp__example__Beta";
    const delta = "mcp__other__delta";
    const listed = (searches: readonly Action[], recorded: readonly string[]): SessionDocument =>
      suiteDocument("listed-doc", [
        userStep("Load them."),
        attachmentStep("00000000-0000-4000-8000-0000000000a2", {
          type: "deferred_tools_delta",
          addedNames: [alpha, upper, delta],
          removedNames: [],
        }),
        agentStep("Loading.", searches),
        recordStep("00000000-0000-4000-8000-0000000000a3", recorded),
        agentStep("Loaded."),
      ]);
    configureMcpServers(placement, "example");
    const served = lines([
      "Agent",
      "Bash",
      "Read",
      "Write",
      alpha,
      "DeferredToolPlaceholder",
      upper,
    ]);
    expect(sent(listed([search("s1", [upper, alpha], 1)], [upper, alpha]))).toEqual(served);
    expect(sent(listed([search("s1", [delta, alpha], 1)], [alpha, delta]))).toEqual(
      lines(["Agent", "Bash", "Read", "Write", delta, "DeferredToolPlaceholder", alpha]),
    );
    configureMcpServers(placement, "other");
    expect(sent(listed([search("s1", [upper, alpha], 1)], [alpha, upper]))).toEqual(
      lines(["Agent", "Bash", "Read", upper, alpha, "DeferredToolPlaceholder", "Write"]),
    );

    // Beside a row's MCP tool, which rides whatever the file names, a gone server's loaded tools stand right before
    // the placeholder in reference order, the row's tool after it as the base list's last; the row's definitions
    // stand for the own tools.
    configureMcpServers(placement);
    const rowLine = (name: string): string => `${name}: ${name}, as the row says.`;
    const withRow = (document: SessionDocument, names: readonly string[]): SessionDocument =>
      withStepBeforeLast(
        document,
        attachmentStep("00000000-0000-4000-8000-0000000000a4", {
          type: "prompt_snapshot",
          systemPrompt: ["Prompt."],
          tools: names.map((name) => snapshotTool(name, `${name}, as the row says.`)),
        }),
      );
    const rowNames = ["Agent", "Bash", "Read", "Write", delta];
    expect(
      sent(withRow(listed([search("s1", [upper, alpha], 1)], [alpha, upper]), rowNames)),
    ).toEqual([
      ...["Agent", "Bash", "Read", "Write"].map(rowLine),
      recordLine(upper),
      recordLine(alpha),
      ownLine("DeferredToolPlaceholder"),
      rowLine(delta),
    ]);

    // Whatever the names' order, a gone server's loaded tools ride in reference order right before the placeholder
    // as the record defines them, the row listing them or not; a loaded tool the row lists leaves the row's place
    // for that seat (one alone, the control).
    const gamma = "mcp__example__gamma";
    const threeLoaded = loaded(
      [search("s1", [delta], 1), search("s2", [gamma], 2), search("s3", [alpha], 3)],
      [alpha, delta, gamma],
    );
    const ownRow = ["Agent", "Bash", "Read", "Write"];
    expect(sent(withRow(loaded([search("s1", [alpha], 1)], [alpha]), [...ownRow, alpha]))).toEqual([
      ...ownRow.slice(0, -1).map(rowLine),
      recordLine(alpha),
      ownLine("DeferredToolPlaceholder"),
      rowLine("Write"),
    ]);
    expect(sent(withRow(threeLoaded, [...ownRow, gamma, delta, alpha]))).toEqual([
      ...ownRow.slice(0, -1).map(rowLine),
      recordLine(delta),
      recordLine(gamma),
      recordLine(alpha),
      ownLine("DeferredToolPlaceholder"),
      rowLine("Write"),
    ]);
    expect(sent(threeLoaded)).toEqual(
      lines(["Agent", "Bash", "Read", delta, gamma, alpha, "DeferredToolPlaceholder", "Write"]),
    );
  });
});

// The shape of a session under an orchestrator's server the config file never names, resumed with the server gone
// (fenced resumes at 2.1.358 with a stub server removed from the file): the row's MCP tools sort after the own
// tools with the placeholder before the last of them (the control); tools loaded later through one select ride
// right before the placeholder in the select's order, so the row tool that trailed the placeholder still does. The
// closing system turn (the layout's role, one text block) carries the loaded-earlier paragraph with the retracted
// names by name, the ambient sentence and the budget line adjacent in that order, the deferred listing before them;
// the rows carry the slots' environment and date and the profile's model, so the block holds nothing else, and the
// closing text is held to it whole.
test("a session under a server the config file does not name lists its loaded MCP tools before the placeholder in load order, the placeholder before the last row tool, the removal notice closing the turn before the budget", async () => {
  await withScratch((scratch) => {
    const { placement } = placementsUnder(scratch);
    const orchestrator = (name: string): string => `mcp__example__${name}`;
    const requestSecret = orchestrator("request_secret");
    const sendToUser = orchestrator("send_to_user");
    const backgroundWait = orchestrator("t3_background_wait");
    const delegateTask = orchestrator("delegate_task");
    const capabilities = orchestrator("orchestrator_capabilities");
    const threadWait = orchestrator("t3_thread_wait");
    const taskStatus = orchestrator("task_status");
    const own = MCP_TOOLS_OWN.filter((name) => name !== "DeferredToolPlaceholder");
    // The slots the derive fills the pieces from; the rows carry the same environment and date, so neither is
    // re-sent before the notice.
    const slots = fixtureValues(placement, { model: SESSION_MODEL, date: "2026-01-02" });
    const context = [
      attachmentStep("00000000-0000-4000-8000-0000000000b3", {
        type: "environment",
        snapshot: {
          workingDirectory: placement.workspace,
          isGitRepo: slots.git === "true",
          platform: slots.os ?? "linux",
          osVersion: slots["os-version"] ?? "Linux 6.6.0-example",
          shell: slots.shell ?? "bash",
          isWorktree: slots.worktree === "true",
          additionalWorkingDirectories: [],
        },
      }),
      attachmentStep("00000000-0000-4000-8000-0000000000b4", {
        type: "model",
        identity: { modelId: SESSION_MODEL, marketingName: null, knowledgeCutoff: null },
        text: `You are powered by the model ${SESSION_MODEL}.`,
      }),
      attachmentStep("00000000-0000-4000-8000-0000000000b5", { type: "date", date: "2026-01-02" }),
      attachmentStep("00000000-0000-4000-8000-0000000000b1", {
        type: "prompt_snapshot",
        systemPrompt: ["Prompt."],
        tools: [...own, requestSecret, sendToUser, backgroundWait].map((name) =>
          snapshotTool(name, `${name}, as the row says.`),
        ),
      }),
    ];
    const profile = mcpToolsProfile([
      PIECES.environment,
      PIECES.model,
      PIECES.deferred,
      PIECES.date,
      PIECES.budget,
    ]);
    const derived = (steps: readonly Step[]): Request =>
      deriveRequest(
        suiteDocument("orchestrator-doc", [userStep("Next?"), ...context, ...steps]),
        ownProfile(profile),
        { type: "user", text: "Next." },
        placement,
        slots,
      );
    const rowLine = (name: string): string => `${name}: ${name}, as the row says.`;
    const recordLine = (name: string): string => `${name}: ${name}, as the record says. (deferred)`;
    const placeholderLine = "DeferredToolPlaceholder: DeferredToolPlaceholder (own) (deferred)";
    // The record lists by name; the select, and so the references, run against it.
    const recorded = [delegateTask, capabilities, threadWait, taskStatus];
    const selected = [taskStatus, delegateTask, threadWait, capabilities];
    const notice = (...names: readonly string[]): string =>
      `${REMOVED_DEFINITIONS_NOTICE}\n${removedServerLine(...names)}`;
    const ambient =
      "This is ambient context \u2014 do not narrate it to the user unless they ask or it is directly relevant to their request.";
    const closing = (request: Request): string => {
      const last = request.messages?.at(-1);
      expect(last).toMatchObject({ extras: { role: "system" } });
      expect(last?.parts).toHaveLength(1);

      return texts(last).join("\n\n");
    };

    // The row's three of the unnamed server stay, retracted: the notice names them with nothing loaded.
    const control = derived([agentStep("Noted.")]);
    expect(toolLines(control)).toEqual([
      ...own.map(rowLine),
      rowLine(requestSecret),
      rowLine(sendToUser),
      placeholderLine,
      rowLine(backgroundWait),
    ]);
    expect(closing(control)).toBe(
      [
        PIECES.deferred,
        notice(requestSecret, sendToUser, backgroundWait),
        ambient,
        PIECES.budget,
      ].join("\n\n"),
    );
    const resumed = derived([
      agentStep("Loading.", [toolSearchAction("s1", selected, 1)]),
      recordStep("00000000-0000-4000-8000-0000000000b2", recorded),
      agentStep("Loaded."),
    ]);
    expect(toolLines(resumed)).toEqual([
      ...own.map(rowLine),
      rowLine(requestSecret),
      rowLine(sendToUser),
      recordLine(taskStatus),
      recordLine(delegateTask),
      recordLine(threadWait),
      recordLine(capabilities),
      placeholderLine,
      rowLine(backgroundWait),
    ]);
    expect(closing(resumed)).toBe(
      [
        PIECES.deferred,
        notice(
          delegateTask,
          capabilities,
          requestSecret,
          sendToUser,
          backgroundWait,
          threadWait,
          taskStatus,
        ),
        ambient,
        PIECES.budget,
      ].join("\n\n"),
    );
  });
});

// A tool the shape row declares beyond the own, the row's and the loaded follows the tool it followed in the
// declaration, a loaded one as an own one: declared Agent, WebFetch, Custom, Write with WebFetch loaded through
// ToolSearch puts Custom after WebFetch, never after Agent, whether WebFetch rides as loaded (the record's
// definition, deferred) or stands in the snapshot row too (the row's definition at the row's place). Where the
// harness puts it is unmeasured (GAPS declared-after-loaded-mcp), so nothing but this test holds the derive to this
// order.
test("a tool the shape row declares after a ToolSearch-loaded one follows it in the derived list, as one after an own tool does, where the loaded tool rides as loaded and where the snapshot row lists it too", async () => {
  await withScratch(async (home) => {
    const { placement, rowOf } = await snapshotRowFixture(home);
    const own = ownProfileOf(["Agent", "Bash", "DeferredToolPlaceholder", "Write"].map(ownTool));
    const shapeTool = (name: string): JsonObject => ({
      ...ownTool(name),
      description: `${name}, as the shape row says.`,
    });
    const derived = (row: readonly string[]): string[] => {
      const loading = loadedThrough(rowOf(row), ["WebFetch"]);
      const document = declaring(loading, ["Agent", "WebFetch", "Custom", "Write"].map(shapeTool));

      return toolLines(
        deriveRequest(
          document,
          ownProfile(own),
          { type: "user", text: "And now?" },
          placement,
          fixtureValues(placement, { model: SESSION_MODEL }),
        ),
      );
    };
    const around = (webFetch: string): string[] => [
      "Agent: Agent, as the row says.",
      "Bash: Bash, as the row says.",
      webFetch,
      "Custom: Custom, as the shape row says.",
      "DeferredToolPlaceholder: DeferredToolPlaceholder (own)",
      "Write: Write, as the row says.",
    ];

    expect(derived(["Agent", "Bash", "Write"])).toEqual(
      around("WebFetch: WebFetch, as the record says. (deferred)"),
    );
    expect(derived(["Agent", "Bash", "WebFetch", "Write"])).toEqual(
      around("WebFetch: WebFetch, as the row says."),
    );
  });
});

// Measured under claude-fable-5-1, whose listing names no Task tool, at an opening: the todo switch listed the four
// in name order, TodoWrite alone beside the tasks variable off, nothing for the tasks variable alone; the reminder's
// text, a listing already naming the family, and the switch on a later turn or a compaction (whether the stored
// listing gains the tools) are unmeasured and refuse.
test("the todo switch lists the four Task tools in name order, or TodoWrite beside the tasks variable off, at an opening; a due reminder, a listing already naming the family, a later turn, and a compaction refuse by file", async () => {
  const foreign = unplaced(foreignDocument());
  await withScratch(async (scratch) => {
    const lab = await settingsLab(scratch);
    const { files, set, env, at, heading } = lab;

    set(files.user, env({ CLAUDE_CODE_ENABLE_TODO_TOOLS: "1" }));
    expect(lab.listing(at(foreign))).toContain(
      `${heading}\nTaskCreate\nTaskGet\nTaskList\nTaskUpdate\nWebFetch`,
    );
    expect(() => at(conversation(9))).toThrow(/task reminder/);
    set(files.fixtureUser, env({ CLAUDE_CODE_ENABLE_TODO_TOOLS: "1" }));
    expect(() => at(lab.stored(), lab.fixturePlacement)).toThrow(/stored listing gains the tools/);
    expect(() =>
      deriveRequest(
        foreign,
        ownProfile(lab.profile),
        { type: "compact" },
        lab.fixturePlacement,
        fixtureValues(lab.fixturePlacement, {}),
      ),
    ).toThrow(/on a compaction/);
    set(files.fixtureUser, undefined);
    set(files.user, env({ CLAUDE_CODE_ENABLE_TODO_TOOLS: "1", CLAUDE_CODE_ENABLE_TASKS: "0" }));
    expect(lab.listing(at(foreign))).toContain(`${heading}\nTodoWrite\nWebFetch`);
    set(files.user, env({ CLAUDE_CODE_ENABLE_TASKS: "0" }));
    expect(lab.listing(at(foreign))).toContain(`${heading}\nWebFetch\n`);
    set(files.user, undefined);
    expect(() => at(conversation(9))).not.toThrow();

    // A profile whose listing already names the family: the tasks variable off refuses.
    const listed = systemTurnsProfile(
      [PIECES.environment, `${heading}\nTaskCreate\nTaskUpdate\nWebFetch`, PIECES.date],
      CONTROL,
    );
    set(files.user, env({ CLAUDE_CODE_ENABLE_TASKS: "0" }));
    expect(() =>
      deriveRequest(
        foreign,
        ownProfile(listed),
        { type: "user", text: "Next." },
        lab.placement,
        fixtureValues(lab.placement, {}),
      ),
    ).toThrow(files.user);
  });
});

// Measured: a bare deny rule removed an inline tool from the tools (Read, which also took the CLAUDE.md reminder with
// it, so that one refuses) and a deferred one from the listing (WebFetch), a command-specific pattern removed nothing;
// the whole-tool forms, a denied ToolSearch (the MCP page: it loads the MCP tools upfront), a denied EndConversation
// (the permissions page: exempt while another tool remains), a later turn, the compaction's request on one, an
// effort setting on a compaction, and an emptied listing are unmeasured and refuse by file.
test("a bare deny rule removes its tool from the tools and the listing, a command pattern leaves it; whole-tool forms, Read, ToolSearch, EndConversation, a later turn, a compaction, and an emptied listing refuse", async () => {
  const foreign = unplaced(foreignDocument());
  await withScratch(async (scratch) => {
    const lab = await settingsLab(scratch);
    const { files, set, env, at } = lab;
    const control = at(foreign);
    expect(lab.toolNames(control)).toContain("Bash");
    expect(lab.listed(control)).toBe("WebFetch\nWebSearch");

    set(files.project, { permissions: { deny: ["WebFetch", "Bash", "Bash(rm -rf *)"] } });
    const denied = at(foreign);
    expect(lab.toolNames(denied)).toEqual(lab.toolNames(control).filter((name) => name !== "Bash"));
    expect(lab.listed(denied)).toBe("WebSearch");

    for (const rule of ["Bash(*)", "Web*"]) {
      set(files.project, { permissions: { deny: [rule] } });
      expect(() => at(foreign)).toThrow(files.project);
    }
    set(files.project, { permissions: { deny: ["Read"] } });
    expect(() => at(foreign)).toThrow(/Read, which took the instruction reminder/);
    set(files.project, { permissions: { deny: ["ToolSearch"] } });
    expect(() => at(foreign)).toThrow(/ToolSearch, whose removal loads the MCP tools upfront/);
    set(files.project, { permissions: { deny: ["EndConversation"] } });
    expect(() => at(foreign)).toThrow(/EndConversation, whose deny the permissions page exempts/);
    set(files.project, undefined);
    set(files.fixtureUser, { permissions: { deny: ["WebFetch"] } });
    expect(() => at(lab.stored(), lab.fixturePlacement)).toThrow(files.fixtureUser);
    for (const document of [lab.stored(), foreign]) {
      expect(() =>
        deriveRequest(
          document,
          ownProfile(lab.profile),
          { type: "compact" },
          lab.fixturePlacement,
          fixtureValues(lab.fixturePlacement, {}),
        ),
      ).toThrow(files.fixtureUser);
    }

    // Unmeasured too: the effort variable or its cap on a compaction's request, and rules that remove every deferred
    // tool, judged after the task switch adds its tools (the profile's two denied leave the four, while a rule naming
    // one of the four refuses).
    for (const settings of [env({ CLAUDE_CODE_EFFORT_LEVEL: "low" }), { maxEffortLevel: "low" }]) {
      set(files.fixtureUser, settings);
      expect(() =>
        deriveRequest(
          foreign,
          ownProfile(lab.profile),
          { type: "compact" },
          lab.fixturePlacement,
          fixtureValues(lab.fixturePlacement, {}),
        ),
      ).toThrow(/unmeasured on a compaction's request/);
    }
    set(files.fixtureUser, undefined);
    set(files.project, { permissions: { deny: ["WebSearch", "WebFetch"] } });
    expect(() => at(foreign)).toThrow(/remove every deferred tool/);
    set(files.project, { permissions: { deny: ["WebSearch"] } });
    expect(lab.listed(at(foreign))).toBe("WebFetch");
    set(files.user, env({ CLAUDE_CODE_ENABLE_TODO_TOOLS: "1" }));
    set(files.project, { permissions: { deny: ["WebSearch", "WebFetch"] } });
    expect(lab.listed(at(foreign))).toBe("TaskCreate\nTaskGet\nTaskList\nTaskUpdate");
    set(files.project, { permissions: { deny: ["TaskCreate"] } });
    expect(() => at(foreign)).toThrow(/a tool the task switch adds/);
  });
});

// Measured: an MCP deny rule removed nothing from a request carrying no MCP tool. Beside one, inline or in the
// deferred listing (a profile's or a stored shape's), the pair is unmeasured, so the derive refuses by file rather
// than keeping or removing the tool.
test("an MCP deny rule passes a request carrying no MCP tool and refuses by file one that carries an MCP tool, inline or deferred", async () => {
  const foreign = unplaced(foreignDocument());
  await withScratch(async (scratch) => {
    const lab = await settingsLab(scratch);
    const { files, set, at, placement } = lab;
    const control = anthropic.render(at(foreign));
    set(files.user, { permissions: { deny: ["mcp__server__tool"] } });
    expect(anthropic.render(at(foreign))).toEqual(control);

    const base = systemTurnsProfile([...CONTEXT_PIECES, PIECES.date], CONTROL, COMPACT_CONTROL);
    const mcpTool: JsonObject = {
      name: "mcp__server__tool",
      description: "A server's tool.",
      input_schema: { type: "object", properties: {} },
    };
    const withMcp: Profile = {
      ...base,
      request: {
        ...base.request,
        turn: {
          ...base.request.turn,
          body: {
            ...base.request.turn.body,
            tools: [...(base.request.turn.body.tools as JsonObject[]), mcpTool],
          },
        },
      },
    };
    const turn = { type: "user", text: "Next." } as const;
    expect(() =>
      deriveRequest(foreign, ownProfile(withMcp), turn, placement, fixtureValues(placement, {})),
    ).toThrow("an MCP rule beside a request carrying an MCP tool");
    const deferredMcp = systemTurnsProfile(
      [
        ...CONTEXT_PIECES.map((piece) =>
          piece === PIECES.deferred ? `${piece}\nmcp__server__tool` : piece,
        ),
        PIECES.date,
      ],
      CONTROL,
      COMPACT_CONTROL,
    );
    expect(() =>
      deriveRequest(
        foreign,
        ownProfile(deferredMcp),
        turn,
        placement,
        fixtureValues(placement, {}),
      ),
    ).toThrow("an MCP rule beside a request carrying an MCP tool");
    set(files.user, undefined);
    expect(() =>
      deriveRequest(foreign, ownProfile(withMcp), turn, placement, fixtureValues(placement, {})),
    ).not.toThrow();
    expect(() =>
      deriveRequest(
        foreign,
        ownProfile(deferredMcp),
        turn,
        placement,
        fixtureValues(placement, {}),
      ),
    ).not.toThrow();
  });
});
