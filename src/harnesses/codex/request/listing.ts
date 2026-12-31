// The skills listing against the budget Codex renders it under (`render_catalog`, `build_aliased_catalog` and
// `aliased_render_is_better` in `ext/skills/src/render.rs`, `PreparedSkillCatalog::render` in `render_dedup.rs`):
// each row priced by its bytes, the roots table charged its overhead over the full-path layout, and the layout
// Codex picks when both fit whole. The derivation renders the aliased listing whole or refuses by name.
import { Buffer } from "node:buffer";

// The intro of the full-path layout (`SkillPrompt::intro` for `Unaliased`, descriptions omitted, as the
// `omit_skill_descriptions` feature leaves them by default), against which the aliased table's overhead is priced.
const UNALIASED_INTRO =
  "A skill is a set of instructions provided through a `SKILL.md` source. Below is the list of skills that can be " +
  "used. Each entry includes a name and source locator. `file` locators are on the host filesystem, `executor " +
  "package` locators are owned by their execution environment, `cloud package` locators are opaque package " +
  "identifiers, and `custom resource` locators use their provider's access mechanism.";

const SKILLS_HEADING = "## Skills";

const ROOTS_HEADING = "### Skill roots";

const LIST_HEADING = "### Available skills";

/** The token budget Codex renders the listing under, and where it came from, as a refusal names it. */
export interface ListingBudget {
  readonly tokens: bigint;
  readonly source: string;
}

/** One listed skill: its row under the roots table, and its row by the full path. */
export interface ListedSkill {
  readonly aliased: string;
  readonly absolute: string;
}

/** Codex's bytes a token (`APPROX_BYTES_PER_TOKEN`, `utils/string/src/truncate.rs`), the one conversion its estimates and budgets share (`approx_bytes_for_tokens`). */
export const BYTES_PER_TOKEN = 4n;

/** Codex's token estimate of a byte count (`approx_tokens_from_byte_count`, `utils/string/src/truncate.rs`): the bytes over four, rounded up. */
export function approximateTokens(bytes: bigint): bigint {
  return (bytes + BYTES_PER_TOKEN - 1n) / BYTES_PER_TOKEN;
}

/** The estimate of a text, its UTF-8 bytes counted (`approx_token_count`). */
export function textTokens(text: string): bigint {
  return approximateTokens(BigInt(Buffer.byteLength(text)));
}

// A row's cost (`metadata_line_cost`): the row with its newline.
function rowCost(rows: readonly string[]): bigint {
  return rows.reduce((sum, row) => sum + textTokens(`${row}\n`), 0n);
}

// A body without rows as `render_available_skills_body` lays it, priced whole.
function bodyCost(lines: readonly string[]): bigint {
  return textTokens(`\n${lines.join("\n")}\n`);
}

/**
 * Checks that Codex renders the aliased listing whole under `budget`: the roots table costs its body over the
 * full-path body's (`aliased_metadata_overhead_cost`, nothing below zero), the rows the rest; where the full-path
 * listing also fits whole, Codex takes the cheaper (`aliased_render_is_better`).
 *
 * @param intro - the aliased layout's intro line, as the profile's exemplar carries it
 * @param roots - the roots table's rows, and `skills` the entries' rows in Codex's order
 * @param budget - the token budget, from `skillsBudget`
 * @throws {Error} a listing Codex would spell by full paths or trim, named with its costs and the budget
 */
export function checkListing(
  intro: string,
  roots: readonly string[],
  skills: readonly ListedSkill[],
  { tokens: budget, source }: ListingBudget,
): void {
  if (skills.length === 0) return;

  const aliasedBody = bodyCost([SKILLS_HEADING, intro, ROOTS_HEADING, ...roots, LIST_HEADING]);
  const absoluteBody = bodyCost([SKILLS_HEADING, UNALIASED_INTRO, LIST_HEADING]);
  const overhead = aliasedBody > absoluteBody ? aliasedBody - absoluteBody : 0n;
  const aliased = rowCost(skills.map((skill) => skill.aliased));
  const absolute = rowCost(skills.map((skill) => skill.absolute));
  const aliasedWhole = overhead < budget && aliased <= budget - overhead;
  const absoluteWhole = absolute <= budget;
  if (aliasedWhole && (!absoluteWhole || overhead + aliased < absolute)) return;

  const costs = `the listing costs ${overhead + aliased} tokens under its roots table and ${absolute} by full paths against the ${budget} Codex gives it (${source})`;
  if (absoluteWhole) {
    throw new Error(
      `${costs}; Codex then lists the skills by their full paths, a layout the derivation does not render, so use --live`,
    );
  }

  throw new Error(
    `${costs}; Codex then omits rows, which the derivation does not render, so use --live`,
  );
}
