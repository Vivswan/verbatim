// acorn-globals ships no declarations; this declares the one function it exports, in the shape its index.js gives:
// each undeclared name referenced by the program, with its nodes, each node carrying its ancestors (itself last).
declare module "acorn-globals" {
  import type { Node } from "acorn";

  /** A node acorn-globals found referencing an undeclared name, with the walk's ancestors at that node, the node itself last. */
  export type Reference = Node & { readonly parents: readonly Node[] };

  /** One undeclared name the program references, with every referencing node. */
  export interface Found {
    readonly name: string;
    readonly nodes: readonly Reference[];
  }

  /** The undeclared names `program` references, sorted by name. */
  export default function detect(program: Node): Found[];
}
