// What drifts silently: a dependency bump, or a new import reaching a package the bundle did not inline before, while
// THIRD_PARTY_NOTICES.md keeps yesterday's list. The file is pinned to a fresh generation from the installed packages.
// The generator then runs over a planted tree under a directory merely named like node_modules, so a scoped name, a
// package nested under another's node_modules, a module under a folder whose name ends in node_modules, a lower-case
// license file, a NOTICE, a directory named LICENSE, a `SEE LICENSE IN` file, a text holding a fence and opening on a
// blank line of spaces, and a package with no license file each come out in the shape the file carries, and a
// manifest naming its license in any form but a string is refused by path.
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempDisposableSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { bundles } from "../../../scripts/bundle_entries.ts";
import { BEGIN, bundledPackages, END, withNotices } from "../../../scripts/third_party_notices.ts";
import { STORE_CAP } from "../../helpers/host/constants.ts";
import { layUnder } from "../../helpers/host/fs.ts";

setDefaultTimeout(STORE_CAP);

const NOTICES = join(resolve(import.meta.dir, "..", "..", ".."), "THIRD_PARTY_NOTICES.md");
const PLANTED: Readonly<Record<string, string>> = {
  "src/entry.ts": 'import "plain";\nimport "@scope/scoped";\nimport "bare";\nimport "terms";\n',
  "src/object.ts": 'import "object-license";\n',
  "node_modules/plain/package.json": '{ "name": "plain", "version": "1.2.3", "license": "MIT" }',
  "node_modules/plain/index.js": 'import "./lib/not_node_modules/helper.js";\n',
  "node_modules/plain/lib/not_node_modules/helper.js": 'import "deep";\n',
  "node_modules/plain/LICENSE": "MIT License\n\nCopyright (c) Example Author\n",
  "node_modules/plain/node_modules/deep/package.json":
    '{ "name": "deep", "version": "0.1.0", "license": "ISC" }',
  "node_modules/plain/node_modules/deep/index.js": "export const deep = 1;\n",
  "node_modules/plain/node_modules/deep/license":
    "  \r\nISC License\r\n\r\nwith ``` inside\r\n\r\n\r\n",
  "node_modules/@scope/scoped/package.json":
    '{ "name": "@scope/scoped", "version": "2.0.0", "license": "Apache-2.0" }',
  "node_modules/@scope/scoped/index.js": "export const scoped = 2;\n",
  "node_modules/@scope/scoped/LICENSE.txt": "\n   Apache License\n",
  "node_modules/@scope/scoped/NOTICE": "Example product\nCopyright Example Org\n",
  "node_modules/bare/package.json":
    '{ "name": "bare", "version": "3.0.0", "license": "BSD-2-Clause" }',
  "node_modules/bare/index.js": "export const bare = 3;\n",
  "node_modules/bare/LICENSE/placeholder": "",
  "node_modules/terms/package.json":
    '{ "name": "terms", "version": "4.0.0", "license": "SEE LICENSE IN TERMS.txt" }',
  "node_modules/terms/index.js": "export const terms = 4;\n",
  "node_modules/terms/TERMS.txt": "Terms of use\n",
  "node_modules/object-license/package.json":
    '{ "name": "object-license", "version": "1.0.0", "license": { "type": "MIT" } }',
  "node_modules/object-license/index.js": "",
};
const DOCUMENT = `# Third-party notices\n\nHand-written, kept.\n\n${BEGIN}\nstale\n${END}\n`;
// The OpenCode repository's license at the pinned tag, which its published packages name and do not ship.
const OPENCODE_LICENSE = [
  "MIT License",
  "",
  "Copyright (c) 2025 opencode",
  "",
  "Permission is hereby granted, free of charge, to any person obtaining a copy",
  'of this software and associated documentation files (the "Software"), to deal',
  "in the Software without restriction, including without limitation the rights",
  "to use, copy, modify, merge, publish, distribute, sublicense, and/or sell",
  "copies of the Software, and to permit persons to whom the Software is",
  "furnished to do so, subject to the following conditions:",
  "",
  "The above copyright notice and this permission notice shall be included in all",
  "copies or substantial portions of the Software.",
  "",
  'THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR',
  "IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,",
  "FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE",
  "AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER",
  "LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,",
  "OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE",
  "SOFTWARE.",
].join("\n");
const REGION = `${BEGIN}

| Package         | Version | License                  |
| --------------- | ------- | ------------------------ |
| \`@scope/scoped\` | 2.0.0   | Apache-2.0               |
| \`bare\`          | 3.0.0   | BSD-2-Clause             |
| \`deep\`          | 0.1.0   | ISC                      |
| \`plain\`         | 1.2.3   | MIT                      |
| \`terms\`         | 4.0.0   | SEE LICENSE IN TERMS.txt |

### @scope/scoped 2.0.0

\`LICENSE.txt\`:

\`\`\`text
   Apache License
\`\`\`

\`NOTICE\`:

\`\`\`text
Example product
Copyright Example Org
\`\`\`

### bare 3.0.0

The package ships no license file; its \`package.json\` names the license BSD-2-Clause, and the package is published at https://www.npmjs.com/package/bare/v/3.0.0.

### deep 0.1.0

\`license\`:

\`\`\`\`text
ISC License

with \`\`\` inside
\`\`\`\`

### plain 1.2.3

\`LICENSE\`:

\`\`\`text
MIT License

Copyright (c) Example Author
\`\`\`

### terms 4.0.0

\`TERMS.txt\`:

\`\`\`text
Terms of use
\`\`\`

${END}`;

