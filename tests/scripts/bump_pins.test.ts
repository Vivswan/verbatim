// The nightly's pin bump joins two files nothing else holds together: the artifacts the release gate uploads at latest
// (one file per green harness, named for it, holding the version) and the pins file the end-to-end tier reads. A pin
// that moved is written with its models kept and reported, one that did not is neither, an empty or absent artifact
// directory and an empty file move nothing while a path that is no directory fails, a harness not yet pinned is
// appended with no models, a version outside the reference grammar is refused with the file left as it was, and
// the file is written as biome's formatter has it, since `biome ci` judges the bump's pull request.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const SCRIPT = join(resolve(import.meta.dir, "..", ".."), "scripts", "bump_pins.ts");
const PINNED = [
  "{",
  '  "opencode": { "version": "2.6.7", "models": ["claude-opus-5"] },',
  '  "example": { "version": "1.0.0", "models": [] }',
  "}",
  "",
].join("\n");
const SHORT = '{\n  "example": { "version": "1.0.0", "models": [] }\n}\n';
const WIDE_MODELS =
  '["claude-sonnet-4-5", "claude-opus-5", "claude-haiku-4-5", "claude-opus-4-5-20251101"]';
const CASES: readonly [
  name: string,
  pinned: string,
  artifacts: Readonly<Record<string, string>>,
  moved: string,
  written: string,
][] = [
  [
    "a pin that moved is written with its models kept and reported, and one that did not is neither",
    PINNED,
    { opencode: "2.6.8\n", example: "1.0.0\n" },
    "opencode@2.6.8",
    [
      "{",
      '  "opencode": { "version": "2.6.8", "models": ["claude-opus-5"] },',
      '  "example": { "version": "1.0.0", "models": [] }',
      "}",
      "",
    ].join("\n"),
  ],
  ["an empty artifact directory moves nothing", PINNED, {}, "", PINNED],
  ["an empty version file moves nothing", PINNED, { opencode: "\n" }, "", PINNED],
  [
    "a harness not yet pinned is appended after the pinned ones, with no models",
    PINNED,
    { codex: "0.179.0" },
    "codex@0.179.0",
    [
      "{",
      '  "opencode": { "version": "2.6.7", "models": ["claude-opus-5"] },',
      '  "example": { "version": "1.0.0", "models": [] },',
      '  "codex": { "version": "0.179.0", "models": [] }',
      "}",
      "",
    ].join("\n"),
  ],
  [
    "a harness whose line runs past the formatter's width is written broken as biome ci wants it",
    `{\n  "opencode": { "version": "2.6.7", "models": ${WIDE_MODELS} }\n}\n`,
    { opencode: "2.6.8" },
    "opencode@2.6.8",
    [
      "{",
      '  "opencode": {',
      '    "version": "2.6.8",',
      `    "models": ${WIDE_MODELS}`,
      "  }",
      "}",
      "",
    ].join("\n"),
  ],
  [
    "a file of one short pin stays one line per harness, since the printer's newline after the brace keeps it expanded where biome folds a one-line file that fits",
    SHORT,
    { example: "1.1.0" },
    "example@1.1.0",
    '{\n  "example": { "version": "1.1.0", "models": [] }\n}\n',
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

function laid(
  root: string,
  artifacts: Readonly<Record<string, string>>,
  pinned: string = PINNED,
): [string, string] {
  const directory = join(root, "pins");
  const file = join(root, "pins.json");
  mkdirSync(directory);
  for (const [name, version] of Object.entries(artifacts)) {
    writeFileSync(join(directory, name), version);
  }
  writeFileSync(file, pinned);

  return [directory, file];
}

test.each(CASES)("%s", (_name, pinned, artifacts, moved, written) => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-bump-pins-"));
  const [directory, file] = laid(scratch.path, artifacts, pinned);

  const outcome = bump(directory, file);

  expect(outcome).toEqual({ code: 0, stdout: `${moved}\n`, stderr: "" });
  expect(readFileSync(file, "utf8")).toBe(written);
});

test("an artifact directory that is not there moves nothing, and a path that is there and is no directory fails instead of passing as nothing green", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-bump-pins-"));
  const file = join(scratch.path, "pins.json");
  writeFileSync(file, PINNED);

  const absent = bump(join(scratch.path, "absent"), file);
  const notDirectory = bump(join(file, "pins"), file);

  expect(absent).toEqual({ code: 0, stdout: "\n", stderr: "" });
  expect(notDirectory.code).not.toBe(0);
  expect(notDirectory.stdout).toBe("");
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
  const unknown = '{\n  "nope": { "version": "1.0.0", "models": [] }\n}\n';
  writeFileSync(file, unknown);

  const outcome = bump(directory, file);

  expect(outcome.code).toBe(1);
  expect(outcome.stderr).toBe(
    `bump_pins: ${file}: unknown harness "nope"; \`verbatim harnesses\` lists them\n`,
  );
  expect(readFileSync(file, "utf8")).toBe(unknown);
});
