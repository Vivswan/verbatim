// The bin entry, shipped as dist/cli.js and run under node. It resolves the command path against the tree below,
// prints the tree or the version, and hands the rest of the line to the command file.
import { parseArgs } from "node:util";
import { VERSION } from "../../shared/version.ts";
import { runFrom } from "../commands/from.ts";
import { runHarnesses } from "../commands/harnesses.ts";
import { runPrefetch } from "../commands/prefetch.ts";
import { runProfileCheck } from "../commands/profile-check.ts";
import { runProfileShow } from "../commands/profile-show.ts";
import { runRequest } from "../commands/request.ts";
import { runTo } from "../commands/to.ts";
import { type Command, EXIT_OK, EXIT_USAGE } from "./records.ts";

const NOTE_COLUMN = 36;
const ISOLATE = "--isolate auto|bwrap|unshare|container|none";
const OPTIONS = {
  help: { type: "boolean", short: "h" },
  version: { type: "boolean", short: "V" },
} as const;
const TREE: readonly TreeNode[] = [
  {
    label: "to <harness>[@<version>]",
    note: "ATIF in, the harness's own session out",
    children: [
      { label: "--atif <file>" },
      { label: "--home <dir>", note: "laid out so the harness's resume finds it" },
      { label: "--workspace <dir>", note: "the session's cwd; default: the ATIF's" },
      { label: "--drop-unsupported", note: "drop what the store cannot carry, each listed" },
      { label: ISOLATE, note: "for the profile built on first use" },
    ],
  },
  {
    label: "from <harness>[@<version>]",
    note: "a session in a harness home in, ATIF out",
    children: [
      { label: "--home <dir>" },
      { label: "--id <session-id>", note: "omit when the home holds one session" },
      { label: "--out <file>" },
      { label: "--tar" },
    ],
  },
  {
    label: "request <harness>[@<version>]",
    note: "the harness's request at the next turn",
    children: [
      { label: "--atif <file>" },
      { label: "--turn <text> | --compact", note: "the next user turn, or a compaction" },
      { label: "--home <dir>", note: "the harness's own home; default: under --os-home" },
      { label: "--os-home <dir>", note: "HOME as the harness sees it; default: a temp dir" },
      { label: "--workspace <dir>", note: "the session's cwd; default: a temp dir" },
      { label: "--model <id>", note: "the model slot; default: the trajectory's" },
      { label: "--date <YYYY-MM-DD>", note: "the date slot; default: today" },
      { label: "--as neutral|wire|anthropic|openai-responses|openai-chat" },
      { label: "--map", note: "where each message came from, instead of the request" },
      {
        label: "--check",
        note: "derived vs live, each difference headed by its step; exit 1 on any",
      },
      { label: "--live", note: "the real binary inside the fence" },
      { label: ISOLATE, note: "for --live, --check, and the profile built on first use" },
    ],
  },
  {
    label: "prefetch [<harness>[@<version>]...]",
    note: "warm the caches: binary, seed, profile",
    children: [{ label: `--keep --rebuild ${ISOLATE}` }],
  },
  {
    label: "profile",
    note: "the per-version profile the conversions read",
    children: [
      { label: "show <harness>[@<version>]", note: "print its sections" },
      {
        label: "check <harness>[@<version>]",
        note: "rebuild and diff; exit 1 on drift",
        children: [{ label: ISOLATE }],
      },
    ],
  },
  { label: "harnesses", note: "plug-ins, versions, profile present or not" },
];
const COMMANDS: Readonly<Record<string, Command>> = {
  to: runTo,
  from: runFrom,
  request: runRequest,
  prefetch: runPrefetch,
  "profile show": runProfileShow,
  "profile check": runProfileCheck,
  harnesses: runHarnesses,
};

interface TreeNode {
  /** A command (`to <harness>`), whose first word is its name, or a flag line (`--atif <file>`). */
  readonly label: string;

  /** Printed beside the label; absent where the label says it all. */
  readonly note?: string;

