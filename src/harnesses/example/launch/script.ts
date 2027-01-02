// The example harness's binary: a script that reads a session file, posts one Anthropic-dialect request per model
// call to the endpoint its environment names, with the key under the header it names and the extra headers it
// names, offering its own tool and the home's tools file's and running the one it can (read_file; any other call
// comes back as an errored result), appends what happened to the session, and exits. It renders the same assembly
// the derivation uses, so the two agree by construction, but for two things under its home: the tools file, which
// the script offers as a harness's plugins add tools and the derivation leaves to the live side (the harness
// record's `owned`, under the home), and the hooks file, whose command the script starts as a harness starts its
// hooks and the derivation refuses by name.

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { dirname, join } from "node:path";
import { text } from "node:stream/consumers";
import { parseArgs } from "node:util";
import Ajv2020 from "ajv/dist/2020.js";
import Ajv from "ajv/dist/jtd.js";
import addFormats from "ajv-formats";
import { partition } from "es-toolkit";
import writeFileAtomic from "write-file-atomic";
import { modelOf, rootTrajectory } from "../../../atif/document/model.ts";
import {
  type Action,
  ATIF_SCHEMA_VERSION,
  type AtifTrajectory,
  type Step,
} from "../../../atif/document/records.ts";
import { textOf } from "../../../atif/document/util.ts";
import profileSchema from "../../../profile/store/profile.schema.json" with { type: "json" };
import { anthropic } from "../../../request/anthropic.ts";
import {
  type Credential,
  type FunctionTool,
  isKeyHeader,
  KEY_HEADERS,
  requestHeaders,
} from "../../../request/records.ts";
import { isEntry, lastLine, runCollectedSync } from "../../../sandbox/process/util.ts";
import { checkKeyword, deepestError } from "../../../shared/ajv.ts";
import { messageOf } from "../../../shared/error.ts";
import { isPresent } from "../../../shared/fs.ts";
import type { JsonObject } from "../../../shared/json.ts";
import { lines } from "../../../text/lines.ts";
import { hostView } from "../../contract/placement/view.ts";
import type { Turn } from "../../contract/records/records.ts";
import { realInside } from "../../contract/view/resolve.ts";
import {
  AGENTS_FILE,
  ENDPOINT_VAR,
  EXAMPLE_COMPACTION_PROMPT,
  EXAMPLE_HEAD,
  EXAMPLE_NAME,
  EXAMPLE_PROMPT,
  EXAMPLE_SCRIPT,
  EXAMPLE_TOOLS,
  EXAMPLE_VERSION,
  type Framing,
  HEADERS_VAR,
  HOOK_EVENT,
  KEY_HEADER_VAR,
  KEY_VAR,
  LOCAL_COMMAND_PREFIX,
  MODEL_VAR,
  READ_FILE_TOOL,
  type SessionFile,
  TOOLS_FILE,
  TURNS_MODE,
} from "../harness/records.ts";
import { hookOf, promptFor, requestOf } from "../request/request.ts";
import { placedAs } from "../session/locate.ts";
import { parseSessionFile } from "../session/read.ts";
import { renderSessionFile } from "../session/write.ts";

const TOOL_USE_STOP = "tool_use";
const COMPACTION_TRIGGER = "manual";
const COMPACTION_BOUNDARY = "replace";
const USAGE = `usage: ${EXAMPLE_SCRIPT} --session=<file> (--text=<text> | --compact | --turns), or --version`;
// What the hook's command line runs under, as a harness runs its hooks.
const SHELL = ["/bin/sh", "-c"];
// The tools file's shape: the profile schema's own function tool, held to what the Anthropic API documents of a
// custom tool (the name's pattern; the parameters a JSON Schema object with an object root, its input schema; the
// description optional) and to the file's own place (no wire extras, which are the dialect's, so a conflicting
// wire field never reaches the parser). The parameters are checked as draft 2020-12 schemas, the draft this
// validator reads, which the API's pages name nowhere. The profile's branch stays the neutral form, which keeps
// whatever shape a harness sent.
const PROFILE_SCHEMA_KEY = "profile";
const META_SCHEMA = "https://json-schema.org/draft/2020-12/schema";
const TOOL_NAME = "^[a-zA-Z0-9_-]{1,128}$";
const TOOLS_SCHEMA = {
  type: "array",
  items: {
    allOf: [
      { $ref: `${PROFILE_SCHEMA_KEY}#/$defs/tool` },
      {
        type: "object",
        required: ["parameters"],
        properties: {
          name: { type: "string", pattern: TOOL_NAME },
          parameters: {
            type: "object",
            required: ["type"],
            properties: { type: { const: "object" } },
          },
          extras: false,
        },
      },
    ],
  },
} as const;

