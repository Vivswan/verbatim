// How OpenCode is started: found on PATH or fetched from the npm registry the vendor's installer pulls from
// (`latest` is its tag for this platform's package), its config written into the user home's XDG config directory
// and its store kept under the harness home's XDG data directory, then run headless for one more turn, asked over
// its own HTTP API for a compaction, or served as one process fed every turn over that API (GAPS
// `continuous-history`).
//
// The config's provider entry carries the endpoint's URL and headers, and names the key through a variable in its
// credential header, x-api-key or Authorization by the endpoint's form, so the key is in no file (GAPS `key-header`).
//
// The configuration file `env` writes is the user's provider entries as the derive reads them (their tokens
// substituted, the schema not yet applied), less the credential lines and keys of every entry and row (the fold
// copies a canonical source's record onto its alias, so a credential anywhere in the chain would reach the wire),
// the run's entry taking what the launch must add in place of the user's own (the endpoint as every base URL, the
// endpoint's header lines and the credential header on the pinned row, where a row's line wins over an entry's on
// both sides, the probe's window on that row where the run has one, and the row enabled where it says nothing of
// it, since the run is for that model) and never a field the launch computed from the catalog on the user's behalf:
// the fenced harness resolves the entries as the user's own would, and the derive reads the same file after the
// run. The update and the share off, the selection and the three agents are the launch's own.
//
// Nothing is seeded: the harness starts offline on its bundled model catalog, and the probe's fenced request
// equalled the unfenced one byte for byte. The probe's context limit sits above the input tokens the plug-in has
// the recorder report on the reply before a compaction, plus the output limit, so only the probe's own compaction
// runs; a field run writes no limit and keeps the harness's own. A new session is started with `--title`, which
// keeps the harness from naming it through a model call; the
// writer titles every session it writes for the same reason.
//
// Every run turn goes to the config's model pin; the compact route resolves the stored model too, though its summary
// request goes under the compaction agent's model, the pin (GAPS `compact-model`). 2.7.0 continues a session on its
// row's model, else its newest assistant message's where a configured provider serves it, and fails on a row's model
// none serves, which a session converted from another harness may name.
//
// So a held session whose stored model is not the pin, its variant included (`default` and none being one), is moved
// to it with `--model`, and one already on it keeps its row. A new session takes the pin as the config's default
// model, which the harness resolves without the suffix (model-resolver.ts fallback), so a pin naming a variant is
// passed with `--model` too. A moved session's store then holds a `model-switched` row the reader keeps as a turn
// row (GAPS `moved-store`); no live run reads its sandbox after the turn.
//
// The text follows `--`: a message opening with a dash may otherwise be read as options, the usage printed and no
// turn run.

import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { mergeHeaders } from "@opencode/core/aisdk-native";
import { Permission } from "@opencode/schema/permission";
import { ServerEvent } from "@opencode/schema/server-event";
import { SessionEvent } from "@opencode/schema/session-event";
import { Record, Schema } from "effect";
import { mapValues, omit } from "es-toolkit";
import { EventSourceParserStream } from "eventsource-parser/stream";
import { execa, type Result } from "execa";
import { outputJsonSync } from "fs-extra/esm";
import { processZone } from "../../../profile/measure/slots.ts";
import { credentialHeader, KEY_HEADERS } from "../../../request/records.ts";
import { harnessEnvironment, RECORDER_KEY } from "../../../sandbox/process/environment.ts";
import { runtimeParent } from "../../../sandbox/process/home.ts";
import { type Collected, neverRan, runCollected } from "../../../sandbox/process/util.ts";
import { messageOf } from "../../../shared/error.ts";
import { isJsonObject, type JsonObject } from "../../../shared/json.ts";
import { osTempDir, rootWriter } from "../../../shared/temp.ts";
import type {
  CompactInput,
  ContinuousInput,
  ContinuousProcess,
  EnvInput,
  Launch,
  ResumeInput,
  RunStart,
} from "../../contract/harness/harness.ts";
import {
  callerUser,
  headerLines,
  hostPlatform,
  npmLaunch,
  type PlatformPackage,
} from "../../contract/harness/launch.ts";
import type { Binary, Roots } from "../../contract/records/records.ts";
import { ancestorSkillRoots } from "../discovery/discovery.ts";
import {
  builtEntry,
  CONFIG_PATH,
  configurationOf,
  OWN_PROVIDER,
  PIN,
  type ProviderEntry,
  pinnedModel,
  pinnedRow,
  providerEntryOf,
} from "../harness/provider.ts";
import {
  CONTEXT_LIMIT,
  namedVariant,
  OUTPUT_LIMIT,
  referenceOf,
  SESSION_TITLE,
  sameReference,
  TOKENS_BEFORE_COMPACT,
} from "../harness/records.ts";
import { dialectOf, languageModelOf } from "../request/wire/wire.ts";
import { standing } from "../session/locate.ts";

