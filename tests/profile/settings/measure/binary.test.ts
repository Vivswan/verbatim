// The scan decides which keys the probes run at all, and a name read as absent is a setting left out of the
// profile with no word: a name split across two reads, a scan that trusted a packed binary's silence, or an
// overlap shorter than the longest name, cutting it at a window's edge, would each drift under every other test.
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CHUNK_BYTES, namesCarried } from "../../../../src/profile/settings/measure/binary.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";

setDefaultTimeout(STORE_CAP);

// A filler no name matches: every byte one more than the last and none a letter, so no name recurs in it and no
// match runs on into it.
const FILLER = Buffer.from(Array.from({ length: 64 }, (_, byte) => byte));

// The names planted, by offset; one straddles the first window's edge with twelve bytes before it, so a scan that
// kept the cut would read the partial "verbatim_bou" as a name.
const PLANTED: Readonly<Record<number, string>> = {
  1000: "verbatim_alpha",
  [CHUNK_BYTES - 12]: "verbatim_boundary",
  [CHUNK_BYTES + 100]: "verbatim_control",
  [CHUNK_BYTES + 3000]: "verbatim_tail",
};

// A file one window and a little over, hand-filled, with the names written in at their offsets.
function plantedFile(dir: string): string {
  const bytes = Buffer.alloc(CHUNK_BYTES + 4096, FILLER);
  for (const [offset, name] of Object.entries(PLANTED)) bytes.write(name, Number(offset), "utf8");

  const path = join(dir, "binary");
  writeFileSync(path, bytes);

  return path;
}

test("the names carried are exactly the planted ones, the one across the window edge included, and the scan refuses when the control is absent", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-binary-test-"));
  const path = plantedFile(scratch.path);
  const names = ["verbatim_alpha", "verbatim_boundary", "verbatim_absent", "verbatim_tail"];

  expect(await namesCarried(path, names, "verbatim_control")).toEqual(
    new Set(["verbatim_alpha", "verbatim_boundary", "verbatim_tail"]),
  );
  await expect(namesCarried(path, names, "verbatim_missing")).rejects.toThrow(
    `${path} does not carry "verbatim_missing"`,
  );
});
