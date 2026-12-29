// The registry as every npm-backed harness reads it: the root, the tag route, and the archive's extraction. A
// default root that drifted would pass every harness's fetch test, since each serves its own registry, and fail
// only a real fetch; a variable CONTRIBUTING spelt otherwise would send a developer on a mirror-only machine to the
// wrong name.
import { expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  extractTarball,
  latestVersion,
  NPM_REGISTRY_VARIABLE,
  npmRegistry,
} from "../../src/shared/npm.ts";
import { pathsUnder } from "../helpers/paths_under.ts";
import { tarballOf, withRegistry, withVariable } from "./registry.ts";

const CONTRIBUTING = resolve(import.meta.dir, "..", "..", "CONTRIBUTING.md");

test("CONTRIBUTING names the variable the fetch reads", () => {
  expect(readFileSync(CONTRIBUTING, "utf8")).toContain(`\`${NPM_REGISTRY_VARIABLE}\``);
});

test("the variable's trailing slashes are dropped from the root", async () => {
  const root = await withVariable(
    NPM_REGISTRY_VARIABLE,
    "https://registry.example.com//",
    async () => npmRegistry(),
  );

  expect(root).toBe("https://registry.example.com");
});

// The external contract at the request: npm's public registry, with the variable unset or empty.
test.each([[undefined], [""]])(
  "with the variable set to %j the tag is asked of npm's public registry",
  async (value) => {
    using fetched = spyOn(globalThis, "fetch").mockImplementation((async (
      _input: string | URL | Request,
    ) => Response.json({ version: "9.9.9" })) as typeof fetch);

    const version = await withVariable(NPM_REGISTRY_VARIABLE, value, () =>
      latestVersion("@scope/name"),
    );

    expect(version).toBe("9.9.9");
    expect(fetched.mock.calls.map(([input]) => String(input))).toEqual([
      "https://registry.npmjs.org/@scope%2Fname/latest",
    ]);
  },
);

test("a served tarball lands whole under the target with nothing else there, packed from . the same; an answer that is not OK is refused by URL and status, and makes nothing", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-npm-test-"));
  const tree = join(scratch.path, "tree");
  mkdirSync(join(tree, "package", "bin"), { recursive: true });
  writeFileSync(join(tree, "package", "bin", "tool"), "#!/bin/sh\n");
  writeFileSync(join(tree, "package", "README"), "");
  const dotted = await tarballOf(tree, ["./package"]);
  const plain = await tarballOf(tree, ["package"]);
  const into = join(scratch.path, "into");
  const laid = ["package", "package/README", "package/bin", "package/bin/tool"];

  await withRegistry({ "/dotted.tgz": dotted, "/plain.tgz": plain }, async (requested) => {
    const root = npmRegistry();
    await extractTarball(`${root}/dotted.tgz`, join(into, "dotted"));
    await extractTarball(`${root}/plain.tgz`, join(into, "plain"));

    expect(pathsUnder(join(into, "dotted"), () => true)).toEqual(laid);
    expect(pathsUnder(join(into, "plain"), () => true)).toEqual(laid);
    await expect(extractTarball(`${root}/missing.tgz`, join(into, "missing"))).rejects.toThrow(
      `${root}/missing.tgz answered 404`,
    );
    expect(existsSync(join(into, "missing"))).toBe(false);
    expect(requested).toEqual(["/dotted.tgz", "/plain.tgz", "/missing.tgz"]);
  });
});

const TAGS: Readonly<Record<string, string>> = {
  "/@scope%2Fname/latest": JSON.stringify({ version: "9.9.9" }),
  "/plain/latest": JSON.stringify({ version: "1.2.3" }),
  "/@scope%2Fempty/latest": JSON.stringify({ name: "@scope/empty" }),
  "/@scope%2Fblank/latest": JSON.stringify({ version: "" }),
  "/@scope%2Fbare/latest": JSON.stringify("9.9.9"),
};

test("the tag's version is read at the package route, a scoped name's separator percent-encoded and a plain name as it is", async () => {
  await withRegistry(TAGS, async (requested) => {
    expect(await latestVersion("@scope/name")).toBe("9.9.9");
    expect(await latestVersion("plain")).toBe("1.2.3");
    expect(requested).toEqual(["/@scope%2Fname/latest", "/plain/latest"]);
  });
});

test.each([
  ["a package the registry lacks", "@scope/missing", "answered 404"],
  ["an answer without a version", "@scope/empty", "names no version"],
  ["an answer whose version is blank", "@scope/blank", "names no version"],
  ["an answer that is no record", "@scope/bare", "names no version"],
])("%s is refused naming the route asked", async (_name, pkg, why) => {
  await withRegistry(TAGS, async () => {
    await expect(latestVersion(pkg)).rejects.toThrow(
      `${npmRegistry()}/${pkg.replace("/", "%2F")}/latest ${why}`,
    );
  });
});
