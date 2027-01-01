// The YAML frontmatter of a skill or agent file as the harness reads it: between the first two `---` lines, parsed
// as YAML, and read again with every plain value quoted when the parser refuses it.
//
// gray-matter parses the block once, so `description: Build for AWS: ECS` (a colon-space in a plain value) is an
// error to it where the harness reads the value again quoted.
// Its fence grammar also admits a language after `---`.

import { parse } from "yaml";

/** The frontmatter block at the start of a file: the text between its fences in group 1. */
export const FRONTMATTER = /^---\r?\n(?:([\s\S]*?)\r?\n)?---(?:\r?\n|$)/;

// A `key: value` line whose value is plain: neither quoted nor a block or folded scalar marker.
const VALUE_LINE = /^([ \t]*[^\s:#-][^:\n]*?):[ \t]+(?!["'|>])(.+)$/gm;

function parsedFields(frontmatter: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = parse(frontmatter);

    return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
  } catch {
    return undefined;
  }
}

/**
 * The fields a frontmatter text declares; one YAML refuses is read again with each plain value quoted (2.1.353 lists
 * `description: [unclosed` as `[unclosed`); one refused twice is malformed, which is `undefined`, where the skills
 * page says the file loads with empty metadata and no description to match against.
 */
export function fieldsOf(frontmatter: string): Record<string, unknown> | undefined {
  const quoted = frontmatter.replace(
    VALUE_LINE,
    (_line, key: string, value: string) => `${key}: ${JSON.stringify(value)}`,
  );

  return parsedFields(frontmatter) ?? parsedFields(quoted);
}