const BINARY_NAME = "opencode";
const VERSION_LINE = /^opencode v?(\S+)/;
const PACKAGE_SCOPE = "@opencode";
const TARGETS: ReadonlySet<string> = new Set([
  "linux-x64",
  "linux-arm64",
  "linux-x64-musl",
  "linux-arm64-musl",
  "darwin-x64",
  "darwin-arm64",
]);
const SERVER_URL = /http:\/\/127\.0\.0\.1:\d+/;
const SERVER_PASSWORD = /server password (\S+)/;
const SERVER_USER = "opencode";
const SERVER_START_MS = 30000;
const RUN_MS = 300000;
const SIGTERM_EXIT = 143;
const SERVE_ARGS = ["serve", "--hostname", "127.0.0.1", "--port", "0"];
const EVENT_PATH = "/api/event";
// The events one process reads off the server: the connected one that opens the stream, which the stream alone
// defines (the protocol's event group gives it an id, a type and its data, no creation time, so the bus-side
// definition cannot decode it and its type is read instead), then an ask and the three ends of an execution as the
// vendor's schema declares them; and the reply `run --auto` gives an ask the harness does not mark required
// (cli/src/run/noninteractive.ts at v2.7.0).
const CONNECTED = ServerEvent.Connected.type;
const ASKED = Permission.Event.Asked;
const ENDED = [
  SessionEvent.Execution.Succeeded,
  SessionEvent.Execution.Failed,
  SessionEvent.Execution.Interrupted,
] as const;
const STREAMED = Schema.Union([ASKED, ...ENDED]);
const readStreamed = Schema.decodeUnknownSync(STREAMED);
const PERMISSION_REPLY = "once";
// The shell's process daemon binds its socket at `<OPENCODE_PTY_SOCKET_DIR>/opencode-pty-<uid>/<32 hex>.sock`, under
// /tmp whatever TMPDIR says (packages/process-daemon/src/daemon/unix.rs at v2.6.7), so the sandbox's runtime
// directory names it. A Unix socket path holds 108 bytes on Linux and 104 on macOS, the NUL among them.
const SOCKET_DIR_VARIABLE = "OPENCODE_PTY_SOCKET_DIR";
const SOCKET_CHILD_PREFIX = "opencode-pty-";
const SOCKET_FILE_LENGTH = 32 + ".sock".length;
const SOCKET_PATH_LIMIT = (process.platform === "darwin" ? 104 : 108) - 1;

interface Server {
  readonly url: string;
  readonly password: string;
  stop(): Promise<Stopped>;
}

/** How the server ended at a stop: its exit, and whether the stop's signal reached it (false once it had ended on its own). */
interface Stopped {
  readonly ended: Result;
  readonly requested: boolean;
}

/** What the server prints at start, each on a line of its own. */
type Address = Pick<Server, "url" | "password">;

