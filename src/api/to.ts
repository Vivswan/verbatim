// `to`: a trajectory in, the harness's own session out, written into a home laid out so the harness's resume finds
// it. The workspace the session claims is the trajectory's recorded cwd, else the one given, else the process's. A
// field the harness's store cannot carry is refused by path, every one at once, before anything is written; `dropUnsupported`
// drops exactly those fields through the drop every write shares and writes the session, each dropped path in the
// result. The plug-in knows nothing of the flag: it refuses, and the contract's `writeSession` drops, the one rule
// `request` writes by too.
import { modelOf, rootTrajectory } from "../atif/document/model.ts";
import type { AtifTrajectory } from "../atif/document/records.ts";
import { type SessionDocument, writeSession } from "../harnesses/contract/records.ts";
import type { UnsupportedField } from "../harnesses/contract/walk.ts";
import { PROBE_MODEL } from "../profile/store/records.ts";
import type { HarnessId } from "../request/records.ts";
import type { FenceChoice } from "../sandbox/fence/select/records.ts";
import { sessionOf } from "./atif.ts";
import {
  harnessId,
  type Notice,
  pluginOf,
  profileFor,
  profilesUnder,
  type ResolvedHarness,
  SILENT,
} from "./harnesses.ts";

/**
 * What `to` runs with: the settled harness, the trajectory as an ATIF file's path or as the document `from` gives
 * (read as a file written from it would be), and the home the session lands in.
 */
export interface ToOptions {
  readonly harness: ResolvedHarness;
  readonly atif: string | SessionDocument;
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

/**
 * The workspace the written session claims, and the one a store judges the document against under `to` and under
 * `request` alike: the trajectory's first environment's cwd as recorded (an empty one records nothing), else the
 * caller's, else the process's. A recording names the cwd the session had, so it is kept whatever directory the
 * caller names; the caller's directory is where a request's files come from, and the claim only when nothing was
 * recorded. Nothing is resolved here: `to` passes the caller's spelling on, and `request` resolves it as its tree.
 */
export function workspaceOf(given: string | undefined, document: AtifTrajectory): Workspace {
  const cwd = rootTrajectory(document).trajectory.environments?.[0]?.cwd;
  if (cwd !== undefined && cwd !== "") return { path: cwd, source: "trajectory" };
  if (given !== undefined) return { path: given, source: "given" };

  return { path: process.cwd(), source: "process" };
}

/**
 * Write a trajectory as a session under a home.
 *
 * @throws {UnsupportedFieldsError} the store cannot carry a field and `dropUnsupported` is not set; nothing is written
 * @throws {UnwritableDocumentError} no drop would make the document writable for the store; nothing is written
 * @throws {WriteAfterDropError} the fields were dropped and the write still failed
 * @throws {MismatchedHarnessError} the settled harness carries a binary of another version
 * @throws {AtifError} the file or the document breaks a rule of ATIF, or a blob does not hash to its digest
 * @throws {Error} the harness names no plug-in, or no binary can build a profile the cache lacks (MissingProfileError) or holds from other probe suites or slot rules (StaleProfileError)
 */
export async function to(options: ToOptions): Promise<ToResult> {
  const notice = options.notice ?? SILENT;
  const plugin = pluginOf(options.harness);
  // The document and its root come before the profile, so a document with no trajectory is the unwritable error
  // on every path, a missing profile notwithstanding.
  const session = await sessionOf(options.atif);
  rootTrajectory(session.trajectory);
  // The profile of the model the document names, as `request` reads it, the probe name when it names none; the
  // store reads one under each string its request index records through `under`, once it admits the document.
  const fence = options.isolate ?? "auto";
  const model = modelOf(session.trajectory) ?? PROBE_MODEL;
  const profile = await profileFor(options.harness, model, fence, notice);
  const under = profilesUnder(options.harness, profile, fence, notice);
  const workspace = workspaceOf(options.workspace, session.trajectory);
  const placement = {
    home: options.home,
    osHome: options.home,
    workspace: workspace.path,
    tree: workspace.path,
  };
  const { written: files, dropped } = await writeSession(
    plugin,
    session,
    profile,
    placement,
    under,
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
