# Contributing

How to work in this repository: the setup, the checks and their five tiers, the commit convention, and how a harness is added. What verbatim does is the [README](README.md); what each harness still cannot reproduce is [GAPS.md](GAPS.md).

## Setup and checks

```bash
bun run bootstrap   # the locked dependencies, and the pre-commit hook through core.hooksPath
bun run conformance   # the ATIF conformance suite the tests read, fetched once into .cache/
bun run check       # lint, typecheck, the lock's dedupe check, unit tests, build, knip: what CI runs on a pull request and a push to main, there as jobs side by side
```

The conformance cache under `.cache/` has two readers, `tests/atif/schema/conformance.test.ts` and `tests/harnesses/contract/walk/cross-harness.test.ts`, each importing `tests/helpers/atif/conformance.ts`, whose import fails naming the command when the cache is absent, so a fresh checkout or worktree runs `bun run conformance` once before either file.

Where registry.npmjs.org is unreachable, `BUN_CONFIG_REGISTRY` points `bun install` at a mirror and `VERBATIM_NPM_REGISTRY` points every npm-backed harness fetch at one, the release tier's included.

Bun develops the code and Node 24 runs it: code under `src/` uses `node:` APIs only (biome refuses a `bun` import there, and `tsconfig.node-floor.json` typechecks it against Node's types alone), while scripts and tests may use bun.

A temp directory the library makes comes from `src/shared/temp.ts` alone (`tests/shared/temp.test.ts` refuses another reader of `tmpdir()` under `src/`): it goes when disposed, and, on the main thread, when the process ends by SIGINT, SIGTERM, SIGHUP, or `process.exit` while it is live, the children registered as writing under it stopped first; one that cannot be removed is named on stderr and left, and SIGKILL, which no handler sees, leaves it behind.

A sandbox root and its runtime directory each carry an owner marker, the pid that opened it with its procfs start time, and the next sandbox open removes the roots and runtime directories whose owner is gone, naming each on stderr (`src/sandbox/process/home.ts`); one whose owner runs, and one without a marker, stay.

The unit tier measures that under bun and under the job's Node 24, through the sandbox's own spawn; what a fence does with its group's signal (bwrap's parent-death kill, the container client's stop) it does not.

Inside the fence, `TMPDIR`, `TMP`, `TEMP`, and bun's `BUN_TMPDIR` name a tmp directory under the sandbox's root, and a harness whose scratch or socket follows a variable of its own (Claude Code's `CLAUDE_CODE_TMPDIR`, OpenCode's `OPENCODE_PTY_SOCKET_DIR`) is pointed at that directory or at the sandbox's short runtime directory under `XDG_RUNTIME_DIR`, else `/tmp`; all of it goes with the sandbox.

The release tier lists the host's temp directory and the runtime parent's `vs-` entries before a build and after the last turn, and fails on an entry added. Under the container fence the sandbox's temp and runtime directories are bind-mounted from the host, so scratch under them lands on the host and scratch outside them stays in the container; a sandbox directory left behind is all that shows.

A binary lookup's `--version` run, on the host, gets `TMPDIR`, `TMP`, `TEMP`, and `BUN_TMPDIR` at a temp root of its own under the caller's temp directory, removed when the run ends, so scratch a binary lays there at start goes with it, and the quiet switches a run carries over this process's environment (Claude Code's set through the npm launcher's `versionEnv`, Antigravity's auto-update switch handed to its own probe).

The CLI is a caller of the library: biome refuses an import under `src/cli/` of anything but node's builtins, commander and its companion typings, `src/api/entry/index.ts`, the shared modules its list names under `src/shared/` (error, fs, json), and `src/cli/` itself; `src/cli/app/version.ts` alone imports node's builtins and `package-directory`, its package root finder (`biome.local.jsonc`, each form planted in `tests/lint/imports/cli_imports.test.ts`). `src/api/entry/index.ts` is the surface the package exports.