/** One event of the stream: the connected one by its type alone, the rest decoded as the vendor declares them. */
type Streamed = { readonly type: typeof CONNECTED } | typeof STREAMED.Type;

/** An execution's end as the stream carries it: succeeded, failed with the harness's error, or interrupted with its reason. */
type Ended = (typeof ENDED)[number]["Type"];

/** The variables that confine the harness to the placement's homes; `OPENCODE_CONFIG` is where `env` writes the config. */
interface HomeEnv extends Record<string, string> {
  readonly OPENCODE_CONFIG: string;
}

// The store is the data directory under the harness home; the config, the cache, and the state are the user home's.
function homeEnv(placement: Roots): HomeEnv {
  return {
    HOME: placement.userHome,
    XDG_CONFIG_HOME: join(placement.userHome, ".config"),
    XDG_DATA_HOME: join(placement.home, ".local", "share"),
    XDG_CACHE_HOME: join(placement.userHome, ".cache"),
    XDG_STATE_HOME: join(placement.userHome, ".local", "state"),
    OPENCODE_CONFIG: join(placement.userHome, CONFIG_PATH),
  };
}

// The provider's SDKs append the route alone to baseURL: `/messages` for the anthropic entrypoint, whose base then
// takes `/v1`; `/responses` or `/chat/completions` for the OpenAI entrypoints, whose base goes as given.
function entryBase(base: string, entry: ProviderEntry): string {
  return dialectOf(languageModelOf(entry)) === "anthropic" ? `${base}/v1` : base;
}

// The base `model` takes under the launcher's own catalog entry (entryBase), as the contract spells the member.
function providerBase(base: string, model: string): string {
  return entryBase(base, providerEntryOf(OWN_PROVIDER, model));
}

// The header names the launcher's credential takes, which the user's lines under them never stand in for under the
// fence; and the connection settings the launch lays as its own on the run's entry and its pinned row.
const CREDENTIAL_NAMES: ReadonlySet<string> = new Set(KEY_HEADERS);
const CONNECTION_SETTINGS = ["baseURL", "apiKey"];

// The user's header lines with the credential names left out, whatever their case.
function withoutCredential(headers: JsonObject): globalThis.Record<string, string> {
  return Record.filter(
    headers,
    (value, name): value is string =>
      typeof value === "string" && !CREDENTIAL_NAMES.has(name.toLowerCase()),
  );
}

// A row or an entry as read, its credential lines and key left out where it carries any.
function stripped(record: JsonObject): JsonObject {
  return {
    ...record,
    ...(isJsonObject(record.headers) ? { headers: withoutCredential(record.headers) } : {}),
    ...(isJsonObject(record.settings) ? { settings: omit(record.settings, ["apiKey"]) } : {}),
  };
}

// The user's entries as read, each and each of its rows stripped of its credentials (the header's rule).
function strippedEntries(written: JsonObject): JsonObject {
  return mapValues(written, (entry) => {
    if (!isJsonObject(entry)) return entry;

    const models = isJsonObject(entry.models) ? entry.models : undefined;

    return {
      ...stripped(entry),
      ...(models === undefined
        ? {}
        : { models: mapValues(models, (row) => (isJsonObject(row) ? stripped(row) : row)) }),
    };
  });
}

