// `profile show`: the stored profile of one harness version under one model string, section by section, as a
// person reads it.
import { Command, type CommandUnknownOpts } from "commander";
import {
  type LiveRequest,
  type OpenGap,
  type Profile,
  parseHarnessRef,
  printHarnessRef,
  printUnstableRow,
  profileShow,
  resolveHarness,
  settingsEntryCounts,
  type TextPart,
  type Tool,
  type UnstableRow,
  type UnverifiedGap,
} from "../../api/entry/index.ts";
import { EXIT_OK } from "../app/records.ts";
import { action, type FlagsOf, harnessArgument, modelOption, providerOption } from "../app/util.ts";

// The first turn's framing rows carry the longest fixed labels, so the label column fits them.
const BLOCKS_BEFORE_LABEL = "first_turn.blocks_before";
const BLOCKS_AFTER_LABEL = "first_turn.blocks_after";
const LABEL_WIDTH = BLOCKS_BEFORE_LABEL.length + 2;

function row(label: string, value: string): string {
  return `  ${label.padEnd(LABEL_WIDTH - 1)} ${value}\n`;
}

// One live request as a line: the body's top-level keys counted, the head apart (its headers counted, its query as sent).
function liveLine(live: LiveRequest): string {
  const query = live.query === "" ? "no query" : `query ${live.query}`;

  return `${Object.keys(live.body).length} body keys, ${Object.keys(live.headers).length} headers, ${query}`;
}

function toolLine(tool: Tool): string {
  if (tool.type === "opaque") return row("(opaque)", JSON.stringify(tool.body));
  const description = tool.description ?? "";

  return row(tool.name, description.split("\n", 1)[0] ?? "");
}

// The CLI import rule (tests/lint/imports/cli_imports.test.ts) excludes es-toolkit, so the sum is by hand, not sumBy.
function blocks(parts: readonly TextPart[]): string {
  const chars = parts.reduce((sum, part) => sum + part.text.length, 0);

  return `${parts.length} block(s), ${chars} chars`;
}

function section(label: string, lines: readonly string[]): string {
  if (lines.length === 0) return row(label, "-");

  return lines.map((line, index) => row(index === 0 ? label : "", line)).join("");
}

// The settings surface by entry kind: how many keys the build measured, left absent, or could not sample; none
// where the plug-in declares no surface.
function settingsRows(settings: Profile["settings"]): string[] {
  if (settings === null) return [row("entries", "none")];

  const counts = settingsEntryCounts(settings);
  const total = Object.keys(settings.entries).length;

  return [
    row("sources", settings.sources.map((source) => source.url).join(", ")),
    row(
      "entries",
      `${total}: ${counts.measured} measured, ${counts.absent} absent, ${counts.unsampled} unsampled`,
    ),
  ];
}

function gapRows(label: string, gaps: readonly UnverifiedGap[]): string {
  return section(
    label,
    gaps.map((gap) => `${gap.kind}: ${gap.note}`),
  );
}

// An open row names the history it applies to, since the derive of one history is refused by its own rows alone.
function openRows(gaps: readonly OpenGap[]): string {
  return section(
    "open",
    gaps.map((gap) => `${gap.kind} (${gap.history}): ${gap.note}`),
  );
}

function unstableRows(label: string, rows: readonly UnstableRow[]): string {
  return section(
    label,
    rows.map((unstable) => `${unstable.kind}: ${printUnstableRow(unstable)}`),
  );
}

/** The profile as text: a header of its scalar fields, then one section per structured field. */
export function renderProfile(profile: Profile): string {
  const { prompt, wrapping, gaps } = profile;

  return [
    `${printHarnessRef(profile.harness)}\n`,
    row("model", profile.model),
    ...(profile.provider === undefined ? [] : [row("provider", profile.provider)]),
    row("binary", profile.binary),
    row("os", profile.os),
    row("built_at", profile.built_at),
    row("probe_digest", profile.probe_digest),
    row("rules_digest", profile.rules_digest),
    row("fence", profile.fence),
    row("derived_exact", String(profile.derived_exact)),
    `\nprompt (slots: ${prompt.slots.join(", ") || "none"}; unstable spans: ${prompt.unstable.length})\n`,
    `${prompt.text}\n`,
    `\nunstable_leaves (${profile.unstable_leaves.length})\n`,
    ...profile.unstable_leaves.map((leaf) => `  ${leaf}\n`),
    `\nowned_leaves (${profile.owned_leaves.length})\n`,
    ...profile.owned_leaves.map((leaf) => `  ${leaf}\n`),
    `\ntools (${profile.tools.length})\n`,
    ...profile.tools.map(toolLine),
    "\nwrapping\n",
    row(BLOCKS_BEFORE_LABEL, blocks(wrapping.first_turn.blocks_before)),
    row("first_turn.text", JSON.stringify(wrapping.first_turn.text)),
    row(BLOCKS_AFTER_LABEL, blocks(wrapping.first_turn.blocks_after)),
    row("tool_result", JSON.stringify(wrapping.tool_result)),
    row("compaction_prompt", JSON.stringify(wrapping.compaction_prompt)),
    "\nrequest\n",
    row("turn", liveLine(profile.request.turn)),
    row("compact", profile.request.compact === null ? "none" : liveLine(profile.request.compact)),
    ...Object.entries(profile.request.members).map(([name, live]) =>
      row(`members.${name}`, liveLine(live)),
    ),
    row("process", profile.request.process === null ? "none" : liveLine(profile.request.process)),
    "\nexemplars\n",
    row("kinds", Object.keys(profile.exemplars).join(", ") || "-"),
    `\nside_calls (${profile.side_calls.length})\n`,
    ...profile.side_calls.map((call) => row(call.method, call.path)),
    `\nmodel_labels (${profile.model_labels.length})\n`,
    ...profile.model_labels.map((entry) => row(entry.label, entry.id)),
    "\nsettings\n",
    ...settingsRows(profile.settings),
    "\ngaps\n",
    gapRows("slots", gaps.slots),
    unstableRows("unstable", gaps.unstable),
    openRows(gaps.open),
    gapRows("unverified", gaps.unverified),
    gapRows("settled", gaps.settled),
  ].join("");
}

function line() {
  return new Command("show")
    .summary("print the stored profile, section by section")
    .description(
      "Print the stored profile of a harness version under a model string as a person reads it: its header, the prompt with its slots, the tools, the wrapping, the request shapes, the exemplars, the side calls, the model labels, and the gaps.",
    )
    .addArgument(harnessArgument())
    .addOption(modelOption("read"))
    .addOption(providerOption("read"));
}

async function runProfileShow(text: string, flags: FlagsOf<typeof line>): Promise<number> {
  const harness = await resolveHarness({ harness: parseHarnessRef(text) });
  process.stdout.write(
    renderProfile(await profileShow({ harness, model: flags.model, provider: flags.provider })),
  );

  return EXIT_OK;
}

/** The `profile show` command: print the stored profile the reference and model name. */
export function profileShowCommand(): CommandUnknownOpts {
  const command = line();

  return command.action(action(command, runProfileShow));
}
