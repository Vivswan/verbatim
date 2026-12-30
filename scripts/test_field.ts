// The field tier's entry: a harness's own session files through `verify` (lay, from, to, derived, check) and, when
// an endpoint is given, through the real harness against a real provider: the written session resumed by the
// harness's own command with its permissions narrowed (plan mode where the harness has one, a read-only sandbox
// for codex), then the derived request posted to the provider's route with a one-reply budget. One table per file,
// counts and classes only; `--json` carries each failure's reason. The endpoint is a base URL, a key, and extra
// headers on the command line, nothing read from the environment or a file; the key reaches the harness through
// its own knob and never a line this script prints, and a line names the endpoint by its host at most.
//
// The wiring per harness is the harness's own provider knobs as a field pass against a real provider measured
// them, the base URL as given and each harness appending its own route to it; the plug-ins spell the same knobs
// for the recorder in their launch env().
import { mkdir, writeFile } from "node:fs/promises";
import { validateHeaderName, validateHeaderValue } from "node:http";
import { basename, join } from "node:path";
import { Command, CommanderError, InvalidArgumentError } from "commander";
import { stringify as stringifyToml } from "smol-toml";
import { heldBinary, type ResolvedHarness, SILENT } from "../src/api/harnesses.ts";
import {
  parseHarnessRef,
  type Request,
  renderRequest,
  request,
  resolveHarness,
  type Verdict,
  type VerifyResult,
  verify,
} from "../src/api/index.ts";
import { failedVerdict, skippedVerdict, stepCount } from "../src/api/verify.ts";
import { refuseFlagValues, reportLines } from "../src/cli/app/util.ts";
import {
  droppedOf,
  fileRuleBroken,
  headingOf,
  renderTable,
  rowOf,
  rowsOf,
  type VerdictRow,
  verifyOptions,
} from "../src/cli/commands/verify.ts";
import { sessionMetaOf } from "../src/harnesses/codex/session/locate.ts";
import type { Harness } from "../src/harnesses/contract/records.ts";
import { harnessNamed } from "../src/harnesses/contract/registry.ts";
import { DIALECTS } from "../src/request/dialects.ts";
import { firstLine, runCollected } from "../src/sandbox/process/util.ts";
import { messageOf } from "../src/shared/error.ts";
import { isPresent } from "../src/shared/fs.ts";
import { isJsonObject } from "../src/shared/json.ts";
import { tempRoot } from "../src/shared/temp.ts";

const LABEL = "test_field";
const EXIT_OK = 0;
const EXIT_FAILED = 1;
const EXIT_USAGE = 2;
// The routes a provider serves a dialect at; a base URL that already ends in one would have the harness append its
// own route after it.
const PROVIDER_ROUTES = ["/messages", "/responses", "/chat/completions"];
// The one variable the key rides in where a harness reads its key from its environment through its config.
const KEY_VARIABLE = "VERBATIM_FIELD_API_KEY";
// Codex's own openai provider, which no model_providers entry may override: it moves by openai_base_url and
// authenticates by CODEX_API_KEY.
const CODEX_OPENAI = "openai";
// Codex's other built-in providers, each wired to its own place; a generated entry under one of their ids is ignored
// or refused, so a rollout recorded under one takes no endpoint of ours.
const CODEX_BUILT_IN = ["amazon-bedrock", "amazon-bedrock-runtime", "gcp", "ollama", "lmstudio"];
const RESUME_MS = 300_000;
const POST_MS = 60_000;
const ANTHROPIC_VERSION = "2023-06-01";
const KEY_MASK = "<api-key>";
const URL_MASK = "<base-url>";

// The headers the script sends itself, by their owner, so a --header naming one is refused rather than folded in.
const OWNED_HEADERS: Readonly<Record<string, string>> = {
  authorization: "--api-key's (sent as Bearer)",
  "content-type": "the dialect's",
  "anthropic-version": "the dialect's",
};

