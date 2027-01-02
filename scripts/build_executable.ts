// Builds this host's single executable, what each release leg attaches: Node 24 with the package inside it. The
// programs are bundled as `bun run build` writes them and laid under package/ with the manifest above them (the
// assets, which the executable lays out under the cache on first run, src/executable/layout.ts); the main is
// src/executable/main.ts in CommonJS with the assets' digest stamped in; node writes the blob from both, and
// postject injects it into a copy of the node on PATH under the fuse node looks for. That node is the runtime inside
// the executable, so it must be the engines floor's major and no earlier than the floor (package.json's engines.node).
// A macOS binary loses its signature before the injection and gets an ad hoc one after; a Windows one keeps none.
// Usage: bun scripts/build_executable.ts <outdir>, absent or empty; the executable's path is printed on stdout.
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { inject } from "postject";
import { coerce, satisfies } from "semver";
import manifest from "../package.json" with { type: "json" };
import {
  type Assets,
  MANIFEST_ASSET,
  NOTICES_ASSET,
  PROGRAMS_DIR,
} from "../src/executable/layout.ts";
import { runCollected } from "../src/sandbox/process/util.ts";
import { EXECUTABLE_MODE, freshDirectory } from "../src/shared/fs.ts";
import { bundle, dependencyDrift, externalImports } from "./build.ts";
import { bundles, executableBundle, PROGRAMS, REPO_ROOT } from "./bundle_entries.ts";

// The fuse and the resource node's single-executable loader reads, and the Mach-O segment it expects the resource in.
const FUSE = "NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2";
const RESOURCE = "NODE_SEA_BLOB";
const MACHO_SEGMENT = "NODE_SEA";
const ENGINES_NODE = manifest.engines.node;
const FLOOR_MAJOR = coerce(ENGINES_NODE)?.major;
const PACKAGE_DIR = "package";
const MAIN_DIR = "main";
const BLOB = "verbatim.blob";
const CONFIG = "sea-config.json";
const PRODUCT = "verbatim";
// What a CommonJS main cannot hold: an `import.meta` a bundled import carries, which Bun's CommonJS output leaves in place.
const FORBIDDEN_IN_MAIN = "import.meta";
/** The target triple of each release platform, keyed `<platform>/<arch>` as node reports them. */
export const TRIPLES: Readonly<Record<string, string>> = {
  "linux/x64": "x86_64-unknown-linux-gnu",
  "linux/arm64": "aarch64-unknown-linux-gnu",
  "darwin/x64": "x86_64-apple-darwin",
  "darwin/arm64": "aarch64-apple-darwin",
  "win32/x64": "x86_64-pc-windows-msvc",
};

/** The node on PATH as it reports itself: its version, the platform and architecture it runs on, and its binary. */
interface HostNode {
  readonly version: string;
  readonly platform: string;
  readonly arch: string;
  readonly execPath: string;
}

function fail(line: string): never {
  process.stderr.write(`build_executable: ${line}\n`);
  process.exit(1);
}

/**
 * Why the node on PATH, at `version`, cannot be the executable's runtime, or undefined when it can: the runtime is
 * the engines floor's major and no release of it before the floor itself, where `fs.mkdtempDisposableSync`, which
 * the first lay-out runs, arrived (24.4); an executable built on an earlier 24 crashes at its first start.
 */
export function hostNodeRefusal(version: string): string | undefined {
  if (coerce(version)?.major === FLOOR_MAJOR && satisfies(version, ENGINES_NODE)) return undefined;

  return `the node on PATH is ${version}; the executable carries it, so it must be Node ${FLOOR_MAJOR} within engines.node ${ENGINES_NODE}`;
}

/** The release asset's name for `platform` and `arch`, `verbatim-<target triple>` with `.exe` on Windows, or none for a pair no release carries. */
export function executableName(platform: string, arch: string): string | undefined {
  const triple = TRIPLES[`${platform}/${arch}`];
  if (triple === undefined) return undefined;

  return platform === "win32" ? `${PRODUCT}-${triple}.exe` : `${PRODUCT}-${triple}`;
}

// A step's command run to completion; a non-zero exit ends the build with the step's stderr.
async function step(argv: readonly string[]): Promise<string> {
  const result = await runCollected(argv, { cwd: REPO_ROOT, env: process.env });
  if (result.code !== 0) fail(`${argv.join(" ")} exited ${result.code}: ${result.stderr.trim()}`);

  return result.stdout;
}

