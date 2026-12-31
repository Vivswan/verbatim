// `from` through the library hands back the document `to` wrote, the newest session when no id is given; serialized,
// it is the ATIF v2 file the suite's trajectory was written from, as text or as an archive carrying the blobs, and
// `writeAtif` lays it out by the path's suffix.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { readFile, symlink, utimes } from "node:fs/promises";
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
import { BUILD_CAP } from "../../helpers/profile/constants.ts";
import { builtExample, type SuiteFixture } from "../../helpers/profile/example.ts";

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

  expect((await buffer(serializeAtif({ document: byId, archive: false }))).toString()).toBe(
    await readFile(fx.atif("fresh"), "utf8"),
  );
  expect((await buffer(serializeAtif({ document: newest, archive: false }))).toString()).toBe(
    await readFile(fx.atif("long"), "utf8"),
  );
});

test("writeAtif writes the text at a .atif.jsonl path and the archive at a .atif.tar.zst one, which reads back and equals the serialization", async () => {
  const document = await from({ harness: EXAMPLE, home, id: "probe-long" });
  const text = join(fx.work, "long.atif.jsonl");
  const archive = join(fx.work, "long.atif.tar.zst");

  await writeAtif({ document, path: text });
  await writeAtif({ document, path: archive });

  expect(readFileSync(text, "utf8")).toBe(await readFile(fx.atif("long"), "utf8"));
  expect(await buffer(serializeAtif({ document, archive: true }))).toEqual(readFileSync(archive));
  expect((await readAtifFile(archive)).document).toEqual(document.trajectory);
});

// `from` is where a reader's version stamp meets the plug-in's verified one: the line goes to `notice` once per
// read, and a session at the verified version draws none. Both arms are written through `to` from one document,
// its agent version set by hand, since the example store carries the version as given.
test("from gives notice one line naming a session's version against the verified one, and none at the verified version", async () => {
  const read = await readAtifFile(fx.atif("fresh"));
  const example = await resolveHarness({ harness: EXAMPLE });
  const linesAt = async (version: string): Promise<string[]> => {
    const document = {
      ...read.document,
      trajectories: read.document.trajectories.map((record) => ({
        ...record,
        trajectory: { ...record.trajectory, agent: { ...record.trajectory.agent, version } },
      })),
    };
    const path = join(fx.work, `at-${version}.atif.jsonl`);
    const versionHome = join(fx.work, `home-at-${version}`);
    await writeAtif({ document: { trajectory: document, blobs: new Map() }, path });
    await to({ harness: example, atif: path, home: versionHome });
    const lines: string[] = [];
    await from({ harness: EXAMPLE, home: versionHome, notice: (line) => lines.push(line) });

    return lines;
  };

  expect(await linesAt("1.0.0")).toEqual([]);
  expect(await linesAt("0.9.0")).toEqual([
    "example session written by 0.9.0; this plug-in is verified at 1.0.0",
  ]);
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
