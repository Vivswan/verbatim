// The notices of the packages the bundles inline. npm ships dist/ with every runtime dependency's code inside it, so
// THIRD_PARTY_NOTICES.md carries each one's name, version, license identifier, and the license files its installed
// package holds, in the one region between the markers below; the hand-written notices around the region are never
// touched. The set is the bundler's own word: the entries scripts/build.ts writes, bundled in memory with the metafile
// on, and each input under a node_modules/ mapped to its package, so a transitive package is listed like a direct
// one, and one the bundler resolved and then shook out is listed too, since a notice too many costs nothing. The
// spliced document goes through the repository's biome, so the region reads as `biome ci` wants it, the table's
// padding included. tests/scripts/build/third_party_notices.test.ts fails when the region is stale.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "parse-package-name";
import { isJsonObject } from "../src/shared/json.ts";
import { biomeFormatted } from "./biome.ts";
import { BUNDLE_TARGET, type Bundle, bundles, REPO_ROOT } from "./bundle_entries.ts";
import { fenced } from "./markdown.ts";

const NOTICES_NAME = "THIRD_PARTY_NOTICES.md";
const NOTICES = join(REPO_ROOT, NOTICES_NAME);
const MODULES = "/node_modules/";
const REGISTRY = "https://www.npmjs.com/package";
// A license, copying, or notice file at a package's root, in any case and with any suffix: LICENSE, license.md,
// LICENCE, LICENSE-MIT, COPYING, NOTICE.txt.
const LICENSE_FILE = /^(licen[cs]e|copying|notice)(?![a-z0-9])/i;
// npm's form for a license held in a file of the package's own naming, the file at the package root.
const NAMED_LICENSE = /^SEE LICENSE IN (.+)$/;
// A notice a package keeps below its root, by package name: pako's manifest names MIT AND Zlib, and the Zlib
// notice, whose third condition keeps it in every source distribution, stands in lib/zlib/README, the folder the
// git worker inlines; a root license file names one license alone.
const NOTICES_BELOW_ROOT: Readonly<Record<string, readonly string[]>> = {
  pako: ["lib/zlib/README"],
};

/** Opens the generated region; the fleet's file-size check masks what stands between it and END. */
export const BEGIN =
  "<!-- BEGIN GENERATED: scripts/third_party_notices.ts writes this region from the installed packages, and `bun run notices` rewrites it -->";

/** Closes the generated region. */
export const END = "<!-- END GENERATED -->";

/** A file reproduced in the notices: its path under the package root and its text as the file holds it. */
export interface LicenseFile {
  readonly name: string;
  readonly text: string;
}

/** One package a bundle inlines: its manifest's name, version, and license identifier, and its license files in name order. */
export interface BundledPackage {
  readonly name: string;
  readonly version: string;
  readonly license: string;
  readonly files: readonly LicenseFile[];
}

function compare(a: string, b: string): number {
  if (a === b) return 0;

  return a < b ? -1 : 1;
}

// The package an input belongs to, named by what follows its last /node_modules/ segment; undefined for the
// repository's own source. The slashes keep a directory merely named like node_modules out.
function packageRoot(input: string): string | undefined {
  const at = input.lastIndexOf(MODULES);
  if (at === -1) return undefined;

  const start = at + MODULES.length;

  return input.slice(0, start) + parse(input.slice(start)).name;
}

