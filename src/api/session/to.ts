// `to`: a trajectory in, the harness's own session out, written into a home laid out so the harness's resume finds
// it. The workspace the session claims is the directory given, else the trajectory's recorded cwd, else the process's;
// a directory given has the session written as the harness would have recorded it there (claimedSession). A
// field the harness's store cannot carry is refused by path, every one at once, before anything is written; `dropUnsupported`
// drops exactly those fields through the drop every write shares and writes the session, each dropped path in the
// result. The plug-in knows nothing of the flag: it refuses, and the contract's `writeSession` drops, the one rule
// `request` writes by too.
import { setIn } from "@thi.ng/paths";
import { uniq } from "es-toolkit";
import { rootTrajectory } from "../../atif/document/model.ts";
import type { AtifTrajectory } from "../../atif/document/records.ts";
import { type Harness, writeSession } from "../../harnesses/contract/harness/harness.ts";
import { movedSession, type SessionDocument } from "../../harnesses/contract/records/records.ts";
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
 * session lands in (made as spelled, held as the kernel reaches it: madeDirectory), and the directory the session
 * claims as its cwd (the kernel's directory where one stands at the spelling, else the spelling: claimedDirectory),
 * the trajectory's recorded cwd when none is given.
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
 * caller's directory where one is named (an empty name is none), else the trajectory's first environment's cwd as
 * recorded (an empty one records nothing), else the process's. The harness resumes the session on this machine, so
 * the directory the caller names wins over a recording, which names the cwd of the machine the session ran on;
 * `request` claims the recording first, since its fence shows the named directory's files there, and an empty
 * temp tree with none. Nothing is resolved here.
 */
function workspaceOf(given: string | undefined, document: AtifTrajectory): Workspace {
  if (given !== undefined && given !== "") return { path: given, source: "given" };
  const cwd = recordedCwd(document);
  if (cwd !== undefined) return { path: cwd, source: "trajectory" };

  return { path: process.cwd(), source: "process" };
}

// The cwd every trajectory of the document records, in order, an empty one recording none.
function recordedCwds(document: AtifTrajectory): string[] {
  return document.trajectories.flatMap((record) =>
    (record.trajectory.environments ?? []).flatMap((environment) =>
      environment.cwd === undefined || environment.cwd === "" ? [] : [environment.cwd],
    ),
  );
}

/**
 * The document as the harness would have recorded it at `cwd`: every trajectory's recorded cwd moved there, then
 * the rows the store keeps the session's cwd in beyond the environments (the plug-in's `relocate`, which runs
 * whether or not the trajectories record one). A document whose trajectories record more than one cwd is a
 * session that moved while it ran, which no measurement covers, so it is refused by name.
 *
 * @throws {Error} the trajectories record more than one cwd, or the plug-in's rows say the session moved
 */
function relocated(
  plugin: Pick<Harness, "session">,
  session: SessionDocument,
  cwd: string,
): SessionDocument {
  const { trajectory } = session;
  const distinct = uniq(recordedCwds(trajectory));
  if (distinct.length > 1) throw new Error(movedSession(distinct));

  const [recorded] = distinct;
  const moved =
    recorded === undefined
      ? trajectory
      : trajectory.trajectories.reduce(
          (document, record, index) =>
            (record.trajectory.environments ?? []).reduce(
              (inner, environment, at) =>
                environment.cwd === recorded
                  ? setIn(
                      inner,
                      ["trajectories", index, "trajectory", "environments", at, "cwd"],
                      cwd,
                    )
                  : inner,
              document,
            ),
          trajectory,
        );
  const relocatedSession = { ...session, trajectory: moved };

  return plugin.session.relocate?.(relocatedSession, recorded, cwd) ?? relocatedSession;
}

/** The session as `to` writes it, and the workspace it claims. */
export interface ClaimedSession {
  readonly workspace: Workspace;
  readonly session: SessionDocument;
}

/**
 * The session as `to` writes it under the directory `given`: the workspace claimed (workspaceOf; a directory the
 * caller names held as the kernel reaches it, a recording's cwd and the process's claimed as spelled) and the
 * document as the harness would have recorded it there (relocated), so no store holds the recording against a claim
 * the caller named. `verify` reads the provider of its write through this too.
 *
 * @throws {Error} the directory named resolves to a name outside UTF-8, or the session moved while it ran (relocated)
 */
export function claimedSession(
  plugin: Pick<Harness, "session">,
  given: string | undefined,
  session: SessionDocument,
): ClaimedSession {
  const chosen = workspaceOf(given, session.trajectory);
  if (chosen.source !== "given") return { workspace: chosen, session };

  const path = claimedDirectory(chosen.path, "name a workspace whose resolved path is UTF-8");

  return { workspace: { ...chosen, path }, session: relocated(plugin, session, path) };
}

// The write proper, into the home made. The profile is the one under the model the document names, the probe name
// when it names none, a label read under the first of its ids whose profile is stored, since the ids' profiles
// record the label alike and a write runs nothing (`record`); the store reads one under each string its request
// index records through `under`.
async function written(
  options: ToOptions,
  harness: BoundHarness,
  given: SessionDocument,
  home: string,
  notice: Notice,
): Promise<ToResult> {
  const fence = options.fence ?? "auto";
  const { workspace, session } = claimedSession(harness.plugin, options.workspace, given);
  const model = requestModelOf(undefined, session.trajectory);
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
    model,
  );
  const { provider, model: spelled } = underCaller(session, reduced, () =>
    sessionProvider(
      harness.plugin,
      reduced.document,
      { home, userHome, workspace: workspace.path },
      model,
    ),
  );
  const profile = await profileFor(
    harness,
    spelled ?? PROBE_MODEL,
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
    { drop: options.dropUnsupported === true, model },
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
