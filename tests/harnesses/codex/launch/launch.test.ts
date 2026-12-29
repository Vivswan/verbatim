// What the launcher would get wrong silently: a config.toml the binary ignores or warns about (a key this
// version dropped, an endpoint without the /v1 suffix, analytics left on), a resume command line the binary
// rejects (-C after `exec resume`, a missing approval bypass).
//
// Also: a binary found on PATH whose version is misread, or a non-zero exit swallowed; a resume on an empty home
// that starts no thread under the id the caller chose, or one that seeds over a home it could not read. The
// stand-in binary is a shell script: the unit tier runs no real harness.
//
// The fetch test serves a crafted platform package from a registry on loopback, named through
// VERBATIM_NPM_REGISTRY: `latest` is the launcher package's tag, the tarball at that version with this platform
// appended, the vendor directory chosen for this platform among the others, and the package kept whole behind the
// link; the pipeline's own test holds the rest.
import { expect, test } from "bun:test";
import {
  chmodSync,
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
import { join } from "node:path";
import { launch } from "../../../../src/harnesses/codex/launch/launch.ts";
import { locate } from "../../../../src/harnesses/codex/session/locate.ts";
import { onPath } from "../../../e2e/helpers/binary.ts";
import { withVariable } from "../../../shared/env.ts";
import { tarballOf, withRegistry } from "../../../shared/registry.ts";

const SESSION = "00000000-0000-4000-8000-000000000001";
// The directory the platform package names for each platform: the spec the launcher's selection must meet.
const TRIPLES: Readonly<Record<string, string>> = {
  "linux-x64": "x86_64-unknown-linux-musl",
  "linux-arm64": "aarch64-unknown-linux-musl",
  "darwin-x64": "x86_64-apple-darwin",
  "darwin-arm64": "aarch64-apple-darwin",
};
const PLATFORM = `${process.platform}-${process.arch}`;
const FETCHED = "9.9.9";
const LATEST_PATH = "/@openai%2Fcodex/latest";
const TARBALL_PATH = `/@openai/codex/-/codex-${FETCHED}-${PLATFORM}.tgz`;

// A stand-in codex: prints a version, records its arguments and environment, exits as told.
function fakeCodex(dir: string, exit = 0, versionLine = "codex-cli 9.9.9"): string {
  const path = join(dir, "codex");
  writeFileSync(
    path,
    `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "${versionLine}"; exit 0; fi\nprintf '%s\\n' "$@" > "$CODEX_HOME/args.txt"\npwd > "$CODEX_HOME/cwd.txt"\nprintf '%s\\n' "$HOME" > "$CODEX_HOME/home.txt"\necho "fake failure" >&2\nexit ${exit}\n`,
  );
  chmodSync(path, 0o755);

  return path;
}

test("env writes the config.toml a private CODEX_HOME reads, with the keys this version accepts, and names both homes", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-codex-launch-"));
  const home = scratch.path;
  const env = await launch.env({
    home,
    osHome: home,
    workspace: join(home, "ws"),
    recorderUrl: "http://127.0.0.1:4242",
    model: "example-model",
  });
  const config = readFileSync(join(home, "config.toml"), "utf8");

  expect(env).toEqual({ HOME: home, CODEX_HOME: home, OPENAI_API_KEY: expect.any(String) });
  expect(config).toContain('model = "example-model"');
  expect(config).toContain('model_provider = "verbatim"');
  expect(config).toContain('base_url = "http://127.0.0.1:4242/v1"');
  expect(config).toContain('env_key = "OPENAI_API_KEY"');
  expect(config).toContain('wire_api = "responses"');
  expect(config).toContain("[analytics]\nenabled = false");
  expect(config).toContain('web_search = "disabled"');
  const autoCompact = Number(/model_auto_compact_token_limit = (\d+)/.exec(config)?.[1]);
  expect(autoCompact).toBeGreaterThan(0);
  expect(launch.tokensBeforeCompact).toBeGreaterThan(autoCompact);
  expect(config).not.toContain("preferred_auth_method");
});

test("binary reads the version of the codex on PATH; none when PATH has no codex; a refusal when it prints no version", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-codex-launch-"));
  const dir = scratch.path;
  const path = fakeCodex(dir);

  expect(await onPath(dir, () => launch.binary())).toEqual({ path, version: "9.9.9" });
  expect(await onPath(join(dir, "empty"), () => launch.binary())).toBeUndefined();

  fakeCodex(dir, 0, "something else");
  await expect(onPath(dir, () => launch.binary())).rejects.toThrow(
    'printed "something else", not a version',
  );
});

