// `from`: a session in a harness home in, ATIF out, as NDJSON or, with --tar, as the archive, to a file or to
// stdout. The flag decides the format; a file name whose suffix disagrees with it is refused rather than guessed.
import { parseArgs } from "node:util";
import {
  from,
  parseHarnessRef,
  type SessionDocument,
  serializeAtif,
  writeAtif,
} from "../../api/index.ts";
import { EXIT_OK } from "../app/records.ts";
import { runCommand } from "../app/util.ts";

const USAGE =
  "usage: verbatim from <harness>[@<version>] --home <dir> [--id <session-id>] [--out <file>] [--tar]";
const ARCHIVE_SUFFIX = ".atif.tar.zst";
const OPTIONS = {
  home: { type: "string" },
  id: { type: "string" },
  out: { type: "string" },
  tar: { type: "boolean" },
} as const;

// To stdout when no file is named; a named file takes the format the flag says, and a suffix that disagrees with
// it is refused rather than guessed.
function emit(out: string | undefined, archive: boolean, document: SessionDocument): void {
  if (out === undefined) {
    process.stdout.write(serializeAtif({ document, archive }));
    return;
  }

  if (out.endsWith(ARCHIVE_SUFFIX) !== archive) {
    throw new Error(
      archive
        ? `--tar writes an archive; name the file with the ${ARCHIVE_SUFFIX} suffix`
        : `${out} names an archive; add --tar to write one`,
    );
  }

  writeAtif({ document, path: out });
  process.stdout.write(`${out}\n`);
}

/** Read a session and print or write it as ATIF. */
export async function runFrom(args: readonly string[]): Promise<number> {
  return runCommand("from", async () => {
    const { values, positionals } = parseArgs({
      args: [...args],
      options: OPTIONS,
      strict: true,
      allowPositionals: true,
    });
    const [name, ...extra] = positionals;
    if (name === undefined || extra.length > 0 || values.home === undefined) throw new Error(USAGE);

    const document = await from({
      harness: parseHarnessRef(name),
      home: values.home,
      id: values.id,
    });
    emit(values.out, values.tar === true, document);

    return EXIT_OK;
  });
}
