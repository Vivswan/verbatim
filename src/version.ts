// Read at run time from the package.json one level up, which npm ships beside dist/ as it sits beside src/, so
// `verbatim --version` announces whatever version release-please wrote and the npm-build hook checks it.
import { readFileSync } from "node:fs";

const manifest: { readonly version: string } = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
);

/** The package version as package.json declares it: `0.0.0` on an unreleased checkout. */
export const VERSION: string = manifest.version;
