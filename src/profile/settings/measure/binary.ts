// Which candidate names the pinned binary's bytes carry decides which keys are probed at all, so a name read as
// absent when the build only failed to look would leave a live setting out of the profile with no word: a name
// split across two reads of the file, or a packed or encrypted executable that carries no name in the clear. The
// scan reads the file as bytes in overlapping windows, and refuses outright unless a name known to be in the
// binary is found.

import { Buffer } from "node:buffer";
import { open } from "node:fs/promises";

/** The bytes read per window; a name across two windows is found by the overlap the next window keeps. */
export const CHUNK_BYTES = 16 * 1024 * 1024;

// The file as windows of CHUNK_BYTES, each led by the last `overlap` bytes of the one before, so a name across the
// edge stands whole in the next.
async function* windows(path: string, overlap: number): AsyncGenerator<Buffer> {
  await using file = await open(path, "r");
  let tail = Buffer.alloc(0);
  for (;;) {
    const chunk = Buffer.allocUnsafe(CHUNK_BYTES);
    const { bytesRead } = await file.read(chunk, 0, CHUNK_BYTES, null);
    const bytes = Buffer.concat([tail, chunk.subarray(0, bytesRead)]);

    yield bytes;

    if (bytesRead < CHUNK_BYTES) return;

    tail = bytes.subarray(Math.max(0, bytes.length - overlap));
  }
}

/**
 * The names among `names` the file at `path` carries as UTF-8 bytes.
 *
 * @param control - a name the binary is known to carry; its absence refuses the scan, since a packed or encrypted
 *   executable reads every name as absent
 * @throws {Error} the file does not carry `control`, naming the path
 */
export async function namesCarried(
  path: string,
  names: readonly string[],
  control: string,
): Promise<ReadonlySet<string>> {
  const wanted = [...new Set([...names, control])].map((name) => ({
    name,
    bytes: Buffer.from(name, "utf8"),
  }));
  const overlap = Math.max(0, ...wanted.map((each) => each.bytes.length));
  const carried = new Set<string>();

  // Buffer.includes over the bytes as they are, rather than a multi-pattern text matcher: a matcher wants the file
  // decoded as one string, which doubles the memory and mangles every byte that is no UTF-8.
  for await (const window of windows(path, overlap)) {
    for (const { name, bytes } of wanted) {
      if (!carried.has(name) && window.includes(bytes)) carried.add(name);
    }

    if (carried.size === wanted.length) break;
  }

  if (!carried.has(control)) {
    throw new Error(
      `${path} does not carry ${JSON.stringify(control)}: a packed or encrypted executable reads every name as absent`,
    );
  }

  return new Set(names.filter((name) => carried.has(name)));
}
