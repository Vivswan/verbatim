// The derive rules' identity: a digest of the sources a derived request follows, which every profile records as
// `rules_digest`, so an edited rule rebuilds a stored profile on first use or refuses it (build.ts, staleDigests).
// The sources are the plug-in's request/ (the derive), its session/ and store/ (the writer, whose rows the harness
// reads back into the request), its listings/ where it has one (what the opening lists from the placement's files),
// and the dialect renderers under src/request/, shared by every plug-in; launch/ shapes the live run alone and
// stays out. A checkout hashes the files beside this module. The bundle ships no
// sources, so scripts/bundle_entries.ts stamps the same digests into this module's place at build time, by the
// same functions over the same folders. The cases sit beside the probe digest's in tests/profile/build/build.test.ts.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isPresent, pathsUnder } from "../../../shared/fs.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = dirname(dirname(dirname(HERE)));
// The code and its schemas; a README beside them is no rule.
const RULE_EXTENSIONS = new Set([".ts", ".json"]);
const SHARED_RENDERERS = "request";

/**
 * The folders under `src` plug-in `name`'s derived request follows, as src/ spells them: its request/ and session/,
 * its store/ and listings/ where it has them, and the renderers under src/request/.
 */
export function rulesFolders(src: string, name: string): readonly string[] {
  const plugin = `harnesses/${name}`;
  const folders = [`${plugin}/request`, `${plugin}/session`];
  for (const own of ["store", "listings"]) {
    if (isPresent(join(src, plugin, own))) folders.push(`${plugin}/${own}`);
  }
  folders.push(SHARED_RENDERERS);

  return folders;
}

// The rule files under one folder, at any depth; a directory named like one is no file and is walked, not read.
function ruleFiles(root: string): string[] {
  return pathsUnder(root, (entry) => entry.isFile() && RULE_EXTENSIONS.has(extname(entry.name)));
}

/**
 * sha256 over the rule files of `folders` under `src`, at any depth, each by its path under src/, its byte count,
 * then its bytes, so an edited, added, renamed, or moved file moves it and where the tree sits on disk does not.
 *
 * @throws {Error} a folder is not there, by its path
 */
export function rulesDigestOver(src: string, folders: readonly string[]): string {
  const hash = createHash("sha256");
  for (const folder of folders) {
    const root = join(src, folder);
    for (const file of ruleFiles(root)) {
      const bytes = readFileSync(join(root, file));
      hash.update(`${folder}/${file}\n${bytes.length}\n`);
      hash.update(bytes);
    }
  }

  return `sha256:${hash.digest("hex")}`;
}

/** The digest of plug-in `name`'s derive rules as the sources beside this module stand; in the bundle, the build's stamp of the same. */
export function rulesDigest(name: string): string {
  return rulesDigestOver(SRC, rulesFolders(SRC, name));
}
