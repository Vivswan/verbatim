// The release gate's matrix is the pins file's families, computed by one script the matrix job runs: the job's own
// `run:` text, executed here as a step runs (a POSIX shell, since the unit tier's PATH holds sh and not bash, and the
// step's output file), must write what the script prints for the committed pins file; a moved pins path, a renamed
// script, or a redirect the step gets wrong shows nowhere else before a release. The script itself is held on
// planted files: a good one prints the two lines (the probe name first per harness, then each family's release
// string, or every string) and nothing else, one off the grammar refuses by name under its path, and a wrong call
// prints the usage.
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parse } from "yaml";
import { PROBE_MODEL } from "../../../src/profile/store/records.ts";
import { type Collected, runCollected } from "../../../src/sandbox/process/util.ts";
import { CLI_CAP } from "../../helpers/host/constants.ts";

// Every case runs the script as a bun child, which loads the registry and every plug-in.
setDefaultTimeout(CLI_CAP);

const REPO_ROOT = resolve(import.meta.dir, "..", "..", "..");
const SCRIPT = join(REPO_ROOT, "scripts", "pins_matrix.ts");
const PINS_PATH = "tests/e2e/release/pins.json";
const WORKFLOW = join(REPO_ROOT, ".github", "workflows", "release-gate.yml");
const MATRIX_STEP = "pins";
const PLANTED = JSON.stringify({
  opencode: {
    version: "2.6.7",
    models: {
      claude: { release: "claude-opus-5", nightly: ["claude-sonnet-5"] },
      gpt: { release: "gpt-6", nightly: [] },
    },
  },
  example: { version: "1.0.0", models: {} },
});
const PLANTED_RELEASE = [
  { harness: "opencode", model: PROBE_MODEL },
  { harness: "opencode", model: "claude-opus-5" },
  { harness: "opencode", model: "gpt-6" },
  { harness: "example", model: PROBE_MODEL },
];
const PLANTED_CATALOG = [
  { harness: "opencode", model: PROBE_MODEL },
  { harness: "opencode", model: "claude-opus-5" },
  { harness: "opencode", model: "claude-sonnet-5" },
  { harness: "opencode", model: "gpt-6" },
  { harness: "example", model: PROBE_MODEL },
];

/** What the release gate's yaml holds of the matrix: the matrix job's steps, the one with the step id among them. */
interface Workflow {
  jobs: { matrix: { steps: { id?: string; run?: string }[] } };
}

function matrix(...args: string[]): Promise<Collected> {
  return runCollected([process.execPath, SCRIPT, ...args], {
    cwd: REPO_ROOT,
    env: process.env,
  });
}

test("a planted file prints the release runs and the catalog runs, one key each, in the file's order", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-pins-matrix-"));
  const file = join(scratch.path, "pins.json");
  writeFileSync(file, PLANTED);

  const printed = await matrix(file);

  expect(printed).toEqual({
    code: 0,
    stdout: `release=${JSON.stringify(PLANTED_RELEASE)}\ncatalog=${JSON.stringify(PLANTED_CATALOG)}\n`,
    stderr: "",
  });
});

test("a file off the grammar refuses by name under its path, and a wrong call prints the usage", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-pins-matrix-"));
  const file = join(scratch.path, "pins.json");
  writeFileSync(file, '{ "opencode": { "version": "2.6.7", "models": ["claude-opus-5"] } }');

  const [flat, none, extra] = await Promise.all([
    matrix(file),
    matrix(),
    matrix(file, "--catalog"),
  ]);

  expect(flat).toEqual({
    code: 1,
    stdout: "",
    stderr: `pins_matrix: ${file}: the pins file is not an object of harness name to pin at /opencode/models: must be object\n`,
  });
  expect(none).toEqual({
    code: 1,
    stdout: "",
    stderr: "pins_matrix: usage: bun run pins:matrix <pins file>\n",
  });
  expect(extra).toEqual({
    code: 1,
    stdout: "",
    stderr: "pins_matrix: usage: bun run pins:matrix <pins file>\n",
  });
});

test("release-gate.yml's matrix step, run as a step runs, writes to the step's output file what the script prints for the committed pins file", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-pins-matrix-"));
  const workflow = parse(readFileSync(WORKFLOW, "utf8")) as Workflow;
  const step = workflow.jobs.matrix.steps.find((entry) => entry.id === MATRIX_STEP);
  const output = join(scratch.path, "output");
  writeFileSync(output, "");

  const [run, printed] = await Promise.all([
    runCollected(["sh", "-e", "-c", step?.run ?? "exit 99"], {
      cwd: REPO_ROOT,
      env: { ...process.env, GITHUB_OUTPUT: output },
    }),
    matrix(join(REPO_ROOT, PINS_PATH)),
  ]);

  expect(run).toEqual({ code: 0, stdout: "", stderr: "" });
  expect(printed.code).toBe(0);
  expect(printed.stdout).not.toBe("");
  expect(readFileSync(output, "utf8")).toBe(printed.stdout);
});
