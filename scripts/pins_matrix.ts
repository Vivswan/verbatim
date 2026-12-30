// The release gate's matrix from the pins file, in GitHub's step-output grammar, one key per set of runs:
//   release=[...]   each harness under the probe name, its own run, then under each family's release string
//   catalog=[...]   each harness under the probe name, then under every string its families list
// A run is `{harness, model}`, in the file's order, and each is one job, so a new string is one line in the pins
// file and none in a workflow. The file is read as both tiers read it, so one off its grammar fails the matrix job by
// name before any runner starts.
import { readFileSync } from "node:fs";
import { PROBE_MODEL } from "../src/profile/store/records.ts";
import { messageOf } from "../src/shared/error.ts";
import { type Pin, pinnedModels, pinsOf, releaseModels } from "../tests/helpers/repo/pins.ts";

const USAGE = "usage: bun run pins:matrix <pins file>";

/** One job of the matrix: the harness, and the model string its run is under, the probe name for the harness's own run. */
interface MatrixRun {
  readonly harness: string;
  readonly model: string;
}

function fail(message: string): never {
  process.stderr.write(`pins_matrix: ${message}\n`);
  process.exit(1);
}

// Each pin's runs: its own under the probe name, then one under each string `listed` reads from it.
function runsOf(pins: readonly Pin[], listed: (pin: Pin) => string[]): MatrixRun[] {
  return pins.flatMap((pin) =>
    [PROBE_MODEL, ...listed(pin)].map((model) => ({ harness: pin.plugin.name, model })),
  );
}

const [file, ...extra] = process.argv.slice(2);
if (file === undefined || extra.length > 0) fail(USAGE);

let pins: Pin[];
try {
  pins = pinsOf(readFileSync(file, "utf8"));
} catch (error) {
  fail(`${file}: ${messageOf(error)}`);
}

process.stdout.write(
  `release=${JSON.stringify(runsOf(pins, releaseModels))}\ncatalog=${JSON.stringify(runsOf(pins, pinnedModels))}\n`,
);
