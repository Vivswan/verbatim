// The tier decides its environment once, when its module loads: a subject the pins do not name refuses naming the
// pins file (a misspelled name once made every proof skip in silence), a run under a string the subject's pin does
// not list, or under a string with no subject, refuses the same way, and an empty fence variable reads as absent,
// where the CLI's choices would refuse the empty string. All read process.env at load, so each case loads the
// module in a child under its own environment.
import { expect, test } from "bun:test";
import { join } from "node:path";
import { PROBE_MODEL } from "../../../src/profile/store/records.ts";
import { type Collected, runCollected } from "../../../src/sandbox/process/util.ts";
import { CLI_CAP } from "../../helpers/host/constants.ts";
import { pinnedModels } from "../../helpers/repo/pins.ts";
import { PINS } from "./tier.ts";

const TIER = join(import.meta.dir, "tier.ts");
const PRINT = `const tier = await import(${JSON.stringify(TIER)}); console.log(JSON.stringify([tier.FENCE_CHOICE, tier.SUBJECT ?? null, tier.MODEL ?? null]));`;

// The three selectors a release job sets, cleared before each case's own, so the case reads what it set and not the
// job's (a string job's run carried into the probe-name case once).
const SELECTORS = ["VERBATIM_E2E_HARNESS", "VERBATIM_E2E_MODEL", "VERBATIM_E2E_FENCE"] as const;

// The module loaded in a child under `env` over the launcher's less the selectors, printing the fence choice, the
// subject and the run it settled.
function loaded(env: Readonly<Record<string, string>>): Promise<Collected> {
  const inherited = { ...process.env };
  for (const selector of SELECTORS) delete inherited[selector];

  return runCollected(["bun", "-e", PRINT], { cwd: process.cwd(), env: { ...inherited, ...env } });
}

test(
  "a subject the pins do not name refuses at load naming the pins file; a pinned one and an empty variable settle",
  async () => {
    const pinned = PINS[0]?.plugin.name ?? "";
    const [wrong, named, empty] = await Promise.all([
      loaded({ VERBATIM_E2E_HARNESS: "nope" }),
      loaded({ VERBATIM_E2E_HARNESS: pinned }),
      loaded({ VERBATIM_E2E_HARNESS: "" }),
    ]);

    expect(wrong.code).not.toBe(0);
    expect(wrong.stderr).toContain(
      "VERBATIM_E2E_HARNESS names nope, which tests/e2e/release/pins.json does not pin",
    );
    expect(JSON.parse(named.stdout)).toEqual(["auto", pinned, null]);
    expect(JSON.parse(empty.stdout)).toEqual(["auto", null, null]);
  },
  CLI_CAP,
);

test(
  "a run under the probe name settles with or without a subject, one under a listed string settles with its subject, and one under a string the pin does not list, or under a string with no subject, refuses at load",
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

    expect(JSON.parse(probe.stdout)).toEqual(["auto", null, PROBE_MODEL]);
    expect(JSON.parse(own.stdout)).toEqual(["auto", subject, PROBE_MODEL]);
    expect(JSON.parse(string.stdout)).toEqual(["auto", subject, listed]);
    expect(unlisted.code).not.toBe(0);
    expect(unlisted.stderr).toContain(
      `VERBATIM_E2E_MODEL names nope-9, which ${subject}'s pin in tests/e2e/release/pins.json does not list`,
    );
    expect(orphan.code).not.toBe(0);
    expect(orphan.stderr).toContain(
      `VERBATIM_E2E_MODEL names ${listed} with no VERBATIM_E2E_HARNESS; a string's run is one harness's`,
    );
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
