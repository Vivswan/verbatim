// The target's structure over a translated message list, after the walk of src/request/translate.ts: the turns the
// target reads as one merged, every call answered and, toward Anthropic and chat, answered in the message right
// after its turn, Anthropic's system turns in place, its ending a user turn and its list within its limit. Each
// pass lists what it drops or moves by the caller's path through the ledger the translation hands it.
import { type FieldKey, fieldPath } from "../harnesses/contract/walk/paths.ts";
import {
  callsOrigin,
  type DialectName,
  type Message,
  type Origin,
  type Part,
  type Role,
} from "./records.ts";
import { compact, isInstructionRole } from "./util.ts";

/** The keys of a path on the request given. */
export type Keys = readonly FieldKey[];

/** A turn's kind for the passes after the walk: an instruction turn is neither a user nor an assistant one. */
export type Kind = Role | "instruction";

/** A located part's path on the request given: its message index, then its part index. */
export type LocatedPath = readonly ["messages", number, "parts", number];

/**
 * A translated part with its path on the request given, so a pass after the walk lists it by the caller's path
 * wherever it then sits.
 */
export interface Located {
  readonly part: Part;
  readonly path: LocatedPath;
  readonly origin?: Origin;
}

/**
 * A translated message as its shell and its located parts, with its index on the request given and the indices of
 * every message merged into it; the message is made once the passes after the walk are done.
 */
export interface Placed {
  readonly at: number;
  readonly shell: Omit<Message, "parts">;
  readonly parts: readonly Located[];
  readonly members: readonly number[];
}

// A call's id and the located result it claims.
interface Claim {
  readonly id: string;
  readonly result: Located;
}

// Why a result no call claims goes.
const UNPAIRED_RESULT =
  "a result answering no call before it, or a second one for a call, which this translation places nowhere";

// The dialects whose shape pairs a call with its results in the message right after the call's turn.
const PAIRING: readonly DialectName[] = ["anthropic", "openai-chat"];

// The turns each dialect's API reads as one where they are adjacent: Anthropic combines consecutive user and
// consecutive assistant messages, chat holds one assistant message per turn, Responses takes items as given.
const MERGED: { readonly [D in DialectName]: readonly Kind[] } = {
  anthropic: ["user", "assistant"],
  "openai-chat": ["assistant"],
  "openai-responses": [],
};

// The most messages the Anthropic Messages API takes.
const ANTHROPIC_MESSAGE_LIMIT = 100_000;

/** A message's kind for the passes after the walk. */
export function kindOf(shell: Omit<Message, "parts">): Kind {
  return isInstructionRole(shell.extras?.role) ? "instruction" : shell.role;
}

/** A kind's name in a diagnostic. */
export function turnName(kind: Kind): string {
  return kind === "instruction"
    ? "an instruction turn"
    : `${kind === "assistant" ? "an" : "a"} ${kind} turn`;
}

// Why a call goes in the pairing a shape requires: answered nowhere in the message right after its turn, or
// repeating an id its turn already made.
function unansweredCall(to: DialectName): string {
  return to === "openai-responses"
    ? "a call without a result after it, which the openai-responses shape requires"
    : `a call without its result in the message right after its turn, which the ${to} shape requires there`;
}

function repeatedCall(to: DialectName): string {
  return `a call repeating the id of one before it in its turn, which the ${to} shape pairs with one result`;
}

// Where a located part sits on the request given, for ordering: its message index, then its part index.
function position(located: Located): [number, number] {
  return [located.path[1], located.path[3]];
}

function byPosition(a: Located, b: Located): number {
  const [am, ap] = position(a);
  const [bm, bp] = position(b);

  return am === bm ? ap - bp : am - bm;
}

// The first of some located parts on the request given, or none.
function earliest(located: readonly Located[]): Located | undefined {
  return [...located].sort(byPosition)[0];
}

// The origin of a merged message: the first message's step, over the calls the merged parts make or answer, by the
// one rule; a first origin that names no step stands as it is.
function mergedOrigin(first: Origin | undefined, parts: readonly Located[]): Origin | undefined {
  if (first === undefined || !("step" in first)) return first;

  const calls = parts.flatMap(({ part }) => {
    if (part.type === "tool_call") return [part.id];

    return part.type === "tool_result" ? [part.call_id] : [];
  });

  const origin = callsOrigin(first.step, calls, parts.length - calls.length);

  // An action origin given stays: its action is the trajectory's id, which a translation before this one may have
  // respelled on the part.
  return origin.from === "action" && first.from === "action" ? first : origin;
}