// One reply's worth of output: the Responses API's floor for max_output_tokens, enough under every dialect.
const MINIMUM_BUDGET = 16;
// What a harness keeps of this process's environment beside the wiring's own variables.
const TEMP_VARIABLES = ["TMPDIR", "TMP", "TEMP"] as const;
// What keeps Claude Code from pulling anything beside the turn, as its plug-in sets for the recorder.
const CLAUDE_QUIET: Readonly<Record<string, string>> = {
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  DISABLE_TELEMETRY: "1",
  DISABLE_ERROR_REPORTING: "1",
  DISABLE_AUTOUPDATER: "1",
  CLAUDE_CODE_DISABLE_FEATURE_FLAGS: "1",
  CLAUDE_CODE_DISABLE_TERMINAL_TITLE: "1",
  DO_NOT_TRACK: "1",
};

/** One extra request header, as given. */
type Header = readonly [name: string, value: string];

/** The endpoint the real-provider step runs against: the base URL as given, its host for the lines, the key, the extra headers. */
interface Endpoint {
  readonly baseUrl: string;
  readonly host: string;
  readonly apiKey: string;
  readonly headers: readonly Header[];
}

/** The written session as the harness is pointed at it: the user's HOME, the harness home under it, the cwd. */
interface Placement {
  readonly userHome: string;
  readonly home: string;
  readonly workspace: string;
}

/** What one resume needs: the binary, the endpoint, the model, where the session is, its id and files, the turn. */
interface ResumeInput {
  readonly binary: string;
  readonly endpoint: Endpoint;
  readonly model: string;
  readonly placement: Placement;
  readonly sessionId: string;
  readonly files: readonly string[];
  readonly turn: string;
}

/** The harness's own command for the turn and the environment it reads the provider from. */
interface Resume {
  readonly argv: readonly string[];
  readonly env: Readonly<Record<string, string>>;
}

/** One harness's field wiring: the route it appends to the base URL, and its resume with the provider in its knobs. */
interface Wiring {
  /** The reason a turn cannot reach the harness on its command line, or nothing; settled before anything runs. */
  readonly turnRule?: (turn: string) => string | undefined;
  readonly route: string;
  resume(input: ResumeInput): Promise<Resume>;
}

/** The two verdicts of the real-provider step. */
interface RealVerdicts {
  readonly resume: Verdict<"resume">;
  readonly shape: Verdict<"shape">;
}

/** One file's record under `--json`: the five verdicts, and the two real ones when an endpoint was given. */
type FileRecord = VerifyResult | (VerifyResult & { readonly real: RealVerdicts });

/** A refusal of the command line, before anything runs; the entry prints it and exits 2. */
class UsageRefusal extends Error {}

// The extra headers as one set: a name given twice is one line of both values, as the provider reads a repeated
// header (two anthropic-beta lines name two betas).
function headerLines(endpoint: Endpoint): Readonly<Record<string, string>> {
  return Object.fromEntries(new Headers(endpoint.headers.map(([name, value]) => [name, value])));
}

