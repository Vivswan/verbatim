// The profile of one harness version, the only thing the conversions read: made to exist by `prefetch`, read by
// `profileShow`, and rebuilt and diffed against the stored one by `profileCheck`.
import type { HarnessRef } from "../harnesses/contract/records.ts";
import { harnessNamed } from "../harnesses/contract/registry.ts";
import { checkProfile, type Drift } from "../profile/build/check.ts";
import { type PrefetchOutcome, prefetch as prefetchProfile } from "../profile/build/prefetch.ts";
import { cacheRoot, type Profile } from "../profile/store/records.ts";
import { readProfile } from "../profile/store/store.ts";
import type { HarnessId } from "../request/records.ts";
import type { FenceChoice } from "../sandbox/fence/select/records.ts";
import {
  harnessId,
  heldBinary,
  type Notice,
  pluginOf,
  type ResolvedHarness,
  SILENT,
} from "./harnesses.ts";

/**
 * What a prefetch runs with: a reference, since prefetch settles it itself (`latest` means the newest release, and
 * a version that is not installed is fetched). `keep` builds even when the profile is present and leaves the fetched
 * binary and the probe's evidence under the cache; `rebuild` builds even when the profile is present.
 */
export interface PrefetchOptions {
  readonly harness: HarnessRef;
  readonly keep?: boolean;
  readonly rebuild?: boolean;
  readonly isolate?: FenceChoice;
  readonly notice?: Notice;
}

/** What a check runs with: the settled harness whose stored profile is rebuilt and compared. */
export interface ProfileCheckOptions {
  readonly harness: ResolvedHarness;
  readonly isolate?: FenceChoice;
  readonly notice?: Notice;
}

/** What a check found for the version it ran for: the drift entries, and the report that prints them. */
export interface ProfileCheckResult extends Drift {
  readonly harness: HarnessId;
}

/** What a show reads: the settled harness whose stored profile is returned. */
export interface ProfileShowOptions {
  readonly harness: ResolvedHarness;
}

/**
 * Make the profile of a reference exist. With no version, the installed binary's; a stored profile of it is reported
 * present without a fetch. Any other version is fetched first, even when its profile is already stored (the fetched
 * binary is then removed), so a version other than the installed one needs the network whatever the cache holds;
 * `latest` means the newest release.
 *
 * @throws {Error} the reference names no plug-in, names no version with no binary installed, or the fetch or the
 * build failed
 */
export async function prefetch(options: PrefetchOptions): Promise<PrefetchOutcome> {
  return prefetchProfile(harnessNamed(options.harness.name), options.harness, {
    root: cacheRoot(process.env),
    keep: options.keep === true,
    rebuild: options.rebuild === true,
    fence: options.isolate ?? "auto",
    notice: options.notice ?? SILENT,
    env: process.env,
  });
}

/**
 * Rebuild the profile of the settled version and diff it against the stored one.
 *
 * @throws {MissingProfileError} no profile is stored for the version
 * @throws {MismatchedHarnessError} the settled harness carries a binary of another version
 * @throws {Error} the harness names no plug-in, or the rebuild failed
 */
export async function profileCheck(options: ProfileCheckOptions): Promise<ProfileCheckResult> {
  const notice = options.notice ?? SILENT;
  const plugin = pluginOf(options.harness);
  const stored = await readProfile(cacheRoot(process.env), harnessId(options.harness));
  await using binary = await heldBinary(options.harness, notice);
  const drift = await checkProfile({
    plugin,
    binary,
    stored,
    fence: options.isolate ?? "auto",
    notice,
    env: process.env,
  });

  return { harness: harnessId(options.harness), ...drift };
}

/**
 * The stored profile of the settled version.
 *
 * @throws {MissingProfileError} no profile is stored for the version
 * @throws {MismatchedHarnessError} the settled harness carries a binary of another version
 * @throws {Error} the harness names no plug-in
 */
export async function profileShow(options: ProfileShowOptions): Promise<Profile> {
  pluginOf(options.harness);

  return readProfile(cacheRoot(process.env), harnessId(options.harness));
}
