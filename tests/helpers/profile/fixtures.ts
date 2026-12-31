// Each shipped plug-in's fixture profile, stamped with the current digests so a test that plants one in a cache
// reads it back as current: the hand-authored tests/fixtures/sessions/<name>/profile.json (or another authored file
// of that folder, named by its stem), or the example's, built from its live requests since the template ships no
// authored file. An authored profile names the version the plug-in is verified at, which the registry census holds
// and the pins bump moves, so a cache planted from one serves `<name>@<verified>`.
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Harness } from "../../../src/harnesses/contract/harness/harness.ts";
import { HARNESSES } from "../../../src/harnesses/contract/harness/registry.ts";
import { rulesDigest } from "../../../src/harnesses/contract/harness/rules.ts";
import { harness as example } from "../../../src/harnesses/example/harness/harness.ts";
import { probeDigest } from "../../../src/profile/build/build.ts";
import type { Profile } from "../../../src/profile/store/records.ts";
import { exampleProfile } from "../../harnesses/example/harness/fixtures.ts";
import { FIXTURES_PATH } from "../repo/authored.ts";

const FIXTURES = resolve(import.meta.dir, "../../..", FIXTURES_PATH);

// Each authored plug-in's derive digest, read once: fixtureProfile is synchronous for its callers, and a digest is a
// parse under the installed typescript's own process.
const RULES_DIGESTS: ReadonlyMap<string, string> = new Map(
  await Promise.all(
    HARNESSES.filter((plugin) => plugin !== example).map(
      async (plugin) => [plugin.name, await rulesDigest(plugin.name)] as const,
    ),
  ),
);

/** The plug-in's fixture profile under the current digests: the example's built, every other's authored file. */
export function fixtureProfile(harness: Harness, stem = "profile"): Profile {
  if (harness === example) return exampleProfile();

  const rules = RULES_DIGESTS.get(harness.name);
  if (rules === undefined) throw new Error(`${harness.name} is not a registered plug-in`);

  const authored = JSON.parse(
    readFileSync(join(FIXTURES, harness.name, `${stem}.json`), "utf8"),
  ) as Profile;

  return {
    ...authored,
    probe_digest: probeDigest(harness, authored.model, authored.provider),
    rules_digest: rules,
  };
}
