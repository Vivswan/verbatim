// Read at run time from the package.json above this module, which npm ships beside dist/ as it sits above src/, so
// `verbatim --version` announces whatever version release-please wrote and the npm-build hook checks it. The root
// is found by walking up, since this module sits three levels under the checkout's package.json and one under the
// bundle's.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { packageDirectorySync } from "package-directory";

const HERE = dirname(fileURLToPath(import.meta.url));

const manifest: { readonly version: string } = JSON.parse(
  readFileSync(join(packageDirectorySync({ cwd: HERE }) ?? HERE, "package.json"), "utf8"),
);

/** The package version as package.json declares it: `0.0.0` on an unreleased checkout. */
export const VERSION: string = manifest.version;
