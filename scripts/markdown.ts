// The one markdown fence writer for what the repository renders itself, the release tier's job summary and the
// third-party notices, each quoting text that may hold a fence of its own.

/** `text` in a fenced block whose fence is one backtick longer than any run inside it, so the text cannot close it. */
export function fenced(text: string): string {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((run) => run[0].length));
  const fence = "`".repeat(longest + 1);

  return `${fence}text\n${text.trimEnd()}\n${fence}`;
}