const WIRINGS: Readonly<Record<string, Wiring>> = {
  "claude-code": {
    route: "/v1/messages",
    async resume({ binary, endpoint, model, placement, sessionId, turn }) {
      const env: Record<string, string> = {
        ...CLAUDE_QUIET,
        HOME: placement.userHome,
        CLAUDE_CONFIG_DIR: placement.home,
        ANTHROPIC_BASE_URL: endpoint.baseUrl,
        ANTHROPIC_AUTH_TOKEN: endpoint.apiKey,
        ANTHROPIC_MODEL: model,
      };
      if (endpoint.headers.length > 0) {
        env.ANTHROPIC_CUSTOM_HEADERS = Object.entries(headerLines(endpoint))
          .map(([name, value]) => `${name}: ${value}`)
          .join("\n");
      }

      return {
        argv: [
          binary,
          "-p",
          "--resume",
          sessionId,
          "--permission-mode",
          "plan",
          "--output-format",
          "json",
          "--model",
          model,
          "--",
          turn,
        ],
        env,
      };
    },
  },
  codex: {
    route: "/responses",
    // The provider table entry is named after the rollout's recorded model_provider: codex resumes a thread only
    // under a provider of that name.
    async resume({ binary, endpoint, model, placement, sessionId, files, turn }) {
      const provider = (await sessionMetaOf(files[0] ?? "")).model_provider;
      if (typeof provider !== "string" || provider === "") {
        throw new Error("the written rollout's session_meta names no model_provider");
      }

      const env: Record<string, string> = { HOME: placement.userHome, CODEX_HOME: placement.home };
      const settings = {
        model,
        model_provider: provider,
        web_search: "disabled",
        analytics: { enabled: false },
      };
      let config: Record<string, unknown>;
      if (CODEX_BUILT_IN.includes(provider)) {
        throw new Error(
          `the field script wires no endpoint onto codex's built-in ${provider} provider, which the rollout records as its model_provider`,
        );
      }
      if (provider === CODEX_OPENAI) {
        if (endpoint.headers.length > 0) {
          throw new Error(
            "a rollout recorded under codex's own openai provider takes no extra headers",
          );
        }
        config = { ...settings, openai_base_url: endpoint.baseUrl };
        env.CODEX_API_KEY = endpoint.apiKey;
      } else {
        const extra = endpoint.headers.length === 0 ? {} : { http_headers: headerLines(endpoint) };
        config = {
          ...settings,
          model_providers: {
            [provider]: {
              name: provider,
              base_url: endpoint.baseUrl,
              env_key: KEY_VARIABLE,
              wire_api: "responses",
              ...extra,
            },
          },
        };
        env[KEY_VARIABLE] = endpoint.apiKey;
      }
      await writeFile(join(placement.home, "config.toml"), stringifyToml(config));

      return {
        argv: [
          binary,
          "exec",
          "--json",
          "--skip-git-repo-check",
          "--sandbox",
          "read-only",
          // Named on the line: on resume codex restores the rollout's own model over a config.toml `model`.
          "--model",
          model,
          "resume",
          sessionId,
          "--",
          turn,
        ],
        env,
      };
    },
  },
  opencode: {
    route: "/v1/messages",
    async resume({ binary, endpoint, model, placement, sessionId, turn }) {
      const configDir = join(placement.userHome, ".config", "opencode");
      const config = join(configDir, "opencode.json");
      const pinned = `anthropic/${model}`;
      await mkdir(configDir, { recursive: true });
      await writeFile(
        config,
        `${JSON.stringify(
          {
            update: "disable",
            share: "disabled",
            model: pinned,
            providers: {
              anthropic: {
                settings: { baseURL: `${endpoint.baseUrl}/v1` },
                headers: {
                  Authorization: `Bearer {env:${KEY_VARIABLE}}`,
                  ...headerLines(endpoint),
                },
                models: { [model]: { name: model } },
              },
            },
          },
          null,
          2,
        )}\n`,
      );

      return {
        argv: [
          binary,
          "run",
          "--standalone",
          "--format",
          "json",
          "--agent",
          "plan",
          "--session",
          sessionId,
          "--model",
          pinned,
          "--",
          turn,
        ],
        env: {
          HOME: placement.userHome,
          XDG_CONFIG_HOME: join(placement.userHome, ".config"),
          XDG_DATA_HOME: join(placement.home, ".local", "share"),
          XDG_CACHE_HOME: join(placement.userHome, ".cache"),
          XDG_STATE_HOME: join(placement.userHome, ".local", "state"),
          OPENCODE_CONFIG: config,
          OPENCODE_DISABLE_AUTOUPDATE: "1",
          OPENCODE_CONFIG_PROJECT_DISABLE: "1",
          [KEY_VARIABLE]: endpoint.apiKey,
        },
      };
    },
  },
  antigravity: {
    route: "/chat/completions",
    // Measured on 1.6.4: agy's -p is a bare flag and the prompt a positional it reads as a flag when it starts
    // with a dash (`-p --help` printed the usage, `-p -- -x` refused `-x` as undefined), so such a turn has no line.
    turnRule: (turn) =>
      turn.startsWith("-")
        ? "agy reads a turn starting with a dash as a flag; give antigravity a turn that starts otherwise"
        : undefined,
    async resume({ binary, endpoint, model, placement, sessionId, turn }) {
      const env: Record<string, string> = {
        HOME: placement.home,
        // agy appends /v1/chat/completions to the URL whatever it carries; behind the hash it lands in the fragment.
        AGY_LLM_GATEWAY_URL: `${endpoint.baseUrl}/chat/completions#`,
        AGY_LLM_GATEWAY_API_KEY: endpoint.apiKey,
        AGY_LLM_GATEWAY_WIRE_PROTOCOL: "openai",
        AGY_LLM_GATEWAY_MODELS: model,
        AGY_CLI_DISABLE_AUTO_UPDATE: "true",
      };
      if (endpoint.headers.length > 0) {
        env.AGY_LLM_GATEWAY_HEADERS = JSON.stringify(headerLines(endpoint));
      }

      return {
        argv: [
          binary,
          "--conversation",
          sessionId,
          "--mode",
          "plan",
          "--output-format",
          "json",
          "--model",
          model,
          "-p",
          turn,
        ],
        env,
      };
    },
  },
  example: {
    route: "/v1/messages",
    async resume({ binary, endpoint, model, files, turn }) {
      return {
        argv: [process.execPath, binary, `--session=${files[0] ?? ""}`, `--text=${turn}`],
        env: { EXAMPLE_ENDPOINT: endpoint.baseUrl, EXAMPLE_MODEL: model },
      };
    },
  },
};

