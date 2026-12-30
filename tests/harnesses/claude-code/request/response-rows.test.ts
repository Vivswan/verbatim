// The body a response sends is composed from its step's parts, whatever rows the step was read from: a response
// read from one row of several blocks (GAPS several-block-row) sends what the same response read from one row per
// block sends, the per-turn effort the derive reads off the rows the writer plans included.
import { expect, test } from "bun:test";
import { join } from "node:path";
import { deriveRequest } from "../../../../src/harnesses/claude-code/request/derive.ts";
import { readSession } from "../../../../src/harnesses/claude-code/session/read.ts";
import type { Placement, Turn } from "../../../../src/harnesses/contract/records.ts";
import {
  filledProfile,
  oneBlockSession,
  SEVERAL_BLOCK_SESSION,
  WORKSPACE,
  withScratch,
} from "../harness/fixtures.ts";

const TURN: Turn = { type: "user", text: "Thanks." };

test("a response read from a several-block row derives the request the same response read from one row per block derives", async () => {
  await withScratch(async (home) => {
    const placement: Placement = { home, osHome: home, workspace: WORKSPACE, tree: WORKSPACE };
    const derive = async (path: string) =>
      deriveRequest(await readSession(path), filledProfile(placement), TURN, placement, {});
    const control = await derive(await oneBlockSession(join(home, "control")));
    const several = await derive(SEVERAL_BLOCK_SESSION);
    expect(several).toEqual(control);

    // The comparison's own control: the body carries the four-block response as four parts in the row's order.
    const kinds = (several.messages ?? [])
      .filter((message) => message.role === "assistant")
      .map((message) => message.parts.map((part) => part.type));
    expect(kinds).toEqual([
      ["reasoning", "reasoning", "tool_call", "tool_call"],
      ["tool_call"],
      ["reasoning", "text"],
    ]);
  });
});
