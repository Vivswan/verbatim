// `from` through the library hands back the document `to` wrote, the newest session when no id is given; serialized,
// it is the ATIF v2 file the suite's trajectory was written from, as text or as an archive carrying the blobs, and
// `writeAtif` lays it out by the path's suffix.
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { readFile, symlink, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { buffer } from "node:stream/consumers";
import {
  from,
  resolveHarness,
  serializeAtif,
  to,
  writeAtif,
} from "../../../src/api/entry/index.ts";
import { readAtifFile } from "../../../src/atif/v2/read.ts";
import { sessionDocumentOf } from "../../../src/harnesses/contract/records/stream.ts";
import { STORE_CAP } from "../../helpers/host/constants.ts";
import { BUILD_CAP } from "../../helpers/profile/constants.ts";
import { builtExample, type SuiteFixture } from "../../helpers/profile/example.ts";

setDefaultTimeout(STORE_CAP);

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
  const byId = await sessionDocumentOf(await from({ harness: EXAMPLE, home, id: "probe-fresh" }));
  const newest = await sessionDocumentOf(await from({ harness: EXAMPLE, home }));

  expect((await buffer(serializeAtif({ session: byId, archive: false }))).toString()).toBe(
    await readFile(fx.atif("fresh"), "utf8"),
  );
  expect((await buffer(serializeAtif({ session: newest, archive: false }))).toString()).toBe(
    await readFile(fx.atif("long"), "utf8"),
  );
});

test("writeAtif writes the text at a .atif.jsonl path and the archive at a .atif.tar.zst one, which reads back and equals the serialization", async () => {
  const document = await sessionDocumentOf(
    await from({ harness: EXAMPLE, home, id: "probe-long" }),
  );
  const text = join(fx.work, "long.atif.jsonl");
  const archive = join(fx.work, "long.atif.tar.zst");

  await writeAtif({ session: document, path: text });
  await writeAtif({ session: document, path: archive });

  expect(readFileSync(text, "utf8")).toBe(await readFile(fx.atif("long"), "utf8"));
  expect(await buffer(serializeAtif({ session: document, archive: true }))).toEqual(
    readFileSync(archive),
  );
  expect((await readAtifFile(archive)).document).toEqual(document.trajectory);
});

// `from` is where a store's version stamp meets the plug-in's line: a stamp at the verified version draws no line,
// one above it goes to `notice` once per read, and one below the floor refuses by name with the line. The example
// stamps the current line on every file it writes, so the other two are planted by rewriting the stamp.
test("from gives notice one line for a session stamped above the verified version, none at it, and refuses one below the floor naming the line", async () => {
  const example = await resolveHarness({ harness: EXAMPLE });
  const stampedAt = async (version: string): Promise<string[]> => {
    const versionHome = join(fx.work, `home-at-${version}`);
    const written = await to({ harness: example, atif: fx.atif("fresh"), home: versionHome });
    const [path = ""] = written.paths;
    const file = JSON.parse(await readFile(path, "utf8")) as { version: string };
    await writeFile(path, JSON.stringify({ ...file, version }));
    const lines: string[] = [];
    await sessionDocumentOf(
      await from({ harness: EXAMPLE, home: versionHome, notice: (line) => lines.push(line) }),
    );

    return lines;
  };

  expect(await stampedAt("1.0.0")).toEqual([]);
  expect(await stampedAt("1.1.0")).toEqual([
    "example session written by 1.1.0; this plug-in is verified at 1.0.0",
  ]);
  await expect(stampedAt("0.9.0")).rejects.toThrow(
    "file-shape: written by 0.9.0, below the floor 1.0.0; this plug-in reads 1.0.0 alone",
  );
});

// A home the kernel finds nothing at holds no session, and its spelling must never reach the store: `missing/..`,
// and `dangling/..` through a link to nowhere, under the home that holds the sessions collapse under the store's
// join onto that home and would read its session. The refusal names the home as spelled, by id when one is given.
test.each([
  ["missing/..", false],
  ["dangling/..", true],
])(
  "a home spelled %s under a home holding sessions is refused as holding none, never read as that home",
  async (tail, dangling) => {
    if (dangling) await symlink(join(home, "nowhere"), join(home, "dangling"));
    const spelled = `${home}/${tail}`;

    await expect(from({ harness: EXAMPLE, home: spelled })).rejects.toThrow(
      `no example session under ${spelled}`,
    );
    await expect(from({ harness: EXAMPLE, home: spelled, id: "probe-fresh" })).rejects.toThrow(
      `no example session probe-fresh under ${spelled}`,
    );
  },
);
