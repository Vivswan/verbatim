// The CLI's contract with callers outside src/: the npm-build hook reads the --version line, scripts rely on exit 2
// for every refusal and on a usage error naming its command, and a wrong flag is refused before any binary is
// probed, whichever harness stands on the line.
import { expect, setDefaultTimeout, test } from "bun:test";
import { existsSync } from "node:fs";
import manifest from "../../../package.json" with { type: "json" };
import { ancestry, labelOf, tree } from "../../../src/cli/app/help.ts";
import { program } from "../../../src/cli/app/program.ts";
import { EXIT_DRIFT, EXIT_OK, EXIT_USAGE } from "../../../src/cli/app/records.ts";
import { CLI_CAP } from "../../helpers/host/constants.ts";
import { tmpdirScope } from "../../helpers/host/env.ts";
import { nonsenseClaude } from "./nonsense-claude.ts";
import { INTERPRETERS, verbatim, verbatimUnder, verbatimWith } from "./run.ts";

setDefaultTimeout(CLI_CAP);

const FENCE_REFUSED = /option '--fence <fence>' argument 'bad' is invalid\. Allowed choices are /;
const REFUSALS: readonly [name: string, args: string[], stderr: RegExp][] = [
  [
    "a nested leaf command, which parses its own line",
    ["profile", "show", "codex", "--frobnicate"],
    /^verbatim profile show: unknown option '--frobnicate'\nSee: verbatim profile show --help\n$/,
  ],
  [
    "an unknown command",
    ["frobnicate"],
    /^verbatim: unknown command 'frobnicate'\nSee: verbatim --help\n$/,
  ],
  ["a lone dash", ["-"], /^verbatim: unknown command '-'/],
  ["an unknown top-level option", ["--frobnicate"], /^verbatim: unknown option '--frobnicate'/],
  [
    "a top-level option given a value",
    ["--version=1"],
    /^verbatim: unknown option '--version=1'\n\(Did you mean --version\?\)/,
  ],
  [
    "--version after a command, which is that command's to refuse",
    ["to", "x", "--atif", "f", "--home", "h", "--version"],
    /^verbatim to: unknown option '--version'/m,
  ],
  [
    "a flag of the command where a value belongs, which commander would otherwise take as the value",
    ["from", "example", "--home", "--tar"],
    /^verbatim from: option '--home <dir>' argument '--tar' is invalid\. a flag of this command, not a value\nSee: verbatim from --help\n$/,
  ],
  [
    "a flag of the command as the turn text",
    ["request", "example", "--atif", "f", "--turn", "--compact"],
    /^verbatim request: option '--turn <text>' argument '--compact' is invalid\. a flag of this command, not a value/,
  ],
];

// Three runners, each with a wrong fence beside a harness named @installed, whose probe would run were the harness
// looked up first (a bare name reads no PATH at all).
const RUNNERS: readonly [name: string, args: string[]][] = [
  ["to", ["to", "claude-code@installed", "--atif", "f", "--home", "h", "--fence", "bad"]],
  ["request", ["request", "claude-code@installed", "--atif", "f", "--turn", "x", "--fence", "bad"]],
  ["profile check", ["profile", "check", "claude-code@installed", "--fence", "bad"]],
];

// Bun develops the code and node runs it: the container fence starts the inner programs under the image's node with
// the checkout's sources bound in (src/sandbox/fence/backends/container.ts), so the checkout's import graph must load
// under both. A package imported by its ESM build's path (jsonc-parser's `lib/esm/main.js`, whose relative imports
// carry no extension) loaded under bun and in the bundle and failed under node.
test.each(INTERPRETERS)(
  "--version under %s prints `verbatim <package.json version>`, the line the npm-build hook compares",
  async (interpreter) => {
    expect(await verbatimUnder(interpreter, "--version")).toEqual({
      code: 0,
      stdout: `verbatim ${manifest.version}\n`,
      stderr: "",
    });
  },
);

