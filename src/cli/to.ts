// `to`: a trajectory in, the harness's own session out, written into a home laid out so the harness's resume finds
// it. The workspace the session claims is the trajectory's cwd when it names one, else the process's. A field the
// harness's store cannot carry is refused by path, every one at once, before anything is written; --drop-unsupported
// drops exactly those fields, writes the session, and lists each dropped path on stderr. The plug-in knows nothing
// of the flag: it refuses, and this command drops.
import { parseArgs } from "node:util";
import { rootTrajectory } from "../atif/model.ts";
import { readAtifFile } from "../atif/read.ts";
import type { AtifTrajectory } from "../atif/records.ts";
import { messageOf } from "../error.ts";
import {
  printHarnessRef,
  type SessionDocument,
  type SessionFiles,
  type SessionTarget,
  UnsupportedFieldsError,
  withoutFields,
} from "../harnesses/records.ts";
import type { Profile } from "../profile/records.ts";
import { EXIT_DRIFT, EXIT_OK } from "./records.ts";
import {
  fenceChoice,
  ISOLATE_OPTION,
  profileFor,
  type ResolvedHarness,
  resolveHarness,
  runCommand,
  sessionOf,
} from "./util.ts";

const USAGE =
  "usage: verbatim to <harness>[@<version>] --atif <file> --home <dir> [--workspace <dir>] [--drop-unsupported] [--isolate <fence>]";
const DROP_FLAG = "drop-unsupported";
const OPTIONS = {
  atif: { type: "string" },
  home: { type: "string" },
  workspace: { type: "string" },
  [DROP_FLAG]: { type: "boolean" },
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

/**
 * The session written, the fields the writer refused dropped first when asked: each dropped path is listed on
 * stderr once, and a writer that refuses again after dropping what it named is reported as defective.
 *
 * @throws {UnsupportedFieldsError} the writer refused and dropping was not asked for
 * @throws {Error} the writer refused a second time after its named fields were dropped
 */
async function written(
  resolved: ResolvedHarness,
  session: SessionDocument,
  profile: Profile,
  placement: SessionTarget,
  drop: boolean,
): Promise<SessionFiles> {
  const { plugin } = resolved;
  let refusal: UnsupportedFieldsError;
  try {
    return await plugin.session.write(session, profile, placement);
  } catch (error) {
    if (!(error instanceof UnsupportedFieldsError) || !drop) throw error;
    refusal = error;
  }

  for (const field of refusal.fields) {
    process.stderr.write(`verbatim to: dropped ${field.path}: ${field.why}\n`);
  }
  const dropped = { ...session, trajectory: withoutFields(session.trajectory, refusal.paths) };
  try {
    return await plugin.session.write(dropped, profile, placement);
  } catch (error) {
    if (!(error instanceof UnsupportedFieldsError)) throw error;
    throw new Error(
      `the ${plugin.name} writer refused again after dropping what it named, which is a defect of that writer: ${error.paths.join(", ")}`,
    );
  }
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
    // The document is read and its root asked for before the profile is looked up, so a document with no
    // trajectory is the unwritable error on every path, a missing profile notwithstanding.
    const session = sessionOf(readAtifFile(values.atif));
    rootTrajectory(session.trajectory);
    const profile = await profileFor(resolved, fenceChoice(values.isolate));
    const workspace = workspaceOf(values.workspace, session.trajectory);
    const placement = { home: values.home, workspace: workspace.path };
    let files: SessionFiles;
    try {
      files = await written(resolved, session, profile, placement, values[DROP_FLAG] === true);
    } catch (error) {
      if (!(error instanceof UnsupportedFieldsError)) throw error;
      process.stderr.write(
        `verbatim to: ${messageOf(error)}\nverbatim to: --${DROP_FLAG} drops them, writes the session, and lists each dropped path\n`,
      );
      return EXIT_DRIFT;
    }

    process.stdout.write(
      `${printHarnessRef(resolved.harness)} session ${files.sessionId} under ${values.home}, workspace ${workspace.path} (${workspace.source})\n`,
    );
    for (const path of files.paths) process.stdout.write(`${path}\n`);

    return EXIT_OK;
  });
}