// Text and tool-use blocks held to their fields: a block the script cannot record is refused, never dropped in silence.
const TOOL_USE_ID = "^[a-zA-Z0-9_-]+$";
const REPLY_SCHEMA = {
  type: "object",
  required: ["content", "stop_reason"],
  properties: {
    content: {
      type: "array",
      items: {
        type: "object",
        required: ["type"],
        discriminator: { propertyName: "type" },
        oneOf: [
          { required: ["text"], properties: { type: { const: "text" }, text: { type: "string" } } },
          {
            required: ["id", "name", "input"],
            properties: {
              type: { const: TOOL_USE_STOP },
              id: { type: "string", pattern: TOOL_USE_ID },
              name: { type: "string", minLength: 1 },
              input: { type: "object" },
            },
          },
        ],
      },
    },
    stop_reason: { type: "string" },
  },
} as const;
// A reply is held to the turn it answers too, under one keyword whose value names the turn.
//   a tool_use stop with no tool_use block  -> the loop would post the same body again (the stop is one or more calls)
//   a compaction answered with a call       -> the call would be lost and the written summary empty
//   a compaction answered with no text      -> the next turn would refuse the empty summary before sending
const ANSWERS = "answers";
const answersTurn = checkKeyword<ReplyMessage>(ANSWERS, "object", "string", (reply, kind) => {
  const called = reply.content.some((block) => block.type === TOOL_USE_STOP);
  const worded = reply.content.some((block) => block.type === "text" && block.text !== "");
  if (kind === "compact" && called) {
    return { message: "calls a tool where the compaction summary is due" };
  }
  if (kind === "compact" && !worded) return { message: "holds no text for the compaction summary" };
  if (reply.stop_reason === TOOL_USE_STOP && !called) {
    return { message: `stops for ${TOOL_USE_STOP} with no ${TOOL_USE_STOP} block` };
  }

  return undefined;
});

// The draft's own schemas, by the ids Ajv registers them under as its meta-schemas.
const DRAFT_SCHEMA_IDS = [
  META_SCHEMA,
  ...[
    "core",
    "applicator",
    "unevaluated",
    "validation",
    "meta-data",
    "format-annotation",
    "content",
  ].map((vocabulary) => `https://json-schema.org/draft/2020-12/meta/${vocabulary}`),
];
const profileAjv = new Ajv2020({ allErrors: false, discriminator: true })
  .addKeyword(answersTurn)
  .addSchema(profileSchema, PROFILE_SCHEMA_KEY);
const validTools = profileAjv.compile<FunctionTool[]>(TOOLS_SCHEMA);
// The reply's validator for the kind of turn it answers. The keyword is a second allOf member, since Ajv documents no
// keyword order inside one schema, so it reads a content the first member has held to its fields.
const validReply = {
  user: profileAjv.compile<ReplyMessage>({
    allOf: [REPLY_SCHEMA, { type: "object", [ANSWERS]: "user" }],
  }),
  compact: profileAjv.compile<ReplyMessage>({
    allOf: [REPLY_SCHEMA, { type: "object", [ANSWERS]: "compact" }],
  }),
} as const satisfies Record<Turn["type"], unknown>;

// The draft's schemas as Ajv ships them, read off the instance that registered them as its meta-schemas; one
// missing leaves a reference the compile below cannot resolve, which names it.
const DRAFT_SCHEMAS = DRAFT_SCHEMA_IDS.flatMap((id) => profileAjv.getSchema(id)?.schema ?? []);
// The draft's schemas on an instance that carries no meta-schema validate as ordinary schemas with ajv-formats: the
// URI members a parameters schema spells ($ref, $dynamicRef, $id, $schema) are held to their grammars, which Ajv's
// meta mode asserts nowhere (measured on the installed Ajv 8.x: meta-schema compilation skips format assertions),
// while the data a schema carries (examples, const, default) stays data. The draft's union types are its own, so
// strict typing is off for it.
const validSchema = addFormats(
  new Ajv2020({ meta: false, validateSchema: false, strictTypes: false, allErrors: false }),
)
  .addSchema(DRAFT_SCHEMAS)
  .compile({ $ref: META_SCHEMA });
