// The tier decides its environment once, when its module loads: a subject the pins do not name refuses naming the
// pins file (a misspelled name once made every proof skip in silence), a run under a string the subject's pin does
// not list, or under a string with no subject, refuses the same way, a provider the subject's plug-in does not
// declare, or one named beside the probe name or with no string's run, refuses too, and an empty fence variable
// reads as absent, where the CLI's choices would refuse the empty string. The cells the settled run fans out into
// follow: every cell of the pin with no run named, the one cell named otherwise. All read process.env at load, so
// each case loads the module in a child under its own environment. The tier's fence work runs in a child too: the
// image is fetched on every call and the backend picked once.
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { omit } from "es-toolkit";
import { PROBE_MODEL } from "../../../src/profile/store/records.ts";
import { containers } from "../../../src/sandbox/fence/backends/container.ts";
import {
  type Collected,
  packageRoot,
  runCollected,
  SANDBOX_SCRIPTS,
  shippedScript,
} from "../../../src/sandbox/process/util.ts";
import { CHILD_CAP, CLI_CAP } from "../../helpers/host/constants.ts";
import {
  allMembers,
  CELL_VARIABLES,
  type Cell,
  cellsOf,
  pinnedModels,
} from "../../helpers/repo/pins.ts";
import {
  HOLDING,
  INSPECTED,
  LACKING,
  PASSING_CHECK,
  PULLED,
} from "../../sandbox/fence/select/fixtures.ts";
import { PINS } from "./tier.ts";

setDefaultTimeout(CHILD_CAP);

const TIER = join(import.meta.dir, "tier.ts");
const FIXTURES = join(import.meta.dir, "..", "..", "sandbox", "fence", "select", "fixtures.ts");
// The first pin stands in for the subject where none is named, so the printed cells are one pin's either way.
const FIRST = PINS[0]?.plugin.name ?? "";
const PRINT = [
  `const tier = await import(${JSON.stringify(TIER)});`,
  `const pin = tier.PINS.find((entry) => entry.plugin.name === (tier.SUBJECT ?? ${JSON.stringify(FIRST)}));`,
  "const settled = [tier.FENCE_CHOICE, tier.SUBJECT ?? null, tier.MODEL ?? null, tier.PROVIDER ?? null];",
  "console.log(JSON.stringify([...settled, tier.cellRuns(pin)]));",
].join(" ");

// The docker stub's answers, one per call: its store holds the image twice, then lacks it. Its `run`, the pick's
// network control, answers as a fence that holds.
const ANSWERS = [HOLDING, HOLDING, LACKING].map((store) => ({
  ...store,
  run: { prints: JSON.stringify(PASSING_CHECK), exit: 0 },
}));

// A combined log cannot tell which call inspected the store or ran the control.
const FENCED = [
  'const { existsSync, readFileSync, rmSync } = await import("node:fs");',
  'const { join } = await import("node:path");',
  `const { stubRuntime } = await import(${JSON.stringify(FIXTURES)});`,
  `const { tierFence } = await import(${JSON.stringify(TIER)});`,
  'const log = join(process.argv[1], "docker.log");',
  "const calls = [];",
  `for (const answers of ${JSON.stringify(ANSWERS)}) {`,
  '  stubRuntime(process.argv[1], "docker", answers);',
  "  let fence;",
  "  try { fence = await tierFence(); } catch (error) { fence = error.message; }",
  '  calls.push([fence, existsSync(log) ? readFileSync(log, "utf8") : ""]);',
  "  rmSync(log, { force: true });",
  "}",
  "console.log(JSON.stringify(calls));",
].join(" ");

// The selectors a release job sets, cleared before each case's own, so the case reads what it set and not the job's
// (a string job's run carried into the probe-name case once).
const SELECTORS = [...Object.values(CELL_VARIABLES), "VERBATIM_E2E_FENCE"];

// The pinned harness with a family under a provider identity, so its unfiltered run has a routed cell.
const ROUTED =
  PINS.find((entry) => entry.families.some((family) => family.provider !== undefined))?.plugin
    .name ?? "";

// The module loaded in a child under `env` over the launcher's less the selectors, running `script` with `args`: by
// default printing the fence choice, the subject, the run and the provider it settled, and the cells of the
// subject's pin (the first pin's with no subject).
function loaded(
  env: Readonly<Record<string, string>>,
  script = PRINT,
  args: readonly string[] = [],
): Promise<Collected> {
  const inherited = omit(process.env, SELECTORS);

  return runCollected([process.execPath, "-e", script, ...args], {
    cwd: process.cwd(),
    env: { ...inherited, ...env },
  });
}