test("--help lists every leaf under its group with its exit codes, and no command prints the same on stderr with exit 2", async () => {
  const [helped, bare] = await Promise.all([verbatim("--help"), verbatim()]);

  expect(helped.code).toBe(0);
  expect(helped.stderr).toBe("");
  expect(helped.stdout).toMatch(/^Session:\n {2}to <harness> {2,}/m);
  expect(helped.stdout).toMatch(/^Profile:\n(.*\n)* {2}profile check <harness> {2,}/m);
  // The exit-code lines say the code's rule (src/cli/app/util.ts): a fault of the input, the store's or the asked
  // shape's refusal of fields included, exits EXIT_DRIFT; a usage error or any other refusal exits EXIT_USAGE.
  expect(helped.stdout).toContain(
    [
      "Exit codes:",
      `  ${EXIT_OK}  done`,
      `  ${EXIT_DRIFT}  the input is at fault: a check found drift or a remainder, a verify row failed, the store or the shape asked for has no place for some of its fields, or the store cannot write it`,
      `  ${EXIT_USAGE}  a usage error or any other refusal, the reason on stderr`,
      "",
    ].join("\n"),
  );
  expect(bare).toEqual({ code: 2, stdout: "", stderr: helped.stdout });
});

test("a bare branch prints its own help on stderr and exits 2", async () => {
  const [bare, helped] = await Promise.all([verbatim("profile"), verbatim("profile", "--help")]);

  expect(helped.code).toBe(0);
  expect(helped.stdout).toMatch(
    /^Profile:\n {2}build \[harness\.\.\.\] (.*\n)+? {2}show <harness> .*\n {2}check <harness> /m,
  );
  expect(bare).toEqual({ code: 2, stdout: "", stderr: helped.stdout });
});

// The page is the tree's own `--help` pages, so each is compared with what that command prints by itself.
test(
  "--full-help prints the root's --help, then every command's --help under its label, in the tree's order",
  async () => {
    const commands = tree(program()).slice(1);
    const page = await verbatim("--full-help");
    const own = await Promise.all(
      commands.map((command) =>
        verbatim(
          ...ancestry(command)
            .slice(1)
            .map((node) => node.name()),
          "--help",
        ),
      ),
    );
    const root = await verbatim("--help");
    let at = 0;

    expect(page.code).toBe(0);
    expect(page.stderr).toBe("");
    expect(root.code).toBe(0);
    expect(page.stdout).toStartWith(root.stdout);
    commands.forEach((command, index) => {
      const label = `\n${labelOf(command)}\n`;
      const found = page.stdout.indexOf(label, at);
      const after = page.stdout.slice(found + label.length).replace(/^-+\n/, "");

      expect([labelOf(command), own[index]?.code, found > at]).toEqual([labelOf(command), 0, true]);
      expect(after.startsWith(own[index]?.stdout ?? "?")).toBe(true);
      at = found + label.length;
    });
  },
  CLI_CAP,
);

test.each(REFUSALS)("%s exits 2 and says why on stderr", async (_name, args, stderr) => {
  const outcome = await verbatim(...args);

  expect(outcome.code).toBe(2);
  expect(outcome.stdout).toBe("");
  expect(outcome.stderr).toMatch(stderr);
});

// The control for the flag-as-value refusal: a value that starts with a dash and is no flag of the command passes
// the parse, and the line fails later, on the home it names.
test("a value starting with a dash that is not a flag of the command is a value", async () => {
  const outcome = await verbatim("from", "example", "--home", "-x", "--id", "a");

  expect(outcome.code).toBe(2);
  expect(outcome.stderr).toMatch(/^verbatim from: no example session a under -x/);
});

// The whole line parses before a command's action settles the harness, so a wrong flag is named before any binary
// is probed: the planted `claude` leaves no mark. The control runs the same harness with the flags right: the
// probe runs, leaves its mark, and fails as it should.
test.each(RUNNERS)(
  "%s: a wrong --fence beside a harness whose probe would fail exits 2 naming the flag, and spawns nothing",
  async (_name, args) => {
    using root = tmpdirScope("verbatim-parse-first-");
    const { env: path, marker } = nonsenseClaude(root.path);
    const env = { ...path, XDG_CACHE_HOME: root.path };

    const refused = await verbatimWith(env, ...args);

    expect(refused.code).toBe(2);
    expect(refused.stderr).toMatch(FENCE_REFUSED);
    expect(existsSync(marker)).toBe(false);

    const probed = await verbatimWith(
      env,
      ...args.filter((arg) => arg !== "--fence" && arg !== "bad"),
    );

    expect(probed.code).toBe(2);
    expect(probed.stderr).not.toMatch(FENCE_REFUSED);
    expect(existsSync(marker)).toBe(true);
  },
  CLI_CAP,
);
