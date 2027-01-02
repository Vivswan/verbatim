// The field tier's entry: a harness's own session files through `verify` (lay, from, to, derived, check) and, when
// an endpoint is given, through the real harness against a real provider: the written session resumed by the
// harness's own command with its permissions narrowed (plan mode where the harness has one, a read-only sandbox
// for codex), then the derived request posted to the provider's route with a one-reply budget. One table per file,
// counts and classes only; `--json` carries each failure's reason. The endpoint is a base URL, a key with the
// header it goes under, and extra headers on the command line, nothing read from the environment or a file; the
// key reaches the harness through its own knob for that header and never a line this script prints, and a line
// names the endpoint by its host at most.
//
// The wiring per harness is its own command for the turn with its permissions narrowed. The endpoint reaches the
// harness through the plug-in's launch env(), the one spelling of each harness's provider knobs, which the sandbox
// feeds the recorder through too; the base URL is the provider's in the harness dialect's own convention (where
// /v1/messages hangs for the Anthropic dialect, where /responses and /chat/completions hang for the OpenAI ones),
// as given, and each plug-in derives its harness's own knob from it; a gateway serving both conventions off one
// root takes that root for every harness. A field run passes env() no probe window, so the harness keeps its own
// compaction limits.

import { validateHeaderName, validateHeaderValue } from "node:http";
import { basename, join } from "node:path";
import { Command, CommanderError, Option } from "commander";
import { isString, trimEnd, uniq } from "es-toolkit";
import {
  parseHarnessRef,
  type Request,
  renderRequest,
  request,
  resolveHarness,
  type ToResult,
  type Verdict,
  type VerifyResult,
  verify,
} from "../src/api/entry/index.ts";
import {
  type BoundHarness,
  binaryFor,
  bindHarness,
  type Notice,
  saidOnce,
} from "../src/api/profile/harnesses.ts";
import {
  failedVerdict,
  type HomePair,
  skippedVerdict,
  stepCount,
} from "../src/api/session/verify.ts";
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
} from "../src/cli/session/verify.ts";
import { settingsPin } from "../src/harnesses/claude-code/launch/launch.ts";
import type { Harness } from "../src/harnesses/contract/harness/harness.ts";
import { callerUser, headerLines } from "../src/harnesses/contract/harness/launch.ts";
import { harnessNamed } from "../src/harnesses/contract/harness/registry.ts";
import type {
  Endpoint,
  Header,
  Placement,
  Roots,
} from "../src/harnesses/contract/records/records.ts";
import { sessionDocumentOf } from "../src/harnesses/contract/records/stream.ts";
import { pinnedModel } from "../src/harnesses/opencode/harness/provider.ts";
import { processZone } from "../src/profile/measure/slots.ts";
import { DIALECTS } from "../src/request/dialects.ts";
import {
  type Dialect,
  KEY_HEADERS,
  type KeyHeader,
  requestHeaders,
} from "../src/request/records.ts";
import { harnessEnvironment } from "../src/sandbox/process/environment.ts";
import {
  copySession,
  makeHome,
  runtimeRoot,
  sandboxPlacement,
} from "../src/sandbox/process/home.ts";
import {
  layoutOf,
  type NamedHomes,
  placementLayout,
  placementOf,
} from "../src/sandbox/process/placement.ts";
import { firstLine, lastLine, runCollected } from "../src/sandbox/process/util.ts";
import { messageOf } from "../src/shared/error.ts";
import { isPresent } from "../src/shared/fs.ts";
import { isJsonObject, ownValue } from "../src/shared/json.ts";
import { tempRoot } from "../src/shared/temp.ts";

const LABEL = "test_field";
const EXIT_OK = 0;
const EXIT_FAILED = 1;
const EXIT_USAGE = 2;
const RESUME_MS = 300_000;
const POST_MS = 60_000;
const FIELD_TEMP_PREFIX = "verbatim-field-";
const KEY_MASK = "<api-key>";
const URL_MASK = "<base-url>";
// The form the key goes in when --key-header says nothing: the bearer token, which every harness has a knob for.
const DEFAULT_KEY_HEADER: KeyHeader = "authorization";

