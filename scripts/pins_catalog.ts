// The model strings a pinned harness's own catalog names, one per line with the catalog's mark beside it: what
// tests/e2e/release/pins.json lists under its families, read from the harness's catalog at the pin and never from
// an endpoint. The rules are tests/helpers/repo/catalog.ts's; this file does the reading around them: the binary at
// the pin as a profile build finds it (the installed one at that version, else the cache's fetched one; the lookup's
// `--version` run is the host-side one CONTRIBUTING documents), its catalog commands run inside the fence (`--fence`,
// as `profile build` takes it) in a sandbox of its own, where the control proves no network is reachable before a
// command starts and the launcher's own pinned settings keep a user's configuration out of the catalog: one offline
// turn per candidate against a dead loopback endpoint for Claude Code, `agy models` twice,
// `codex debug models --bundled` once; opencode's list is read from the pins file itself. What a rule left out goes
// to stderr with the catalog's own word for why, so a rerun shows the whole catalog. `--check` prints nothing of the
// list and exits 1 where the catalog and the pins' families differ in strings, order or route: the release gate's
// latest run holds a pin bump on it.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createCommand } from "commander";
import { differenceWith, omit, once } from "es-toolkit";
import { fenceOption, refuseFlagValues } from "../src/cli/app/util.ts";
import { LABELED_MODELS } from "../src/harnesses/antigravity/harness/records.ts";
import { turnArgs } from "../src/harnesses/claude-code/launch/launch.ts";
import type { Harness } from "../src/harnesses/contract/harness/harness.ts";
import { type Binary, parseHarnessRef } from "../src/harnesses/contract/records/records.ts";
import { wireOf } from "../src/harnesses/opencode/harness/records.ts";
import { fetchForFence } from "../src/profile/build/build.ts";
import { resolvedBinary } from "../src/profile/build/profiles.ts";
import { cachedBinary } from "../src/profile/store/binaries.ts";
import { cacheRoot } from "../src/profile/store/records.ts";
import { pickFence } from "../src/sandbox/fence/select/pick.ts";
import { recorderEndpoint } from "../src/sandbox/process/environment.ts";
import { sandboxPlacement } from "../src/sandbox/process/home.ts";
import { openPickedSandbox, type Sandbox } from "../src/sandbox/process/run.ts";
import { messageOf } from "../src/shared/error.ts";
import {
  AGY_DEFAULT,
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
  firstSpelling,
  labelDrift,
  OPENCODE_SOURCES,
  opencodeStrings,
} from "../tests/helpers/repo/catalog.ts";
import { type Pin, pinnedHarness, pinnedModels, pinsOf } from "../tests/helpers/repo/pins.ts";
import { REPO_ROOT } from "./bundle_entries.ts";

const PINS_FILE = join(REPO_ROOT, "tests", "e2e", "release", "pins.json");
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
// codex prints its bundled catalog on this command, no refresh, no account.
const CODEX_CATALOG_ARGS = ["debug", "models", "--bundled"];
const CODEX_RUN_MS = 20000;
// The model a sandbox is opened under where the command asks for none; it enters no variable the command reads.
const MADE_UP_MODEL = "verbatim-made-up-model";

/** How one harness's catalog is read: the plug-in, every pin, the binaries on demand, and a fenced sandbox of the plug-in's around one of them. */
interface Reading {
  readonly plugin: Harness;
  readonly pins: readonly Pin[];
  /** The installed binary reporting the version, if any. */
  installed(): Promise<Binary | undefined>;
  /** The cache's fetched binary at the version, the platform package's native executable. */
  fetched(): Promise<Binary>;
  /** A fresh sandbox under the picked fence around `binary`, disposed by the caller; `model` reaches a command only through the plug-in's variables a reader builds (`launcherVariables`), so a reader building none opens under the made-up one. */
  sandbox(binary: Binary, model: string): Promise<Sandbox>;
}

/** A reader, and whether its catalog's marks are routes, one per family. */
interface Reader {
  readonly read: (reading: Reading) => Promise<CatalogReading>;
  readonly routed: boolean;
}

function fail(message: string): never {
  process.stderr.write(`pins_catalog: ${message}\n`);
  process.exit(1);
}

function notice(line: string): void {
  process.stderr.write(`pins_catalog: ${line}\n`);
}

