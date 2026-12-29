// `prefetch`: the profile of one harness version made to exist. The binary is the installed one or fetched into a
// directory this module owns, the profile is built and written, and a fetched binary is removed once the profile
// exists, unless `--keep` moves it and the probe's evidence under the cache's kept folder.
import { cp, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Binary, HarnessRef, Harness as Plugin } from "../../harnesses/contract/records.ts";
import type { HarnessId } from "../../request/records.ts";
import type { FenceChoice } from "../../sandbox/fence/select/records.ts";
import { type CacheRoot, keptDir, profilePath } from "../store/records.ts";
import { hasProfile, writeProfile } from "../store/store.ts";
import { buildProfile } from "./build.ts";

const LATEST = "latest";
const KEPT_BINARY = "binary";
const KEPT_EVIDENCE = "evidence";

/** What a prefetch runs with. */
export interface PrefetchOptions {
  readonly root: CacheRoot;
  readonly keep: boolean;
  readonly rebuild: boolean;
  readonly fence: FenceChoice;
  readonly notice: (line: string) => void;
  readonly env: Readonly<Record<string, string | undefined>>;
}

/** What one reference came to. */
export interface PrefetchOutcome {
  readonly harness: HarnessId;
  readonly path: string;
  readonly built: boolean;
  readonly fetched: boolean;
  readonly kept: string | undefined;
}

/** A binary fetched into a temp directory that goes when the binary is disposed. */
export interface TemporaryBinary extends Binary, AsyncDisposable {
  readonly directory: string;
}

/** Where a build's binary comes from: the installed one, or one fetched for the build. */
interface Source {
  readonly binary: Binary;
  readonly fetched: TemporaryBinary | undefined;
}

/**
 * Fetch a version into a temp directory of its own.
 *
 * @throws {Error} the plug-in's fetch failed; the directory is removed first
 */
export async function temporaryBinary(plugin: Plugin, version: string): Promise<TemporaryBinary> {
  const directory = await mkdtemp(join(tmpdir(), `verbatim-${plugin.name}-`));
  try {
    const binary = await plugin.launch.fetch(version, directory);

    return {
      ...binary,
      directory,
      [Symbol.asyncDispose]: () => rm(directory, { recursive: true, force: true }),
    };
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}

// The kept folder is replaced whole, so nothing of an earlier build stays mixed in.
async function keepUnder(
  kept: string,
  fetched: TemporaryBinary | undefined,
  evidence: string,
): Promise<void> {
  await rm(kept, { recursive: true, force: true });
  await mkdir(kept, { recursive: true });
  if (fetched !== undefined)
    await cp(fetched.directory, join(kept, KEPT_BINARY), { recursive: true });
  await cp(evidence, join(kept, KEPT_EVIDENCE), { recursive: true });
}

async function fetchedSource(plugin: Plugin, version: string): Promise<Source> {
  const fetched = await temporaryBinary(plugin, version);

  return { binary: fetched, fetched };
}

// The build, written to the cache, with the evidence kept beside the binary when asked.
async function buildAndKeep(
  plugin: Plugin,
  source: Source,
  harness: HarnessId,
  options: PrefetchOptions,
): Promise<string | undefined> {
  const evidence = options.keep ? await mkdtemp(join(tmpdir(), "verbatim-evidence-")) : undefined;
  try {
    const profile = await buildProfile({
      plugin,
      binary: source.binary,
      fence: options.fence,
      notice: options.notice,
      env: options.env,
      ...(evidence === undefined ? {} : { evidence }),
    });
    await writeProfile(options.root, profile);
    if (evidence === undefined) return undefined;

    const kept = keptDir(options.root, harness);
    await keepUnder(kept, source.fetched, evidence);

    return kept;
  } finally {
    if (evidence !== undefined) await rm(evidence, { recursive: true, force: true });
  }
}

/**
 * Make the profile of a reference exist. `--keep` means keep: the build runs even when the profile is present, so
 * there is evidence to keep, and the installed binary is left where it is while a fetched one is copied.
 *
 * @throws {Error} the reference names no version and no binary is installed, the fetch failed, or the build failed
 */
export async function prefetch(
  plugin: Plugin,
  ref: HarnessRef,
  options: PrefetchOptions,
): Promise<PrefetchOutcome> {
  const installed = await plugin.launch.binary();
  if (ref.version === undefined && installed === undefined) {
    throw new Error(`no installed ${ref.name} binary; name a version as ${ref.name}@<version>`);
  }

  const wanted = ref.version ?? installed?.version ?? LATEST;
  const own =
    installed !== undefined && wanted !== LATEST && installed.version === wanted
      ? installed
      : undefined;
  const mustBuild = options.rebuild || options.keep;
  const known = { name: ref.name, version: wanted };
  if (own !== undefined && !mustBuild && (await hasProfile(options.root, known))) {
    return {
      harness: known,
      path: profilePath(options.root, known),
      built: false,
      fetched: false,
      kept: undefined,
    };
  }

  const source =
    own === undefined ? await fetchedSource(plugin, wanted) : { binary: own, fetched: undefined };
  await using fetched = source.fetched;
  const harness = { name: ref.name, version: source.binary.version };
  const path = profilePath(options.root, harness);
  const fetchedHere = fetched !== undefined;
  if (!mustBuild && (await hasProfile(options.root, harness))) {
    return { harness, path, built: false, fetched: fetchedHere, kept: undefined };
  }

  const kept = await buildAndKeep(plugin, source, harness, options);

  return { harness, path, built: true, fetched: fetchedHere, kept };
}
