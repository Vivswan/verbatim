// What the inline-tools member owes other parts, which its data alone does not show: the plug-in's own walk takes
// its snapshot row whole (the step times every member sheds aside), so a build writes it as written, and the row
// keeps tool search off by naming a tool without naming ToolSearch (measured: a row with an empty list draws the
// string's own with tool search on).
import { expect, test } from "bun:test";
import { harness } from "../../../../src/harnesses/claude-code/harness/harness.ts";
import { INLINE_TOOLS } from "../../../../src/harnesses/claude-code/launch/suite.ts";
import { attachmentOf } from "../../../../src/harnesses/claude-code/request/wire.ts";

test("the inline-tools member's snapshot row passes the plug-in's walk whole and names a tool but not ToolSearch", () => {
  const document = { trajectory: INLINE_TOOLS.trajectory, blobs: new Map() };
  const refused = harness.session.walk(document, {
    home: "/tmp/example-home",
    workspace: "/tmp/example-work",
  });
  expect(refused.filter((field) => !field.path.endsWith(".end_time"))).toEqual([]);

  const rows = INLINE_TOOLS.trajectory.trajectories[0]?.steps.flatMap((step) => {
    const attachment = attachmentOf(step);

    return attachment?.type === "prompt_snapshot" ? [attachment] : [];
  });
  expect(rows).toHaveLength(1);
  const tools = rows?.[0]?.tools;
  expect(Array.isArray(tools) && tools.length > 0).toBe(true);
  expect((tools as { name?: unknown }[]).some((tool) => tool.name === "ToolSearch")).toBe(false);
});
