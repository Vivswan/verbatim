// The updates a turn's context is made of and how they become items: a port of `merge_world_state_updates`
// (`context_manager/updates.rs` at rust-v0.180.0), each placement Codex gives an update (`Placement` in
// `context/world_state/mod.rs`) and the tool catalog's updates under theirs.
import { createHash } from "node:crypto";
import { partitionBy } from "@thi.ng/transducers";
import { XMLParser } from "fast-xml-parser";
import { v7 } from "uuid";
import type { Profile } from "../../../profile/store/records.ts";
import { isJsonObject, type JsonObject } from "../../../shared/json.ts";
import { SKILLS_INSTRUCTIONS_CLOSE, SKILLS_INSTRUCTIONS_OPEN } from "../harness/blocks.ts";
import {
  COMMAND_SESSIONS_KIND,
  type InjectedKind,
  type MODEL_INSTRUCTIONS_KIND,
  type MODEL_SWITCH_KIND,
} from "../harness/records.ts";
import type { ConfiguredSettings } from "../request/settings.ts";
import type { Minted, OriginatedItem } from "../request/wire.ts";
import { trimWhiteSpace } from "../store/util.ts";
import { type CatalogBlockKind, type CatalogUpdate, exposesTool } from "./catalog.ts";
import { matchesMarked } from "./replay.ts";

// The world-state hash of a developer fragment (`WorldStateHash::from_fragment`): sha1 over the salt, then each
// component's byte count and bytes, the role before the rendered text with its CRLF line ends folded.
const FRAGMENT_SALT = "codex-world-state-fragment-v1\0";
const FRAGMENT_ROLE = "developer";

/** The tools declaration item of the Responses Lite route, and the prefix of its id. */
export const DECLARATION_TYPE = "additional_tools";
export const DECLARATION_ID = "at";

// The v2 runtime's mode fragment markers (`multi_agent_mode_instructions.rs`, `type_markers`).
const MODE_MARKERS = ["<multi_agent_mode>", "</multi_agent_mode>"] as const;

// The slots sentence of the role text (`MultiAgentRoleInstructions::Composed`, `resolve_usage_hints`): its count is
// the v2 config's thread count, the default where the home sets none, a configured `[agents]` thread limit plus one
// for the root (`resolve_multi_agent_v2_config`).
const SLOTS_SENTENCE =
  /There are (\d+) available concurrency slots, meaning that up to \1 agents can be active at once, including you\./;

// The mode the fence measured (`effective_multi_agent_mode`), as the stored world spells it: the bundled explicit
// mode, since the other selectors, the ultra effort (the proactive mode) and a `[features.multi_agent_v2]` table (a
// custom hint), refuse by name at the config (settings.ts).
const EXPLICIT_MODE = "explicitRequestOnly";

// What re-sends the environment block (`environment.rs`): the cwd and the shell under the local environment, the
// date and the zone at the top.
const ENVIRONMENT_TRIGGERS = ["cwd", "shell", "current_date", "timezone"];

const LOCAL_TRIGGERS = ["cwd", "shell"];

// The environment block's elements as Codex writes them, read back as written: no value coerced or trimmed, the
// five XML entities decoded.
const ENVIRONMENT_PARSER = new XMLParser({
  ignoreAttributes: true,
  parseTagValue: false,
  trimValues: false,
});

// The block's lines by element, as the inline render writes them (`push_optional_element`,
// `push_environment_values` in `environment.rs`), and the element a removed date leaves (measured).
const ENVIRONMENT_LINE = (tag: string): RegExp => new RegExp(`\\n *<${tag}>[^<]*</${tag}>`);

const ENVIRONMENT_TIME_UNAVAILABLE = '<current_date status="unavailable" />';

