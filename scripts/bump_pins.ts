// Moves tests/e2e/gate/pins.json to the versions the nightly's green harnesses resolved to: one file per harness under the
// artifact directory, named for the harness and holding the version, each pair held to the CLI's reference grammar.
// The file is rewritten only when a pin moved, and the moved pins are printed as `name@version`, comma separated, for
// the step's output; nothing is printed when nothing moved. The shell this replaces may nest no construct in another.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { printHarnessRef } from "../src/harnesses/contract/records.ts";
import { messageOf } from "../src/shared/error.ts";
import { pinOf, pinsOf } from "../tests/helpers/repo/pins.ts";

const USAGE = "usage: bun run pins:bump <artifact directory> <pins file>";

function fail(message: string): never {
  process.stderr.write(`bump_pins: ${message}\n`);
  process.exit(1);
}

// The pins file as the tiers read it, by harness name; one outside its grammar is refused under its path.
function pinned(path: string): Record<string, string> {
  try {
    return Object.fromEntries(
      pinsOf(readFileSync(path, "utf8")).map(([plugin, version]) => [plugin.name, version]),
    );
  } catch (error) {
    fail(`${path}: ${messageOf(error)}`);
  }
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

// Each pair is held to the pins file's own rule before it is written: the reference grammar, and a plug-in's name.
function checked(resolved: readonly [string, string][]): void {
  for (const [name, version] of resolved) {
    try {
      pinOf(name, version);
    } catch (error) {
      fail(messageOf(error));
    }
  }
}

const [directory, file, ...extra] = process.argv.slice(2);
if (directory === undefined || file === undefined || extra.length > 0) fail(USAGE);

const before = pinned(file);
const resolved = resolvedIn(directory);
checked(resolved);

const after = { ...before, ...Object.fromEntries(resolved) };
const moved = Object.entries(after)
  .filter(([name, version]) => before[name] !== version)
  .map(([name, version]) => printHarnessRef({ name, version }));
if (moved.length > 0) writeFileSync(file, `${JSON.stringify(after, null, 2)}\n`);

process.stdout.write(`${moved.join(", ")}\n`);
