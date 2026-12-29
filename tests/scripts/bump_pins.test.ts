// The nightly's pin bump joins two files nothing else holds together: the artifacts the release gate uploads at latest
// (one file per green harness, named for it, holding the version) and the pins file the end-to-end tier reads. A pin
// that moved is written and reported, one that did not is neither, an empty or absent artifact directory and an empty
// file move nothing, a harness not yet pinned is appended, and a version outside the reference grammar is refused with
// the file left as it was.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const SCRIPT = join(resolve(import.meta.dir, "..", ".."), "scripts", "bump_pins.ts");
const PINNED = '{\n  "opencode": "2.6.7",\n  "example": "1.0.0"\n}\n';
const CASES: readonly [
  name: string,
  artifacts: Readonly<Record<string, string>>,
  moved: string,
  written: string,
][] = [
  [
    "a pin that moved is written and reported, and one that did not is neither",
    { opencode: "2.6.8\n", example: "1.0.0\n" },
    "opencode@2.6.8",
    '{\n  "opencode": "2.6.8",\n  "example": "1.0.0"\n}\n',
  ],
  ["an empty artifact directory moves nothing", {}, "", PINNED],
  ["an empty version file moves nothing", { opencode: "\n" }, "", PINNED],
  [
    "a harness not yet pinned is appended after the pinned ones",
    { codex: "0.179.0" },
    "codex@0.179.0",
    '{\n  "opencode": "2.6.7",\n  "example": "1.0.0",\n  "codex": "0.179.0"\n}\n',
  ],
];

function bump(
  directory: string,
  file: string,
): { code: number | null; stdout: string; stderr: string } {
  const child = Bun.spawnSync([process.execPath, SCRIPT, directory, file], {
    stdout: "pipe",
    stderr: "pipe",
  });

  return {
    code: child.exitCode,
    stdout: child.stdout.toString(),
    stderr: child.stderr.toString(),
  };
}

function laid(root: string, artifacts: Readonly<Record<string, string>>): [string, string] {
  const directory = join(root, "pins");
  const file = join(root, "pins.json");
  mkdirSync(directory);
  for (const [name, version] of Object.entries(artifacts)) {
    writeFileSync(join(directory, name), version);
  }
  writeFileSync(file, PINNED);

  return [directory, file];
}

test.each(CASES)("%s", (_name, artifacts, moved, written) => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-bump-pins-"));
  const [directory, file] = laid(scratch.path, artifacts);

  const outcome = bump(directory, file);

  expect(outcome).toEqual({ code: 0, stdout: `${moved}\n`, stderr: "" });
  expect(readFileSync(file, "utf8")).toBe(written);
});

test("an artifact directory that is not there moves nothing", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-bump-pins-"));
  const file = join(scratch.path, "pins.json");
  writeFileSync(file, PINNED);

  const outcome = bump(join(scratch.path, "absent"), file);

  expect(outcome).toEqual({ code: 0, stdout: "\n", stderr: "" });
  expect(readFileSync(file, "utf8")).toBe(PINNED);
});

test("a version outside the reference grammar is refused by name, and the file is left as it was", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-bump-pins-"));
  const [directory, file] = laid(scratch.path, { opencode: "2.6 beta" });

  const outcome = bump(directory, file);

  expect(outcome.code).toBe(1);
  expect(outcome.stderr).toMatch(/malformed harness reference "opencode@2.6 beta"/);
  expect(readFileSync(file, "utf8")).toBe(PINNED);
});

test("an artifact naming no plug-in is refused by name on the way in, and the file is left as it was", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-bump-pins-"));
  const [directory, file] = laid(scratch.path, { nope: "1.0.0" });

  const outcome = bump(directory, file);

  expect(outcome.code).toBe(1);
  expect(outcome.stderr).toMatch(/unknown harness "nope"/);
  expect(readFileSync(file, "utf8")).toBe(PINNED);
});

test("a pins file naming no plug-in is refused under its path by the tiers' own parser, and left as it was", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-bump-pins-"));
  const [directory, file] = laid(scratch.path, { opencode: "2.6.8" });
  const unknown = '{\n  "nope": "1.0.0"\n}\n';
  writeFileSync(file, unknown);

  const outcome = bump(directory, file);

  expect(outcome.code).toBe(1);
  expect(outcome.stderr).toBe(
    `bump_pins: ${file}: unknown harness "nope"; \`verbatim harnesses\` lists them\n`,
  );
  expect(readFileSync(file, "utf8")).toBe(unknown);
});
