// What the launcher would get wrong silently: a config.toml the binary ignores or warns about (a key this
// version dropped, an endpoint without the /v1 suffix, analytics left on), a resume command line the binary
// rejects (-C after `exec resume`, a missing approval bypass), a binary found on PATH whose version is misread,
// or a non-zero exit swallowed; a resume on an empty home that starts no thread under the id the caller chose, or
// one that seeds over a home it could not read. The stand-in binary is a shell script: the unit tier runs no
// real harness. The fetch tests serve a crafted platform package from a registry on loopback, named through
// CODEX_NPM_REGISTRY: the unpack, the vendor directory chosen for this platform, and the version check run for real.
import { afterEach, expect, test, vi } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { create } from "tar";
import { launch } from "../../../../src/harnesses/codex/launch/launch.ts";
import { locate } from "../../../../src/harnesses/codex/session/locate.ts";
import { onPath } from "../../../e2e/helpers/binary.ts";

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

async function withDir<T>(run: (dir: string) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "verbatim-codex-launch-"));
  try {
    return await run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// withRegistry stubs the registry variable for its test; the file restores the environment after each.
afterEach(() => {
  vi.unstubAllEnvs();
});

test("env writes the config.toml a private CODEX_HOME reads, with the keys this version accepts, and names both homes", async () => {
  await withDir(async (home) => {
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
});

test("binary reads the version of the codex on PATH; none when PATH has no codex; a refusal when it prints no version", async () => {
  await withDir(async (dir) => {
    const path = fakeCodex(dir);

    expect(await onPath(dir, () => launch.binary())).toEqual({ path, version: "9.9.9" });
    expect(await onPath(join(dir, "empty"), () => launch.binary())).toBeUndefined();

    fakeCodex(dir, 0, "something else");
    await expect(onPath(dir, () => launch.binary())).rejects.toThrow(
      "printed something else, not a version",
    );
  });
});

test("binary reports a codex whose --version exits non-zero, rather than saying there is none", async () => {
  await withDir(async (dir) => {
    const path = join(dir, "codex");
    writeFileSync(path, "#!/bin/sh\necho 'broken install' >&2\nexit 3\n");
    chmodSync(path, 0o755);

    await expect(onPath(dir, () => launch.binary())).rejects.toThrow(
      `${path} --version exited 3: broken install`,
    );
  });
});

test("resume refuses a home whose sessions path cannot be read, rather than seeding over it", async () => {
  await withDir(async (dir) => {
    const home = join(dir, "home");
    const binary = { path: fakeCodex(dir), version: "9.9.9" };
    await launch.seed(home);
    writeFileSync(join(home, "sessions"), "not a directory");

    await expect(
      launch.resume({ home, osHome: dir, workspace: dir, sessionId: SESSION, text: "x", binary }),
    ).rejects.toThrow("ENOTDIR");
    expect(existsSync(join(home, "args.txt"))).toBe(false);
  });
});

test("resume runs the given binary in the workspace: the headless flags, then resume and the id, the text last", async () => {
  await withDir(async (dir) => {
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
});

test("resume on a home without the thread seeds one session_meta line under the id, with no base instructions", async () => {
  await withDir(async (dir) => {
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
});

test("compact is one more resumed turn, and a non-zero exit surfaces with the binary's stderr", async () => {
  await withDir(async (dir) => {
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
});

// A platform package as the registry serves it: package/vendor/<triple>/bin/codex per listed triple, each a
// stand-in printing the version given for it.
async function packageTarball(
  dir: string,
  versions: Readonly<Record<string, string>>,
): Promise<Blob> {
  const root = join(dir, "tarball");
  for (const [triple, version] of Object.entries(versions)) {
    const bin = join(root, "package", "vendor", triple, "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "codex"), `#!/bin/sh\necho "codex-cli ${version}"\n`);
    chmodSync(join(bin, "codex"), 0o755);
  }

  const file = join(dir, "package.tgz");
  await create({ gzip: true, file, cwd: root }, ["package"]);

  return new Blob([readFileSync(file)]);
}

// A registry on loopback serving one tarball at the platform package's path and the launcher package's `latest`
// tag at the scoped route, named to the launcher through CODEX_NPM_REGISTRY for the call.
async function withRegistry<T>(
  tarball: Blob,
  run: (requested: string[]) => Promise<T>,
): Promise<T> {
  const requested: string[] = [];
  using server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const { pathname } = new URL(request.url);
      requested.push(pathname);
      if (pathname === "/@openai%2Fcodex/latest") return Response.json({ version: FETCHED });

      return pathname === `/@openai/codex/-/codex-${FETCHED}-${PLATFORM}.tgz`
        ? new Response(tarball)
        : new Response("not found", { status: 404 });
    },
  });
  vi.stubEnv("CODEX_NPM_REGISTRY", server.url.origin);

  return await run(requested);
}

test("latest is the launcher package's tag at the registry CODEX_NPM_REGISTRY names; fetch unpacks the platform package served at that version, picks this platform's vendor directory, and links the executable at the folder's top for binary", async () => {
  const triple = TRIPLES[PLATFORM];
  if (triple === undefined) throw new Error(`no triple is known for ${PLATFORM}`);

  const decoy = Object.entries(TRIPLES).find(([key]) => key !== PLATFORM)?.[1] ?? "";
  await withDir(async (dir) => {
    const tarball = await packageTarball(dir, { [triple]: FETCHED, [decoy]: "0.0.0" });
    await withRegistry(tarball, async (requested) => {
      const into = join(dir, "into");
      const version = await launch.latest();
      const binary = await launch.fetch(version, into);

      expect(version).toBe(FETCHED);
      expect(binary).toEqual({
        path: join(into, "package", "vendor", triple, "bin", "codex"),
        version: FETCHED,
      });
      expect(requested).toEqual([
        "/@openai%2Fcodex/latest",
        `/@openai/codex/-/codex-${FETCHED}-${PLATFORM}.tgz`,
      ]);
      // The link at the folder's top is relative, so the folder can be copied or moved whole; with the folder
      // first on PATH, `binary` finds the fetched executable through it.
      expect(readlinkSync(join(into, "codex"))).toBe(relative(into, binary.path));
      expect(await onPath(into, () => launch.binary())).toEqual({
        path: join(into, "codex"),
        version: FETCHED,
      });
    });
  });
});

test("fetch refuses a package whose binary reports another version than the one fetched, one without this platform's directory, and a registry without the package", async () => {
  const triple = TRIPLES[PLATFORM] ?? "";
  const decoy = Object.entries(TRIPLES).find(([key]) => key !== PLATFORM)?.[1] ?? "";
  await withDir(async (dir) => {
    const other = await packageTarball(join(dir, "other"), { [triple]: "1.2.3" });
    await withRegistry(other, () =>
      expect(launch.fetch(FETCHED, join(dir, "a"))).rejects.toThrow(
        `reports codex-cli 1.2.3, not the ${FETCHED} that was fetched`,
      ),
    );

    const elsewhere = await packageTarball(join(dir, "elsewhere"), { [decoy]: FETCHED });
    await withRegistry(elsewhere, () =>
      expect(launch.fetch(FETCHED, join(dir, "b"))).rejects.toThrow(`holds no ${triple} directory`),
    );

    await withRegistry(other, () =>
      expect(launch.fetch("8.8.8", join(dir, "c"))).rejects.toThrow(": 404"),
    );
  });
});
