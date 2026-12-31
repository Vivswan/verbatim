// The catalog script run as the release gate's latest job runs it, on planted pins: opencode's list is the source
// pins' union, so its check needs no binary and shows the gate's two verdicts, exit 0 where the pins hold the
// catalog's strings and exit 1 naming each side's own where they drift (the bump's hold), a pin outside the three
// sources never entering the union; a pinned harness that gates no string needs no reader and passes; a call off
// the usage is refused. The three binary readers run against the real harnesses alone and are not exercised here.
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { REPO_ROOT } from "../../../scripts/bundle_entries.ts";
import { type Collected, runCollected } from "../../../src/sandbox/process/util.ts";
import { CLI_CAP } from "../../helpers/host/constants.ts";

// Every case runs the script as a bun child, which loads the registry and every plug-in.
setDefaultTimeout(CLI_CAP);

const SCRIPT = join(REPO_ROOT, "scripts", "pins_catalog.ts");
const SOURCES = {
  antigravity: { version: "1.6.6", models: { gemini: ["gemini-9-argon"] } },
  "claude-code": { version: "2.1.358", models: { bare: ["claude-opus-9", "claude-opus-8-5"] } },
  codex: { version: "0.180.0", models: { lite: ["gpt-9-astra"] } },
};
// The union of the three, newest first, under the plug-in's wire rule: the gate's green verdict; the example
// harness, pinned with a string of its own, stays outside it.
const HELD = {
  ...SOURCES,
  example: { version: "1.0.0", models: { only: ["example-only"] } },
  opencode: {
    version: "2.7.0",
    models: {
      anthropic: ["claude-opus-9", "claude-opus-8-5"],
      "openai-chat": ["gemini-9-argon"],
      "openai-responses": ["gpt-9-astra"],
    },
  },
};
// A family pinned against the union's order, and one straddling two of the plug-in's entries: red too.
const MISORDERED = {
  ...SOURCES,
  opencode: {
    version: "2.7.0",
    models: {
      anthropic: ["claude-opus-8-5", "claude-opus-9"],
      "openai-chat": ["gemini-9-argon"],
      "openai-responses": ["gpt-9-astra"],
    },
  },
};
const STRADDLING = {
  ...SOURCES,
  opencode: {
    version: "2.7.0",
    models: {
      mixed: ["claude-opus-9", "gpt-9-astra"],
      "openai-chat": ["gemini-9-argon"],
      anthropic: ["claude-opus-8-5"],
    },
  },
};
// One string of the union missing and one the union lacks: the gate's red verdict.
const DRIFTED = {
  ...SOURCES,
  example: { version: "1.0.0", models: {} },
  opencode: {
    version: "2.7.0",
    models: { anthropic: ["claude-opus-9", "claude-opus-7"], "openai-chat": ["gemini-9-argon"] },
  },
};

function catalog(...args: string[]): Promise<Collected> {
  return runCollected([process.execPath, SCRIPT, ...args], { cwd: REPO_ROOT, env: process.env });
}

test("opencode's list prints as the source pins' union under the wire rule, a pin outside the sources left out, and its check passes where the pins hold it", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-pins-catalog-"));
  const file = join(scratch.path, "pins.json");
  writeFileSync(file, JSON.stringify(HELD));

  const printed = await catalog("opencode", "--pins", file);
  const checked = await catalog("opencode", "--check", "--pins", file);

  expect(printed).toEqual({
    code: 0,
    stdout:
      "claude-opus-9\tanthropic\ngemini-9-argon\topenai-chat\ngpt-9-astra\topenai-responses\nclaude-opus-8-5\tanthropic\n",
    stderr: "",
  });
  expect(checked).toEqual({
    code: 0,
    stdout: "",
    stderr:
      "pins_catalog: the catalog of opencode lists the pins' 4 strings in each family's order\n",
  });
});

test("a drifted opencode list fails the check naming what the pins hold and the union lacks and the other way round, a family out of the union's order, and a family straddling two entries", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-pins-catalog-"));
  const file = join(scratch.path, "pins.json");
  writeFileSync(file, JSON.stringify(DRIFTED));
  const misordered = join(scratch.path, "misordered.json");
  writeFileSync(misordered, JSON.stringify(MISORDERED));
  const straddling = join(scratch.path, "straddling.json");
  writeFileSync(straddling, JSON.stringify(STRADDLING));

  expect(await catalog("opencode", "--check", "--pins", file)).toEqual({
    code: 1,
    stdout: "",
    stderr:
      "pins_catalog: the catalog of opencode differs from the pins' families: pinned and not in the catalog: claude-opus-7; in the catalog and not pinned: gpt-9-astra, claude-opus-8-5\n",
  });
  expect(await catalog("opencode", "--check", "--pins", misordered)).toEqual({
    code: 1,
    stdout: "",
    stderr:
      "pins_catalog: the catalog of opencode differs from the pins' families: anthropic is pinned as claude-opus-8-5, claude-opus-9 where the catalog orders claude-opus-9, claude-opus-8-5\n",
  });
  expect(await catalog("opencode", "--check", "--pins", straddling)).toEqual({
    code: 1,
    stdout: "",
    stderr:
      "pins_catalog: the catalog of opencode differs from the pins' families: mixed straddles the routes anthropic, openai-responses\n",
  });
});

test(
  [
    "a pinned harness that gates no string beyond the probe name needs no reader and passes the check, one",
    "gating a string without a reader is refused, opencode's check is refused where a source pin is missing,",
    "and a call off the usage is refused",
  ].join(" "),
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-pins-catalog-"));
    const file = join(scratch.path, "pins.json");
    writeFileSync(file, JSON.stringify(DRIFTED));
    const listed = join(scratch.path, "listed.json");
    writeFileSync(listed, JSON.stringify(HELD));
    const partial = join(scratch.path, "partial.json");
    writeFileSync(partial, JSON.stringify({ ...HELD, codex: undefined }));

    expect(await catalog("example", "--check", "--pins", file)).toEqual({
      code: 0,
      stdout: "",
      stderr:
        "pins_catalog: example gates no string beyond the probe name and has no catalog reader\n",
    });
    expect((await catalog("example", "--check", "--pins", listed)).stderr).toContain(
      "no catalog reader for example",
    );
    expect(await catalog("opencode", "--check", "--pins", partial)).toMatchObject({
      code: 1,
      stderr: expect.stringContaining("the pins name no codex"),
    });
    expect((await catalog()).stderr).toContain("missing required argument 'harness'");
    expect((await catalog("opencode", "--bogus", "--pins", file)).stderr).toContain(
      "unknown option '--bogus'",
    );
    expect(await catalog("opencode", "--pins")).toMatchObject({
      code: 1,
      stderr: expect.stringContaining("Usage: bun run pins:catalog"),
    });
    expect(await catalog("opencode", "--pins", "--check")).toMatchObject({
      code: 1,
      stderr: expect.stringContaining("argument '--check' is invalid"),
    });
    expect(await catalog("--help")).toMatchObject({
      code: 0,
      stdout: expect.stringContaining("--fence"),
    });
    expect((await catalog("opencode", "--pins", file, "--fence", "bogus")).stderr).toContain(
      "argument 'bogus' is invalid",
    );
  },
);
