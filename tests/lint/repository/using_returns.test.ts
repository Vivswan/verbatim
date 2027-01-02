// A `using` or `await using` declaration disposes its resource when its scope exits, and `return f()` exits with f's
// promise pending, so f's work runs against a disposed resource (a profile's listing read did, once); `return await
// f()` holds the scope until it settles. So a thenable handed out of a `using` scope is awaited there; the installed
// typescript's checker says which returns hand one back.
//
// The reading covers the forms the census found: a bare expression, an await, a cast, a short-circuit, a conditional
// expression, and a type parameter by its constraint; other type forms are not read.
//
// The checker is the installed typescript's server, a child over stdio pipes, and a reply it loses would hold the
// test open past its case with the server alive: so the reading runs under a bound, and on expiry the children this
// case spawned are ended before the refusal names the root.
import { expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import { TimeoutError, withTimeout } from "es-toolkit";
import { type Node, NodeFlags, SyntaxKind } from "typescript/ast";
import {
  isAwaitExpression,
  isBinaryExpression,
  isBlock,
  isConditionalExpression,
  isForOfStatement,
  isForStatement,
  isFunctionLike,
  isModuleBlock,
  isParenthesizedExpression,
  isReturnStatement,
  isSourceFile,
  isVariableDeclarationList,
  isVariableStatement,
} from "typescript/ast/is";
import { API, type Checker, type Type } from "typescript/async";
import { messageOf } from "../../../src/shared/error.ts";
import { isRunning } from "../../../src/shared/temp.ts";
import {
  endTree,
  liveChildren,
  PROC_CHILDREN,
  PROCFS,
  procState,
  SHIPPED_RUNTIME,
} from "../../helpers/host/child.ts";
import { CHILD_CAP, scaled } from "../../helpers/host/constants.ts";
import { layUnder } from "../../helpers/host/fs.ts";

// The checker is a child of this process, under the case's cap; the controls lay trees of their own.
setDefaultTimeout(CHILD_CAP);

// Three levels up: this file sits in tests/lint/repository/.
const REPO_ROOT = resolve(import.meta.dir, "..", "..", "..");

// The project file at a root, whose `include` names the files read.
const CONFIG = "tsconfig.json";

// The member every thenable has; its presence on a returned type is what the checker is asked.
const THEN = "then";

// The share of the case's cap the checker has to answer in.
const ANSWER_SHARE = 0.75;

// What the checker has to answer in, in ms.
const ANSWER_BOUND = Math.round(CHILD_CAP * ANSWER_SHARE);

// What the rest of the cap leaves to end the server's tree and refuse, in ms.
const END_BOUND = CHILD_CAP - ANSWER_BOUND;

// The control's bound over a server that never answers: room for the stand-in's shell to start its child.
const STALL_BOUND = scaled(2_000);

// The control's server: a shell that reads no request and answers none.
const STAND_IN = "server.sh";

// The runtime held on a timer, ten minutes should no end reach it; the unit tier's PATH carries it and the shell.
const HELD = `${SHIPPED_RUNTIME} -e 'setTimeout(() => {}, 600000)'`;

// Without a /proc child listing, the stand-in must be one process.
const STAND_IN_SCRIPT = PROC_CHILDREN
  ? `#!/bin/sh\n${HELD} &\nwait\n`
  : `#!/bin/sh\nexec ${HELD}\n`;

// How the refusal names what the end reached: the shell and its child, or the one process.
const ENDED_PIDS = PROC_CHILDREN ? /\(pids (\d+), (\d+)\)$/ : /\(pids (\d+)\)$/;

// How procState reads a process ended by SIGKILL: reaped and gone, or not yet reaped.
const KILLED = /^(gone from \/proc|Z \(signal 9\))/;

// `??` and `||` hand back either operand; `&&` hands back a thenable only on the right, a thenable being truthy.
const EITHER_OPERAND: ReadonlySet<SyntaxKind> = new Set([
  SyntaxKind.QuestionQuestionToken,
  SyntaxKind.BarBarToken,
]);
const RIGHT_OPERAND = SyntaxKind.AmpersandAmpersandToken;

/** One planted line, and the type named at it when the line hands back a thenable unawaited. */
type PlantedLine = readonly [text: string, unawaited: string | undefined];

// The control's file: a named line hands back a thenable unawaited after a `using` of its function.
const FORMS: readonly PlantedLine[] = [
  ["declare function work(): Promise<number>;", undefined],
  ["declare function count(): number;", undefined],
  ["declare function anything(): unknown;", undefined],
  ["declare function resource(): Disposable;", undefined],
  ["declare function resources(): Disposable[];", undefined],
  ["declare function asyncResource(): Promise<AsyncDisposable>;", undefined],
  ["declare function read(input: number): Promise<number>;", undefined],
  ["export async function callPending(): Promise<number> {", undefined],
  ["  using held = resource();", undefined],
  ["  return work();", "Promise<number>"],
  ["}", undefined],
  ["export async function namePending(): Promise<number> {", undefined],
  ["  await using held = await asyncResource();", undefined],
  ["  const promise = work();", undefined],
  ["  return promise;", "Promise<number>"],
  ["}", undefined],
  ["export async function armPending(): Promise<number | undefined> {", undefined],
  ["  using held = resource();", undefined],
  ["  return count() > 0 ? work() : undefined;", "Promise<number>"],
  ["}", undefined],
  ["export async function armBesideUnknown(): Promise<unknown> {", undefined],
  ["  using held = resource();", undefined],
  ["  return count() > 0 ? anything() : work();", "Promise<number>"],
  ["}", undefined],
  ["export async function castPending(): Promise<number> {", undefined],
  ["  using held = resource();", undefined],
  ["  return anything() as Promise<number>;", "Promise<number>"],
  ["}", undefined],
  ["export async function fallbackPending(cached: unknown): Promise<unknown> {", undefined],
  ["  using held = resource();", undefined],
  ["  return cached ?? work();", "Promise<number>"],
  ["}", undefined],
  ["export async function gatedPending(): Promise<number | false> {", undefined],
  ["  using held = resource();", undefined],
  ["  return count() > 0 && work();", "Promise<number>"],
  ["}", undefined],
  ["export function syncPending(): Promise<number> {", undefined],
  ["  using held = resource();", undefined],
  ["  return work();", "Promise<number>"],
  ["}", undefined],
  ["export async function blockPending(): Promise<number> {", undefined],
  ["  using held = resource();", undefined],
  ["  if (count() > 0) {", undefined],
  ["    return work();", "Promise<number>"],
  ["  }", undefined],
  ["  return 0;", undefined],
  ["}", undefined],
  ["export async function argumentAwaited(): Promise<number> {", undefined],
  ["  using held = resource();", undefined],
  ["  return read(await work());", "Promise<number>"],
  ["}", undefined],
  ["export async function loopPending(): Promise<number> {", undefined],
  ["  for (using held of resources()) {", undefined],
  ["    return work();", "Promise<number>"],
  ["  }", undefined],
  ["  return 0;", undefined],
  ["}", undefined],
  ["export function viaCallback<T extends number | Promise<number>>(run: () => T): T {", undefined],
  ["  using held = resource();", undefined],
  ["  return run();", "number | Promise<number>"],
  ["}", undefined],
  [
    "export function viaConditional<T>(run: () => T extends string ? Promise<number> : number) {",
    undefined,
  ],
  ["  using held = resource();", undefined],
  ["  return run();", "number | Promise<number>"],
  ["}", undefined],
  [
    "export function unionPending<T extends number | Promise<number>, U>(run: () => T | U): T | U {",
    undefined,
  ],
  ["  using held = resource();", undefined],
  ["  return run();", "T | U"],
  ["}", undefined],
  ["export async function awaited(): Promise<number> {", undefined],
  ["  using held = resource();", undefined],
  ["  return await work();", undefined],
  ["}", undefined],
  ["export async function castAwaited(): Promise<number> {", undefined],
  ["  using held = resource();", undefined],
  ["  return (await work()) as number;", undefined],
  ["}", undefined],
  ["export async function syncCall(): Promise<number> {", undefined],
  ["  using held = resource();", undefined],
  ["  return count();", undefined],
  ["}", undefined],
  ["export async function beforeUsing(): Promise<number> {", undefined],
  ["  if (count() === 0) return work();", undefined],
  ["  using held = resource();", undefined],
  ["  return await work();", undefined],
  ["}", undefined],
  ["export async function scopeClosed(): Promise<number> {", undefined],
  ["  {", undefined],
  ["    using held = resource();", undefined],
  ["    count();", undefined],
  ["  }", undefined],
  ["  return work();", undefined],
  ["}", undefined],
  ["export async function ownScope(): Promise<number> {", undefined],
  ["  using held = resource();", undefined],
  ["  const later = async () => {", undefined],
  ["    return work();", undefined],
  ["  };", undefined],
  ["  return await later();", undefined],
  ["}", undefined],
  ["export async function* generated(): AsyncGenerator<number, number> {", undefined],
  ["  using held = resource();", undefined],
  ["  yield 1;", undefined],
  ["  return work();", undefined],
  ["}", undefined],
];

// The scratch project reads the one file under the repository's strictness, no types package looked up.
const SCRATCH_CONFIG = JSON.stringify({
  compilerOptions: {
    noEmit: true,
    strict: true,
    target: "esnext",
    module: "esnext",
    moduleResolution: "bundler",
    types: [],
  },
  include: ["src"],
});

/** What holds at a point of a function body: whether a `using` stands before it, and whether the function is an async generator. */
interface Scope {
  readonly held: boolean;
  readonly generator: boolean;
}

/** The statements a node runs in order, where a `using` among them holds every statement after it; a case clause takes a `using` only inside a block. */
function statementsOf(node: Node): readonly Node[] | undefined {
  if (isSourceFile(node) || isBlock(node) || isModuleBlock(node)) return node.statements;

  return undefined;
}

/** Whether a declaration list is `using` or `await using`. */
function isUsing(node: Node | undefined): boolean {
  return (
    node !== undefined && isVariableDeclarationList(node) && (node.flags & NodeFlags.Using) !== 0
  );
}

/** Whether a loop's head declares with `using`, which holds the loop's body. */
function loopHolds(node: Node): boolean {
  return (isForOfStatement(node) || isForStatement(node)) && isUsing(node.initializer);
}

/** Whether a function is an async generator, whose `return` awaits its operand. */
function isAsyncGenerator(node: Node): boolean {
  const async = node.getModifiers()?.some((entry) => entry.kind === SyntaxKind.AsyncKeyword);

  return async === true && "asteriskToken" in node && node.asteriskToken !== undefined;
}

/** Every `return <expression>` of `node`'s function that runs after a `using` of that function, in source order. */
function heldReturns(node: Node, scope: Scope, found: Node[]): void {
  if (isFunctionLike(node)) {
    // A sync function is read too: its scope closes at the return all the same, and the repair is to make it async.
    const inner: Scope = { held: false, generator: isAsyncGenerator(node) };
    node.forEachChild((child) => {
      heldReturns(child, inner, found);
    });

    return;
  }

  const statements = statementsOf(node);
  if (statements !== undefined) {
    let held = scope.held;
    for (const statement of statements) {
      heldReturns(statement, { ...scope, held }, found);
      held ||= isVariableStatement(statement) && isUsing(statement.declarationList);
    }

    return;
  }

  const below: Scope = loopHolds(node) ? { ...scope, held: true } : scope;
  if (isReturnStatement(node) && node.expression !== undefined && below.held && !below.generator) {
    found.push(node.expression);
  }
  node.forEachChild((child) => {
    heldReturns(child, below, found);
  });
}

/** The expressions a return hands back: a conditional's arms, a short-circuit's operands that can be its value, the inside of parentheses, else the expression itself (a cast keeps its asserted type). */
function handedBack(expression: Node): Node[] {
  if (isParenthesizedExpression(expression)) return handedBack(expression.expression);
  if (isConditionalExpression(expression)) {
    return [...handedBack(expression.whenTrue), ...handedBack(expression.whenFalse)];
  }
  if (isBinaryExpression(expression)) {
    const operator = expression.operatorToken.kind;
    if (EITHER_OPERAND.has(operator)) {
      return [...handedBack(expression.left), ...handedBack(expression.right)];
    }
    if (operator === RIGHT_OPERAND) return handedBack(expression.right);
  }

  return [expression];
}

/** Whether `type` is a thenable: it, or its base constraint (a type parameter's, a deferred conditional type's), has a `then` member, or a union member does. */
async function isThenable(checker: Checker, type: Type): Promise<boolean> {
  const constrained = (await checker.getBaseConstraintOfType(type)) ?? type;
  if (!constrained.isUnionType()) {
    return (await checker.getPropertyOfType(constrained, THEN)) !== undefined;
  }
  for (const part of await constrained.getTypes()) {
    if (await isThenable(checker, part)) return true;
  }

  return false;
}

/** The type of a thenable `expression` hands back without an await, as the checker prints it; none otherwise. */
async function unawaitedType(checker: Checker, expression: Node): Promise<string | undefined> {
  for (const handed of handedBack(expression)) {
    if (isAwaitExpression(handed)) continue;

    const given = await checker.getTypeAtLocation(handed);
    if (await isThenable(checker, given)) {
      return await checker.typeToString((await checker.getBaseConstraintOfType(given)) ?? given);
    }
  }

  return undefined;
}

/** A return that hands a thenable out of a `using` scope without awaiting it: where, and the type the checker gives it. */
interface UnawaitedReturn {
  readonly file: string;
  readonly line: number;
  readonly type: string;
}

/** The returns of the project at `root` that hand a thenable out of a `using` scope unawaited, as `<file>:<line> <type>`, in file order, through the server at `server` (the installed one when none). */
async function returnsOf(root: string, server: string | undefined): Promise<string[]> {
  await using api = new API({ cwd: root, tsserverPath: server });
  const config = join(root, CONFIG);
  await using snapshot = await api.createSnapshot({ openProjects: [config] });
  const project = snapshot.getConfiguredProject(config);
  if (project === undefined) throw new Error(`${config} opened no project`);

  const found: UnawaitedReturn[] = [];
  for (const name of await project.program.getSourceFileNames()) {
    const own = name.startsWith(root + sep) && !name.includes(`${sep}node_modules${sep}`);
    if (!own || name.endsWith(".d.ts")) continue;

    const file = await project.program.getSourceFile(name);
    if (file === undefined) continue;

    const returned: Node[] = [];
    heldReturns(file, { held: false, generator: false }, returned);
    for (const expression of returned) {
      const type = await unawaitedType(project.checker, expression);
      if (type === undefined) continue;

      const { line } = file.getLineAndCharacterOfPosition(expression.parent.getStart(file));
      found.push({ file: relative(root, name), line: line + 1, type });
    }
  }

  return found
    .sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line)
    .map(({ file, line, type }) => `${file}:${line} ${type}`);
}

