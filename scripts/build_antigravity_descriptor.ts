#!/usr/bin/env bun
// Builds src/harnesses/antigravity/session/descriptor.json: the messages of agy's conversation store, as the
// agy-reader project recovered them from the agy 1.6.4 release binary, compiled into protobufjs's JSON root form.
// The upstream files are fetched at the pinned commit into a temp directory and parsed; of the whole closure only
// the types the three stored messages reach are written, as the one file the plug-in loads; the temp directory is
// removed on every path. Rerun this when the pin moves.

import { execFile } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import protobuf from "protobufjs";

const REPO_ROOT = resolve(import.meta.dir, "..");
const OUT = join(REPO_ROOT, "src", "harnesses", "antigravity", "session", "descriptor.json");
const BIOME = join(REPO_ROOT, "node_modules", ".bin", "biome");
const UPSTREAM_URL = "https://github.com/mjacobs/agy-reader";
const UPSTREAM_COMMIT = "8eabeb067b1c5dbe24257b8066829d28ed1029ca";
const SNAPSHOT_DIR = "artifacts/proto-snapshots/agy-1.6.4-043f28fec0cb/proto";
const STORED_MESSAGES = [
  "gemini_coder.Step",
  "exa.cortex_pb.CortexStepMetadata",
  "exa.cortex_pb.CortexTrajectoryMetadata",
];

const run = promisify(execFile);

function protoFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".proto"))
    .map((entry) => join(entry.parentPath, entry.name))
    .sort();
}

async function fetchSnapshot(into: string): Promise<string> {
  const git = (...args: string[]): Promise<unknown> => run("git", args, { cwd: into });
  await git("init", "--quiet");
  await git("remote", "add", "origin", UPSTREAM_URL);
  await git("fetch", "--quiet", "--depth", "1", "--filter=blob:none", "origin", UPSTREAM_COMMIT);
  await git("sparse-checkout", "set", "--no-cone", SNAPSHOT_DIR);
  await git("checkout", "--quiet", "FETCH_HEAD");

  return join(into, SNAPSHOT_DIR);
}

type Named = protobuf.Type | protobuf.Enum;

// Every message and enum a stored message reaches through its fields, map values included.
function reachable(root: protobuf.Root): Named[] {
  const seen = new Set<Named>();
  const visit = (object: Named): void => {
    if (seen.has(object)) return;

    seen.add(object);
    if (!(object instanceof protobuf.Type)) return;
    for (const field of object.fieldsArray) {
      const target = field.resolve().resolvedType;
      if (target !== null) visit(target);
    }
  };
  for (const name of STORED_MESSAGES) visit(root.lookupType(name));

  return [...seen].sort((a, b) => (a.fullName < b.fullName ? -1 : 1));
}

// Each kept type sits at its full name in the JSON tree; a parent that is itself not kept becomes a bare namespace,
// which resolves the same way. A kept type's own `nested` list is dropped, since kept members are placed by name,
// and the kept list is sorted by full name, so a parent is always placed before its nested children.
function placed(kept: readonly Named[]): protobuf.INamespace {
  const tree: protobuf.INamespace = { nested: {} };
  for (const object of kept) {
    const segments = object.fullName.slice(1).split(".");
    const name = segments.pop() as string;
    let node = tree;
    for (const segment of segments) {
      node.nested ??= {};
      node.nested[segment] ??= { nested: {} };
      node = node.nested[segment] as protobuf.INamespace;
    }
    const { nested: _dropped, ...own } = object.toJSON() as protobuf.INamespace;
    node.nested ??= {};
    node.nested[name] = { ...own, ...(node.nested[name] ?? {}) };
  }

  return tree;
}

function compile(dir: string): protobuf.INamespace {
  const root = new protobuf.Root();
  for (const file of protoFiles(dir)) {
    protobuf.parse(readFileSync(file, "utf8"), root, { keepCase: true });
  }
  root.resolveAll();

  return placed(reachable(root));
}

async function build(): Promise<void> {
  const scratch = mkdtempSync(join(tmpdir(), "verbatim-agy-proto-"));
  try {
    const descriptor = compile(await fetchSnapshot(scratch));
    writeFileSync(OUT, `${JSON.stringify(descriptor)}\n`);
    await run(BIOME, ["format", "--write", OUT]);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }

  process.stdout.write(`${OUT}: ${UPSTREAM_URL} at ${UPSTREAM_COMMIT}, ${SNAPSHOT_DIR}\n`);
}

if (import.meta.main) {
  await build();
}
