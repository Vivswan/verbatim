// A Claude Code session generated in the full fixture's row shapes, sized by a test's own parameters: a main file
// of `turns` prompts, each answered by a text row, a Bash call row, its result row, and a closing text row, with
// `sidechains` sidechain files spawned round-robin over the turns by Agent calls, each with its meta file, and
// every text payload `textBytes` long. Hand-written, never recorded: a row kind's shape is the fixture's, and the
// sizes are the test's. The rows are framed as JSON Lines at the stream boundary and stream out line by line, so no
// string holds a file.

import { createWriteStream, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  HARNESS_NAME,
  SESSION_FILE_SUFFIX,
  STORE_VERSION,
  SUBAGENT_META_SUFFIX,
} from "../../../src/harnesses/claude-code/harness/records.ts";
import { sessionPath } from "../../../src/harnesses/claude-code/session/locate.ts";
import { sidechainDestination } from "../../../src/harnesses/claude-code/store/retained.ts";
import { framed } from "../../../src/shared/lines.ts";

/** The session id the generated session files take. */
export const GENERATED_SESSION_ID = "66666666-6666-4666-8666-666666666666";

/** The workspace the generated rows claim. */
const GENERATED_WORKSPACE = "/home/example/project";

const MODEL = "example-model";
const START_MS = Date.parse("2026-03-04T09:00:00.000Z");
const SHAPE_HASH = "04cc61ef6f8ccce75ed81e829d1d37f1c130e6e4496ac256a8c48b6eb3a79694";
const SYSTEM_PROMPT = [
  { type: "text", text: "You are a Claude agent, built on Anthropic's Claude Agent SDK." },
  {
    type: "text",
    text: "\nYou are an agent working with the user toward their goals.\n\n# Tools\nUse Read to read files and Bash to run commands.",
  },
];
const TOOLS = [
  {
    name: "Read",
    description: "Reads a file from the local filesystem.",
    input_schema: {
      type: "object",
      properties: { file_path: { type: "string" } },
      required: ["file_path"],
    },
  },
  {
    name: "Bash",
    description: "Executes a bash command.",
    input_schema: {
      type: "object",
      properties: { command: { type: "string" }, description: { type: "string" } },
      required: ["command"],
    },
  },
  {
    name: "Agent",
    description: "Launch a new agent.",
    input_schema: {
      type: "object",
      properties: {
        description: { type: "string" },
        prompt: { type: "string" },
        subagent_type: { type: "string" },
      },
      required: ["description", "prompt"],
    },
  },
];
const ENVIRONMENT_TEXT = [
  "<system-reminder>",
  "# Environment",
  "You have been invoked in the following environment: ",
  " - Primary working directory: /home/example/project",
  " - Is a git repository: true",
  " - Platform: linux",
  " - Shell: bash",
  " - OS Version: Linux 6.6.0-example",
  "</system-reminder>",
].join("\n");
const USAGE = {
  input_tokens: 120,
  cache_creation_input_tokens: 0,
  cache_read_input_tokens: 0,
  output_tokens: 8,
  output_tokens_details: { thinking_tokens: 0 },
  service_tier: "standard",
};

/** How large a generated session is: its row counts and the bytes of each text payload. */
export interface GeneratedShape {
  /** The prompts of the main file; each gives a text, a call, its result, and a closing text. */
  readonly turns: number;
  /** The sidechain files, each spawned by one Agent call, spread over the turns round-robin. */
  readonly sidechains: number;
  /** The calls each sidechain makes, each a text, a call, and its result. */
  readonly sidechainTurns: number;
  /** The length of every text payload: a response's text, a call's output, a prompt. */
  readonly textBytes: number;
}

/** The files a generated session was written as. */
export interface GeneratedSession {
  /** The main session file under the home. */
  readonly path: string;
  /** The sidechain transcripts, in the reader's order; each meta file sits beside its transcript. */
  readonly sidechains: readonly string[];
}

/** A row of a session file, as the harness spells one. */
type GeneratedRow = Record<string, unknown>;

/** The rows of one file in order, each with the chain link and the clock the file keeps. */
class File {
  readonly #prefix: string;
  readonly #chain: GeneratedRow;
  #count = 0;
  #last: string | null = null;
  #ms = 0;

  constructor(prefix: string, chain: GeneratedRow) {
    this.#prefix = prefix;
    this.#chain = chain;
  }

