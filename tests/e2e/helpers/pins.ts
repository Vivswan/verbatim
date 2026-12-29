// The pins file at the boundary: an object of harness name to version, each pair a reference in the CLI grammar that
// names a plug-in. Anything else is refused by name before a binary is fetched.
import { type Harness, parseHarnessRef } from "../../../src/harnesses/contract/records.ts";
import { harnessNamed } from "../../../src/harnesses/contract/registry.ts";
import { isJsonObject } from "../../../src/shared/json.ts";

/**
 * The pins a file's text names, in its order: the plug-in and the version to run it at.
 *
 * @throws {Error} the text is not an object of name to version, a version is not a string, a pair is not a reference
 *   in the CLI grammar, or a name is no plug-in's
 */
export function pinsOf(text: string): [Harness, string][] {
  const parsed: unknown = JSON.parse(text);
  if (!isJsonObject(parsed)) {
    throw new Error("tests/e2e/gate/pins.json must hold an object of harness name to version");
  }

  return Object.entries(parsed).map(([name, version]) => {
    if (typeof version !== "string") {
      throw new Error(
        `tests/e2e/gate/pins.json pins ${name} to ${JSON.stringify(version)}, not a version`,
      );
    }
    parseHarnessRef(`${name}@${version}`);

    return [harnessNamed(name), version];
  });
}
