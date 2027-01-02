// The authored profile files, hand-written under tests/fixtures/sessions/<name>/ for each shipped plug-in: the
// folder, and which files a plug-in's holds. The pins bump rewrites them, the registry census reads them against the
// pin, and the fixture profile helper reads them under the current digests.
import { join } from "node:path";
import { isMissing } from "../../../src/shared/paths.ts";

/** The fixture folders, one per shipped plug-in, from the repository root. */
export const FIXTURES_PATH = "tests/fixtures/sessions";

// The authored profiles of a folder: profile.json, and a stem beside it as `profile-<stem>.json`.
const AUTHORED_PROFILES = new Bun.Glob("profile*.json");

/** The authored profiles of a plug-in's fixture folder under `root`, by path in name order; none for a plug-in with no folder. */
export function authoredProfilePaths(root: string, name: string): string[] {
  const folder = join(root, FIXTURES_PATH, name);
  let names: string[];
  try {
    names = [...AUTHORED_PROFILES.scanSync({ cwd: folder, onlyFiles: true })];
  } catch (error) {
    if (isMissing(error)) return [];
    throw error;
  }

  return names.sort((a, b) => a.localeCompare(b)).map((entry) => join(folder, entry));
}
