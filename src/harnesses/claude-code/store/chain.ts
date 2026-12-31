// The chain the harness reads out of a session file on resume, and the rows it leaves behind. A file's chain rows
// are a forest linked by `parentUuid`; measured at 2.1.353 in the fence (GAPS `forked-chain`), the harness takes one
// leaf, sends its ancestors with every row of their responses, and answers each call among them with the first
// result row in the file for it, on the chain or off; every other chain row stays in the file unsent. The reader
// keeps the chain's rows as steps, one chain per tree (a compaction starts one, where the harness stood when it
// compacted), a call's result from the chain's own row where it has one and from the first row off the chain
// otherwise, and the rest ride on the next step's record, so the file writes back as it was. The walk runs over an
// index of the rows, a node of ids and links per chain row, so a file is indexed in one pass and no row is held.

import { flat } from "tree-visit";
import type { ChainRow, Row, StoreRow } from "../harness/records.ts";
import { COMPACT_BOUNDARY, isChainRow, LAST_PROMPT_KIND } from "../harness/records.ts";
import { callIdsOf, resultIdsOf } from "./retained.ts";
import type { Line } from "./rows.ts";

/** What the walk reads of a chain row, held in place of the row: its line, its links, and the ids it carries. */
interface Node {
  readonly line: number;
  readonly uuid: string;
  readonly parentUuid: string | null;
  readonly logicalParentUuid: string | undefined;
  /** Whether the row is a compaction's boundary, which starts a tree of its own. */
  readonly boundary: boolean;
  /** The response a row of a response belongs to, by its message id. */
  readonly messageId: string | undefined;
  readonly callIds: readonly string[];
  readonly resultIds: readonly string[];
}

/** The forest: every chain row in file order, found by uuid, with the later rows each one is the parent of. */
interface Forest {
  readonly nodes: readonly Node[];
  readonly byUuid: ReadonlyMap<string, Node>;
  readonly children: ReadonlyMap<Node, readonly Node[]>;
}

/** The rows hanging from one root, in file order. */
interface Tree {
  readonly root: Node;
  readonly members: readonly Node[];
}

function nodeOf(row: ChainRow, line: number): Node {
  return {
    line,
    uuid: row.uuid,
    parentUuid: row.parentUuid,
    logicalParentUuid:
      typeof row.logicalParentUuid === "string" ? row.logicalParentUuid : undefined,
    boundary: row.type === "system" && row.subtype === COMPACT_BOUNDARY,
    messageId: row.type === "assistant" ? row.message.id : undefined,
    callIds: callIdsOf(row),
    resultIds: resultIdsOf(row),
  };
}

// The row a node hangs from: by `parentUuid`, and for a boundary, which starts a tree of its own, by its
// `logicalParentUuid`, the link the harness follows when a `last-prompt` row names a row before the boundary.
function linksOf(node: Node): string[] {
  return [node.parentUuid, node.logicalParentUuid].filter(
    (link): link is string => typeof link === "string",
  );
}

// The first row of a uuid is the one a link names; a file never repeats one, and a later repeat hangs where it
// says, found by nothing. A child is a later row, so the subtrees never loop.
function forestOf(nodes: readonly Node[]): Forest {
  const byUuid = new Map<string, Node>();
  for (const node of nodes) {
    if (!byUuid.has(node.uuid)) byUuid.set(node.uuid, node);
  }

  const children = new Map<Node, Node[]>();
  for (const node of nodes) {
    for (const link of linksOf(node)) {
      const parent = byUuid.get(link);
      if (parent === undefined || parent.line >= node.line) continue;

      const siblings = children.get(parent) ?? [];
      siblings.push(node);
      children.set(parent, siblings);
    }
  }

  return { nodes, byUuid, children };
}

function parentOf(node: Node, forest: Forest): Node | undefined {
  return node.parentUuid === null ? undefined : forest.byUuid.get(node.parentUuid);
}

// The leaf the harness resumes from: the file's last chain row, or, where the last `last-prompt` row names a chain
// row of the file, the last chain row among that row and its descendants through both links.
function leafOf(leafUuid: unknown, forest: Forest): Node | undefined {
  const named = typeof leafUuid === "string" ? forest.byUuid.get(leafUuid) : undefined;
  if (named === undefined) return forest.nodes.at(-1);

  const subtree = new Set(
    flat(named, { getChildren: (node) => [...(forest.children.get(node) ?? [])] }),
  );

  return forest.nodes.findLast((node) => subtree.has(node));
}

// A node and its ancestors by `parentUuid`, up to a root: a row with no parent, or one whose parent the file
// lacks; a boundary's logical link joins trees for the leaf alone. The walk is a flattening of the one-child tree
// each node's parent makes, which stops where a link comes back to a node already walked.
function ancestorsOf(node: Node, forest: Forest): Node[] {
  return flat(node, {
    getChildren: (current) => {
      const parent = parentOf(current, forest);

      return parent === undefined ? [] : [parent];
    },
    onDetectCycle: "skip",
    reuseIndexPath: true,
  });
}

