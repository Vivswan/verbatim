// Absence is ENOENT alone: a home that is a file, read as an unwritten session, would let a broken store pass as
// none yet and the probe start a session over it.
import { expect, test } from "bun:test";
import { mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isFile, isFileSync, isMissing, isPresent } from "../../src/shared/fs.ts";

test("a missing path is absent, a present one present, and a path under a file is neither: its lookup is raised; a regular file is a file, a directory or a missing path is not", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-fs-test-"));
  const file = join(scratch.path, "file");
  writeFileSync(file, "");

  expect(isPresent(join(scratch.path, "missing"))).toBe(false);
  expect(isPresent(file)).toBe(true);
  expect(() => isPresent(join(file, "below"))).toThrow(
    expect.objectContaining({ code: "ENOTDIR" }),
  );
  expect(await isFile(file)).toBe(true);
  expect(await isFile(scratch.path)).toBe(false);
  expect(await isFile(join(scratch.path, "missing"))).toBe(false);
  await expect(isFile(join(file, "below"))).rejects.toThrow(
    expect.objectContaining({ code: "ENOTDIR" }),
  );
  expect(isFileSync(file)).toBe(true);
  expect(isFileSync(scratch.path)).toBe(false);
  expect(isFileSync(join(scratch.path, "missing"))).toBe(false);
  expect(() => isFileSync(join(file, "below"))).toThrow(
    expect.objectContaining({ code: "ENOTDIR" }),
  );
  expect(isMissing(Object.assign(new Error("gone"), { code: "ENOENT" }))).toBe(true);
  expect(isMissing(Object.assign(new Error("not a dir"), { code: "ENOTDIR" }))).toBe(false);
  expect(isMissing(Object.assign(new Error("denied"), { code: "EACCES" }))).toBe(false);
  expect(isMissing("ENOENT")).toBe(false);
});
