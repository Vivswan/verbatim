// The tier decides its environment once, when its module loads: a subject the pins do not name refuses naming the
// pins file (a misspelled name once made every proof skip in silence), and an empty fence variable reads as absent,
// where the CLI's choices would refuse the empty string. Both read process.env at load, so each case loads the
// module in a child under its own environment.
import { expect, test } from "bun:test";
import { join } from "node:path";
import { type Collected, runCollected } from "../../../src/sandbox/process/util.ts";
import { CLI_CAP } from "../../helpers/host/constants.ts";
import { PINS } from "./tier.ts";

const TIER = join(import.meta.dir, "tier.ts");
const PRINT = `const tier = await import(${JSON.stringify(TIER)}); console.log(JSON.stringify([tier.FENCE_CHOICE, tier.SUBJECT ?? null]));`;

// The module loaded in a child under `env` over the launcher's, printing the fence choice and the subject it settled.
function loaded(env: Readonly<Record<string, string>>): Promise<Collected> {
  return runCollected(["bun", "-e", PRINT], {
    cwd: process.cwd(),
    env: { ...process.env, ...env },
  });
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
    expect(JSON.parse(named.stdout)).toEqual(["auto", pinned]);
    expect(JSON.parse(empty.stdout)).toEqual(["auto", null]);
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