// The plug-in's own variables for a run in `sandbox`: pointed at the dead endpoint in the model's dialect, no
// window, as a run against a real provider; the command program lays them over the sandbox's environment inside
// the fence, so nothing of this process's configuration but PATH and SHELL reaches the binary.
function launcherVariables(
  plugin: Harness,
  sandbox: Sandbox,
  model: string,
  sessionId: string,
): Promise<Record<string, string>> {
  return plugin.launch.env({
    ...sandboxPlacement(sandbox),
    endpoint: recorderEndpoint(DEAD_ENDPOINT, plugin.dialect(model)),
    window: undefined,
    model,
    sessionId,
    tempDir: sandbox.tempDir,
    runtimeDir: sandbox.runtimeDir,
  });
}

// The binary's text as the spelling rules read it.
function textOf(binary: Binary): string {
  return readFileSync(binary.path).toString("latin1");
}

// The candidates a binary's text spells, with the binary that spelled them: the installed one where it spells any,
// else the fetched platform package, fetched and read only then.
async function spelledBy(
  reading: Reading,
  spell: (text: string) => string[],
): Promise<{ readonly binary: Binary; readonly candidates: string[] }> {
  const installed = await reading.installed();
  const sources = [
    ...(installed === undefined
      ? []
      : [
          {
            name: installed.path,
            binary: async () => installed,
            read: async () => textOf(installed),
          },
        ]),
    {
      name: "the fetched package",
      binary: reading.fetched,
      read: async () => textOf(await reading.fetched()),
    },
  ];
  const { source, candidates } = await firstSpelling(spell, sources);

  return { binary: await source.binary(), candidates };
}

