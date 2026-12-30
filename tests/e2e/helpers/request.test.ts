// The release tier once took any JSON object on stdout for a printed request, `{}` included; the reader now asks for the
// neutral shape's required fields, and these are its controls: the shape comes back as the object, and what is
// not it comes back as nothing.
//
// The check's verdict is proved on one real run of the example, since no real harness runs here: a prompt planted
// into a copy of the stored profile, over after-compaction, the one member whose field the example's store refuses,
// so the run shows the drop line beside the remainder as the CLI prints them, which the exact and the inexact
// reading must judge apart. The agreeing run and the clean run are outcomes as the CLI collects them.
//
// The tier's build keeps a stored profile built in the run's fence and asks for a rebuild of one built in another:
// the gate's cache is keyed by the fence, so a mismatch is the local cache's case, where a bwrap profile would
// otherwise serve a run that asked for the container. The build records the rebuild flag and writes the example's
// profile in the fence asked for.
//
// A stored file that is no profile, and a build that exits 0 leaving none, are the build's failure, named: the gate
// restores the file, so a corrupt one must reach the summary as a verdict rather than end the test in a throw.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { printHarnessRef, profileShow, resolveHarness, to } from "../../../src/api/entry/index.ts";
import { EXIT_DRIFT, EXIT_OK } from "../../../src/cli/app/records.ts";
import {
  cacheRoot,
  type Fence,
  PROBE_MODEL,
  printProfileKey,
  profilePath,
} from "../../../src/profile/store/records.ts";
import {
  buildCommand,
  MissingProfileError,
  writeProfile,
} from "../../../src/profile/store/store.ts";
import type { Collected } from "../../../src/sandbox/process/util.ts";
import { verbatimWith } from "../../cli/app/run.ts";
import { BUILD_CAP } from "../../helpers/profile/constants.ts";
import { builtExample, EXAMPLE_FIELDS, exampleProfile } from "../../helpers/profile/example.ts";
import { builtProfile, checkVerdict, neutralRequest, type Run, undroppedSuite } from "./request.ts";

// The one field of the after-compaction member the example's store has no place for.
const COMPACTION_COUNT = "steps[7].compaction.tokens_before";

// A clean check as the CLI collects one: exit 0 and nothing on either stream.
const CLEAN: Collected = { code: EXIT_OK, stdout: "", stderr: "" };

// A printed request in the neutral shape, its required fields alone.
const NEUTRAL = {
  harness: { name: "example", version: "1.0.0" },
  model: "example-model",
  params: { max_tokens: 1024 },
};

test(
  "builtProfile builds plainly where nothing is stored, keeps a stored profile of the run's fence, and asks for a rebuild of one built in another fence",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-built-profile-"));
    const root = cacheRoot({ XDG_CACHE_HOME: scratch.path });
    const key = { harness: EXAMPLE_FIELDS.harness, model: PROBE_MODEL };
    const rebuilds: boolean[] = [];
    const build: Run = async (_command, ...flags) => {
      rebuilds.push(flags.includes("--rebuild"));
      await writeProfile(
        root,
        exampleProfile({ fence: flags[flags.indexOf("--fence") + 1] as Fence }),
      );

      return { code: 0, stdout: "", stderr: "" };
    };

    for (const fence of ["bwrap", "bwrap", "container"] as const) {
      await builtProfile(build, key, scratch.path, fence);
    }

    expect(rebuilds).toEqual([false, false, true]);
  },
  BUILD_CAP,
);

test("builtProfile names a stored file that is no profile, and a build that exits 0 leaving none, as the failure, and runs no build on the former", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-built-profile-"));
  const key = { harness: EXAMPLE_FIELDS.harness, model: PROBE_MODEL };
  const corrupt = join(scratch.path, "corrupt");
  const empty = join(scratch.path, "empty");
  const path = profilePath(cacheRoot({ XDG_CACHE_HOME: corrupt }), key);
  const builds: string[] = [];
  const build: Run = async (command) => {
    builds.push(command);

    return { code: 0, stdout: "", stderr: "" };
  };
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "{");

  const built = await builtProfile(build, key, corrupt, "bwrap");
  const unwritten = await builtProfile(build, key, empty, "bwrap");

  expect(built).toEqual({
    failure: `the cache's file for ${printProfileKey(key)} is not its profile:\n${path} is not JSON; run \`${buildCommand(key, true)}\``,
  });
  expect(unwritten).toEqual({
    failure: `the build exited 0 and left no profile to read:\n${new MissingProfileError(key, profilePath(cacheRoot({ XDG_CACHE_HOME: empty }), key)).message}`,
  });
  expect(builds).toEqual(["profile build"]);
});