// The packages the shipped bundles inline, read once for the two tests that read them: an in-memory build of every
// program and the library, which neither test changes.
let packages: Awaited<ReturnType<typeof bundledPackages>>;

// The tree under a directory whose name ends in node_modules, so an input path's own segments cannot pass for one.
function planted(
  scratch: string,
  entry: string,
): [root: string, Parameters<typeof bundledPackages>[0]] {
  const root = join(scratch, "my_node_modules");
  layUnder(root, PLANTED);

  return [
    root,
    [{ entrypoints: [join(root, "src", entry)], files: {}, banner: undefined, format: "esm" }],
  ];
}

beforeAll(async () => {
  packages = await bundledPackages(await bundles());
});

// The list holds every inlined package's license text; it goes with the file's last test, so nothing of this file's
// outlives it in the runner's process.
afterAll(() => {
  packages = [];
});

test("THIRD_PARTY_NOTICES.md is what `bun run notices` writes from the installed packages", () => {
  const document = readFileSync(NOTICES, "utf8");

  expect(withNotices(document, packages)).toBe(document);
});

// The OpenCode packages publish no license file, so the generated region can only point at the registry; the
// hand-written section outside the markers carries their MIT text, and this holds the two together: every inlined
// `@opencode/` package is still license-file-less, and the section carries the repository's license whole.
test("the inlined OpenCode packages, which ship no license file, have their MIT text in the hand-written section outside the generated region", () => {
  const document = readFileSync(NOTICES, "utf8");
  const begin = document.indexOf(BEGIN);
  const end = document.indexOf(END, begin + BEGIN.length);
  expect(begin).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(begin);

  const handWritten = document.slice(0, begin) + document.slice(end + END.length);
  const opencode = packages.filter((pkg) => pkg.name.startsWith("@opencode/"));
  expect(opencode.length).toBeGreaterThan(0);
  expect(opencode.map((pkg) => [pkg.name, pkg.license, pkg.files.length])).toEqual(
    opencode.map((pkg) => [pkg.name, "MIT", 0]),
  );
  expect(handWritten).toContain(
    "## OpenCode packages\n\nThe `@opencode/` packages the bundle inlines ship no license file",
  );
  expect(handWritten).toContain(`\`\`\`text\n${OPENCODE_LICENSE}\n\`\`\``);
});

test("the planted tree's packages come out in name order, nested and scoped ones included, each in the region's shape", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-notices-test-"));
  const [, bundles] = planted(scratch.path, "entry.ts");

  const packages = await bundledPackages(bundles);

  expect(withNotices(DOCUMENT, packages)).toBe(
    `# Third-party notices\n\nHand-written, kept.\n\n${REGION}\n`,
  );
});

test("a manifest naming its license in any form but a string is refused by path", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-notices-test-"));
  const [root, bundles] = planted(scratch.path, "object.ts");

  await expect(bundledPackages(bundles)).rejects.toThrow(
    `${join(root, "node_modules", "object-license", "package.json")} must name the package, its version, and its license as strings; it holds {"name":"object-license","version":"1.0.0","license":{"type":"MIT"}}`,
  );
});
