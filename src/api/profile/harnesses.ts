// The plug-ins as the operations reach them: listed with the version on PATH, a reference settled against this
// machine, the binary of a settled version, the one on PATH where the reference names it or the cache's fetched
// one, and its profile read or built on first use; the cache's inventory is listed apart, so a plug-in is found
// without reading the cache. The plug-in itself never leaves src/api/, and nothing here remembers the machine
// between calls: a caller settles once and passes the settled harness to each operation.

import { noop, uniq } from "es-toolkit";
import {
  rootModelName,
  rootModelProvider,
  UnwritableDocumentError,
} from "../../atif/document/model.ts";
import type { AtifTrajectory } from "../../atif/document/records.ts";
import {
  type Harness as Plugin,
  type ProfilesUnder,
  type Reduced,
  type RequestModel,
  recordedRoot,
  refusedProvider,
  settleVersion,
  withDropped,
} from "../../harnesses/contract/harness/harness.ts";
import { HARNESSES, harnessNamed } from "../../harnesses/contract/harness/registry.ts";
import type { Placement, SessionDocument } from "../../harnesses/contract/records/records.ts";
import {
  type Binary,
  type HarnessRef,
  printHarnessRef,
} from "../../harnesses/contract/records/records.ts";
import { type Removed, removalOf, stripFields } from "../../harnesses/contract/walk/paths.ts";
import { refusalOf, UnsupportedFieldsError } from "../../harnesses/contract/walk/walk.ts";
import { buildProfile } from "../../profile/build/build.ts";
import { cachedBinary, fetchedBinaries } from "../../profile/store/binaries.ts";
import { storedState } from "../../profile/store/digest.ts";
import {
  cacheRoot,
  changedClause,
  type LabelRule,
  type Profile,
  type ProfileKey,
  profilePath,
} from "../../profile/store/records.ts";
import {
  describeKey,
  keptProfiles,
  storedModel,
  storedProfiles,
  writeProfile,
} from "../../profile/store/store.ts";
import type { HarnessId } from "../../request/records.ts";
import type { FenceChoice } from "../../sandbox/fence/select/records.ts";
import { messageOf, UnservedVersionError } from "../../shared/error.ts";

/** A line of progress an operation reports while it runs: a binary fetched into the cache, a profile built on first use. */
export type Notice = (line: string) => void;

/** The notice an operation uses when the caller gave none. */
export const SILENT: Notice = noop;

/** What probing a plug-in's binary here found: a version installed, none, or a probe that failed, with its message. */
export type BinaryState =
  | { readonly state: "installed"; readonly version: string }
  | { readonly state: "absent" }
  | { readonly state: "failed"; readonly message: string };

/** One plug-in, the version it is verified at, and the state of its binary here. */
export interface HarnessStatus {
  readonly name: string;
  readonly verified: string;
  readonly binary: BinaryState;
}

/** What the cache holds: the keys a profile is stored under, the keys `profile build` with `keep` left evidence under, and the versions a fetched binary is cached for. */
export interface Inventory {
  readonly profiles: readonly ProfileKey[];
  readonly kept: readonly ProfileKey[];
  readonly binaries: readonly HarnessId[];
}

/** A reference to settle. */
export interface ResolveHarnessOptions {
  readonly harness: HarnessRef;
}

/**
 * A reference settled against this machine: the version it means, and the binary on PATH where the reference takes
 * it from there (`@installed`, or a version that binary reports); none where the version is the cache's, fetched on
 * the first need. The operations that run or read a version take one, so a caller settles once and passes it on.
 */
export interface ResolvedHarness extends HarnessId {
  readonly binary: Binary | undefined;
}

/** A settled harness bound to the plug-in it names, made once at an operation's entry and passed to every helper that reads both. */
export interface BoundHarness {
  readonly resolved: ResolvedHarness;
  readonly plugin: Plugin;
}

