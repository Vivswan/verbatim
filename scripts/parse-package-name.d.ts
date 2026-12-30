// parse-package-name ships its declarations at dist/index.d.ts, which its exports map names under no `types`
// condition, so the bundler resolution finds none at the import; this declares the one function it exports, in the
// shape the shipped file gives. At run time the import is the package itself.
declare module "parse-package-name" {
  /** `input` split into the package `name`, its `version` (`latest` when none is spelled), and the `path` under the package (empty when none). */
  export function parse(input: string): { name: string; version: string; path: string };
}
