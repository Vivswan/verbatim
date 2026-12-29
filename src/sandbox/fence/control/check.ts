// The shipped script the fence pick runs inside each backend: the network control where this process is, its
// reading as one JSON line on stdout.

import { checkNetwork } from "./network.ts";

process.stdout.write(`${JSON.stringify(await checkNetwork())}\n`);
