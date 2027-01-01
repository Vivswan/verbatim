// The release gate's matrix is the pins file's families, computed by one script the matrix job runs: the job's own
// `run:` text, executed here as a step runs (a POSIX shell, since the unit tier's PATH holds sh and not bash, and the
// step's output file), must write what the script prints for the committed pins file, and the e2e job's env must
// bind each cell key to the variable the tier reads it from; a moved pins path, a renamed script, a redirect the
// step gets wrong, or a selector bound to another key or variable (which leaves every provider job on the launcher's
// route in silence) shows nowhere else before a release. The script itself is held on planted files, one plug-in
// with a family under a declared provider and one with families under the launcher's own route alone: a good one
// prints the two lines (the probe name first per harness, then each family's release string, or every string, each
// under its family's route) and the fan-out on stderr, one off the grammar refuses by name under its path, and a
// wrong call prints the usage.
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { invert, mapValues, pick } from "es-toolkit";
import { parse } from "yaml";
import { REPO_ROOT } from "../../../scripts/bundle_entries.ts";
import { PROBE_MODEL } from "../../../src/profile/store/records.ts";
import { type Collected, runCollected } from "../../../src/sandbox/process/util.ts";
import { CLI_CAP } from "../../helpers/host/constants.ts";
import { CELL_VARIABLES } from "../../helpers/repo/pins.ts";

// Every case runs the script as a bun child, which loads the registry and every plug-in.
setDefaultTimeout(CLI_CAP);

const SCRIPT = join(REPO_ROOT, "scripts", "pins_matrix.ts");
const PINS_PATH = "tests/e2e/release/pins.json";
const WORKFLOW = join(REPO_ROOT, ".github", "workflows", "release-gate.yml");
const MATRIX_STEP = "pins";
const E2E_JOB = "e2e";
// The expression the e2e job's env reads a cell's key with; the key is what it captures.
const MATRIX_KEY = /^\$\{\{\s*matrix\.([a-z]+)\s*\}\}$/;
// The example plug-in's second family runs under the provider it declares (`example-provider`), the rest under each
// launcher's own route, so the example's strings stand in two cells and opencode's in one.
const PROVIDER = "example-provider";
const PLANTED = JSON.stringify({
  opencode: {
    version: "2.6.7",
    models: {
      claude: { members: ["claude-opus-5", "claude-sonnet-5"] },
      gpt: { members: ["gpt-6"] },
    },
  },
  example: {
    version: "1.0.0",
    models: {
      own: { members: ["example-string", "example-other"] },
      routed: { provider: PROVIDER, members: ["example-string", "example-other"] },
    },
  },
});
const PLANTED_RELEASE = [
  { harness: "opencode", model: PROBE_MODEL },
  { harness: "opencode", model: "claude-opus-5" },
  { harness: "opencode", model: "gpt-6" },
  { harness: "example", model: PROBE_MODEL },
  { harness: "example", model: "example-string" },
  { harness: "example", model: "example-string", provider: PROVIDER },
];
const PLANTED_CATALOG = [
  { harness: "opencode", model: PROBE_MODEL },
  { harness: "opencode", model: "claude-opus-5" },
  { harness: "opencode", model: "claude-sonnet-5" },
  { harness: "opencode", model: "gpt-6" },
  { harness: "example", model: PROBE_MODEL },
  { harness: "example", model: "example-string" },
  { harness: "example", model: "example-other" },
  { harness: "example", model: "example-string", provider: PROVIDER },
  { harness: "example", model: "example-other", provider: PROVIDER },
];
const PLANTED_FAN_OUT =
  "pins_matrix: release 6 jobs (opencode 3, example 3)\npins_matrix: catalog 9 jobs (opencode 4, example 5)\n";

/** What the release gate's yaml holds of the matrix: the matrix job's steps, the one with the step id among them, and the e2e job's env, which binds the cells' keys. */
interface Workflow {
  jobs: {
    matrix: { steps: { id?: string; run?: string }[] };
    e2e: { env: Record<string, string> };
  };
}

// What an e2e job's env binds the tier's variables to: the cell key each one's value names, none for a value that
// is no matrix expression.
function bindings(env: Record<string, string>): Record<string, string | undefined> {
  return mapValues(
    pick(env, Object.values(CELL_VARIABLES)),
    (value) => MATRIX_KEY.exec(value)?.[1],
  );
}

function matrix(...args: string[]): Promise<Collected> {
  return runCollected([process.execPath, SCRIPT, ...args], {
    cwd: REPO_ROOT,
    env: process.env,
  });
}

test("a planted file prints the release cells and the catalog cells, one key each, in the file's order, each family's under its route, and the fan-out per matrix and harness on stderr", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-pins-matrix-"));
  const file = join(scratch.path, "pins.json");
  writeFileSync(file, PLANTED);

  const printed = await matrix(file);

  expect(printed).toEqual({
    code: 0,
    stdout: `release=${JSON.stringify(PLANTED_RELEASE)}\ncatalog=${JSON.stringify(PLANTED_CATALOG)}\n`,
    stderr: PLANTED_FAN_OUT,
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

test("release-gate.yml's matrix step, run as a step runs, writes to the step's output file what the script prints for the committed pins file, the fan-out going to its log", async () => {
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

  expect(printed.code).toBe(0);
  expect(printed.stdout).not.toBe("");
  expect(printed.stderr).toMatch(/^pins_matrix: release \d+ jobs \(/);
  expect(run).toEqual({ code: 0, stdout: "", stderr: printed.stderr });
  expect(readFileSync(output, "utf8")).toBe(printed.stdout);
});

// The e2e job binds each variable the tier reads a cell key from to that key (its own steps' variables, `HARNESS`,
// are its business): a selector on another key, or left unbound, leaves the tier on its default on every job, in
// silence. The control is the real env with the provider selector disconnected (its expression moved to a variable
// the tier does not read, the selector left empty), through the same comparison.
test("release-gate.yml's e2e job binds each cell key to the variable the tier reads it from; the control, the provider selector disconnected, fails the same comparison", () => {
  const env = (parse(readFileSync(WORKFLOW, "utf8")) as Workflow).jobs[E2E_JOB].env;
  const disconnected = {
    ...env,
    [CELL_VARIABLES.provider]: "",
    UNUSED: env[CELL_VARIABLES.provider] ?? "",
  };

  expect(bindings(env)).toEqual(invert(CELL_VARIABLES));
  expect(bindings(disconnected)).not.toEqual(invert(CELL_VARIABLES));
});