const FLAGS = {
  session: { type: "string" },
  text: { type: "string" },
  compact: { type: "boolean" },
  turns: { type: "boolean" },
  version: { type: "boolean" },
} as const;
// What `--turns` prints after each turn it took, the line a driver waits for.
const TURN_DONE = "done";

// The extra headers as the launch writes them: one JSON object of lines, parsed and held to string values at once.
const parseHeaderLines = new Ajv().compileParser<Record<string, string>>({
  values: { type: "string" },
});

type Flags = ReturnType<typeof parseArgs<{ options: typeof FLAGS }>>["values"];

/**
 * What one invocation does: which session, which turn, against which endpoint with which credential and which
 * extra headers, as which version, and the model its environment names, which every request asks for over the
 * session's own; none means the session's.
 */
export interface ScriptRun extends Credential {
  readonly session: string;
  readonly turn: Turn;
  readonly endpoint: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly model: string | undefined;
  readonly workspace: string;
  readonly version: string;

  /** What every request of the run carries on the wire beyond the assembly: the turns mode's field, else nothing. */
  readonly wire: JsonObject;
}

/** What one post came back with: the status, and the text of the reply. */
export interface Answer {
  readonly status: number;
  readonly text: string;
}

/** What carries one request to the endpoint: its URL, the headers (the key among them), and the body's text. */
export type Send = (
  url: URL,
  headers: Readonly<Record<string, string>>,
  body: string,
) => Promise<Answer>;

interface ToolUse {
  readonly id: string;
  readonly name: string;
  readonly input: JsonObject;
}

interface TextBlock {
  readonly type: "text";
  readonly text: string;
}

interface ToolUseBlock extends ToolUse {
  readonly type: typeof TOOL_USE_STOP;
}

// What the script reads of a reply: the blocks it records, and the stop that decides whether it posts again.
interface ReplyMessage {
  readonly content: readonly (TextBlock | ToolUseBlock)[];
  readonly stop_reason: string;
}

interface Reply {
  readonly text: string;
  readonly calls: readonly ToolUse[];
  readonly stop: string;
}

function readOptional(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

// The home's tools file is the user's, so one that is not JSON, not a list of function tools the API accepts
// (their parameters valid schemas of the draft), or naming a tool twice or one the script offers itself, is
// refused by its path, before any post.
function homeTools(home: string): FunctionTool[] {
  const file = join(home, TOOLS_FILE);
  if (!isPresent(file)) return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`${file} is not a tools file: ${messageOf(error)}`);
  }
  if (!validTools(parsed)) {
    const fault = deepestError(validTools.errors);
    const where =
      fault === undefined || fault.instancePath === "" ? "the list" : fault.instancePath;

    throw new Error(
      `${file}: expected a JSON list of function tools the API accepts (${where} ${fault?.message ?? "is not one"})`,
    );
  }

  const offered = new Set(
    EXAMPLE_TOOLS.flatMap((tool) => (tool.type === "function" ? [tool.name] : [])),
  );
  for (const [index, tool] of parsed.entries()) {
    if (!validSchema(tool.parameters)) {
      const fault = deepestError(validSchema.errors);

      throw new Error(
        `${file}: expected a JSON list of function tools the API accepts (/${index}/parameters${fault?.instancePath ?? ""} ${fault?.message ?? "is no schema"})`,
      );
    }
    if (offered.has(tool.name)) {
      throw new Error(`${file}: the tool ${JSON.stringify(tool.name)} is offered twice`);
    }

    offered.add(tool.name);
  }

  return parsed;
}

// The hook's output, which the prompt ends with: the home's command run through the shell in the workspace under
// the script's own environment, before any post; one that exits otherwise than 0 is refused by its file on one
// line, with the last line of its stderr, where a tool puts its reason, so a launcher reading the refusal's last
// line keeps the file and the code.
function hookOutput(home: string, workspace: string): string | undefined {
  const hook = hookOf(hostView(), home);
  if (hook === undefined) return undefined;

  const ran = runCollectedSync([...SHELL, hook.command], { cwd: workspace, env: process.env });
  if (ran.code !== 0) {
    const stderr = lastLine(ran.stderr);
    throw new Error(
      `${hook.file}: the ${HOOK_EVENT} hook exited ${ran.code}${stderr === "" ? "" : `: ${stderr}`}`,
    );
  }

  return ran.stdout;
}

// The prompt as the placement shapes it: the workspace's AGENTS.md folded in, then the hook's output, each after a
// blank line.
function promptOf(home: string, workspace: string): string {
  const prompt = promptFor(EXAMPLE_PROMPT, readOptional(join(workspace, AGENTS_FILE)));
  const hooked = hookOutput(home, workspace);

  return hooked === undefined ? prompt : `${prompt}\n\n${hooked}`;
}

