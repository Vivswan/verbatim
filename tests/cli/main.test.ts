// The CLI's contract with callers outside src/: the npm-build hook reads the --version line, the README names
// commands and flags that must exist in --help, and scripts rely on exit 2 for every refusal.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import manifest from "../../package.json" with { type: "json" };

const REPO_ROOT = resolve(import.meta.dir, "..", "..");
const ENTRY = resolve(REPO_ROOT, "src", "cli", "main.ts");
const README = readFileSync(resolve(REPO_ROOT, "README.md"), "utf8");
const FLAG = /^--[a-z-]+$/;
const REFUSALS: readonly [name: string, args: string[], stderr: RegExp][] = [
  [
    "a leaf command",
    ["request", "claude-code", "--atif", "run.atif.jsonl"],
    /^verbatim request: not implemented yet$/m,
  ],
  [
    "a nested leaf command",
    ["profile", "show", "codex"],
    /^verbatim profile show: not implemented yet$/m,
  ],
  ["a branch with no leaf", ["profile"], /^verbatim profile: choose one of show, check$/m],
  ["an unknown command", ["frobnicate"], /^verbatim: unknown command "frobnicate"/],
  ["a lone dash", ["-"], /^verbatim: unknown command "-"/],
  ["an unknown top-level option", ["--frobnicate"], /^verbatim: .*--frobnicate/],
  ["a top-level option given a value", ["--version=1"], /^verbatim: .*--version/],
  [
    "--version after a command, which is that command's",
    ["to", "x", "--version"],
    /^verbatim to: not implemented yet$/m,
  ],
];

interface Outcome {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

interface TreeLine {
  readonly depth: number;
  readonly label: string;
}

async function verbatim(...args: string[]): Promise<Outcome> {
  const child = Bun.spawn(["bun", ENTRY, ...args], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);

  return { code, stdout, stderr };
}

// A code span or a code-block line `verbatim <word> ...` names a command and its flags; a code span whose first word
// is a command named that way (`request --live`) adds flags to it. Bun's markdown renderer finds the spans and the
// blocks, whatever fence or indentation the page uses.
function documentedCommands(readme: string): Map<string, Set<string>> {
  const commands = new Map<string, Set<string>>();
  const spans: string[] = [];
  const blockLines: string[] = [];

  Bun.markdown.render(readme, {
    codespan: (children) => {
      spans.push(children);
      return children;
    },
    code: (children) => {
      blockLines.push(...children.split("\n"));
      return children;
    },
  });

  const invoked = [...spans, ...blockLines]
    .filter((text) => text.startsWith("verbatim "))
    .map((text) => text.slice("verbatim ".length).split(/\s+/));

  for (const [word = "", ...rest] of invoked) {
    if (word.startsWith("-")) continue;
    const flags = commands.get(word) ?? new Set<string>();
    for (const token of rest) if (FLAG.test(token)) flags.add(token);
    commands.set(word, flags);
  }
  for (const span of spans) {
    const [word = "", ...rest] = span.split(/\s+/);
    for (const token of rest) if (FLAG.test(token)) commands.get(word)?.add(token);
  }

  return commands;
}

// A tree line's label starts after its connector, four columns per level, and ends at the two-space gap before
// its note, so a flag named in a note never counts as documented.
function treeLine(line: string): TreeLine | undefined {
  const column = line.match(/^(?:[|` ]|-- )*/)?.[0].length ?? 0;
  if (column === 0 || column % 4 !== 0) return undefined;

  return { depth: column / 4 - 1, label: line.slice(column).split(/ {2,}/)[0] ?? "" };
}

// One top-level command's subtree: its own label, then every deeper line until the next top-level one.
function branchOf(help: string, command: string): string[] {
  const lines = help.split("\n").map(treeLine);
  const start = lines.findIndex(
    (line) => line?.depth === 0 && line.label.split(" ")[0] === command,
  );
  if (start === -1) return [];

  const branch: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (line === undefined || line.depth === 0) break;
    branch.push(line.label);
  }

  return [lines[start]?.label ?? "", ...branch];
}

// Every documented command absent from the help, and every documented flag absent from its command's subtree.
function missingFromHelp(readme: string, help: string): string[] {
  const missing: string[] = [];

  for (const [command, flags] of documentedCommands(readme)) {
    const branch = branchOf(help, command);
    if (branch.length === 0) missing.push(command);
    for (const flag of flags) {
      if (!branch.some((label) => label.split(/\s+/).includes(flag)))
        missing.push(`${command} ${flag}`);
    }
  }

  return missing;
}

test("--version prints `verbatim <package.json version>`, the line the npm-build hook compares", async () => {
  expect(await verbatim("--version")).toEqual({
    code: 0,
    stdout: `verbatim ${manifest.version}\n`,
    stderr: "",
  });
});

test("--help lists every command and flag the README documents, under that command", async () => {
  const outcome = await verbatim("--help");

  expect(outcome.code).toBe(0);
  expect(outcome.stderr).toBe("");
  expect(outcome.stdout).toContain("\nverbatim\n");
  expect(documentedCommands(README).size).toBeGreaterThan(0);
  expect(missingFromHelp(README, outcome.stdout)).toEqual([]);
});

test("the README check fires on a command, a flag in a fence, and a flag in a span the help lacks", async () => {
  const { stdout } = await verbatim("--help");
  const readme = [
    "Run `verbatim request <harness>` or `verbatim nope <harness>`; `request --live` and `request --unknown` exist.",
    "```bash",
    'verbatim request claude-code --atif run.atif.jsonl --missing "x"',
    "```",
    "~~~sh",
    "verbatim tilde --fenced",
    "~~~",
  ].join("\n");

  expect(missingFromHelp(readme, stdout).sort()).toEqual([
    "nope",
    "request --missing",
    "request --unknown",
    "tilde",
    "tilde --fenced",
  ]);
});

test.each(REFUSALS)("%s exits 2 and says why on stderr", async (_name, args, stderr) => {
  const outcome = await verbatim(...args);

  expect(outcome.code).toBe(2);
  expect(outcome.stdout).toBe("");
  expect(outcome.stderr).toMatch(stderr);
});

test("no command prints the same tree --help prints, on stderr, and exits 2", async () => {
  const [bare, helped] = await Promise.all([verbatim(), verbatim("--help")]);

  expect(bare).toEqual({ code: 2, stdout: "", stderr: helped.stdout });
});
