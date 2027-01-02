// resolveBinary's paths through the example plug-in, since a wrong one would run the tier on the wrong binary, fail
// a harness for a reason that is not its fetch, or skip one whose pin is broken. The installed binary at the pin is
// taken as it is; a pin not installed is fetched into the folder, found there at the version the executable reports,
// else refused; `latest` settles through the plug-in first.
//
// The unserved cause is a class both fetch paths throw, so two cases drive the real paths against loopback servers,
// a plain Error in the same words the control. The rule the tier judges by is pinned whole: a wrong cell would skip
// a broken pin or stall the nightly's pin bump.
//
// The example's own discovery never looks in the folder, so the discovering variants below run the fetched launcher
// for its version report.
import { expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fetchRelease } from "../../../src/harnesses/antigravity/launch/release.ts";
import type { Harness, Launch } from "../../../src/harnesses/contract/harness/harness.ts";
import { npmLaunch } from "../../../src/harnesses/contract/harness/launch.ts";
import { npmRegistry } from "../../../src/harnesses/contract/harness/npm.ts";
import type { Binary } from "../../../src/harnesses/contract/records/records.ts";
import { harness as example } from "../../../src/harnesses/example/harness/harness.ts";
import { EXAMPLE_VERSION } from "../../../src/harnesses/example/harness/records.ts";
import { runCollected } from "../../../src/sandbox/process/util.ts";
import { within } from "../../../src/shared/paths.ts";
import { CHILD_CAP, scaled } from "../../helpers/host/constants.ts";
import { withRegistry } from "../../helpers/host/npm.ts";
import { type Cause, disposition, type Resolution, resolveBinary } from "./binary.ts";

setDefaultTimeout(CHILD_CAP);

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

// The example with the fetch given in place of its own, which the pin not installed reaches.
function fetching(fetch: Launch["fetch"]): Harness {
  return { ...example, launch: { ...example.launch, fetch } };
}

function failing(error: Error): Harness {
  return fetching(async () => {
    throw error;
  });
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

test("a fetch the plug-in refuses is the refused outcome, with the plug-in's reason", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-e2e-binary-"));

  const resolution = await resolveBinary(example, "not a version", join(scratch.path, "example"));

  expect(resolution).toEqual({
    cause: "refused",
    reason: expect.stringMatching(/malformed harness reference/),
  });
});

test.each([
  [
    "a network failure",
    Object.assign(new TypeError("Unable to connect"), { code: "ECONNREFUSED" }),
  ],
  ["bun's own fetch timeout", new DOMException("The operation timed out.", "TimeoutError")],
])(
  "%s during the fetch is the offline outcome, as an offline run skips the harness",
  async (_name, error) => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-e2e-binary-"));

    const resolution = await resolveBinary(failing(error), "2.0.0", join(scratch.path, "example"));

    expect(resolution).toEqual({ cause: "offline", reason: error.message });
  },
);

test("a file system failure during the fetch is thrown, not an outcome", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-e2e-binary-"));
  const full = Object.assign(new Error("no space left on device"), { code: "ENOSPC" });

  await expect(
    resolveBinary(failing(full), "2.0.0", join(scratch.path, "example")),
  ).rejects.toThrow("no space left on device");
});

// Five binary probes and four fetches of in-memory manifests from the loopback registry, over bun's default five
// seconds on a slow runner: the repository's scaled cap.
const FETCH_CAP = scaled(60_000);

