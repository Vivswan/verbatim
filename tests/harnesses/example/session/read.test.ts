// A session file is trusted only through the ATIF reader and the digest: JSON that is not a session file, ATIF text
// that is not a valid document, or a blob under a digest it does not hash to, would otherwise flow into the converter.
import { expect, test } from "bun:test";
import { mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sha256Urn } from "../../../../src/atif/document/blobs.ts";
import { AtifError } from "../../../../src/atif/document/records.ts";
import { writeAtifV2 } from "../../../../src/atif/v2/write.ts";
import { read } from "../../../../src/harnesses/example/session/read.ts";
import { documentWith } from "../harness/fixtures.ts";

test("JSON that is not a session file is refused by name", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-read-test-"));
  const path = join(scratch.path, "odd.json");
  writeFileSync(path, '{"home": "/h", "document": {}}');

  await expect(read(path)).rejects.toThrow(`${path} is not an example session file`);

  writeFileSync(path, '{"home": "/h", "atif": "", "blobs": {"not-a-digest": "AA=="}}');

  await expect(read(path)).rejects.toThrow(`${path} is not an example session file`);
});

test("ATIF text that is not a valid document is refused by the ATIF reader's own rule", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-read-test-"));
  const path = join(scratch.path, "invalid.json");
  writeFileSync(path, '{"home": "/h", "atif": "{\\"type\\": \\"step\\"}\\n", "blobs": {}}');

  await expect(read(path)).rejects.toBeInstanceOf(AtifError);
});

test("a stored blob whose key is not the digest of its bytes is refused by name on read", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-read-test-"));
  const path = join(scratch.path, "forged.json");
  const wrongKey = sha256Urn(new Uint8Array([1]));
  const file = { home: "/h", atif: writeAtifV2(documentWith([])), blobs: { [wrongKey]: "AA==" } };
  writeFileSync(path, JSON.stringify(file));

  await expect(read(path)).rejects.toThrow(`${path}: blob ${wrongKey} does not hash to its digest`);
});