/** A settled record that names a binary of another version than its own, which no settle produces. */
export class MismatchedHarnessError extends Error {
  readonly harness: HarnessId;
  readonly binary: Binary;

  constructor(harness: HarnessId, binary: Binary) {
    super(
      `${printHarnessRef(harness)} settled with a binary of version ${binary.version} at ${binary.path}; a settled harness carries a binary of its own version or none`,
    );
    this.name = "MismatchedHarnessError";
    this.harness = harness;
    this.binary = binary;
  }
}

/** A notice that says each distinct line to `notice` once and drops a line said before. */
export function saidOnce(notice: Notice): Notice {
  const said = new Set<string>();

  return (line) => {
    if (said.has(line)) return;
    said.add(line);
    notice(line);
  };
}

/** The version a settled harness names, without the binary: what a result reports. */
export function harnessId(resolved: ResolvedHarness): HarnessId {
  return { name: resolved.name, version: resolved.version };
}

/**
 * The settled harness bound to the plug-in it names, the boundary every operation passes once at its entry: the
 * binary it carries, if any, is of its version.
 *
 * @throws {Error} no plug-in has the name
 * @throws {MismatchedHarnessError} the binary is of another version
 */
export function bindHarness(resolved: ResolvedHarness): BoundHarness {
  if (resolved.binary !== undefined && resolved.binary.version !== resolved.version) {
    throw new MismatchedHarnessError(harnessId(resolved), resolved.binary);
  }

  return { resolved, plugin: harnessNamed(resolved.name) };
}

/**
 * Settle a reference against this machine: a bare name is the verified version, with PATH unread; `@installed` the
 * binary on PATH at the version it reports; `@<version>` that version, the binary on PATH when it reports it.
 *
 * @throws {Error} the reference names no plug-in, names `@installed` with no binary on PATH, or names `latest`, which
 *   only `profile build` settles; either refusal names the verified version
 */
export async function resolveHarness(options: ResolveHarnessOptions): Promise<ResolvedHarness> {
  const ref = options.harness;
  const plugin = harnessNamed(ref.name);

  return { name: ref.name, ...(await settleVersion(plugin, ref)) };
}

/**
 * The settled version's binary: the one on PATH the settle took, else the cache's, fetched there on the first call
 * that needs it, `notice` hearing the fetch.
 *
 * @throws {Error} the fetch failed: the message names the version, the plug-in's own failure, and, unless the registry
 *   serves no such version, the `profile build --rebuild` that fetches it ahead of a run; nothing of the fetch stays
 *   in the cache
 */
export async function binaryFor(harness: BoundHarness, notice: Notice): Promise<Binary> {
  const { resolved, plugin } = harness;
  if (resolved.binary !== undefined) return resolved.binary;

  try {
    return await cachedBinary(plugin, resolved.version, cacheRoot(process.env), notice);
  } catch (error) {
    const failed = `the ${printHarnessRef(resolved)} binary could not be fetched: ${messageOf(error)}`;
    // A version the registry does not serve fails the same way on every try, so no retry is promised; otherwise the
    // spelling that fetches again under the cache choice: the bare name at the verified version, since an explicit
    // version would take a binary on PATH; --rebuild, since a standing profile builds nothing and fetches nothing.
    if (error instanceof UnservedVersionError) throw new Error(failed, { cause: error });

    const spelled =
      resolved.version === plugin.lines.current ? plugin.name : printHarnessRef(resolved);
    throw new Error(
      `${failed}; \`verbatim profile build ${spelled} --rebuild\` fetches it ahead of the next run`,
      { cause: error },
    );
  }
}

/**
 * A session's provider as a request reads it: the one the plug-in resolves the root under, the profile key's (none
 * for the launcher's own, or an identity the plug-in builds no profile under), and the string the request runs
 * under as the plug-in reads the request's model (ResolvedSession.model; the model as settled for a plug-in without
 * the hook), none where the request names none.
 */
