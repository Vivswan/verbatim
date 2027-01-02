// The shell agy names in the run_command tool's description, beside the platform. On Linux the word is bash whatever
// SHELL names or none, so the value is read from no variable: measured at 1.6.7 in the fence under SHELL naming bash,
// sh, a zsh that stands, a zsh that does not, a bash that does not, fish, under an empty SHELL and under none, each
// printing bash (GAPS `shell`). Off Linux the word is unmeasured, and the reading is the shared rule's, the login
// shell's name.

import { platform } from "node:os";
import { SLOT_RULES } from "../../../profile/measure/slots.ts";
import type { SlotInputs, SlotValueRule } from "../../contract/records/records.ts";

const LINUX_SHELL = "bash";

/** The word after the description's `Shell: ` for a request made from `inputs` on `os`: bash on Linux, else the login shell's name from SHELL, none where SHELL is unset. */
export function shellWord(
  inputs: SlotInputs,
  os: NodeJS.Platform = platform(),
): string | undefined {
  return os === "linux" ? LINUX_SHELL : SLOT_RULES.shell.value(inputs);
}

/** The shell slot's rule for this harness: the description's shell word, which `slotSite` places after its label. */
export const shellRule: SlotValueRule = {
  note: "the shell agy names beside the platform: bash on Linux whatever SHELL names, else the login shell's name from SHELL",
  remedy: SLOT_RULES.shell.remedy,
  value: shellWord,
};
