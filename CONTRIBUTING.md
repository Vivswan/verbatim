# Contributing

How to work in this repository: the setup, the checks and their three tiers, the commit convention, and how a harness is added. What verbatim does is the [README](README.md); what each harness still cannot reproduce is [GAPS.md](GAPS.md).

## Setup and checks

```bash
bun run bootstrap   # the locked dependencies, and the pre-commit hook through core.hooksPath
bun scripts/fetch_atif_conformance.ts   # the ATIF conformance suite the tests read, fetched once into .cache/
bun run check       # lint, typecheck, unit tests, build, knip: what CI runs on every push, there as jobs side by side
```

Bun develops the code and Node 24 runs it: code under `src/` uses `node:` APIs only (biome refuses a `bun` import there, and `tsconfig.node-floor.json` typechecks it against Node's types alone), while scripts and tests may use bun.

The CLI is a caller of the library: biome refuses an import under `src/cli/` of anything but node's builtins, `src/api/index.ts`, the shared modules at the root of `src/`, and `src/cli/` itself (`biome.local.jsonc`, each form planted in `tests/lint/cli_imports.test.ts`); `src/api/index.ts` is the surface the package exports.

| Tier       | Runs                                                                                                                                                                            | What                                                                                                                                                                                                                                                                                                  |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| static     | the pre-commit hook, `.githooks/pre-commit`, and the `static` job of `.github/workflows/checks.yml`                                                                             | biome, tsc, knip; it checks and fails, and never writes                                                                                                                                                                                                                                               |
| unit       | CI on every push and pull request, `.github/workflows/checks.yml`, one `unit` job per group                                                                                     | `bun run test`: every test under `tests/` except `tests/e2e/`, in CI as groups, `--group core` and one per harness; no real harness, no model key                                                                                                                                                     |
| end to end | the release gate on the release PR and on a dispatch, `.github/workflows/release-gate.yml`, and the nightly, `nightly.yml`, which also runs it at `latest`, one job per harness | `bun run test:e2e`: every harness `tests/e2e/pins.json` names, at the version it pins, through `prefetch` inside a fence, the `to` and `from` round trips, `request` derived, `--live`, and `--check`, and its rows in GAPS.md; the real binary, and a model key only in the nightly's provider check |

`checks.yml` has a third job, `build`: the bundle, then each built program once under Node 24.

`bun run test` goes through `scripts/run_tests.ts`, which points `HOME`, the temp directory (`TMPDIR`, `TMP`, `TEMP`), and the XDG directories at a scratch directory named `verbatim-test-home-<pid>-*` under the system temp directory and removes it after the run; a bare `bun test` refuses to start. A run killed outright leaves its directory behind, and the next launcher start removes every one whose pid is gone, never a live run's.

The launcher's reserved first argument is `--e2e` (what `bun run test:e2e` passes), which selects `bunfig.e2e.toml`, or `--group <name>` (also `--group=<name>`), which runs one group of the unit tier: a harness's name runs the files under `tests/harnesses/<name>/`, and `core` runs every other file, the example's included. The names are `core` and the registry's harnesses; any other is refused with the list.

A group's files reach `bun test` as a list, so an empty group fails and a filter beside it is refused. The unit matrix in `checks.yml` names the same groups, and `tests/run_tests.test.ts` pins the two lists to each other and every unit test file to exactly one group.

Everything after the reserved argument goes to `bun test` unchanged: one file is `bun run test ./tests/cli/main.test.ts`, one test is `bun run test -t "<name pattern>"`, and `bun run test --group core --parallel` runs core's files across worker processes.

## Commits

Subjects are [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/): `feat:` and `fix:` release, and so does a breaking change marked with `!` after the type or with a `BREAKING CHANGE:` footer, whatever its type; the other types do not. The body is plain prose, one line per paragraph, never hard-wrapped.

## Adding a harness

A harness is one folder under `src/harnesses/`, its mirror under `tests/harnesses/`, and one line in the registry. The core knows no harness by name. `src/harnesses/example/` is the template: a complete plug-in whose binary is a script in the package, which the unit tests run in place of a real harness.

```text
src/harnesses/<name>/
|-- harness.ts    the plug-in assembled from the names below, `export const harness: Harness`
|-- launch.ts     binary, fetch, seed, env, resume, compact
|-- session/      locate.ts, read.ts, write.ts, exemplars.ts
|-- probe.ts      the probe suites, with this harness's own tool names and the files each lays
|-- request.ts    the live probe request cloned, with what varies by trajectory recomputed by rule
`-- records.ts    the constants and record shapes of this harness's session files
tests/harnesses/<name>/   the mirror
```

The example also has `script.ts`, its binary; a real harness has none.

1. Copy `src/harnesses/example/` to `src/harnesses/<name>/`, and `tests/harnesses/example/` to `tests/harnesses/<name>/`. Fill the six names and their tests; a name is a file, or a folder of that name when the concept grows, and the layout test checks that every folder under `src/` has its mirror.
2. Add one import and one entry to `src/harnesses/registry.ts`: `import { harness as <name> } from "./<name>/harness.ts"`. A guard test fails on the harness's name anywhere under `src/` outside its own folder and the registry, prose included.
3. Add its section to GAPS.md with the four lists, and its row to the README's harness table.
4. `bun run check`. Add the harness's name to the unit matrix in `.github/workflows/checks.yml`, so its tests run as their own job (`tests/run_tests.test.ts` fails until the matrix and the launcher's groups agree). Pin its version in `tests/e2e/pins.json`, and the end-to-end tier in the checks table above runs it there, as its own job.
