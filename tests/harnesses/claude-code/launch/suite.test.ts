// What the plug-in's own members owe other parts, which their data alone does not show. The inline-tools member:
// the plug-in's own walk takes its snapshot row whole (the step times every member sheds aside), so a build writes
// it as written, and the row keeps tool search off by naming a tool without naming ToolSearch (measured: a row with
// an empty list draws the string's own with tool search on). The result-reminders member: its three rendered rows
// pass the walk whole and compose as the live resume places them, under the system-turn layouts the budget row the
// system turn, the notice inside the last result and the nested memory a block after it, under the reminders
// layout all three inside the last result with the budget kept bare (GAPS `result-reminders`), so a build's live
// run pins those placements.
import { expect, setDefaultTimeout, test } from "bun:test";
import { rootTrajectory } from "../../../../src/atif/document/model.ts";
import { harness } from "../../../../src/harnesses/claude-code/harness/harness.ts";
import {
  INLINE_TOOLS,
  RESULT_REMINDERS,
} from "../../../../src/harnesses/claude-code/launch/suite.ts";
import {
  attachmentOf,
  composeMessages,
} from "../../../../src/harnesses/claude-code/request/wire.ts";
import type { SuiteMembers } from "../../../../src/profile/probe/suite/records.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";

setDefaultTimeout(STORE_CAP);

const PLACEMENT = { home: "/tmp/example-home", workspace: "/tmp/example-work" };

// The attachment rows a member plants, in step order.
function plantedRows(member: SuiteMembers[string]): Record<string, unknown>[] {
  return (member.trajectory.trajectories[0]?.steps ?? []).flatMap((step) => {
    const attachment = attachmentOf(step);

    return attachment === undefined ? [] : [attachment];
  });
}

function walkRefusals(member: SuiteMembers[string]): string[] {
  const document = { trajectory: member.trajectory, blobs: new Map() };

  return harness.session
    .walk(document, PLACEMENT)
    .filter((field) => !field.path.endsWith(".end_time"))
    .map((field) => field.path);
}

test("the inline-tools member's snapshot row passes the plug-in's walk whole and names a tool but not ToolSearch", () => {
  expect(walkRefusals(INLINE_TOOLS)).toEqual([]);

  const rows = plantedRows(INLINE_TOOLS).filter((row) => row.type === "prompt_snapshot");
  expect(rows).toHaveLength(1);
  const tools = rows[0]?.tools;
  expect(Array.isArray(tools) && tools.length > 0).toBe(true);
  expect((tools as { name?: unknown }[]).some((tool) => tool.name === "ToolSearch")).toBe(false);
});

test("the result-reminders member's rows pass the walk whole and compose as a build pins them: inside the last result under the reminders layout, the budget bare; under system turns the budget a system turn, the memory a block", () => {
  expect(walkRefusals(RESULT_REMINDERS)).toEqual([]);

  const main = rootTrajectory(RESULT_REMINDERS.trajectory);
  const budget = "<total_tokens>14990000 tokens left</total_tokens>";
  const memory = "<system-reminder>\nContents of /home/user/project/notes/CLAUDE.md";
  const notice = "<system-reminder>\nNote: /home/user/project/notes/alpha.md was modified";
  const delta = "1\t# Delta\n     2\t\n     3\tThe delta note.";

  const [, , folded, afterFold] = composeMessages(main, new Map(), "reminders", "all").messages;
  expect(folded?.content.map((block) => block.type)).toEqual(Array(4).fill("tool_result"));
  const content = String(folded?.content[3]?.content);
  expect(content).toStartWith(`${delta}\n\n${budget}\n\n${notice}`);
  expect(content).toContain(`</system-reminder>\n\n${memory}`);
  expect(content).toEndWith("</system-reminder>");
  expect(afterFold?.role).toBe("assistant");

  const [, , results, turn] = composeMessages(main, new Map(), "system-turns", "all").messages;
  expect(results?.content.map((block) => block.type)).toEqual([
    ...Array(4).fill("tool_result"),
    "text",
  ]);
  expect(String(results?.content[3]?.content)).toStartWith(`${delta}\n\n${notice}`);
  expect(results?.content[4]?.text).toStartWith(memory);
  expect(turn?.role).toBe("system");
  expect(turn?.content).toEqual([{ type: "text", text: budget }]);
});
