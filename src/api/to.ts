// `to`: a trajectory in, the harness's own session out, written into a home laid out so the harness's resume finds
// it. The workspace the session claims is the one given, else the trajectory's cwd, else the process's. A field the
// harness's store cannot carry is refused by path, every one at once, before anything is written; `dropUnsupported`
// drops exactly those fields through the drop every write shares and writes the session, each dropped path in the
// result. The plug-in knows nothing of the flag: it refuses, and this operation drops.
import { rootTrajectory } from "../atif/document/model.ts";
import type { AtifTrajectory } from "../atif/document/records.ts";
import { readAtifFile } from "../atif/v2/read.ts";
import {
  type DroppedWrite,
  type Harness as Plugin,
  type SessionDocument,
  type SessionTarget,
  type UnsupportedField,
  writeLessRefused,
} from "../harnesses/contract/records.ts";
import type { Profile } from "../profile/store/records.ts";
import type { HarnessId } from "../request/records.ts";
import type { FenceChoice } from "../sandbox/fence/select/records.ts";
import { sessionOf } from "./atif.ts";
import {
  harnessId,
  type Notice,
  pluginOf,
  profileFor,
  type ResolvedHarness,
  SILENT,
} from "./harnesses.ts";

/** What `to` runs with: the settled harness, the ATIF file, and the home the session lands in. */
export interface ToOptions {
  readonly harness: ResolvedHarness;
  readonly atif: string;
  readonly home: string;
  readonly workspace?: string;
  readonly dropUnsupported?: boolean;
  readonly isolate?: FenceChoice;
  readonly notice?: Notice;
}

/** Where the workspace path came from: the caller, the trajectory's first environment, or the process's cwd. */
export type WorkspaceSource = "given" | "trajectory" | "process";

/** The workspace the written session claims. */
export interface Workspace {
  readonly path: string;
  readonly source: WorkspaceSource;
}

/** What `to` wrote: the version it wrote for, the session id and files, the workspace claimed, and the fields dropped. */
export interface ToResult {
  readonly harness: HarnessId;
  readonly sessionId: string;
  readonly paths: readonly string[];
  readonly workspace: Workspace;
  readonly dropped: readonly UnsupportedField[];
}

function workspaceOf(given: string | undefined, document: AtifTrajectory): Workspace {
  if (given !== undefined) return { path: given, source: "given" };

  const cwd = rootTrajectory(document).trajectory.environments?.[0]?.cwd;
  if (cwd !== undefined) return { path: cwd, source: "trajectory" };

  return { path: process.cwd(), source: "process" };
}

/**
 * The session written, the fields the writer refused dropped first when asked, through the drop every write shares.
 *
 * @throws {UnsupportedFieldsError} the writer refused and dropping was not asked for
 * @throws {WriteAfterDropError} the write after the drop failed, the defective second refusal included
 */
async function written(
  plugin: Plugin,
  session: SessionDocument,
  profile: Profile,
  placement: SessionTarget,
  drop: boolean,
): Promise<DroppedWrite> {
  if (drop) return writeLessRefused(plugin, session, profile, placement);

  const files = await plugin.session.write(session, profile, placement);

  return { written: files, document: session, dropped: [] };
}

/**
 * Write a trajectory as a session under a home.
 *
 * @throws {UnsupportedFieldsError} the store cannot carry a field and `dropUnsupported` is not set; nothing is written
 * @throws {UnwritableDocumentError} no drop would make the document writable for the store; nothing is written
 * @throws {WriteAfterDropError} the fields were dropped and the write still failed
 * @throws {MismatchedHarnessError} the settled harness carries a binary of another version
 * @throws {Error} the harness names no plug-in, the profile is missing with no binary to build it, or the file does
 * not read
 */
export async function to(options: ToOptions): Promise<ToResult> {
  const notice = options.notice ?? SILENT;
  const plugin = pluginOf(options.harness);
  // The document and its root come before the profile, so a document with no trajectory is the unwritable error
  // on every path, a missing profile notwithstanding.
  const session = sessionOf(readAtifFile(options.atif));
  rootTrajectory(session.trajectory);
  const profile = await profileFor(options.harness, options.isolate ?? "auto", notice);
  const workspace = workspaceOf(options.workspace, session.trajectory);
  const placement = { home: options.home, workspace: workspace.path };
  const { written: files, dropped } = await written(
    plugin,
    session,
    profile,
    placement,
    options.dropUnsupported === true,
  );

  return {
    harness: harnessId(options.harness),
    sessionId: files.sessionId,
    paths: files.paths,
    workspace,
    dropped,
  };
}
