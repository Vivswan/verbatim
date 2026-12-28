// `to`: a trajectory in, the harness's own session out, written into a home laid out so the harness's resume finds
// it. The workspace the session claims is the trajectory's cwd when it names one, else the process's.
import { parseArgs } from "node:util";
import { rootTrajectory } from "../atif/model.ts";
import { readAtifFile } from "../atif/read.ts";
import type { AtifTrajectory } from "../atif/records.ts";
import { printHarnessRef } from "../harnesses/records.ts";
import { EXIT_OK } from "./records.ts";
import {
  fenceChoice,
  ISOLATE_OPTION,
  profileFor,
  resolveHarness,
  runCommand,
  sessionOf,
} from "./util.ts";

const USAGE =
  "usage: verbatim to <harness>[@<version>] --atif <file> --home <dir> [--workspace <dir>] [--isolate <fence>]";
const OPTIONS = {
  atif: { type: "string" },
  home: { type: "string" },
  workspace: { type: "string" },
  ...ISOLATE_OPTION,
} as const;

interface Workspace {
  readonly path: string;
  readonly source: string;
}

function workspaceOf(given: string | undefined, document: AtifTrajectory): Workspace {
  if (given !== undefined) return { path: given, source: "given" };

  const cwd = rootTrajectory(document).trajectory.environments?.[0]?.cwd;
  if (cwd !== undefined) return { path: cwd, source: "the trajectory's" };

  return { path: process.cwd(), source: "the process's" };
}

/** Write a trajectory as a session under a home. */
export async function runTo(args: readonly string[]): Promise<number> {
  return runCommand("to", async () => {
    const { values, positionals } = parseArgs({
      args: [...args],
      options: OPTIONS,
      strict: true,
      allowPositionals: true,
    });
    const [name, ...extra] = positionals;
    if (
      name === undefined ||
      extra.length > 0 ||
      values.atif === undefined ||
      values.home === undefined
    ) {
      throw new Error(USAGE);
    }

    const resolved = await resolveHarness(name);
    const profile = await profileFor(resolved, fenceChoice(values.isolate));
    const session = sessionOf(readAtifFile(values.atif));
    const workspace = workspaceOf(values.workspace, session.trajectory);
    const files = await resolved.plugin.session.write(session, profile, {
      home: values.home,
      workspace: workspace.path,
    });

    process.stdout.write(
      `${printHarnessRef(resolved.harness)} session ${files.sessionId} under ${values.home}, workspace ${workspace.path} (${workspace.source})\n`,
    );
    for (const path of files.paths) process.stdout.write(`${path}\n`);

    return EXIT_OK;
  });
}
