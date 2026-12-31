// VERBATIM_TEST_CAP_SCALE reaches a test's cap only through `scaled` (tests/helpers/host/constants.ts), and a
// per-test timeout argument beats the file's setDefaultTimeout, so a bare number in a timeout slot held its figure
// under load, five times over. The span is the number, so `// biome-ignore lint/plugin/noLiteralTimeout: <reason>`
// sits on the line above it. biome.local.jsonc scopes the rule to tests/, and tests/lint/calls/no_literal_timeout.test.ts
// plants each form.
import {
  type AnyJsAstNode,
  type AnyJsCallArgument,
  type AnyJsExpression,
  type AnyJsObjectMember,
  ast,
  defineRule,
  type JsReferenceIdentifier,
  registerDiagnostic,
  type SemanticModel,
} from "@biomejs/runtime/plugin";

// The diagnostic, naming the repair and the exemption.
const MESSAGE =
  "a bare number as a test's timeout never scales under VERBATIM_TEST_CAP_SCALE: pass it through scaled or a cap of tests/helpers/host/constants.ts, or exempt it with `// biome-ignore lint/plugin/noLiteralTimeout: <reason>` on the line above the number";

// A test's options sit second or third: bun takes (label, fn, options) and (label, options, fn).
const TEST_SLOTS: readonly number[] = [1, 2];

// A hook's options sit second: (fn, options).
const HOOK_SLOTS: readonly number[] = [1];

// setDefaultTimeout takes the milliseconds alone.
const SETTER_SLOTS: readonly number[] = [0];

// Every registration that takes a timeout, with its slots; named bare, or as a member of any object.
const REGISTRATIONS: ReadonlyMap<string, readonly number[]> = new Map([
  ["test", TEST_SLOTS],
  ["it", TEST_SLOTS],
  ["beforeAll", HOOK_SLOTS],
  ["beforeEach", HOOK_SLOTS],
  ["afterAll", HOOK_SLOTS],
  ["afterEach", HOOK_SLOTS],
  ["aroundEach", HOOK_SLOTS],
  ["aroundAll", HOOK_SLOTS],
  ["onTestFinished", HOOK_SLOTS],
  ["onTestFailed", HOOK_SLOTS],
  ["setDefaultTimeout", SETTER_SLOTS],
]);

// describe and suite take no timeout, and nothing registers through them.
const WITHOUT_TIMEOUT = new Set(["describe", "suite"]);

// extend, override, and scoped register nothing at their own call; the test each returns does.
const FIXTURES = new Set(["extend", "override", "scoped"]);

// The operators of arithmetic over literals; a comparison is no number.
const ARITHMETIC = new Set(["+", "-", "*", "/"]);

// A chain of names ends here: `const A = B; const B = A;` would otherwise loop.
const HOPS = 8;

// The timeout member's name, bare or quoted.
const TIMEOUT_KEY = /^["']?timeout["']?$/;

/** The timeout slots of the registration `callee` names, bare, as a member, or behind a modifier or a template tag. */
function registrationSlots(
  callee: AnyJsExpression | undefined,
  atCall: boolean,
): readonly number[] | undefined {
  if (callee === undefined) return undefined;

  switch (callee.kind) {
    case "JS_IDENTIFIER_EXPRESSION":
      return REGISTRATIONS.get(callee.name?.text ?? "");
    case "JS_STATIC_MEMBER_EXPRESSION": {
      const member = callee.member?.text ?? "";
      const own = REGISTRATIONS.get(member);
      if (own !== undefined) return own;
      if (WITHOUT_TIMEOUT.has(member) || (atCall && FIXTURES.has(member))) return undefined;

      return registrationSlots(callee.object, false);
    }
    case "JS_CALL_EXPRESSION":
      return registrationSlots(callee.callee, false);
    case "JS_TEMPLATE_EXPRESSION":
      return registrationSlots(callee.tag, false);
    default:
      return undefined;
  }
}

/** Whether `expression` is a number the scale cannot reach: a literal, arithmetic of literals, or a name declared to one. */
function isBare(
  expression: AnyJsExpression | undefined,
  model: SemanticModel,
  hops: number,
): boolean {
  if (expression === undefined || hops > HOPS) return false;

  switch (expression.kind) {
    case "JS_NUMBER_LITERAL_EXPRESSION":
      return true;
    case "JS_PARENTHESIZED_EXPRESSION":
      return isBare(expression.expression, model, hops);
    case "JS_BINARY_EXPRESSION":
      return (
        ARITHMETIC.has(expression.operatorToken ?? "") &&
        isBare(expression.left, model, hops) &&
        isBare(expression.right, model, hops)
      );
    case "JS_IDENTIFIER_EXPRESSION":
      return isDeclaredBare(expression.name, model, hops);
    default:
      return false;
  }
}

/** Whether `reference` resolves to a variable declared to a bare number; a parameter, an import, or a pattern is none. */
function isDeclaredBare(
  reference: JsReferenceIdentifier | undefined,
  model: SemanticModel,
  hops: number,
): boolean {
  if (reference === undefined) return false;
  const declarator = model.binding(reference)?.syntax().parent;
  if (declarator?.kind !== "JS_VARIABLE_DECLARATOR") return false;

  return isBare(declarator.initializer?.expression, model, hops + 1);
}

/** The bare `timeout` of an options object: a member's value, or a shorthand name declared to one. */
function bareTimeoutMember(
  members: readonly AnyJsObjectMember[],
  model: SemanticModel,
): AnyJsAstNode | undefined {
  for (const member of members) {
    if (member.kind === "JS_PROPERTY_OBJECT_MEMBER") {
      const named =
        member.name?.kind === "JS_LITERAL_MEMBER_NAME" && TIMEOUT_KEY.test(member.name.text);
      if (named && isBare(member.value, model, 0)) return member.value;
    }
    if (member.kind !== "JS_SHORTHAND_PROPERTY_OBJECT_MEMBER") continue;
    if (member.name?.text === "timeout" && isDeclaredBare(member.name, model, 0))
      return member.name;
  }

  return undefined;
}

/** The bare number a timeout slot holds: the argument itself, or the `timeout` of an options object there. */
function bareTimeout(
  slot: AnyJsCallArgument | undefined,
  model: SemanticModel,
): AnyJsAstNode | undefined {
  if (slot === undefined || slot.kind === "JS_SPREAD") return undefined;
  if (slot.kind === "JS_OBJECT_EXPRESSION") return bareTimeoutMember(slot.members, model);

  return isBare(slot, model, 0) ? slot : undefined;
}

export const noLiteralTimeout = defineRule({
  query: ast("JS_CALL_EXPRESSION", { semantic: true }),
  run(call, context) {
    const args = call.arguments?.args ?? [];
    for (const index of registrationSlots(call.callee, true) ?? []) {
      const number = bareTimeout(args[index], context.model);
      if (number !== undefined) registerDiagnostic(number, "error", MESSAGE);
    }
  },
});