| Tier    | Runs                                                                                                                                                                                                                                              | What                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| static  | the pre-commit hook, `.githooks/pre-commit`, and the `static` job of `.github/workflows/checks.yml`                                                                                                                                               | biome, tsc, knip, bun dedupe --check; the hook also runs the fleet's file-size check from the platform clone `REPO_PLATFORM_DIR` names, or says in one line that it skipped it and CI runs it; each checks and fails, and never writes                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| unit    | CI on every pull request and push to main, `.github/workflows/checks.yml`, one `unit` job per group                                                                                                                                               | `bun run test`: every test under `tests/` except `tests/e2e/`, in CI as groups, `--group core`, `cli`, `profile`, and one per shipped harness; no real harness, no model key                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| release | the release gate, `.github/workflows/release-gate.yml`, on the release PR and on a dispatch, one `e2e` job per harness under the probe name and one per family's release string and route, the matrix read from the pins by `bun run pins:matrix` | `bun run test:e2e`: every file under `tests/e2e/`; under `release/`, the one cell `VERBATIM_E2E_HARNESS`, `VERBATIM_E2E_MODEL` and `VERBATIM_E2E_PROVIDER` name (the last empty under the launcher's own route) of a harness `tests/e2e/release/pins.json` pins, at the version it pins, the two runs of the table below (every variable absent, every cell of every pin); under `harnesses/`, fenced proofs at the pins and version probes of binaries on PATH; under `helpers/`, the helpers' own tests; the real binary, and a model key only in the nightly's provider check; a binary that cannot be had is judged by its cause, below                                  |
| nightly | `.github/workflows/nightly.yml`, on its schedule                                                                                                                                                                                                  | the release tier under every string the pins list, one job per harness, string and route: at each harness's newest release with the provider check, and again at the pins; then one pull request moving the pins of the harnesses whose every job was green at the newest release                                                                                                                                                                                                                                                                                                                                                                                            |
| field   | `bun run --silent test:field -- <harness> <file...>`, by hand on a session file                                                                                                                                                                   | `verbatim verify` on each file (lay, from, to, derived, check); with `--base-url <url>` (the provider's base URL as the harness's dialect takes it; a gateway serving both dialects' conventions off one root takes that root for every harness) and `--api-key <key>` the real harness then resumes the written session against that endpoint with its permissions narrowed, and the derived request is posted to it with a one-reply budget, `--header 'Name: value'` repeatable, `--key-header x-api-key` for a provider taking the key under that header, where the default sends `Authorization: Bearer`; the key appears in no line, the endpoint is named by its host |

The summary names the cause and the plug-in's words either way, and a source of the cross member is judged the same in its verdict:

- the plug-in refused: failed, locally and in CI
- the network failed, or the fetch timed out: skipped locally, failed in CI
- the vendor no longer serves the version: failed, locally and in CI, except a cross source under a subject at `latest`, which is skipped

A pin in `tests/e2e/release/pins.json` is the harness's version and its `models`: families named by a kebab word, each an object of `members`, an ordered list of strings, and the `provider` identity the family runs under where it names one. A family's release string is its first member, the one the release gate builds; the nightly builds every member. The probe name, which every pin carries, is listed under none.

A family's route is the provider identity it names, one the plug-in's record declares (`providers`; Codex declares `openai`, opencode `openai` and `github-copilot`), else the launcher's own; a string runs under two routes by standing in two families, never twice under one; the build is under `--provider`; the probe name runs under the launcher's own alone.

A cell is one harness, one string and one route, one job: the release matrix has a cell per family's release string under the family's route, the catalog one per member, each after the harness's own. `bun run pins:matrix tests/e2e/release/pins.json` prints both matrices for the workflow and each one's job count per harness on stderr, the step's log.

README's `models` cell and the harness's `gated-models` row on its gaps page list every string, release first per family, held equal by the registry census. What the tier runs under each:

| Under              | Runs                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| the probe name     | the fenced build and a second build that must agree with it (`profile check`); the `to --drop-unsupported` and `from` round trips of each suite member; `request` derived (under an exact profile), `--live`, and `--check` on each member as given, dropping what the store refuses as `to` did; the cross member (each other pinned harness's own session converted into it and resumed there); and the harness's rows in GAPS.md; an inexact profile is tolerated, and the README cell says so |
| each listed string | per route, one fenced build, which must be exact, the long member written under the string (and the provider identity, where the route names one, which `to` and `request` read the profile under) through `to --drop-unsupported` and one `request --check`, and the GAPS.md rows; `tests/e2e/helpers/listed.test.ts` proves the run on the example harness under both of its routes                                                                                                             |

A pin's strings are the harness's own catalog at the pin, never an endpoint's: claude-code, codex and antigravity pin the models their harness's own list names in service, read from that published list and never one account's; opencode pins the union of those three lists and nothing else.

`bun run pins:catalog <harness>` reads each (the binary at the pin inside the fence `--fence` names, auto by default and refused where auto finds none, `--fence none` the operator's explicit unfenced run claiming no control; the pins file for opencode) and prints the strings with the catalog's mark; `--check` holds the pins' families to the catalog's strings, order and routes; each harness's `model-catalog` row names the catalog and the rule.

A string's family is the request shape its fenced build shows; one with a shape no family covers opens a family of its own. Within a family the strings keep the catalog's order where it has one, else newest version first by the id's version number, ties by name (antigravity's defaults before its labeled ids), so the first member is the family's release string; the families stand by name.

The release gate restores each job's profile from the actions cache, keyed by the runner, the fence, the harness and its pin, the model string with its route (the launcher's own, or a provider the plug-in declares) and the build's probe and rules digests; `bun run profile:cache-key` prints the key and the file.

A miss builds in the tier and saves what it built on a green job; a hit is judged as a built one, the probe name's check building once more against it.

The profile cache, `verbatim-cache` under the runner's temp directory, is never published as an artifact: a profile holds the harness's prompt and tools. The nightly builds every profile from scratch (`cache: false`), so a change on the vendor's side at an unchanged pin shows there.

A push to main that changes the pins file runs the pinned catalog once, through `post-green.yml`: the release tier at the pins under every string the file lists. The file's hash keys a cache entry saved after a green build, so a push whose pins file matches a saved entry exactly runs nothing, and the nightly runs every string every night.

The version a pin names is the one the plug-in's record is verified at (its line's `current`, read from `verified-version.json` in its `harness/` folder), which its `version` cell in the README's harness table, its `verified-version` row in GAPS.md, and its authored fixture profiles (`tests/fixtures/sessions/<name>/profile*.json`, which tests plant in a cache under that version) name too. The registry census holds the five places equal.

`bun run pins:bump <artifact directory> <repository root>`, the nightly's step after the run at the newest release, moves the five places together for each harness whose every job was green at one version.

`--silent` matters: without it bun echoes the command line, key included.

The endpoint is the provider's base URL in the harness dialect's own convention, kept as given with its path: where `/v1/messages` hangs for the Anthropic dialect, where `/responses` and `/chat/completions` hang for the OpenAI ones. Each plug-in's launch `env()` derives its harness's own knob from it (`providerBase`), the same way the sandbox points a harness at the recorder, so `scripts/test_field.ts` spells no provider knob itself.

The key is a value on the command line, read from no file and no variable, and reaches the harness through that knob alone. A field run passes `env()` no probe window, so the harness keeps its own compaction limits; each harness's `probe-only` row in [GAPS.md](GAPS.md) names the knobs a probe alone sets.

`checks.yml` has a third job, `build`: the bundle, then each built program once under Node 24.

`bun run build:executable <dir>` builds this host's single executable from the node on PATH, Node 24, the runtime inside it: the package (`package.json` and `dist/`) rides in it as assets, laid out under the cache on the first run, where every run imports the cli from, and it runs a shipped script in node's place when a fence spawns one.

`.github/workflows/executables.yml` builds and smokes the executable on each release platform, for the release gate and for the release's assets: `bun run smoke:executable` runs the built file named by `EXECUTABLE` in the caller's own shell and environment, so a leg with no cache variable set proves the platform's own cache default.

`tests/scripts/build/single_executable.test.ts` builds the executable, runs that smoke under a scratch cache, and drives the fetch route through it in the unit tier.

The bundles inline every package they import, so `package.json`'s `dependencies` lists only what the bundles leave to run time and what the shipped declaration file names for the consumer's type checker, nothing today, and every package the code imports is a devDependency. `scripts/build.ts` reads the imports each output keeps and refuses a build whose lists differ.

`THIRD_PARTY_NOTICES.md` lists each package the bundles inline with its license: `bun run notices` rewrites that list from the installed packages, and `tests/scripts/build/third_party_notices.test.ts` fails until a dependency bump has run it.

The managed `ci.yml` also runs the fleet's checks (typography, file size, typos, shell complexity, among others), which `bun run check` does not, so a landing green here can still fail one there.

The hook runs the file-size one too when `REPO_PLATFORM_DIR` names a clone of [Vivswan/repo-platform](https://github.com/Vivswan/repo-platform) after its own `bun run bootstrap`, which installs the dependencies the check imports; unset or empty, the hook says so in one line and the check is CI's alone. The check lists the index and reads the working tree, so a staged line with an unstaged edit is judged by the edit.

`bun run test` goes through `scripts/run_tests.ts`, which points `HOME`, the temp directory (`TMPDIR`, `TMP`, `TEMP`, and `BUN_TMPDIR`, which a bun-built binary reads first), and the XDG cache, config, data and state directories at a scratch directory named `verbatim-test-home-<pid>-*` under the system temp directory and removes it after the run; a bare `bun test` refuses to start.

`XDG_RUNTIME_DIR` is `vr-<pid>-*` under the system runtime directory, else `/tmp`, short since a Unix socket path holds 108 bytes on Linux and 104 on macOS, the terminator among them, and goes with the home; a run whose socket path still would not fit is refused by name.

Rootless podman keys its session to `XDG_RUNTIME_DIR`, else to `/run/user/<uid>`, else to `storage-run-<uid>` under the temp directory: a pause process holding its user namespace (`catatonit -P` where installed, else podman's own, each carrying `_PODMAN_PAUSE=1`), its pid at `libpod/tmp/pause.pid` there, outliving the directory; newer podman rejoins through stored namespace handles first and falls back to that file.

The launcher ends the pause process keyed to its runtime directory with the home, and the sweep a killed run's, before any mode under the home is repaired: by the pid in that file, only while the process carries podman's marker, and the directory too where its environment still names one (newer podman clears it to the marker alone), compared as bytes.

A home records its runtime directory, so a sweep under another runtime parent still finds it; a home whose runtime directory another sweeper holds, or that stays, waits for the next sweep.

The launcher resolves both roots' links (podman 5.4.2 resolves an explicit `XDG_RUNTIME_DIR`'s and joins the `TMPDIR` fallback as given) and refuses one whose resolved path spells `$` before anything runs: containers/storage as vendored at 5.4.2 expands variables in the run and graph roots it derives (`types/utils.go`; upstream only in the roots `storage.conf` configures), so podman could write outside such a directory.

The runtime directory itself podman 5.4.2 places as spelled (measured).

A production run keeps podman's one session per user where podman puts it, so a run leaves no process of its own. Its store's run root is podman's too: a run root differing from the one its database records is refused at 5.4.2 (upstream rewrites the record only while the database holds no container, pod or volume), and the fence passes none.

The launcher holds a `proper-lockfile` lock beside the `HOME` directory and one beside the runtime directory, `<name>.lock` each, refreshed every 15 s while the run lasts. A launcher start removes every home and runtime directory whose launcher no longer runs (a zombie reads as gone) and whose lock is absent or a minute old; a runtime directory names its launcher's PID namespace, and a sweep from another leaves it alone.

A run killed outright leaves both behind, and they go at the next start past the minute. A live run, its lock refreshed within the minute, keeps its home where every pid reads as gone, a PID namespace of its own.

The launcher's reserved first argument is `--e2e` (what `bun run test:e2e` passes), which selects `bunfig.e2e.toml`, or `--group <name>` (also `--group=<name>`), which runs one group of the unit tier: `cli` and `profile` run the files under `tests/cli/` and `tests/profile/`, a shipped harness's name those under `tests/harnesses/<name>/`, and `core` every other file. Any other name is refused with the list. The example's tests are core's.

A group's files reach `bun test` as a list, so an empty group fails and a filter beside it is refused. `cli` and `profile` are jobs of their own because the example-harness builds under each cost more than the rest of core together. The unit matrix in `checks.yml` names the same groups, and `tests/scripts/tiers/run_tests.test.ts` pins the two lists to each other.

Everything after the reserved argument goes to `bun test` unchanged: one file is `bun run test ./tests/cli/app/main.test.ts`, one test is `bun run test -t "<name pattern>"`, and `bun run test --group core --parallel` runs core's files across worker processes.

A change adding or editing a request fixture under `tests/fixtures/requests/<dialect>/` runs `bun run test ./tests/request/vocabulary.test.ts`. Its census renders every fixture in its own dialect and in each other dialect, except the translations `REFUSED` in `tests/request/fixtures.ts` lists as refusing, and holds each rendered key to that dialect's table in `tests/request/vocabulary.ts`. A key outside the table fails, the failure naming the fixture and the keys.

On a loaded machine, `VERBATIM_TEST_CAP_SCALE=<n>` multiplies by `<n>`, for that run alone, every per-test cap that goes through `scaled` in `tests/helpers/host/constants.ts`, each a whole number of milliseconds never under 1. CI never sets it.

Every cap a test sets goes through it: a constant of `tests/helpers/host/constants.ts` or `tests/helpers/profile/constants.ts`, or `scaled` around a file's own figure. A bare number as a test's timeout is the defect, since the scale cannot reach it.

Every test file under `tests/` sets its default through `setDefaultTimeout` at its top level with one of those constants (CHILD_CAP where the file spawns or serves, STORE_CAP where it lays or reads files or keeps to memory, CLI_CAP for the CLI, SANDBOX_CAP for the sandbox) or a sum of caps, so bun's 5 s default reaches no test.

The call comes before the file's first test, describe block or hook: bun binds the default to each test and hook as it is registered, and a describe block registers its tests as it runs; `tests/lint/repository/test_caps.test.ts` names a file whose top level sets none before its first registration.

`biome/no_literal_timeout.ts`, a JavaScript plugin, refuses that number under `tests/`: a literal, arithmetic of literals, or a name declared to one, as the options of `test`, `it`, or a hook, in the `timeout` member of those options, or as `setDefaultTimeout`'s argument. A number that is the test's stimulus takes `// biome-ignore lint/plugin/noLiteralTimeout: <reason>` on the line above it, and biome refuses the comment without a reason.

Unset or empty reads as 1, and any other value must decode to a positive finite number or the run is refused before a test runs. The launcher reads the variable once and hands the resolved scale to every test, so it belongs in the launcher's own environment, never only in an env file forwarded to bun.

On a machine running several test runs at once, `VERBATIM_TEST_LANES=<n>` names how many. The launcher hands the test process `VERBATIM_THREADS`, the host's threads (`availableParallelism()`) divided by the lanes, never under 1; unset reads as one lane. CI never sets it, so a runner's budget is its own threads.

The launcher also passes that budget, at most the default ceiling of a fence's pool, to `bun test --max-concurrency`, so a file runs at most that many `test.concurrent` tests at once and a concurrent build test's clock covers its own build beside at most that many siblings.

A CLI or release binary a test spawns inherits `VERBATIM_THREADS` by default; a test whose premise is the host's own count clears it for that child, as the one-thread build test does. A build asking no `--concurrency` sizes its sandbox pool from it (`sandboxCap` in `src/profile/build/pool.ts`).

The bound is per process and per fence: one pool per fence in each process that builds (bun's `--parallel` workers each have their own), one sandbox per fence-weighted thread, at most eight, so a pool is the lesser of the lane share and the fence's clamp.

An empty `VERBATIM_TEST_LANES`, or any value that is no whole number of 1 or more, is refused before a test runs, naming the variable and the value; `VERBATIM_THREADS` set to such a value is refused the same way when a build first makes a fence's pool without `--concurrency` (an explicit `--concurrency` never reads it, and a pool that stands reads it no more).

## Commits

Subjects are [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/): `feat:`, `fix:`, `perf:`, and `revert:` release, and so does a breaking change marked with `!` after the type or with a `BREAKING CHANGE:` footer, whatever its type; the other types do not. The body is plain prose, one line per paragraph, never hard-wrapped.

## Adding a harness

A harness is one folder under `src/harnesses/`, its mirror under `tests/harnesses/`, and its import and entry in the registry. The core knows no harness by name.

`src/harnesses/example/` is the template: a complete plug-in whose binary is a script in the package, which the unit tests run in place of a real harness. Each of its five folders carries a README.md saying what sits there: [harness/](src/harnesses/example/harness/README.md), [launch/](src/harnesses/example/launch/README.md), [request/](src/harnesses/example/request/README.md), [session/](src/harnesses/example/session/README.md), [walk/](src/harnesses/example/walk/README.md).

1. Copy `src/harnesses/example/` to `src/harnesses/<name>/`, and `tests/harnesses/example/` to `tests/harnesses/<name>/`, leaving the five README.md files behind: they describe the template. Fill the five folders and their tests; a store with files of its own gets a sixth folder, `store/`.
2. Add one import and one entry to `src/harnesses/contract/harness/registry.ts`: `import { harness as <name> } from "../../<name>/harness/harness.ts"`. A guard test fails on the harness's name in any `.ts` file under `src/` outside its own folder and the registry, comments included.
3. Add its page, `gaps/<name>.md`, opening with its `## <name>` heading, in [GAPS.md](GAPS.md)'s row grammar with only the lists it has rows for, settled `gated-models` ("none beyond the probe name") and `verified-version` rows among them, and link it from the harness list in GAPS.md; the release tier holds every kind the built profile reports to a row in the matching list.
4. Add its row to the README's harness table, its `version` cell the verified version and its `models` cell "probe name only".
5. Add its store to `tests/harnesses/contract/walk/cross-harness.test.ts`, which then holds its `cross-harness` row and a `from <name>` bullet in each other harness's to the measurement, the failure showing the measured bullets with their code spans marked.
6. Add the harness's name to the unit matrix in `.github/workflows/checks.yml`, so its tests run as their own job (`tests/scripts/tiers/run_tests.test.ts` fails until the matrix and the launcher's groups agree), and pin its version in `tests/e2e/release/pins.json` with no families (`"models": {}`), so the release tier in the checks table above runs it there, as its own job.
7. A harness that gates strings beyond the probe name adds its catalog reader to `scripts/pins_catalog.ts` (a function of the harness's own list, as the shipped ones are) and a `model-catalog` row under settled naming the catalog and the rule; one that gates none needs neither, and `bun run pins:catalog <name> --check` passes on its empty families. Then `bun run check`.
8. A harness whose settings files move the request declares `settings` in its `harness` object (`src/harnesses/example/launch/settings.ts` is the template): where the vendor publishes the surface, the file of each scope, how a settings object is written, how the binary's stderr report reads, and the turn driven in the mode that report reaches stderr in.
9. Every build then measures that surface in the fence beside the probe, one sandbox per scope put back to its laid state before every run, and stores it as the profile's `settings` member (`src/profile/settings/`); a value the binary refuses is its case in the binary's words; the derive reads a user's files against the member alone, and refuses a file that sets anything where the member is null.

The layout test holds the shape:

- no file bun would run as a test sits under `src/`, where the unit tier would never find it
- every folder under `src/` has its mirror under `tests/`, and every folder under `tests/` outside its own six (e2e, fixtures, harnesses/census, helpers, lint, and scripts, as `tests/lint/repository/layout.test.ts` lists them) mirrors one under `src/`
- no folder holds both files and folders; `tests/fixtures/` is exempt
- no folder lists more than eight names, a module and its test counting as one; the two roots and `tests/fixtures/` are exempt

## Adding and removing a line

A plug-in reads a range of harness versions, `floor` through `current` in its `harness/lines.ts`, and writes and derives at `current` alone. Every decision a reader makes by version is a behavior file: `behavior(line, name, rules)` from `src/harnesses/contract/harness/behavior.ts`, one rule per semver range, asked with the store's stamp as `fileShape.for(version)`.

`src/harnesses/example/session/file-shape.ts` is the template. No file or folder is named by a version, and a behavior file past the size cap splits by sub-behavior, never by version.

Three guards hold the lines. `tests/harnesses/contract/harness/registry.test.ts` resolves every behavior to one rule at every boundary of its line and lists each rule no version of the line reaches. `biome/version_literal.grit` refuses a version literal anywhere else in a plug-in; its allow entries in `biome.local.jsonc` are the literals written before the behavior files, and `tests/harnesses/census/version-literals.test.ts` refuses an entry whose file holds none.

Removing a line:

1. Raise `floor` in the plug-in's `harness/lines.ts`.
2. Run `bun run test tests/harnesses/contract/harness/registry.test.ts`: the dead-rules test lists the rules by behavior and name. Delete each, its fixtures, and its row on the harness's gaps page.
3. The coverage test proves what remains resolves at every version of the line; the landing message names the floor move and the deleted rules.

Adding a line, the pin bump:

1. Measure the new line in the fence, `verbatim profile build <name>@<version> --keep --rebuild`, and read the probe's evidence it keeps.
2. Each reader decision the line moved becomes a new rule in its behavior file, its range opening at the new line and the previous rule's closing there; a new decision is a new behavior file.
3. `bun run pins:bump <artifact directory> <repository root>` moves `current` with the pin and changes the version field of the authored fixture profiles; the writer and the derive follow it.

A gaps page row that is one rule of a behavior opens with the rule's range after its kind, `since 0.172.0 until 0.179.0:`, each word optional; a behavior with two rules has two rows of one kind under two ranges.
