// `from`: a session in a harness home in, ATIF out, as NDJSON or, with --tar, as the archive, to a file or to
// stdout. The flag decides the format; a file name whose suffix disagrees with it is refused rather than guessed.
import { pipeline } from "node:stream/promises";
import { Command, type CommandUnknownOpts } from "commander";
import {
  from,
  parseHarnessRef,
  type SessionStream,
  serializeAtif,
  writeAtif,
} from "../../api/entry/index.ts";
import { errorCode } from "../../shared/paths.ts";
import { EXIT_OK } from "../app/records.ts";
import { action, type FlagsOf, notice } from "../app/util.ts";

const ARCHIVE_SUFFIX = ".atif.tar.zst";

function line() {
  return new Command("from")
    .summary("a session in a harness home in, ATIF out")
    .description(
      "Read a session from a harness home and print it as ATIF, or write it with --out: NDJSON, or with --tar the .atif.tar.zst archive. The flag decides the format; a file name whose suffix disagrees with it is refused.",
    )
    .usage("<harness> --home <dir> [options]")
    .argument(
      "<harness>",
      "<name>[@<version>]; the plug-in alone reads a session, so no version is settled",
    )
    .requiredOption("--home <dir>", "the harness's home holding the session")
    .option(
      "--id <session-id>",
      "the session to read (default: the one the harness resumes when told nothing)",
    )
    .option("--out <file>", "write the file and print its path (default: stdout)")
    .option("--tar", `the ${ARCHIVE_SUFFIX} archive instead of NDJSON`);
}

// A reader that closes early (`verbatim from ... | head`) is the reader's business, as main.ts holds for stdout's
// own errors; the pipeline reports that closure as its failure, EPIPE. stdout is not ended: a pipeline ends its
// destination by default, after which a write to a piped stdout fails.
async function toStdout(bytes: AsyncIterable<Uint8Array>): Promise<void> {
  try {
    await pipeline(bytes, process.stdout, { end: false });
  } catch (error) {
    if (errorCode(error) !== "EPIPE") throw error;
  }
}

// To stdout when no file is named, line by line as the reader of the pipe takes them; a named file takes the format
// the flag says, and a suffix that disagrees with it is refused rather than guessed.
async function emit(
  out: string | undefined,
  archive: boolean,
  session: SessionStream,
): Promise<void> {
  if (out === undefined) {
    await toStdout(serializeAtif({ session, archive }));
    return;
  }

  if (out.endsWith(ARCHIVE_SUFFIX) !== archive) {
    throw new Error(
      archive
        ? `--tar writes an archive; name the file with the ${ARCHIVE_SUFFIX} suffix`
        : `${out} names an archive; add --tar to write one`,
    );
  }

  await writeAtif({ session, path: out });
  process.stdout.write(`${out}\n`);
}

async function runFrom(text: string, flags: FlagsOf<typeof line>): Promise<number> {
  const session = await from({
    harness: parseHarnessRef(text),
    home: flags.home,
    id: flags.id,
    notice,
  });
  await emit(flags.out, flags.tar === true, session);

  return EXIT_OK;
}

/** The `from` command: read a session and print or write it as ATIF. */
export function fromCommand(): CommandUnknownOpts {
  const command = line();

  return command.action(action(command, runFrom));
}
