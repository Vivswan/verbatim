// Moves tests/e2e/gate/pins.json to the versions the nightly's green harnesses resolved to: one file per harness under the
// artifact directory, named for the harness and holding the version, each pair held to the CLI's reference grammar.
// The file is rewritten only when a pin moved, and the moved pins are printed as `name@version`, comma separated, for
// the step's output; nothing is printed when nothing moved. The shell this replaces may nest no construct in another.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseHarnessRef, printHarnessRef } from "../src/harnesses/contract/records.ts";
import { messageOf } from "../src/shared/error.ts";
import { isJsonObject } from "../src/shared/json.ts";

const USAGE = "usage: bun run pins:bump <artifact directory> <pins file>";

function fail(message: string): never {
  process.stderr.write(`bump_pins: ${message}\n`);
  process.exit(1);
}

// The pins file at the boundary: an object of harness name to version string.
function pinsOf(path: string): Record<string, string> {
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (!isJsonObject(parsed)) fail(`${path} must hold an object of harness name to version`);

  return Object.fromEntries(
    Object.entries(parsed).map(([name, version]) => {
      if (typeof version !== "string") {
        fail(`${path} pins ${name} to ${JSON.stringify(version)}, not a version`);
      }

      return [name, version];
    }),
  );
}

// The versions the artifacts carry: a file per harness, its content the version, in name order so the pins file and
// the moved list read the same on every runner. An empty file carries none, and a directory that is not there (no
// harness was green) carries none either.
function resolvedIn(directory: string): [string, string][] {
  if (!existsSync(directory)) return [];

  return readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((entry): [string, string] => [
      entry.name,
      readFileSync(join(directory, entry.name), "utf8").trim(),
    ])
    .filter(([, version]) => version !== "");
}

// Each pair is held to the CLI's reference grammar before it is written.
function checked(resolved: readonly [string, string][]): void {
  for (const [name, version] of resolved) {
    try {
      parseHarnessRef(`${name}@${version}`);
    } catch (error) {
      fail(messageOf(error));
    }
  }
}

const [directory, file, ...extra] = process.argv.slice(2);
if (directory === undefined || file === undefined || extra.length > 0) fail(USAGE);

const before = pinsOf(file);
const resolved = resolvedIn(directory);
checked(resolved);

const after = { ...before, ...Object.fromEntries(resolved) };
const moved = Object.entries(after)
  .filter(([name, version]) => before[name] !== version)
  .map(([name, version]) => printHarnessRef({ name, version }));
if (moved.length > 0) writeFileSync(file, `${JSON.stringify(after, null, 2)}\n`);

process.stdout.write(`${moved.join(", ")}\n`);
