// The profiles of one harness version, one per model string, the only thing the conversions read: made to exist by
// `profileBuild`, read by `profileShow`, and rebuilt and diffed against the stored one by `profileCheck`.
import { frequencies } from "@thi.ng/transducers";
import { uniq } from "es-toolkit";
import type { Harness } from "../../harnesses/contract/harness/harness.ts";
import { harnessNamed } from "../../harnesses/contract/harness/registry.ts";
import type { HarnessRef } from "../../harnesses/contract/records/records.ts";
import { checkProfile, type Drift } from "../../profile/build/check.ts";
import { concurrencyOf } from "../../profile/build/pool.ts";
import {
  buildProfiles,
  type ProfileBuildOutcome,
  type ProfileBuildOutcomes,
} from "../../profile/build/profiles.ts";
import type { SettingEntry, SettingsProfile } from "../../profile/settings/read/records.ts";
import {
  cacheRoot,
  type LabelRule,
  PROBE_MODEL,
  type Profile,
  type ProfileKey,
} from "../../profile/store/records.ts";
import { readProfile, storedModel } from "../../profile/store/store.ts";
import type { FenceChoice } from "../../sandbox/fence/select/records.ts";
import {
  binaryFor,
  bindHarness,
  declaredProvider,
  harnessId,
  type Notice,
  type ResolvedHarness,
  SILENT,
} from "./harnesses.ts";

/**
 * What a build runs with: a reference, since the build settles it itself (`latest` means the newest release, and
 * a version the reference takes from no binary on PATH is fetched), and the model strings to build under, the probe name when none is
 * given. `keep` keeps the probe's evidence of each build that runs under the cache's kept folder, a fetched binary
 * staying in the cache's binaries folder either way, and keeps nothing of a profile that stands; `rebuild` builds
 * even when a profile is present.
 */
export interface ProfileBuildOptions {
  readonly harness: HarnessRef;
  readonly models?: readonly string[];
  readonly provider?: string;
  readonly keep?: boolean;
  readonly rebuild?: boolean;
  readonly fence?: FenceChoice;
  readonly notice?: Notice;

  /** Hears each model's outcome in the models' order, each once it and the ones before it have settled, a later model that built reported after an earlier one failed, before the whole list returns. */
  readonly each?: (outcome: ProfileBuildOutcome) => void;

  /** How a string the plug-in's listing shows as a label of several ids builds: `run`, the default, refuses it; `record` builds the first id's, what `verify` asks for the writer's row. */
  readonly rule?: LabelRule;

  /**
   * How many sandboxes each build runs at once, a whole number of 1 or more: the fence's pool, one per fence for the
   * process, is made with this many permits at its first use, and a build asking another size of a pool already made
   * is refused; absent, the pool as it is, or the fence's cap at its first use.
   */
  readonly concurrency?: number;
}

/** What a check runs with: the settled harness whose stored profile under `model` (the probe name when absent; a label the version's stored table shows an id under, that id) and `provider` (the launcher's own when absent) is rebuilt and compared. */
export interface ProfileCheckOptions {
  readonly harness: ResolvedHarness;
  readonly model?: string;
  readonly provider?: string;
  readonly fence?: FenceChoice;
  readonly notice?: Notice;

  /** How many sandboxes the rebuild runs at once, under `ProfileBuildOptions.concurrency`'s rule. */
  readonly concurrency?: number;
}

/** What a check found for the key it ran for (the version, the model string, the provider half where one applies): the drift entries, and the report that prints them. */
export interface ProfileCheckResult extends Drift, ProfileKey {}

/** What a show reads: the settled harness whose stored profile under `model` (the probe name when absent; a label the version's stored table shows an id under, that id) and `provider` (the launcher's own when absent) is returned. */
export interface ProfileShowOptions {
  readonly harness: ResolvedHarness;
  readonly model?: string;
  readonly provider?: string;
}

/** The provider a command reads under, as a key's optional half: the one given, held to the plug-in's declared ones; an empty string is none. */
function keyProvider(
  plugin: Pick<Harness, "name" | "providers" | "ownProvider">,
  provider: string | undefined,
): { readonly provider?: string } {
  const declared = declaredProvider(plugin, provider === "" ? undefined : provider);

  return declared === undefined ? {} : { provider: declared };
}

/** The model string a command reads under: the one given, else the probe name; an empty string is none. */
function keyModel(model: string | undefined): string {
  return model === undefined || model === "" ? PROBE_MODEL : model;
}

/** The model strings a command builds under, each settled by the same rule (an empty string is the probe name), once each, in the order given; the probe name alone when none is given. */
function modelsOf(models: readonly string[] | undefined): readonly [string, ...string[]] {
  const [first, ...rest] = uniq((models ?? []).map(keyModel));

  return first === undefined ? [PROBE_MODEL] : [first, ...rest];
}