export interface SessionProvider {
  readonly resolved: string | undefined;
  readonly provider: string | undefined;
  readonly model: string | undefined;
}

/**
 * The document as the store would write it, less what its walk refuses where the caller asked for the drop (the walk
 * settled to its fixed point, as `reduceSession` settles it), with the fields dropped and the removal map a refusal
 * on the reduction is read back to the caller's coordinates through; the document whole where nothing is dropped.
 * The provider a session runs under is read off this, as `request` and `to` write it.
 *
 * @throws {Error} the walk named a path the document does not hold, the writer's defect
 */
export function reducedForProvider(
  plugin: Plugin,
  session: SessionDocument,
  placement: Placement,
  drop: boolean,
  model?: RequestModel,
): Reduced {
  const { trajectory } = session;
  const refusal = drop
    ? refusalOf(plugin.name, trajectory, (reduced) =>
        plugin.session.walk({ ...session, trajectory: reduced }, placement, model),
      )
    : undefined;
  if (refusal === undefined) return { document: session, dropped: [], removed: new Map() };

  const { document, removed } = stripFields(trajectory, refusal.paths);

  return { document: { ...session, trajectory: document }, dropped: refusal.fields, removed };
}

/**
 * A refusal's coordinates on the caller's document: a derive raised it on the document as `written`, less what
 * the write `removed`; a class that carries a path is built again around the caller's spelling of it on `given`,
 * read back through the removals as every origin is; a refusal whose path is `original`, spelled on the caller's
 * document before the drop, a refusal with no path, and any other error are as given.
 */
export function callerCoordinates(
  given: AtifTrajectory,
  written: AtifTrajectory,
  removed: Removed,
  error: unknown,
): unknown {
  const toCaller = removalOf(removed).pathBefore(given, written);
  if (error instanceof UnsupportedFieldsError) {
    const fields = error.fields.map((field) => ({ ...field, path: toCaller(field.path) }));

    return new UnsupportedFieldsError(error.harness, fields, error.of);
  }

  if (error instanceof UnwritableDocumentError && error.path !== undefined && !error.original) {
    const path = toCaller(error.path);

    return new UnwritableDocumentError(error.why, { harness: error.harness, path });
  }

  return error;
}

/** `work` on a reduction, its refusal read back to the caller's coordinates through the removal map, what the drop removed carried with it: `request` and `to` read a session's provider through it. */
export function underCaller<T>(given: SessionDocument, reduced: Reduced, work: () => T): T {
  try {
    return work();
  } catch (error) {
    throw withDropped(
      callerCoordinates(given.trajectory, reduced.document.trajectory, reduced.removed, error),
      reduced.dropped,
    );
  }
}

/**
 * The request's model, settled once on the document as given, before any drop: the caller's `given` where named,
 * else the document's own name with the record that spelled it (rootModelName); none where neither names one.
 */
export function requestModelOf(
  given: string | undefined,
  trajectory: AtifTrajectory,
): RequestModel | undefined {
  if (given !== undefined) return { source: "given", name: given };

  const own = rootModelName(trajectory);

  return own === undefined ? undefined : { source: "document", ...own };
}

/**
 * The provider a session runs under `placement`, as the write, the launch and the derive read it: the root's
 * provider with its source as the plug-in's `underProviders` settles it (a plug-in without the hook names its
 * root's own record, rootModelProvider), the identity whose profile serves it as `profileProvider` says, else the
 * provider itself, and the profile key's normalization of that identity (namedProvider). The placement is the one
 * the operation runs in, the api's to resolve once (a request's, `to`'s, a verify step's): its configuration reads
 * the workspace's files under the tree bound at the claim, as the derive reads them.
 *
 * `model` is the request's model as requestModelOf settled it on the document as given, before any drop; none
 * means the document names none.
 *
 * A refusal of the provider or its entry is built from the root's source (the contract's refusedProvider), one of
 * the settled model's selection from the model itself (refusedRequested): the caller's argument a usage error,
 * the document's own at the record that spelled it, in the document's own coordinates. A plug-in that answers the
 * hook and resolves an identity it builds no profile under refuses here.
 *
 * @throws as the plug-in's `underProviders` and `profileProvider`, and as `refusedProvider` for a resolved identity
 *   the plug-in builds no profile under
 */