// The file `env` writes (the header's rule): the user's entries as read less every credential (strippedEntries),
// the run's entry with the endpoint as its base in its entrypoint's convention (entryBase), and its pinned row
// (pinnedRow: enabled where the user's row says nothing of it) with the endpoint's header lines and the credential
// header naming the variable `env` sets (the harness reads `{env:NAME}` from its environment at load, so the key is
// in no file) over the row's own lines, as `requestHeaders` orders them, and the probe's window where the run has
// one, the user's own limit standing otherwise (a field run keeps the harness's own); the selection and the three
// agents on it, the update and the share off.
function config(
  input: EnvInput,
  entry: ProviderEntry,
  written: JsonObject,
): Record<string, unknown> {
  const { endpoint, model, window } = input;
  const pinned = referenceOf(entry.id, model);
  // The row the harness reads for the selection is keyed by the model's id, the entry's listing's own: a `#variant`
  // suffix is read off the selection and applied from that row's `variants` (provider.ts selectionOf), and the
  // derive's pin recognition reads the selection the same way (provider.ts pinnedFile).
  const { id } = entry.model;
  const entries = strippedEntries(written);
  const written_ = entries[entry.id];
  const own: JsonObject = isJsonObject(written_) ? written_ : {};
  const settings = isJsonObject(own.settings) ? own.settings : {};
  const models = isJsonObject(own.models) ? own.models : {};
  const row_ = models[id];
  const row: JsonObject = isJsonObject(row_) ? row_ : {};
  const rowSettings = isJsonObject(row.settings)
    ? omit(row.settings, CONNECTION_SETTINGS)
    : undefined;
  const rowHeaders = isJsonObject(row.headers) ? withoutCredential(row.headers) : undefined;
  if (window !== undefined && window.kind !== "capacity") {
    throw new Error(
      `opencode compacts under its model's window; it has no knob for a ${window.kind} one`,
    );
  }

  return {
    update: PIN.update,
    share: PIN.share,
    model: pinned,
    providers: {
      ...entries,
      [entry.id]: {
        ...own,
        settings: {
          ...omit(settings, CONNECTION_SETTINGS),
          baseURL: entryBase(endpoint.url, entry),
        },
        models: {
          ...models,
          [id]: {
            ...pinnedRow(row),
            ...(rowSettings === undefined ? {} : { settings: rowSettings }),
            // Merged as the harness merges headers (a later name replacing an earlier one whatever its case), so
            // the file carries each name once.
            headers: mergeHeaders(
              mergeHeaders(rowHeaders, headerLines(endpoint)),
              credentialHeader({ key: `{env:${PIN.keyVariable}}`, keyHeader: endpoint.keyHeader }),
            ),
            ...(window === undefined
              ? {}
              : { limit: { context: window.context, output: window.output } }),
          },
        },
      },
    },
    agents: Object.fromEntries(PIN.agents.map((agent) => [agent, { model: pinned }])),
  };
}

// One package per platform, the musl build on a Linux without glibc as the installer picks it, the binary at its
// one place in the package; the layout holds for every platform package at 2.7.0 (the archive row).
function platformPackage(): PlatformPackage {
  const target = hostPlatform();
  if (!TARGETS.has(target)) throw new Error(`no opencode build is published for ${target}`);

  return { name: `${PACKAGE_SCOPE}/cli-${target}`, entry: join("bin", BINARY_NAME) };
}

// A turn that outlives RUN_MS is killed, so a harness that hangs on a reply ends as a failed turn.
function run(binary: Binary, args: readonly string[], placement: Roots): Promise<Collected> {
  return runCollected([binary.path, ...args], {
    cwd: placement.workspace,
    env: { ...process.env, ...homeEnv(placement) },
    timeout: RUN_MS,
  });
}

// The server's lines so far, indented under a reason, so the probe runner keeps the reason as the failure.
function printed(lines: readonly string[]): string {
  return lines.map((line) => `  ${line}`).join("\n");
}

// A server that ended before its address and password: by its exit, named with what it printed, or without ever
// running, which is execa's error saying why.
function endedBefore(ended: Pick<Result, "exitCode" | "signal">, lines: readonly string[]): never {
  if (neverRan(ended)) throw ended;

  throw new Error(
    `opencode serve exited ${ended.exitCode ?? ended.signal} before printing its address and password; it printed:\n${printed(lines)}`,
  );
}

