// `from`: a session in a harness home in, ATIF out, as NDJSON or, with --tar, as the archive, to a file or to
// stdout. The flag decides the format; a file name whose suffix disagrees with it is refused rather than guessed.
// The session store is the harness's, not a version's, so the plug-in alone reads it: no binary is needed, and a
// version in the reference is not consulted.
import { parseArgs } from "node:util";
import { type Blobs, writeArchive } from "../atif/blobs.ts";
import type { AtifTrajectory } from "../atif/records.ts";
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

// To stdout when no file is named; a named file takes the format the flag says, and a suffix that disagrees with
// it is refused rather than guessed.
function emit(
  out: string | undefined,
  archive: boolean,
  trajectory: AtifTrajectory,
  blobs: Blobs,
): void {
  const text = writeAtifV2(trajectory);
  if (out === undefined) {
    process.stdout.write(archive ? writeArchive(text, blobs) : text);
    return;
  }

  if (out.endsWith(ARCHIVE_SUFFIX) !== archive) {
    throw new Error(
      archive
        ? `--tar writes an archive; name the file with the ${ARCHIVE_SUFFIX} suffix`
        : `${out} names an archive; add --tar to write one`,
    );
  }

  writeAtifFile(out, trajectory, blobs);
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

    const plugin = pluginNamed(parseHarnessRef(name).name);
    const id = values.id ?? plugin.session.pick(values.home);
    const document = await plugin.session.read(values.home, id);
    if (document === undefined) {
      throw new Error(`no ${plugin.name} session ${id} under ${values.home}`);
    }

    emit(values.out, values.tar === true, document.trajectory, document.blobs);

    return EXIT_OK;
  });
}