export function sessionProvider(
  plugin: Plugin,
  session: SessionDocument,
  placement: Placement,
  model: RequestModel | undefined,
): SessionProvider {
  const resolution = plugin.session.underProviders?.(session, placement, model);
  const root =
    resolution === undefined
      ? recordedRoot(rootModelProvider(session.trajectory))
      : resolution.root;
  const served =
    root === undefined
      ? undefined
      : (plugin.profileProvider?.(root, placement, model) ?? root.provider);
  const provider = namedProvider(plugin, served);
  if (
    plugin.session.underProviders !== undefined &&
    root !== undefined &&
    served !== undefined &&
    provider === undefined &&
    served !== plugin.ownProvider
  ) {
    throw refusedProvider(
      plugin.name,
      root.source,
      `the session runs under ${served}, which ${plugin.name} builds no profile under; the request has no shape to derive`,
    );
  }

  // An empty provider a plug-in without the hook reads off its root is none, the walk's refusal by path.
  return {
    resolved: root === undefined || root.provider === "" ? undefined : root.provider,
    provider,
    model: resolution === undefined ? model?.name : resolution.model,
  };
}

/**
 * The provider a written session runs under as the profile key reads it: none where none is named, where the
 * launcher's own is, or where the plug-in declares no profile under the name; the launcher decides the shape for
 * such a name, `underProviders` having refused before one it cannot launch under.
 */
function namedProvider(
  plugin: Pick<Plugin, "providers" | "ownProvider">,
  named: string | undefined,
): string | undefined {
  if (named === undefined || named === plugin.ownProvider) return undefined;

  return plugin.providers?.some((provider) => provider.id === named) === true ? named : undefined;
}

/**
 * A provider a command names, held to the plug-in's declared ones at the boundary, so no profile is built or read
 * under an identity `request` never selects; none when none is named, or the launcher's own is.
 *
 * @throws {Error} the plug-in declares no such provider
 */
export function declaredProvider(
  plugin: Pick<Plugin, "name" | "providers" | "ownProvider">,
  provider: string | undefined,
): string | undefined {
  if (provider === undefined || provider === plugin.ownProvider) return undefined;

  const declared = (plugin.providers ?? []).map((own) => own.id);
  if (declared.includes(provider)) return provider;

  const list = declared.length === 0 ? "none" : declared.join(", ");
  throw new Error(
    `${plugin.name} declares no provider ${provider} to build a profile under; it declares ${list}`,
  );
}

/**
 * The stored profile under `key`, a key already resolved (`profileFor` resolves a string through the stored table
 * first; a caller that resolved it itself comes here), built on first use from the version's binary (`binaryFor`),
 * the build resolving a string the table did not through its own listing under `rule`; one built under other probe
 * suites, slot rules, declared leaves, or derive rules, or a file the current build does not read as a profile, is
 * unproven and rebuilt the same way, the notice naming the file replaced.
 *
 * @throws {AmbiguousLabelError} under `run`, the build's listing shows several ids under the key's string
 * @throws {Error} the binary could not be fetched, or the build failed
 */
