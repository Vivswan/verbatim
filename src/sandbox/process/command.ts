// The command program, the part of a catalog reading that lives inside the fence: it proves the fence with the
// control, applies the plug-in's variables over the sandbox's environment, and runs one command of the harness
// binary, keeping what it printed and how it exited. Its result goes to a file on every exit path of its own, as
// the inner program's does, so the outer process tells a command that never started from one that ran.

import { platform, release } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { messageOf } from "../../shared/error.ts";
import { provedFence } from "../fence/control/network.ts";
import { harnessEnvironment } from "./environment.ts";
import {
  type CommandInput,
  type CommandResult,
  commandInputFile,
  commandResultFile,
} from "./records.ts";
import { answerFiles, runCollected, SANDBOX_SCRIPTS } from "./util.ts";

/** Prove the fence, then run the command; a control that fails stops the run before the binary starts. */
export async function runCommandInside(input: CommandInput): Promise<CommandResult> {
  const os = `${platform()} ${release()}`;
  const proof = await provedFence(input.fence);
  if ("failure" in proof) return { outcome: "refused", os, failure: proof.failure };

  try {
    const env = harnessEnvironment(process.env, input.paths, input.own, input.zone, input.user);
    const { code, stdout, stderr } = await runCollected(input.argv, {
      cwd: input.paths.workspace,
      env,
      timeout: input.timeout,
    });

    return { outcome: "ran", os, check: proof.check, code, stdout, stderr };
  } catch (error) {
    return { outcome: "refused", os, failure: messageOf(error) };
  }
}

if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  await answerFiles(
    SANDBOX_SCRIPTS.command,
    process.argv.slice(2),
    { input: commandInputFile, result: commandResultFile },
    runCommandInside,
  );
}