/**
 * `returnsOf` within `bound` ms. On expiry the children this case spawned, the server and what it holds, are ended
 * and the refusal names the root, the bound and the pids ended; the reading's own promise stays with the race that
 * holds it, since a lost reply never settles it.
 */
async function unawaitedReturns(root: string, bound: number, server?: string): Promise<string[]> {
  try {
    return await withTimeout(() => returnsOf(root, server), bound);
  } catch (error) {
    if (!(error instanceof TimeoutError)) throw error;

    const deadline = Date.now() + END_BOUND;
    const ended: number[] = [];
    for (const child of liveChildren()) ended.push(...(await endTree(child, deadline)));
    const server =
      ended.length === 0
        ? "no server of this case was alive"
        : `its server was ended (pids ${ended.join(", ")})`;
    throw new Error(`${root}: the checker gave no answer within ${bound} ms; ${server}`, {
      cause: error,
    });
  }
}

test("a thenable returned from inside a using scope is awaited", async () => {
  expect(await unawaitedReturns(REPO_ROOT, ANSWER_BOUND)).toEqual([]);
});

test("the control: a planted project names each unawaited form with its type and nothing else", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-using-returns-"));
  const module = join("src", "forms.ts");
  layUnder(scratch.path, {
    [CONFIG]: SCRATCH_CONFIG,
    [module]: `${FORMS.map(([text]) => text).join("\n")}\n`,
  });

  expect(await unawaitedReturns(scratch.path, ANSWER_BOUND)).toEqual(
    FORMS.flatMap(([, unawaited], index) =>
      unawaited === undefined ? [] : [`${module}:${index + 1} ${unawaited}`],
    ),
  );
});