test("an installed codex's --version runs under the caller's own CODEX_HOME, untouched by the launcher", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-codex-launch-"));
  const path = join(scratch.path, "codex");
  writeFileSync(
    path,
    '#!/bin/sh\n[ "$CODEX_HOME" = "/example/caller-home" ] || { echo "CODEX_HOME is $CODEX_HOME" >&2; exit 5; }\necho "codex-cli 9.9.9"\n',
    { mode: 0o755 },
  );

  const found = await withVariable("CODEX_HOME", "/example/caller-home", () =>
    onPath(scratch.path, () => launch.binary()),
  );

  expect(found).toEqual({ path, version: "9.9.9" });
});

test("binary reports a codex whose --version exits non-zero, rather than saying there is none", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-codex-launch-"));
  const dir = scratch.path;
  const path = join(dir, "codex");
  writeFileSync(path, "#!/bin/sh\necho 'broken install' >&2\nexit 3\n");
  chmodSync(path, 0o755);

  await expect(onPath(dir, () => launch.binary())).rejects.toThrow(
    `${path} --version exited 3: broken install`,
  );
});

test("resume refuses a home whose sessions path cannot be read, rather than seeding over it", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-codex-launch-"));
  const dir = scratch.path;
  const home = join(dir, "home");
  const binary = { path: fakeCodex(dir), version: "9.9.9" };
  await launch.seed(home);
  writeFileSync(join(home, "sessions"), "not a directory");

  await expect(
    launch.resume({ home, osHome: dir, workspace: dir, sessionId: SESSION, text: "x", binary }),
  ).rejects.toThrow("ENOTDIR");
  expect(existsSync(join(home, "args.txt"))).toBe(false);
});

test("resume runs the given binary in the workspace: the headless flags, then resume and the id, the text last", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-codex-launch-"));
  const dir = scratch.path;
  const home = join(dir, "home");
  const workspace = join(dir, "ws");
  const binary = { path: fakeCodex(dir), version: "9.9.9" };
  await launch.env({
    home,
    osHome: dir,
    workspace,
    recorderUrl: "http://127.0.0.1:1",
    model: "m",
  });
  await launch.seed(home);
  await launch.resume({
    home,
    osHome: dir,
    workspace: dir,
    sessionId: SESSION,
    text: "-C is text here",
    binary,
  });

  expect(readFileSync(join(home, "args.txt"), "utf8").trimEnd().split("\n")).toEqual([
    "exec",
    "--skip-git-repo-check",
    "--dangerously-bypass-approvals-and-sandbox",
    "--json",
    "resume",
    SESSION,
    "--",
    "-C is text here",
  ]);
  // The stand-in prints its physical working directory, so a scratch root behind a symlink is resolved too.
  expect(readFileSync(join(home, "cwd.txt"), "utf8").trimEnd()).toBe(realpathSync(dir));
  expect(readFileSync(join(home, "home.txt"), "utf8").trimEnd()).toBe(dir);
});

test("resume on a home without the thread seeds one session_meta line under the id, with no base instructions", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-codex-launch-"));
  const dir = scratch.path;
  const home = join(dir, "home");
  const binary = { path: fakeCodex(dir), version: "9.9.9" };
  await launch.seed(home);
  await launch.resume({
    home,
    osHome: dir,
    workspace: dir,
    sessionId: SESSION,
    text: "Hello.",
    binary,
  });
  await launch.resume({
    home,
    osHome: dir,
    workspace: dir,
    sessionId: SESSION,
    text: "Again.",
    binary,
  });

  const path = locate(home, SESSION);
  const lines = readFileSync(path, "utf8").trimEnd().split("\n");
  const first = JSON.parse(lines[0] ?? "{}") as {
    type: string;
    ordinal: number;
    payload: Record<string, unknown>;
  };

  expect(lines).toHaveLength(1);
  expect(first.type).toBe("session_meta");
  expect(first.ordinal).toBe(0);
  expect(first.payload).toMatchObject({
    id: SESSION,
    session_id: SESSION,
    cwd: dir,
    runtime_workspace_roots: [dir],
    cli_version: "9.9.9",
    model_provider: "verbatim",
  });
  expect(first.payload.base_instructions).toBeUndefined();
  expect(readFileSync(join(home, "args.txt"), "utf8")).toContain("Again.");
});

