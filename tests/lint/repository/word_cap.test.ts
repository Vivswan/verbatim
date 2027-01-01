// The 70-word cap on a paragraph or a tight list item of the pages is the working-text probe's rule, a script run
// from outside the repository, so nothing here held it: rows of 74 and 79 words passed every test and reached main.
import { expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { List, Nodes } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmTableFromMarkdown } from "mdast-util-gfm-table";
import { gfmTable } from "micromark-extension-gfm-table";
import { ancestors, flat, visit } from "tree-visit";
import { STORE_CAP } from "../../helpers/host/constants.ts";
import { gapsPagePath, gapsPagesUnder } from "../../helpers/repo/gaps_rows.ts";

setDefaultTimeout(STORE_CAP);

// Three levels up: this file sits in tests/lint/repository/.
const REPO_ROOT = resolve(import.meta.dir, "..", "..", "..");

// The pages read beside the gaps pages: the index, and the two the probe reads with it.
const OTHER_PAGES = ["GAPS.md", "README.md", "CONTRIBUTING.md"];

// Words a paragraph or list item may reach; one more is a finding.
const CAP = 70;

// The page's tree as tree-visit walks it: a node's children, none for a leaf.
const TREE = { getChildren: (node: Nodes): Nodes[] => ("children" in node ? node.children : []) };

/** A paragraph or a tight list item of a page: the noun a finding names it by, the line it starts on, and the text a reader sees. */
interface Unit {
  readonly kind: "paragraph" | "list item";
  readonly line: number;
  readonly text: string;
}

// What one node adds to the text a reader sees: a comment nothing (it joins what it sits between), any other inline
// HTML at most a break, a hard break a line, a leaf its value, a container nothing (its children carry it).
function textOf(node: Nodes): string {
  if (node.type === "html") return node.value.startsWith("<!--") ? "" : " ";
  if (node.type === "break") return "\n";
  return "value" in node ? node.value : "";
}

// mdast-util-to-string joins the words around a hard break (`w69\` then `w70` on the next line read as one word),
// so a unit over the cap by one would count at the cap there.
function visibleText(node: Nodes): string {
  return flat(node, TREE).map(textOf).join("");
}

// A blank line between sibling items, or between an item's direct blocks, makes the list loose, and every item then
// renders as a paragraph.
function isTight(list: List): boolean {
  return !list.spread && !list.children.some((item) => item.spread);
}

function startLine(node: Nodes): number {
  const line = node.position?.start.line;
  if (line === undefined) throw new Error(`${node.type} node without a position`);

  return line;
}

function wordCount(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

/** Every paragraph of a page in page order, a tight list's item named as one; a table, a fence, and a heading hold none. */
function unitsOf(markdown: string): Unit[] {
  const tree = fromMarkdown(markdown, {
    extensions: [gfmTable()],
    mdastExtensions: [gfmTableFromMarkdown()],
  });
  const units: Unit[] = [];
  visit<Nodes>(tree, {
    ...TREE,
    onEnter: (node, indexPath) => {
      if (node.type !== "paragraph") return;

      const [list, item] = ancestors(tree, indexPath, TREE).slice(-2);
      const bare = item?.type === "listItem" && list?.type === "list" && isTight(list);
      units.push({
        kind: bare ? "list item" : "paragraph",
        line: startLine(node),
        text: visibleText(node),
      });
      return "skip";
    },
  });

  return units;
}

/** Each unit of a page over the cap, one line each as the probe prints it. */
function overCap(page: string, markdown: string): string[] {
  const findings: string[] = [];
  for (const unit of unitsOf(markdown)) {
    const words = wordCount(unit.text);
    if (words <= CAP) continue;

    findings.push(`${page}:${unit.line}: ${unit.kind} of ${words} words; the cap is ${CAP}`);
  }

  return findings;
}

function words(count: number): string {
  return Array.from({ length: count }, (_, index) => `w${index + 1}`).join(" ");
}

test(`every paragraph and list item of the gaps pages, GAPS.md, README.md and CONTRIBUTING.md is within ${CAP} words, the working-text probe's cap, which no check of the repository held`, () => {
  const pages = [
    ...OTHER_PAGES.map((page) => [page, readFileSync(resolve(REPO_ROOT, page), "utf8")] as const),
    ...[...gapsPagesUnder(REPO_ROOT)].map(([name, text]) => [gapsPagePath(name), text] as const),
  ];

  expect(pages.flatMap(([page, text]) => overCap(page, text))).toEqual([]);
});

test("the planted page names each unit over the cap as the probe counts it: a code span counts, a comment does not, a hard break or a tag parts words, an item's blank line loosens its list, a bullet stands alone, a table and a fence hold none", () => {
  const planted = [
    words(CAP + 1),
    "",
    words(CAP),
    "",
    `- \`kind\` ${words(CAP)}`,
    `- \`kind\` ${words(CAP - 1)}`,
    "- `kind` a row under the cap with a bullet over it",
    `  - ${words(CAP + 1)}`,
    "",
    `${words(CAP - 1)} \`w70 w71\` <!-- ${words(10)} -->`,
    "",
    `${words(CAP - 1)}\\`,
    "w70 w71",
    "",
    "| a | b |",
    "| - | - |",
    `| ${words(CAP + 1)} | c |`,
    "",
    "```text",
    words(CAP + 1),
    "```",
    "",
    "- a loose list",
    "",
    `- ${words(CAP + 1)}`,
    "",
    `${words(CAP - 1)}<br>w70 w71`,
    "",
    `- \`kind\` ${words(CAP)}`,
    "- an item of two blocks, the blank line between them its own",
    "",
    "  its second block",
  ].join("\n");

  expect(overCap("planted.md", planted)).toEqual([
    `planted.md:1: paragraph of 71 words; the cap is ${CAP}`,
    `planted.md:5: list item of 71 words; the cap is ${CAP}`,
    `planted.md:8: list item of 71 words; the cap is ${CAP}`,
    `planted.md:10: paragraph of 71 words; the cap is ${CAP}`,
    `planted.md:12: paragraph of 71 words; the cap is ${CAP}`,
    `planted.md:25: paragraph of 71 words; the cap is ${CAP}`,
    `planted.md:27: paragraph of 71 words; the cap is ${CAP}`,
    `planted.md:29: paragraph of 71 words; the cap is ${CAP}`,
  ]);
});
