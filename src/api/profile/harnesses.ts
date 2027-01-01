// The plug-ins as the operations reach them: listed with the installed version, a reference settled against this
// machine, the binary of a settled version, installed or the cache's fetched one, and its profile read or built on
// first use; the cache's inventory is listed apart, so a plug-in is found without reading the cache. The plug-in
// itself never leaves src/api/, and nothing here remembers the machine between calls: a caller settles once and
// passes the settled harness to each operation.

import { noop, uniq } from "es-toolkit";
import { rootModelProvider, UnwritableDocumentError } from "../../atif/document/model.ts";
import type { AtifTrajectory } from "../../atif/document/records.ts";
import {
  installedVersion,
  type Harness as Plugin,
  type ProfilesUnder,
  type Reduced,
  verifiedClause,
  withDropped,
} from "../../harnesses/contract/harness/harness.ts";
import { HARNESSES, harnessNamed } from "../../harnesses/contract/harness/registry.ts";
import type { SessionDocument, SessionTarget } from "../../harnesses/contract/records/records.ts";
import {
  type Binary,
  type HarnessRef,
  printHarnessRef,
} from "../../harnesses/contract/records/records.ts";
import { type Removed, removalOf, stripFields } from "../../harnesses/contract/walk/paths.ts";
import { refusalOf, UnsupportedFieldsError } from "../../harnesses/contract/walk/walk.ts";
import { buildProfile, storedState } from "../../profile/build/build.ts";
import { cachedBinary, fetchedBinaries } from "../../profile/store/binaries.ts";
import {
  type CacheRoot,
  cacheRoot,
  changedClause,
  idsUnder,
  type LabelRule,
  labelNotice,
  modelUnder,
  type Profile,
  type ProfileKey,
  profilePath,
} from "../../profile/store/records.ts";
import {
  describeKey,
  keptProfiles,
  MissingProfileError,
  StaleProfileError,
  storedLabels,
  storedProfile,
  storedProfiles,
  UnreadableProfileError,
  writeProfile,
} from "../../profile/store/store.ts";
import type { HarnessId } from "../../request/records.ts";
import type { FenceChoice } from "../../sandbox/fence/select/records.ts";
import { messageOf } from "../../shared/error.ts";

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
 * A reference settled against this machine: the version it means, and the installed binary when it is of that
 * version. The operations that run or read a version take one, so a caller settles once and passes it on.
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
 * Settle a reference against this machine: no version means the installed binary's.
 *
 * @throws {Error} the reference names no plug-in, names no version with no binary installed, or names `latest`,
 * which only `profile build` settles; either refusal names the verified version
 */
export async function resolveHarness(options: ResolveHarnessOptions): Promise<ResolvedHarness> {
  const ref = options.harness;
  const plugin = harnessNamed(ref.name);
  const installed = await plugin.launch.binary();

  if (ref.version === undefined) {
    return { name: ref.name, version: installedVersion(plugin, installed), binary: installed };
  }

  if (ref.version === "latest") {
    throw new Error(
      `@latest is settled by profile build; run \`verbatim profile build ${ref.name}@latest\`, then name the version it prints; ${verifiedClause({ name: plugin.name, version: plugin.lines.current })}`,
    );
  }

  const binary = installed?.version === ref.version ? installed : undefined;

  return { name: ref.name, version: ref.version, binary };
}

/**
 * The installed binary of the settled version, or the cache's fetched one, fetched there on the first call that
 * needs it.
 *
 * @throws {Error} the fetch failed
 */
export async function binaryFor(harness: BoundHarness, notice: Notice): Promise<Binary> {
  const { resolved, plugin } = harness;
  if (resolved.binary !== undefined) return resolved.binary;

  return cachedBinary(plugin, resolved.version, cacheRoot(process.env), notice);
}

/** A session's provider as a request reads it: the one the plug-in resolves the root under, and the profile key's (none for the launcher's own, or an identity the plug-in builds no profile under). */
export interface SessionProvider {
  readonly resolved: string | undefined;
  readonly provider: string | undefined;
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
  target: SessionTarget,
  drop: boolean,
): Reduced {
  const { trajectory } = session;
  const refusal = drop
    ? refusalOf(plugin.name, trajectory, (reduced) =>
        plugin.session.walk({ ...session, trajectory: reduced }, target),
      )
    : undefined;
  if (refusal === undefined) return { document: session, dropped: [], removed: new Map() };

  const { document, removed } = stripFields(trajectory, refusal.paths);

  return { document: { ...session, trajectory: document }, dropped: refusal.fields, removed };
}

/**
 * A refusal's coordinates on the caller's document: a derive raised it on the document as `written`, less what
 * the write `removed`; a class that carries a path is built again around the caller's spelling of it on `given`,
 * read back through the removals as every origin is; a refusal with no path and any other error are as given.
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

  if (error instanceof UnwritableDocumentError && error.path !== undefined) {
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
 * The provider a session runs under, read once for the write, the launch and the derive: the plug-in's
 * `underProviders` resolves the root as its launcher would launch it (a plug-in without it leaves the document as
 * given), the root's provider is read off the result (rootModelProvider), and the profile key normalizes it
 * (namedProvider). An empty provider is none here, the walk's refusal by path. A plug-in that answers the hook and
 * resolves an identity it builds no profile under refuses here, before any run, since no request of this plug-in
 * derives under the launcher's own for it.
 *
 * @throws {UnwritableDocumentError} as the plug-in's `underProviders`, and a resolved identity the plug-in builds no
 *   profile under
 */
