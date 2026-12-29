// What drifts silently: a dependency bump, or a new import reaching a package the bundle did not inline before, while
// THIRD_PARTY_NOTICES.md keeps yesterday's list. The file is pinned to a fresh generation from the installed packages
// and package.json's runtime dependencies to the bundle's own input list. The generator then runs over a planted
// tree under a directory merely named like node_modules, so a scoped name, a package nested under another's
// node_modules, a module under a folder whose name ends in node_modules, a lower-case license file, a NOTICE, a
// directory named LICENSE, a `SEE LICENSE IN` file, a text holding a fence and opening on a blank line of spaces, and
// a package with no license file each come out in the shape the file carries, and a manifest naming its license in
// any form but a string is refused by path.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import manifest from "../../package.json" with { type: "json" };
import { BUNDLES } from "../../scripts/bundle_entries.ts";
import { BEGIN, bundledPackages, END, withNotices } from "../../scripts/third_party_notices.ts";

const NOTICES = join(resolve(import.meta.dir, "..", ".."), "THIRD_PARTY_NOTICES.md");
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

// The tree under a directory whose name ends in node_modules, so an input path's own segments cannot pass for one.
function planted(
  scratch: string,
  entry: string,
): [root: string, Parameters<typeof bundledPackages>[0]] {
  const root = join(scratch, "my_node_modules");
  for (const [path, content] of Object.entries(PLANTED)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }

  return [root, [{ entrypoints: [join(root, "src", entry)], files: {}, banner: undefined }]];
}

test("THIRD_PARTY_NOTICES.md is what `bun run notices` writes from the installed packages, and lists every runtime dependency", async () => {
  const packages = await bundledPackages(BUNDLES);
  const document = readFileSync(NOTICES, "utf8");
  const listed = new Set(packages.map((pkg) => pkg.name));

  expect(withNotices(document, packages)).toBe(document);
  expect(Object.keys(manifest.dependencies).filter((name) => !listed.has(name))).toEqual([]);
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
