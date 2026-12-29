// Moves tests/e2e/gate/pins.json to the versions the nightly's green harnesses resolved to: one file per harness under the
// artifact directory, named for the harness and holding the version. A moved pin keeps its models, a harness not yet
// pinned is appended with none, and the file is rewritten only when a pin moved, as biome's formatter has it, since
// `biome ci` judges the bump's pull request. The moved pins go to stdout as `name@version`, comma separated, for the
// step's output.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { printHarnessRef } from "../src/harnesses/contract/records.ts";
import { messageOf } from "../src/shared/error.ts";
import { isPresent } from "../src/shared/fs.ts";
import { type Pin, pinOf, pinsOf, printPins } from "../tests/helpers/repo/pins.ts";
import { biomeFormatted } from "./biome.ts";

const USAGE = "usage: bun run pins:bump <artifact directory> <pins file>";
// The path the formatter reads its rules for: the text is formatted as the pins file is, whatever path it is written to.
const PINS_PATH = "tests/e2e/gate/pins.json";

function fail(message: string): never {
  process.stderr.write(`bump_pins: ${message}\n`);
  process.exit(1);
}

// The pins file as the tiers read it; one outside its grammar is refused under its path.
function pinned(path: string): Pin[] {
  try {
    return pinsOf(readFileSync(path, "utf8"));
  } catch (error) {
    fail(`${path}: ${messageOf(error)}`);
  }
}

// The versions the artifacts carry: a file per harness, its content the version, in name order so the pins file and
// the moved list read the same on every runner. An empty file carries none, and a directory that is not there (no
// harness was green) carries none either; a path that is there and is no directory fails as the read of it does.
function resolvedIn(directory: string): [string, string][] {
  if (!isPresent(directory)) return [];

  return readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((entry): [string, string] => [
      entry.name,
      readFileSync(join(directory, entry.name), "utf8").trim(),
    ])
    .filter(([, version]) => version !== "");
}

// A moved pin held to the pins file's own rule before it is written: the reference grammar, and a plug-in's name.
function checked(name: string, version: string, models: readonly string[]): Pin {
  try {
    return pinOf(name, version, models);
  } catch (error) {
    fail(messageOf(error));
  }
}

/** The pins after the bump, and the references of those that moved or were appended, in the pins' order. */
interface Merged {
  readonly pins: Pin[];
  readonly moved: string[];
}

// The pins with each resolved version in place, its models kept, and a harness not yet pinned appended with none.
function merged(before: readonly Pin[], resolved: readonly [string, string][]): Merged {
  const versions = new Map(resolved);
  const known = new Set(before.map((pin) => pin.plugin.name));
  const moved: string[] = [];
  const pins = before.map((pin) => {
    const name = pin.plugin.name;
    const version = versions.get(name);
    if (version === undefined || version === pin.version) return pin;

    moved.push(printHarnessRef({ name, version }));

    return checked(name, version, pin.models);
  });
  for (const [name, version] of resolved) {
    if (known.has(name)) continue;

    moved.push(printHarnessRef({ name, version }));
    pins.push(checked(name, version, []));
  }

  return { pins, moved };
}

// The text as biome's formatter has it for the pins file.
function formatted(text: string): string {
  try {
    return biomeFormatted(PINS_PATH, text);
  } catch (error) {
    fail(messageOf(error));
  }
}

const [directory, file, ...extra] = process.argv.slice(2);
if (directory === undefined || file === undefined || extra.length > 0) fail(USAGE);

const { pins, moved } = merged(pinned(file), resolvedIn(directory));
if (moved.length > 0) writeFileSync(file, formatted(printPins(pins)));

process.stdout.write(`${moved.join(", ")}\n`);