function usage(message: string): never {
  throw new UsageRefusal(message);
}

// Every value a flag carries on the command line, in either spelling and however often, wherever it stands (past
// a `--`, or swallowed as another flag's value), read off argv before commander parsed it; the longest first, so a
// value that begins with another leaves no tail.
function valuesIn(argv: readonly string[], flag: string): string[] {
  const values = new Set<string>();
  argv.forEach((token, at) => {
    if (token === flag) {
      const next = argv[at + 1];
      if (next !== undefined) values.add(next);
    } else if (token.startsWith(`${flag}=`)) {
      values.add(token.slice(flag.length + 1));
    }
  });
  values.delete("");

  return [...values].sort((a, b) => b.length - a.length);
}

// The host a base URL shows as; one no URL parser reads, or one with no host, shows as nothing of itself.
function hostOf(baseUrl: string): string {
  try {
    return new URL(baseUrl).host || URL_MASK;
  } catch {
    return URL_MASK;
  }
}

// What every line printed shows in place of a base URL: the value as given and as the endpoint carries it, its
// trailing slashes off, each as its host; the longest first, so the stripped form leaves no slash behind.
function shownUrls(argv: readonly string[]): (readonly [string, string])[] {
  const forms = valuesIn(argv, "--base-url").flatMap((url) => [url, url.replace(/\/+$/, "")]);

  return [...new Set(forms)]
    .filter((form) => form !== "")
    .sort((a, b) => b.length - a.length)
    .map((form) => [form, hostOf(form)] as const);
}

// What every line printed shows in place of the values given: each key as the mask, each base URL as its host.
function shown(): (readonly [string, string])[] {
  const argv = process.argv.slice(2);

  return [
    ...valuesIn(argv, "--api-key").map((key) => [key, KEY_MASK] as const),
    ...shownUrls(argv),
  ];
}

// The one way out: every byte to stdout or stderr passes here.
function write(stream: "stdout" | "stderr", text: string): void {
  process[stream].write(
    shown().reduce((masked, [given, as]) => masked.replaceAll(given, as), text),
  );
}

// One line per diagnostic whatever it quotes: commander echoes a malformed header as given, line breaks included,
// and a harness's stderr passes whole.
function oneLine(text: string): string {
  return `${text.trimEnd().replaceAll(/\s*(?:\r\n|\r|\n)\s*/g, " ")}\n`;
}

// A header as `Name: value`, held to what HTTP admits by node's own validators and off the script's own names,
// collected in order.
function headerOf(text: string, previous: readonly Header[]): Header[] {
  const at = text.indexOf(":");
  if (at <= 0) throw new InvalidArgumentError("a header is 'Name: value'");

  const name = text.slice(0, at).trim();
  const value = text.slice(at + 1).trim();
  try {
    validateHeaderName(name);
    validateHeaderValue(name, value);
  } catch (error) {
    throw new InvalidArgumentError(messageOf(error));
  }
  const owner = OWNED_HEADERS[name.toLowerCase()];
  if (owner !== undefined) throw new InvalidArgumentError(`${name} is ${owner}, not a --header`);

  return [...previous, [name, value]];
}

