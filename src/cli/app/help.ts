// How the help reads: commander's layout with the tool's paint, the root listing that shows every leaf under its
// group so one page is the tree, and the page `--full-help` prints, every command's help after the root's.
import { styleText } from "node:util";
import { type CommandUnknownOpts, Help } from "commander";

const RULE = "-".repeat(72);

type Format = Parameters<typeof styleText>[0];

function paint(format: Format): (text: string) => string {
  return (text) => styleText(format, text, { validateStream: false });
}

// Titles bold, what is typed cyan, what is read dim; commander strips the paint where the stream has no colors.
const PAINT = {
  styleTitle: paint("bold"),
  styleCommandText: paint("cyan"),
  styleSubcommandText: paint("cyan"),
  styleOptionText: paint("cyan"),
  styleArgumentText: paint("cyan"),
  styleDescriptionText: paint("dim"),
} satisfies Partial<Help>;

/** A heading in a help text added beside commander's own, painted as its titles are. */
export const title: (text: string) => string = PAINT.styleTitle;

// A command's row in a listing names it and its arguments; its flags are its own help's.
function term(command: CommandUnknownOpts): string {
  return new Help().subcommandTerm(command).replace(" [options]", "");
}

/** Every command under `root`, itself first, depth first. */
export function tree(root: CommandUnknownOpts): CommandUnknownOpts[] {
  return [root, ...root.commands.flatMap(tree)];
}

/** A command and its ancestors, the root first. */
export function ancestry(command: CommandUnknownOpts): CommandUnknownOpts[] {
  const line: CommandUnknownOpts[] = [];
  for (let at: CommandUnknownOpts | null = command; at !== null; at = at.parent) line.unshift(at);

  return line;
}

/** A command as a line names it: the tool's name, then the words that reach it. */
export function labelOf(command: CommandUnknownOpts): string {
  return ancestry(command)
    .map((node) => node.name())
    .join(" ");
}

// The root's listing: every leaf under its group, named by the words that reach it. It is a private renderer,
// never the configured help, which commander reads its unknown-command suggestions from.
function listing(): Help {
  return Object.assign(new Help(), PAINT, {
    // A branch stands for its leaves.
    visibleCommands: (command: CommandUnknownOpts): CommandUnknownOpts[] =>
      tree(command).filter((node) => node.commands.length === 0),
    subcommandTerm: (command: CommandUnknownOpts): string =>
      [
        ...ancestry(command)
          .slice(1, -1)
          .map((node) => node.name()),
        term(command),
      ].join(" "),
  });
}

/** The help configuration every command copies: the paint, and the root's own listing. */
export function helpConfiguration(): Partial<Help> {
  const stock = new Help();
  const root = listing();

  return {
    ...PAINT,
    subcommandTerm: term,
    formatHelp: (command, helper) => {
      if (command.parent !== null) return stock.formatHelp(command, helper);
      root.helpWidth = helper.helpWidth;

      return root.formatHelp(command, root);
    },
  };
}

/** The pages under the root's own help: each command's, under a rule, depth first, as `--full-help` adds them. */
export function pagesBelow(root: CommandUnknownOpts): string {
  return tree(root)
    .slice(1)
    .map((command) => `\n${RULE}\n${labelOf(command)}\n${RULE}\n${command.helpInformation()}`)
    .join("")
    .trimEnd();
}
