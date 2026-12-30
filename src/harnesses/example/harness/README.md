# harness/

The plug-in as the registry imports it: one `Harness` assembled from `launch/`, `request/`, and `session/`, beside the constants and record shapes those three share.

```text
harness.ts             the plug-in assembled from the other folders, `export const harness: Harness`
records.ts             the constants and record shapes of this harness's session files
verified-version.json  the version the plug-in is verified at, read by records.ts and moved by the nightly's pin bump
```