// The notices the two skills sections send in place of a listing (`ext/skills/src/world_state.rs`, each under the
// skills tags): with the listing switched off the hidden notices (`HIDDEN_HOST_SKILLS_BODY`,
// `HIDDEN_EXECUTOR_SKILLS_BODY`), the host's where its listing stood, the selected environment's after the tools
// block (its section is an extension's, registered after the built-in sections; measured in both places); with
// it on, the selected environment's, which lists nothing in the local CLI, says so (`NO_EXECUTOR_SKILLS_BODY`;
// measured on a fresh thread the writer wrote).
const HIDDEN_HOST_SKILLS = `${SKILLS_INSTRUCTIONS_OPEN}\n## Host skills update\nHost skills are not listed automatically. Explicit skill mentions can still be resolved when available.\n${SKILLS_INSTRUCTIONS_CLOSE}`;

// The update the host section draws over a stored listing when the placement lists no skill (`NO_HOST_SKILLS_BODY`).
const NO_HOST_SKILLS = `${SKILLS_INSTRUCTIONS_OPEN}\n## Host skills update\nNo host skills are currently available.\n${SKILLS_INSTRUCTIONS_CLOSE}`;

const HIDDEN_SELECTED_SKILLS = `${SKILLS_INSTRUCTIONS_OPEN}\n## Skills update\nSelected-environment skills are not listed automatically. Explicit skill mentions can still be resolved when available.\n${SKILLS_INSTRUCTIONS_CLOSE}`;

const NO_SELECTED_SKILLS = `${SKILLS_INSTRUCTIONS_OPEN}\n## Skills update\nNo selected-environment skills are currently available.\n${SKILLS_INSTRUCTIONS_CLOSE}`;

// Where each of the catalog's text updates goes (`top_level_tools.rs`): the hint a prefix item and the notice, the
// exec update and the exec removal standalone fragments, each a message of its own; the namespace instructions a
// mergeable developer fragment.
const CATALOG_PLACEMENTS = {
  tools_update_hint: "standalone",
  tools_removed: "standalone",
  namespace_instructions: "mergeable",
  exec_update: "standalone",
  exec_removed: "standalone",
} as const;

/** The world-state hash of a developer fragment's rendered text (`WorldStateHash::from_fragment`), as a stored snapshot keeps it. */
export function fragmentHash(text: string): string {
  const hash = createHash("sha1").update(FRAGMENT_SALT);
  for (const component of [FRAGMENT_ROLE, text.replaceAll("\r\n", "\n")]) {
    const bytes = Buffer.from(component, "utf8");
    const count = Buffer.alloc(8);
    count.writeBigUInt64BE(BigInt(bytes.length));
    hash.update(count).update(bytes);
  }

  return hash.digest("hex");
}

/** One block Codex injects at a turn: its text and its kind, a harness block's, the tool catalog's, the command sessions', or the model section's two. */
export interface Block {
  readonly kind:
    | InjectedKind
    | CatalogBlockKind
    | typeof COMMAND_SESSIONS_KIND
    | typeof MODEL_SWITCH_KIND
    | typeof MODEL_INSTRUCTIONS_KIND;
  readonly text: string;
}

/** One block as Codex's world state renders it, under its role. */
export interface Fragment {
  readonly role: "developer" | "user";
  readonly block: Block;
}

/** One update of the turn's context as Codex places it: an item of its own, a block that stands alone, or a block that joins the run under its role. */
export type ContextUpdate =
  | { readonly placement: "standalone" | "mergeable"; readonly fragment: Fragment }
  | { readonly placement: "item"; readonly item: OriginatedItem };

/** A run the merge made: blocks under one role, or an item of its own. */
export type MergedRun =
  | { readonly role: Fragment["role"]; readonly blocks: readonly Block[] }
  | { readonly item: OriginatedItem };

/** What the two sections render from: the profile's blocks, the stored world, the history as sent, the home's thread limit, and whether the window opens anew. */
export interface MultiAgentSources {
  readonly role: string;
  readonly mode: string;
  readonly stored: JsonObject | undefined;
  readonly history: readonly OriginatedItem[];
  readonly threadLimit: bigint | undefined;
  readonly opened: boolean;
}