// The headers the script sends by their owner, so a --header naming one is refused rather than folded in: the key's,
// and the two every derived request carries as the harness measured them.
const OWNED_HEADERS: Readonly<Record<string, string>> = {
  ...Object.fromEntries(
    KEY_HEADERS.map((name) => [name, "--api-key's (--key-header picks the header)"]),
  ),
  "content-type": "the request's",
  "anthropic-version": "the request's",
};

// One reply's worth of output: the Responses API's floor for max_output_tokens, enough under every dialect.
const MINIMUM_BUDGET = 16;

/** What one resume's command line needs: the binary, the model, the session's id and files, the turn. */
interface ResumeInput {
  readonly binary: string;
  readonly model: string;
  /** The provider entry the resume launches under, where the plug-in resolves one (VerifyResult.launchProvider). */
  readonly provider: string | undefined;
  readonly sessionId: string;
  readonly files: readonly string[];
  readonly turn: string;
}

/** One harness's field wiring: its own command for the turn with its permissions narrowed, given the plug-in's env() for a harness that pins it, and the variables a field run sets beside that env(). */
interface Wiring {
  /** The reason a turn cannot reach the harness on its command line, or nothing; settled before anything runs. */
  readonly turnRule?: (turn: string) => string | undefined;

  /** The harness's command for the turn. */
  argv(input: ResumeInput, env: Readonly<Record<string, string>>): string[];

  /** The variables a field run sets beside the plug-in's own, none for most harnesses. */
  readonly env?: Readonly<Record<string, string>>;
}

/** The two verdicts of the real-provider step. */
interface RealVerdicts {
  readonly resume: Verdict<"resume">;
  readonly shape: Verdict<"shape">;
}

/** One file's result with the lines verify and the real steps said while they ran (a binary fetched, a label resolved, a project configuration the harness drops), in order, each once. */
interface Noticed extends VerifyResult {
  readonly notices: readonly string[];
}

/** One file's record under `--json`: the five verdicts with the lines said, and the two real verdicts when an endpoint was given. */
type FileRecord = Noticed | (Noticed & { readonly real: RealVerdicts });

/** A refusal of the command line, before anything runs; the entry prints it and exits 2. */
class UsageRefusal extends Error {}

// The `<provider>/<model>` the opencode plug-in's env() pinned in the configuration file it names.
function pinnedSpelling(env: Readonly<Record<string, string>>): string {
  const file = env.OPENCODE_CONFIG;
  if (file === undefined) throw new Error("the opencode plug-in's env() names no OPENCODE_CONFIG");

  return pinnedModel(file).spelled;
}

