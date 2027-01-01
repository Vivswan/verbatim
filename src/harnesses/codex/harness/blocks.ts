// The harness blocks a rollout text can be, by the one rule the reader, the walk, and the writer share: whose
// text it is (never the model's), whether its line retains a source (a person's text always does), and the text
// itself (the base instructions, else a block by its opening). A leaf of the plug-in, so every module reads the
// same admission and none re-derives it.

import { Record } from "effect";
import type { InjectedKind } from "./records.ts";

/** The mark of the base instructions part, the one kind no opening names. */
export const BASE_INSTRUCTIONS: InjectedKind = "base_instructions";

/** The tag a skills block closes on (`SKILLS_INSTRUCTIONS_CLOSE_TAG`), the host's and the selected environment's alike. */
export const SKILLS_INSTRUCTIONS_CLOSE = "</skills_instructions>";

const AGENTS_HEADING = "# AGENTS.md instructions";

// The selected environment's skills section writes under the host skills' tags (`SKILLS_INSTRUCTIONS_OPEN_TAG`
// in `ext/skills/src/world_state.rs`), so a text opening on them reads as the host's, listed first.
/** The tag a skills block opens on, the host's and the selected environment's alike. */
export const SKILLS_INSTRUCTIONS_OPEN = "<skills_instructions>";

/** The text each block kind with an opening opens with. */
const INJECTED_OPENINGS: Record.ReadonlyRecord<OpeningKind, string> = {
  skills_instructions: SKILLS_INSTRUCTIONS_OPEN,
  selected_skills: SKILLS_INSTRUCTIONS_OPEN,
  permissions_instructions: "<permissions instructions>",
  tools: "<tools>",
  agents_md: AGENTS_HEADING,
  environment_context: "<environment_context>",
  multi_agent_role: "<multi_agent_role>",
  multi_agent_mode: "<multi_agent_mode>",
};

// The openings in the literal's order, which is the order a text is held to them in.
const INJECTED_PREFIXES = Record.toEntries(INJECTED_OPENINGS);

// Codex's AGENTS.md heading, bare or `for <directory>`, then the INSTRUCTIONS tag (`user_instructions.rs`).
const AGENTS_BLOCK = /^# AGENTS\.md instructions( for [^\n]*)?\n\n<INSTRUCTIONS>\n/;

/** The block kinds that open on a text: every injected kind but the base instructions and the developer instructions, which open on nothing. */
type OpeningKind = Exclude<InjectedKind, "base_instructions" | "developer_instructions">;

/** What decides whether a part may be a harness block at all: whose item it is, whether its line retains a source, its text. */
export interface BlockCandidate {
  readonly assistant: boolean;
  readonly retained: boolean;
  readonly text: string | undefined;
}

/** A block candidate with the base text the file carries, by which the base instructions are told from a block. */
export interface BlockInput extends BlockCandidate {
  readonly baseText: string | undefined;
}

/**
 * The one admission every block rule shares: never the model's output, never a line with a retained source (a
 * person's text always carries one), and a text alone.
 */
export function blockEligible(
  candidate: BlockCandidate,
): candidate is BlockCandidate & { readonly text: string } {
  return !candidate.assistant && !candidate.retained && candidate.text !== undefined;
}

/**
 * The harness block a part is: nothing where the admission fails, else the base instructions when the text is
 * them, else the block whose opening the text has (the AGENTS.md block by its whole heading form); undefined for
 * a person's text. A written block reads back as one only while its text keeps that opening.
 */
export function blockKind(input: BlockInput): InjectedKind | undefined {
  if (!blockEligible(input)) return undefined;

  const { text } = input;
  if (text === input.baseText) return BASE_INSTRUCTIONS;

  const kind = INJECTED_PREFIXES.find(([, prefix]) => text.startsWith(prefix))?.[0];

  return kind === "agents_md" && !AGENTS_BLOCK.test(text) ? undefined : kind;
}

/** The text a harness block of `kind` opens with, by which the reader, the writer, and the derivation know it; the developer instructions open on nothing (`DeveloperInstructions::type_markers`). */
export function injectedOpening(kind: OpeningKind): string {
  return INJECTED_OPENINGS[kind];
}
