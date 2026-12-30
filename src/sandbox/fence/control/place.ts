// The shipped script the fence pick runs inside a backend asked to show the laid tree at a claim: the placement
// reading where this process is, the marker file named by the one argument read, as one JSON line on stdout.

import { readPlacement } from "./placement.ts";

const [markerPath] = process.argv.slice(2);
if (markerPath === undefined) throw new Error("usage: place <marker-file>");

process.stdout.write(`${JSON.stringify(readPlacement(markerPath))}\n`);
