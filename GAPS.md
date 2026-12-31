# Gaps

Per harness, what verbatim fills by rule, what the harness itself varies, what still differs between the derived request and the live one, and what no probe has measured. A harness serves a derived `request` under a history (`--history resumed`, the default, or `continuous`) only while no `open` row of its built profile names that history or both.

Until then `request` refuses, names the kinds, and points at `--live`, or at the resumed history for the continuous one.

The rows here record what the builds measured.

Until the first `verbatim profile build` of a harness, its rows are rules written from documented behavior or from a plug-in's own fenced probe, as each section says; the build's own measurement replaces them.

Every row starts with its kind in backticks. The release tier matches these kinds against the `gaps` field of the profile it builds, and a kind the profile reports with no row here fails that job.

Across harnesses, a request rendered in another dialect (`request --as`) maps a tool choice faithfully (Anthropic's `any` to OpenAI's `required` and back, a named tool to a named function); whether a model takes `any` or a named tool is the provider's to say at call time, and no table here decides it.

Across harnesses, a chat function tool with no `strict` is spelled `strict: false` toward Responses and listed as mapped, since chat reads the absence as false and Responses as strict where the schema allows; toward chat a Responses tool with no `strict` stays without one, chat having no word for strict where the schema allows.

Across harnesses, a number in a live body spelled outside the safe range (an integer past 2^53 - 1, a fraction past the double's digits, a negative zero) is read as its literal and rendered back byte for byte, wherever the body holds it: a tool's arguments object, its schema, any other key.

Across harnesses, a typed field (`max_tokens`, `temperature`, a thinking budget) keeps no spelling, so such a literal there is refused by its text; a safe spelling (`1.0`, `1e2`) renders as the double spells it; a body nested past 1000 levels is refused by its depth.

Across harnesses, the profile measurement (src/profile/measure/compare.ts) is unverified against such a literal: in a probe, a live schema maximum of 9007199254740993 beside a derived 9007199254740992 compared equal, where 9007199254740994 differed; no build has measured a live body carrying one.

Across harnesses, the sandbox lays every placement file with the clock, five in one millisecond measured, so a probe step listing files through a tool that orders by modification time (Claude Code's Glob, "oldest first" by its description, ties unspecified) would list them in its walk's order, run to run; such a step needs fixed distinct mtimes at layout (src/sandbox/process/home.ts), which no probe has needed, so none are laid.

Across harnesses, a derived `request` writes no session of the caller's document: the store admits it in memory (`reduceSession`), refusing, dropping, and naming an unwritable document as `to` does under the same profile, and tests/harnesses/contract/cross-harness.test.ts holds the two paths to one outcome on every shipped harness; a failure a write meets past its admission (an exemplar the profile lacks) is `to`'s alone, the derive having exemplar rules of its own.

Across the shipped harnesses, `to` writes a session row by row, so a document whose rows sum past the runtime's string limit (node builds no string past 0x1fffffe8 characters) writes, and `from` reads it back from every store; tests/scripts/large-session.test.ts measures each under the built CLI.

A single row or field a store spells as one string (a JSON Lines row, a JSON column) past that limit fails at its spelling, unnamed: no real store has produced one, so no rule refuses it by path; antigravity binds a step as protobuf bytes, so no row is bound there.

A claude-code message is bounded by the canonical JSON of one block and by the one text its system pieces join into, each refused by name with the limit where it is spelled, since no probe has drawn one.

Across harnesses, a live run whose session claims a cwd needs a fence that can bind the laid workspace at that path: bwrap and `unshare` need a host that lets them mount inside a new mount namespace (`unshare` from an unprivileged user namespace), docker needs its daemon, docker and podman the image; where none can, `request --live` and `--check` refuse by name, never running in another tree.

In a pod under the containerd default AppArmor profile, which carries `deny mount`, the `unshare` fence's `open_tree` succeeds and `move_mount` returns EACCES, which util-linux prints as `bind / failed`; the refusal quotes that line, spelled in the C locale on every host.

Across harnesses, the package root verbatim runs from reaches the harness at `package` under the temp root, so a session claiming a cwd over or inside that checkout is fenced like any other while the harness binary lives outside it; a fenced run at such a claim is unmeasured. A source checkout holds its own node_modules, since its scripts run from that path.

A harness binary inside that checkout (the example's script, a launcher installed under it) runs from its own path, which keeps the checkout there too, so the claim refuses by the checkout's name, as a claim over the temp root, the runtime directory, the cache, or a host fence's interpreter refuses by theirs.

The pick reads a refusal off a fence tool's own exit alone: under `unshare`, unshare's 1 (a namespace the kernel refused) and mount's 32 (a mount it refused), with 127 a program not found and 70 a step of the prelude's or the control's own; bwrap's 1 covers any fatal setup error of its own, so under bwrap the refusal carries bwrap's line.

Across harnesses, a path reaches the kernel as spelled: the staged sibling and the blobs/ tree stand beside the document by its spelling, last component replaced (src/shared/fs.ts), so a `..` after a linked directory or a name outside UTF-8 lands where the kernel puts the document; the temp root sits under the OS temp directory as realpathSync.native resolves it, and one whose resolved name is outside UTF-8 is refused.

Across harnesses, a version that is not installed is fetched once into the cache's `binaries/<harness>@<version>/` folder (src/profile/store/binaries.ts), written as a sibling renamed into place, so a failed fetch leaves nothing there; every later build and live run reuses it, and nothing under it enters a profile or the package.

Across harnesses, a workspace inside a repository (a `.git` above it, none at it) is refused by name in every `request` mode: the fence lays the tree alone, so a fenced run has no repository where a derive finds one above (opencode's project id, codex's and antigravity's instruction walks); carrying the parent is unbuilt, as is git in the container's image, which measures no repository workspace.

Across harnesses, a live run lays the claimed workspace and each listed home path by a walk that copies nothing until every tree is walked, at most the entries per tree src/sandbox/process/placement.ts declares; a tree past that count, a link out of it leading back to a directory above, an entry gone when read, or a name outside UTF-8 is refused; binding the real tree read-only is unbuilt.

Across harnesses, a profile records two digests and serves derived under the same two: the probe digest, over the suites, their trajectories, the slot rules, and the declared leaves, the grammar's and the launcher's; the rules digest, over the sources the derived request follows, the plug-in's request/, session/, store/, and listings/ folders and the dialect renderers under src/request/. launch/ shapes the live run alone and stays out.

Across harnesses, a stored profile under another digest is refused naming which changed, or rebuilt on first use with the binary installed, and `profile check` lists the moved digest as drift by its field's name.

| List       | Holds                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| slots      | values the harness prints that verbatim fills by a declared rule, the shared one or the plug-in's own reading, each marked at the sites its plug-in declares (a label before it, a wire leaf, a path wherever it stands); a slot the measured fields do not carry is left out of the profile's list                                                                                                                                                                                                                                                                                                                |
| unstable   | the harness's own run-to-run variation, what differs between the two runs of one build (the README says how a build runs), listed and never counted as a difference                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| open       | a remainder between the derived and the live request after the slots, the unstable spans, and the leaves the launcher owns, or a member the build could not take through both paths (`writer`: a write that throws past its refusals by path, which settle under `atif-fields`; `derive`: a turn the plug-in's rules refuse; `session`: a turn that failed or drew no model call), either keeping derived off while the profile's list is non-empty; and a loss the writer makes in silence that the walk cannot yet name; each row names the history it keeps the derive off under (resumed, continuous, or both) |
| unverified | what no probe has measured for this harness; nothing here is assumed to hold; `undeclared-site` rows name a leaf where a name slot's value (a model id, a date, a zone) stands with no declared site, left as text                                                                                                                                                                                                                                                                                                                                                                                                 |
| settled    | what `to` and the build drop or leave out by design, and the harness behavior the plug-in relies on, each as a build, a probe, or the plug-in's own tests measured it; the paths the build dropped from a suite member settle here, derived_exact unmoved                                                                                                                                                                                                                                                                                                                                                          |

Three rules hold in every section's `atif-fields` row, measured by the shared tests (walk.test.ts). The first: a container every field of which one pass refuses goes whole, its reasons folded under it. Inside a namespace payload, the store's own data, the fields go by their paths and the container stays as the drops leave it, since the payload's reader says what an empty list or record there means.

The second: an empty `extensions` map at the document's own records (never inside a retained payload) is refused by its path, since no store carries one and no reader gives one back, folding like any field.

The third: a time field of a trajectory, a step, an action, or a session record (one the ATIF schema types as a date-time; the document header's `create_time`, which the walk never visits, and the trajectory's own `end_time`, which every store derives on read, aside) is held to what the store keeps of one, as its `time-precision` row says.

As text, a time the store writes comes back as written, and one the reader derives (a session record's) passes by its instant. As a count of milliseconds or nanoseconds, a finer fraction, a leap second, or a UTC year outside 0000 to 9999 is refused by its path.

Each shipped harness's `cross-harness` row counts, per other store, what this store drops of that store's fixture session (tests/fixtures/sessions/) on `from` then `to --drop-unsupported`: the source's `extensions` payloads as one count (its retained records, read by no other store), the records dropped whole by kind, and the fields by record-scoped shape, each counted; the `atif-fields` bullets say why. cross-harness.test.ts measures the writers and holds every line both ways.

The model's home is the same in every row: `trajectory.agent.model` is the recorded model, kept as the session's where the store has a line for it (a step naming its own model keeps that; codex carries it on the turn contexts the user turns open, a response's own model on its usage record), and `request --model` names the model under test.

A derive announces the switch as its harness does, or refuses a derived request by name where the announcement is unmeasured (codex's `<model_switch>` item is derived and measured; a kept rollout's stored world under a switch stays refused, its `model-switch` row; `--live` resumes as the binary does either way). tests/api/request/request.test.ts holds one trajectory naming its model on the agent to every planted profile under `--model`.

Each shipped harness's `conformance` row counts what this store does with the spec's valid trajectories documents at the pinned commit: the valid inputs, the hydration inputs and goldens, the other goldens, and the example.

Each harness's `home-owned` row names, as code spans, the classes of wire content its home owns (the tool list a home's plugins extend, a field its config file fills), each with the paths it covers; `verify` counts a difference under those paths by class on its check row and fails on the rest alone. The registry census holds the row's classes to the plug-in's declaration.

A harness's `launcher-owned` row names, as code spans, the classes of wire leaf the launcher's own run decides under a live comparison, each with its leaves and its token; a check sets a difference inside that token aside, prints `launcher-owned: <class> at <path>`, and counts drift past the token alone. The census holds the row to the declaration; a launcher owning no leaf has no row.

A leaf the launcher owns leaves the comparison before the home's paths are counted, so a path declared under both owners counts for the home only when a difference past the launcher's token remains.

It gives how many the store writes and how many no drop makes writable; of the written, how many `to` refuses by path (each then written under `--drop-unsupported` and read back contained), which it writes as given, and what it drops in the `cross-harness` summary; cross-harness.test.ts holds every line both ways.

## Harnesses

- [claude-code](gaps/claude-code.md)
- [codex](gaps/codex.md)
- [opencode](gaps/opencode.md)
- [antigravity](gaps/antigravity.md)
- [example](gaps/example.md)