// The pair rule and the URL's shape, settled before anything runs: both flags or neither; an absolute http or
// https URL carrying no credentials, no query, and no fragment, its path short of the route the harness appends.
function endpointOf(flags: Flags): Endpoint | undefined {
  const { baseUrl, apiKey } = flags;
  if (baseUrl === undefined && apiKey === undefined) {
    if (flags.header.length > 0) usage("--header goes with --base-url and --api-key");

    return undefined;
  }
  if (baseUrl === undefined || apiKey === undefined) {
    usage(
      "--base-url and --api-key go together: both for the real-provider step, neither without it",
    );
  }

  if (apiKey === "") usage("--api-key is empty");
  if (baseUrl.includes("?") || baseUrl.includes("#")) {
    usage("--base-url takes no query or fragment; the harness appends its route to the path");
  }

  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    usage("--base-url is not an absolute URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:")
    usage("--base-url takes http or https");
  if (url.username !== "" || url.password !== "") {
    usage("--base-url carries credentials in its authority; the key goes in --api-key");
  }
  const path = url.pathname.replace(/\/+$/, "");
  const route = PROVIDER_ROUTES.find((candidate) => path.endsWith(candidate));
  if (route !== undefined) {
    usage(
      `--base-url already ends in the provider route ${route}; the harness appends its own, so give the URL that route hangs from`,
    );
  }

  return { baseUrl: baseUrl.replace(/\/+$/, ""), host: url.host, apiKey, headers: flags.header };
}

// Where a harness puts its reason: the last line it printed, after any frame or trace above it.
function lastLine(text: string): string {
  return text.split("\n").findLast((line) => line.trim() !== "") ?? "";
}

// The harness sees this machine's PATH and temp directory, the wiring's variables, and nothing else of this
// process: an exported knob of the same harness (a database path, a base URL) would steer the run off the
// scratch placement.
function childEnvironment(own: Readonly<Record<string, string>>): Record<string, string> {
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? "",
    LANG: "C.UTF-8",
    TERM: "dumb",
  };
  for (const name of TEMP_VARIABLES) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }

  return { ...env, ...own };
}

// The steps a session has, none when the store holds no such session.
function stepsHeld(plugin: Harness, home: string, sessionId: string): Promise<number> {
  return plugin.session
    .read(home, sessionId)
    .then((held) => (held === undefined ? 0 : stepCount(held)));
}

// The error's class a provider's reply carries, never its message, which may quote the request.
async function errorClassOf(response: Response): Promise<string> {
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return "";
  }
  const error = isJsonObject(body) && isJsonObject(body.error) ? body.error : undefined;
  const kind = error?.type ?? error?.code;

  return typeof kind === "string" ? kind : "";
}

// The harness's own turn on the written session; a reply is a step the store's reader gives back after the turn
// that it did not before, which exit 0 alone does not prove.
async function resumeVerdict(
  plugin: Harness,
  wiring: Wiring,
  input: ResumeInput,
): Promise<Verdict<"resume">> {
  const { home } = input.placement;
  if (!isPresent(input.placement.workspace)) {
    return failedVerdict(
      "resume",
      new Error("the session claims a cwd that is not on this machine"),
    );
  }

  const before = await stepsHeld(plugin, home, input.sessionId);
  const { argv, env } = await wiring.resume(input);
  const run = await runCollected(argv, {
    cwd: input.placement.workspace,
    env: childEnvironment(env),
    timeout: RESUME_MS,
  });
  if (run.code !== 0) {
    const said = lastLine(run.stderr) || lastLine(run.stdout);

    return {
      step: "resume",
      outcome: "failed",
      class: `exit ${run.code}`,
      detail: said,
      dropped: [],
    };
  }

  let after: number;
  try {
    after = await stepsHeld(plugin, home, input.sessionId);
  } catch (error) {
    const detail = `exit 0, and the session no longer reads: ${firstLine(messageOf(error))}`;

    return { step: "resume", outcome: "failed", class: "unreadable reply", detail, dropped: [] };
  }
  if (after <= before) {
    const detail = "exit 0 with the session unchanged: no turn was written";

    return { step: "resume", outcome: "failed", class: "no reply", detail, dropped: [] };
  }

  return { step: "resume", outcome: "ok", note: `replied; ${after - before} new steps` };
}