function framingOf(home: string, workspace: string, version: string): Framing {
  return {
    harness: { name: EXAMPLE_NAME, version },
    prompt: promptOf(home, workspace),
    tools: [...EXAMPLE_TOOLS, ...homeTools(home)],
    compactionPrompt: EXAMPLE_COMPACTION_PROMPT,
  };
}

function parseReply(body: unknown, answering: Turn["type"]): Reply {
  const valid = validReply[answering];
  if (!valid(body)) {
    const fault = deepestError(valid.errors);

    throw new Error(`reply${fault?.instancePath ?? ""} ${fault?.message ?? "is not a message"}`);
  }

  const [texts, calls] = partition(body.content, (block) => block.type === "text");

  return { text: textOf(texts), calls, stop: body.stop_reason };
}

function responseOf(
  url: URL,
  headers: Readonly<Record<string, string>>,
  body: string,
): Promise<IncomingMessage> {
  return new Promise((settle, reject) => {
    const client = httpRequest(url, { method: "POST", headers }, settle);
    client.on("error", reject);
    client.end(body);
  });
}

/**
 * The script's own transport, node's http client: it sends the headers given and the connection's own, where fetch
 * would add a user agent and an accept of the runtime's, so the head on the wire is EXAMPLE_HEAD and a profile
 * measures nothing of the runtime. A test double posts through another `Send` to vary what the wire carries.
 */
export const sendOverHttp: Send = async (url, headers, body) => {
  const response = await responseOf(url, headers, body);

  return { status: response.statusCode ?? 0, text: await text(response) };
};

// The head as measured, a given line over one of the same name, and the key as the bearer token, as the real
// Anthropic-dialect harness sends its auth token (`requestHeaders`).
async function post(run: ScriptRun, body: JsonObject, send: Send): Promise<Reply> {
  // The route goes after the endpoint as given, path and all, as a harness appends its own.
  const url = new URL(`${run.endpoint.replace(/\/+$/, "")}${anthropic.path}`);
  const headers = requestHeaders(EXAMPLE_HEAD, run, run.headers);
  const answer = await send(url, headers, JSON.stringify(body));
  if (answer.status < 200 || answer.status >= 300) {
    throw new Error(`${answer.status} from ${url}: ${answer.text}`);
  }

  return parseReply(JSON.parse(answer.text), run.turn.type);
}

function runTool(call: ToolUse, workspace: string): Pick<Action, "output" | "errored"> {
  if (call.name !== READ_FILE_TOOL.name || typeof call.input.path !== "string") {
    return { output: [{ type: "text", text: `unknown tool ${call.name}` }], errored: true };
  }

  if (call.input.path.includes("\0")) {
    return {
      output: [{ type: "text", text: "a path with a NUL byte is not a path" }],
      errored: true,
    };
  }

  const target = realInside(workspace, call.input.path);
  if (target === undefined) {
    const text = `${call.input.path} is not a file under the workspace`;
    return { output: [{ type: "text", text }], errored: true };
  }

  const text = readOptional(target);
  if (text === undefined) {
    return { output: [{ type: "text", text: `cannot read ${call.input.path}` }], errored: true };
  }

  return { output: [{ type: "text", text }] };
}

function agentStep(reply: Reply, workspace: string): Step {
  const markers = reply.calls.map((call) => ({ type: "action", action_id: call.id }) as const);
  const text = reply.text === "" ? [] : [{ type: "text", text: reply.text } as const];
  const actions = reply.calls.map((call) => ({
    action_id: call.id,
    name: call.name,
    arguments: call.input,
    ...runTool(call, workspace),
  }));

  return actions.length === 0
    ? { source: "agent", content: text, stop_reason: reply.stop }
    : { source: "agent", content: [...text, ...markers], actions, stop_reason: reply.stop };
}

function turnSteps(turn: Turn, reply: Reply, workspace: string): readonly Step[] {
  if (turn.type === "user") {
    return [
      { source: "user", content: [{ type: "text", text: turn.text }] },
      agentStep(reply, workspace),
    ];
  }

  return [
    {
      source: "system",
      compaction: {
        trigger: COMPACTION_TRIGGER,
        boundary: COMPACTION_BOUNDARY,
        summary: reply.text,
      },
      content: [{ type: "text", text: reply.text }],
    },
  ];
}

