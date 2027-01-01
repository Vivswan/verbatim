// The one launch the npm-published harnesses share, against hand-authored specs and a registry on loopback: what
// each spec field changes about the launch, and what every refusal leaves behind. A pipeline defect would show in
// every harness at once, and only in a real fetch.
import { expect, setDefaultTimeout, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempDisposableSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { quote } from "shlex";
import {
  callerUser,
  type NpmLaunchSpec,
  npmLaunch,
  USER_VARIABLE,
} from "../../../../src/harnesses/contract/harness/launch.ts";
import { CHILD_CAP } from "../../../helpers/host/constants.ts";
import { onPath, tmpdirScope, withVariable } from "../../../helpers/host/env.ts";
import { platformPackage, withRegistry } from "../../../helpers/host/npm.ts";

setDefaultTimeout(CHILD_CAP);

const VERSION_LINE = /^tool v(\S+)/;
const FETCHED = "9.9.9";

// A binary at one place in its package, moved out of it.
const STANDALONE: NpmLaunchSpec = {
  binary: "tool",
  versionLine: VERSION_LINE,
  platform: () => ({ name: "@example/tool-plat", entry: join("bin", "tool") }),
};

// A binary somewhere in an unscoped package, found by its name.
const BY_NAME: NpmLaunchSpec = {
  binary: "tool",
  versionLine: VERSION_LINE,
  platform: () => ({ name: "example-tool" }),
};

// A fetched binary's version run gets a home; an installed one's nothing.
function homed(into: string | undefined): Readonly<Record<string, string>> {
  return into === undefined ? {} : { TOOL_HOME: into };
}

// A binary that reads files beside itself, in a tarball named with a platform suffix, whose version run needs a home.
const KEPT: NpmLaunchSpec = {
  binary: "tool",
  versionLine: VERSION_LINE,
  platform: () => ({
    name: "@example/launcher",
    tarballVersion: (version) => `${version}-plat`,
    entry: join("vendor", "t", "bin", "tool"),
  }),
  keepPackage: true,
  versionEnv: homed,
};

const NOWHERE: NpmLaunchSpec = {
  binary: "tool",
  versionLine: VERSION_LINE,
  platform: () => {
    throw new Error("no tool is published for this platform");
  },
};

const STANDALONE_TARBALL = `/@example/tool-plat/-/tool-plat-${FETCHED}.tgz`;
const BY_NAME_TARBALL = `/example-tool/-/example-tool-${FETCHED}.tgz`;
const KEPT_TARBALL = `/@example/launcher/-/launcher-${FETCHED}-plat.tgz`;

// The stand-in's version line, and for the kept package a refusal unless TOOL_HOME names its own folder, which the
// link at the folder's top makes the folder the binary was fetched into.
const prints = (version: string): string => `echo "tool v${version}"`;
const HOMED = [
  `here=$(cd "\${0%/*}" && pwd)`,
  '[ -n "$TOOL_HOME" ] || TOOL_HOME=unset',
  '[ "$TOOL_HOME" = "$here" ] || { echo "TOOL_HOME is $TOOL_HOME, not $here" >&2; exit 5; }',
  prints(FETCHED),
].join("\n");

function scratch(): ReturnType<typeof mkdtempDisposableSync> {
  return mkdtempDisposableSync(join(tmpdir(), "verbatim-npm-launch-test-"));
}

test("binary is nothing with no tool on PATH, the tool with its version line otherwise, coloured too, and a tool that fails or garbles --version is named, not taken as absent", async () => {
  using dir = scratch();
  const path = join(dir.path, "tool");
  const stub = (script: string): void =>
    writeFileSync(path, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  const { binary } = npmLaunch(STANDALONE);

  await onPath(dir.path, async () => {
    expect(await binary()).toBeUndefined();

    stub(prints(FETCHED));
    expect(await binary()).toEqual({ path, version: FETCHED });

    stub("printf '\\033[1mtool\\033[0m v\\033[2m9.9.9\\033[0m\\n'");
    expect(await binary()).toEqual({ path, version: FETCHED });

    stub("echo 'broken install' >&2; exit 3");
    await expect(binary()).rejects.toThrow(`${path} --version exited 3: broken install`);

    stub("echo nonsense");
    await expect(binary()).rejects.toThrow(`${path} --version printed "nonsense", not a version`);
  });
});

// The real binaries lay scratch at --version (a bun-built one extracts its native modules under BUN_TMPDIR, else the
// temp directory; one makes a directory of its own name there), and the version run happens on the host with the
// caller's environment, outside any sandbox: the scratch outlived the probe in the caller's temp directory.
test("binary's version run hands the tool a temp directory of its own under the caller's, in TMPDIR and BUN_TMPDIR alike, so what the tool lays there at --version is gone with the run", async () => {
  using dir = scratch();
  using bunScratch = scratch();
  const path = join(dir.path, "tool");
  const recorded = join(dir.path, "tmpdir.txt");
  writeFileSync(
    path,
    `#!/bin/sh
: > "$TMPDIR/tool-scratch" || exit 7
: > "$BUN_TMPDIR/bun-scratch" || exit 8
printf '%s\\0%s' "$TMPDIR" "$BUN_TMPDIR" > ${quote(recorded)}
${prints(FETCHED)}
`,
    { mode: 0o755 },
  );
  const { binary } = npmLaunch(STANDALONE);
  using tmp = tmpdirScope("verbatim-npm-launch-test-");

  expect(await withVariable("BUN_TMPDIR", bunScratch.path, () => onPath(dir.path, binary))).toEqual(
    { path, version: FETCHED },
  );

  const [used = "", bunUsed = ""] = readFileSync(recorded, "utf8").split("\0");
  expect(bunUsed).toBe(used);
  expect(used.startsWith(realpathSync(tmp.path) + sep)).toBe(true);
  expect(existsSync(used)).toBe(false);
  expect(readdirSync(bunScratch.path)).toEqual([]);
  expect(tmp.leftovers()).toEqual([]);
});

test("latest asks the registry's tag for the platform package, scoped or not, and a platform without a package is refused before any request", async () => {
  const tags = {
    "/@example%2Ftool-plat/latest": JSON.stringify({ version: FETCHED }),
    "/example-tool/latest": JSON.stringify({ version: "1.2.3" }),
  };
  await withRegistry(tags, async (requested) => {
    expect(await npmLaunch(STANDALONE).latest()).toBe(FETCHED);
    expect(await npmLaunch(BY_NAME).latest()).toBe("1.2.3");
    await expect(npmLaunch(NOWHERE).latest()).rejects.toThrow("no tool is published");
    expect(requested).toEqual(["/@example%2Ftool-plat/latest", "/example-tool/latest"]);
  });
});

test("fetch moves a standalone binary out of its package to the folder's top, at the entry named or found by name, leaving nothing else, and binary finds it with the folder on PATH", async () => {
  using dir = scratch();
  const routes = {
    [STANDALONE_TARBALL]: await platformPackage(join(dir.path, "a"), {
      at: join("bin", "tool"),
      script: prints(FETCHED),
    }),
    [BY_NAME_TARBALL]: await platformPackage(join(dir.path, "b"), {
      at: join("deep", "er", "tool"),
      script: prints(FETCHED),
    }),
  };
  await withRegistry(routes, async (requested) => {
    for (const [spec, into] of [
      [STANDALONE, join(dir.path, "standalone")],
      [BY_NAME, join(dir.path, "by-name")],
    ] as const) {
      const { binary, fetch } = npmLaunch(spec);
      const fetched = await fetch(FETCHED, into);

      expect(fetched).toEqual({ path: join(into, "tool"), version: FETCHED });
      expect(readdirSync(into)).toEqual(["tool"]);
      expect(await onPath(into, binary)).toEqual(fetched);
    }

    expect(requested).toEqual([STANDALONE_TARBALL, BY_NAME_TARBALL]);
  });
});

test("fetch keeps a package whole behind a relative link at the folder's top, names the tarball through the spec, and hands the version run the hook's variables for the fetched binary alone", async () => {
  using dir = scratch();
  const tree = join(dir.path, "tree");
  mkdirSync(join(tree, "tarball", "package", "vendor", "t"), { recursive: true });
  writeFileSync(join(tree, "tarball", "package", "vendor", "t", "data"), "beside");
  const packed = await platformPackage(tree, {
    at: join("vendor", "t", "bin", "tool"),
    script: HOMED,
  });

  await withRegistry({ [KEPT_TARBALL]: packed }, async (requested) => {
    const into = join(dir.path, "into");
    const { binary, fetch } = npmLaunch(KEPT);
    const fetched = await fetch(FETCHED, into);

    expect(fetched).toEqual({ path: join(into, "tool"), version: FETCHED });
    expect(requested).toEqual([KEPT_TARBALL]);
    expect(readlinkSync(join(into, "tool"))).toBe(join("package", "vendor", "t", "bin", "tool"));
    expect(readdirSync(into).sort()).toEqual(["package", "tool"]);
    expect(existsSync(join(into, "package", "vendor", "t", "data"))).toBe(true);
    await withVariable("TOOL_HOME", undefined, () =>
      expect(onPath(into, binary)).rejects.toThrow("exited 5: TOOL_HOME is unset"),
    );
  });
});

test("fetch refuses a platform without a package before any request, a registry without the tarball, a package without the binary or with a folder of its name, and a binary reporting another version, leaving nothing of the fetch behind", async () => {
  using dir = scratch();
  const bare = await platformPackage(join(dir.path, "bare"));
  // A directory where the binary should be: its name is the binary's, its kind is not.
  const folderNamed = await platformPackage(join(dir.path, "folder"), {
    at: join("bin", "tool", "README"),
    script: "",
  });
  const other = await platformPackage(join(dir.path, "other"), {
    at: join("bin", "tool"),
    script: prints("1.2.3"),
  });
  const otherKept = await platformPackage(join(dir.path, "other-kept"), {
    at: join("vendor", "t", "bin", "tool"),
    script: prints("1.2.3"),
  });
  const routes = { [STANDALONE_TARBALL]: bare, [BY_NAME_TARBALL]: bare, [KEPT_TARBALL]: bare };
  await withRegistry(routes, async (requested) => {
    const into = join(dir.path, "into");
    await expect(npmLaunch(NOWHERE).fetch(FETCHED, into)).rejects.toThrow("no tool is published");
    expect(requested).toEqual([]);

    await expect(npmLaunch(STANDALONE).fetch("8.8.8", into)).rejects.toThrow("answered 404");
    expect(existsSync(into)).toBe(false);

    for (const [spec, missing] of [
      [STANDALONE, `@example/tool-plat@${FETCHED} holds no bin/tool`],
      [BY_NAME, `example-tool@${FETCHED} holds no tool`],
      [KEPT, `@example/launcher@${FETCHED} holds no vendor/t/bin/tool`],
    ] as const) {
      await expect(npmLaunch(spec).fetch(FETCHED, into)).rejects.toThrow(missing);
      expect(readdirSync(into)).toEqual([]);
    }
  });

  await withRegistry(
    { [STANDALONE_TARBALL]: folderNamed, [BY_NAME_TARBALL]: folderNamed },
    async () => {
      const into = join(dir.path, "folder-named");
      for (const [spec, missing] of [
        [STANDALONE, `@example/tool-plat@${FETCHED} holds no bin/tool`],
        [BY_NAME, `example-tool@${FETCHED} holds no tool`],
      ] as const) {
        await expect(npmLaunch(spec).fetch(FETCHED, into)).rejects.toThrow(missing);
        expect(readdirSync(into)).toEqual([]);
      }
    },
  );

  await withRegistry({ [STANDALONE_TARBALL]: other, [KEPT_TARBALL]: otherKept }, async () => {
    for (const [spec, into] of [
      [STANDALONE, join(dir.path, "mismatch")],
      [KEPT, join(dir.path, "kept-mismatch")],
    ] as const) {
      await expect(npmLaunch(spec).fetch(FETCHED, into)).rejects.toThrow(
        `reports 1.2.3, not the ${FETCHED} that was fetched`,
      );
      expect(readdirSync(into)).toEqual([]);
    }
  });
});

// The caller's account as agy reads it for `{user}` (the discovery page: USER, else the operating system's account
// name): the fence is handed this one answer, so a check compares the folder the derive read.
test("callerUser is USER where it is set and non-empty, else the account name, none where no record names one", () => {
  const bare = (code: string) => (): never => {
    throw Object.assign(new Error(`${code}: lookup failed, uv_os_homedir`), { code });
  };
  const wrapped = (code: string) => (): never => {
    throw Object.assign(new Error(`A system error occurred: uv_os_get_passwd returned ${code}`), {
      code: "ERR_SYSTEM_ERROR",
      info: { code, errno: -1, syscall: "uv_os_get_passwd", message: "lookup failed" },
    });
  };
  const named = () => ({ username: "example-account" });

  expect(callerUser({ [USER_VARIABLE]: "example-user" }, named)).toBe("example-user");
  expect(callerUser({ [USER_VARIABLE]: "" }, named)).toBe("example-account");
  expect(callerUser({}, named)).toBe("example-account");
  // An account with no passwd record: Node's userInfo raises ERR_SYSTEM_ERROR carrying ENOENT under info.code; Bun
  // 1.5's names it "unknown" where HOME is set and raises ENOENT bare where HOME is unset. Another errno of the
  // lookup, wrapped or bare, is the caller's to see.
  expect(callerUser({}, () => ({ username: "unknown" }))).toBeUndefined();
  expect(callerUser({}, wrapped("ENOENT"))).toBeUndefined();
  expect(callerUser({}, bare("ENOENT"))).toBeUndefined();
  expect(() => callerUser({}, wrapped("EMFILE"))).toThrow("uv_os_get_passwd returned EMFILE");
  expect(() => callerUser({}, wrapped("EACCES"))).toThrow("uv_os_get_passwd returned EACCES");
  expect(() => callerUser({}, bare("EACCES"))).toThrow("EACCES: lookup failed");
  expect(callerUser({ [USER_VARIABLE]: "example-user" }, wrapped("EMFILE"))).toBe("example-user");
});
