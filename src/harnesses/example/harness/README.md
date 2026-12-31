# harness/

The plug-in as the registry imports it: one `Harness` assembled from `launch/`, `request/`, `session/`, and `walk/`, beside the constants and record shapes `launch/`, `request/` and `session/` share.

```text
harness.ts             the plug-in assembled from the other folders, `export const harness: Harness`
lines.ts               the harness versions the readers accept, floor through current, which the behavior files declare their rules on
records.ts             the constants and record shapes of this harness's session files
verified-version.json  the version the plug-in is verified at, read by records.ts and moved by the nightly's pin bump
```