// A session the home holds none of starts here: one empty trajectory under the id the path names, no blobs.
function freshSession({ home, id }: ReturnType<typeof placedAs>): SessionFile {
  const trajectory: AtifTrajectory = {
    meta: { schema_version: ATIF_SCHEMA_VERSION, document_type: "trajectories" },
    sessions: [{ type: "session", session_id: id, session: {} }],
    trajectories: [
      {
        type: "trajectory",
        session_id: id,
        trajectory_id: id,
        trajectory: { agent: { name: EXAMPLE_NAME } },
        steps: [],
      },
    ],
    extensions: [],
  };

  return { home, document: { trajectory, blobs: new Map() } };
}

// A file on disk is read whole, its own home note included; an absent one starts fresh at the placement given.
function loadSession(session: string, placed: ReturnType<typeof placedAs>): SessionFile {
  if (!existsSync(session)) return freshSession(placed);

  return parseSessionFile(readFileSync(session, "utf8"), session);
}

// The root trajectory is the session the example harness runs, wherever the document lists it.
function withSteps(document: AtifTrajectory, steps: readonly Step[]): AtifTrajectory {
  const root = rootTrajectory(document);

  return {
    ...document,
    trajectories: document.trajectories.map((entry) =>
      entry === root ? { ...entry, steps: [...entry.steps, ...steps] } : entry,
    ),
  };
}

// The model the requests ask for: the environment's, as a real harness is pointed at one, else the session's.
function modelFor(document: AtifTrajectory, env: string | undefined): string {
  const model = env ?? modelOf(document);
  if (model === undefined) throw new Error(`the session names no model and ${MODEL_VAR} is unset`);

  return model;
}

// A session that names no model takes the one its requests asked for, and keeps it, so a later turn with no model
// in its environment derives the same request.
function withModel(document: AtifTrajectory, model: string): AtifTrajectory {
  if (modelOf(document) !== undefined) return document;

  const root = rootTrajectory(document);
  const agent = {
    ...root.trajectory.agent,
    model: { ...root.trajectory.agent.model, name: model },
  };

  return {
    ...document,
    trajectories: document.trajectories.map((entry) =>
      entry === root ? { ...entry, trajectory: { ...entry.trajectory, agent } } : entry,
    ),
  };
}

/** An invocation: the run less its turn, and the turn, or `stdin` for one text per line until the input ends. */
interface Invocation {
  readonly run: Omit<ScriptRun, "turn">;
  readonly turns: Turn | "stdin";
}

// A turn under `--turns` is one line holding the text JSON-encoded, so a text with newlines stays one turn; a line
// that is not a JSON string is refused by name.
function turnTextOf(line: string): string {
  const text: unknown = JSON.parse(line);
  if (typeof text !== "string") {
    throw new Error(`--turns reads one JSON string per line, not ${line}`);
  }

  return text;
}

// What one process's requests carry on the wire that a resume's do not, so the two tell apart in a capture.
const TURNS_WIRE: JsonObject = { metadata: { user_id: TURNS_MODE } };

// Absent or empty is none.
function headersOf(text: string | undefined): Record<string, string> {
  if (text === undefined || text === "") return {};

  const lines = parseHeaderLines(text);
  if (lines === undefined) {
    throw new Error(
      `${HEADERS_VAR} is not a JSON object of header lines: ${parseHeaderLines.message}`,
    );
  }

  return lines;
}

function parseRun(
  { session, text, compact, turns }: Flags,
  env: Readonly<Record<string, string | undefined>>,
  workspace: string,
  version: string,
): Invocation {
  if (session === undefined || session === "" || text === "") throw new Error(USAGE);
  const modes = [text !== undefined, compact === true, turns === true].filter(Boolean);
  if (modes.length !== 1) throw new Error(USAGE);

  const endpoint = env[ENDPOINT_VAR];
  if (endpoint === undefined || endpoint === "") throw new Error(`${ENDPOINT_VAR} is unset`);

  const key = env[KEY_VAR];
  if (key === undefined || key === "") throw new Error(`${KEY_VAR} is unset`);

  const keyHeader = env[KEY_HEADER_VAR];
  if (keyHeader === undefined || keyHeader === "") throw new Error(`${KEY_HEADER_VAR} is unset`);
  if (!isKeyHeader(keyHeader)) {
    throw new Error(`${KEY_HEADER_VAR} is ${keyHeader}, neither ${KEY_HEADERS.join(" nor ")}`);
  }

  const model = env[MODEL_VAR];
  let turn: Invocation["turns"] = "stdin";
  if (text !== undefined) turn = { type: "user", text };
  else if (compact === true) turn = { type: "compact" };

  return {
    run: {
      session,
      endpoint,
      key,
      keyHeader,
      headers: headersOf(env[HEADERS_VAR]),
      model: model === "" ? undefined : model,
      workspace,
      version,
      wire: turn === "stdin" ? TURNS_WIRE : {},
    },
    turns: turn,
  };
}