  /** The uuid the next chain row takes. */
  get nextUuid(): string {
    return `${this.#prefix}-0000-4000-8000-${String(this.#count + 1).padStart(12, "0")}`;
  }

  /** The last chain row's uuid, which the next hangs from. */
  get last(): string | null {
    return this.#last;
  }

  /** The clock, one second on from the last chain row. */
  tick(): string {
    this.#ms += 1000;

    return new Date(START_MS + this.#ms).toISOString();
  }

  /** One chain row: the file's shared fields, the row's own, linked from the last chain row. */
  chainRow(own: GeneratedRow): GeneratedRow {
    const uuid = this.nextUuid;
    const row = {
      parentUuid: this.#last,
      ...this.#chain,
      ...own,
      uuid,
      timestamp: this.tick(),
      userType: "external",
      entrypoint: "cli",
      cwd: GENERATED_WORKSPACE,
      sessionId: GENERATED_SESSION_ID,
      version: STORE_VERSION,
      gitBranch: "main",
    };
    this.#count += 1;
    this.#last = uuid;

    return row;
  }
}

function text(label: string, bytes: number): string {
  return `${label} `.padEnd(bytes, "x");
}

function responseRow(
  file: File,
  messageId: string,
  index: number,
  block: GeneratedRow,
  stop: "tool_use" | "end_turn",
): GeneratedRow {
  return file.chainRow({
    message: {
      id: messageId,
      type: "message",
      role: "assistant",
      model: MODEL,
      content: [block],
      stop_reason: stop,
      stop_sequence: null,
      usage: USAGE,
    },
    apiBlockIndex: index,
    requestRef: `rrrrrrrr-0000-4000-8000-${messageId.slice(-12).padStart(12, "0")}`,
    requestedModel: MODEL,
    type: "assistant",
    effort: "high",
    madeBy: "model",
  });
}

function resultRow(
  file: File,
  callId: string,
  holder: string,
  output: string,
  toolUseResult: unknown,
): GeneratedRow {
  return file.chainRow({
    type: "user",
    message: {
      role: "user",
      content: [{ tool_use_id: callId, type: "tool_result", content: output, is_error: false }],
    },
    toolUseResult,
    sandboxed: false,
    sourceToolAssistantUUID: holder,
    toolResultScreened: false,
  });
}

function apiRequestRow(owner: GeneratedRow, id: string, time: string): GeneratedRow {
  return {
    type: "api-request",
    ...owner,
    id,
    timestamp: time,
    version: STORE_VERSION,
    querySource: "cli",
    shapeHash: SHAPE_HASH,
    params: {
      model: MODEL,
      betas: ["claude-code-20250219", "interleaved-thinking-2025-05-14"],
      max_tokens: 32000,
      thinking: { type: "adaptive", display: "omitted" },
    },
    thread: { type: "none" },
    echoWireToolInputs: false,
    keep: 0,
    cacheControl: [
      { path: ["system", 0], value: { type: "ephemeral" } },
      { path: ["system", 1], value: { type: "ephemeral" } },
    ],
    requestDigest: "6b86b273ff34fce19d6b804eff5a3f5747ada4eaa22f1d49c01e52ddb7875b4b",
    tail: ["29cfef272bbd57959f04840a33277c93e1cfea935071b452ab39a6f9522ccef6"],
  };
}

function shapeRow(owner: GeneratedRow, time: string): GeneratedRow {
  return {
    type: "api-request-shape",
    ...owner,
    shapeHash: SHAPE_HASH,
    timestamp: time,
    version: STORE_VERSION,
    shape: { system: SYSTEM_PROMPT, tools: TOOLS },
  };
}

function environmentRow(file: File): GeneratedRow {
  return file.chainRow({
    attachment: {
      type: "environment",
      snapshot: {
        workingDirectory: GENERATED_WORKSPACE,
        isGitRepo: true,
        platform: "linux",
        osVersion: "Linux 6.6.0-example",
        shell: "bash",
      },
    },
    type: "attachment",
    rendered: [{ content: ENVIRONMENT_TEXT }],
    renderedRole: "system",
  });
}

// The call, its result, and the request before the next response, one Bash call of the turn.
function* callRows(
  file: File,
  owner: GeneratedRow,
  messageId: string,
  callId: string,
  label: string,
  bytes: number,
): Generator<GeneratedRow> {
  yield responseRow(
    file,
    messageId,
    0,
    { type: "text", text: text(`${label} says`, bytes) },
    "tool_use",
  );
  const holder = file.nextUuid;
  yield responseRow(
    file,
    messageId,
    1,
    {
      type: "tool_use",
      id: callId,
      name: "Bash",
      input: { command: `echo ${label}`, description: `Echo ${label}` },
    },
    "tool_use",
  );
  yield { type: "tools-used", tools: ["Bash"], ...owner };
  const output = text(`${label} output`, bytes);
  yield resultRow(file, callId, holder, output, {
    stdout: output,
    stderr: "",
    interrupted: false,
    isImage: false,
  });
  yield apiRequestRow(
    owner,
    `rrrrrrrr-0000-4000-8000-${callId.slice(-12).padStart(12, "0")}`,
    file.tick(),
  );
}

/** The agent id of sidechain `index`, in the harness's hex form. */
function generatedAgentId(index: number): string {
  return String(index + 1).padStart(16, "0");
}

// The Agent call spawning sidechain `index`, answered as the harness answers an async launch.
function* spawnRows(file: File, owner: GeneratedRow, index: number): Generator<GeneratedRow> {
  const agentId = generatedAgentId(index);
  const messageId = `msg_spawn_${index}`;
  const callId = `toolu_agent_${index}`;
  const holder = file.nextUuid;
  yield responseRow(
    file,
    messageId,
    0,
    {
      type: "tool_use",
      id: callId,
      name: "Agent",
      input: {
        description: `Count the notes ${index}`,
        prompt: `Read notes.txt and report its line count (${index}).`,
        subagent_type: "general-purpose",
      },
    },
    "tool_use",
  );
  yield resultRow(file, callId, holder, "Async agent launched successfully.", {
    isAsync: true,
    status: "async_launched",
    agentId,
    description: `Count the notes ${index}`,
  });
  yield apiRequestRow(
    owner,
    `rrrrrrrr-0000-4000-8000-${String(index).padStart(12, "0")}`,
    file.tick(),
  );
}

/** The rows of the generated main file, in the harness's order. */
function* mainRows(shape: GeneratedShape): Generator<GeneratedRow> {
  const owner = { sessionId: GENERATED_SESSION_ID };
  const file = new File("00000000", { isSidechain: false });
  for (let turn = 0; turn < shape.turns; turn += 1) {
    const prompt = text(`prompt ${turn}`, shape.textBytes);
    const promptId = `pppppppp-0000-4000-8000-${String(turn + 1).padStart(12, "0")}`;
    yield {
      type: "queue-operation",
      operation: "enqueue",
      timestamp: file.tick(),
      sessionId: GENERATED_SESSION_ID,
      content: prompt,
    };
    yield {
      type: "queue-operation",
      operation: "dequeue",
      timestamp: file.tick(),
      sessionId: GENERATED_SESSION_ID,
    };
    yield file.chainRow({
      promptId,
      type: "user",
      message: { role: "user", content: prompt },
      permissionMode: "bypassPermissions",
      promptSource: "cli",
    });
    if (turn === 0) {
      yield environmentRow(file);
      yield file.chainRow({
        attachment: { type: "date", date: "2026-03-04" },
        type: "attachment",
        rendered: [
          { content: "<system-reminder>\nToday's date is 2026-03-04.\n</system-reminder>" },
        ],
        renderedRole: "system",
      });
      yield {
        type: "api-request-route",
        provider: "customEndpoint",
        credential: "token",
        ...owner,
      };
      yield shapeRow(owner, file.tick());
    }
    yield apiRequestRow(
      owner,
      `rrrrrrrr-0000-4000-8000-${String(turn + 1).padStart(12, "0")}`,
      file.tick(),
    );
    yield* callRows(
      file,
      owner,
      `msg_${turn}_a`,
      `toolu_${turn}_a`,
      `turn ${turn}`,
      shape.textBytes,
    );
    for (let index = turn; index < shape.sidechains; index += shape.turns) {
      yield* spawnRows(file, owner, index);
    }
    yield responseRow(
      file,
      `msg_${turn}_z`,
      0,
      { type: "text", text: text(`turn ${turn} closes`, shape.textBytes) },
      "end_turn",
    );
    yield { type: "last-prompt", lastPrompt: prompt, leafUuid: file.last, ...owner };
    yield {
      type: "cost-state",
      ...owner,
      totalCostUSD: 0,
      totalAPIDuration: 10,
      totalDuration: 3000,
      modelUsage: {},
      hasUnknownModelCost: true,
    };
  }
}

/** The rows of generated sidechain `index`, in the harness's order. */
function* sidechainRows(shape: GeneratedShape, index: number): Generator<GeneratedRow> {
  const agentId = generatedAgentId(index);
  const owner = { agentId };
  const file = new File(String(index + 1).padStart(8, "0"), { isSidechain: true, agentId });
  yield file.chainRow({
    promptId: `pppppppp-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
    type: "user",
    message: { role: "user", content: text(`sidechain ${index} prompt`, shape.textBytes) },
    brief: `Count the notes ${index}`,
  });
  yield environmentRow(file);
  yield shapeRow(owner, file.tick());
  yield apiRequestRow(
    owner,
    `rrrrrrrr-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
    file.tick(),
  );
  for (let turn = 0; turn < shape.sidechainTurns; turn += 1) {
    yield* callRows(
      file,
      owner,
      `msg_${index}_${turn}`,
      `toolu_${index}_${turn}`,
      `sidechain ${index} turn ${turn}`,
      shape.textBytes,
    );
  }
  yield responseRow(
    file,
    `msg_${index}_z`,
    0,
    { type: "text", text: text(`sidechain ${index} closes`, shape.textBytes) },
    "end_turn",
  );
}

/** The meta file of sidechain `index`, as the harness writes one for an Agent call. */
function sidechainMeta(index: number): GeneratedRow {
  return {
    agentType: "general-purpose",
    isBuiltIn: true,
    description: `Count the notes ${index}`,
    toolUseId: `toolu_agent_${index}`,
    spawnDepth: 1,
    model: MODEL,
    finished: true,
  };
}

/** The meta file beside a sidechain transcript, by the harness's naming. */
export function metaPathOf(transcript: string): string {
  return transcript.replace(SESSION_FILE_SUFFIX, SUBAGENT_META_SUFFIX);
}

/** Writes `lines`, each with its newline, to the file at `path`, its folder made, streamed so no string holds the file. */
export async function plantLines(path: string, lines: Iterable<string>): Promise<void> {
  mkdirSync(dirname(path), { recursive: true });
  await pipeline(Readable.from(lines), createWriteStream(path));
}

/** The session file of `sessionId` in `workspace` under `home`, where the harness and the reader find it, holding `lines` (plantLines). */
export async function plantSession(
  home: string,
  workspace: string,
  sessionId: string,
  lines: Iterable<string>,
): Promise<string> {
  const path = sessionPath(home, workspace, sessionId);
  await plantLines(path, lines);

  return path;
}

// The transcript of sidechain `index` under the session's folder, where the store's writer would lay a fresh one.
function sidechainFile(sessionFolder: string, index: number): string {
  const destination = sidechainDestination(
    {
      type: "trajectory",
      trajectory_id: generatedAgentId(index),
      trajectory: { agent: { name: HARNESS_NAME } },
      steps: [],
    },
    undefined,
  );
  if (destination === undefined) {
    throw new Error(`the store lays no transcript for the generated sidechain ${index}`);
  }

  return join(sessionFolder, destination);
}

/**
 * Writes the generated session under `home`: the main file where the harness keeps a session of the workspace,
 * the sidechains and their meta files where the store's writer lays them under the session's folder.
 */
export async function writeGeneratedSession(
  home: string,
  shape: GeneratedShape,
): Promise<GeneratedSession> {
  const path = await plantSession(
    home,
    GENERATED_WORKSPACE,
    GENERATED_SESSION_ID,
    framed(mainRows(shape)),
  );
  const sessionFolder = join(dirname(path), GENERATED_SESSION_ID);
  const sidechains: string[] = [];
  for (let index = 0; index < shape.sidechains; index += 1) {
    const file = sidechainFile(sessionFolder, index);
    await plantLines(file, framed(sidechainRows(shape, index)));
    writeFileSync(metaPathOf(file), JSON.stringify(sidechainMeta(index)));
    sidechains.push(file);
  }

  return { path, sidechains };
}
