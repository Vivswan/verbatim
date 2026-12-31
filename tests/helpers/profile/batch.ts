// A parallel batch as claude-code's wrapped-block strings send it when the budget reminder follows the results:
// two hand-authored tool results, and the fold of a piece into one of them as the harness folds a reminder into
// the last result (the result's content trimmed at both ends, a blank line, the piece; a result of block content
// takes a text block).

import { atFoldSeam } from "../../../src/request/util.ts";

/** A text block of a result's content. */
export type TextBlock = {
  type: "text";
  text: string;
};

/** A tool result as the wire carries it: its call id and its content, a string or text blocks. */
export type ToolResult = {
  type: "tool_result";
  tool_use_id: string;
  content: string | TextBlock[];
};

/** The folded piece: a budget reminder as the harness wraps it. */
export const PIECE =
  "<system-reminder>\n<total_tokens>14998760 tokens left</total_tokens>\n</system-reminder>";

/** A tool result of one turn: its call id and its text content. */
export function result(id: string, text: string): ToolResult {
  return { type: "tool_result", tool_use_id: id, content: text };
}

/** The batch's two results, each a numbered line and an empty one as a file read prints them, the numbers padded with the leading spaces a fold trims. */
export const FIRST_RESULT = result("call-1", "     1\talpha\n     2\t");
export const SECOND_RESULT = result("call-2", "     1\tbeta\n     2\t");

function textBlock(text: string): TextBlock {
  return { type: "text", text };
}

/** `result` with its text content carried as one text block. */
export function asBlocks(result: ToolResult): ToolResult {
  return typeof result.content === "string"
    ? { ...result, content: [textBlock(result.content)] }
    : result;
}

/** `result` with `piece` folded after its content. */
export function folded(result: ToolResult, piece = PIECE): ToolResult {
  const { content } = result;

  return typeof content === "string"
    ? { ...result, content: `${atFoldSeam(content)}\n\n${piece}` }
    : { ...result, content: [...content, textBlock(piece)] };
}