export function sessionProvider(
  plugin: Plugin,
  session: SessionDocument,
  target: SessionTarget & { readonly tree?: string },
  model: string | undefined,
): SessionProvider {
  const resolvedSession = plugin.session.underProviders?.(session, target, model) ?? session;
  const named = rootModelProvider(resolvedSession.trajectory);
  const resolved = named === undefined || named.provider === "" ? undefined : named.provider;
  const provider = namedProvider(plugin, resolved);
  if (
    plugin.session.underProviders !== undefined &&
    named !== undefined &&
    resolved !== undefined &&
    provider === undefined &&
    resolved !== plugin.ownProvider
  ) {
    throw new UnwritableDocumentError(
      `the session runs under ${resolved}, which ${plugin.name} builds no profile under; the request has no shape to derive`,
      { harness: plugin.name, path: named.path },
    );
  }

  return { resolved, provider };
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

// The id a writer reads a label under: the first of its ids with a profile stored under `provider`, else the first.
// A file the current build does not read as a profile is none stored: the read under the id it ends at rebuilds or
// refuses it as it does for any key.
async function recordedUnder(
  root: CacheRoot,
  harness: HarnessId,
  ids: readonly [string, ...string[]],
  provider: string | undefined,
): Promise<string> {
  for (const model of ids) {
    const key = { harness, model, ...(provider === undefined ? {} : { provider }) };
    try {
      if ((await storedProfile(root, key)) !== undefined) return model;
    } catch (error) {
      if (!(error instanceof UnreadableProfileError)) throw error;
    }
  }

  return ids[0];
}

/**
 * The model string a read of the store under `asked` goes by: the string itself, or the id the version's stored
 * table shows it as a label of (`storedLabels`), under `rule` where the table shows several; the notice says so
 * where it moved. With no profile of the version stored the string stands as asked, and a build the read then runs
 * resolves it through the binary's own listing under the same rule, so the profile comes back under the id either
 * way.
 *
 * @throws {AmbiguousLabelError} under `run`, the table shows several ids under the string
 */
export async function storedModel(
  harness: HarnessId,
  asked: string,
  notice: Notice,
  rule: LabelRule,
  provider?: string,
): Promise<string> {
  const root = cacheRoot(process.env);
  const labels = await storedLabels(root, harness);
  const model =
    rule === "run"
      ? modelUnder(harness, labels, asked, rule)
      : await recordedUnder(root, harness, idsUnder(labels, asked), provider);
  if (model !== asked) notice(labelNotice(harness, asked, model));

  return model;
}

/**
 * The stored profile of the version under `asked` and `provider`, built under them on first use when the binary is
 * installed; one built under other probe suites, slot rules, declared leaves, or derive rules, or a file the current
 * build does not read as a profile, is unproven and rebuilt the same way, the notice naming the file replaced. A
 * label the harness shows an id under reads the id's profile (`storedModel`, under `rule`), a build the read runs
 * resolving it itself, so the profile's own `model` is the string the caller goes by.
 *
 * @throws {AmbiguousLabelError} under `run`, the version's stored table or the build's listing shows several ids
 *   under the string
 * @throws {MissingProfileError} no profile is stored under the key and no binary of that version is installed
 * @throws {StaleProfileError} the stored profile was built under other probe suites, slot rules, declared leaves, or
 *   derive rules, or is no profile the current build reads, and no binary of that version is installed
 */
export async function profileFor(
  harness: BoundHarness,
  asked: string,
  fence: FenceChoice,
  notice: Notice,
  rule: LabelRule,
  provider?: string,
): Promise<Profile> {
  const { resolved, plugin } = harness;
  const root = cacheRoot(process.env);
  const id = harnessId(resolved);
  const key: ProfileKey = {
    harness: id,
    model: await storedModel(id, asked, notice, rule, provider),
    ...(provider === undefined ? {} : { provider }),
  };
  const stored = await storedState(root, key, plugin);
  if (stored.state === "standing") return stored.profile;

  const path = profilePath(root, key);
  if (resolved.binary === undefined) {
    throw stored.state === "absent"
      ? new MissingProfileError(key, path)
      : new StaleProfileError(key, path, stored.changed);
  }

  const ref = describeKey(key);
  notice(
    stored.state === "absent"
      ? `building the profile of ${ref} on first use`
      : `${changedClause(stored.changed)} since the profile of ${ref} was built; rebuilding ${path}`,
  );
  const profile = await buildProfile({
    plugin,
    binary: resolved.binary,
    model: key.model,
    ...(provider === undefined ? {} : { provider }),
    fence,
    notice,
    rule,
  });
  await writeProfile(root, profile);

  return profile;
}

/**
 * The read of the profiles under the model strings a plug-in names (a store's writer's from its records, a derive's
 * from `namedModels`), bound to the settled harness: `own`, the document's own profile, stands for its string, and
 * every other is read or built once as `profileFor` does under the same provider.
 *
 * @throws as `profileFor` throws, at the first string with no profile stored and no binary to build one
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
