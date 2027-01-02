// agy's model listing, `agy models`: one line per model of its gateway list, the id and the name agy shows it under
// tab-separated, the id again where it shows none (GAPS `model-catalog`). With no gateway list agy discovers the
// gateway's models, and a discovery that fails, as against the build's unanswered loopback endpoint, leaves its
// built-in list, the defaults (Google's enterprise gateway pages,
// https://docs.cloud.google.com/gemini/enterprise/docs/ai-developer-tools/connect-enterprise-gateway and
// https://docs.cloud.google.com/gemini/enterprise/docs/ai-developer-tools/deploy-enterprise-gateway). The listing
// answers for the ids it is handed, so the ids to ask about are the ones the binary's own `<Model> (<Effort>)`
// labels spell; the grammar picks the strings to ask about and refuses none, since what agy prints is the table
// (GAPS `model-labels`).

import { type Options, parse } from "csv-parse/sync";
import { omit, unionBy, uniq } from "es-toolkit";
import type { ModelLabel } from "../../../profile/store/records.ts";
import type { ListingInput } from "../../contract/harness/harness.ts";
import { hostView, readFileAt } from "../../contract/placement/view.ts";

// The arguments under which agy prints its listing.
const MODELS_ARGS: readonly string[] = ["models"];

// The variable agy's gateway list comes from; unset, the listing is its defaults.
const MODELS_VARIABLE = "AGY_LLM_GATEWAY_MODELS";

// The bound on one listing run, in milliseconds.
const MODELS_RUN_MS = 60_000;

// A label as agy's binary spells it: a Gemini, Claude or GPT name before an effort in parentheses.
const LABEL_IN_BINARY = /(?:Gemini|Claude|GPT)[A-Za-z0-9 .]+?(?= \((?:High|Medium|Low|XHigh)\))/g;

// Records of any width are kept, since agy's talk before the listing is a one-field record the filter drops.
const LISTING_FORMAT = {
  delimiter: "\t",
  quote: false,
  relax_column_count: true,
  skip_empty_lines: true,
} satisfies Options;

/** The two listings agy is asked for under the launcher's variables: its gateway list set to `candidates`, and no gateway list at all (its defaults); each line the id and the label agy printed beside it. */
export interface Listings {
  readonly candidates: readonly string[];
  readonly named: readonly ModelLabel[];
  readonly defaults: readonly ModelLabel[];
}

/** The ids agy's labels in `text` name, each once, sorted: a label's model name lowercased with hyphens for the spaces, and, where the name carries a dot, the same with the dot hyphenated too, since agy spells one line's ids each way. */
export function labelCandidates(text: string): string[] {
  const ids = (text.match(LABEL_IN_BINARY) ?? []).flatMap((name) => {
    const dotted = name.toLowerCase().replaceAll(" ", "-");

    return dotted.includes(".") ? [dotted, dotted.replaceAll(".", "-")] : [dotted];
  });

  return uniq(ids).toSorted();
}

/** The lines of an `agy models` listing, the id and the label tab-separated; any other line is agy's own talk. */
export function listingOf(output: string): ModelLabel[] {
  const records: string[][] = parse(output, LISTING_FORMAT);

  return records
    .filter((parts): parts is [string, string] => parts.length === 2)
    .map(([id, label]) => ({ id, label }));
}

// One listing inside the fence under `own`; a run that failed or printed no model line is no listing.
async function listing(
  input: ListingInput,
  own: Readonly<Record<string, string>>,
  under: string,
): Promise<ModelLabel[]> {
  const { code, stdout, stderr } = await input.command(MODELS_ARGS, MODELS_RUN_MS, own);
  const lines = listingOf(stdout);
  if (code !== 0 || lines.length === 0) {
    throw new Error(
      `agy models under ${under} exited ${code} with ${lines.length} model lines: ${stderr.trim()}`,
    );
  }

  return lines;
}

/**
 * The two listings, read inside the fence: under `candidates` as the gateway list, then under none.
 *
 * @throws {Error} a listing failed or printed no model line
 */
export async function listingsOf(
  input: ListingInput,
  candidates: readonly string[],
): Promise<Listings> {
  const named = await listing(
    input,
    { ...input.variables, [MODELS_VARIABLE]: candidates.join(",") },
    "the binary's candidates",
  );
  const defaults = await listing(
    input,
    omit(input.variables, [MODELS_VARIABLE]),
    "no gateway list",
  );

  return { candidates, named, defaults };
}

/**
 * The names agy shows model ids under: the lines of its listing under the binary's candidates and of its defaults
 * listing whose label is not the id, each id once.
 *
 * @throws {Error} the binary spells no label, or a listing failed or printed no model line
 */
export async function modelLabels(input: ListingInput): Promise<readonly ModelLabel[]> {
  const candidates = labelCandidates(readFileAt(hostView(), input.binary.path).toString("latin1"));
  if (candidates.length === 0) {
    throw new Error(
      `${input.binary.path} spells no model label, so agy's listing cannot be asked for its labels`,
    );
  }

  const { named, defaults } = await listingsOf(input, candidates);

  return unionBy(named, defaults, (entry) => entry.id).filter((entry) => entry.label !== entry.id);
}