// Every cell of a pin, what a run with no run named fans out into.
function everyCell(name: string): Cell[] {
  const pin = PINS.find((entry) => entry.plugin.name === name);

  return pin === undefined ? [] : cellsOf(pin, allMembers);
}

// The pick's one `run` at the stub: the network control wrapped by the docker backend over the bundle alone, as the
// probe wraps it, spelled as the stub logs a command (its arguments after the tool, space-joined).
function controlRun(): string {
  const docker = containers.find((backend) => backend.tool === "docker");
  if (docker === undefined) throw new Error("no docker backend");

  const root = packageRoot();
  const mounts = { writable: [], readOnly: [], configured: [], bundle: { from: root, at: root } };
  const script = shippedScript(SANDBOX_SCRIPTS.check);

  return docker.wrap({ script, args: [], cwd: root, mounts }).slice(1).join(" ");
}

test(
  "a subject the pins do not name refuses at load naming the pins file; a pinned one and an empty variable settle, every cell of the pin to run, a declared provider's among them",
  async () => {
    const [wrong, named, empty] = await Promise.all([
      loaded({ VERBATIM_E2E_HARNESS: "nope" }),
      loaded({ VERBATIM_E2E_HARNESS: ROUTED }),
      loaded({ VERBATIM_E2E_HARNESS: "" }),
    ]);

    expect(wrong.code).not.toBe(0);
    expect(wrong.stderr).toContain(
      "VERBATIM_E2E_HARNESS: tests/e2e/release/pins.json does not pin nope",
    );
    expect(everyCell(ROUTED).some((cell) => cell.provider !== undefined)).toBe(true);
    expect(JSON.parse(named.stdout)).toEqual(["auto", ROUTED, null, null, everyCell(ROUTED)]);
    expect(JSON.parse(empty.stdout)).toEqual(["auto", null, null, null, everyCell(FIRST)]);
  },
  CLI_CAP,
);

test(
  "a run under the probe name settles with or without a subject, one under a listed string settles with its subject, each the one cell to run, and one under a string the pin does not list, or under a string with no subject, refuses at load",
  async () => {
    const pin = PINS.find((entry) => pinnedModels(entry).length > 0);
    const subject = pin?.plugin.name ?? "";
    const listed = pin === undefined ? "" : (pinnedModels(pin)[0] ?? "");
    const [probe, own, string, unlisted, orphan] = await Promise.all([
      loaded({ VERBATIM_E2E_MODEL: PROBE_MODEL }),
      loaded({ VERBATIM_E2E_HARNESS: subject, VERBATIM_E2E_MODEL: PROBE_MODEL }),
      loaded({ VERBATIM_E2E_HARNESS: subject, VERBATIM_E2E_MODEL: listed }),
      loaded({ VERBATIM_E2E_HARNESS: subject, VERBATIM_E2E_MODEL: "nope-9" }),
      loaded({ VERBATIM_E2E_MODEL: listed }),
    ]);

    expect(JSON.parse(probe.stdout)).toEqual([
      "auto",
      null,
      PROBE_MODEL,
      null,
      [{ harness: FIRST, model: PROBE_MODEL }],
    ]);
    expect(JSON.parse(own.stdout)).toEqual([
      "auto",
      subject,
      PROBE_MODEL,
      null,
      [{ harness: subject, model: PROBE_MODEL }],
    ]);
    expect(JSON.parse(string.stdout)).toEqual([
      "auto",
      subject,
      listed,
      null,
      [{ harness: subject, model: listed }],
    ]);
    expect(unlisted.code).not.toBe(0);
    expect(unlisted.stderr).toContain(
      `VERBATIM_E2E_MODEL: tests/e2e/release/pins.json lists no "nope-9" for ${subject}`,
    );
    expect(orphan.code).not.toBe(0);
    expect(orphan.stderr).toContain(
      `VERBATIM_E2E_MODEL names ${listed} with no VERBATIM_E2E_HARNESS; a string's run is one harness's`,
    );
  },
  CLI_CAP,
);

