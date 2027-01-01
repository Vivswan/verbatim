// The command tree, built by concept: what a reader has in hand is the group, a command is a branch, a flag a leaf.
// Commander parses the whole line before a command's action runs, so a wrong flag is named before any harness is
// looked up or any binary probed; the action settles the harness, then reads, builds, or runs.
import { Command, type CommandUnknownOpts } from "commander";
import { profileBuildCommand } from "../profile/build.ts";
import { profileCheckCommand } from "../profile/check.ts";
import { harnessesCommand } from "../profile/harnesses.ts";
import { profileShowCommand } from "../profile/show.ts";
import { requestCommand } from "../request/request.ts";
import { fromCommand } from "../session/from.ts";
import { toCommand } from "../session/to.ts";
import { verifyCommand } from "../session/verify.ts";
import { helpConfiguration, labelOf, pagesBelow, title, tree } from "./help.ts";
import { EXIT_DRIFT, EXIT_OK, EXIT_USAGE } from "./records.ts";
import { refuseFlagValues } from "./util.ts";
import { VERSION } from "./version.ts";

const DESCRIPTION =
  "Agent trajectories (ATIF) to and from a coding agent's own session, and the request that agent would send to the model next. No model is called: where the harness runs, a recorder plays the model.";
const AFTER = [
  "",
  title("Exit codes:"),
  `  ${EXIT_OK}  done`,
  `  ${EXIT_DRIFT}  the input is at fault: a check found drift or a remainder, a verify row failed, the store or the shape asked for has no place for some of its fields, or the store cannot write it`,
  `  ${EXIT_USAGE}  a usage error or any other refusal, the reason on stderr`,
].join("\n");

function profileBranch(): CommandUnknownOpts {
  return new Command("profile")
    .usage("<command> [options]")
    .description(
      "The profile the conversions read, one per harness version and model string: build it ahead of its first use, show it as a person reads it, or build it again and diff the two.",
    )
    .addCommand(profileBuildCommand())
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
    .addCommand(verifyCommand())
    .commandsGroup("Request:")
    .addCommand(requestCommand())
    .commandsGroup("Profile:")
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
