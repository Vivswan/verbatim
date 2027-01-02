// The single executable's main, in CommonJS as Node 24's injected script must be, and the only code that runs
// inside the executable itself: it lays the package out (layout.ts) and hands the line to the cli from that copy,
// or runs a fence's shipped script or a harness's fetched launcher in node's place. Nothing here awaits at the top
// level, which the CommonJS bundle cannot hold, and no import may carry `import.meta` into the bundle, which
// scripts/build_executable.ts refuses: of the packages, the bundle holds fs-extra with its own requires alone.
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { CLI_ASSET, laidOutPackage, programOf } from "./layout.ts";

const program = programOf(process.argv[2]);
if (program === undefined) {
  void import(pathToFileURL(join(laidOutPackage(), CLI_ASSET)).href);
} else {
  process.argv.splice(1, 1);
  void import(program);
}
