import { setIn } from "@thi.ng/paths";
import { uniq } from "es-toolkit";
import { rootTrajectory, UnwritableDocumentError } from "../../atif/document/model.ts";
import type { AtifTrajectory } from "../../atif/document/records.ts";
import { type Harness, writeSession } from "../../harnesses/contract/harness/harness.ts";
import {
  claimFault,
  movedSession,
  normalizedClaim,
  type Placement,
  type SessionDocument,
} from "../../harnesses/contract/records/records.ts";
import type { UnsupportedField } from "../../harnesses/contract/walk/walk.ts";
import { PROBE_MODEL } from "../../profile/store/records.ts";
import type { HarnessId } from "../../request/records.ts";
import type { FenceChoice } from "../../sandbox/fence/select/records.ts";
import { placementOf } from "../../sandbox/process/placement.ts";
import { claimedDirectory, madeDirectory, unmade } from "../../shared/fs.ts";
import { fieldPath } from "../../shared/json.ts";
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

/**
 * The cwd the trajectory's first environment records, which the session claims, as recorded (the placement built
 * over it normalizes the claim once, `normalizedClaim`; the result keeps the spelling); none where it records none
 * or an empty one. One that is relative or holds a `..` segment is refused by its field, since the links on the way
 * are the kernel's to resolve.
 *
 * @throws {UnwritableDocumentError} the recorded cwd is relative or holds a `..` segment, named by its field
 */
