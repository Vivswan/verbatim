// The inner program, the part of a run that lives inside the fence: it proves the fence with the control, starts
// the recorder on loopback there, applies the plug-in's environment to its own, and calls the plug-in's resume or
// compact, whose spawn inherits that environment. Its result goes to a file on every exit path of its own, so
// the outer process tells a run that stopped short from a fence that never launched it.

import { copyFile, mkdir } from "node:fs/promises";
import { platform, release } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Harness, RunStart } from "../../harnesses/contract/harness/harness.ts";
import { harnessNamed } from "../../harnesses/contract/harness/registry.ts";
import type { SlotInputs } from "../../harnesses/contract/records/records.ts";
import { localDate, rulesOf, slotValues } from "../../profile/measure/slots.ts";
import { readLog } from "../../recorder/log.ts";
import { startRecorder } from "../../recorder/server.ts";
import { messageOf } from "../../shared/error.ts";
import { provedFence } from "../fence/control/network.ts";
import type { NetworkCheck } from "../fence/select/records.ts";
import { harnessEnvironment, recorderEndpoint } from "./environment.ts";
import {
  type InsideInput,
  type InsideRecorder,
  type InsideResult,
  insideInputFile,
  insideResultFile,
  type ProcessRunInput,
  type ProcessTurn,
  type SlotReading,
} from "./records.ts";
import { answerFiles, SANDBOX_SCRIPTS } from "./util.ts";

// Where a process run copies the session's files after each turn, under the log directory, one folder per turn.
const TURN_DIR = "turn";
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
  let environment = harnessEnvironment(process.env, input.paths, {}, input.zone, input.user);
  let reading: SlotReading | undefined;
  let failure: string | undefined;
  const turns: ProcessTurn[] = [];
  const onRecord = "segments" in run ? { turns } : {};

  try {
    // The launcher reads a configuration under the environment the run starts from, the account and zone the run
    // was given among it, never under a reading of this process's own.
    const start: RunStart = { home, userHome, workspace, tempDir, runtimeDir, environment };
    const env = await harness.launch.env({
      ...start,
      // The dialect is the run's entry's: a configured one is read from the laid user home before `env` writes the
      // launch's own file over it.
      endpoint: recorderEndpoint(recorder.url, harness.dialect(input.model, input.provider, start)),
      window: harness.launch.probeWindow,
      model: input.model,
      ...(input.provider === undefined ? {} : { provider: input.provider }),
      sessionId: run.sessionId,
    });
    environment = harnessEnvironment(process.env, input.paths, env, input.zone, input.user);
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
  const proof = await provedFence(input.fence);
  if ("failure" in proof) return { outcome: "refused", os, failure: proof.failure };

  try {
    return await drive(input, os, proof.check);
  } catch (error) {
    return { outcome: "refused", os, failure: messageOf(error) };
  }
}

if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  await answerFiles(
    SANDBOX_SCRIPTS.inside,
    process.argv.slice(2),
    { input: insideInputFile, result: insideResultFile },
    runInside,
  );
}
