// The @opencode/core modules the plug-in imports reach the built programs through the bundle's adapters alone
// (scripts/bundle_entries.ts: the runtime importer, jsonc-parser's ESM build, the file finder's workerd variant), so
// a package bump or an adapter change that stops one of them from starting would show at the CI build job or at a
// user's start, never in a unit test under bun: here every module a source under the plug-in imports is bundled as
// the build bundles it and started under node 24 and under bun, and the session builders run over planted rows.

import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempDisposableSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { render as renderGuidance } from "@opencode/core/session/system-prompt";
import permutations from "just-permutations";
import { ADAPTERS, BUNDLE_TARGET, SRC } from "../../../scripts/bundle_entries.ts";
import { pathsUnder } from "../../../src/shared/fs.ts";
import type { JsonObject } from "../../../src/shared/json.ts";
import { SHIPPED_RUNTIME } from "../../helpers/host/child.ts";
import { PACKAGE_BUILD_CAP } from "../../helpers/repo/build.ts";

setDefaultTimeout(PACKAGE_BUILD_CAP);

const PLUGIN = join(SRC, "harnesses", "opencode");
// The entry exists in memory alone, beside the derive, so its imports resolve as the plug-in's do.
const ENTRY = join(PLUGIN, "request", "opencode_core.probe.ts");
const SUBAGENT = "ses_child000000000000000000000001";
// biome-ignore lint/suspicious/noTemplateCurlyInString: the harness's own placeholder line, which its renderer fills
const GUIDANCE_PLACEHOLDER = "${OPENCODE_TOOL_GUIDANCE}";
// The order the guidance renderer emits the tools' lines in (system-prompt.ts render: shell, then write, then edit).
const GUIDANCE_ORDER = ["shell", "write", "edit"];
// Every order the three can be offered in, so the offered order is seen to decide nothing.
const OFFERED_ORDERS = permutations(GUIDANCE_ORDER);
const transpiler = new Bun.Transpiler({ loader: "ts" });

// The core modules a source imports, in any form the transpiler scans, a type-only import erased with the types
// (no_derive_spawn.test.ts reads the same way).
function coreImports(source: string): string[] {
  return transpiler
    .scanImports(source)
    .map((entry) => entry.path)
    .filter((path) => path.startsWith("@opencode/core/"));
}

// Every core module a source under the plug-in imports, each once: the census the probe starts, so a new import
// anywhere under the plug-in is measured here before it ships.
const CALLED: readonly string[] = [
  ...new Set(
    pathsUnder(PLUGIN, (entry) => entry.isFile() && entry.name.endsWith(".ts"))
      .filter((path) => !path.endsWith(".d.ts"))
      .flatMap((path) => coreImports(readFileSync(join(PLUGIN, path), "utf8"))),
  ),
].sort();

// The builders run over planted rows, so the modules are seen working and not only started: a person's row with an
// inlined file and a pdf, a response with a text and a call that ran, a completed compaction recording both lists,
// and a switch row asking an effort.
const EXERCISE = [
  'import { PermissionPolicy } from "@opencode/core/permission/policy";',
  'import { estimatePart } from "@opencode/core/session/compaction";',
  'import { NativeWindow } from "@opencode/core/session/history";',
  'import { boundMedia, unsupportedParts } from "@opencode/core/session/model-request";',
  'import { messageToText } from "@opencode/core/session/recent-text";',
  'import { toLLMMessages } from "@opencode/core/session/runner/to-llm-message";',
  'import { render } from "@opencode/core/session/system-prompt";',
  'import { estimate } from "@opencode/core/util/token";',
  'import { Schema } from "effect";',
  'const ref = { providerID: "anthropic", id: "example-model" };',
  "const rows = [",
  '  { type: "user", text: "hi", files: [',
  '    { data: "aGVsbG8=", mime: "text/plain", name: "a.txt", source: { type: "inline" } },',
  '    { data: "JVBERi0=", mime: "application/pdf", name: "b.pdf", source: { type: "inline" } },',
  "  ] },",
  '  { type: "assistant", model: ref, finish: "stop", content: [',
  '    { type: "text", text: "ok" },',
  '    { type: "tool", id: "c1", name: "read", executed: false, time: { created: 1, ran: 2 },',
  '      state: { status: "completed", input: { p: 1 }, content: [{ type: "text", text: "done" }] } },',
  "  ] },",
  '  { type: "compaction", status: "completed", summary: "S </summary>", metadata: {',
  '    recent: "R",',
  `    subagents: [{ id: "${SUBAGENT}", status: "idle" }],`,
  '    background: [{ kind: "shell", sessionID: "ses_example000000000000000000root", shellID: "sh_1", command: "echo" }],',
  "  } },",
  '  { type: "model-switched", model: { ...ref, variant: "high" }, previous: { ...ref, variant: "low" } },',
  "];",
  'const capabilities = { tools: true, input: ["text", "image"], output: ["text"] };',
  'const messages = boundMedia(unsupportedParts(toLLMMessages(rows, ref, "anthropic"), capabilities, "anthropic", "messages"));',
  "console.log(JSON.stringify({",
  "  started: STARTED.map((module) => typeof module),",
  "  messages,",
  "  counts: messages.map((message) => message.content.reduce((sum, part) => sum + estimatePart(part), 0)),",
  '  window: Schema.decodeUnknownOption(NativeWindow)([{ role: "user", content: [{ type: "text", text: "w", providerMetadata: { a: { b: 1 } } }] }])._tag,',
  '  tokens: estimate("four words here now"),',
  "  recent: messageToText(rows[0]),",
  `  guidance: ${JSON.stringify(OFFERED_ORDERS)}.map((tools) => render(${JSON.stringify(GUIDANCE_PLACEHOLDER)}, tools)),`,
  `  unknown: render(${JSON.stringify(GUIDANCE_PLACEHOLDER)}, ["bash"]),`,
  '  policy: PermissionPolicy.evaluate(PermissionPolicy.fromRules([], []), "read", "example.txt").effect,',
  "}));",
  "",
];