test(
  "a version antigravity's manifest does not name is the unserved outcome, through the real fetch; a manifest with an empty field is the plug-in's own refusal, whatever version it names",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-e2e-binary-"));
    const served = { version: "1.6.6", url: "unused", sha512: "unused" };
    const blank = ["version", "url", "sha512"];
    const routes = {
      "/moved.json": JSON.stringify(served),
      ...Object.fromEntries(
        blank.map((field) => [`/blank-${field}.json`, JSON.stringify({ ...served, [field]: "" })]),
      ),
    };
    // The loopback host the registry helper serves is the manifest's host here, read back as the helper names it.
    const resolved = (manifest: string): Promise<Resolution> =>
      resolveBinary(
        fetching((version, into) =>
          fetchRelease(`${npmRegistry()}/${manifest}.json`, version, into),
        ),
        "1.6.5",
        join(scratch.path, manifest),
      );

    // One at a time: each resolution puts its own folder first on PATH for the span of its look.
    const outcomes = await withRegistry(routes, async () => {
      const each: Resolution[] = [];
      for (const manifest of ["moved", ...blank.map((field) => `blank-${field}`)]) {
        each.push(await resolved(manifest));
      }

      return each;
    });
    const [moved, ...malformed] = outcomes;

    expect(moved).toEqual({ cause: "unserved", reason: expect.stringContaining("1.6.6") });
    // The control: the same words through a plain Error are the plug-in's own refusal, since the class decides.
    if (moved === undefined || !("cause" in moved))
      throw new Error("the moved manifest gave a binary");
    expect(
      await resolveBinary(failing(new Error(moved.reason)), "1.6.5", join(scratch.path, "control")),
    ).toEqual({ cause: "refused", reason: moved.reason });
    expect(malformed).toEqual(
      blank.map((field) => ({
        cause: "refused",
        reason: expect.stringMatching(
          new RegExp(`/blank-${field}\\.json: no version, url, and sha512$`),
        ),
      })),
    );
  },
  FETCH_CAP,
);

test("an archive tar cannot read is the refused outcome, the fetch having got no tarball, not a thrown file system failure", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-e2e-binary-"));
  const page = Object.assign(new Error("TAR_BAD_ARCHIVE: Unrecognized archive format"), {
    code: "TAR_BAD_ARCHIVE",
  });

  const resolution = await resolveBinary(failing(page), "2.0.0", join(scratch.path, "tool"));

  expect(resolution).toEqual({ cause: "refused", reason: page.message });
});

test("a version whose tarball the npm registry no longer has is the unserved outcome, through the real fetch", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-e2e-binary-"));
  const launch = npmLaunch({
    binary: "tool",
    versionLine: /(\S+)/,
    platform: () => ({ name: "@scope/tool-linux-x64" }),
  });

  const [resolution, root] = await withRegistry({}, async () => [
    await resolveBinary(fetching(launch.fetch), "2.0.0", join(scratch.path, "tool@2.0.0")),
    npmRegistry(),
  ]);

  expect(resolution).toEqual({
    cause: "unserved",
    reason: `${root}/@scope/tool-linux-x64/-/tool-linux-x64-2.0.0.tgz answered 404`,
  });
});

test.each([
  ["the registry's words", "https://registry.example/@scope/tool/-/tool-1.0.0.tgz answered 404"],
  ["no build for the platform", "agy has no build for freebsd x64"],
])(
  "a plain Error in %s is the plug-in's own refusal, since the class decides and not the words",
  async (_name, message) => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-e2e-binary-"));

    const resolution = await resolveBinary(
      failing(new Error(message)),
      "2.0.0",
      join(scratch.path, "tool@2.0.0"),
    );

    expect(resolution).toEqual({ cause: "refused", reason: message });
  },
);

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

test.each<[Cause, boolean, string | undefined, "skipped" | "failed"]>([
  ["refused", false, undefined, "failed"],
  ["refused", true, "latest", "failed"],
  ["offline", false, undefined, "skipped"],
  ["offline", false, "latest", "skipped"],
  ["offline", true, undefined, "failed"],
  ["offline", true, "latest", "failed"],
  ["unserved", false, undefined, "failed"],
  ["unserved", true, "1.2.3", "failed"],
  ["unserved", false, "latest", "skipped"],
  ["unserved", true, "latest", "skipped"],
])(
  "the rule on an unfetched binary: %s, CI %p, under a subject at %s, is %s",
  (cause, ci, under, outcome) => {
    const judged = disposition({ cause, reason: "why" }, ci, under);

    expect(judged).toEqual(
      outcome === "skipped"
        ? { skipped: expect.stringMatching(/: why$/) }
        : { failed: expect.stringMatching(/: why$/) },
    );
  },
);

test("a newest release the plug-in cannot settle over the network is the offline outcome", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-e2e-binary-"));
  const offline = Object.assign(new TypeError("Unable to connect"), { code: "ENOTFOUND" });

  const resolution = await resolveBinary(
    releasing(offline),
    "latest",
    join(scratch.path, "example@latest"),
  );

  expect(resolution).toEqual({ cause: "offline", reason: "Unable to connect" });
});