// The stand-in answers nothing, so the bound expires with it alive: the refusal names the root and the bound, then
// the pids the end reached as /proc listed them, the shell's and its child's or the one process's; the shell, the
// direct child whose exit the end awaited, is gone, and /proc reads each as killed where it is there to read.
test("the control: a server that never answers is ended with its tree when the bound expires, and the refusal names it", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-using-returns-"));
  const server = join(scratch.path, STAND_IN);
  layUnder(scratch.path, { [STAND_IN]: STAND_IN_SCRIPT });
  chmodSync(server, 0o755);

  const refusal: unknown = await unawaitedReturns(scratch.path, STALL_BOUND, server).then(
    () => undefined,
    (thrown: unknown) => thrown,
  );

  expect(refusal).toBeInstanceOf(Error);
  expect((refusal as Error).cause).toBeInstanceOf(TimeoutError);
  const message = messageOf(refusal);
  expect(message).toStartWith(
    `${scratch.path}: the checker gave no answer within ${STALL_BOUND} ms; its server was ended (pids `,
  );
  const ended = (ENDED_PIDS.exec(message)?.slice(1) ?? []).map(Number);
  expect(ended).toHaveLength(PROC_CHILDREN ? 2 : 1);
  const [shell] = ended;
  expect(shell).toBeDefined();
  expect(isRunning(shell)).toBe(false);
  if (PROCFS) for (const pid of ended) expect(procState(pid)).toMatch(KILLED);
});
