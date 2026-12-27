# Contributing

How to work in this repository: the setup, the checks and their three tiers, the commit convention, and how a harness is added. What verbatim does is the [README](README.md); what each harness still cannot reproduce is [GAPS.md](GAPS.md).

## Setup and checks

```bash
bun run bootstrap   # the locked dependencies, and the pre-commit hook through core.hooksPath
bun scripts/fetch_atif_conformance.ts   # the ATIF conformance suite the tests read, fetched once into .cache/
bun run check       # lint, typecheck, unit tests, build, knip: what CI runs on every push
```

Bun develops the code and Node 24 runs it: code under `src/` uses `node:` APIs only (biome refuses a `bun` import there, and `tsconfig.node-floor.json` typechecks it against Node's types alone), while scripts and tests may use bun.

| Tier       | Runs                                                                                                                                  | What                                                                                                         |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| static     | the pre-commit hook, `.githooks/pre-commit`                                                                                           | biome, tsc, knip; it checks and fails, and never writes                                                      |
| unit       | CI on every push and pull request, `.github/workflows/checks.yml`                                                                     | `bun run test`: every test under `tests/` except `tests/e2e/`; no real harness, no model key                 |
| end to end | the release gate and the nightly, `.github/workflows/release-gate.yml` and `nightly.yml`, once the end-to-end job lands with the core | `bun run test:e2e`: the real harnesses at their pinned versions, once the end-to-end job lands with the core |

`bun run test` goes through `scripts/run_tests.ts`, which points `HOME` and the XDG directories at a scratch directory and removes it after the run; a bare `bun test` refuses to start.

The launcher's one reserved first argument is `--e2e` (what `bun run test:e2e` passes), which selects `bunfig.e2e.toml`. Everything after it goes to `bun test` unchanged, so one file is `bun run test ./tests/cli/main.test.ts` and one test is `bun run test -t "<name pattern>"`.

## Commits

Subjects are [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/): `feat:` and `fix:` release, and so does a breaking change marked with `!` after the type or with a `BREAKING CHANGE:` footer, whatever its type; the other types do not. The body is plain prose, one line per paragraph, never hard-wrapped.

## Adding a harness

A harness is one folder under `src/harnesses/`, its mirror under `tests/harnesses/`, and one line in the registry. The core knows no harness by name. The example harness, the registry, and pins.json land with the core; until then these paths do not exist.

```text
src/harnesses/<name>/
|-- launch      binary, fetch, seed, env, resume, compact
|-- session/    locate, read, write
|-- probe       the probe steps, with this harness's own tool names
|-- request     the live probe request cloned, with what varies by trajectory recomputed by rule
`-- records     the record shapes of this harness's session files
tests/harnesses/<name>/   the mirror
```

1. Copy `src/harnesses/example/` to `src/harnesses/<name>/`, and `tests/harnesses/example/` to `tests/harnesses/<name>/`. Fill the five names and their tests; a name is a file, or a folder of that name when the concept grows, and the layout test checks the names.
2. Add one line to `src/harnesses/registry.ts`. A grep test fails on the harness's name anywhere outside its own folder and the registry.
3. Add its row to the README's harness table, its section to GAPS.md with the four lists, and its pinned version to `tests/e2e/pins.json`. A cross-file test fails when a registry entry lacks any of the three.
4. `bun run check`, then `bun run test:e2e` with the harness installed.
