// `buildProfiles`: the profiles of one harness version made to exist, one per model string asked for. The binary is
// the installed one or the cache's fetched one, fetched on the first build that needs it and only when a profile is
// to be built; the models' profiles are built at once and written, and the fetched binary stays in the cache for
// the next build or live run, the one copy of it; `--keep` keeps the probe's evidence of each build that ran under
// the cache's kept folder, under the model's key, and asks for no build itself.
import { cp, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { once } from "es-toolkit";
import {
  installedVersion,
  type Harness as Plugin,
  verifiedClauseFor,
} from "../../harnesses/contract/harness/harness.ts";
import {
  type Binary,
  type HarnessRef,
  printHarnessRef,
} from "../../harnesses/contract/records/records.ts";
import type { FenceChoice } from "../../sandbox/fence/select/records.ts";
import { messageOf } from "../../shared/error.ts";
import { tempRoot } from "../../shared/temp.ts";
import { cachedBinary } from "../store/binaries.ts";
import {
  AmbiguousLabelError,
  binaryDir,
  type CacheRoot,
  keptDir,
  type LabelRule,
  type Profile,
  type ProfileKey,
  printProfileKey,
  profileKeyOf,
  profilePath,
} from "../store/records.ts";
import { writeProfile } from "../store/store.ts";
import { buildProfile, type Concurrency, settledInOrder, storedState } from "./build.ts";

const LATEST = "latest";
const KEPT_EVIDENCE = "evidence";

/**
 * What a build runs with; `models` is each model string to build a profile under, in order, at least one, a label
 * the plug-in's listing shows an id under building and storing under that id (under `rule`, `BuildInput.rule`),
 * `provider` the plug-in's provider identity every build runs under (the launcher's own when absent); `each` hears
 * every outcome in the models' order, each once it and the ones before it have settled, a later model that built
 * reported after an earlier one failed.
 */
export interface BuildProfilesOptions {
  readonly root: CacheRoot;
  readonly models: readonly [string, ...string[]];
  readonly provider?: string;
  readonly keep: boolean;
  readonly rebuild: boolean;
  readonly fence: FenceChoice;
  readonly notice: (line: string) => void;
  readonly rule: LabelRule;
  readonly each?: (outcome: ProfileBuildOutcome) => void;

  /** How many sandboxes each build runs at once, as `BuildInput.concurrency`. */
  readonly concurrency?: Concurrency;
}

/** What every outcome carries: the key the profile stands under (the id where the string asked was a label of one), its path, the profile reported, and the version the plug-in is verified at, which a line on a profile of another version names. */
interface OutcomeFields {
  readonly key: ProfileKey;
  readonly path: string;
  readonly profile: Profile;
  readonly verified: string;
}

/** A stored profile that stood: nothing was built, so nothing was fetched or kept. */
export interface StoredOutcome extends OutcomeFields {
  readonly built: false;
}

/** A profile built for the call: the cache folder its binary was fetched into, absent for the installed one, and the kept folder where `--keep` asked for one. */
export interface BuiltOutcome extends OutcomeFields {
  readonly built: true;
  readonly fetched: string | undefined;
  readonly kept: string | undefined;
}

/** What one reference came to under one model string: the stored profile that stood, or the one built. */
export type ProfileBuildOutcome = StoredOutcome | BuiltOutcome;

/** The outcomes of one reference, one per model string asked for, in that order: at least one, as the models are. */
export type ProfileBuildOutcomes = readonly [ProfileBuildOutcome, ...ProfileBuildOutcome[]];

/** Where a build's binary comes from: the installed one, or the cache's fetched one, with the folder it was fetched into. */
interface Source {
  readonly binary: Binary;
  readonly fetched: string | undefined;
}

/** Where a build's binary comes from, acquired on the first build that needs it: the installed one, or the cache's fetched one. */
type SourceOf = () => Promise<Source>;

/** What a build left: the profile written, and the kept folder where `--keep` asked for one. */
interface Built {
  readonly profile: Profile;
  readonly kept: string | undefined;
}

// The kept folder is replaced whole, so nothing of an earlier build stays mixed in; the binary is copied nowhere,
// since the cache's binaries folder holds the fetched one and the installed one is where it is.
async function keepUnder(kept: string, evidence: string): Promise<void> {
  await rm(kept, { recursive: true, force: true });
  await mkdir(kept, { recursive: true });
  await cp(evidence, join(kept, KEPT_EVIDENCE), { recursive: true });
}

// The installed binary, when the reference needs it: with a version named, a probe that fails (an executable on
// PATH that reports no version) is no installed binary, since the named version is fetched or stored either way;
// with none named, the failure is the reference's, as the version is the installed one's.
async function installedBinary(plugin: Plugin, ref: HarnessRef): Promise<Binary | undefined> {
  try {
    return await plugin.launch.binary();
  } catch (error) {
    if (ref.version !== undefined) return undefined;
    throw error;
  }
}

// The version a reference means: `latest` settled through the plug-in, so the profile is named by a version and
// `fetch` is asked for one; a named one as given; none, the installed binary's. The settle of `latest` happens out
// of the caller's sight, so it is one notice line naming the version, the verified one beside it when it is another.
async function wantedVersion(
  plugin: Plugin,
  ref: HarnessRef,
  installed: Binary | undefined,
  notice: BuildProfilesOptions["notice"],
): Promise<string> {
  if (ref.version === LATEST) {
    const latest = await plugin.launch.latest();
    const verified = verifiedClauseFor(
      { name: plugin.name, version: plugin.lines.current },
      latest,
    );
    const against = verified === undefined ? ", the verified version" : `; ${verified}`;
    notice(`${printHarnessRef(ref)} is ${latest}${against}`);

    return latest;
  }
  if (ref.version !== undefined) return ref.version;

  return installedVersion(plugin, installed);
}

// The build under one model, written to the cache under the profile's own key (the id where the string asked was a
// label of one), with the evidence kept there beside the binary when asked.
async function buildAndKeep(
  plugin: Plugin,
  source: Source,
  asked: ProfileKey,
  options: BuildProfilesOptions,
): Promise<Built> {
  await using evidence = options.keep ? tempRoot("verbatim-evidence-") : undefined;
  const profile = await buildProfile({
    plugin,
    binary: source.binary,
    model: asked.model,
    ...(asked.provider === undefined ? {} : { provider: asked.provider }),
    fence: options.fence,
    notice: options.notice,
    ...(evidence === undefined ? {} : { evidence: evidence.path }),
    concurrency: options.concurrency,
    rule: options.rule,
  });
  await writeProfile(options.root, profile);
  if (evidence === undefined) return { profile, kept: undefined };

  const kept = keptDir(options.root, profileKeyOf(profile));
  await keepUnder(kept, evidence.path);

  return { profile, kept };
}

// The stored profile of a model when it stands: no build asked for, a file the current build reads as the profile,
// and built under the plug-in's probe suites, slot rules, declared leaves and derive rules as they are now; nothing
// when a build is due.
async function standingProfile(
  plugin: Plugin,
  key: ProfileKey,
  options: BuildProfilesOptions,
): Promise<Profile | undefined> {
  if (options.rebuild) return undefined;

  const stored = await storedState(options.root, key, plugin);

  return stored.state === "standing" ? stored.profile : undefined;
}

// One model's profile: the stored one when it stands under the string asked, else built from the source and
// reported under the key the build stored it by; a build that fails names the string it was asked for, the failure
// itself its cause.
async function outcomeOf(
  plugin: Plugin,
  asked: ProfileKey,
  options: BuildProfilesOptions,
  sourceOf: SourceOf,
): Promise<ProfileBuildOutcome> {
  const verified = plugin.lines.current;
  const standing = await standingProfile(plugin, asked, options);
  if (standing !== undefined) {
    return {
      key: asked,
      path: profilePath(options.root, asked),
      built: false,
      profile: standing,
      verified,
    };
  }

  const source = await sourceOf();
  let built: Built;
  try {
    built = await buildAndKeep(plugin, source, asked, options);
  } catch (error) {
    // A label the listing shows several ids under is refused as asked, typed, never as a build that failed.
    if (error instanceof AmbiguousLabelError) throw error;
    throw new Error(`${printProfileKey(asked)}: ${messageOf(error)}`, { cause: error });
  }
  const key = profileKeyOf(built.profile);

  return {
    key,
    path: profilePath(options.root, key),
    built: true,
    fetched: source.fetched,
    kept: built.kept,
    profile: built.profile,
    verified,
  };
}

// Reported once it and the model before it have settled, whichever ended first, so the report reads in the models'
// order; a model that failed reports nothing and still holds the ones after it until it has settled.
async function reportedAfter(
  outcome: Promise<ProfileBuildOutcome>,
  earlier: Promise<unknown>,
  each: BuildProfilesOptions["each"],
): Promise<ProfileBuildOutcome> {
  await Promise.allSettled([earlier, outcome]);
  const settled = await outcome;
  each?.(settled);

  return settled;
}

/** The binary a reference resolves to: the version it means, and the installed binary when it reports that version. */
export interface ResolvedBinary {
  readonly version: string;
  readonly installed: Binary | undefined;
}

/**
 * The version a reference means and the installed binary at it, as a build reads them: `latest` settled through the
 * plug-in (one notice line), a named version as given, none the installed binary's; an installed binary reporting
 * another version is none, since the version is fetched then.
 *
 * @throws {Error} the reference names no version and no installed binary reports one
 */
export async function resolvedBinary(
  plugin: Plugin,
  ref: HarnessRef,
  notice: BuildProfilesOptions["notice"],
): Promise<ResolvedBinary> {
  const installed = await installedBinary(plugin, ref);
  const version = await wantedVersion(plugin, ref, installed, notice);

  return { version, installed: installed?.version === version ? installed : undefined };
}

/**
 * Make the profiles of a reference exist, one per model string. `keep` means keep: the probe's evidence of each
 * build that runs goes under the cache's kept folder, and a profile that stands is kept as it is, nothing built for
 * it (`rebuild` builds again); the binary is copied nowhere. The models build at once, their sandboxes under the fence's shared pool, and are reported and handed
 * back in order; a version that is not installed comes from the cache's binaries folder, fetched there at the first
 * build that needs it unless an earlier run did, and not at all when no wanted profile is to be built. A string the
 * plug-in's listing shows as a label of an id builds and stores under the id, the outcome's key naming it and the
 * notice saying so, where a read of the store under either string finds it (`modelUnder`).
 *
 * @throws {AmbiguousLabelError} under `run`, a string is a label the plug-in's listing shows several ids under
 * @throws {Error} the reference names no version and no binary is installed (the refusal names the verified version),
 *   `latest` could not be settled, the fetch failed, or a build failed, which names its model string with its cause
 */
export async function buildProfiles(
  plugin: Plugin,
  ref: HarnessRef,
  options: BuildProfilesOptions,
): Promise<ProfileBuildOutcomes> {
  const { version: wanted, installed: own } = await resolvedBinary(plugin, ref, options.notice);
  const harness = { name: plugin.name, version: wanted };
  // `once` has the first build that needs the fetched binary ask the cache for it, and every build asking after
  // share that one promise, its rejection included.
  const fetchedSource = async (): Promise<Source> => ({
    binary: await cachedBinary(plugin, wanted, options.root, options.notice),
    fetched: binaryDir(options.root, harness),
  });
  const sourceOf: SourceOf =
    own === undefined ? once(fetchedSource) : async () => ({ binary: own, fetched: undefined });

  const provider = options.provider === undefined ? {} : { provider: options.provider };
  let earlier: Promise<unknown> = Promise.resolve();
  const build = (model: string): Promise<ProfileBuildOutcome> => {
    const outcome = outcomeOf(plugin, { harness, model, ...provider }, options, sourceOf);
    const reported = reportedAfter(outcome, earlier, options.each);
    earlier = reported;

    return reported;
  };
  const [first, ...rest] = options.models;

  return settledInOrder([build(first), ...rest.map(build)]);
}
