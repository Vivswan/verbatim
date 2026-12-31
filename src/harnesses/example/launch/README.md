# launch/

How the harness's binary is found and run, and how the probe drives it.

```text
launch.ts    binary, latest, fetch, fetchDigest, homeUnder, seed, providerBase, env, resume, compact, tokensBeforeCompact, probeWindow, compactionAsksAgain, keyHeaders
probe.ts     the probe suites, with this harness's own tool names and the files each lays
settings.ts  the settings surface: the published schema, the three files, the script's report grammar, and the text-mode turn
script.ts    the example's binary, a script in the package, which starts the command `.example/hooks.json` names as a harness starts its hooks, its output ending the live prompt; a real harness has none
```
