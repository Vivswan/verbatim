// The pins file at the boundary: an object of harness name to version, each pair a reference in the CLI grammar that
// names a plug-in. Anything else is refused by name before a binary is fetched or a pin moved: both tiers and
// scripts/bump_pins.ts read the file through here, and a message names the file as its caller does.
import { type Harness, parseHarnessRef } from "../../../src/harnesses/contract/records.ts";
import { harnessNamed } from "../../../src/harnesses/contract/registry.ts";
import { isJsonObject } from "../../../src/shared/json.ts";

/**
 * One pin: the plug-in `name` names and `version`, the pair held to the CLI's reference grammar first; the nightly's
 * bump holds an incoming artifact to the same rule.
 *
 * @throws {Error} the pair is not a reference in the CLI grammar, or the name is no plug-in's
 */
export function pinOf(name: string, version: string): [Harness, string] {
  parseHarnessRef(`${name}@${version}`);

  return [harnessNamed(name), version];
}

/**
 * The pins a file's text names, in its order: the plug-in and the version to run it at.
 *
 * @throws {Error} the text is not an object of name to version, a version is not a string, a pair is not a reference
 *   in the CLI grammar, or a name is no plug-in's
 */
export function pinsOf(text: string): [Harness, string][] {
  const parsed: unknown = JSON.parse(text);
  if (!isJsonObject(parsed)) {
    throw new Error("the pins file must hold an object of harness name to version");
  }

  return Object.entries(parsed).map(([name, version]) => {
    if (typeof version !== "string") {
      throw new Error(`the pins file pins ${name} to ${JSON.stringify(version)}, not a version`);
    }

    return pinOf(name, version);
  });
}
