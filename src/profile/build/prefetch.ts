// `prefetch`: the profiles of one harness version made to exist, one per model string asked for. The binary is the
// installed one or fetched once into a directory this module owns, and only when a profile is to be built; the
// models' profiles are built at once and written, and a fetched binary is removed once the profiles exist, unless
// `--keep` moves it and the probe's evidence under the cache's kept folder, under each model's key.
import { cp, mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { once } from "es-toolkit";
import {
  type Binary,
  type HarnessRef,
  installedVersion,
  type Harness as Plugin,
} from "../../harnesses/contract/records.ts";
import type { FenceChoice } from "../../sandbox/fence/select/records.ts";
import { realInside } from "../../sandbox/process/util.ts";
import { messageOf } from "../../shared/error.ts";
import { isPresent } from "../../shared/fs.ts";
import { tempRoot } from "../../shared/temp.ts";
import {
  type CacheRoot,
  keptDir,
  type ProfileKey,
  printProfileKey,
  profilePath,
} from "../store/records.ts";
import { storedProfile, writeProfile } from "../store/store.ts";
import { buildProfile, builtUnder, settledInOrder } from "./build.ts";

const LATEST = "latest";
const KEPT_BINARY = "binary";
const KEPT_EVIDENCE = "evidence";

/**
 * What a prefetch runs with; `models` is each model string to build a profile under, in order, at least one,
 * `provider` the plug-in's provider identity every build runs under (the launcher's own when absent); `each` hears
 * every outcome in the models' order, each once it and the ones before it have settled, a later model that built
 * reported after an earlier one failed.
 */
export interface PrefetchOptions {
  readonly root: CacheRoot;
  readonly models: readonly [string, ...string[]];
  readonly provider?: string;
  readonly keep: boolean;
  readonly rebuild: boolean;
  readonly fence: FenceChoice;
  readonly notice: (line: string) => void;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly each?: (outcome: PrefetchOutcome) => void;
}

/** What one reference came to under one model string. */
export interface PrefetchOutcome {
  readonly key: ProfileKey;
  readonly path: string;
  readonly built: boolean;
  readonly fetched: boolean;
  readonly kept: string | undefined;
}

/** The outcomes of one reference, one per model string asked for, in that order: at least one, as the models are. */
export type PrefetchOutcomes = readonly [PrefetchOutcome, ...PrefetchOutcome[]];

/** A binary fetched into a temp directory that goes when the binary is disposed. */
export interface TemporaryBinary extends Binary, AsyncDisposable {
  readonly directory: string;
}

/** Where a build's binary comes from: the installed one, or one fetched for the build. */
interface Source {
  readonly binary: Binary;
  readonly fetched: TemporaryBinary | undefined;
}

/** Where a build's binary comes from, acquired on the first build that needs it: the installed one, or one fetched for the call. */
type SourceOf = () => Promise<Source>;

/**
 * Fetch a version into a temp directory of its own.
 *
 * @throws {Error} the plug-in's fetch failed; the directory is removed first
 */
export async function temporaryBinary(plugin: Plugin, version: string): Promise<TemporaryBinary> {
  await using stack = new AsyncDisposableStack();
  const root = stack.use(tempRoot(`verbatim-${plugin.name}-`));
  const binary = await plugin.launch.fetch(version, root.path);
  const kept = stack.move();

  return { ...binary, directory: root.path, [Symbol.asyncDispose]: () => kept.disposeAsync() };
}

// The kept folder is replaced whole, so nothing of an earlier build stays mixed in, except a binary folder the build
// ran from (the kept binary on PATH is the installed one, by its own path or through a link to it), which stays as
// it is. A fetched binary folder is copied as it is, a relative link inside it kept relative (a launcher linked at
// the folder's top), so the copy still resolves once the fetched directory is gone.
async function keepUnder(kept: string, source: Source, evidence: string): Promise<void> {
  const binaries = join(kept, KEPT_BINARY);
  // The installed path is resolved from the working directory first, as the run resolves it: a relative PATH entry
  // yields a relative one, which the containment would otherwise place under the kept folder.
  const ranFromKept =
    source.fetched === undefined &&
    isPresent(binaries) &&
    realInside(binaries, resolve(source.binary.path)) !== undefined;
  await rm(ranFromKept ? join(kept, KEPT_EVIDENCE) : kept, { recursive: true, force: true });
  await mkdir(kept, { recursive: true });
  if (source.fetched !== undefined) {
    await cp(source.fetched.directory, binaries, { recursive: true, verbatimSymlinks: true });
  }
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
// `fetch` is asked for one; a named one as given; none, the installed binary's.
async function wantedVersion(
  plugin: Plugin,
  ref: HarnessRef,
  installed: Binary | undefined,
): Promise<string> {
  if (ref.version === LATEST) return plugin.launch.latest();
  if (ref.version !== undefined) return ref.version;

  return installedVersion(ref, installed);
}

// The build under one model, written to the cache, with the evidence kept beside the binary when asked.
async function buildAndKeep(
  plugin: Plugin,
  source: Source,
  key: ProfileKey,
  options: PrefetchOptions,
): Promise<string | undefined> {
  await using evidence = options.keep ? tempRoot("verbatim-evidence-") : undefined;
  const profile = await buildProfile({
    plugin,
    binary: source.binary,
    model: key.model,
    ...(key.provider === undefined ? {} : { provider: key.provider }),
    fence: options.fence,
    notice: options.notice,
    env: options.env,
    ...(evidence === undefined ? {} : { evidence: evidence.path }),
  });
  await writeProfile(options.root, profile);
  if (evidence === undefined) return undefined;

  const kept = keptDir(options.root, key);
  await keepUnder(kept, source, evidence.path);

  return kept;
}

// Whether a model's profile is to be built: asked for, not stored, or stored under other probe suites or slot rules.
async function mustBuild(
  plugin: Plugin,
  key: ProfileKey,
  options: PrefetchOptions,
): Promise<boolean> {
  if (options.rebuild || options.keep) return true;

  const stored = await storedProfile(options.root, key);
  return stored === undefined || !builtUnder(stored, plugin);
}

// One model's profile: the stored one when current and no build is asked for, else built from the source; a build that fails
// names the model it was for, the failure itself its cause.
async function outcomeOf(
  plugin: Plugin,
  key: ProfileKey,
  options: PrefetchOptions,
  sourceOf: SourceOf,
): Promise<PrefetchOutcome> {
  const path = profilePath(options.root, key);
  if (!(await mustBuild(plugin, key, options))) {
    return { key, path, built: false, fetched: false, kept: undefined };
  }

  const source = await sourceOf();
  let kept: string | undefined;
  try {
    kept = await buildAndKeep(plugin, source, key, options);
  } catch (error) {
    throw new Error(`${printProfileKey(key)}: ${messageOf(error)}`, { cause: error });
  }

  return { key, path, built: true, fetched: source.fetched !== undefined, kept };
}

// Reported once it and the model before it have settled, whichever ended first, so the report reads in the models'
// order; a model that failed reports nothing and still holds the ones after it until it has settled.
async function reportedAfter(
  outcome: Promise<PrefetchOutcome>,
  earlier: Promise<unknown>,
  each: PrefetchOptions["each"],
): Promise<PrefetchOutcome> {
  await Promise.allSettled([earlier, outcome]);
  const settled = await outcome;
  each?.(settled);

  return settled;
}

/**
 * Make the profiles of a reference exist, one per model string. `--keep` means keep: every build runs even when
 * the profile is present, so there is evidence to keep, and the installed binary is left where it is while a fetched
 * one is copied. The models build at once, their sandboxes under the build's own cap, and are reported and handed
 * back in order; a version that is not installed is fetched once, at the first build that needs it, and not at all
 * when every wanted profile is already stored and current and no build is asked for.
 *
 * @throws {Error} the reference names no version and no binary is installed, `latest` could not be settled, the
 *   fetch failed, or a build failed, which names its model string with the failure as its cause
 */
export async function prefetch(
  plugin: Plugin,
  ref: HarnessRef,
  options: PrefetchOptions,
): Promise<PrefetchOutcomes> {
  const installed = await installedBinary(plugin, ref);
  const wanted = await wantedVersion(plugin, ref, installed);
  const own = installed !== undefined && installed.version === wanted ? installed : undefined;
  const harness = { name: plugin.name, version: wanted };
  // The fetched binary, when one is needed, lives until every model is settled; `once` has the first build that
  // needs it start the fetch, and every build asking after share that one promise, its rejection included.
  await using stack = new AsyncDisposableStack();
  const fetchedSource = async (): Promise<Source> => {
    const fetched = stack.use(await temporaryBinary(plugin, wanted));

    return { binary: fetched, fetched };
  };
  const sourceOf: SourceOf =
    own === undefined ? once(fetchedSource) : async () => ({ binary: own, fetched: undefined });

  const provider = options.provider === undefined ? {} : { provider: options.provider };
  let earlier: Promise<unknown> = Promise.resolve();
  const build = (model: string): Promise<PrefetchOutcome> => {
    const outcome = outcomeOf(plugin, { harness, model, ...provider }, options, sourceOf);
    const reported = reportedAfter(outcome, earlier, options.each);
    earlier = reported;

    return reported;
  };
  const [first, ...rest] = options.models;

  // Awaited here, not handed back: the stack holding the fetched binary goes when this body ends.
  return await settledInOrder([build(first), ...rest.map(build)]);
}