async function hostNode(): Promise<HostNode> {
  const fields =
    "{version: process.versions.node, platform: process.platform, arch: process.arch, execPath: process.execPath}";
  const reported = await step(["node", "-p", `JSON.stringify(${fields})`]);

  return JSON.parse(reported) as HostNode;
}

/** The digest naming a set of assets: each key, its byte count and its bytes, in key order, hashed once. */
export function assetsDigest(assets: Assets): string {
  const hash = createHash("sha256");
  for (const [key, bytes] of [...assets].sort(([a], [b]) => a.localeCompare(b))) {
    hash.update(`${key}\n${bytes.byteLength}\n`);
    hash.update(bytes);
  }

  return hash.digest("hex");
}

// The assets under `out`: the programs bundled under package/dist/, with the manifest and the notices above them
// as npm ships them, each by the path the lay-out writes it at. The programs leave nothing to run time, whatever
// package.json declares: the laid-out copy has no node_modules to reach.
async function writeAssets(out: string): Promise<ReadonlyMap<string, string>> {
  const root = join(out, PACKAGE_DIR);
  const dist = join(root, PROGRAMS_DIR);
  const [programs] = await bundles();
  if (programs === undefined) fail("the bundle list names no programs");
  const outputs = await bundle(dist, programs);
  const drift = dependencyDrift([], { bundles: await externalImports(outputs), declarations: [] });
  if (drift.length > 0) fail(drift.join("\n"));
  const declared = { name: manifest.name, version: manifest.version, type: "module" };
  writeFileSync(join(root, MANIFEST_ASSET), `${JSON.stringify(declared)}\n`);
  copyFileSync(join(REPO_ROOT, NOTICES_ASSET), join(root, NOTICES_ASSET));

  return new Map([
    [MANIFEST_ASSET, join(root, MANIFEST_ASSET)],
    [NOTICES_ASSET, join(root, NOTICES_ASSET)],
    ...PROGRAMS.map((name): [string, string] => [
      `${PROGRAMS_DIR}/${name}.js`,
      join(dist, `${name}.js`),
    ]),
  ]);
}

if (import.meta.main) {
  const named = process.argv[2];
  if (named === undefined) fail("usage: bun scripts/build_executable.ts <outdir>");
  const out = await freshDirectory(
    resolve(named),
    "build the executable into an absent or empty directory",
  );
  const node = await hostNode();
  const refusal = hostNodeRefusal(node.version);
  if (refusal !== undefined) fail(refusal);
  const name = executableName(node.platform, node.arch);
  if (name === undefined) fail(`no release executable for ${node.platform}/${node.arch}`);

  const assets = await writeAssets(out);
  const digest = assetsDigest(
    new Map([...assets].map(([key, path]) => [key, new Uint8Array(readFileSync(path))])),
  );
  const [main] = await bundle(join(out, MAIN_DIR), executableBundle(digest, [...assets.keys()]));
  if (main === undefined) fail("the main's bundle wrote nothing");
  if (readFileSync(main, "utf8").includes(FORBIDDEN_IN_MAIN)) {
    fail(
      `${main} holds ${FORBIDDEN_IN_MAIN}, which a CommonJS main cannot: an import's bundle carries it`,
    );
  }
  const config = {
    main,
    output: join(out, BLOB),
    disableExperimentalSEAWarning: true,
    useSnapshot: false,
    useCodeCache: false,
    assets: Object.fromEntries(assets),
  };
  writeFileSync(join(out, CONFIG), `${JSON.stringify(config, null, 2)}\n`);
  await step(["node", "--experimental-sea-config", join(out, CONFIG)]);

  const file = join(out, name);
  copyFileSync(node.execPath, file);
  chmodSync(file, EXECUTABLE_MODE);
  if (node.platform === "darwin") await step(["codesign", "--remove-signature", file]);
  await inject(file, RESOURCE, readFileSync(join(out, BLOB)), {
    sentinelFuse: FUSE,
    ...(node.platform === "darwin" ? { machoSegmentName: MACHO_SEGMENT } : {}),
  });
  if (node.platform === "darwin") await step(["codesign", "--sign", "-", file]);
  process.stdout.write(`${file}\n`);
}
