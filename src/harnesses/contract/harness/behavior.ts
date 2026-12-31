// A behavior is one decision a plug-in's reader makes by the version of the harness that wrote the store: how a
// result row is read, what a compaction carries, the shape of a whole record. Its file is named by the decision and
// declares one rule per semver range of harness versions on the plug-in's line, so a line is dropped by raising the
// floor and deleting the rules the dead-rules test names, and added by closing the last rule's range and opening one
// for the new line. The writer and the derive serve the current line alone and ask no behavior.

import { gt, lt, parse, Range, satisfies, truncate } from "semver";
import { messageOf } from "../../../shared/error.ts";

// The behaviors declared on each line `lineOf` made, filled as the behavior files load: the line is the registry
// the guards walk, so a reader cannot ask a behavior they do not see.
const DECLARED = new WeakMap<Line, Behavior<unknown>[]>();

declare const MADE_BY_LINE_OF: unique symbol;

/**
 * The harness versions a plug-in reads, `floor` the oldest line through `current`, the verified version the writer
 * and the derive serve, and every behavior declared on it, in load order; `lineOf` alone makes one.
 */
export interface Line {
  readonly [MADE_BY_LINE_OF]: true;
  readonly floor: string;
  readonly current: string;
  readonly behaviors: readonly Behavior<unknown>[];
}

/** One rule of a behavior as its file declares it: its name, the semver range of harness versions it holds for, and the rule itself. */
export interface Rule<T> {
  readonly name: string;
  readonly range: string;
  readonly rule: T;
}

/** The rules of a behavior in the file's order: one at least, so a behavior always holds somewhere. */
export type Rules<T> = readonly [Rule<T>, ...Rule<T>[]];

/** One decision keyed on the harness version: the line it is declared on and its rules, in the file's order. */
export interface Behavior<T> {
  readonly name: string;
  readonly line: Line;
  readonly rules: Rules<T>;

  /**
   * The one rule holding for a store written by `version`. Above the current line it is the current line's rule:
   * the store is newer than the verified version, and `from`'s notice names both. A prerelease is read as the
   * release it leads into (0.177.0-rc.1 as 0.177.0), the build carrying that line's format.
   *
   * @throws {Error} `version` is not a semver version or is below the floor, or no rule or two rules hold at it;
   *   each names the behavior and the line
   */
  for(version: string): T;
}

/** The versions a line reads, as every refusal names them. */
export function lineClause(line: Line): string {
  if (line.floor === line.current) return `this plug-in reads ${line.current} alone`;

  return `this plug-in reads ${line.floor} through ${line.current}`;
}

/** Whether a version is inside a line, floor through current, a prerelease as its release; a text that is not a semver version is outside. */
export function withinLine(line: Line, version: string): boolean {
  const release = truncate(version, "patch");

  return release !== null && !lt(release, line.floor) && !gt(release, line.current);
}

// A line's ends are releases: `withinLine` and `for` read every version as its release, so a prerelease current
// would read its own release as above the line and refuse the line's own current.
function requireRelease(what: string, text: string): void {
  const parsed = parse(text);
  if (parsed === null) {
    throw new Error(`${what} ${JSON.stringify(text)} is not a semver version`);
  }

  if (parsed.prerelease.length > 0) {
    throw new Error(`${what} ${text} is a prerelease; a line's floor and current are releases`);
  }
}

/**
 * The line a plug-in reads, which its behavior files declare their rules on; a plug-in's `harness/lines.ts` makes
 * the one line.
 *
 * @throws {Error} the floor or the current is not a semver version or is a prerelease, or the floor is above the current
 */
export function lineOf(floor: string, current: string): Line {
  requireRelease("the line's floor", floor);
  requireRelease("the line's current", current);
  if (gt(floor, current)) {
    throw new Error(`the floor ${floor} is above the current line ${current}`);
  }

  const behaviors: Behavior<unknown>[] = [];
  // The brand is a type alone, so the record takes it here and nowhere else.
  const line = { floor, current, behaviors } as unknown as Line;
  DECLARED.set(line, behaviors);

  return line;
}

// A declared range parsed once; a text semver does not read is refused by behavior and rule name.
function parsedRange(name: string, rule: Rule<unknown>): Range {
  try {
    return new Range(rule.range);
  } catch (error) {
    throw new Error(
      `behavior ${name}, rule ${rule.name}: ${JSON.stringify(rule.range)} is not a semver range (${messageOf(error)})`,
    );
  }
}

function ruleAt<T>(
  name: string,
  line: Line,
  parsed: readonly (readonly [rule: Rule<T>, range: Range])[],
  version: string,
): T {
  const release = truncate(version, "patch");
  if (release === null) {
    throw new Error(
      `${name}: written by ${JSON.stringify(version)}, which is not a semver version; ${lineClause(line)}`,
    );
  }

  if (lt(release, line.floor)) {
    throw new Error(
      `${name}: written by ${version}, below the floor ${line.floor}; ${lineClause(line)}`,
    );
  }

  const at = gt(release, line.current) ? line.current : release;
  const holding = parsed.filter(([, range]) => satisfies(at, range)).map(([rule]) => rule);
  const [one, ...more] = holding;
  if (one === undefined) throw new Error(`${name}: no rule holds at ${at}; ${lineClause(line)}`);

  if (more.length > 0) {
    const names = holding.map((rule) => rule.name).join(", ");
    throw new Error(`${name}: ${names} hold together at ${at}; ${lineClause(line)}`);
  }

  return one.rule;
}

/**
 * Declare a behavior on a line, which keeps it among its behaviors: `rules` in the order the behavior file lists
 * them, each name once.
 *
 * @throws {Error} the line is not one `lineOf` made or already has a behavior of the name, a rule's range is not
 *   a semver range, or two rules share a name; each names the behavior
 */
export function behavior<T>(line: Line, name: string, rules: Rules<T>): Behavior<T> {
  const declared = DECLARED.get(line);
  if (declared === undefined) {
    throw new Error(`behavior ${name}: the line is not one lineOf made`);
  }

  if (declared.some((other) => other.name === name)) {
    throw new Error(`behavior ${name} is declared twice on the line`);
  }

  const names = rules.map((rule) => rule.name);
  const repeated = names.find((rule, index) => names.indexOf(rule) !== index);
  if (repeated !== undefined) {
    throw new Error(`behavior ${name} declares the rule ${repeated} twice`);
  }

  const parsed = rules.map((rule) => [rule, parsedRange(name, rule)] as const);
  const made: Behavior<T> = {
    name,
    line,
    rules,
    for: (version) => ruleAt(name, line, parsed, version),
  };
  declared.push(made);

  return made;
}