/**
 * Make the profiles of a reference exist, one per model string, built at once and reported through `each` in the
 * models' order as they settle. With no version, the verified version; `installed` the binary on PATH at the version
 * it reports. A version the reference does not take from PATH comes from the cache's binaries folder, fetched there
 * at the first profile that is to be built unless an earlier run fetched it; with every wanted profile stored and
 * current (built under the plug-in's probe and rules digests as they are now), nothing is fetched unless `rebuild`
 * asks for a build; `keep` keeps a build's evidence and asks for none. `latest` means the newest release, which
 * always asks the registry.
 *
 * @throws {ConcurrencyError} `concurrency` is not a whole number of 1 or more
 * @throws {AmbiguousLabelError} under `run`, a string is a label the plug-in's listing shows several ids under
 * @throws {Error} the reference names no plug-in, or the fetch or a build failed, the latter naming its model
 * string; a build fails when another in this process sized the fence's pool to a count other than `concurrency`
 */
export async function profileBuild(options: ProfileBuildOptions): Promise<ProfileBuildOutcomes> {
  const plugin = harnessNamed(options.harness.name);

  return buildProfiles(plugin, options.harness, {
    root: cacheRoot(process.env),
    models: modelsOf(options.models),
    ...keyProvider(plugin, options.provider),
    ...(options.each === undefined ? {} : { each: options.each }),
    keep: options.keep === true,
    rebuild: options.rebuild === true,
    fence: options.fence ?? "auto",
    notice: options.notice ?? SILENT,
    concurrency: options.concurrency === undefined ? undefined : concurrencyOf(options.concurrency),
    rule: options.rule ?? "run",
  });
}

/**
 * Rebuild the profile of the settled version and diff it against the stored one.
 *
 * @throws {AmbiguousLabelError} `model` is a label the version's stored table shows several ids under
 * @throws {MissingProfileError} no profile is stored for the version
 * @throws {MismatchedHarnessError} the settled harness carries a binary of another version
 * @throws {ConcurrencyError} `concurrency` is not a whole number of 1 or more
 * @throws {Error} the harness names no plug-in, another build in this process sized the fence's pool to a count
 * other than `concurrency`, or the rebuild failed
 */
export async function profileCheck(options: ProfileCheckOptions): Promise<ProfileCheckResult> {
  const notice = options.notice ?? SILENT;
  // Checked before the binary is held, where a fetch would run first for a version the settle took from no binary on PATH.
  const concurrency =
    options.concurrency === undefined ? undefined : concurrencyOf(options.concurrency);
  const harness = bindHarness(options.harness);
  // The provider is held to the declared ones before the store is read, as the build holds it.
  const provider = keyProvider(harness.plugin, options.provider);
  const key: ProfileKey = {
    harness: harnessId(options.harness),
    model: await storedModel(
      cacheRoot(process.env),
      harnessId(options.harness),
      keyModel(options.model),
      notice,
      "run",
      provider.provider,
    ),
    ...provider,
  };
  const stored = await readProfile(cacheRoot(process.env), key);
  const binary = await binaryFor(harness, notice);
  const drift = await checkProfile({
    plugin: harness.plugin,
    binary,
    stored,
    fence: options.fence ?? "auto",
    notice,
    concurrency,
  });

  return { ...key, ...drift };
}

/**
 * The stored profile of the settled version; its `model` is the id where the string asked was a label of one.
 *
 * @throws {AmbiguousLabelError} `model` is a label the version's stored table shows several ids under
 * @throws {MissingProfileError} no profile is stored for the version
 * @throws {MismatchedHarnessError} the settled harness carries a binary of another version
 * @throws {Error} the harness names no plug-in
 */
export async function profileShow(options: ProfileShowOptions): Promise<Profile> {
  const { plugin } = bindHarness(options.harness);
  const harness = harnessId(options.harness);
  // The provider is held to the declared ones before the store is read, as the build holds it.
  const provider = keyProvider(plugin, options.provider);

  return readProfile(cacheRoot(process.env), {
    harness,
    model: await storedModel(
      cacheRoot(process.env),
      harness,
      keyModel(options.model),
      SILENT,
      "run",
      provider.provider,
    ),
    ...provider,
  });
}

/** How many entries of a measured settings surface are of each kind: measured, absent, or unsampled; zero where none. */
export function settingsEntryCounts(
  settings: SettingsProfile,
): Readonly<Record<SettingEntry["kind"], number>> {
  const counts = frequencies(Object.values(settings.entries).map((entry) => entry.kind));

  return {
    measured: counts.get("measured") ?? 0,
    absent: counts.get("absent") ?? 0,
    unsampled: counts.get("unsampled") ?? 0,
  };
}
