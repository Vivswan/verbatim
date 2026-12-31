// The inner program, the part of a run that lives inside the fence: it proves the fence with the control, starts
// the recorder on loopback there, applies the plug-in's environment to its own, and calls the plug-in's resume or
// compact, whose spawn inherits that environment. Its result goes to a file on every exit path of its own, so
// the outer process tells a run that stopped short from a fence that never launched it.

import { readFileSync, writeFileSync } from "node:fs";
import { copyFile, mkdir } from "node:fs/promises";
import { platform, release } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Harness } from "../../harnesses/contract/harness/harness.ts";
import { harnessNamed } from "../../harnesses/contract/harness/registry.ts";
import type { Endpoint, SlotInputs } from "../../harnesses/contract/records/records.ts";
import { localDate, rulesOf, slotValues } from "../../profile/measure/slots.ts";
import { readLog } from "../../recorder/log.ts";
import { startRecorder } from "../../recorder/server.ts";
import { DIALECTS } from "../../request/dialects.ts";
import type { DialectName, KeyHeader } from "../../request/records.ts";
import { messageOf } from "../../shared/error.ts";
import { tempVariables } from "../../shared/temp.ts";
import { checkNetwork, describeCheck, fenceHolds } from "../fence/control/network.ts";
import type { NetworkCheck } from "../fence/select/records.ts";
import type {
  InsideInput,
  InsideRecorder,
  InsideResult,
  ProcessRunInput,
  ProcessTurn,
  SandboxPaths,
  SlotReading,
} from "./records.ts";
import { SANDBOX_SCRIPTS } from "./util.ts";

// The harness starts from the sandbox's environment, never the caller's, so a profile reads the same whoever built it:
// a variable of the caller's once reached a request's billing header. PATH and SHELL alone are the machine's; the
// temp directory is the sandbox's own, since under the caller's the harness's scratch directories outlived the
// sandbox on the host, and the temp slot names what a harness prints of it.
const LOCALE = "C.UTF-8";
const TERMINAL = "dumb";
// SHELL stays, so the harness reads the shell the caller's own run would, and the shell slot marks what it prints; a
// harness that finds none names its own default, which a build would freeze.
const MACHINE_VARIABLES = ["SHELL"] as const;
// Where a process run copies the session's files after each turn, under the log directory, one folder per turn.
const TURN_DIR = "turn";
// The key the harness sends the recorder, which reads none of it: a value, so every harness's own knob is filled,
// as a bearer token, the one form every harness has a knob for and the one the profiles were built under.
const RECORDER_KEY = "verbatim";
const RECORDER_KEY_HEADER: KeyHeader = "authorization";

/** The environment the harness process starts from: the machine's PATH and SHELL, the sandbox's paths and temp directory with a fixed locale and terminal and the zone the outer process resolved, then the plug-in's own variables over them. */
export function harnessEnvironment(
  machine: Readonly<Record<string, string | undefined>>,
  paths: SandboxPaths,
  own: Readonly<Record<string, string>>,
  zone: string,
): Record<string, string> {
  const kept = MACHINE_VARIABLES.flatMap((name) =>
    machine[name] === undefined ? [] : [[name, machine[name]]],
  );

  return {
    PATH: machine.PATH ?? "",
    ...Object.fromEntries(kept),
    HOME: paths.userHome,
    XDG_CONFIG_HOME: paths.configDir,
    ...tempVariables(paths.tempDir),
    LANG: LOCALE,
    TERM: TERMINAL,
    TZ: zone,
    ...own,
  };
}

// What the slot rules read where the harness runs: its environment, its view of the files (the tree at the path
// the fence shows it), and the day of `instant` in the zone it was handed.
function inputsOf(
  input: InsideInput,
  environment: Readonly<Record<string, string>>,
  instant: Date,
): SlotInputs {
  const { workspace, home, userHome, tempDir } = input.paths;

  return {
    workspace,
    tree: workspace,
    home,
    userHome,
    temp: tempDir,
    model: input.model,
    date: localDate(instant, input.zone),
    env: environment,
  };
}

// The turn's slot values, read before the harness runs, as it reads its environment and files at its start: a turn
// that writes a settings file or initializes a repository moves nothing the harness printed. The day is provisional
// here and read again after the turn. A rule's refusal travels as text: a live run stands, a derive refuses by it.
function readSlots(
  harness: Harness,
  input: InsideInput,
  environment: Readonly<Record<string, string>>,
  started: Date,
): SlotReading {
  try {
    return { values: slotValues(inputsOf(input, environment, started), rulesOf(harness)) };
  } catch (error) {
    return { refusal: messageOf(error) };
  }
}

// The day re-read after the turn from the first scripted call's instant, so a build that straddles local midnight
// fills the day the harness printed; every other slot keeps its reading from before the turn.
function datedSlots(
  reading: SlotReading,
  harness: Harness,
  input: InsideInput,
  environment: Readonly<Record<string, string>>,
  first: Date | undefined,
): SlotReading {
  if (first === undefined || "refusal" in reading) return reading;

  try {
    const { date: _provisional, ...rest } = reading.values;
    const date = rulesOf(harness).date.value(inputsOf(input, environment, first));

    return { values: date === undefined || date === "" ? rest : { ...rest, date } };
  } catch (error) {
    return { refusal: messageOf(error) };
  }
}

/** The recorder at `origin` as a harness of `dialect` is pointed at it: the base URL in the dialect's convention, the one key as a bearer token, no headers. */
export function recorderEndpoint(origin: string, dialect: DialectName): Endpoint {
  return {
    url: `${origin}${DIALECTS[dialect].base}`,
    key: RECORDER_KEY,
    keyHeader: RECORDER_KEY_HEADER,
    headers: [],
  };
}

