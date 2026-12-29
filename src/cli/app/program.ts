// The command tree, built by concept: what a reader has in hand is the group, a command is a branch, a flag a leaf.
// Commander parses the whole line before a command's action runs, so a wrong flag is named before any harness is
// looked up or any binary probed; the action settles the harness, then reads, builds, or runs.
import { Command, type CommandUnknownOpts, InvalidArgumentError } from "commander";
import { VERSION } from "../../shared/version.ts";
import { fromCommand } from "../commands/from.ts";
import { harnessesCommand } from "../commands/harnesses.ts";
import { prefetchCommand } from "../commands/prefetch.ts";
import { profileCheckCommand } from "../commands/profile-check.ts";
import { profileShowCommand } from "../commands/profile-show.ts";
import { requestCommand } from "../commands/request.ts";
import { toCommand } from "../commands/to.ts";
import { helpConfiguration, labelOf, pagesBelow, title, tree } from "./help.ts";

const DESCRIPTION =
  "Agent trajectories (ATIF) to and from a coding agent's own session, and the request that agent would send to the model next. No model is called: where the harness runs, a recorder plays the model.";
const AFTER = [
  "",
  title("Exit codes:"),
  "  0  done",
  "  1  a check found drift or a remainder, or the store cannot write the document",
  "  2  a usage error or a refusal, the reason on stderr",
].join("\n");

// Commander hands a valued option whatever word follows it, so `--home --tar` would name a file "--tar" and
// `--turn --compact` would make a turn of a flag: a value that is one of the command's own flags is refused.
// A value that merely starts with a dash (a turn text) stays a value.
function refuseFlagValues(command: CommandUnknownOpts): void {
  const flags = new Set(
    command
      .createHelp()
      .visibleOptions(command)
      .flatMap((o) => [o.short, o.long]),
  );
  for (const option of command.options.filter((o) => o.required || o.optional)) {
    const inner = option.parseArg;
    option.argParser((value: string, previous: unknown) => {
      if (flags.has(value)) throw new InvalidArgumentError("a flag of this command, not a value");

      return inner === undefined ? value : inner(value, previous);
    });
  }
}

function profileBranch(): CommandUnknownOpts {
  return new Command("profile")
    .usage("<command> [options]")
    .description(
      "The profile the conversions read, one per harness version and model string, built by `prefetch` or on first use: show it as a person reads it, or rebuild it and diff the two.",
    )
    .addCommand(profileShowCommand())
    .addCommand(profileCheckCommand());
}

/** The tree, ready to parse one line: nothing is read or run until it does. */
export function program(): CommandUnknownOpts {
  const root = new Command("verbatim")
    .description(DESCRIPTION)
    .version(`verbatim ${VERSION}`, "-V, --version", "the version")
    .helpOption("-h, --help", "this help")
    .option("--full-help", "the help of every command, on one page")
    .usage("<command> [options]")
    // The root's flags end at the command word: what follows is the command's own to parse or refuse.
    .enablePositionalOptions()
    .addHelpText("after", AFTER)
    .configureHelp(helpConfiguration())
    .exitOverride()
    .commandsGroup("Session:")
    .addCommand(toCommand())
    .addCommand(fromCommand())
    .commandsGroup("Request:")
    .addCommand(requestCommand())
    .commandsGroup("Profile:")
    .addCommand(prefetchCommand())
    .addCommand(profileBranch())
    .addCommand(harnessesCommand());

  // The listener fires while the line is parsed, before any missing command is noticed: the pages join the root's
  // own help, which commander prints and exits on as it does for --help.
  root.on("option:full-help", () => {
    root.addHelpText("after", () => pagesBelow(root));
    root.help();
  });
  // A command added whole copies nothing from its parent, so the settings reach every node here: the help
  // configuration and the one help option, no implicit help command, an exit that throws, a usage error printed
  // under the command's own label with its help to read, a leaf's group that is its branch's, and the values refused.
  for (const command of tree(root)) {
    command.copyInheritedSettings(root);
    command.helpCommand(false);
    command.configureOutput({
      outputError: (message, write) =>
        write(`${labelOf(command)}: ${message.replace(/^error: /, "")}`),
    });
    command.showHelpAfterError(`See: ${labelOf(command)} --help`);
    if (command.parent !== null && command.parent.parent !== null) {
      command.helpGroup(command.parent.helpGroup());
    }
    refuseFlagValues(command);
  }

  return root;
}
