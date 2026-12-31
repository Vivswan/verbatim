// The model strings a pinned harness's own catalog names, one per line with the catalog's mark beside it: what
// tests/e2e/release/pins.json lists under its families, read from the harness's catalog at the pin and never from
// an endpoint. The rules are tests/helpers/repo/catalog.ts's; this file does the reading around them: the binary at
// the pin (the installed one, else the cache's fetched one, as a profile build finds it; the fetched one too where
// the installed one is a launcher script spelling no id), one offline turn of the binary per candidate against a
// dead loopback endpoint, each in a sandbox home of its own under the allowlisted environment a fenced run gets and
// the launcher's own pinned settings, so a user's configuration reads nothing into the catalog; opencode's list is
// read from the pins file itself. What a rule left out goes to stderr with the catalog's own word for why, so a
// rerun shows the whole catalog. `--check` prints nothing of the list and exits 1 where the catalog and the pins'
// strings differ: the release gate's latest run holds a pin bump on it.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { differenceWith, memoize, omit } from "es-toolkit";
import { turnArgs } from "../src/harnesses/claude-code/launch/launch.ts";
import type { Harness } from "../src/harnesses/contract/harness/harness.ts";
import { type Binary, parseHarnessRef } from "../src/harnesses/contract/records/records.ts";
import { wireOf } from "../src/harnesses/opencode/harness/records.ts";
import { processZone } from "../src/profile/measure/slots.ts";
import { cachedBinary } from "../src/profile/store/binaries.ts";
import { cacheRoot } from "../src/profile/store/records.ts";
import { makeHome, type SandboxHome, sandboxPlacement } from "../src/sandbox/process/home.ts";
import { harnessEnvironment, recorderEndpoint } from "../src/sandbox/process/inside.ts";
import { runCollected } from "../src/sandbox/process/util.ts";
import { messageOf } from "../src/shared/error.ts";
import {
  agyLabelCandidates,
  agyListing,
  agyStrings,
  type CatalogReading,
  type ClaudeRun,
  catalogDifference,
  claudeCandidates,
  claudeStrings,
  codexCatalogOf,
  codexStrings,
  OPENCODE_SOURCES,
  opencodeStrings,
} from "../tests/helpers/repo/catalog.ts";
import { type Pin, pinnedHarness, pinnedModels, pinsOf } from "../tests/helpers/repo/pins.ts";
import { REPO_ROOT } from "./bundle_entries.ts";

const USAGE = "usage: bun run pins:catalog <harness>[@<version>] [--check] [--pins <file>]";
const OPTIONS = { check: { type: "boolean" }, pins: { type: "string" } } as const;
const PINS_FILE = join(REPO_ROOT, "tests", "e2e", "release", "pins.json");
// The reference grammar's word for the newest release, settled through the plug-in before any fetch.
const LATEST = "latest";
// The runs below ask a binary about a string and never for a reply: nothing listens here.
const DEAD_ENDPOINT = "http://127.0.0.1:9";
// Claude Code is asked to make no retry, and bounded in case it retries anyway; the turn's text is any.
const CLAUDE_ENV = { CLAUDE_CODE_MAX_RETRIES: "0" };
const CLAUDE_RUN_MS = 20000;
const CLAUDE_TEXT = "hi";
const MODEL_FLAG = "--model";
const OUTPUT_FORMAT_FLAG = "--output-format";
const PROMPT_SEPARATOR = "--";
// agy's gateway list, which the launcher's environment names and the defaults listing goes without.
const AGY_MODELS_VARIABLE = "AGY_LLM_GATEWAY_MODELS";
const AGY_MODELS_ARGS = ["models"];
const AGY_RUN_MS = 60000;
const AGY_MADE_UP = "verbatim-made-up-model";
// codex prints its bundled catalog on this command, no refresh, no account.
const CODEX_CATALOG_ARGS = ["debug", "models", "--bundled"];
const CODEX_RUN_MS = 20000;

/** How one harness's catalog is read: the plug-in, every pin, and the binary on demand, installed or fetched. */
interface Reading {
  readonly plugin: Harness;
  readonly pins: readonly Pin[];
  installed(): Promise<Binary | undefined>;
  fetched(): Promise<Binary>;
}

type Reader = (reading: Reading) => Promise<CatalogReading>;

function fail(message: string): never {
  process.stderr.write(`pins_catalog: ${message}\n`);
  process.exit(1);
}

function notice(line: string): void {
  process.stderr.write(`pins_catalog: ${line}\n`);
}

// The installed binary when it reports the version asked for; an installed binary that reports no version is none,
// since the version is fetched either way, as a profile build reads it.
async function installedAt(plugin: Harness, version: string): Promise<Binary | undefined> {
  let installed: Binary | undefined;
  try {
    installed = await plugin.launch.binary();
  } catch {
    installed = undefined;
  }

  return installed?.version === version ? installed : undefined;
}