// The index on the request given of the message a located part came from: the second key of its path.
function memberOf(located: Located): number {
  return located.path[1];
}

function isResult(located: Located): boolean {
  return located.part.type === "tool_result";
}

/** What a translation records as the passes go: a drop by path, a respelling by path, and whether a path was dropped. */
export interface Ledger {
  drop(keys: Keys, why: string): void;
  respell(keys: Keys, why: string): void;
  dropped(path: string): boolean;
}

/**
 * The target's structure over a walked message list: toward Responses one assistant message per text; adjacent
 * messages the target reads as one turn merged, before the pairing and after it; every call answered and, toward
 * Anthropic and chat, answered in the message right after its turn; Anthropic's system turns in place, its ending
 * a user turn, its list within its limit.
 */
export class Structure {
  readonly #to: DialectName;
  readonly #ledger: Ledger;

  // The results the pairing has claimed for a call, each once, and where each id's next claim starts.
  readonly #claimed = new Set<Located>();
  readonly #cursors = new Map<string, number>();

  constructor(to: DialectName, ledger: Ledger) {
    this.#to = to;
    this.#ledger = ledger;
  }

  run(walked: readonly Placed[]): readonly Placed[] {
    const paired = this.#merged(this.#paired(this.#merged(this.#split(walked))));
    const placed = this.#to === "anthropic" ? this.#placed(paired) : paired;
    this.#requireEnding(placed);

    return placed;
  }

  // Toward Responses an assistant message holds one text, as a string (its content list takes output_text items
  // the reference gives an id, or input_text ones the server refuses for an assistant), so one of several texts is
  // one message per text, in order, each under the message's origin.
  #split(walked: readonly Placed[]): Placed[] {
    if (this.#to !== "openai-responses") return [...walked];

    return walked.flatMap((entry) => {
      if (kindOf(entry.shell) !== "assistant") return [entry];

      const groups: Located[][] = [[]];
      for (const located of entry.parts) {
        const current = groups[groups.length - 1] as Located[];
        if (located.part.type === "text" && current.some(({ part }) => part.type === "text")) {
          groups.push([located]);
          continue;
        }
        current.push(located);
      }

      return groups.length === 1 ? [entry] : groups.map((parts) => ({ ...entry, parts }));
    });
  }

  // Adjacent messages the target's API reads as one turn, as one, and every other message read the same way, since
  // the pairing may have moved results in or the drops left fewer calls than its origin named: the index on the
  // request given and the origin (by the one rule over the calls the merged parts make or answer) are the earliest
  // standing part's that is a member's own, the origin a moved result's where no member part stands. Run last, this
  // pass is the one place an origin is set after the walk.
  #merged(walked: readonly Placed[]): Placed[] {
    const out: Placed[] = [];
    let run:
      | { readonly first: Placed; readonly parts: Located[]; readonly members: number[] }
      | undefined;
    const flush = (): void => {
      if (run === undefined) return;
      const { first, parts, members } = run;
      const home = earliest(parts.filter((located) => members.includes(memberOf(located))));
      const lead = home ?? parts[0];
      out.push({
        at: home === undefined ? first.at : memberOf(home),
        shell: compact({ ...first.shell, origin: mergedOrigin(lead?.origin, parts) }),
        parts,
        members,
      });
    };
    for (const entry of walked) {
      const kind = kindOf(entry.shell);
      if (
        run !== undefined &&
        kindOf(run.first.shell) === kind &&
        MERGED[this.#to].includes(kind)
      ) {
        for (const located of entry.parts) run.parts.push(located);
        for (const member of entry.members) run.members.push(member);
        continue;
      }
      flush();
      run = { first: entry, parts: [...entry.parts], members: [...entry.members] };
    }
    flush();

    return out;
  }

