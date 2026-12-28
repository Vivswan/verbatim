// `from`: a session in a harness home in, ATIF out, as NDJSON or, with --tar, as the archive, to a file or to
// stdout. The flag decides the format; a file name whose suffix disagrees with it is refused rather than guessed.
// The session store is the harness's, not a version's, so the plug-in alone reads it: no binary is needed, and a
// version in the reference is not consulted.
import { parseArgs } from "node:util";
import { writeArchive } from "../atif/blobs.ts";
import { writeAtifFile, writeAtifV2 } from "../atif/write.ts";
import { parseHarnessRef } from "../harnesses/records.ts";
import { EXIT_OK } from "./records.ts";
import { pluginNamed, runCommand } from "./util.ts";

const USAGE =
  "usage: verbatim from <harness>[@<version>] --home <dir> [--id <session-id>] [--out <file>] [--tar]";
const ARCHIVE_SUFFIX = ".atif.tar.zst";
const OPTIONS = {
  home: { type: "string" },
  id: { type: "string" },
  out: { type: "string" },
  tar: { type: "boolean" },
} as const;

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

    const plugin = pluginNamed(parseHarnessRef(name).name);
    const path = plugin.session.locate(values.home, values.id);
    const { trajectory, blobs } = await plugin.session.read(path);
    const text = writeAtifV2(trajectory);
    const archive = values.tar === true;
    if (values.out === undefined) {
      process.stdout.write(archive ? writeArchive(text, blobs) : text);
      return EXIT_OK;
    }

    if (values.out.endsWith(ARCHIVE_SUFFIX) !== archive) {
      throw new Error(
        archive
          ? `--tar writes an archive; name the file with the ${ARCHIVE_SUFFIX} suffix`
          : `${values.out} names an archive; add --tar to write one`,
      );
    }

    writeAtifFile(values.out, trajectory, blobs);
    process.stdout.write(`${values.out}\n`);

    return EXIT_OK;
  });
}
