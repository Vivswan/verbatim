// Fetches the pinned ATIF spec commit's conformance suite, schemas, and examples into the gitignored cache that
// tests/atif/conformance.test.ts reads. The tarball is extracted into a fresh directory beside the cache, only
// the paths the tests read are kept, and nothing from it is executed.
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { extract } from "tar";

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
export const FETCH_COMMAND = "bun scripts/fetch_atif_conformance.ts";

const TARBALL = `https://github.com/harbor-framework/atif/archive/${ATIF_SPEC_COMMIT}.tar.gz`;
const KEPT_PREFIXES = ["conformance/", "spec/v2.0/schema/", "spec/v2.0/examples/"];

// GitHub archives wrap the tree in one top-level directory; the filter sees the path before `strip` removes it.
function kept(path: string): boolean {
  const inner = path.split("/").slice(1).join("/");

  return KEPT_PREFIXES.some((prefix) => inner.startsWith(prefix));
}

async function fetchSuite(): Promise<void> {
  if (existsSync(ATIF_SPEC_CACHE)) {
    process.stdout.write(`${ATIF_SPEC_CACHE} is already present\n`);
    return;
  }

  const response = await fetch(TARBALL);
  if (!response.ok) throw new Error(`${TARBALL}: HTTP ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());

  mkdirSync(dirname(ATIF_SPEC_CACHE), { recursive: true });
  const staging = mkdtempSync(join(dirname(ATIF_SPEC_CACHE), "staging-"));
  try {
    await extract({ input: bytes, cwd: staging, strip: 1, strict: true, filter: kept });
    renameSync(staging, ATIF_SPEC_CACHE);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }

  process.stdout.write(`${ATIF_SPEC_CACHE}\n`);
}

if (import.meta.main) await fetchSuite();
