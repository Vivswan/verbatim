// The @opencode/core modules render.ts, checkpoint.ts and derive.ts call reach the built programs through the bundle's
// adapters alone (scripts/bundle_entries.ts: the runtime importer, jsonc-parser's ESM build, the file finder's
// workerd variant), so a package bump or an adapter change that stops one of their modules from starting would show
// at the CI build job or at a user's start, never in a unit test under bun: here each module is bundled as the build
// bundles it and run under node 24 and under bun over planted rows.

import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempDisposableSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { ADAPTERS, BUNDLE_TARGET, SRC } from "../../../scripts/bundle_entries.ts";
import type { JsonObject } from "../../../src/shared/json.ts";
import { SHIPPED_RUNTIME } from "../../helpers/host/child.ts";
import { PACKAGE_BUILD_CAP } from "../../helpers/repo/build.ts";

setDefaultTimeout(PACKAGE_BUILD_CAP);

const REQUEST = join(SRC, "harnesses", "opencode", "request");
const CALLERS = ["render.ts", "checkpoint.ts", "derive.ts"].map((name) => join(REQUEST, name));
// The entry exists in memory alone, beside its callers, so its imports resolve as theirs do.
const ENTRY = join(REQUEST, "opencode_core.probe.ts");
const SUBAGENT = "ses_child000000000000000000000001";
const PROBE = [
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
  "  messages,",
  "  counts: messages.map((message) => message.content.reduce((sum, part) => sum + estimatePart(part), 0)),",
  '  window: Schema.decodeUnknownOption(NativeWindow)([{ role: "user", content: [{ type: "text", text: "w", providerMetadata: { a: { b: 1 } } }] }])._tag,',
  '  tokens: estimate("four words here now"),',
  "  recent: messageToText(rows[0]),",
  '  guidance: typeof render("", ["bash"]),',
  '  policy: PermissionPolicy.evaluate(PermissionPolicy.fromRules([], []), "read", "example.txt").effect,',
  "}));",
  "",
].join("\n");
const transpiler = new Bun.Transpiler({ loader: "ts" });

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

// The core modules a source imports, in any form the transpiler scans (no_derive_spawn.test.ts reads the same way).
function coreImports(source: string): string[] {
  return transpiler
    .scanImports(source)
    .map((entry) => entry.path)
    .filter((path) => path.startsWith("@opencode/core/"));
}

function parts(message: JsonObject | undefined): JsonObject[] {
  return Array.isArray(message?.content) ? (message.content as JsonObject[]) : [];
}

function texts(message: JsonObject | undefined): string[] {
  return parts(message).map((part) => String(part.text));
}

test("the package modules the derive and its builders call start through the bundle's adapters under node 24 and under bun, build the same messages under both, and bring no asset into the bundle", async () => {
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

  // The modules ran, not only imported: the user row's attachments inlined and the pdf refused by the media pass,
  // the call and its result split as the harness splits them, the checkpoint with its lists and the closing tag
  // escaped, the switch row's effort note, the window decoded, the text counted, the recent text, the guidance and
  // a policy rendered.
  const output = node.output ?? {};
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
  expect(parts(messages[1]).map((part) => part.type)).toEqual(["text", "tool-call"]);
  const checkpoint = texts(messages[3])[0] ?? "";
  expect(checkpoint).toContain("<summary>\nS &lt;/summary&gt;\n</summary>");
  expect(checkpoint).toContain("<recent-context>\nR\n</recent-context>");
  expect(checkpoint).toContain(`<subagents>\n- ${SUBAGENT} (idle)\n</subagents>`);
  expect(checkpoint).toContain("<background-work>\n- shell (sh_1): echo\n</background-work>");
  expect(messages[4]?.content).toEqual([{ type: "effort", effort: "high", previous: "low" }]);
  expect((output.counts as number[]).every((count) => count >= 0)).toBe(true);
  expect(output.window).toBe("Some");
  expect(output.tokens).toBe(5);
  expect(output.recent).toContain("[User]: hi");
  expect(output.guidance).toBe("string");
  expect(["allow", "ask", "deny"]).toContain(String(output.policy));

  // Every core module the callers import is among the probe's, so a new import is measured here before it ships.
  const probed = new Set(coreImports(PROBE));
  for (const caller of CALLERS) {
    for (const specifier of coreImports(readFileSync(caller, "utf8"))) {
      expect(probed.has(specifier), `${basename(caller)} imports ${specifier}`).toBe(true);
    }
  }
});