// The manifest at the boundary: the name, the version, and the license identifier, each a string, or the package is
// refused by path, since no notice can be written for it. The files are the license files at the root, the one a
// `SEE LICENSE IN` identifier names, and the notices the package keeps below its root.
function readPackage(root: string): BundledPackage {
  const path = join(root, "package.json");
  const manifest: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (!isJsonObject(manifest)) throw new Error(`${path} does not hold an object`);

  const { name, version, license } = manifest;
  if (typeof name !== "string" || typeof version !== "string" || typeof license !== "string") {
    const held = JSON.stringify({ name, version, license });
    throw new Error(
      `${path} must name the package, its version, and its license as strings; it holds ${held}`,
    );
  }

  const named = NAMED_LICENSE.exec(license)?.[1];
  const atRoot = readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isFile() && (LICENSE_FILE.test(entry.name) || entry.name === named))
    .map((entry) => entry.name)
    .sort(compare);
  const files = [...atRoot, ...(NOTICES_BELOW_ROOT[name] ?? [])].map((file) => ({
    name: file,
    text: readFileSync(join(root, file), "utf8"),
  }));

  return { name, version, license, files };
}

/** The packages `bundles` inline, read from their installed directories, in name then version order. */
export async function bundledPackages(bundles: readonly Bundle[]): Promise<BundledPackage[]> {
  const result = await Bun.build({
    ...BUNDLE_TARGET,
    entrypoints: bundles.flatMap((bundle) => bundle.entrypoints),
    files: Object.fromEntries(bundles.flatMap((bundle) => Object.entries(bundle.files))),
    metafile: true,
    absPaths: ["metafile"],
    throw: false,
  });
  if (!result.success || result.metafile === undefined) {
    throw new Error(`bundling failed:\n${result.logs.map((log) => Bun.inspect(log)).join("\n")}`);
  }

  const roots = new Set<string>();
  for (const input of Object.keys(result.metafile.inputs)) {
    const root = packageRoot(input);
    if (root !== undefined) roots.add(root);
  }

  return [...roots]
    .map(readPackage)
    .sort((a, b) => compare(a.name, b.name) || compare(a.version, b.version));
}

// A license file's text as its block shows it: CRLF read as LF and the blank lines before it dropped, the first
// line's own indentation kept; the fence drops the blank lines after it.
function licenseText(text: string): string {
  return text.replace(/\r\n/g, "\n").replace(/^(?:[ \t]*\n)+/, "");
}

// A package with no license file at its root gets the identifier its manifest names and the registry page the
// package is published at, where its license is shown.
function section(pkg: BundledPackage): string {
  const heading = `### ${pkg.name} ${pkg.version}`;
  if (pkg.files.length === 0) {
    const published = `${REGISTRY}/${pkg.name}/v/${pkg.version}`;
    return `${heading}\n\nThe package ships no license file; its \`package.json\` names the license ${pkg.license}, and the package is published at ${published}.`;
  }

  const files = pkg.files.map((file) => `\`${file.name}\`:\n\n${fenced(licenseText(file.text))}`);

  return [heading, ...files].join("\n\n");
}

function region(packages: readonly BundledPackage[]): string {
  const rows = packages.map((pkg) => `| \`${pkg.name}\` | ${pkg.version} | ${pkg.license} |`);
  const table = ["| Package | Version | License |", "| --- | --- | --- |", ...rows].join("\n");

  return [BEGIN, table, ...packages.map(section), END].join("\n\n");
}

/** `document` with the region between the markers replaced by the notices of `packages` and formatted by biome; a document without both markers is refused. */
export function withNotices(document: string, packages: readonly BundledPackage[]): string {
  const begin = document.indexOf(BEGIN);
  const end = document.indexOf(END, begin + BEGIN.length);
  if (begin === -1 || end === -1) {
    throw new Error(`the document has no region opened by ${BEGIN} and closed by ${END}`);
  }

  return biomeFormatted(
    NOTICES_NAME,
    document.slice(0, begin) + region(packages) + document.slice(end + END.length),
  );
}

if (import.meta.main) {
  const packages = await bundledPackages(await bundles());
  const before = readFileSync(NOTICES, "utf8");
  const after = withNotices(before, packages);
  if (after !== before) writeFileSync(NOTICES, after);

  const verdict = after === before ? "unchanged" : "rewritten";
  process.stdout.write(`${packages.length} bundled packages, ${NOTICES_NAME} ${verdict}\n`);
}
