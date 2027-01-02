// The example as a harness that announces a listing at the opening of one process and again on a later turn, as a
// harness does where a rescan lands before the request goes out: the script at `ANNOUNCING_SCRIPT` sends the
// announcement as its own system message after the first user text on every request of the process and appends
// it again after a later turn's text, the plug-in's derive renders the opening's under the continuous history,
// and the plug-in declares it by kind, role and text, so a build lists the later one under unstable and opens
// nothing for it.
import { resolve } from "node:path";
import type { Harness } from "../../../../src/harnesses/contract/harness/harness.ts";
import { harness as example } from "../../../../src/harnesses/example/harness/harness.ts";
import { spanNamer } from "../../../../src/profile/measure/unstable.ts";
import type { UnstableMessage } from "../../../../src/profile/store/records.ts";
import type { Message } from "../../../../src/request/records.ts";

/** The example's script appending the announcement to every later turn of one process, run as the announcing example's binary. */
export const ANNOUNCING_SCRIPT = resolve(
  import.meta.dir,
  "../../../helpers/launch/announcing_example.ts",
);

/** The kind the announcing example's unstable rows carry. */
export const ANNOUNCED_KIND = "announcement";

/** The announcement's text, hand-written, longer than a row's excerpt. */
export const ANNOUNCED_TEXT =
  "The following tools are available again for this turn:\n\n- read_file: Read a file.";

/** The announcement as the plug-in declares it: a system message whose whole text is the announcement. */
const ANNOUNCEMENT: UnstableMessage = {
  kind: ANNOUNCED_KIND,
  role: "system",
  pattern: /The following tools are available again for this turn:\n\n- [^\n]*/g,
  history: "continuous",
};

/** The announcement as the derive renders it at the opening: a system message of that one text. */
const ANNOUNCED_MESSAGE: Message = {
  role: "user",
  parts: [{ type: "text", text: ANNOUNCED_TEXT }],
  extras: { role: "system" },
};

/** The example as a harness whose script announces a listing at the opening and again on a later turn of one process: the derive renders the opening's under the continuous history, the announcement declared. */
export function announcingExample(): Harness {
  return {
    ...example,
    unstableSpan: spanNamer([], [ANNOUNCEMENT]),
    deriveRequest: (document, profiles, turn, placement, slots, history) => {
      const derived = example.deriveRequest(document, profiles, turn, placement, slots, history);
      const [first, ...rest] = derived.messages ?? [];
      if (history !== "continuous" || first === undefined) return derived;

      return { ...derived, messages: [first, ANNOUNCED_MESSAGE, ...rest] };
    },
  };
}