/**
 * Take the turn: post, run any tool the model called and post again until it stops, then write the session; a
 * session the home holds none of starts empty under the id its path names. A user text opening with `/` is a
 * command the script answers itself, as a harness answers its slash commands: no call, the session untouched.
 *
 * @throws {Error} the session is unreadable, neither it nor the environment names a model, the endpoint refused a
 *   request, or a reply is not one the turn can take: a block off its shape, a tool_use stop with no call, or a
 *   compaction answered with a call or no text
 */
export async function runScript(run: ScriptRun, send: Send = sendOverHttp): Promise<void> {
  if (run.turn.type === "user" && run.turn.text.startsWith(LOCAL_COMMAND_PREFIX)) {
    process.stdout.write(`${run.turn.text}: answered by the example itself, no model call\n`);
    return;
  }

  // The placement is the session path's; the tools come from its home, the one the session is resumed in, which a
  // laid file's own home note need not name.
  const placed = placedAs(run.session);
  const file = loadSession(run.session, placed);
  const framing = framingOf(placed.home, run.workspace, run.version);
  const model = modelFor(file.document.trajectory, run.model);
  let document = withModel(file.document.trajectory, model);

  let reply = await post(
    run,
    anthropic.render(requestOf(document, framing, run.turn, model, run.wire)),
    send,
  );
  document = withSteps(document, turnSteps(run.turn, reply, run.workspace));
  while (run.turn.type === "user" && reply.stop === TOOL_USE_STOP) {
    reply = await post(
      run,
      anthropic.render(requestOf(document, framing, undefined, model, run.wire)),
      send,
    );
    document = withSteps(document, [agentStep(reply, run.workspace)]);
  }

  mkdirSync(dirname(run.session), { recursive: true });
  const written: SessionFile = { ...file, document: { ...file.document, trajectory: document } };
  writeFileAtomic.sync(run.session, renderSessionFile(written, run.version));
}

/**
 * The script's entry: one invocation read off `argv`, `env`, and the working directory; `--version` prints the
 * version this program runs as, the shipped one by default, the fetched one when a launcher says so; `send` is
 * the transport, the script's own unless a test double passes another; `--turns` takes one user text per line of
 * stdin in one process, JSON-encoded, printing `done` after each, until the input ends.
 *
 * @throws {Error} the flags are not one session with one of a text, a compaction, or the turns, or `--version` beside them, or the endpoint, the key, or its header is unset, or the headers are not a JSON object of lines
 */
export async function main(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  cwd: string,
  version: string = EXAMPLE_VERSION,
  send: Send = sendOverHttp,
): Promise<void> {
  const { values } = parseArgs({ args: [...argv], options: FLAGS, strict: true });
  if (values.version === true) {
    if (
      values.session !== undefined ||
      values.text !== undefined ||
      values.compact !== undefined ||
      values.turns !== undefined
    ) {
      throw new Error(USAGE);
    }

    process.stdout.write(`${version}\n`);
    return;
  }

  const { run, turns } = parseRun(values, env, cwd, version);
  if (turns !== "stdin") {
    await runScript({ ...run, turn: turns }, send);
    return;
  }

  for await (const line of lines(process.stdin)) {
    await runScript({ ...run, turn: { type: "user", text: turnTextOf(line) } }, send);
    process.stdout.write(`${TURN_DONE}\n`);
  }
}

/**
 * Run `body` as the program a launcher runs: a failure written as its one line on stderr with exit 1, as a harness
 * reports its own refusal, so the launcher's error carries the reason in place of a runtime's trace.
 */
export async function asProgram(body: () => Promise<void>): Promise<void> {
  try {
    await body();
  } catch (error) {
    process.stderr.write(`${messageOf(error)}\n`);
    process.exitCode = 1;
  }
}

/** The program as a launcher runs it: `main` under `asProgram`. */
export async function program(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  cwd: string,
  version?: string,
): Promise<void> {
  await asProgram(() => main(argv, env, cwd, version));
}

if (isEntry(import.meta.url)) {
  await program(process.argv.slice(2), process.env, process.cwd());
}