// The trees of the forest, each node's root resolved once: a node's root is its parent's, found on the way up at
// the first node already placed.
function treesOf(forest: Forest): Tree[] {
  const rootOf = new Map<Node, Node>();
  for (const node of forest.nodes) {
    const path: Node[] = [];
    const walked = new Set<Node>();
    let current: Node | undefined = node;
    while (current !== undefined && !rootOf.has(current) && !walked.has(current)) {
      path.push(current);
      walked.add(current);
      current = parentOf(current, forest);
    }

    const root = current === undefined ? (path.at(-1) as Node) : (rootOf.get(current) ?? current);
    for (const placed of path) rootOf.set(placed, root);
  }

  return [...Map.groupBy(forest.nodes, (node) => rootOf.get(node) as Node)].map(
    ([root, members]) => ({ root, members }),
  );
}

// The row a boundary row says the harness stood at when it compacted, where the file holds it.
function compactedFrom(root: Node, forest: Forest): Node | undefined {
  if (!root.boundary || root.logicalParentUuid === undefined) return undefined;

  return forest.byUuid.get(root.logicalParentUuid);
}

// The trees of the selected conversation, each with its leaf: the leaf's own tree, then, while the tree's root is
// a boundary naming a row of an earlier tree, that tree with the named row as its leaf. A tree outside that line
// (another root, a branch whose anchor a cut took) is no chain's, as the harness walks from the file's leaf alone.
function selectedLeaves(forest: Forest, trees: readonly Tree[], leaf: Node): Map<Tree, Node> {
  const treeOf = new Map(
    trees.flatMap((tree) => tree.members.map((member) => [member, tree] as const)),
  );
  const leaves = new Map<Tree, Node>();
  let current: Node | undefined = leaf;
  while (current !== undefined) {
    const tree = treeOf.get(current) as Tree;
    if (leaves.has(tree)) break;

    leaves.set(tree, current);
    current = compactedFrom(tree.root, forest);
  }

  return leaves;
}

// The rows of one response are read whole, by message id, as the harness sends them: a row of it the leaf's walk
// misses (a text after the calls, whose result rows hang from the call rows) goes with the rest.
function responseRows(forest: Forest, chain: ReadonlySet<Node>): Node[] {
  const ids = new Set<string>();
  for (const node of chain) {
    if (node.messageId !== undefined) ids.add(node.messageId);
  }

  return forest.nodes.filter(
    (node) => !chain.has(node) && node.messageId !== undefined && ids.has(node.messageId),
  );
}

// The result rows read beside the chain: for a call a chain row makes that no chain row answers, the first row in
// the file off the chain answering it, as the harness sends it; that row alone, whatever hangs below it.
function pulledResults(forest: Forest, chain: ReadonlySet<Node>): Node[] {
  const calls = new Set<string>();
  const answered = new Set<string>();
  for (const node of chain) {
    for (const id of node.callIds) calls.add(id);
    for (const id of node.resultIds) answered.add(id);
  }

  const pulled: Node[] = [];
  for (const node of forest.nodes) {
    if (chain.has(node)) continue;

    if (!node.resultIds.some((id) => calls.has(id) && !answered.has(id))) continue;

    pulled.push(node);
    for (const id of node.resultIds) answered.add(id);
  }

  return pulled;
}

/**
 * The index of one file's rows for the chain walk, built from the rows as they are read: a node per chain row in
 * file order, and what the last `last-prompt` row names as the leaf. Nothing of a row is held but its ids and
 * links, so a file of any size is indexed in one pass.
 */
export class ChainIndex {
  readonly #nodes: Node[] = [];
  #leafUuid: unknown;

  /** Takes the next row of the file, in file order. */
  add({ row, line }: Line): void {
    if (row.type === LAST_PROMPT_KIND) this.#leafUuid = row.leafUuid;
    if (isChainRow(row)) this.#nodes.push(nodeOf(row, line));
  }

  /**
   * The lines of the chain rows the reader carries on the next step's record instead of reading as steps, the rows
   * outside its selected steps (the harness sends some of them all the same: the first result row in the file for
   * a call, GAPS forked-chain): every row off the chains of the selected conversation's trees (selectedLeaves) and
   * every row of a tree outside that conversation, except, wherever in the file it stands, a row of a response on
   * the chain (responseRows) and the first row answering a chain call no chain row answers (pulledResults).
   */
  deadLines(): ReadonlySet<number> {
    const forest = forestOf(this.#nodes);
    const leaf = leafOf(this.#leafUuid, forest);
    const chain = new Set<Node>();
    for (const own of leaf === undefined
      ? []
      : selectedLeaves(forest, treesOf(forest), leaf).values()) {
      for (const node of ancestorsOf(own, forest)) chain.add(node);
    }
    for (const node of responseRows(forest, chain)) chain.add(node);

    const live = new Set([...chain, ...pulledResults(forest, chain)]);

    return new Set(forest.nodes.flatMap((node) => (live.has(node) ? [] : [node.line])));
  }
}

/**
 * The dead lines (ChainIndex.deadLines) of `rows` as a file would hold them, one per line in order: the rows a
 * writer is about to lay out, or a test's, which no read through the store boundary has typed.
 */
export function deadLinesOf(rows: readonly StoreRow[]): ReadonlySet<number> {
  const index = new ChainIndex();
  for (const [at, row] of rows.entries()) index.add({ row: row as Row, line: at + 1 });

  return index.deadLines();
}
