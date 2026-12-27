// `profile show`: the stored profile of one harness version, section by section, as a person reads it.
import { parseArgs } from "node:util";
import { printHarnessRef } from "../../harnesses/records.ts";
import { cacheRoot, type Gap, type Profile } from "../../profile/records.ts";
import { readProfile } from "../../profile/store.ts";
import type { TextPart, Tool } from "../../request/records.ts";
import { EXIT_OK } from "../records.ts";
import { resolveHarness, runCommand } from "../util.ts";

const USAGE = "usage: verbatim profile show <harness>[@<version>]";
const LABEL_WIDTH = 18;

function row(label: string, value: string): string {
  return `  ${label}${" ".repeat(Math.max(1, LABEL_WIDTH - label.length))}${value}\n`;
}

function toolLine(tool: Tool): string {
  if (tool.type === "opaque") return row("(opaque)", JSON.stringify(tool.body));
  const description = tool.description ?? "";

  return row(tool.name, description.split("\n", 1)[0] ?? "");
}

function blocks(parts: readonly TextPart[]): string {
  const chars = parts.reduce((sum, part) => sum + part.text.length, 0);

  return `${parts.length} block(s), ${chars} chars`;
}

function gapRows(label: string, gaps: readonly Gap[]): string {
  if (gaps.length === 0) return row(label, "-");

  return gaps
    .map((gap, index) => row(index === 0 ? label : "", `${gap.kind}: ${gap.note}`))
    .join("");
}

/** The profile as text: a header of its scalar fields, then one section per structured field. */
export function renderProfile(profile: Profile): string {
  const { prompt, wrapping, gaps } = profile;

  return [
    `${printHarnessRef(profile.harness)}\n`,
    row("binary", profile.binary),
    row("os", profile.os),
    row("built_at", profile.built_at),
    row("probe_digest", profile.probe_digest),
    row("fence", profile.fence),
    row("derived_exact", String(profile.derived_exact)),
    `\nprompt (slots: ${prompt.slots.join(", ") || "none"}; unstable spans: ${prompt.unstable.length})\n`,
    `${prompt.text}\n`,
    `\ntools (${profile.tools.length})\n`,
    ...profile.tools.map(toolLine),
    "\nwrapping\n",
    row("first_turn_prefix", blocks(wrapping.first_turn_prefix)),
    row("first_turn_suffix", blocks(wrapping.first_turn_suffix)),
    row("tool_result", JSON.stringify(wrapping.tool_result)),
    row("compaction_prompt", JSON.stringify(wrapping.compaction_prompt)),
    "\nrequest\n",
    row("turn", `${Object.keys(profile.request.turn).length} wire keys`),
    row(
      "compact",
      profile.request.compact === null
        ? "none"
        : `${Object.keys(profile.request.compact).length} wire keys`,
    ),
    "\nexemplars\n",
    row("kinds", Object.keys(profile.exemplars).join(", ") || "-"),
    `\nside_calls (${profile.side_calls.length})\n`,
    ...profile.side_calls.map((call) => row(call.method, call.path)),
    "\ngaps\n",
    gapRows("slots", gaps.slots),
    gapRows("unstable", gaps.unstable),
    gapRows("open", gaps.open),
    gapRows("unverified", gaps.unverified),
  ].join("");
}

/** Print the stored profile the reference names. */
export async function runProfileShow(args: readonly string[]): Promise<number> {
  return runCommand("profile show", async () => {
    const { positionals } = parseArgs({ args: [...args], strict: true, allowPositionals: true });
    const [text, ...extra] = positionals;
    if (text === undefined || extra.length > 0) throw new Error(USAGE);

    const resolved = await resolveHarness(text);
    const profile = await readProfile(cacheRoot(process.env), resolved.harness);
    process.stdout.write(renderProfile(profile));

    return EXIT_OK;
  });
}