// One reply's worth of budget under every dialect: the Responses floor, and past a thinking budget, which the
// Messages API holds below max_tokens.
function budgetOf(made: Request): number {
  return Math.max(MINIMUM_BUDGET, (made.params.reasoning?.budget_tokens ?? 0) + 1);
}

// The derived request, its output budget cut to one reply, rendered through the plug-in's dialect and posted where
// the harness would post it, with the key as the harness sends it; the verdict is the status and, failed, the
// provider's error class.
async function shapeVerdict(
  endpoint: Endpoint,
  wiring: Wiring,
  plugin: Harness,
  made: Request,
): Promise<Verdict<"shape">> {
  const { body } = renderRequest({
    request: { ...made, params: { ...made.params, max_tokens: budgetOf(made) } },
    dialect: plugin.dialect,
  });
  // The request's own headers as the dialect spells them, the user's beside, the key as the harness sends it.
  const headers: Record<string, string> = {
    "content-type": DIALECTS[plugin.dialect].contentType,
    authorization: `Bearer ${endpoint.apiKey}`,
    ...headerLines(endpoint),
  };
  if (plugin.dialect === "anthropic") headers["anthropic-version"] = ANTHROPIC_VERSION;

  let response: Response;
  try {
    response = await fetch(`${endpoint.baseUrl}${wiring.route}`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(POST_MS),
    });
  } catch (error) {
    return failedVerdict("shape", error);
  }
  if (response.ok) return { step: "shape", outcome: "ok", note: `HTTP ${response.status}` };

  const detail = await errorClassOf(response);

  return {
    step: "shape",
    outcome: "failed",
    class: `HTTP ${response.status}`,
    detail,
    dropped: [],
  };
}

// The two real-provider verdicts after the five: both wait on `to` (the session), the shape on `derived` too, a
// `to` itself skipped naming the step it waited on; a failure in either is its own row, never the end of the batch.
async function realVerdicts(
  harness: ResolvedHarness,
  plugin: Harness,
  endpoint: Endpoint,
  flags: Flags,
  result: VerifyResult,
): Promise<RealVerdicts> {
  const wiring = WIRINGS[plugin.name];
  if (wiring === undefined) {
    const absent = new Error(`no field wiring for ${plugin.name}`);

    return { resume: failedVerdict("resume", absent), shape: failedVerdict("shape", absent) };
  }
  const { to } = result.steps;
  if (to.outcome !== "ok") {
    const after = to.outcome === "skipped" ? to.after : "to";

    return { resume: skippedVerdict("resume", after), shape: skippedVerdict("shape", after) };
  }

  const { written } = to;
  const { model } = result;
  if (model === undefined) {
    // No string for the harness to run under; the derive, which needs one too, has its own row for the shape to
    // wait on.
    const unnamed = new Error("the trajectory names no model; pass --model");
    const shape =
      result.steps.derived.outcome === "ok"
        ? failedVerdict("shape", unnamed)
        : skippedVerdict("shape", "derived");

    return { resume: failedVerdict("resume", unnamed), shape };
  }

  let resume: Verdict<"resume">;
  try {
    await using binary = await heldBinary(harness, SILENT);
    resume = await resumeVerdict(plugin, wiring, {
      binary: binary.path,
      endpoint,
      model,
      placement: { ...result.layout.target, workspace: written.workspace.path },
      sessionId: written.sessionId,
      files: written.paths,
      turn: flags.turn,
    });
  } catch (error) {
    resume = failedVerdict("resume", error);
  }

  if (result.steps.derived.outcome !== "ok") {
    return { resume, shape: skippedVerdict("shape", "derived") };
  }

  let shape: Verdict<"shape">;
  try {
    const derived = await request({
      harness,
      atif: result.layout.atif,
      turn: { type: "user", text: flags.turn },
      model,
      home: flags.home,
      workspace: flags.workspace,
      dropUnsupported: flags.dropUnsupported === true,
      isolate: flags.fence,
      live: false,
    });
    shape = await shapeVerdict(endpoint, wiring, plugin, derived.request);
  } catch (error) {
    shape = failedVerdict("shape", error);
  }

  return { resume, shape };
}