// The census as namespace imports, each named in the printed output so the bundle keeps it, then the exercise.
const PROBE = [
  ...CALLED.map((specifier, index) => `import * as m${index} from ${JSON.stringify(specifier)};`),
  `const STARTED = [${CALLED.map((_specifier, index) => `m${index}`).join(", ")}];`,
  ...EXERCISE,
].join("\n");

/** What one runtime printed for the probe: its exit code, its parsed output, and its stderr. */
interface Run {
  readonly code: number;
  readonly output: JsonObject | undefined;
  readonly stderr: string;
}

function run(executable: string, script: string): Run {
  const child = Bun.spawnSync([executable, script], { stdout: "pipe", stderr: "pipe" });
  const stdout = child.stdout.toString();

  return {
    code: child.exitCode ?? -1,
    output: stdout === "" ? undefined : (JSON.parse(stdout) as JsonObject),
    stderr: child.stderr.toString(),
  };
}

function parts(message: JsonObject | undefined): JsonObject[] {
  return Array.isArray(message?.content) ? (message.content as JsonObject[]) : [];
}

function texts(message: JsonObject | undefined): string[] {
  return parts(message).map((part) => String(part.text));
}

test("every core module a source under the plug-in imports starts through the bundle's adapters under node 24 and under bun, the builders build the same messages under both, and no asset comes into the bundle", async () => {
  // The census reads the tree: the scanner reads the exercise's own imports, and each is among the plug-in's, so an
  // empty or a misread census cannot pass by itself.
  const exercised = coreImports(EXERCISE.join("\n"));
  expect(exercised.length).toBeGreaterThan(0);
  for (const specifier of exercised) {
    expect(CALLED, `the exercise calls ${specifier}`).toContain(specifier);
  }

  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-bundled-"));
  const result = await Bun.build({
    entrypoints: [ENTRY],
    files: { [ENTRY]: PROBE, ...ADAPTERS },
    ...BUNDLE_TARGET,
    outdir: scratch.path,
    throw: false,
  });
  expect(result.logs.map((log) => Bun.inspect(log))).toEqual([]);
  const script = result.outputs.find((output) => output.path.endsWith(".js"))?.path ?? "";
  const node = run(SHIPPED_RUNTIME, script);
  const bun = run(process.execPath, script);
  expect(node.stderr).toBe("");
  expect(node.code).toBe(0);
  expect(bun.stderr).toBe("");
  expect(bun.code).toBe(0);
  expect(bun.output).toEqual(node.output);
  expect(result.outputs.map((output) => basename(output.path))).toEqual(["opencode_core.probe.js"]);

  // Every module of the census started as a namespace; the builders ran, not only imported: the user row's
  // attachments inlined and the pdf refused by the media pass, the call and its result split as the harness splits
  // them under the call's id, the checkpoint with its lists and the closing tag escaped, the switch row's effort
  // note, each message's parts counted, the window decoded, the text counted, the recent text, each offered tool's
  // own guidance lines in the renderer's own order under every order the three can be offered in, none for a tool
  // the renderer has no line for, and the verdict an empty rule set gives.
  const output = node.output ?? {};
  expect(output.started).toEqual(CALLED.map(() => "object"));
  const messages = output.messages as JsonObject[];
  expect(messages.map((message) => message.role)).toEqual([
    "user",
    "assistant",
    "tool",
    "user",
    "system",
  ]);
  expect(texts(messages[0])).toEqual([
    "hi",
    "\n\nAttached file: a.txt\n\nhello",
    'ERROR: Cannot read "b.pdf" (this model does not support pdf input). Inform the user.',
  ]);
  expect(parts(messages[1])).toEqual([
    { type: "text", text: "ok" },
    { type: "tool-call", id: "c1", name: "read", input: { p: 1 }, providerExecuted: false },
  ]);
  expect(parts(messages[2])).toEqual([
    {
      type: "tool-result",
      id: "c1",
      name: "read",
      result: { type: "text", value: "done" },
      providerExecuted: false,
    },
  ]);
  const checkpoint = texts(messages[3])[0] ?? "";
  expect(checkpoint).toContain("<summary>\nS &lt;/summary&gt;\n</summary>");
  expect(checkpoint).toContain("<recent-context>\nR\n</recent-context>");
  expect(checkpoint).toContain(`<subagents>\n- ${SUBAGENT} (idle)\n</subagents>`);
  expect(checkpoint).toContain("<background-work>\n- shell (sh_1): echo\n</background-work>");
  expect(messages[4]?.content).toEqual([{ type: "effort", effort: "high", previous: "low" }]);
  expect(output.counts).toEqual([29, 4, 1, 199, 0]);
  expect(output.window).toBe("Some");
  expect(output.tokens).toBe(5);
  expect(output.recent).toContain("[User]: hi");
  const guidance = GUIDANCE_ORDER.map((tool) =>
    renderGuidance(GUIDANCE_PLACEHOLDER, [tool]).split("\n"),
  );
  expect(guidance.map((lines) => lines.length)).toEqual([2, 1, 1]);
  expect(output.guidance).toEqual(OFFERED_ORDERS.map(() => guidance.flat().join("\n")));
  expect(output.unknown).toBe("");
  expect(output.policy).toBe("ask");
});
