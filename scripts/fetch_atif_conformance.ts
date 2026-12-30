// Fetches the pinned ATIF spec commit's conformance suite, schemas, and examples into the gitignored cache that
// tests/atif/schema/conformance.test.ts reads. The tarball is extracted into a fresh directory beside the cache. Only
// the paths the tests read are kept. Nothing from it is executed. The cache is one directory per commit, landed whole
// by one rename. Its presence is the mark that the suite is there, locally and after checks.yml restores it from the
// Actions cache. GitHub answers a bad minute with a 504, so a 5xx or a network failure is asked again.
import { existsSync, mkdirSync, mkdtempDisposableSync, renameSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import pRetry, { AbortError, type RetryContext } from "p-retry";
import { extract } from "tar";
import { messageOf } from "../src/shared/error.ts";

/** The harbor-framework/atif commit the ATIF module is built against. */
export const ATIF_SPEC_COMMIT = "8fae085020bd737a3fc712cfbcae032cb8433c49";

/** Where the suite lands; under .cache/, which .gitignore already excludes. */
export const ATIF_SPEC_CACHE = resolve(
  import.meta.dir,
  "..",
  ".cache",
  "atif-conformance",
  ATIF_SPEC_COMMIT,
);

/** The command a test names when the cache is absent. */
export const FETCH_COMMAND = "bun run conformance";

/** How many times the tarball is asked for before a 5xx or a network failure is refused. */
export const ATTEMPTS = 4;

const TARBALL = `https://github.com/harbor-framework/atif/archive/${ATIF_SPEC_COMMIT}.tar.gz`;
const KEPT_PREFIXES = ["conformance/", "spec/v2.0/schema/", "spec/v2.0/examples/"];
const BACKOFF_MS = 1000;

/**
 * How a failed attempt is handled: the wait before the second attempt, doubled before each later one, and where
 * the failure is told.
 */
interface Retry {
  readonly backoffMs: number;
  readonly report: (line: string) => void;
}

/** A failure asked again: a 5xx, or the network failing before or during the body. */
class TransientFailure extends Error {}

// GitHub archives wrap the tree in one top-level directory; the filter sees the path before `strip` removes it.
function kept(path: string): boolean {
  const inner = path.split("/").slice(1).join("/");

  return KEPT_PREFIXES.some((prefix) => inner.startsWith(prefix));
}

function transient(error: unknown): never {
  throw new TransientFailure(messageOf(error));
}

// One request: the bytes, or the transient failure to ask again. Any other status ends the asking at once: a 404
// says the pin is wrong, not that GitHub is busy.
async function request(url: string): Promise<Uint8Array> {
  const response = await fetch(url).catch(transient);
  if (response.status >= 500) throw new TransientFailure(`HTTP ${response.status}`);
  if (!response.ok) throw new AbortError(`${url}: HTTP ${response.status}`);

  return response.bytes().catch(transient);
}

/** The tarball's bytes, asked for up to ATTEMPTS times; the last failure is thrown naming the URL and the status. */
async function tarballBytes(url: string, retry: Retry): Promise<Uint8Array> {
  const onFailedAttempt = ({
    error,
    attemptNumber,
    retriesLeft,
    retryDelay,
  }: RetryContext): void => {
    if (retriesLeft === 0) return;

    retry.report(
      `${url}: ${error.message}; attempt ${attemptNumber} of ${ATTEMPTS}, the next in ${retryDelay} ms`,
    );
  };

  try {
    return await pRetry(() => request(url), {
      retries: ATTEMPTS - 1,
      minTimeout: retry.backoffMs,
      factor: 2,
      onFailedAttempt,
    });
  } catch (error) {
    if (error instanceof TransientFailure) {
      throw new Error(`${url}: ${error.message} after ${ATTEMPTS} attempts`, { cause: error });
    }

    throw error;
  }
}

/**
 * Lands the suite from the archive at `url` in the directory `cache`, unless it is already there: true when it was
 * fetched, false when it was present.
 */
export async function fetchSuite(url: string, cache: string, retry: Retry): Promise<boolean> {
  if (existsSync(cache)) return false;

  const bytes = await tarballBytes(url, retry);
  mkdirSync(dirname(cache), { recursive: true });
  using staging = mkdtempDisposableSync(join(dirname(cache), "staging-"));
  await extract({ input: bytes, cwd: staging.path, strip: 1, strict: true, filter: kept });
  renameSync(staging.path, cache);

  return true;
}

if (import.meta.main) {
  const report = (line: string): void => {
    process.stderr.write(`${line}\n`);
  };
  const fetched = await fetchSuite(TARBALL, ATIF_SPEC_CACHE, { backoffMs: BACKOFF_MS, report });
  process.stdout.write(
    fetched ? `${ATIF_SPEC_CACHE}\n` : `${ATIF_SPEC_CACHE} is already present\n`,
  );
}