test.each([
  ["the neutral shape", JSON.stringify(NEUTRAL), true],
  [
    "the neutral shape with its lists",
    JSON.stringify({ ...NEUTRAL, system: [], messages: [] }),
    true,
  ],
  ["an empty object", "{}", false],
  [
    "a wire body, which names no harness and no params",
    '{"model":"m","max_tokens":1,"messages":[]}',
    false,
  ],
  [
    "a request whose harness names no version",
    JSON.stringify({ ...NEUTRAL, harness: { name: "example" } }),
    false,
  ],
  [
    "a request whose harness names no name",
    JSON.stringify({ ...NEUTRAL, harness: { version: "1.0.0" } }),
    false,
  ],
  ["a request without a model", JSON.stringify({ ...NEUTRAL, model: undefined }), false],
  ["a request without params", JSON.stringify({ ...NEUTRAL, params: undefined }), false],
  ["a request whose model is no string", JSON.stringify({ ...NEUTRAL, model: null }), false],
  ["a request whose params are a list", JSON.stringify({ ...NEUTRAL, params: [] }), false],
  ["a list", "[]", false],
  ["text that is no JSON", "verbatim request: refused", false],
])("%s: %p", (_name, text, printed) => {
  expect(neutralRequest(text)).toEqual(printed ? JSON.parse(text) : undefined);
});

test(
  "a planted prompt under --drop-unsupported over after-compaction exits with the remainder beside the dropped path, failed under an exact profile and passed under an inexact one; the agreeing, clean and undropped verdicts read constructed outcomes",
  async () => {
    await using fx = await builtExample();
    const harness = await resolveHarness({ harness: { name: "example" } });
    const written = await to({
      harness,
      atif: fx.atif("after-compaction"),
      home: join(fx.work, "home"),
      dropUnsupported: true,
    });
    const compaction = written.dropped.map((field) => field.path);
    const cache = join(fx.work, "cache");
    const stored = await profileShow({ harness });
    await writeProfile(cacheRoot({ XDG_CACHE_HOME: cache }), {
      ...stored,
      prompt: { ...stored.prompt, text: `${stored.prompt.text} Be brief.` },
    });
    const planted = await verbatimWith(
      { XDG_CACHE_HOME: cache },
      "request",
      printHarnessRef(harness),
      "--atif",
      fx.atif("after-compaction"),
      "--turn",
      "Next.",
      "--drop-unsupported",
      "--check",
    );
    // The same check with derived and live agreeing: exit 0, the drop line alone.
    const agreeing: Collected = { code: EXIT_OK, stdout: "", stderr: planted.stderr };
    const exact = checkVerdict("after-compaction --turn", compaction, planted, true);
    const inexact = checkVerdict("after-compaction --turn", compaction, planted, false);

    expect(compaction).toEqual([COMPACTION_COUNT]);
    expect(planted.code).toBe(EXIT_DRIFT);
    expect(planted.stdout).toContain("Be brief.");
    expect(exact.label).toStartWith("request --check after-compaction --turn");
    expect(exact.ok).toBe(false);
    expect(exact.detail).toContain(planted.stdout);
    expect(inexact.label).toStartWith("request --check after-compaction --turn");
    expect(inexact.ok).toBe(true);
    expect(inexact.detail).toStartWith(COMPACTION_COUNT);
    expect(inexact.detail).toContain(planted.stdout);
    const agreed = checkVerdict("after-compaction --turn", compaction, agreeing, true);
    expect(agreed.label).toStartWith("request --check after-compaction --turn");
    expect(agreed).toMatchObject({ ok: true, detail: COMPACTION_COUNT });
    expect(checkVerdict("fresh --turn", [], CLEAN, true)).toEqual({
      label: "request --check fresh --turn",
      ok: true,
    });
    expect(undroppedSuite([[]]).map((entry) => entry.ok)).toEqual([true]);
    expect(undroppedSuite([[], compaction])).toEqual([]);
    const unlisted = checkVerdict("after-compaction --turn", [], agreeing, true);
    expect(unlisted).toMatchObject({ label: "request --check after-compaction --turn", ok: false });
    expect(unlisted.detail).toContain(COMPACTION_COUNT);
  },
  BUILD_CAP,
);
