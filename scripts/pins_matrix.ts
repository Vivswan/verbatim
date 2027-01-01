// The release gate's matrix from the pins file, in GitHub's step-output grammar, one key per set of cells:
//   release=[...]   each harness under the probe name, its own run, then each family's release string per route
//   catalog=[...]   each harness under the probe name, then every string its families list per route
// A cell is `{harness, model}` under the launcher's own route and `{harness, model, provider}` under the provider
// identity the string's family names (tests/helpers/repo/pins.ts `cellsOf`), in the file's order, and each is one
// job, so a new string is one line in the pins file and none in a workflow. The fan-out goes to stderr, the step's log, one
// line per matrix with the job count and each harness's share, so a reader sees what a pins change costs. The file
// is read as both tiers read it, so one off its grammar fails the matrix job by name before any runner starts.
import { readFileSync } from "node:fs";
import { countBy } from "es-toolkit";
import { messageOf } from "../src/shared/error.ts";
import {
  allMembers,
  type Cell,
  cellsOf,
  type Family,
  type Pin,
  pinsOf,
  releaseMembers,
} from "../tests/helpers/repo/pins.ts";

const USAGE = "usage: bun run pins:matrix <pins file>";

/** One matrix: its output key, and the members of a family it fans out beyond the probe name. */
interface Matrix {
  readonly key: string;
  readonly listed: (family: Family) => readonly string[];
}

const MATRICES: readonly Matrix[] = [
  { key: "release", listed: releaseMembers },
  { key: "catalog", listed: allMembers },
];

function fail(message: string): never {
  process.stderr.write(`pins_matrix: ${message}\n`);
  process.exit(1);
}

// The fan-out of one matrix's cells: the job count, then each harness's share in the pins' order.
function fanOut(key: string, pins: readonly Pin[], cells: readonly Cell[]): string {
  const counts = countBy(cells, (cell) => cell.harness);
  const shares = pins.map((pin) => `${pin.plugin.name} ${counts[pin.plugin.name] ?? 0}`);

  return `pins_matrix: ${key} ${cells.length} jobs (${shares.join(", ")})\n`;
}

const [file, ...extra] = process.argv.slice(2);
if (file === undefined || extra.length > 0) fail(USAGE);

let pins: Pin[];
try {
  pins = pinsOf(readFileSync(file, "utf8"));
} catch (error) {
  fail(`${file}: ${messageOf(error)}`);
}

for (const { key, listed } of MATRICES) {
  const cells = pins.flatMap((pin) => cellsOf(pin, listed));
  process.stdout.write(`${key}=${JSON.stringify(cells)}\n`);
  process.stderr.write(fanOut(key, pins, cells));
}
