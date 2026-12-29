// The bin entry, shipped as dist/cli.js and run under node. Commander parses the line against the tree and prints
// its own help and usage errors; here its exits become the tool's codes: help and the version exit 0, a bare
// branch (its help on stderr) and every usage error exit 2.
import { CommanderError } from "commander";
import { program } from "./program.ts";
import { EXIT_OK, EXIT_USAGE } from "./records.ts";

// A reader that closes early (`verbatim --help | head`) is the reader's business, not a failure of the tool's.
process.stdout.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code !== "EPIPE") throw error;
});

try {
  await program().parseAsync(process.argv);
} catch (error) {
  if (!(error instanceof CommanderError)) throw error;
  process.exitCode = error.exitCode === EXIT_OK ? EXIT_OK : EXIT_USAGE;
}
