// A session file is trusted only through its version stamp, the ATIF reader, and the digest: JSON that is not a
// session file, a file with no stamp or one below the floor, ATIF text that is not a valid document, or a blob under
// a digest it does not hash to, would otherwise flow into the converter; a stamp above the current line reads, since
// the store is newer than the verified version, and goes to `from`'s notice as the version the file was written by.
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sha256Urn } from "../../../../src/atif/document/blobs.ts";
import { AtifError } from "../../../../src/atif/document/records.ts";
import { line } from "../../../../src/harnesses/example/harness/lines.ts";
import { read } from "../../../../src/harnesses/example/session/read.ts";
import { atifText } from "../../../helpers/atif/text.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { documentWith } from "../harness/fixtures.ts";

setDefaultTimeout(STORE_CAP);

const VERSION = line.current;

test("JSON that is not a session file is refused by name: no stamp, or not the shape the stamp's line wrote", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-read-test-"));
  const path = join(scratch.path, "odd.json");
  writeFileSync(path, '{"home": "/h", "atif": "", "blobs": {}}');

  await expect(read(path)).rejects.toThrow(
    `${path} is not an example session file: no version stamp`,
  );

  writeFileSync(path, JSON.stringify({ version: VERSION, home: "/h", document: {} }));

  await expect(read(path)).rejects.toThrow(`${path} is not an example session file`);

  writeFileSync(
    path,
    JSON.stringify({ version: VERSION, home: "/h", atif: "", blobs: { "not-a-digest": "AA==" } }),
  );

  await expect(read(path)).rejects.toThrow(`${path} is not an example session file`);
});

test("a stamp below the floor is refused naming the behavior, the floor, and the line; one above the current line reads as the version written by", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-read-test-"));
  const path = join(scratch.path, "stamped.json");
  const file = { home: "/h", atif: atifText(documentWith([])), blobs: {} };
  writeFileSync(path, JSON.stringify({ version: "0.9.0", ...file }));

  await expect(read(path)).rejects.toThrow(
    `${path}: file-shape: written by 0.9.0, below the floor 1.0.0; this plug-in reads 1.0.0 alone`,
  );

  writeFileSync(path, JSON.stringify({ version: "1.1.0", ...file }));

  expect((await read(path)).writtenBy).toEqual(["1.1.0"]);
});

test("ATIF text that is not a valid document is refused by the ATIF reader's own rule", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-read-test-"));
  const path = join(scratch.path, "invalid.json");
  writeFileSync(
    path,
    JSON.stringify({ version: VERSION, home: "/h", atif: '{"type": "step"}\n', blobs: {} }),
  );

  await expect(read(path)).rejects.toBeInstanceOf(AtifError);
});

test("a stored blob whose key is not the digest of its bytes is refused by name on read", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-read-test-"));
  const path = join(scratch.path, "forged.json");
  const wrongKey = sha256Urn(new Uint8Array([1]));
  const file = {
    version: VERSION,
    home: "/h",
    atif: atifText(documentWith([])),
    blobs: { [wrongKey]: "AA==" },
  };
  writeFileSync(path, JSON.stringify(file));

  await expect(read(path)).rejects.toThrow(`${path}: blob ${wrongKey} does not hash to its digest`);
});
