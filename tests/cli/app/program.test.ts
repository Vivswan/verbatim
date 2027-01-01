// The command tree is the surface: the README names commands and flags that must exist in it, under that command,
// and the tree's own shape holds the checks a reader runs on it by eye, so a leaf cannot go missing from a listing,
// a heading cannot grow past a look, two siblings cannot read alike, and a group title cannot become a sentence.
import { expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { Command, type CommandUnknownOpts } from "commander";
import leven from "leven";
import { labelOf, tree } from "../../../src/cli/app/help.ts";
import { program } from "../../../src/cli/app/program.ts";
import { STORE_CAP } from "../../helpers/host/constants.ts";

setDefaultTimeout(STORE_CAP);

const REPO_ROOT = resolve(import.meta.dir, "..", "..", "..");
const README = readFileSync(resolve(REPO_ROOT, "README.md"), "utf8");
const FLAG = /^--[a-z-]+$/;
const TITLE = /^[A-Z][a-z]+:$/;
const WIDEST_HEADING = 8;

// The code spans and code-block lines of a page, as bun's markdown renderer finds them, whatever fence or
// indentation the page uses.
function codeOf(readme: string): { spans: string[]; lines: string[] } {
  const spans: string[] = [];
  const lines: string[] = [];

  Bun.markdown.render(readme, {
    codespan: (children) => {
      spans.push(children);
      return children;
    },
    code: (children) => {
      lines.push(...children.split("\n"));
      return children;
    },
  });

  return { spans, lines };
}

/** A documented command: the words that name it, the command they reach, if any, and the flags shown with it. */
interface Documented {
  readonly words: string;
  readonly command: CommandUnknownOpts | undefined;
  readonly flags: Set<string>;
}

// The command words of an invocation's tokens and the command they reach: each word a child of the last, up to the
// first flag. A word that is no child ends them: an argument under a leaf, or a missing command under the root or
// a branch, kept in the words and reaching nothing, so it is reported.
function reach(
  root: CommandUnknownOpts,
  tokens: readonly string[],
): { words: string; command: CommandUnknownOpts | undefined } {
  const words: string[] = [];
  let at = root;
  for (const token of tokens) {
    if (token.startsWith("-")) break;
    const child = at.commands.find((candidate) => candidate.name() === token);
    if (child === undefined) {
      if (at.commands.length === 0) break;
      words.push(token);

      return { words: words.join(" "), command: undefined };
    }
    words.push(token);
    at = child;
  }

  return { words: words.join(" "), command: at === root ? undefined : at };
}

// Every long flag a command takes, commander's own help option included.
function longFlags(command: CommandUnknownOpts): string[] {
  return command
    .createHelp()
    .visibleOptions(command)
    .flatMap((option) => option.long ?? []);
}

// A code span or a code-block line `verbatim <words> ...` names a command by its command words, with the flags on
// the line, an attached value dropped; a code span that starts with command words (`request --live`, `profile
// check --fence`) adds its flags to that command when a line invoked it; a flag alone in a span is not read.
function documentedCommands(readme: string, root: CommandUnknownOpts): Map<string, Documented> {
  const { spans, lines } = codeOf(readme);
  const commands = new Map<string, Documented>();
  const flagsIn = (tokens: readonly string[]): string[] =>
    tokens.map((token) => token.split("=")[0] ?? "").filter((token) => FLAG.test(token));

  for (const text of [...spans, ...lines].filter((candidate) =>
    candidate.startsWith("verbatim "),
  )) {
    const tokens = text.slice("verbatim ".length).split(/\s+/);
    const { words, command } = reach(root, tokens);
    if (words === "") continue;
    const flags = new Set([...(commands.get(words)?.flags ?? []), ...flagsIn(tokens)]);
    commands.set(words, { words, command, flags });
  }
  for (const span of spans) {
    const tokens = span.split(/\s+/);
    const documented = commands.get(reach(root, tokens).words);
    if (documented === undefined) continue;
    for (const token of flagsIn(tokens)) documented.flags.add(token);
  }

  return commands;
}

// Every documented command absent from the tree, and every documented flag absent from that command's own flags.
function missingFromTree(readme: string, root: CommandUnknownOpts): string[] {
  const missing: string[] = [];

  for (const { words, command, flags } of documentedCommands(readme, root).values()) {
    if (command === undefined) {
      missing.push(words);
      continue;
    }
    const known = longFlags(command);
    for (const flag of flags) if (!known.includes(flag)) missing.push(`${words} ${flag}`);
  }

  return missing;
}

// Every pair of words in a list one edit apart, each pair once.
function nearNames(words: readonly string[]): string[] {
  return words.flatMap((a) =>
    words.filter((b) => a < b && leven(a, b) === 1).map((b) => `${a} ${b}`),
  );
}

// The headings of a rendered help page and the rows under each: a heading is a line of its own ending in a colon,
// a row a line indented by two spaces, a wrapped row's continuation by more.
function sections(help: string): Map<string, string[]> {
  const rows = new Map<string, string[]>();
  let heading = "";
  for (const line of help.split("\n")) {
    if (/^\S.*:$/.test(line)) heading = line;
    else if (/^ {2}\S/.test(line)) rows.set(heading, [...(rows.get(heading) ?? []), line.trim()]);
  }

  return rows;
}

// A command's help page as text, whatever colors the shell asks for.
function page(command: CommandUnknownOpts): string {
  return stripVTControlCharacters(command.helpInformation());
}

// Every heading of a page listing more rows than a look takes in.
function overWide(help: string): string[] {
  return [...sections(help)].flatMap(([heading, rows]) =>
    rows.length > WIDEST_HEADING ? [`${heading} ${rows.length}`] : [],
  );
}

const ROOT = program();

// What the README shows is read as commands: a `verbatim <command> ...` line or span, with the flags on it, and a
// `<command> --flag` span; a flag standing alone in a span names no command and is not read.
test("the tree holds every `verbatim <command>` the README shows, with its flags, and every `<command> --flag` span", () => {
  expect(documentedCommands(README, ROOT).size).toBeGreaterThan(0);
  expect(missingFromTree(README, ROOT)).toEqual([]);
});

test("the README check fires on a command, a leaf under a branch, a sibling's flag in a nested span, a flag in a fence, and a flag in a span the tree lacks, and an unknown attached flag, and passes --help and a known one", () => {
  const readme = [
    "Run `verbatim request <harness>` or `verbatim nope <harness>`; `request --live` and `request --unknown` exist.",
    "```bash",
    'verbatim request claude-code --atif run.atif.jsonl --missing "x"',
    "verbatim profile erase example",
    "verbatim profile show example --help",
    "verbatim profile check example --fence=auto --fense=auto",
    "```",
    "A span after the block: `profile show --fence auto` names a sibling's flag.",
    "~~~sh",
    "verbatim tilde --fenced",
    "~~~",
  ].join("\n");

  expect(missingFromTree(readme, ROOT).sort()).toEqual([
    "nope",
    "profile check --fense",
    "profile erase",
    "profile show --fence",
    "request --missing",
    "request --unknown",
    "tilde",
  ]);
});

test("every group title is one word", () => {
  const titles = tree(ROOT).flatMap((command) => [
    ...command.commands.map((child) => child.helpGroup()),
    ...command.options.flatMap((option) => option.helpGroupHeading ?? []),
  ]);

  expect(titles.filter((heading) => !TITLE.test(heading))).toEqual([]);
});

// The width is what a page shows, the root's flattened listing included; the control is a page that overflows.
test("no heading of any rendered page lists more than eight rows", () => {
  const wide = new Command("wide");
  for (const letter of "abcdefghi") wide.option(`--${letter}`, letter);

  expect(overWide(page(wide))).toEqual(["Options: 10"]);
  expect(tree(ROOT).flatMap((command) => overWide(page(command)))).toEqual([]);
});

test("no two siblings read alike: no two flags of a command, and no two commands of a parent, are one edit apart", () => {
  const alike = tree(ROOT).flatMap((command) => {
    const flags = longFlags(command);
    const names = command.commands.map((child) => child.name());

    return [...nearNames(flags), ...nearNames(names)].map((pair) => `${labelOf(command)}: ${pair}`);
  });

  expect(nearNames(["--login", "--log-in", "--home", "--user-home"])).toEqual(["--log-in --login"]);
  expect(alike).toEqual([]);
});

test("every leaf is listed: each command's help names each of its flags and children, and the root's help names every leaf by its words", () => {
  const rootHelp = page(ROOT);
  for (const command of tree(ROOT)) {
    const help = page(command);
    for (const option of command.options) expect(help).toContain(`  ${option.flags}`);
    for (const child of command.commands) expect(help).toContain(`  ${child.name()}`);
    if (command.commands.length === 0 && command !== ROOT) {
      expect(rootHelp).toContain(`  ${labelOf(command).slice("verbatim ".length)}`);
    }
  }
});