/**
 * The tool catalog's updates as Codex places them (`TopLevelToolsState::render_diff`): the hint and the
 * declaration update items of their own at the front, the namespace instructions a block of the developer run,
 * the removal notice a message of its own; measured in that order before the other blocks. The declaration
 * update takes its live declaration's keys under a fresh `at_` id, its tools the changed ones.
 *
 * @throws {Error} the shape is the built-in provider's, whose passthrough on these items no probe has measured
 */
export function catalogContext(catalog: readonly CatalogUpdate[], minted: Minted): ContextUpdate[] {
  if (catalog.length > 0 && minted.shape.attributed) {
    throw new Error(
      "the stored world's tool catalog differs from the profile's under the built-in provider, whose passthrough on the catalog's items no probe has measured, so use --live",
    );
  }

  return catalog.map((update): ContextUpdate => {
    if (update.kind === "additional_tools") {
      return {
        placement: "item",
        item: {
          item: { ...update.declaration, id: `${DECLARATION_ID}_${v7()}`, tools: update.tools },
          origin: { from: "injected", kind: update.kind },
          parts: [],
          baseFragment: false,
        },
      };
    }

    return {
      placement: CATALOG_PLACEMENTS[update.kind],
      fragment: { role: "developer", block: update },
    };
  });
}

// The partition an update falls in: mergeable fragments share one under their role, every other update its own.
function partitionOf(update: ContextUpdate): string | symbol {
  return update.placement === "mergeable" ? update.fragment.role : Symbol(update.placement);
}

/**
 * A port of `merge_world_state_updates`: an item of its own closes the run before it, a standalone block is a
 * message of its own, and mergeable blocks share one run under their role until the role changes or an item
 * parts them.
 */
export function mergeUpdates(updates: readonly ContextUpdate[]): MergedRun[] {
  return [...partitionBy(partitionOf, updates)].flatMap((run): MergedRun[] => {
    const [head] = run;
    if (head === undefined) return [];
    if (head.placement === "item") return [{ item: head.item }];

    return [
      {
        role: head.fragment.role,
        blocks: run.flatMap((update) =>
          update.placement === "item" ? [] : [update.fragment.block],
        ),
      },
    ];
  });
}

// The markers of the command sessions fragment (`command_sessions.rs`), the world-state section before the
// declared tools, which Codex re-renders from the retained fragment on resume.
const COMMAND_SESSIONS_MARKERS = ["<command_sessions>", "</command_sessions>"] as const;
const WRITE_STDIN = "write_stdin";

/**
 * The command sessions block a retained fragment draws, or none.
 *
 * @throws {Error} where the catalog exposes no `write_stdin`, so the block Codex renders is unmeasured
 */
// The command sessions fragment (`command_sessions.rs`): Codex invalidates the section on resume
// (`invalidate_section("command_sessions")`, `session/mod.rs`) and, through the history diff of a window with a
// turn reference (`render_history_diff`; a window opened anew renders the full context, which has no retained
// fragment to find), renders the current state anew where the history retains the fragment: no session after a
// resume, so `none`, and `write_stdin unavailable` only where the router exposes no `write_stdin`
// (`exposes_tool`), which the catalog shows exposed directly or through exec. The section renders before every
// other, so the block leads the developer run. Measured in the fence on a planted fragment under exec.
export function sessionsBlock(
  history: readonly OriginatedItem[],
  profile: Profile,
): Block | undefined {
  if (
    !retainsFragment(history, "developer", (text) => matchesMarked(text, COMMAND_SESSIONS_MARKERS))
  )
    return undefined;
  if (!exposesWriteStdin(profile)) {
    throw new Error(
      "the history retains a <command_sessions> fragment and the profile's catalog declares neither exec nor write_stdin, so whether Codex notes write_stdin unavailable in the block it renders anew is unmeasured; use --live",
    );
  }

  const [open, close] = COMMAND_SESSIONS_MARKERS;

  return { kind: COMMAND_SESSIONS_KIND, text: `${open}none${close}` };
}

/**
 * Whether the surviving history keeps a message of `role` with an `input_text` part that `matches`, as Codex
 * reads its own history for a section's retained fragment (`render_history_diff`, world_state/mod.rs L786-801:
 * `InputText` parts alone, an output text never); a text a rollback dropped is one the model no longer sees.
 */