// A sandbox home in the plug-in's own default layout, laid empty, gone when disposed.
function openHome(plugin: Harness): Promise<SandboxHome> {
  return makeHome("default", plugin.launch.homeUnder, () => []);
}

// The environment a fenced run gives the harness in `home`: the plug-in's own variables pointed at the dead
// endpoint, over the allowlist, so nothing of this process's configuration but PATH, SHELL and the temp directory
// reaches the binary.
async function launchEnv(
  plugin: Harness,
  home: SandboxHome,
  model: string,
  sessionId: string,
): Promise<Record<string, string>> {
  // The dead endpoint in the model's dialect; no window, as a run against a real provider: the reading is no probe.
  const own = await plugin.launch.env({
    ...sandboxPlacement(home.paths),
    endpoint: recorderEndpoint(DEAD_ENDPOINT, plugin.dialect(model)),
    window: undefined,
    model,
    sessionId,
    tempDir: home.paths.tempDir,
    runtimeDir: home.paths.runtimeDir,
  });

  return harnessEnvironment(process.env, home.paths, own, processZone());
}

// The candidates a binary's text spells, with the binary: the installed one's where it spells any, else the fetched
// platform package's, since a vendor's launcher script reports the version and carries no catalog; none in either
// is a refusal, never an empty catalog.
async function spelledBy(
  reading: Reading,
  spell: (text: string) => string[],
): Promise<{ readonly binary: Binary; readonly candidates: string[] }> {
  const installed = await reading.installed();
  const own = installed === undefined ? [] : spell(readFileSync(installed.path).toString("latin1"));
  if (installed !== undefined && own.length > 0) return { binary: installed, candidates: own };

  const fetched = await reading.fetched();
  const candidates = spell(readFileSync(fetched.path).toString("latin1"));
  if (candidates.length === 0) {
    throw new Error(`${fetched.path} spells no model id; it is not the harness's native binary`);
  }

  return { binary: fetched, candidates };
}

// codex prints its bundled catalog itself, so the installed binary runs as it is (a launcher script included), else
// the cache's fetched one.
async function readCodex(reading: Reading): Promise<CatalogReading> {
  const binary = (await reading.installed()) ?? (await reading.fetched());
  await using home = await openHome(reading.plugin);
  const environment = harnessEnvironment(process.env, home.paths, {}, processZone());
  const run = await runCollected([binary.path, ...CODEX_CATALOG_ARGS], {
    cwd: home.paths.workspace,
    env: environment,
    timeout: CODEX_RUN_MS,
  });
  if (run.code !== 0) {
    throw new Error(
      `${binary.path} ${CODEX_CATALOG_ARGS.join(" ")} exited ${run.code}: ${run.stderr.trim()}`,
    );
  }

  return codexStrings(codexCatalogOf(run.stdout));
}

// The union of the source harnesses' strings, newest first (the rule's order, not the pins file's family order),
// under the plug-in's own wire rule.
async function readOpencode(reading: Reading): Promise<CatalogReading> {
  const sources = reading.pins.filter((pin) => OPENCODE_SOURCES.includes(pin.plugin.name));
  const missing = differenceWith(
    OPENCODE_SOURCES,
    sources,
    (name, pin) => name === pin.plugin.name,
  );
  if (missing.length > 0) {
    throw new Error(
      `the pins name no ${missing.join(", ")}; opencode's list is the union of ${OPENCODE_SOURCES.join(", ")}`,
    );
  }

  return opencodeStrings(sources.flatMap(pinnedModels), (model) => wireOf(model).provider);
}

// The launcher's turn arguments with the JSON output format gone, so the binary prints its start-up lines as text,
// and the id given as the turn's `--model` before the prompt, since the binary warns of a retired or remapped pick
// given that way alone.
function textTurn(args: readonly string[], model: string): string[] {
  const format = args.indexOf(OUTPUT_FORMAT_FLAG);
  const text = format < 0 ? [...args] : args.toSpliced(format, 2);
  const prompt = text.indexOf(PROMPT_SEPARATOR);
  if (prompt < 0) throw new Error("the launcher's turn arguments carry no prompt separator");

  return text.toSpliced(prompt, 0, MODEL_FLAG, model);
}

// One offline turn per candidate in a home of its own, through the launcher's own turn arguments (its `--settings`
// pins the fence's variables above the user's and the project's settings files; a managed file outranks it, and the
// launcher refuses one naming a connection): the binary says at start what it makes of the id, then fails on the
// dead endpoint, which the rule reads as the run's evidence.
async function readClaude(reading: Reading): Promise<CatalogReading> {
  const { binary, candidates } = await spelledBy(reading, claudeCandidates);
  const runs: ClaudeRun[] = [];
  for (const model of candidates) {
    await using home = await openHome(reading.plugin);
    const sessionId = randomUUID();
    const env = { ...(await launchEnv(reading.plugin, home, model, sessionId)), ...CLAUDE_ENV };
    const turn = { home: home.paths.home, workspace: home.paths.workspace, sessionId };
    const args = textTurn(await turnArgs({ ...turn, text: CLAUDE_TEXT }, env), model);
    const { code, stdout, stderr } = await runCollected([binary.path, ...args], {
      cwd: home.paths.tree,
      env,
      timeout: CLAUDE_RUN_MS,
    });
    runs.push({ model, code, output: `${stderr}\n${stdout}` });
  }

  return claudeStrings(runs);
}

