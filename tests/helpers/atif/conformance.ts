// The spec's conformance suite at the pinned commit, as every test reads it: the cache `bun run conformance`
// fetches (never checked in; absent, the import fails naming the command), a suite folder's cases in name order
// with each case's metadata, and a case's file read whole, so a file a suite requires of a case fails where it is
// read, never as a case quietly left out.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  ATIF_SPEC_CACHE,
  ATIF_SPEC_COMMIT,
  FETCH_COMMAND,
} from "../../../scripts/fetch_atif_conformance.ts";
import type { JsonObject } from "../../../src/shared/json.ts";

if (!existsSync(ATIF_SPEC_CACHE)) {
  throw new Error(
    `the ATIF conformance suite at ${ATIF_SPEC_COMMIT} is not cached under ${ATIF_SPEC_CACHE}; run: ${FETCH_COMMAND}`,
  );
}

/** The suite's root in the cache. */
export const CONFORMANCE = join(ATIF_SPEC_CACHE, "conformance");

/** One case of a suite folder: its id as the pages name it, its folder, the rules it expects, and its case.json. */
export interface Case {
  readonly id: string;
  readonly dir: string;
  readonly rules: readonly string[];
  readonly meta: JsonObject;
}

/** The cases of one suite folder (`v2/trajectories/valid`), in name order. */
export function conformanceCases(suite: string): Case[] {
  const root = join(CONFORMANCE, suite);

  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
    .map((name) => {
      const dir = join(root, name);
      const file = join(dir, "case.json");
      const meta: JsonObject = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
      const rules = Array.isArray(meta.rules) ? (meta.rules as string[]) : [];

      return { id: `${suite}/${name}`, dir, rules, meta };
    });
}

/** A case's file, read whole; a case without one its suite requires fails here, naming the file. */
export function caseFile(kase: Case, file: string): string {
  return readFileSync(join(kase.dir, file), "utf8");
}