const WIRINGS: Readonly<Record<string, Wiring>> = {
  "claude-code": {
    // The pin the fenced run takes, so the user's own settings files move neither the endpoint nor the key.
    argv: ({ binary, model, sessionId, turn }, env) => [
      binary,
      ...settingsPin(env),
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
  },
  codex: {
    // Named on the line: on resume codex restores the rollout's own model over a config.toml `model`.
    argv: ({ binary, model, sessionId, turn }) => [
      binary,
      "exec",
      "--json",
      "--skip-git-repo-check",
      "--sandbox",
      "read-only",
      "--model",
      model,
      "resume",
      sessionId,
      "--",
      turn,
    ],
  },
  opencode: {
    // The pin the plug-in's env() wrote into the configuration it names, `<provider>/<model>`, as its own resume
    // reads it.
    argv: ({ binary, sessionId, turn }, env) => [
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
      pinnedSpelling(env),
      "--",
      turn,
    ],
    // A field run resumes in the session's real cwd: a project opencode.json there is refused by `request` before
    // anything runs (the launch's own rule), so the real run reads what the derive reads and no variable keeps it out.
    env: {},
  },
  antigravity: {
    // Measured on 1.6.4: agy's -p is a bare flag and the prompt a positional it reads as a flag when it starts
    // with a dash (`-p --help` printed the usage, `-p -- -x` refused `-x` as undefined), so such a turn has no line.
    turnRule: (turn) =>
      turn.startsWith("-")
        ? "agy reads a turn starting with a dash as a flag; give antigravity a turn that starts otherwise"
        : undefined,
    argv: ({ binary, model, sessionId, turn }) => [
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
  },
  example: {
    argv: ({ binary, files, turn }) => [
      process.execPath,
      binary,
      `--session=${files[0] ?? ""}`,
      `--text=${turn}`,
    ],
  },
};

// What a harness appends to a base URL in `dialect`'s convention: `path` (the dialect's own, or a rendered request's)
// less the base the URL already carries.
function appendedRoute(dialect: Dialect, path: string = dialect.path): string {
  return path.slice(dialect.base.length);
}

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
  const forms = valuesIn(argv, "--base-url").flatMap((url) => [url, trimEnd(url, "/")]);

  return uniq(forms)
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

// One line per diagnostic whatever it quotes: commander echoes a rejected option argument as given, line breaks
// included, and a harness's stderr passes whole.
function oneLine(text: string): string {
  return `${text.trimEnd().replaceAll(/\s*(?:\r\n|\r|\n)\s*/g, " ")}\n`;
}

// The --header lines as given, in order; a line is judged by headersOf and never refused through commander, whose
// diagnostic would echo the whole argument, a key the line carried included.
function collectHeader(text: string, previous: readonly string[]): string[] {
  return [...previous, text];
}

// Each line as `Name: value`, held to what HTTP admits by node's own validators and off the script's own names. A
// refusal quotes nothing of a line until its name is an HTTP token, since a malformed line may carry a key
// anywhere ("Authorization Bearer <key>\nX: 1" makes the whole first line the name); after that it names the
// header at most, as node's value message does.
function headersOf(lines: readonly string[]): Header[] {
  return lines.map((text, index): Header => {
    const position = `--header line ${index + 1}`;
    const at = text.indexOf(":");
    if (at <= 0) usage(`${position}: a header is 'Name: value'`);

    const name = text.slice(0, at).trim();
    const value = text.slice(at + 1).trim();
    try {
      validateHeaderName(name);
    } catch {
      usage(`${position}: a header is 'Name: value', the name an HTTP token`);
    }
    try {
      validateHeaderValue(name, value);
    } catch (error) {
      usage(`${position} (${name}): ${messageOf(error)}`);
    }
    const owner = ownValue(OWNED_HEADERS, name.toLowerCase());
    if (typeof owner === "string") usage(`${name} is ${owner}, not a --header`);

    return [name, value];
  });
}

// The URL's shape, settled before anything runs: an absolute http or https URL carrying no credentials, no query,
// and no fragment, its path short of the route the harness appends; given back without its trailing slashes.
function baseUrlOf(baseUrl: string): string {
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
  const path = trimEnd(url.pathname, "/");
  // A base URL already ending in a route a harness appends would have the harness append its own after it.
  const routes = Object.values(DIALECTS).map((dialect) => appendedRoute(dialect));
  const route = routes.find((candidate) => path.endsWith(candidate));
  if (route !== undefined) {
    usage(
      `--base-url already ends in the provider route ${route}; the harness appends its own, so give the URL that route hangs from`,
    );
  }

  return trimEnd(baseUrl, "/");
}

// The pair rule, settled before anything runs: both flags or neither, and the flags that ride with them only with them.
function endpointOf(flags: Flags): Endpoint | undefined {
  const { baseUrl, apiKey } = flags;
  if (baseUrl === undefined && apiKey === undefined) {
    if (flags.header.length > 0) usage("--header goes with --base-url and --api-key");
    if (flags.keyHeader !== undefined) usage("--key-header goes with --base-url and --api-key");

    return undefined;
  }
  if (baseUrl === undefined || apiKey === undefined) {
    usage(
      "--base-url and --api-key go together: both for the real-provider step, neither without it",
    );
  }
  if (apiKey === "") usage("--api-key is empty");

  return {
    url: baseUrlOf(baseUrl),
    key: apiKey,
    keyHeader: flags.keyHeader ?? DEFAULT_KEY_HEADER,
    headers: headersOf(flags.header),
  };
}

// A form the plug-in spells no knob for is refused before anything is laid or a binary looked for, so the harness
// never sends one form while the post sends another.
function keyHeaderRefusal(plugin: Harness, endpoint: Endpoint): string | undefined {
  const spelled = plugin.launch.keyHeaders;
  if (spelled.includes(endpoint.keyHeader)) return undefined;

  return `the ${plugin.name} plug-in sends the key as ${spelled.join(" or ")} alone; --key-header ${endpoint.keyHeader} cannot be sent`;
}

// The harness starts from what a fenced run's harness starts from (sandbox/process/inside.ts): this machine's PATH
// and SHELL, the caller's account and zone, the scratch user home, the step's own temp directory, a fixed locale and
// terminal, then the variables given. Nothing else of this process reaches it: an exported knob of the same harness
// (a database path, a base URL) would steer the run off the scratch placement. The derive substitutes a
// configuration's tokens under the same composition, so the resume's launch reads what the derive read. The account
// and the zone are read once per step, as the fence's outer process reads them once per run, so the launch's start
// and the spawn agree by construction.
function environmentUnder(
  placement: Roots,
  tempDir: string,
): (own: Readonly<Record<string, string>>) => Record<string, string> {
  const { userHome } = placement;
  const paths = { userHome, configDir: join(userHome, ".config"), tempDir };
  const zone = processZone();
  const user = callerUser();

  return (own) => harnessEnvironment(process.env, paths, own, zone, user);
}

// The steps a session has, none when the store holds no such session.
function stepsHeld(plugin: Harness, home: string, sessionId: string): Promise<number> {
  return plugin.session
    .read(home, sessionId)
    .then(async (held) => (held === undefined ? 0 : stepCount(await sessionDocumentOf(held))));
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
  const kinds = [error?.type, error?.code].filter(isString);

  return kinds.join(": ");
}

// The caller's homes a resume runs over, as the flags name them: the harness home, the user home, or both; none
// where neither is named.
function namedHomes(flags: Flags): NamedHomes | undefined {
  const { home, userHome } = flags;
  if (home !== undefined) return { home, ...(userHome === undefined ? {} : { userHome }) };

  return userHome === undefined ? undefined : { userHome };
}

/** The resume's placement, and the session's files where the resume reads them: `to`'s own under the laid target, or their copies under the scratch harness home. */
interface PreparedResume extends AsyncDisposable {
  readonly placement: Placement;
  readonly files: readonly string[];
}

// The resume over the laid target's homes, `to`'s own (`owned`), the session's files where `to` wrote them.
async function ownedResume(
  plugin: Harness,
  target: HomePair,
  written: ToResult,
  claim: string,
): Promise<PreparedResume> {
  const placement = await placementOf(plugin, {
    kind: "owned",
    claim,
    home: target.home,
    userHome: target.userHome,
  });

  return {
    placement,
    files: written.paths,
    [Symbol.asyncDispose]: () => placement[Symbol.asyncDispose](),
  };
}

// The resume where the caller names a home: scratch homes laid from the caller's as a live run lays them
// (`placementOf` over the caller's homes, `placementLayout`, `makeHome`, the claim bound as the tree since the
// resume lays none), so the launch's pin and the harness's own writes land in the copies and the caller's files
// stay as they were; the session `to` wrote under the laid target's harness home moves under the scratch one
// (`copySession`), where the harness resumes it and the reply is read back.
async function laidResume(
  plugin: Harness,
  homes: NamedHomes,
  written: ToResult,
  from: string,
  claim: string,
): Promise<PreparedResume> {
  await using stack = new AsyncDisposableStack();
  const source = stack.use(await placementOf(plugin, { kind: "named", claim, ...homes }));
  const files = await placementLayout(plugin, source);
  const { homeUnder } = plugin.launch;
  const sandbox = stack.use(
    await makeHome(layoutOf(source, homeUnder), homeUnder, {
      kind: "bound",
      tree: source.tree,
      claim: source.workspace,
      files,
    }),
  );
  const placement = sandboxPlacement(sandbox.paths);
  const copies = await copySession(
    plugin.session.files(from, written.sessionId),
    from,
    placement.home,
  );

  const kept = stack.move();

  return { placement, files: copies, [Symbol.asyncDispose]: () => kept.disposeAsync() };
}

// The resume's placement, resolved as every operation resolves one (`placementOf`), the claim the session's cwd as
// `to` claimed it and the tree that cwd itself, since the resume lays no tree: where the caller names no home, the
// laid target's homes (`ownedResume`); where the caller names one, scratch homes laid from the caller's
// (`laidResume`). The resume runs at the session's cwd, where the real harness would load a project configuration
// over the pin while the derive reads none: refused before the launch, as `request` refuses it where it prepares
// its placement (the plug-in's `placementNotices`, which throws for an overriding file and says a dropped one).
async function preparedResume(
  plugin: Harness,
  flags: Flags,
  result: VerifyResult,
  written: ToResult,
  notice: Notice,
): Promise<PreparedResume> {
  await using stack = new AsyncDisposableStack();
  const homes = namedHomes(flags);
  const { target } = result.layout;
  const claim = written.workspace.path;
  const prepared = stack.use(
    homes === undefined
      ? await ownedResume(plugin, target, written, claim)
      : await laidResume(plugin, homes, written, target.home, claim),
  );
  for (const line of plugin.placementNotices?.(prepared.placement) ?? []) notice(line);

  const kept = stack.move();

  return { ...prepared, [Symbol.asyncDispose]: () => kept.disposeAsync() };
}

// The harness's own turn on the written session; a reply is a step the store's reader gives back after the turn
// that it did not before, which exit 0 alone does not prove.
async function resumeVerdict(
  plugin: Harness,
  wiring: Wiring,
  endpoint: Endpoint,
  placement: Roots,
  input: ResumeInput,
): Promise<Verdict<"resume">> {
  const { home } = placement;
  if (!isPresent(placement.workspace)) {
    // Honest, and named as its own class: the tester's runner resumes such a session elsewhere.
    return {
      step: "resume",
      outcome: "failed",
      class: "cwd absent",
      detail: "the session claims a cwd that is not on this machine",
      dropped: [],
    };
  }

  const before = await stepsHeld(plugin, home, input.sessionId);
  // No probe window: the harness keeps its own limits, so the turn runs as the user's own would. Its scratch and
  // socket go under a temp root and a runtime root of the step's own, gone when the step ends.
  await using temp = tempRoot(FIELD_TEMP_PREFIX);
  using runtime = runtimeRoot();
  const environment = environmentUnder(placement, temp.path);
  const env = await plugin.launch.env({
    ...placement,
    endpoint,
    window: undefined,
    tempDir: temp.path,
    runtimeDir: runtime.path,
    environment: environment({}),
    model: input.model,
    ...(input.provider === undefined ? {} : { provider: input.provider }),
    sessionId: input.sessionId,
  });
  const run = await runCollected(wiring.argv(input, env), {
    cwd: placement.workspace,
    env: environment({ ...env, ...wiring.env }),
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
// the harness would post it, under its own path, query, and headers, with the key under the header the harness
// sends it under; the verdict is the status and, failed, the provider's error class.
async function shapeVerdict(endpoint: Endpoint, made: Request): Promise<Verdict<"shape">> {
  // The request's own dialect, the one its provider entry's package speaks.
  const dialect = made.dialect;
  const rendered = renderRequest({
    request: { ...made, params: { ...made.params, max_tokens: budgetOf(made) } },
    dialect,
  });
  // The request's own headers as the derive filled them, a user's line over one of the same name, the key last
  // (`requestHeaders`); the route is the rendered path less the part the dialect's base already carries.
  const headers = requestHeaders(rendered, endpoint, headerLines(endpoint));
  const query = rendered.query === "" ? "" : `?${rendered.query}`;
  const route = appendedRoute(DIALECTS[dialect], rendered.path);

  let response: Response;
  try {
    response = await fetch(`${endpoint.url}${route}${query}`, {
      method: "POST",
      headers,
      body: JSON.stringify(rendered.body),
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
// What the resume's fetch and the shape's request say goes to `notice`.
async function realVerdicts(
  harness: BoundHarness,
  endpoint: Endpoint,
  flags: Flags,
  result: VerifyResult,
  notice: Notice,
): Promise<RealVerdicts> {
  const { plugin } = harness;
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
  // The harness resumes under the string the request ran under: the id a label resolved to, never the label.
  const model = result.launchModel;
  if (model === undefined) {
    // No string for the harness to run under: none named, or a label no one id stands for; the derive, which needs
    // one too, has its own row for the shape to wait on.
    const unnamed = new Error(
      result.model === undefined
        ? "the trajectory names no model; pass --model"
        : `${result.model} resolves to no one id; pass --model with the id`,
    );
    const shape =
      result.steps.derived.outcome === "ok"
        ? failedVerdict("shape", unnamed)
        : skippedVerdict("shape", "derived");

    return { resume: failedVerdict("resume", unnamed), shape };
  }

  // A provider resolution the derive refused under the override launches nothing (VerifyResult.launchRefusal): the
  // harness would run under its default entry, where the derived step refused.
  if (result.launchRefusal !== undefined) {
    const refusal = Object.assign(new Error(result.launchRefusal.message), {
      name: result.launchRefusal.name,
    });

    return {
      resume: failedVerdict("resume", refusal),
      shape: skippedVerdict("shape", "derived"),
    };
  }

  let resume: Verdict<"resume">;
  try {
    const binary = await binaryFor(harness, notice);
    await using prepared = await preparedResume(plugin, flags, result, written, notice);
    resume = await resumeVerdict(plugin, wiring, endpoint, prepared.placement, {
      binary: binary.path,
      model,
      provider: result.launchProvider,
      sessionId: written.sessionId,
      files: prepared.files,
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
    // The shape's request runs under the model as the caller gave it, as `request` would; the launch model is the
    // resume's alone.
    const derived = await request({
      harness: harness.resolved,
      atif: result.layout.atif,
      turn: { type: "user", text: flags.turn },
      model: flags.model,
      home: flags.home,
      userHome: flags.userHome,
      workspace: flags.workspace,
      dropUnsupported: flags.dropUnsupported === true,
      fence: flags.fence,
      live: false,
      notice,
    });
    shape = await shapeVerdict(endpoint, derived.request);
  } catch (error) {
    shape = failedVerdict("shape", error);
  }

  return { resume, shape };
}

async function run(text: string, files: readonly string[], flags: Flags): Promise<number> {
  const endpoint = endpointOf(flags);
  const broken = fileRuleBroken(files, flags);
  if (broken !== undefined) usage(broken);

  const ref = parseHarnessRef(text);
  if (endpoint !== undefined) {
    const refusal = keyHeaderRefusal(harnessNamed(ref.name), endpoint);
    if (refusal !== undefined) usage(refusal);
  }

  const harness = await resolveHarness({ harness: ref });
  const bound = bindHarness(harness);
  const refused =
    endpoint === undefined ? undefined : WIRINGS[bound.plugin.name]?.turnRule?.(flags.turn);
  if (refused !== undefined) usage(refused);
  await using scratch = tempRoot(FIELD_TEMP_PREFIX);
  const records: FileRecord[] = [];
  let failed = false;
  for (const [index, file] of files.entries()) {
    // What verify and the real steps say while they run goes out as it is said, so a fetch or a dropped project
    // configuration is read beside the step it concerns, and into the record, where the ledger reads it; each line
    // once per file, since the resume fetches and the shape's request prepares the placement as verify's steps did.
    const notices: string[] = [];
    const notice = saidOnce((line) => {
      notices.push(line);
      write("stderr", `${LABEL}: ${line}\n`);
    });
    const result = await verify({
      harness,
      file,
      id: flags.id,
      turn: flags.turn,
      model: flags.model,
      home: flags.home,
      userHome: flags.userHome,
      workspace: flags.workspace,
      dropUnsupported: flags.dropUnsupported === true,
      outDir: join(scratch.path, `${index + 1}-${basename(file)}`),
      fence: flags.fence,
      notice,
    });
    for (const line of reportLines(LABEL, "dropped", droppedOf(result)))
      write("stderr", `${line}\n`);

    const rows: VerdictRow[] = rowsOf(result);
    let record: FileRecord = { ...result, notices };
    if (endpoint !== undefined) {
      const real = await realVerdicts(bound, endpoint, flags, result, notice);
      rows.push(rowOf(real.resume), rowOf(real.shape));
      record = { ...record, real };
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
    .option(
      "--base-url <url>",
      "the provider's base URL as the harness's dialect takes it, as given: where /v1/messages hangs (Anthropic), where /responses and /chat/completions hang (OpenAI); each harness appends its route",
    )
    .option("--api-key <key>", "the provider's key, a value; it appears in no line printed")
    .addOption(
      new Option(
        "--key-header <name>",
        "the header the key goes under, as the harness sends it: x-api-key, or authorization as 'Bearer <key>' (the default)",
      ).choices(KEY_HEADERS),
    )
    .option(
      "--header <line>",
      "an extra request header as 'Name: value'; repeatable",
      collectHeader,
      [] as string[],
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
