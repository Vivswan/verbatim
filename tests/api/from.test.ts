// `from` through the library hands back the document `to` wrote, the newest session when no id is given; serialized,
// it is the ATIF v2 file the suite's trajectory was written from, as text or as an archive carrying the blobs, and
// `writeAtif` lays it out by the path's suffix.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { readFile, utimes } from "node:fs/promises";
import { join } from "node:path";
import { from, resolveHarness, serializeAtif, to, writeAtif } from "../../src/api/index.ts";
import { readAtifFile } from "../../src/atif/v2/read.ts";
import { BUILD_CAP } from "../helpers/profile/constants.ts";
import { builtExample, type SuiteFixture } from "../helpers/profile/example.ts";

const EXAMPLE = { name: "example" };

let fx: SuiteFixture;
let home: string;

// The two sessions get times a day apart, so the newest is the one meant and not whichever write landed last.
beforeAll(async () => {
  fx = await builtExample();
  home = join(fx.work, "home");
  const example = await resolveHarness({ harness: EXAMPLE });
  for (const [name, day] of [
    ["fresh", "2026-01-01"],
    ["long", "2026-01-02"],
  ] as const) {
    const written = await to({ harness: example, atif: fx.atif(name), home });
    for (const path of written.paths) await utimes(path, new Date(day), new Date(day));
  }
}, BUILD_CAP);

afterAll(async () => {
  await fx[Symbol.asyncDispose]();
});

test("by id, or the newest without one, the document serializes to the file it was written from", async () => {
  const byId = await from({ harness: EXAMPLE, home, id: "probe-fresh" });
  const newest = await from({ harness: EXAMPLE, home });

  expect(new TextDecoder().decode(serializeAtif({ document: byId, archive: false }))).toBe(
    await readFile(fx.atif("fresh"), "utf8"),
  );
  expect(new TextDecoder().decode(serializeAtif({ document: newest, archive: false }))).toBe(
    await readFile(fx.atif("long"), "utf8"),
  );
});

test("writeAtif writes the text at a .atif.jsonl path and the archive at a .atif.tar.zst one, which reads back and equals the serialization", async () => {
  const document = await from({ harness: EXAMPLE, home, id: "probe-long" });
  const text = join(fx.work, "long.atif.jsonl");
  const archive = join(fx.work, "long.atif.tar.zst");

  writeAtif({ document, path: text });
  writeAtif({ document, path: archive });

  expect(readFileSync(text, "utf8")).toBe(await readFile(fx.atif("long"), "utf8"));
  expect(Buffer.from(serializeAtif({ document, archive: true }))).toEqual(readFileSync(archive));
  expect(readAtifFile(archive).document).toEqual(document.trajectory);
});