test("compact is one more resumed turn, and a non-zero exit surfaces with the binary's stderr", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-codex-launch-"));
  const dir = scratch.path;
  const home = join(dir, "home");
  await launch.seed(home);
  await launch.compact({
    home,
    osHome: dir,
    workspace: dir,
    sessionId: SESSION,
    binary: { path: fakeCodex(dir), version: "9.9.9" },
  });
  expect(readFileSync(join(home, "args.txt"), "utf8")).toContain("resume\n");

  const failing = { path: fakeCodex(join(dir, "home"), 3), version: "9.9.9" };
  await expect(
    launch.resume({
      home,
      osHome: dir,
      workspace: dir,
      sessionId: SESSION,
      text: "x",
      binary: failing,
    }),
  ).rejects.toThrow("exited 3: fake failure");
});

// A platform package as the registry serves it: package.json at its top, and per listed triple
// package/vendor/<triple>/bin/codex, a stand-in without the executable bit printing the version given for it once
// CODEX_HOME names the folder it is run from through the link at its top, since the real binary lays helper
// binaries under CODEX_HOME on --version; and codex-path/rg beside bin/, which the package must keep.
async function packageTarball(
  dir: string,
  versions: Readonly<Record<string, string>>,
): Promise<Blob> {
  const root = join(dir, "tarball");
  mkdirSync(join(root, "package"), { recursive: true });
  writeFileSync(join(root, "package", "package.json"), "{}\n");
  for (const [triple, version] of Object.entries(versions)) {
    const vendor = join(root, "package", "vendor", triple);
    mkdirSync(join(vendor, "bin"), { recursive: true });
    mkdirSync(join(vendor, "codex-path"), { recursive: true });
    writeFileSync(
      join(vendor, "bin", "codex"),
      [
        "#!/bin/sh",
        `here=$(cd "\${0%/*}" && pwd)`,
        '[ "$CODEX_HOME" = "$here" ] || { echo "CODEX_HOME is $CODEX_HOME, not $here" >&2; exit 5; }',
        `echo "codex-cli ${version}"`,
        "",
      ].join("\n"),
      { mode: 0o644 },
    );
    writeFileSync(join(vendor, "codex-path", "rg"), "");
  }

  return tarballOf(root, ["package"]);
}

test("latest is the launcher package's tag; fetch unpacks the platform package at that version whole, picks this platform's vendor directory among the others, and links the executable at the folder's top, where binary finds it", async () => {
  const triple = TRIPLES[PLATFORM];
  if (triple === undefined) throw new Error(`no triple is known for ${PLATFORM}`);

  const decoy = Object.entries(TRIPLES).find(([key]) => key !== PLATFORM)?.[1] ?? "";
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-codex-launch-"));
  const dir = scratch.path;
  const tarball = await packageTarball(dir, { [triple]: FETCHED, [decoy]: "0.0.0" });
  const routes = { [LATEST_PATH]: JSON.stringify({ version: FETCHED }), [TARBALL_PATH]: tarball };
  await withRegistry(routes, async (requested) => {
    const into = join(dir, "into");
    const version = await launch.latest();
    const binary = await launch.fetch(version, into);

    expect(version).toBe(FETCHED);
    expect(binary).toEqual({ path: join(into, "codex"), version: FETCHED });
    expect(requested).toEqual([LATEST_PATH, TARBALL_PATH]);
    // The link at the folder's top is relative, so the folder can be copied or moved whole, and the package stays
    // around the executable, which reads ripgrep and its resources beside itself.
    expect(readlinkSync(join(into, "codex"))).toBe(
      join("package", "vendor", triple, "bin", "codex"),
    );
    expect(readdirSync(into).sort()).toEqual(["codex", "package"]);
    expect(existsSync(join(into, "package", "package.json"))).toBe(true);
    expect(existsSync(join(into, "package", "vendor", triple, "codex-path", "rg"))).toBe(true);
    // The fetched binary's version run got CODEX_HOME from the launcher; an installed one's keeps the caller's.
    expect(
      await withVariable("CODEX_HOME", into, () => onPath(into, () => launch.binary())),
    ).toEqual(binary);
  });
});