test(
  "a provider the subject's plug-in declares settles with a listed string's run, that one cell to run; one the plug-in does not declare, one beside the probe name, and one with no string's run refuse at load; an empty one reads as the launcher's route",
  async () => {
    // A string its pin lists under a provider's route and under the launcher's own, so both settle for it.
    const pin = PINS.find((entry) =>
      entry.families.some(
        (family) =>
          family.provider !== undefined &&
          entry.families.some(
            (other) => other.provider === undefined && other.members.includes(family.members[0]),
          ),
      ),
    );
    const routed = pin?.families.find((family) => family.provider !== undefined);
    const subject = pin?.plugin.name ?? "";
    const listed = routed?.members[0] ?? "";
    const provider = routed?.provider ?? "";
    const declares = (pin?.plugin.providers ?? []).map((entry) => entry.id).join(", ");
    const under = { VERBATIM_E2E_HARNESS: subject, VERBATIM_E2E_MODEL: listed };
    const [declared, undeclared, probe, orphan, empty] = await Promise.all([
      loaded({ ...under, VERBATIM_E2E_PROVIDER: provider }),
      loaded({ ...under, VERBATIM_E2E_PROVIDER: "nope" }),
      loaded({ ...under, VERBATIM_E2E_MODEL: PROBE_MODEL, VERBATIM_E2E_PROVIDER: provider }),
      loaded({ VERBATIM_E2E_PROVIDER: provider }),
      loaded({ ...under, VERBATIM_E2E_PROVIDER: "" }),
    ]);

    expect(JSON.parse(declared.stdout)).toEqual([
      "auto",
      subject,
      listed,
      provider,
      [{ harness: subject, model: listed, provider }],
    ]);
    expect(undeclared.code).not.toBe(0);
    expect(undeclared.stderr).toContain(
      `VERBATIM_E2E_PROVIDER: ${subject} declares no provider nope to build a profile under; it declares ${declares}`,
    );
    expect(probe.code).not.toBe(0);
    expect(probe.stderr).toContain(
      `VERBATIM_E2E_PROVIDER: the probe name's run is the launcher's own; no provider ${provider} beside it`,
    );
    expect(orphan.code).not.toBe(0);
    expect(orphan.stderr).toContain(
      `VERBATIM_E2E_PROVIDER names ${provider} with no listed string's run`,
    );
    expect(JSON.parse(empty.stdout)).toEqual([
      "auto",
      subject,
      listed,
      null,
      [{ harness: subject, model: listed }],
    ]);
  },
  CLI_CAP,
);

// A string its pin lists under a provider's route alone: the variable absent or empty reads as the launcher's own
// route, which no family listing the string runs under, so the run refuses at load as the cache key does, never
// running the string under a route the pins do not name.
test(
  "a listed string under a provider's route alone refuses at load with the provider variable absent or empty, naming the route",
  async () => {
    const routedOnly = PINS.flatMap((entry) =>
      entry.families
        .filter(
          (family) =>
            family.provider !== undefined &&
            !entry.families.some(
              (other) => other.provider === undefined && other.members.includes(family.members[0]),
            ),
        )
        .map((family) => ({ subject: entry.plugin.name, family })),
    )[0];
    const subject = routedOnly?.subject ?? "";
    const listed = routedOnly?.family.members[0] ?? "";
    const provider = routedOnly?.family.provider ?? "";
    const under = { VERBATIM_E2E_HARNESS: subject, VERBATIM_E2E_MODEL: listed };
    const [absent, empty] = await Promise.all([
      loaded(under),
      loaded({ ...under, VERBATIM_E2E_PROVIDER: "" }),
    ]);

    expect(routedOnly).toBeDefined();
    for (const run of [absent, empty]) {
      expect(run.code).not.toBe(0);
      expect(run.stderr).toContain(
        `VERBATIM_E2E_PROVIDER: ${subject}'s ${JSON.stringify(listed)} runs under ${provider}, not the launcher's own route`,
      );
    }
  },
  CLI_CAP,
);

test(
  "an empty fence variable reads as auto, a named fence as itself, and a wrong name refuses at load",
  async () => {
    const [empty, named, wrong] = await Promise.all([
      loaded({ VERBATIM_E2E_FENCE: "" }),
      loaded({ VERBATIM_E2E_FENCE: "none" }),
      loaded({ VERBATIM_E2E_FENCE: "bogus" }),
    ]);

    expect(JSON.parse(empty.stdout)[0]).toBe("auto");
    expect(JSON.parse(named.stdout)[0]).toBe("none");
    expect(wrong.code).not.toBe(0);
    expect(wrong.stderr).toContain("argument 'bogus' is invalid");
  },
  CLI_CAP,
);

// The fetch once sat inside the pick's once, so a second call never read the store again and an emptied store's
// pull was skipped.
test(
  "the tier's fence fetches the image on every call and picks the backend once: the first control run settles the container fence, a store holding the image is inspected on each call, one lacking it later is pulled into, and no run follows the first",
  async () => {
    using bin = mkdtempDisposableSync(join(tmpdir(), "verbatim-stub-runtime-"));
    const run = await loaded({ PATH: bin.path, VERBATIM_E2E_FENCE: "container" }, FENCED, [
      bin.path,
    ]);

    expect([run.stderr, run.code]).toEqual(["", 0]);
    expect(JSON.parse(run.stdout)).toEqual([
      ["container", `${INSPECTED}${INSPECTED}${controlRun()}\n`],
      ["container", INSPECTED],
      ["container", PULLED],
    ]);
  },
  CLI_CAP,
);
