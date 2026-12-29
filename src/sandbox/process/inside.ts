// The inner program, the part of a run that lives inside the fence: it proves the fence with the control, starts
// the recorder on loopback there, applies the plug-in's environment to its own, and calls the plug-in's resume or
// compact, whose spawn inherits that environment. Its result goes to a file on every exit path of its own, so
// the outer process tells a run that stopped short from a fence that never launched it.

import { readFileSync, writeFileSync } from "node:fs";
import { platform, release } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Harness } from "../../harnesses/contract/records.ts";
import { HARNESSES } from "../../harnesses/contract/registry.ts";
import { startRecorder } from "../../recorder/server.ts";
import { messageOf } from "../../shared/error.ts";
import { checkNetwork, describeCheck, fenceHolds } from "../fence/control/network.ts";
import type { NetworkCheck } from "../fence/select/records.ts";
import type { InsideInput, InsideRecorder, InsideResult, SandboxPaths } from "./records.ts";
import { SANDBOX_SCRIPTS } from "./util.ts";

// The harness starts from the sandbox's environment, never the caller's, so a profile reads the same whoever built it:
// a variable of the caller's once reached a request's billing header. PATH and the temp directory alone are the machine's.
const LOCALE = "C.UTF-8";
const TERMINAL = "dumb";
// The caller's temp directory stays, one place for both runs of a build: a harness may print a temp path, and one
// under the sandbox's own root would differ between the two runs with no rule to name it.
const TEMP_VARIABLES = ["TMPDIR", "TMP", "TEMP"] as const;

function harnessNamed(name: string): Harness {
  const harness = HARNESSES.find((candidate) => candidate.name === name);
  if (harness === undefined) throw new Error(`no harness named ${name}`);

  return harness;
}

/** The environment the harness process starts from: the machine's PATH and temp directory, the sandbox's paths with a fixed locale and terminal, then the plug-in's own variables and the run's switches over them. */
export function harnessEnvironment(
  machine: Readonly<Record<string, string | undefined>>,
  paths: SandboxPaths,
  own: Readonly<Record<string, string>>,
  switches: Readonly<Record<string, string>>,
): Record<string, string> {
  const temp = TEMP_VARIABLES.flatMap((name) =>
    machine[name] === undefined ? [] : [[name, machine[name]]],
  );

  return {
    PATH: machine.PATH ?? "",
    ...Object.fromEntries(temp),
    HOME: paths.osHome,
    XDG_CONFIG_HOME: paths.configDir,
    LANG: LOCALE,
    TERM: TERMINAL,
    ...own,
    ...switches,
  };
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
  const { home, osHome, workspace } = input.paths;
  await using recorder = await startRecorder({
    directory: input.logDirectory,
    harness: { name: input.harness, version: input.binary.version },
    turns: input.run.turns,
    callsBefore: input.callsBefore,
  });
  const started: InsideRecorder = { url: recorder.url, log: recorder.log, check };

  try {
    const env = await harness.launch.env({
      recorderUrl: recorder.url,
      home,
      osHome,
      workspace,
      model: input.model,
    });
    replaceEnvironment(harnessEnvironment(process.env, input.paths, env, input.env));

    const { turn, sessionId } = input.run;
    const binary = input.binary;
    if (turn.type === "user") {
      await harness.launch.resume({ binary, home, osHome, workspace, sessionId, text: turn.text });
    } else {
      await harness.launch.compact({ binary, home, osHome, workspace, sessionId });
    }

    return { outcome: "ran", os, recorder: started };
  } catch (error) {
    return { outcome: "stopped", os, recorder: started, failure: messageOf(error) };
  }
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