export function retainsFragment(
  history: readonly OriginatedItem[],
  role: "user" | "developer",
  matches: (text: string) => boolean,
): boolean {
  return history.some(
    (entry) =>
      entry.item.type === "message" &&
      entry.item.role === role &&
      (Array.isArray(entry.item.content) ? entry.item.content : []).some(
        (part) =>
          isJsonObject(part) &&
          part.type === "input_text" &&
          typeof part.text === "string" &&
          matches(part.text),
      ),
  );
}

// Whether the profile's catalog exposes `write_stdin` to the model: the declaration's default namespace and the
// live body's own tools, read as `exposes_tool` reads them (catalog.ts).
function exposesWriteStdin(profile: Profile): boolean {
  const { body } = profile.request.turn;
  const input = Array.isArray(body.input) ? body.input : [];
  const declaration = input.flatMap((item) =>
    isJsonObject(item) && item.type === DECLARATION_TYPE && Array.isArray(item.tools)
      ? item.tools.filter(isJsonObject)
      : [],
  );
  const tools = Array.isArray(body.tools) ? body.tools : [];

  return exposesTool(declaration, tools.filter(isJsonObject), WRITE_STDIN);
}

// The environment block's elements by name, from one parse: each value whole, its entities decoded.
function environmentValues(block: string): Record<string, string> {
  const parsed: unknown = ENVIRONMENT_PARSER.parse(block);
  const context = isJsonObject(parsed) ? parsed.environment_context : undefined;

  return Object.fromEntries(
    Object.entries(isJsonObject(context) ? context : {}).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );
}

// The block with the named elements' lines taken out.
// fast-xml-parser's XMLBuilder re-spells what it parsed: the `<current_date status="unavailable" />` line comes back
// without its space or as an open-and-close pair, where the block must stay byte for byte what Codex sends.
function withoutLines(block: string, tags: readonly string[]): string {
  return tags.reduce((text, tag) => text.replace(ENVIRONMENT_LINE(tag), ""), block);
}

// The block as the time switch leaves it (`environment.rs`): off, the timezone line goes and the date line goes
// too, or gives way to `<current_date status="unavailable" />` where the stored snapshot had a date
// (`current_date_removed`; measured so on a thread whose cwd had moved).
function timedEnvironment(block: string, time: boolean, previousDate: boolean): string {
  if (time) return block;

  const dated = withoutLines(block, ["timezone"]);
  if (!previousDate) return withoutLines(dated, ["current_date"]);

  return dated.replace(
    ENVIRONMENT_LINE("current_date"),
    (line) => `\n${line.slice(1, line.indexOf("<"))}${ENVIRONMENT_TIME_UNAVAILABLE}`,
  );
}

/**
 * The environment block Codex sends (`environment.rs`): the filled exemplar as the time switch leaves it, when the
 * rollout kept no environment or one of the triggers moved since; the stored values sit beside the cwd under
 * `environments.local`, raw, where the block spells them XML-escaped. A turn-level move alone (the date, the zone)
 * re-sends the block without its cwd and shell lines, which the standing environment entry does not repeat
 * (`updates` empty, `legacy_single` rendering none); from the source, no fenced run having resumed on another day.
 */
export function environmentDelta(
  configured: ConfiguredSettings,
  stored: JsonObject | undefined,
  exemplar: string,
): string | undefined {
  const was = stored?.environments;
  const known = isJsonObject(was) ? was : undefined;
  const block = timedEnvironment(
    exemplar,
    configured.environmentTime,
    typeof known?.current_date === "string",
  );
  if (known === undefined) return block;

  const local =
    isJsonObject(known.environments) && isJsonObject(known.environments.local)
      ? known.environments.local
      : {};
  const spelled = environmentValues(block);
  const moved = (tag: string): boolean =>
    (LOCAL_TRIGGERS.includes(tag) ? local[tag] : known[tag]) !== spelled[tag];
  if (!ENVIRONMENT_TRIGGERS.some(moved)) return undefined;

  return LOCAL_TRIGGERS.some(moved) ? block : withoutLines(block, LOCAL_TRIGGERS);
}