// codex loads its bundled catalog itself, under no variables of the plug-in's: the launcher's would be the two homes
// (HOME and CODEX_HOME, which under the default layout is the `.codex` codex finds under the sandbox's HOME anyway)
// and a credential variable for the endpoint its config.toml names, which this command never calls.
async function readCodex(reading: Reading): Promise<CatalogReading> {
  const binary = (await reading.installed()) ?? (await reading.fetched());
  await using sandbox = await reading.sandbox(binary, MADE_UP_MODEL);
  const run = await sandbox.command({ args: CODEX_CATALOG_ARGS, own: {}, timeout: CODEX_RUN_MS });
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

// One offline turn per candidate in a sandbox of its own, through the launcher's own turn arguments (its
// `--settings` pins the fence's variables above the user's and the project's settings files; a managed file outranks
// it, and the launcher refuses one naming a connection): the binary says at start what it makes of the id, then
// fails on the dead endpoint, which the rule reads as the run's evidence.
async function readClaude(reading: Reading): Promise<CatalogReading> {
  const { binary, candidates } = await spelledBy(reading, claudeCandidates);
  const runs: ClaudeRun[] = [];
  for (const model of candidates) {
    await using sandbox = await reading.sandbox(binary, model);
    const sessionId = randomUUID();
    const own = {
      ...(await launcherVariables(reading.plugin, sandbox, model, sessionId)),
      ...CLAUDE_ENV,
    };
    const turn = { home: sandbox.home, workspace: sandbox.workspace, sessionId, text: CLAUDE_TEXT };
    const args = textTurn(await turnArgs(turn, own), model);
    const { code, stdout, stderr } = await sandbox.command({ args, own, timeout: CLAUDE_RUN_MS });
    runs.push({ model, code, output: `${stderr}\n${stdout}` });
  }

  return claudeStrings(runs);
}

// `agy models` under the launcher's gateway variables, twice: under the candidates, and with no gateway list. A
// listing that failed or printed no model is no reading.
async function readAgy(reading: Reading): Promise<CatalogReading> {
  const { binary, candidates } = await spelledBy(reading, agyLabelCandidates);
  await using sandbox = await reading.sandbox(binary, MADE_UP_MODEL);
  const base = await launcherVariables(reading.plugin, sandbox, MADE_UP_MODEL, randomUUID());
  const listing = async (models: string | undefined) => {
    const own =
      models === undefined
        ? omit(base, [AGY_MODELS_VARIABLE])
        : { ...base, [AGY_MODELS_VARIABLE]: models };
    const { code, stdout, stderr } = await sandbox.command({
      args: AGY_MODELS_ARGS,
      own,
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

  const read = agyStrings({
    candidates,
    named: await listing(candidates.join(",")),
    defaults: await listing(undefined),
  });
  // The plug-in's label table is the derive's input and the catalog its oracle: a row the catalog contradicts is
  // refused by name, so a label that moved under an unchanged id never passes.
  const drift = labelDrift(LABELED_MODELS, read.listed);
  if (drift.length > 0) {
    const rows = drift.map((row) => {
      const printed = row.catalog === AGY_DEFAULT ? "unlabeled" : `"${row.catalog}"`;

      return `${row.id} is ${printed} to agy and "${row.table}" in the table`;
    });
    throw new Error(`the plug-in's label table disagrees with agy's catalog: ${rows.join("; ")}`);
  }

  return read;
}

const READERS: Readonly<Record<string, Reader>> = {
  codex: { read: readCodex, routed: true },
  opencode: { read: readOpencode, routed: true },
  "claude-code": { read: readClaude, routed: false },
  antigravity: { read: readAgy, routed: false },
};

// The catalog against the pins' families: strings, order within a family, and one route per family.
function checked(ref: string, pin: Pin, read: CatalogReading, routed: boolean): void {
  const drift = catalogDifference(pin.families, read, routed);
  const lines = [
    ...(drift.missing.length > 0
      ? [`pinned and not in the catalog: ${drift.missing.join(", ")}`]
      : []),
    ...(drift.extra.length > 0 ? [`in the catalog and not pinned: ${drift.extra.join(", ")}`] : []),
    ...drift.misordered.map(
      (family) =>
        `${family.family} is pinned as ${family.pinned.join(", ")} where the catalog orders ${family.catalog.join(", ")}`,
    ),
    ...drift.straddling.map(
      (family) => `${family.family} straddles the routes ${family.routes.join(", ")}`,
    ),
  ];
  if (lines.length > 0) {
    fail(`the catalog of ${ref} differs from the pins' families: ${lines.join("; ")}`);
  }

  notice(
    `the catalog of ${ref} lists the pins' ${read.listed.length} strings in each family's order`,
  );
}

// The flags, through commander: the fence option is the CLI's own, so the choices and the default stand in one
// place; commander prints its help and its refusals itself (the help after a refusal), a valued flag never takes
// another flag as its value, and a refusal exits 1 where a help request exits 0.
const program = createCommand()
  .name("bun run pins:catalog")
  .argument("<harness>", "the pinned harness, `@<version>` after it for another version")
  .option("--check", "exit 1 where the catalog and the pins' families differ")
  .option("--pins <file>", "the pins file", PINS_FILE)
  .addOption(fenceOption("the catalog readers"))
  .showHelpAfterError()
  .configureOutput({ outputError: (message, out) => out(`pins_catalog: ${message}`) });
refuseFlagValues(program);
const parsed = program.parse(process.argv.slice(2), { from: "user" });
const [ref = ""] = parsed.args;
const flags = parsed.opts();
const fence = flags.fence;

let wanted: ReturnType<typeof parseHarnessRef>;
try {
  wanted = parseHarnessRef(ref);
} catch (error) {
  fail(messageOf(error));
}

const pinsFile = resolve(flags.pins);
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

// The version, the binaries and the fence are settled when a reader asks, once each: a reader of the pins alone
// asks no registry and raises no fence; the binary lookup's `--version` run is on the host (the exception CONTRIBUTING
// documents), every catalog command inside the fence; a container fence has its image pulled before the pick, as every
// fenced entry point does.
const resolved = once(() =>
  resolvedBinary(pin.plugin, { name: wanted.name, version: wanted.version ?? pin.version }, notice),
);
const picked = once(async () => {
  await fetchForFence(fence, notice);
  // An auto pick that finds no backend falls to none, which would run the binary unfenced: refused before any
  // sandbox opens, as the release tier refuses it; `--fence none` asks for that by name.
  const chosen = await pickFence(fence, notice);
  if (fence === "auto" && chosen.backend.name === "none") {
    throw new Error("no fence can be raised here (--fence auto); name one that works");
  }

  return chosen;
});
const reading: Reading = {
  plugin: pin.plugin,
  pins,
  installed: async () => (await resolved()).installed,
  fetched: once(async () =>
    cachedBinary(pin.plugin, (await resolved()).version, cacheRoot(process.env), notice),
  ),
  sandbox: async (binary, model) =>
    openPickedSandbox(await picked(), {
      harness: pin.plugin,
      homeLayout: "default",
      binary,
      model,
      files: () => [],
      // A fresh home with nothing of the host's configuration: no path of the launch's is shown inside.
      configured: [],
    }),
};
let read: CatalogReading;
try {
  read = await reader.read(reading);
} catch (error) {
  fail(messageOf(error));
}
for (const entry of read.leftOut) notice(`left out ${entry.model}: ${entry.mark}`);
if (flags.check === true) checked(ref, pin, read, reader.routed);
else process.stdout.write(read.listed.map((entry) => `${entry.model}\t${entry.mark}\n`).join(""));
