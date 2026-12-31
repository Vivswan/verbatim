// What the plug-in's own members owe other parts, which their data alone does not show. The inline-tools member:
// the plug-in's own walk takes its snapshot row whole (the step times every member sheds aside), so a build writes
// it as written, and the row keeps tool search off by naming a tool without naming ToolSearch (measured: a row with
// an empty list draws the string's own with tool search on). The result-reminders member: its two rendered rows
// pass the walk whole and compose as the live resume places them, the notice inside the last result and the nested
// memory a block after it (GAPS `result-reminders`), so a build's live run pins that placement.
import { expect, test } from "bun:test";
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

test("the result-reminders member's two rows pass the plug-in's walk whole and compose as the notice inside the last of four results and the nested memory a block after it", () => {
  expect(walkRefusals(RESULT_REMINDERS)).toEqual([]);

  const main = rootTrajectory(RESULT_REMINDERS.trajectory);
  const [, , results] = composeMessages(main, new Map(), "system-turns", "all").messages;
  expect(results?.content.map((block) => block.type)).toEqual([
    "tool_result",
    "tool_result",
    "tool_result",
    "tool_result",
    "text",
  ]);
  const last = String(results?.content[3]?.content);
  expect(last).toStartWith("1\t# Delta\n");
  expect(last).toContain(
    "\n\n<system-reminder>\nNote: /home/user/project/notes/alpha.md was modified",
  );
  expect(last).toEndWith("</system-reminder>");
  expect(results?.content[4]?.text).toStartWith(
    "<system-reminder>\nContents of /home/user/project/notes/CLAUDE.md",
  );
});