  /** Subcommands and flags under this node, in the order the tree prints them. */
  readonly children?: readonly TreeNode[];
}

interface Argv {
  /** The options before the first word: the only ones this entry parses. */
  readonly options: readonly string[];

  /** The command path and everything after it, flags included; the command's own business. */
  readonly command: readonly string[];
}

interface TopLevelOptions {
  readonly help?: boolean;
  readonly version?: boolean;
}

function commandName(node: TreeNode): string {
  return node.label.split(" ", 1)[0] ?? node.label;
}

function commands(nodes: readonly TreeNode[] | undefined): readonly TreeNode[] {
  return (nodes ?? []).filter((node) => !node.label.startsWith("--"));
}

function renderTree(nodes: readonly TreeNode[], indent: string): string[] {
  const lines: string[] = [];

  nodes.forEach((node, index) => {
    const last = index === nodes.length - 1;
    const head = `${indent}${last ? "`-- " : "|-- "}${node.label}`;
    const gap = " ".repeat(Math.max(2, NOTE_COLUMN - head.length));

    lines.push(node.note === undefined ? head : `${head}${gap}${node.note}`);
    lines.push(...renderTree(node.children ?? [], `${indent}${last ? "    " : "|   "}`));
  });

  return lines;
}

function help(): string {
  return [
    "usage: verbatim <command> [options]",
    "       verbatim -h | --help | -V | --version",
    "",
    "verbatim",
    ...renderTree(TREE, ""),
    "",
    "<harness>[@<version>] names a harness.",
    "No version means the installed one; @latest means the newest release.",
    "",
  ].join("\n");
}

// Top-level parsing stops at the first word: a command's own flags are the command's to parse.
function splitArgv(argv: readonly string[]): Argv {
  const at = argv.findIndex((arg) => arg === "-" || arg === "--" || !arg.startsWith("-"));
  if (at === -1) return { options: argv, command: [] };

  return { options: argv.slice(0, at), command: argv.slice(argv[at] === "--" ? at + 1 : at) };
}

function isParseArgsError(error: unknown): error is Error & { readonly code: string } {
  return (
    error instanceof Error && "code" in error && String(error.code).startsWith("ERR_PARSE_ARGS_")
  );
}

async function dispatch(positionals: readonly string[]): Promise<number> {
  const path = ["verbatim"];
  let choices = commands(TREE);
  let rest = positionals;

  while (choices.length > 0) {
    const [word, ...after] = rest;

    if (word === undefined) {
      process.stderr.write(
        `${path.join(" ")}: choose one of ${choices.map(commandName).join(", ")}\n`,
      );
      return EXIT_USAGE;
    }

    const next = choices.find((node) => commandName(node) === word);
    if (next === undefined) {
      process.stderr.write(
        `${path.join(" ")}: unknown command "${word}"; run verbatim --help for the command tree\n`,
      );
      return EXIT_USAGE;
    }

    path.push(word);
    choices = commands(next.children);
    rest = after;
  }

  const command = COMMANDS[path.slice(1).join(" ")];
  if (command === undefined) {
    process.stderr.write(`${path.join(" ")}: not implemented yet\n`);
    return EXIT_USAGE;
  }

  return command(rest);
}

async function run(argv: readonly string[]): Promise<number> {
  const { options, command } = splitArgv(argv);
  let values: TopLevelOptions;

  try {
    values = parseArgs({ args: [...options], options: OPTIONS, strict: true }).values;
  } catch (error) {
    if (!isParseArgsError(error)) throw error;
    process.stderr.write(`verbatim: ${error.message}\n`);
    return EXIT_USAGE;
  }

  if (values.version === true) {
    process.stdout.write(`verbatim ${VERSION}\n`);
    return EXIT_OK;
  }

  if (values.help === true) {
    process.stdout.write(help());
    return EXIT_OK;
  }

  if (command.length === 0) {
    process.stderr.write(help());
    return EXIT_USAGE;
  }

  return dispatch(command);
}

process.exitCode = await run(process.argv.slice(2));