export async function profileAt(
  harness: BoundHarness,
  key: ProfileKey,
  fence: FenceChoice,
  notice: Notice,
  rule: LabelRule,
): Promise<Profile> {
  const { plugin } = harness;
  const root = cacheRoot(process.env);
  const stored = await storedState(root, key, plugin);
  if (stored.state === "standing") return stored.profile;

  const path = profilePath(root, key);
  const ref = describeKey(key);
  notice(
    stored.state === "absent"
      ? `building the profile of ${ref} on first use`
      : `${changedClause(stored.changed)} since the profile of ${ref} was built; rebuilding ${path}`,
  );
  const binary = await binaryFor(harness, notice);
  const profile = await buildProfile({
    plugin,
    binary,
    model: key.model,
    ...(key.provider === undefined ? {} : { provider: key.provider }),
    fence,
    notice,
    rule,
  });
  await writeProfile(root, profile);

  return profile;
}

/**
 * The stored profile of the version under `asked` and `provider`, as `profileAt` reads or builds it under the key
 * `asked` resolves to: a label the harness shows an id under reads the id's profile (`storedModel`, under `rule`), a
 * build the read runs resolving it itself, so the profile's own `model` is the string the caller goes by.
 *
 * @throws {AmbiguousLabelError} under `run`, the version's stored table or the build's listing shows several ids
 *   under the string
 * @throws {Error} the binary could not be fetched, or the build failed
 */
export async function profileFor(
  harness: BoundHarness,
  asked: string,
  fence: FenceChoice,
  notice: Notice,
  rule: LabelRule,
  provider?: string,
): Promise<Profile> {
  const id = harnessId(harness.resolved);
  const key: ProfileKey = {
    harness: id,
    model: await storedModel(cacheRoot(process.env), id, asked, notice, rule, provider),
    ...(provider === undefined ? {} : { provider }),
  };

  return profileAt(harness, key, fence, notice, rule);
}

/**
 * The read of the profiles under the model strings a plug-in names (a store's writer's from its records, a derive's
 * from `namedModels`), bound to the settled harness: `own`, the document's own profile, stands for its string, and
 * every other is read or built once as `profileFor` does under the same provider.
 *
 * @throws as `profileFor` throws, at the first string whose profile could not be built
 */
export function profilesUnder(
  harness: BoundHarness,
  own: Profile,
  fence: FenceChoice,
  notice: Notice,
  rule: LabelRule,
  provider?: string,
): ProfilesUnder {
  return async (models) => {
    const recorded = new Map<string, Profile>();
    for (const model of uniq(models)) {
      const profile =
        model === own.model ? own : await profileFor(harness, model, fence, notice, rule, provider);
      recorded.set(model, profile);
    }

    return recorded;
  };
}

// One plug-in's probe never ends the listing: a binary on PATH that fails --version is that row's state.
async function probed(plugin: Plugin): Promise<BinaryState> {
  try {
    const binary = await plugin.launch.binary();

    return binary === undefined
      ? { state: "absent" }
      : { state: "installed", version: binary.version };
  } catch (error) {
    return { state: "failed", message: messageOf(error) };
  }
}

/** The name of every plug-in verbatim ships, in registry order: what a plain `profile build` builds, each at its verified version. */
export const HARNESS_NAMES: readonly string[] = HARNESSES.map((plugin) => plugin.name);

/** Every plug-in in registry order with its verified version and the state of its binary here; the cache is not read. */
export async function harnesses(): Promise<readonly HarnessStatus[]> {
  const statuses: HarnessStatus[] = [];
  for (const plugin of HARNESSES) {
    statuses.push({
      name: plugin.name,
      verified: plugin.lines.current,
      binary: await probed(plugin),
    });
  }

  return statuses;
}

/** What the cache holds, by plug-in in registry order and version in sorted order. */
export async function inventory(): Promise<Inventory> {
  const root = cacheRoot(process.env);
  const profiles: ProfileKey[] = [];
  const kept: ProfileKey[] = [];
  const binaries: HarnessId[] = [];

  for (const { name } of HARNESSES) {
    profiles.push(...(await storedProfiles(root, name)));
    kept.push(...(await keptProfiles(root, name)));
    binaries.push(...(await fetchedBinaries(root, name)));
  }

  return { profiles, kept, binaries };
}