// Whether a skills section's stored snapshot already holds no body under the listing switch as it stands, the
// state this turn would write again, which sends nothing (`skills_world_state_section` and the selected
// environment's: the previous body and switch equal).
function standsAlready(snapshot: JsonObject, listing: boolean): boolean {
  return (
    snapshot.includeInstructions === listing &&
    (snapshot.body === undefined || snapshot.body === null)
  );
}

/** What the host skills section lists this turn: the listing under `skills.include_instructions`, nothing to list under it, or the setting off. */
export type HostListing =
  | { readonly kind: "listed"; readonly text: string }
  | { readonly kind: "empty" }
  | { readonly kind: "hidden" };

/**
 * The host skills block a turn sends, where the host listing stands (before the permissions block). A listing is
 * sent unless the stored snapshot holds its body and a surviving developer message carries the whole tagged text:
 * the section carries a retained matcher whenever it lists anything (`host_skills_world_state_section`,
 * ext/skills/src/world_state.rs L235-255), and a history with no match reads as absent whatever the snapshot says
 * (`render_history_diff`, world_state/mod.rs L773-810). Without a listing there is no matcher and the snapshot
 * alone decides: nothing where the section has none (the host section has no legacy matcher, so a listing in the
 * history alone leaves it absent; measured on a stored listing) or already holds this state, else the no-skills
 * update where the placement lists nothing, the hidden-listing notice where `skills.include_instructions` is off.
 */
export function hostSkillsBlock(
  stored: JsonObject | undefined,
  listing: HostListing,
  history: readonly OriginatedItem[],
): Block[] {
  const snapshot = isJsonObject(stored?.host_skills) ? stored.host_skills : undefined;
  if (listing.kind !== "listed") {
    const text = listing.kind === "empty" ? NO_HOST_SKILLS : HIDDEN_HOST_SKILLS;

    return snapshot !== undefined && !standsAlready(snapshot, listing.kind === "empty")
      ? [{ kind: "skills_instructions", text }]
      : [];
  }

  // The skills state holds a flag beside its body; the body is the text the block carries, so it decides.
  const body = listing.text.slice(
    SKILLS_INSTRUCTIONS_OPEN.length,
    -SKILLS_INSTRUCTIONS_CLOSE.length,
  );
  const retained = retainsFragment(history, "developer", (text) => text.includes(listing.text));

  return snapshot?.body === body && retained
    ? []
    : [{ kind: "skills_instructions", text: listing.text }];
}

// Whether a text is a skills listing, as the selected environment's section matches a retained legacy one
// (`with_legacy_matcher` in `executor_skills_world_state_section`): the tags at its ends trimmed as Rust trims
// (White_Space), in their case.
function isSkillsListing(text: string): boolean {
  const trimmed = trimWhiteSpace(text);

  return (
    trimmed.startsWith(SKILLS_INSTRUCTIONS_OPEN) && trimmed.endsWith(SKILLS_INSTRUCTIONS_CLOSE)
  );
}

/**
 * The selected environment's skills notice a turn with a turn reference sends after the tools block: the
 * unavailable notice under `listing` (`skills.include_instructions` on, the section listing nothing in the local
 * CLI), the hidden one without it; where the section's stored snapshot is known and does not already hold that
 * state, or where no snapshot is stored and the history retains a skills listing (Unknown, `render_history_diff`);
 * nothing where the section is absent, as every section of a window opened anew is (`render_full`). Measured:
 * each notice after the tools block, the hidden one on a written thread knowing the section alone, the unavailable
 * one on a fresh thread the writer wrote, the listed skill's file absent from the placement and present alike.
 */
export function selectedSkillsNotice(
  stored: JsonObject | undefined,
  history: readonly OriginatedItem[],
  listing: boolean,
): Block | undefined {
  // A stored value of any shape is a known section (`previous.section(id)`); only an object can stand.
  const section = stored?.skills;
  const known =
    section === undefined
      ? retainsFragment(history, "developer", isSkillsListing)
      : !(isJsonObject(section) && standsAlready(section, listing));
  if (!known) return undefined;

  return { kind: "selected_skills", text: listing ? NO_SELECTED_SKILLS : HIDDEN_SELECTED_SKILLS };
}

