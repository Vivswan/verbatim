// resolveBinary's paths through the example plug-in, since a wrong one would run the tier on the wrong binary or skip
// a harness for a reason that is not its fetch: the installed binary at the pin is taken as it is; a pin not installed
// is fetched into the folder, where the plug-in's discovery must find it, and the version is what that executable
// reports; a fetch the plug-in refuses or the network fails is the one skip; a file system failure during the fetch is
// thrown; a fetched binary the discovery does not find, or one that reports another version than a concrete pin, is
// refused. The pin `latest` is settled through the plug-in into a version first, and then goes as that version does.
// The example's own discovery never looks in the folder, so the discovering variants below run the fetched
// launcher for its version report.
import { expect, test } from "bun:test";
import { existsSync, mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Binary, Harness, Launch } from "../../../src/harnesses/contract/records.ts";
import { harness as example } from "../../../src/harnesses/example/harness/harness.ts";
import { EXAMPLE_VERSION } from "../../../src/harnesses/example/harness/records.ts";
import { runCollected } from "../../../src/sandbox/process/util.ts";
import { within } from "../../../src/shared/fs.ts";
import { resolveBinary } from "./binary.ts";

async function reportedBy(binary: Binary): Promise<Binary> {
  const run = await runCollected([process.execPath, binary.path, "--version"], {
    cwd: tmpdir(),
    env: process.env,
  });

  return { path: binary.path, version: run.stdout.trim() };
}

// The example with a discovery that finds what its fetch wrote and asks the launcher for its version; `fetch` is the
// example's own, or one that writes a launcher of another version than the pin while its metadata says the pin's.
function discovering(fetch: Launch["fetch"] = example.launch.fetch): Harness {
  let fetched: Binary | undefined;

  return {
    ...example,
    launch: {
      ...example.launch,
      fetch: async (version, into) => {
        fetched = await fetch(version, into);
        return fetched;
      },
      binary: async () => (fetched === undefined ? example.launch.binary() : reportedBy(fetched)),
    },
  };
}

function failing(error: Error): Harness {
  return {
    ...example,
    launch: {
      ...example.launch,
      fetch: async () => {
        throw error;
      },
    },
  };
}

// A plug-in whose newest release is `release`, found or fetched as the discovering example is, its fetch the
// example's own or one given; a release that is an error is thrown by `latest`, as a registry out of reach would.
function releasing(release: string | Error, fetch?: Launch["fetch"]): Harness {
  const plugin = discovering(fetch);

  return {
    ...plugin,
    launch: {
      ...plugin.launch,
      latest: async () => {
        if (release instanceof Error) throw release;

        return release;
      },
    },
  };
}

test("the installed example at its version is taken as it is, and no folder is made", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-e2e-binary-"));
  const dir = join(scratch.path, `example@${EXAMPLE_VERSION}`);

  const resolution = await resolveBinary(example, EXAMPLE_VERSION, dir);

  expect("binary" in resolution && resolution.binary.version).toBe(EXAMPLE_VERSION);
  expect("binary" in resolution && within(dir, resolution.binary.path)).toBe(false);
  expect(existsSync(dir)).toBe(false);
});

test("a version not installed is fetched into the folder, found there, and is the version the executable reports", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-e2e-binary-"));
  const dir = join(scratch.path, "example@2.0.0");

  const resolution = await resolveBinary(discovering(), "2.0.0", dir);

  expect("binary" in resolution && resolution.binary.version).toBe("2.0.0");
  expect("binary" in resolution && within(dir, resolution.binary.path)).toBe(true);
});

test("a fetch the plug-in refuses is the unavailable outcome, with the plug-in's reason", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-e2e-binary-"));

  const resolution = await resolveBinary(example, "not a version", join(scratch.path, "example"));

  expect("unavailable" in resolution && resolution.unavailable).toMatch(
    /malformed harness reference/,
  );
});

test("a network failure during the fetch is the unavailable outcome, as an offline run skips the harness", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-e2e-binary-"));
  const offline = Object.assign(new TypeError("Unable to connect"), { code: "ECONNREFUSED" });

  const resolution = await resolveBinary(failing(offline), "2.0.0", join(scratch.path, "example"));

  expect("unavailable" in resolution && resolution.unavailable).toBe("Unable to connect");
});

test("a file system failure during the fetch is thrown, not a skip", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-e2e-binary-"));
  const full = Object.assign(new Error("no space left on device"), { code: "ENOSPC" });

  await expect(
    resolveBinary(failing(full), "2.0.0", join(scratch.path, "example")),
  ).rejects.toThrow("no space left on device");
});

test("a fetched binary the plug-in's discovery does not find in the folder is refused", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-e2e-binary-"));
  const dir = join(scratch.path, "example@2.0.0");

  await expect(resolveBinary(example, "2.0.0", dir)).rejects.toThrow(
    `example@2.0.0: the binary fetched into ${dir} is not the one the plug-in finds`,
  );
});

// A plug-in whose newest release is 2.0.0 and whose fetch labels a 9.9.9 launcher as the version asked for.
function misreporting(): Harness {
  return releasing("2.0.0", async (version, into) => ({
    ...(await example.launch.fetch("9.9.9", into)),
    version,
  }));
}

test.each([["2.0.0"], ["latest"]])(
  "a fetched executable that reports another version than the one %s settles to is refused, not skipped",
  async (pin) => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-e2e-binary-"));

    await expect(
      resolveBinary(misreporting(), pin, join(scratch.path, `example@${pin}`)),
    ).rejects.toThrow(`example@${pin}: the binary fetched for 2.0.0 reports 9.9.9`);
  },
);

test("latest is settled through the plug-in first: the shipped example at its newest release is taken installed, another release is fetched and must report it", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-e2e-binary-"));
  const dir = join(scratch.path, "example@latest");

  const shipped = await resolveBinary(example, "latest", dir);
  const fetched = await resolveBinary(releasing("2.0.0"), "latest", dir);

  expect("binary" in shipped && shipped.binary.version).toBe(EXAMPLE_VERSION);
  expect("binary" in shipped && within(dir, shipped.binary.path)).toBe(false);
  expect("binary" in fetched && fetched.binary.version).toBe("2.0.0");
  expect("binary" in fetched && within(dir, fetched.binary.path)).toBe(true);
});

test("a newest release the plug-in cannot settle over the network is the unavailable outcome", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-e2e-binary-"));
  const offline = Object.assign(new TypeError("Unable to connect"), { code: "ENOTFOUND" });

  const resolution = await resolveBinary(
    releasing(offline),
    "latest",
    join(scratch.path, "example@latest"),
  );

  expect("unavailable" in resolution && resolution.unavailable).toBe("Unable to connect");
});
