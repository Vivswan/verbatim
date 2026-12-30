// The updates a turn's context is made of and how they become items: a port of `merge_world_state_updates`
// (`context_manager/updates.rs` at rust-v0.179.0), each placement Codex gives an update (`Placement` in
// `context/world_state/mod.rs`) and the tool catalog's updates under theirs.
import { partitionBy } from "@thi.ng/transducers";
import { v7 } from "uuid";
import type { Profile } from "../../../profile/store/records.ts";
import { isJsonObject } from "../../../shared/json.ts";
import { COMMAND_SESSIONS_KIND, type InjectedKind } from "../harness/records.ts";
import type { Minted, OriginatedItem } from "../request/passthrough.ts";
import { matchesMarked } from "../request/settings.ts";
import { type CatalogBlockKind, type CatalogUpdate, exposesTool } from "./catalog.ts";

/** The tools declaration item of the Responses Lite route, and the prefix of its id. */
export const DECLARATION_TYPE = "additional_tools";
export const DECLARATION_ID = "at";

// Where each of the catalog's text updates goes (`top_level_tools.rs`): the hint a prefix item and the notice a
// standalone fragment, each a message of its own; the namespace instructions a mergeable developer fragment.
const CATALOG_PLACEMENTS = {
  tools_update_hint: "standalone",
  tools_removed: "standalone",
  namespace_instructions: "mergeable",
} as const;

/** The command sessions fragment Codex renders anew on a resumed turn that retains one (`command_sessions.rs`). */

/** One block Codex injects at a turn: its text and its kind, a harness block's, the tool catalog's, or the command sessions'. */
export interface Block {
  readonly kind: InjectedKind | CatalogBlockKind | typeof COMMAND_SESSIONS_KIND;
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
  if (!retainsSessions(history)) return undefined;
  if (!exposesWriteStdin(profile)) {
    throw new Error(
      "the history retains a <command_sessions> fragment and the profile's catalog declares neither exec nor write_stdin, so whether Codex notes write_stdin unavailable in the block it renders anew is unmeasured; use --live",
    );
  }

  const [open, close] = COMMAND_SESSIONS_MARKERS;

  return { kind: COMMAND_SESSIONS_KIND, text: `${open}none${close}` };
}

// Whether the history as sent retains a command sessions fragment: a developer message whose text part carries
// the markers.
function retainsSessions(history: readonly OriginatedItem[]): boolean {
  return history.some(
    (entry) =>
      entry.item.type === "message" &&
      entry.item.role === "developer" &&
      Array.isArray(entry.item.content) &&
      entry.item.content.some(
        (part) =>
          isJsonObject(part) &&
          part.type === "input_text" &&
          typeof part.text === "string" &&
          matchesMarked(part.text, COMMAND_SESSIONS_MARKERS),
      ),
  );
}

// Whether the profile's catalog exposes `write_stdin` to the model: the declaration's default namespace and the
// live body's own tools, read as `exposes_tool` reads them (catalog.ts).
function exposesWriteStdin(profile: Profile): boolean {
  const input = Array.isArray(profile.request.turn.input) ? profile.request.turn.input : [];
  const declaration = input.flatMap((item) =>
    isJsonObject(item) && item.type === DECLARATION_TYPE && Array.isArray(item.tools)
      ? item.tools.filter(isJsonObject)
      : [],
  );
  const tools = Array.isArray(profile.request.turn.tools) ? profile.request.turn.tools : [];

  return exposesTool(declaration, tools.filter(isJsonObject), WRITE_STDIN);
}