  // Every call answered by a result after it, each result answering the first unanswered call before it under its
  // id: a call no result answers goes, listed, for every shape. Anthropic and chat take the results of an assistant
  // turn in the user message right after it, results before any other content: a result elsewhere moves there,
  // listed, a result answering no call goes, and a call repeating an id of its turn goes.
  #paired(walked: readonly Placed[]): Placed[] {
    const pairing = PAIRING.includes(this.#to);
    const answers = this.#answers(walked);
    const claims = walked.map((entry) => this.#claims(entry, answers));
    if (pairing) {
      for (const located of [...answers.values()].flat()) {
        if (!this.#claimed.has(located)) this.#ledger.drop(located.path, UNPAIRED_RESULT);
      }
    }

    const out: Placed[] = [];
    let index = 0;
    while (index < walked.length) {
      const entry = walked[index] as Placed;
      const { kept, dropped } = claims[index] as (typeof claims)[number];
      index += 1;
      this.#pushStanding(
        out,
        entry,
        (located) => !(pairing && isResult(located)) && !dropped.has(located),
      );
      if (pairing && kindOf(entry.shell) === "assistant" && kept.length > 0) {
        index += this.#answered(out, entry, walked, index, kept);
      }
    }

    return out;
  }

  // The results of the list, in order, by the id of the call each answers (a result before its call went in the
  // walk).
  #answers(walked: readonly Placed[]): ReadonlyMap<string, readonly Located[]> {
    const results = walked.flatMap((entry) => entry.parts.filter(isResult));

    return Map.groupBy(results, ({ part }) => (part.type === "tool_result" ? part.call_id : ""));
  }