// The server stays up through the compaction, so its start alone is bounded: it settles on the address and the
// password, read from either stream as the server prints them, on the server ending first, or on the clock, and a
// start that fails stops the server first. `stop` is SIGTERM, then execa's SIGKILL five seconds later for a server
// that ignores it.
async function startServer(binary: Binary, placement: Roots): Promise<Server> {
  const lines: string[] = [];
  const address = Promise.withResolvers<Address>();
  let url: string | undefined;
  let password: string | undefined;
  // biome-ignore lint/correctness/useYield: a transform yielding nothing is execa's sink; the lines are read here and go nowhere else
  const watch = function* (line: string): Generator<never> {
    if (url !== undefined && password !== undefined) return;

    lines.push(line);
    url ??= SERVER_URL.exec(line)?.[0];
    password ??= SERVER_PASSWORD.exec(line)?.[1];
    if (url !== undefined && password !== undefined) address.resolve({ url, password });
  };
  const child = execa(binary.path, SERVE_ARGS, {
    cwd: placement.workspace,
    env: homeEnv(placement),
    stdin: "ignore",
    stdout: watch,
    stderr: watch,
    reject: false,
  });
  // The server writes under the sandbox's roots, so it is on record until it ends.
  const writer = rootWriter(child);
  const ended = child.finally(() => writer[Symbol.dispose]());
  const stop = async (): Promise<Stopped> => {
    const requested = child.kill();

    return { ended: await ended, requested };
  };
  const starting = new AbortController();
  const outcome = await Promise.race([
    address.promise.then((found) => ({ found })),
    ended.then((result) => ({ ended: result })),
    sleep(SERVER_START_MS, undefined, { signal: starting.signal }).then(() => ({ late: true })),
  ]).finally(() => starting.abort());
  if ("found" in outcome) return { ...outcome.found, stop };

  await stop();
  if ("ended" in outcome) endedBefore(outcome.ended, lines);

  throw new Error(
    `opencode serve printed no address and password in ${SERVER_START_MS} ms; it printed:\n${printed(lines)}`,
  );
}

// The server's credentials: its fixed user and the password it printed.
function authorization(server: Server): string {
  return `Basic ${Buffer.from(`${SERVER_USER}:${server.password}`).toString("base64")}`;
}

