// `to`: a trajectory in, the harness's own session out, written into a home laid out so the harness's resume finds
// it. The workspace the session claims is the trajectory's recorded cwd, else the one given, else the process's. A
// field the harness's store cannot carry is refused by path, every one at once, before anything is written; `dropUnsupported`
// drops exactly those fields through the drop every write shares and writes the session, each dropped path in the
// result. The plug-in knows nothing of the flag: it refuses, and the contract's `writeSession` drops, the one rule
// `request` writes by too.
import { rootTrajectory } from "../../atif/document/model.ts";
import type { AtifTrajectory } from "../../atif/document/records.ts";
import { writeSession } from "../../harnesses/contract/harness/harness.ts";
import type { SessionDocument } from "../../harnesses/contract/records/records.ts";
import type { UnsupportedField } from "../../harnesses/contract/walk/walk.ts";
import { PROBE_MODEL } from "../../profile/store/records.ts";
import type { HarnessId } from "../../request/records.ts";
import type { FenceChoice } from "../../sandbox/fence/select/records.ts";
import { claimedDirectory, madeDirectory, resolvedDirectory, unmade } from "../../shared/fs.ts";
import {
  type BoundHarness,
  bindHarness,
  harnessId,
  type Notice,
  profileFor,
  profilesUnder,
  type ResolvedHarness,
  reducedForProvider,
  requestModelOf,
  SILENT,
  sessionProvider,
  underCaller,
} from "../profile/harnesses.ts";
import { sessionOf } from "./atif.ts";

/**
 * What `to` runs with: the settled harness, the trajectory as an ATIF file's path or as the document
 * `await sessionDocumentOf(await from(options))` gives (read as a file written from it would be), the home the
 * session lands in (made as spelled, held as the kernel reaches it: madeDirectory), and the session's cwd when the
 * trajectory records none (the kernel's directory where one stands at the spelling, else the spelling:
 * claimedDirectory).
 */
export interface ToOptions {
  readonly harness: ResolvedHarness;
  readonly atif: string | SessionDocument;
  readonly home: string;
  /** HOME as the harness reads it, whose configuration the write resolves the session's provider under; the harness home itself when absent. */
  readonly userHome?: string;
  readonly workspace?: string;
  readonly dropUnsupported?: boolean;
  readonly fence?: FenceChoice;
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

/** The cwd the trajectory's first environment records, which the session claims; none where it records none or an empty one. */
export function recordedCwd(document: AtifTrajectory): string | undefined {
  const cwd = rootTrajectory(document).trajectory.environments?.[0]?.cwd;

  return cwd === undefined || cwd === "" ? undefined : cwd;
}

/**
 * The workspace the written session claims, and the one a store judges the document against under `to`: the
 * trajectory's first environment's cwd as recorded (an empty one records nothing), else the caller's, else the
 * process's (`request` claims an empty temp tree instead, its placement's). A recording names the cwd the session
 * had, so it is kept as spelled whatever directory the caller names; nothing is resolved here, and `to` resolves a
 * directory the caller names only when it is the one selected.
 */
export function workspaceOf(given: string | undefined, document: AtifTrajectory): Workspace {
  const cwd = recordedCwd(document);
  if (cwd !== undefined) return { path: cwd, source: "trajectory" };
  if (given !== undefined) return { path: given, source: "given" };

  return { path: process.cwd(), source: "process" };
}

// The write proper, into the home made. The profile is the one under the model the document names, the probe name
// when it names none, a label read under the first of its ids whose profile is stored, since the ids' profiles
// record the label alike and a write runs nothing (`record`); the store reads one under each string its request
// index records through `under`. The workspace the caller named is resolved only when it is the one selected, so a
// recording's cwd is never blocked by a fallback the kernel refuses.
async function written(
  options: ToOptions,
  harness: BoundHarness,
  session: SessionDocument,
  home: string,
  notice: Notice,
): Promise<ToResult> {
  const fence = options.fence ?? "auto";
  const model = requestModelOf(undefined, session.trajectory);
  const chosen = workspaceOf(options.workspace, session.trajectory);
  const workspace =
    chosen.source === "given"
      ? {
          ...chosen,
          path: claimedDirectory(chosen.path, "name a workspace whose resolved path is UTF-8"),
        }
      : chosen;
  // The user home as the kernel resolves it where the caller named one, as `request` holds its roots.
  const userHome =
    options.userHome === undefined
      ? home
      : resolvedDirectory(options.userHome, "name a user home whose resolved path is UTF-8");
  const placement = { home, userHome, workspace: workspace.path, tree: workspace.path };
  // The profile under the provider the session runs under, read on the document as the store will write it (a
  // provider the walk drops names none) the way `request` and verify's ensure read it (sessionProvider: the plug-in
  // resolves the root as its launcher would launch it, and an identity it builds no profile under refuses here,
  // before anything is written), so the three consume one key; the store spells any provider as given. The
  // resolution reads the placement's homes and workspace and no tree: `to` lays no request tree, and the cwd a
  // session records is not read for it. A refusal on the reduction is named in the caller's coordinates.
  const reduced = reducedForProvider(
    harness.plugin,
    session,
    placement,
    options.dropUnsupported === true,
  );
  const { provider } = underCaller(session, reduced, () =>
    sessionProvider(
      harness.plugin,
      reduced.document,
      { home, userHome, workspace: workspace.path },
      model,
    ),
  );
  const profile = await profileFor(
    harness,
    model?.name ?? PROBE_MODEL,
    fence,
    notice,
    "record",
    provider,
  );
  const under = profilesUnder(harness, profile, fence, notice, "record", provider);
  const { written: files, dropped } = await writeSession(
    harness.plugin,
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

/**
 * Write a trajectory as a session under a home. The profile is the one under the model the document names; a label
 * the harness shows ids under reads the first of the ids whose profile is stored, the notice saying so.
 *
 * @throws {UnsupportedFieldsError} the store cannot carry a field and `dropUnsupported` is not set; nothing is written
 * @throws {UnwritableDocumentError} no drop would make the document writable for the store; nothing is written
 * @throws {WriteAfterDropError} the fields were dropped and the write still failed
 * @throws {MismatchedHarnessError} the settled harness carries a binary of another version
 * @throws {AtifError} the file or the document breaks a rule of ATIF, or a blob does not hash to its digest
 * @throws {Error} the kernel refuses the home's spelling, or the home or the workspace resolves to a name outside UTF-8
 * @throws {Error} the harness names no plug-in, or a profile the cache lacks, or holds from other probe suites, slot
 *   rules, declared leaves, or derive rules, could not be built: its binary could not be fetched, or the build failed
 */
export async function to(options: ToOptions): Promise<ToResult> {
  const notice = options.notice ?? SILENT;
  const harness = bindHarness(options.harness);
  // The document and its root come before the profile, so a document with no trajectory is the unwritable error
  // on every path, a missing profile notwithstanding.
  const session = await sessionOf(options.atif);
  rootTrajectory(session.trajectory);
  // The home is made as spelled and held as the kernel reaches it, before the profile, so a spelling the kernel
  // refuses is named before a build; what the making made goes again when nothing is written, so a refusal leaves
  // no home where none stood.
  const home = madeDirectory(options.home, "name a home whose resolved path is UTF-8");
  try {
    return await written(options, harness, session, home.real, notice);
  } catch (error) {
    unmade(home.made);
    throw error;
  }
}