  // A message's calls with the result each claims: the first unclaimed result under its id after the call; a call
  // with none goes, listed, as does a call repeating an id of its turn toward the pairing shapes.
  #claims(
    entry: Placed,
    answers: ReadonlyMap<string, readonly Located[]>,
  ): { readonly kept: Claim[]; readonly dropped: Set<Located> } {
    const kept: Claim[] = [];
    const dropped = new Set<Located>();
    const made = new Set<string>();
    for (const located of entry.parts) {
      const { part } = located;
      if (part.type !== "tool_call") continue;
      if (PAIRING.includes(this.#to) && made.has(part.id)) {
        this.#ledger.drop(located.path, repeatedCall(this.#to));
        dropped.add(located);
        continue;
      }
      made.add(part.id);

      const result = this.#answer(answers.get(part.id) ?? [], part.id, located);
      if (result === undefined) {
        this.#ledger.drop(located.path, unansweredCall(this.#to));
        dropped.add(located);
        continue;
      }
      this.#claimed.add(result);
      kept.push({ id: part.id, result });
    }

    return { kept, dropped };
  }

  // The first result of `results` (one id's, in order) after the `call` and claimed by none; the search starts where
  // the id's last claim ended, since a call later in the list claims a later result.
  #answer(results: readonly Located[], id: string, call: Located): Located | undefined {
    let at = this.#cursors.get(id) ?? 0;
    while (at < results.length) {
      const candidate = results[at] as Located;
      if (!this.#claimed.has(candidate) && byPosition(candidate, call) > 0) {
        this.#cursors.set(id, at + 1);

        return candidate;
      }
      at += 1;
    }

    return undefined;
  }

  // The answering span of a turn, pushed after it: the user message right after the turn and, for chat, the
  // result-only user messages following it (its tool messages); the turn's results from elsewhere move into the
  // first, listed, and a new user message holds them where none follows. The number of messages the span took.
  #answered(
    out: Placed[],
    turn: Placed,
    walked: readonly Placed[],
    start: number,
    kept: readonly Claim[],
  ): number {
    const ids = kept.map(({ id }) => id);
    const span = this.#answeringSpan(walked, start, ids);
    const home = new Set(span.flatMap((member) => member.parts));
    const results = kept.map(({ result }) => result).sort(byPosition);
    for (const located of results) {
      if (!home.has(located)) this.#ledger.respell(located.path, this.#moved());
    }

    // The first message of the span stands as the answering one while any part of its own stands there; one left
    // with none (its results dropped, or moved to an earlier turn) goes like any emptied message, and the answering
    // message is then the results' own. The merge after the pairing gives either its origin.
    const [first, ...rest] = span;
    const own = (first?.parts ?? []).filter(
      (located) => !isResult(located) || results.includes(located),
    );
    const fresh = first === undefined || own.length === 0;
    if (first !== undefined && fresh) this.#pushStanding(out, first, () => false);
    const parts = [...results, ...own.filter((located) => !isResult(located))];
    out.push(
      fresh ? { at: turn.at, shell: { role: "user" }, parts, members: [] } : { ...first, parts },
    );
    for (const member of rest) this.#pushStanding(out, member, (located) => !isResult(located));

    return span.length;
  }

  // The messages of `walked` from `start` that answer a turn's `calls` in place: a user message first, then (toward
  // chat, whose tool messages follow one another, while that first message holds results alone) user messages
  // holding results for these calls alone.
  #answeringSpan(walked: readonly Placed[], start: number, calls: readonly string[]): Placed[] {
    const first = walked[start];
    if (first === undefined || kindOf(first.shell) !== "user") return [];

    const span = [first];
    const pure = first.parts.every(isResult);
    for (let at = start + 1; this.#to === "openai-chat" && pure; at += 1) {
      const next = walked[at];
      const own = next?.parts.every(
        ({ part }) => part.type === "tool_result" && calls.includes(part.call_id),
      );
      if (next === undefined || kindOf(next.shell) !== "user" || own !== true) break;

      span.push(next);
    }

    return span;
  }

  // A message with the parts the predicate keeps, or none: one the pairing's drops empty is listed, one its moves
  // empty goes in silence, since nothing of it was lost.
  #pushStanding(out: Placed[], entry: Placed, keep: (located: Located) => boolean): void {
    const parts = entry.parts.filter(keep);
    if (parts.length > 0) {
      out.push({ ...entry, parts });
      return;
    }

    // A merged message goes member by member: one whose own parts the drops took is listed, one whose parts only
    // moved goes in silence.
    const lost = new Set<number>();
    for (const located of entry.parts) {
      if (this.#ledger.dropped(fieldPath(...located.path))) lost.add(memberOf(located));
    }
    for (const at of entry.members) {
      if (!lost.has(at)) continue;

      this.#ledger.drop(
        ["messages", at],
        `none of its parts would stand in the ${this.#to} shape, so it goes whole`,
      );
    }
  }

  #moved(): string {
    return `a result moved to the message right after its call's turn, which the ${this.#to} shape requires there`;
  }

  // Anthropic takes a system turn among the messages right after a user turn, ending the list or right before an
  // assistant turn (and after a server tool result, which the neutral form has no kind for); consecutive system
  // turns are judged as one. A run anywhere else goes, each turn listed.
  #placed(walked: readonly Placed[]): Placed[] {
    const out: Placed[] = [];
    let index = 0;
    while (index < walked.length) {
      const entry = walked[index] as Placed;
      if (entry.shell.extras?.role !== "system") {
        out.push(entry);
        index += 1;
        continue;
      }

      let end = index;
      while (walked[end]?.shell.extras?.role === "system") end += 1;
      const before = out.at(-1)?.shell;
      const after = walked[end]?.shell;
      const opens =
        before !== undefined && before.role === "user" && before.extras?.role !== "system";
      const closes = after === undefined || after.role === "assistant";
      for (const run of walked.slice(index, end)) {
        if (opens && closes) {
          out.push(run);
          continue;
        }
        this.#ledger.drop(
          ["messages", run.at],
          "an instruction turn out of the position this translation places one in: right after a user turn, ending the list or right before an assistant turn",
        );
      }
      index = end;
    }

    return out;
  }

  // What the Anthropic shape refuses of the list as a whole: a conversation ending with an assistant turn (a prefill
  // its newer models reject), and more messages than it takes.
  #requireEnding(placed: readonly Placed[]): void {
    if (this.#to !== "anthropic") return;

    const last = placed.at(-1);
    if (last !== undefined && last.shell.role === "assistant") {
      throw new Error(
        `the anthropic shape refuses a conversation ending with an assistant turn, which messages[${last.at}] is`,
      );
    }
    if (placed.length > ANTHROPIC_MESSAGE_LIMIT) {
      throw new Error(
        `the anthropic shape takes ${ANTHROPIC_MESSAGE_LIMIT} messages at most, and the request carries ${placed.length}`,
      );
    }
  }
}