export function recordedCwd(document: AtifTrajectory): string | undefined {
  const cwd = rootTrajectory(document).trajectory.environments?.[0]?.cwd;
  if (cwd === undefined || cwd === "") return undefined;

  const fault = claimFault(cwd);
  if (fault !== undefined) {
    throw new UnwritableDocumentError(`the recorded cwd ${fault}`, {
      path: fieldPath("environments", 0, "cwd"),
    });
  }

  return cwd;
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

// The document as the harness would have recorded it at `to` in place of `from`, a cwd its trajectories record
// (none where they record none): every environment recording `from` moved there, then the rows the store keeps the
// session's cwd in beyond the environments (the plug-in's `relocate`, which runs whether or not the trajectories
// record one).
function movedTo(
  plugin: Pick<Harness, "session">,
  session: SessionDocument,
  from: string | undefined,
  to: string,
): SessionDocument {
  const { trajectory } = session;
  const moved =
    from === undefined
      ? trajectory
      : trajectory.trajectories.reduce(
          (document, record, index) =>
            (record.trajectory.environments ?? []).reduce(
              (inner, environment, at) =>
                environment.cwd === from
                  ? setIn(
                      inner,
                      ["trajectories", index, "trajectory", "environments", at, "cwd"],
                      to,
                    )
                  : inner,
              document,
            ),
          trajectory,
        );
  const relocatedSession = { ...session, trajectory: moved };

  return plugin.session.relocate?.(relocatedSession, from, to) ?? relocatedSession;
}

/**
 * The document as the harness would have recorded it at `cwd`, the directory a caller named (movedTo). A document
 * whose trajectories record more than one cwd is a session that moved while it ran, which no measurement covers,
 * so it is refused by name.
 *
 * @throws {Error} the trajectories record more than one cwd, or the plug-in's rows say the session moved
 */
function relocated(
  plugin: Pick<Harness, "session">,
  session: SessionDocument,
  cwd: string,
): SessionDocument {
  const distinct = uniq(recordedCwds(session.trajectory));
  if (distinct.length > 1) throw new Error(movedSession(distinct));

  return movedTo(plugin, session, distinct[0], cwd);
}

// Every cwd the document records spelled as a claim is (`normalizedClaim`: a trailing or repeated separator spelled
// away), in place, each distinct directory kept as its own, and the rows the store keeps a directory in beyond the
// environments respelled the same way, each on its own (the plug-in's `respell`), so the walk finds the rows and
// the environments agreeing and a session that moved while it ran stays a moved one; a relative spelling or a `..`
// refuses by name. The one change an unnamed write makes to the recording.
function normalizedCwds(
  plugin: Pick<Harness, "session">,
  session: SessionDocument,
): SessionDocument {
  const trajectory = session.trajectory.trajectories.reduce(
    (document, record, index) =>
      (record.trajectory.environments ?? []).reduce((inner, environment, at) => {
        const { cwd } = environment;
        if (cwd === undefined || cwd === "") return inner;

        const spelled = normalizedClaim(cwd);

        return spelled === cwd
          ? inner
          : setIn(inner, ["trajectories", index, "trajectory", "environments", at, "cwd"], spelled);
      }, document),
    session.trajectory,
  );
  const spelled = trajectory === session.trajectory ? session : { ...session, trajectory };

  return plugin.session.respell?.(spelled, (directory) => normalizedClaim(directory)) ?? spelled;
}

/** The session as `to` writes it, the workspace it claims as spelled, and the claim both the relocation and the placement take. */
export interface ClaimedSession {
  readonly workspace: Workspace;
  readonly claim: string;
  readonly session: SessionDocument;
}

/**
 * The session as `to` writes it under the directory `given`: the workspace claimed (workspaceOf; a directory the
 * caller names held as the kernel reaches it, a recording's cwd and the process's claimed as spelled), the claim,
 * that workspace normalized once whatever its source (`normalizedClaim`; a relative spelling or a `..` refused by
 * name, `claimFault`), the one spelling the placement is built over and the written document carries, and the
 * document itself: with a directory named, relocated to the claim as the harness would have recorded it there
 * (relocated, one recorded cwd or the refusal by name); with none named, as recorded, every cwd spelled as the
 * claim is and the store's own rows respelled beside them (normalizedCwds), so the walk's cwd is the placement's
 * workspace and a moved session stays one.
 * `verify` reads the provider of its write through this too.
 *
 * @throws {Error} the directory named resolves to a name outside UTF-8, a claim is relative or holds a `..`
 *   segment, or the session moved while it ran under a named directory (relocated)
 */
export function claimedSession(
  plugin: Pick<Harness, "session">,
  given: string | undefined,
  session: SessionDocument,
): ClaimedSession {
  const chosen = workspaceOf(given, session.trajectory);
  if (chosen.source !== "given") {
    return {
      workspace: chosen,
      claim: normalizedClaim(chosen.path),
      session: normalizedCwds(plugin, session),
    };
  }

  const path = claimedDirectory(chosen.path, "name a workspace whose resolved path is UTF-8");
  const claim = normalizedClaim(path);

  return { workspace: { ...chosen, path }, claim, session: relocated(plugin, session, claim) };
}

/**
 * The placement `to` writes under, resolved as every operation resolves its placement (`placementOf`, the claim its
 * tree, since `to` lays no request tree): the harness home `home` (made, or the caller's), the user home the caller
 * named, as the kernel resolves it (the harness home with none), and `claim`, the session's as `claimedSession`
 * settled it, the same spelling the document was relocated to, so the store's admission and every reader of the
 * record see one spelling while the result keeps the claim as given (a recorded cwd that is relative or holds a
 * `..` segment refused as it is read, `recordedCwd`). The one value the provider's resolution, the writer's walk and
 * the write read the placement through, and what verify's `to` step reads its provider under.
 *
 * @throws {Error} a named user home is no directory, or a path resolves outside UTF-8
 */
export async function toPlacement(
  plugin: Harness,
  home: string,
  givenUserHome: string | undefined,
  claim: string,
): Promise<Placement & AsyncDisposable> {
  return placementOf(plugin, {
    kind: "owned",
    home,
    ...(givenUserHome === undefined ? {} : { userHome: givenUserHome }),
    claim,
  });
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
  const { workspace, claim, session } = claimedSession(harness.plugin, options.workspace, given);
  const model = requestModelOf(undefined, session.trajectory);
  await using placement = await toPlacement(harness.plugin, home, options.userHome, claim);
  // The profile under the provider the session runs under, read on the document as the store will write it (a
  // provider the walk drops names none) the way `request` and verify's ensure read it (sessionProvider: the plug-in
  // resolves the root as its launcher would launch it, and an identity it builds no profile under refuses here,
  // before anything is written), so the three consume one key; the store spells any provider as given. The
  // resolution reads the one placement `to` writes under, whose tree is the claimed directory itself: `to` lays no
  // request tree. A refusal on the reduction is named in the caller's coordinates.
  const reduced = reducedForProvider(
    harness.plugin,
    session,
    placement,
    options.dropUnsupported === true,
    model,
  );
  const { provider, model: spelled } = underCaller(session, reduced, () =>
    sessionProvider(harness.plugin, reduced.document, placement, model),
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
