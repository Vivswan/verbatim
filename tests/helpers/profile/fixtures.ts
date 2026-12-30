// Each shipped plug-in's fixture profile, stamped with the current probe digest so a test that plants one in a cache
// reads it back as current: the hand-authored tests/fixtures/sessions/<name>/profile.json (or another authored file
// of that folder, named by its stem), or the example's, built from its live requests since the template ships no
// authored file.
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Harness } from "../../../src/harnesses/contract/records.ts";
import { harness as example } from "../../../src/harnesses/example/harness/harness.ts";
import { probeDigest } from "../../../src/profile/build/build.ts";
import type { Profile } from "../../../src/profile/store/records.ts";
import { exampleProfile } from "../../harnesses/example/harness/fixtures.ts";

const FIXTURES = resolve(import.meta.dir, "../../fixtures/sessions");

/** The plug-in's fixture profile under the current probe digest: the example's built, every other's authored file. */
export function fixtureProfile(harness: Harness, stem = "profile"): Profile {
  if (harness === example) return exampleProfile();

  const authored = JSON.parse(
    readFileSync(join(FIXTURES, harness.name, `${stem}.json`), "utf8"),
  ) as Profile;

  return { ...authored, probe_digest: probeDigest(harness) };
}
