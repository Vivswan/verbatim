// `from` is the only reader users run: a session read from the wrong home or id, an archive that does not read
// back, or a round trip that changes a byte would each corrupt a user's trajectory silently.
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { readAtifFile } from "../../../src/atif/v2/read.ts";
import { locate } from "../../../src/harnesses/example/session/locate.ts";
import { CLI_CAP } from "../../helpers/host/constants.ts";
import { BUILD_CAP } from "../../helpers/profile/constants.ts";
import type { SuiteFixture } from "../../helpers/profile/example.ts";
import { fixture } from "../app/fixture.ts";
import { verbatim, verbatimUnread } from "../app/run.ts";

setDefaultTimeout(CLI_CAP);

let fx: SuiteFixture;
let home: string;

beforeAll(async () => {
  fx = await fixture();
  home = join(fx.work, "home");
  for (const name of ["fresh", "long"]) {
    const written = await verbatim("to", "example", "--atif", fx.atif(name), "--home", home);
    if (written.code !== 0) throw new Error(written.stderr);
  }
}, BUILD_CAP);

afterAll(async () => {
  await fx[Symbol.asyncDispose]();
});

test("to then from gives the suite's trajectory back byte for byte, by id and to stdout", async () => {
  const outcome = await verbatim("from", "example", "--home", home, "--id", "probe-fresh");

  expect(outcome.code).toBe(0);
  expect(outcome.stdout).toBe(await readFile(fx.atif("fresh"), "utf8"));
});

test("--out writes the file and prints its path; --tar writes an archive the reader opens", async () => {
  const out = join(fx.work, "long.atif.jsonl");
  const tar = join(fx.work, "long.atif.tar.zst");
  const bare = join(fx.work, "long.bin");
  const disagreeing = await verbatim(
    "from",
    "example",
    "--home",
    home,
    "--id",
    "probe-long",
    "--out",
    bare,
    "--tar",
  );
  const unflagged = await verbatim(
    "from",
    "example",
    "--home",
    home,
    "--id",
    "probe-long",
    "--out",
    tar,
  );

  expect(disagreeing.code).toBe(2);
  expect(disagreeing.stderr).toMatch(
    /--tar writes an archive; name the file with the \.atif\.tar\.zst suffix/,
  );
  expect(unflagged.code).toBe(2);
  expect(unflagged.stderr).toMatch(/names an archive; add --tar to write one/);
  expect(existsSync(bare)).toBe(false);
  expect(existsSync(tar)).toBe(false);

  const plain = await verbatim(
    "from",
    "example",
    "--home",
    home,
    "--id",
    "probe-long",
    "--out",
    out,
  );
  const archived = await verbatim(
    "from",
    "example",
    "--home",
    home,
    "--id",
    "probe-long",
    "--out",
    tar,
    "--tar",
  );

  // The file is stamped at the verified version, so the read gives no notice and stderr is empty.
  expect(plain).toEqual({ code: 0, stdout: `${out}\n`, stderr: "" });
  expect(await readFile(out, "utf8")).toBe(await readFile(fx.atif("long"), "utf8"));
  expect(archived.code).toBe(0);
  expect((await readAtifFile(tar)).document.trajectories[0]?.steps.length).toBe(7);
});

test("from reads through the plug-in alone: a version with no binary and no profile works", async () => {
  const outcome = await verbatim("from", "example@9.9.9", "--home", home, "--id", "probe-fresh");

  expect(outcome.code).toBe(0);
  expect(outcome.stdout).toBe(await readFile(fx.atif("fresh"), "utf8"));
});

// Two faults at once: the line parses whole before the harness is looked up, and the harness before the home is read.
test.each([
  [
    "a missing --home before an unknown harness",
    ["nope"],
    /^verbatim from: required option '--home <dir>' not specified/,
  ],
  [
    "an unknown harness before a missing home",
    ["nope", "--home", "/nonexistent"],
    /^verbatim from: unknown harness "nope"/,
  ],
])("two faults at once: %s", async (_name, args, stderr) => {
  const outcome = await verbatim("from", ...args);

  expect(outcome.code).toBe(2);
  expect(outcome.stderr).toMatch(stderr);
});

test("without --id the newest session is read, and a missing --home is a usage refusal", async () => {
  const newest = await verbatim("from", "example", "--home", home);
  const usage = await verbatim("from", "example");

  expect(newest.code).toBe(0);
  expect(newest.stdout).toBe(await readFile(fx.atif("long"), "utf8"));
  expect(usage.code).toBe(2);
  expect(usage.stderr).toMatch(/^verbatim from: required option '--home <dir>' not specified/);
});

// A session a newer example wrote, its stamp rewritten by hand above the verified version: the trajectory still
// comes back whole on stdout, and stderr is the one notice line and nothing else.
test("a session stamped above the verified version reads with the trajectory on stdout and exactly one notice line on stderr", async () => {
  const newer = join(fx.work, "home-newer");
  const written = await verbatim("to", "example", "--atif", fx.atif("fresh"), "--home", newer);
  if (written.code !== 0) throw new Error(written.stderr);

  const path = locate(newer, "probe-fresh");
  const file = JSON.parse(await readFile(path, "utf8")) as { version: string };
  await writeFile(path, JSON.stringify({ ...file, version: "1.1.0" }));

  const outcome = await verbatim("from", "example", "--home", newer, "--id", "probe-fresh");

  expect(outcome).toEqual({
    code: 0,
    stdout: await readFile(fx.atif("fresh"), "utf8"),
    stderr: "verbatim: example session written by 1.1.0; this plug-in is verified at 1.0.0\n",
  });
});

// A reader that closes the pipe before the tool writes (`verbatim from ... | head`, done early) is the reader's
// business: the tool exits 0 and says nothing, as a full read of a file at the verified version does, where the
// pipeline's EPIPE alone would exit 2 with the error.
test("a reader closing stdout early leaves from at exit 0 and silent", async () => {
  const outcome = await verbatimUnread("from", "example", "--home", home, "--id", "probe-long");

  expect(outcome).toEqual({ code: 0, stderr: "" });
});