// `agy models` under the launcher's gateway environment, twice: under the candidates, and with no gateway list. A
// listing that failed or printed no model is no reading.
async function readAgy(reading: Reading): Promise<CatalogReading> {
  const { binary, candidates } = await spelledBy(reading, agyLabelCandidates);
  await using home = await openHome(reading.plugin);
  const base = await launchEnv(reading.plugin, home, AGY_MADE_UP, randomUUID());
  const listing = async (models: string | undefined) => {
    const env =
      models === undefined
        ? omit(base, [AGY_MODELS_VARIABLE])
        : { ...base, [AGY_MODELS_VARIABLE]: models };
    const { code, stdout, stderr } = await runCollected([binary.path, ...AGY_MODELS_ARGS], {
      cwd: home.paths.tree,
      env,
      timeout: AGY_RUN_MS,
    });
    const lines = agyListing(stdout);
    if (code !== 0 || lines.length === 0) {
      throw new Error(
        `agy models under ${models ?? "no gateway list"} exited ${code} with ${lines.length} model lines: ${stderr.trim()}`,
      );
    }

    return lines;
  };

  return agyStrings({
    candidates,
    named: await listing(candidates.join(",")),
    defaults: await listing(undefined),
  });
}

const READERS: Readonly<Record<string, Reader>> = {
  codex: readCodex,
  opencode: readOpencode,
  "claude-code": readClaude,
  antigravity: readAgy,
};

// The catalog against the pins' strings, as sets, each side less the other.
function checked(ref: string, pin: Pin, read: CatalogReading): void {
  const difference = catalogDifference(
    pinnedModels(pin),
    read.listed.map((entry) => entry.model),
  );
  if (difference.missing.length > 0 || difference.extra.length > 0) {
    fail(
      `the catalog of ${ref} differs from the pins' strings: pinned and not in the catalog: ${difference.missing.join(", ") || "none"}; in the catalog and not pinned: ${difference.extra.join(", ") || "none"}`,
    );
  }

  notice(`the catalog of ${ref} lists the pins' ${read.listed.length} strings`);
}

// The version a reference means: the one asked, else the pin's; `latest` from either settled through the plug-in,
// so the fetch is asked for a version.
async function versionOf(plugin: Harness, pin: Pin, asked: string | undefined): Promise<string> {
  const version = asked ?? pin.version;

  return version === LATEST ? plugin.launch.latest() : version;
}

let parsed: ReturnType<typeof parseArgs<{ options: typeof OPTIONS; allowPositionals: true }>>;
try {
  parsed = parseArgs({ options: OPTIONS, allowPositionals: true });
} catch (error) {
  fail(`${messageOf(error)}\n${USAGE}`);
}

const [ref, ...extra] = parsed.positionals;
if (ref === undefined || extra.length > 0) fail(USAGE);

let wanted: ReturnType<typeof parseHarnessRef>;
try {
  wanted = parseHarnessRef(ref);
} catch (error) {
  fail(messageOf(error));
}

const pinsFile = parsed.values.pins === undefined ? PINS_FILE : resolve(parsed.values.pins);
let pins: Pin[];
try {
  pins = pinsOf(readFileSync(pinsFile, "utf8"));
} catch (error) {
  fail(`${pinsFile}: ${messageOf(error)}`);
}

let pin: Pin;
try {
  pin = pinnedHarness(pins, wanted.name, pinsFile);
} catch (error) {
  fail(messageOf(error));
}

const reader = READERS[wanted.name];
if (reader === undefined) {
  // A plug-in that gates no string beyond the probe name needs no reader; one that does without one is a defect.
  if (pinnedModels(pin).length > 0) {
    fail(`no catalog reader for ${wanted.name}; one of ${Object.keys(READERS).join(", ")}`);
  }
  notice(`${wanted.name} gates no string beyond the probe name and has no catalog reader`);
  process.exit(0);
}

// The version is settled when a reader asks for a binary, once: a reader of the pins alone asks no registry.
const version = memoize(() => versionOf(pin.plugin, pin, wanted.version));
const reading: Reading = {
  plugin: pin.plugin,
  pins,
  installed: async () => installedAt(pin.plugin, await version()),
  fetched: async () => cachedBinary(pin.plugin, await version(), cacheRoot(process.env), notice),
};
let read: CatalogReading;
try {
  read = await reader(reading);
} catch (error) {
  fail(messageOf(error));
}
for (const entry of read.leftOut) notice(`left out ${entry.model}: ${entry.mark}`);
if (parsed.values.check === true) checked(ref, pin, read);
else process.stdout.write(read.listed.map((entry) => `${entry.model}\t${entry.mark}\n`).join(""));
