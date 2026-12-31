// The inner program, the part of a run that lives inside the fence: it proves the fence with the control, starts
// the recorder on loopback there, applies the plug-in's environment to its own, and calls the plug-in's resume or
// compact, whose spawn inherits that environment. Its result goes to a file on every exit path of its own, so
// the outer process tells a run that stopped short from a fence that never launched it.

import { readFileSync, writeFileSync } from "node:fs";
import { platform, release } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Harness, SlotInputs } from "../../harnesses/contract/records.ts";
import { harnessNamed } from "../../harnesses/contract/registry.ts";
import { localDate, rulesOf, slotValues } from "../../profile/measure/slots.ts";
import { startRecorder } from "../../recorder/server.ts";
import { messageOf } from "../../shared/error.ts";
import { tempVariables } from "../../shared/temp.ts";
import { checkNetwork, describeCheck, fenceHolds } from "../fence/control/network.ts";
import type { NetworkCheck } from "../fence/select/records.ts";
import type {
  InsideInput,
  InsideRecorder,
  InsideResult,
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

// The launchers spawn with process.env, so it is replaced whole rather than handed to each.
function replaceEnvironment(environment: Readonly<Record<string, string>>): void {
  for (const key of Object.keys(process.env)) delete process.env[key];
  Object.assign(process.env, environment);
}

// The recorder is on record from the moment it starts, so a plug-in that throws after it leaves its log readable.
async function drive(
  input: InsideInput,
  os: string,
  check: NetworkCheck | undefined,
): Promise<InsideResult> {
  const harness = harnessNamed(input.harness);
  const { home, userHome, workspace, tempDir, runtimeDir } = input.paths;
  await using recorder = await startRecorder({
    directory: input.logDirectory,
    harness: { name: input.harness, version: input.binary.version },
    turns: input.run.turns,
    callsBefore: input.callsBefore,
  });
  const started: InsideRecorder = { url: recorder.url, log: recorder.log, check };
  let environment = harnessEnvironment(process.env, input.paths, {}, input.zone);
  let reading: SlotReading | undefined;
  let failure: string | undefined;

  try {
    const env = await harness.launch.env({
      recorderUrl: recorder.url,
      home,
      userHome,
      workspace,
      tempDir,
      runtimeDir,
      model: input.model,
      ...(input.provider === undefined ? {} : { provider: input.provider }),
      sessionId: input.run.sessionId,
    });
    environment = harnessEnvironment(process.env, input.paths, env, input.zone);
    replaceEnvironment(environment);
    reading = readSlots(harness, input, environment, new Date());

    const { turn, sessionId } = input.run;
    const binary = input.binary;
    if (turn.type === "user") {
      await harness.launch.resume({
        binary,
        home,
        userHome,
        workspace,
        sessionId,
        text: turn.text,
      });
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
  if (failure !== undefined) return { outcome: "stopped", os, recorder: started, failure, slots };

  return { outcome: "ran", os, recorder: started, slots };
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