async function run(text: string, files: readonly string[], flags: Flags): Promise<number> {
  const endpoint = endpointOf(flags);
  const broken = fileRuleBroken(files, flags);
  if (broken !== undefined) usage(broken);

  const harness = await resolveHarness({ harness: parseHarnessRef(text) });
  const plugin = harnessNamed(harness.name);
  const refused = endpoint === undefined ? undefined : WIRINGS[plugin.name]?.turnRule?.(flags.turn);
  if (refused !== undefined) usage(refused);
  await using scratch = tempRoot("verbatim-field-");
  const records: FileRecord[] = [];
  let failed = false;
  for (const [index, file] of files.entries()) {
    const result = await verify({
      harness,
      file,
      id: flags.id,
      turn: flags.turn,
      model: flags.model,
      home: flags.home,
      workspace: flags.workspace,
      dropUnsupported: flags.dropUnsupported === true,
      outDir: join(scratch.path, `${index + 1}-${basename(file)}`),
      isolate: flags.fence,
    });
    for (const line of reportLines(LABEL, "dropped", droppedOf(result)))
      write("stderr", `${line}\n`);

    const rows: VerdictRow[] = rowsOf(result);
    let record: FileRecord = result;
    if (endpoint !== undefined) {
      const real = await realVerdicts(harness, plugin, endpoint, flags, result);
      rows.push(rowOf(real.resume), rowOf(real.shape));
      record = { ...result, real };
    }
    failed ||= rows.some((row) => row.outcome !== "ok");
    records.push(record);
    if (flags.json !== true) write("stdout", renderTable(headingOf(result), rows));
  }

  if (flags.json === true) write("stdout", `${JSON.stringify(records, null, 2)}\n`);

  return failed ? EXIT_FAILED : EXIT_OK;
}

function program() {
  const command = verifyOptions(
    new Command(LABEL).description(
      "The field tier on session files a harness wrote: lay, from, to, derived, and check as `verbatim verify` runs them, then, with --base-url and --api-key, the real harness resumed against that endpoint and the derived request posted to it. " +
        "One table per file; the key appears in no line. Run it as `bun run --silent test:field -- <harness> <file...>`, since without --silent bun echoes the command line, key included.",
    ),
  )
    .optionsGroup("Provider:")
    .option("--base-url <url>", "the provider's base URL, as given; the harness appends its route")
    .option("--api-key <key>", "the provider's key, a value; it appears in no line printed")
    .option(
      "--header <line>",
      "an extra request header as 'Name: value'; repeatable",
      headerOf,
      [] as Header[],
    )
    .exitOverride()
    .configureOutput({
      writeOut: (text) => write("stdout", text),
      writeErr: (text) => write("stderr", text),
      outputError: (message, out) => out(`${LABEL}: ${oneLine(message)}`),
    });
  refuseFlagValues(command);

  return command;
}

/** The flags as commander hands them to the run. */
type Flags = ReturnType<ReturnType<typeof program>["opts"]>;

// The exit code is set, never forced, so a table written to a pipe drains before the process ends; a refusal of
// any kind before a table (the line, the harness, a file to lay) is one line on stderr and exit 2.
if (import.meta.main) {
  const command = program();
  try {
    command.parse(process.argv);
    const [text, ...files] = command.args;
    process.exitCode = await run(text ?? "", files, command.opts());
  } catch (error) {
    if (error instanceof CommanderError) {
      process.exitCode = error.exitCode === 0 ? 0 : EXIT_USAGE;
    } else {
      write("stderr", `${LABEL}: ${oneLine(messageOf(error))}`);
      process.exitCode = EXIT_USAGE;
    }
  }
}