async function post(server: Server, path: string, body: JsonObject = {}): Promise<void> {
  const response = await fetch(`${server.url}${path}`, {
    method: "POST",
    headers: { authorization: authorization(server), "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    throw new Error(
      `POST ${path} answered ${response.status}: ${(await response.text()).slice(0, 300)}`,
    );
  }
}

// The server's event stream narrowed to the events one process reads (the connected one opens it), each decoded
// as the vendor declares it, one it does not read named by its type; it ends when the server ends or `signal`
// aborts.
async function* events(server: Server, signal: AbortSignal): AsyncGenerator<Streamed> {
  const types = [ASKED.type, ...ENDED.map((event) => event.type)];
  const query = new URLSearchParams(types.map((type) => ["types", type]));
  const response = await fetch(`${server.url}${EVENT_PATH}?${query}`, {
    headers: { authorization: authorization(server) },
    signal,
  });
  if (!response.ok || response.body === null) {
    throw new Error(
      `GET ${EVENT_PATH} answered ${response.status}: ${(await response.text()).slice(0, 300)}`,
    );
  }

  const messages = response.body
    .pipeThrough(new TextDecoderStream())
    .pipeThrough(new EventSourceParserStream());
  for await (const message of messages) {
    const event: unknown = JSON.parse(message.data);
    if (isJsonObject(event) && event.type === CONNECTED) {
      yield { type: CONNECTED };
      continue;
    }
    try {
      yield readStreamed(event);
    } catch (error) {
      const type = isJsonObject(event) ? String(event.type) : typeof event;
      throw new Error(
        `opencode serve streamed a ${type} event its schema does not read: ${messageOf(error)}`,
      );
    }
  }
}

// An ask answered as `run --auto` answers it: approved once, unless the harness marks it required, which the run
// rejects with feedback whose rendering to the model is unmeasured, so it ends the turn by name instead.
async function answer(server: Server, ask: typeof ASKED.Type): Promise<void> {
  const { sessionID, action, resources, metadata, id } = ask.data;
  if (metadata?.required === true) {
    throw new Error(
      `opencode serve asked a required permission for ${action} on ${resources.join(", ")} in session ${sessionID}, which one process cannot approve`,
    );
  }

  await post(server, `/api/session/${sessionID}/permission/${id}/reply`, {
    decision: PERMISSION_REPLY,
  });
}

// The turn's end as the server streams it: the session's next execution end, its asks on the way answered, the
// connected event and other sessions' events passing; a stream that ends first is the server gone.
async function executionEnd(
  stream: AsyncIterator<Streamed>,
  server: Server,
  sessionId: string,
): Promise<Ended> {
  for (;;) {
    const next = await stream.next();
    if (next.done) {
      throw new Error(
        `opencode serve ended its event stream during a turn of session ${sessionId}`,
      );
    }
    const event = next.value;
    if (event.type === CONNECTED || event.data.sessionID !== sessionId) continue;
    if (event.type === ASKED.type) {
      await answer(server, event);
      continue;
    }

    return event;
  }
}

// A turn's end that is no success, in the server's words: the failure's message, or the interruption's reason.
function failedTurn(
  sessionId: string,
  end: Exclude<Ended, typeof SessionEvent.Execution.Succeeded.Type>,
): Error {
  if (end.type === SessionEvent.Execution.Failed.type) {
    return new Error(
      `opencode serve failed a turn of session ${sessionId}: ${end.data.error.message}`,
    );
  }

  return new Error(`opencode serve interrupted a turn of session ${sessionId}: ${end.data.reason}`);
}

// A new session as `run --session <id> --title` starts one: the id, the launch's title, and the pin as its model
// where the pin names a variant (otherwise the config's default model, which the harness resolves without the
// suffix).
function newSession(input: ContinuousInput): JsonObject {
  const pin = pinnedModel(homeEnv(input).OPENCODE_CONFIG);
  const variant = namedVariant(pin.variant);

  return {
    id: input.sessionId,
    title: SESSION_TITLE,
    ...(variant === undefined
      ? {}
      : { model: { providerID: pin.providerID, id: pin.id, variant } }),
  };
}

// The harness answers the stop's SIGTERM with the shell's code for that signal, 128 plus 15 (measured on 2.7.0 in
// the fence), where a process may die by that signal itself or exit 0; any other end, another signal's included,
// is a failure of its own.
function cleanExit(ended: Result): boolean {
  return ended.exitCode === 0 || ended.exitCode === SIGTERM_EXIT || ended.signal === "SIGTERM";
}

/**
 * One `serve` on the session `sessionId`: the session created under the id and the launch's title, then the event
 * stream read before the first prompt (its connected event first), each turn posted to the prompt route and done
 * when the stream carries the execution's end, then the wait route; the prompt, the reply `once` to an ask of the
 * session and the wait are what `run --auto` sends a server session (cli/src/run/noninteractive.ts at v2.7.0). The
 * process the continuous history is measured on (GAPS `continuous-history`). The server has no input to end, so
 * `close` stops it as a compaction's server is stopped and rejects where the server had ended on its own before
 * the stop or answered it with a failure; `kill` never rejects.
 */
export async function continuous(input: ContinuousInput): Promise<ContinuousProcess> {
  const { sessionId } = input;
  const server = await startServer(input.binary, input);
  const reading = new AbortController();
  // The generator runs from its first `next`, so the subscription follows the session's creation.
  const stream = events(server, reading.signal)[Symbol.asyncIterator]();
  const stop = async (): Promise<Stopped> => {
    reading.abort();
    await stream.return?.(undefined).catch(() => undefined);

    return server.stop();
  };
  try {
    await post(server, "/api/session", newSession(input));
    if ((await stream.next()).done) {
      throw new Error("opencode serve ended its event stream before connecting");
    }
  } catch (error) {
    await stop();
    throw error;
  }

  return {
    async turn(text) {
      await post(server, `/api/session/${sessionId}/prompt`, { text });
      const end = await executionEnd(stream, server, sessionId);
      if (end.type !== SessionEvent.Execution.Succeeded.type) throw failedTurn(sessionId, end);
      await post(server, `/api/experimental/session/${sessionId}/wait`);
    },
    async close() {
      const { ended, requested } = await stop();
      const end = ended.signal ?? `exit ${ended.exitCode}`;
      if (!requested) {
        throw new Error(`opencode serve had ended with ${end} on its own before it was stopped`);
      }
      if (!cleanExit(ended)) {
        throw new Error(
          `opencode serve ended with ${end}, neither a clean exit nor the stop's signal`,
        );
      }
    },
    kill: () => stop().then(() => undefined),
  };
}

/** The byte length the shell daemon's socket path has under `runtimeDir`, and the most a Unix socket path holds on this platform: what sizes a runtime directory, the test launcher's as the sandbox's. */
export function socketPathLength(runtimeDir: string): {
  readonly length: number;
  readonly limit: number;
} {
  const uid = process.geteuid?.() ?? 0;
  const socket = join(runtimeDir, `${SOCKET_CHILD_PREFIX}${uid}`, "x".repeat(SOCKET_FILE_LENGTH));

  return { length: Buffer.byteLength(socket), limit: SOCKET_PATH_LIMIT };
}

/**
 * The variables the launch hands the harness beside the fence's base, what `env` returns once the pin is written:
 * the homes' (homeEnv), the key under the pin's variable, and the shell daemon's socket directory, the runtime
 * directory itself; a value alone, judged by `env` before it spawns (socketDir), never by a derive that spawns
 * nothing.
 */
export function launchVariables(
  input: Roots & { readonly runtimeDir: string; readonly key: string },
): HomeEnv & Record<string, string> {
  return {
    ...homeEnv(input),
    [PIN.keyVariable]: input.key,
    [SOCKET_DIR_VARIABLE]: input.runtimeDir,
  };
}

/**
 * The environment a fenced run's harness starts from, as the fence's program lays the launcher's variables `own`
 * over the run's start (sandbox/process/inside.ts): what a configuration read inside the fence is read under, the
 * account and zone the run was given among it.
 */
export function startEnvironment(
  run: RunStart,
  own: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> {
  return { ...run.environment, ...own };
}

/**
 * The environment a fenced run of this harness starts from over `roots`, composed as the fence's program composes
 * it (sandbox/process/inside.ts): the fence's base over this machine, then `env`'s variables over it, the two
 * builders the live run goes through, so a derive reading a project file's `{env:}` tokens reads what the harness
 * there reads, a variable the launch sets present and one it does not set absent by construction. `temp` is the
 * run's temp directory (the temp slot's); `runtimeDir` the sandbox's runtime directory, by default the parent the
 * sandbox makes its own under, so a derive's default differs from a fenced run's in OPENCODE_PTY_SOCKET_DIR alone
 * (the run's own directory is made per run); the key the recorder's, which every fenced run launches under; the
 * zone and the account this process's, as the fence takes them.
 */
export function runEnvironmentOf(
  roots: Roots,
  temp: string,
  runtimeDir: string = runtimeParent() ?? osTempDir(),
): Readonly<Record<string, string>> {
  const userHome = resolve(roots.userHome);

  return harnessEnvironment(
    process.env,
    { userHome, configDir: join(userHome, ".config"), tempDir: temp },
    launchVariables({ ...roots, userHome, runtimeDir, key: RECORDER_KEY }),
    processZone(),
    callerUser(),
  );
}

// The socket directory for a run, the runtime directory itself; one whose socket path would not fit refuses by name.
function socketDir(runtimeDir: string): string {
  const { length, limit } = socketPathLength(runtimeDir);
  if (length > limit) {
    throw new Error(
      `the sandbox's runtime directory ${runtimeDir} leaves the shell daemon's socket path ${length} bytes, past the ${limit} a Unix socket path holds; XDG_RUNTIME_DIR, else /tmp, names it`,
    );
  }

  return runtimeDir;
}

/** This harness's launch: `run --standalone` for a turn, `serve` plus its compact route for a compaction; one `serve` fed every turn is `continuous`. */
export const launch: Launch = {
  ...npmLaunch({ binary: BINARY_NAME, versionLine: VERSION_LINE, platform: platformPackage }),

  // The store and the config both hang from HOME through the XDG directories, so the harness home is the user home.
  homeUnder(userHome: string): string {
    return userHome;
  },

  async seed(): Promise<void> {},

  providerBase,

  // The entry is read from the configuration the placement laid and held to the package of the catalog row whose
  // profile serves it (a laid override is refused before the run, as the derive refuses it after); the file is
  // then the launch's own.
  async env(input: EnvInput): Promise<Record<string, string>> {
    // The socket directory's refusal first, before any file is written; the variables carry it as given.
    const env = launchVariables({
      ...input,
      runtimeDir: socketDir(input.runtimeDir),
      key: input.endpoint.key,
    });
    // The entry is held to the serving row's package before the run, as the derive holds it after (builtEntry); the
    // file's tokens are substituted under the environment the harness starts from, as the harness substitutes them.
    const configuration = configurationOf(input.userHome, startEnvironment(input, env));
    const { entry } = builtEntry(input.provider ?? OWN_PROVIDER, input.model, configuration);
    outputJsonSync(env.OPENCODE_CONFIG, config(input, entry, configuration?.written ?? {}), {
      spaces: 2,
    });

    return env;
  },

  // The skill roots the harness reads above its working directory, which the fence shows read-only where they stand
  // (GAPS `skills`); the OS home's roots are laid by `placementPaths`, and one inside the workspace is the laid
  // tree's. A workspace inside one of those roots is refused by the walk, as the derive refuses it.
  configuredPaths: ancestorSkillRoots,

  async resume(input: ResumeInput): Promise<void> {
    const args = [
      "run",
      "--standalone",
      "--format",
      "json",
      "--auto",
      "--session",
      input.sessionId,
    ];
    const pin = pinnedModel(homeEnv(input).OPENCODE_CONFIG);
    const session = standing(input.home, input.sessionId);
    if (session.held) {
      if (session.model === undefined || !sameReference(session.model, pin)) {
        args.push("--model", pin.spelled);
      }
    } else {
      args.push("--title", SESSION_TITLE);
      // A new session starts on the config's default model, which the harness resolves without its variant
      // (model-resolver.ts fallback), so a pin naming one is passed whole; the first turn then runs under it.
      if (namedVariant(pin.variant) !== undefined) args.push("--model", pin.spelled);
    }

    const result = await run(input.binary, [...args, "--", input.text], input);
    if (result.code !== 0) {
      throw new Error(
        `opencode run exited ${result.code}:\n${result.stdout.slice(-1000)}\n${result.stderr.slice(-1000)}`,
      );
    }
  },

  async compact(input: CompactInput): Promise<void> {
    const server = await startServer(input.binary, input);
    try {
      await post(server, `/api/session/${input.sessionId}/compact`);
      await post(server, `/api/experimental/session/${input.sessionId}/wait`);
    } finally {
      await server.stop();
    }
  },

  tokensBeforeCompact: TOKENS_BEFORE_COMPACT,
  probeWindow: { kind: "capacity", context: CONTEXT_LIMIT, output: OUTPUT_LIMIT },
  compactionAsksAgain: true,
  keyHeaders: KEY_HEADERS,
};