// The multi-agent v2 runtime's two sections, ported from `context/world_state/multi_agent_usage_hint.rs` and
// `multi_agent_mode.rs` at rust-v0.180.0 and measured in the fence on v2 threads: the usage hint
// (`<multi_agent_role>`), which a turn re-sends standalone where its fingerprint moved, and the mode fragment
// (`<multi_agent_mode>`), mergeable, re-sent where the mode or the hint's fingerprint moved. A profile whose probe
// threads ran under v1 holds neither block, and a v2 thread under it is refused before this (home.ts
// refuseRestoredRuntime).

// The role text under the home's thread limit: the profile's as it stands where the home sets none, else its slots
// sentence re-counted to the limit plus one; a text with no slots sentence to re-count refuses by name.
function roleText(exemplar: string, threadLimit: bigint | undefined): string {
  if (threadLimit === undefined) return exemplar;
  if (!SLOTS_SENTENCE.test(exemplar)) {
    throw new Error(
      "the home sets the agents thread limit and the profile's multi_agent_role block carries no concurrency slots sentence to count it into, so use --live",
    );
  }
  const count = String(threadLimit + 1n);

  return exemplar.replace(
    SLOTS_SENTENCE,
    `There are ${count} available concurrency slots, meaning that up to ${count} agents can be active at once, including you.`,
  );
}

// Whether the usage hint is re-sent (`MultiAgentUsageHintState::render_diff` under `render_history_diff`): a stored
// fingerprint equal to the current one sends nothing; another sends; a stored value that is no fingerprint string
// reads as unknown and sends nothing; none sends unless the history retains the current text itself, the section's
// legacy fragment, which reads as unknown too.
function roleSent(
  stored: JsonObject | undefined,
  history: readonly OriginatedItem[],
  text: string,
  hash: string,
): boolean {
  const known = stored?.multi_agent_usage_hint;
  if (typeof known === "string") return known !== hash;
  if (known !== undefined) return false;

  return !retainsFragment(history, "developer", (candidate) => candidate === text);
}

// Whether the mode fragment is re-sent (`MultiAgentModeState::render_diff`, a section with a retained fragment
// matcher): nothing where the stored section is an object naming the explicit mode under the current hint's
// fingerprint and the history retains a mode fragment; every other state renders the current mode.
function modeSent(
  stored: JsonObject | undefined,
  history: readonly OriginatedItem[],
  hash: string,
): boolean {
  const section = stored?.multi_agent_mode;
  const retained = retainsFragment(history, "developer", (candidate) =>
    matchesMarked(candidate, MODE_MARKERS),
  );
  if (!retained || !isJsonObject(section)) return true;

  return section.mode !== EXPLICIT_MODE || section.usage_hint_hash !== hash;
}

/**
 * The usage hint and the mode fragment a turn carries, in their order: the hint an item of its own, the mode a
 * mergeable developer block after it; both on a window opened anew (`render_full`), else as the stored world and
 * the history decide.
 *
 * @throws {Error} roleText's
 */
export function multiAgentUpdates(sources: MultiAgentSources): ContextUpdate[] {
  const text = roleText(sources.role, sources.threadLimit);
  const hash = fragmentHash(text);
  const role: Block = { kind: "multi_agent_role", text };
  const mode: Block = { kind: "multi_agent_mode", text: sources.mode };
  const sendRole = sources.opened || roleSent(sources.stored, sources.history, text, hash);
  const sendMode = sources.opened || modeSent(sources.stored, sources.history, hash);

  return [
    ...(sendRole
      ? [
          {
            placement: "standalone" as const,
            fragment: { role: "developer" as const, block: role },
          },
        ]
      : []),
    ...(sendMode
      ? [{ placement: "mergeable" as const, fragment: { role: "developer" as const, block: mode } }]
      : []),
  ];
}