// The launchers spawn with process.env, so it is replaced whole rather than handed to each.
function replaceEnvironment(environment: Readonly<Record<string, string>>): void {
  for (const key of Object.keys(process.env)) delete process.env[key];
  Object.assign(process.env, environment);
}

// A copy of the session's files as they stand, under `root` laid out as the harness home, so the plug-in's own
// reader reads the session as it stood after a turn.
async function copySession(
  harness: Harness,
  home: string,
  sessionId: string,
  root: string,
): Promise<void> {
  for (const file of harness.session.files(home, sessionId)) {
    const target = join(root, relative(home, file));
    await mkdir(dirname(target), { recursive: true });
    await copyFile(file, target);
  }
}

// One process fed every segment's text: a plug-in that declares no run cannot be asked for one. A turn answered
// is on record before the next is typed, so a run that stops short keeps the turns it answered.
async function driveProcess(
  harness: Harness,
  input: InsideInput,
  run: ProcessRunInput,
  log: string,
  turns: ProcessTurn[],
): Promise<void> {
  const { continuousHistory } = harness;
  if (!continuousHistory.derived) {
    throw new Error(`${harness.name} declares no continuous run: ${continuousHistory.why}`);
  }

  const { home, userHome, workspace } = input.paths;
  const { sessionId } = run;
  const process = await continuousHistory.run({
    binary: input.binary,
    home,
    userHome,
    workspace,
    sessionId,
  });
  try {
    for (const [index, segment] of run.segments.entries()) {
      await process.turn(segment.text);
      const sessionHome = join(input.logDirectory, `${TURN_DIR}-${index + 1}`);
      await copySession(harness, home, sessionId, sessionHome);
      turns.push({ calls: (await readLog(log)).length, sessionHome });
    }
  } catch (error) {
    // The process is ended at once on this path, nothing awaited of it: the turns' failure is the one kept.
    await process.kill().catch(() => undefined);
    throw error;
  }
  await process.close();
}

// The recorder is on record from the moment it starts, so a plug-in that throws after it leaves its log readable.
async function drive(
  input: InsideInput,
  os: string,
  check: NetworkCheck | undefined,
): Promise<InsideResult> {
  const harness = harnessNamed(input.harness);
  const { home, userHome, workspace, tempDir, runtimeDir } = input.paths;
  const { run } = input;
  const scripted = "segments" in run ? run.segments.flatMap((segment) => segment.turns) : run.turns;
  await using recorder = await startRecorder({
    directory: input.logDirectory,
    harness: { name: input.harness, version: input.binary.version },
    turns: scripted,
    callsBefore: input.callsBefore,
  });
  const started: InsideRecorder = { url: recorder.url, log: recorder.log, check };
  let environment = harnessEnvironment(process.env, input.paths, {}, input.zone);
  let reading: SlotReading | undefined;
  let failure: string | undefined;
  const turns: ProcessTurn[] = [];
  const onRecord = "segments" in run ? { turns } : {};

  try {
    const env = await harness.launch.env({
      endpoint: recorderEndpoint(recorder.url, harness.dialect(input.model)),
      window: harness.launch.probeWindow,
      home,
      userHome,
      workspace,
      tempDir,
      runtimeDir,
      model: input.model,
      ...(input.provider === undefined ? {} : { provider: input.provider }),
      sessionId: run.sessionId,
    });
    environment = harnessEnvironment(process.env, input.paths, env, input.zone);
    replaceEnvironment(environment);
    reading = readSlots(harness, input, environment, new Date());

    const binary = input.binary;
    const { sessionId } = run;
    if ("segments" in run) {
      await driveProcess(harness, input, run, recorder.log, turns);
    } else if (run.turn.type === "user") {
      const text = run.turn.text;
      await harness.launch.resume({ binary, home, userHome, workspace, sessionId, text });
    } else {
      await harness.launch.compact({ binary, home, userHome, workspace, sessionId });
    }
  } catch (error) {
    failure = messageOf(error);
  }

  const slots = datedSlots(
    reading ?? readSlots(harness, input, environment, new Date()),
    harness,
    input,
    environment,
    recorder.firstScripted,
  );
  if (failure !== undefined) {
    return { outcome: "stopped", os, recorder: started, failure, slots, ...onRecord };
  }

  return { outcome: "ran", os, recorder: started, slots, ...onRecord };
}

/**
 * Prove the fence, then run the turn; a control that fails stops the run before the harness starts. This is a
 * child process's entry: it sets the process environment for the plug-in's spawn and does not restore it.
 */
export async function runInside(input: InsideInput): Promise<InsideResult> {
  const os = `${platform()} ${release()}`;
  const check = input.fence === "none" ? undefined : await checkNetwork();
  if (check !== undefined && !fenceHolds(check)) {
    const failure = `the ${input.fence} fence did not hold: ${describeCheck(check)}`;

    return { outcome: "refused", os, failure };
  }

  try {
    return await drive(input, os, check);
  } catch (error) {
    return { outcome: "refused", os, failure: messageOf(error) };
  }
}

if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  const [inputPath, resultPath] = process.argv.slice(2);
  if (inputPath === undefined || resultPath === undefined) {
    throw new Error(`usage: ${SANDBOX_SCRIPTS.inside} <input.json> <result.json>`);
  }

  const result = await runInside(JSON.parse(readFileSync(inputPath, "utf8")));
  writeFileSync(resultPath, `${JSON.stringify(result)}\n`);
  if (result.outcome !== "ran") {
    process.stderr.write(`${result.failure}\n`);
    process.exitCode = 1;
  }
}
