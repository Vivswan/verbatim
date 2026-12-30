// The plug-ins as the operations reach them: listed with the installed version, a reference settled against this
// machine, the binary of a settled version held for one run, and its profile read or built on first use; the cache's
// inventory is listed apart, so a plug-in is found without reading the cache. The plug-in itself never leaves this
// folder, and nothing here remembers the machine between calls: a caller settles once and passes the settled harness
// to each operation.
import {
  type Binary,
  type HarnessRef,
  installedVersion,
  type Harness as Plugin,
  printHarnessRef,
} from "../harnesses/contract/records.ts";
import { HARNESSES, harnessNamed } from "../harnesses/contract/registry.ts";
import { buildProfile, builtUnder } from "../profile/build/build.ts";
import { temporaryBinary } from "../profile/build/prefetch.ts";
import { cacheRoot, type Profile, type ProfileKey, profilePath } from "../profile/store/records.ts";
import {
  keptProfiles,
  MissingProfileError,
  StaleProfileError,
  storedProfile,
  storedProfiles,
  writeProfile,
} from "../profile/store/store.ts";
import type { HarnessId } from "../request/records.ts";
import type { FenceChoice } from "../sandbox/fence/select/records.ts";
import { messageOf } from "../shared/error.ts";

/** A line of progress an operation reports while it runs: a binary fetched, a profile built on first use. */
export type Notice = (line: string) => void;

/** The notice an operation uses when the caller gave none. */
export const SILENT: Notice = () => {};

/** What probing a plug-in's binary here found: a version installed, none, or a probe that failed, with its message. */
export type BinaryState =
  | { readonly state: "installed"; readonly version: string }
  | { readonly state: "absent" }
  | { readonly state: "failed"; readonly message: string };

/** One plug-in and the state of its binary here. */
export interface HarnessStatus {
  readonly name: string;
  readonly binary: BinaryState;
}

/** What the cache holds: the keys a profile is stored under, and the keys `prefetch` with `keep` left a binary and evidence under. */
export interface Inventory {
  readonly profiles: readonly ProfileKey[];
  readonly kept: readonly ProfileKey[];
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

/** A binary to run, released when done: the installed one (nothing to release) or one fetched for the call. */
export type HeldBinary = Binary & AsyncDisposable;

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
 * The plug-in a settled harness names, the boundary every operation taking one passes: the binary it carries, if
 * any, is of its version.
 *
 * @throws {Error} no plug-in has the name
 * @throws {MismatchedHarnessError} the binary is of another version
 */
export function pluginOf(resolved: ResolvedHarness): Plugin {
  if (resolved.binary !== undefined && resolved.binary.version !== resolved.version) {
    throw new MismatchedHarnessError(harnessId(resolved), resolved.binary);
  }

  return harnessNamed(resolved.name);
}

/**
 * Settle a reference against this machine: no version means the installed binary's.
 *
 * @throws {Error} the reference names no plug-in, names no version with no binary installed, or names `latest`,
 * which only `prefetch` settles
 */
export async function resolveHarness(options: ResolveHarnessOptions): Promise<ResolvedHarness> {
  const ref = options.harness;
  const installed = await harnessNamed(ref.name).launch.binary();

  if (ref.version === undefined) {
    return { name: ref.name, version: installedVersion(ref, installed), binary: installed };
  }

  if (ref.version === "latest") {
    throw new Error(
      `@latest is settled by prefetch; run \`verbatim prefetch ${ref.name}@latest\`, then name the version it prints`,
    );
  }

  const binary = installed?.version === ref.version ? installed : undefined;

  return { name: ref.name, version: ref.version, binary };
}

/**
 * The installed binary of the settled version, or one fetched into a temp directory for this call.
 *
 * @throws {MismatchedHarnessError} the settled harness carries a binary of another version
 */
export async function heldBinary(resolved: ResolvedHarness, notice: Notice): Promise<HeldBinary> {
  const plugin = pluginOf(resolved);
  if (resolved.binary !== undefined)
    return { ...resolved.binary, [Symbol.asyncDispose]: async () => {} };

  notice(`no installed ${printHarnessRef(resolved)}; fetching it for this run`);
  return temporaryBinary(plugin, resolved.version);
}

/**
 * The stored profile of the version under `model`, built under that model on first use when the binary is installed;
 * one built under other probe suites or slot rules is unproven and rebuilt the same way.
 *
 * @throws {MissingProfileError} no profile is stored under the model and no binary of that version is installed
 * @throws {StaleProfileError} the stored profile was built under other probe suites or slot rules and no binary of
 *   that version is installed
 */
export async function profileFor(
  resolved: ResolvedHarness,
  model: string,
  fence: FenceChoice,
  notice: Notice,
): Promise<Profile> {
  const plugin = pluginOf(resolved);
  const root = cacheRoot(process.env);
  const key: ProfileKey = { harness: harnessId(resolved), model };
  const stored = await storedProfile(root, key);
  if (stored !== undefined && builtUnder(stored, plugin)) return stored;

  if (resolved.binary === undefined) {
    const path = profilePath(root, key);
    throw stored === undefined
      ? new MissingProfileError(key, path)
      : new StaleProfileError(key, path);
  }

  const ref = `${printHarnessRef(resolved)} under the model ${model}`;
  notice(
    stored === undefined
      ? `building the profile of ${ref} on first use`
      : `the probe suites or slot rules changed since the profile of ${ref} was built; rebuilding it`,
  );
  const profile = await buildProfile({
    plugin,
    binary: resolved.binary,
    model,
    fence,
    notice,
    env: process.env,
  });
  await writeProfile(root, profile);

  return profile;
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

/** Every plug-in in registry order with the state of its binary here; the cache is not read. */
export async function harnesses(): Promise<readonly HarnessStatus[]> {
  const statuses: HarnessStatus[] = [];
  for (const plugin of HARNESSES)
    statuses.push({ name: plugin.name, binary: await probed(plugin) });

  return statuses;
}

/** What the cache holds, by plug-in in registry order and version in sorted order. */
export async function inventory(): Promise<Inventory> {
  const root = cacheRoot(process.env);
  const profiles: ProfileKey[] = [];
  const kept: ProfileKey[] = [];

  for (const { name } of HARNESSES) {
    profiles.push(...(await storedProfiles(root, name)));
    kept.push(...(await keptProfiles(root, name)));
  }

  return { profiles, kept };
}
