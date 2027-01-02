// A laid tree as the harness meets it inside the fence, held in a memory file system (memfs): the fence's laid
// entries become the volume's directories, links, and files, a reader walks and resolves them as the harness would,
// and a reader that models what the harness writes before it reads (an install) writes into the volume. A copy's
// bytes stay on the host until read.

import { posix } from "node:path";
import { Volume } from "memfs";
import { byUtf8Bytes } from "../../shared/json.ts";
import { isUnreached } from "../../shared/paths.ts";
import type { Laid } from "../process/records.ts";

// Where a view mounts its laid tree inside its volume: a directory of its own, so a listed path that is a file has a
// place, and a link's `..` past the tree reaches the volume's empty root and nothing.
const VIEW_MOUNT = "/laid";

/** What an entry of a view is: a directory, a regular file, or a link, by the entry itself or through its links. */
export type ViewKind = "directory" | "file" | "link";

/** A file of a view: the host file a copy reads from, or the text the fence or a reader wrote into the volume. */
export type ViewFile =
  | { readonly kind: "host"; readonly from: string }
  | { readonly kind: "text"; readonly text: string };

/**
 * A laid tree as the harness meets it inside the fence: a volume holding the laid shapes under one mount (the
 * directories, the links by their text, a copy as an empty file, a written file by its bytes), the host file each
 * copy reads from by its path in the volume, and the path the harness has the tree at.
 */
export interface LaidView {
  readonly named: string;
  readonly volume: Volume;
  readonly sources: Map<string, string>;
}

// The volume path of a tree-relative path; the empty path is the mount itself.
function viewPath(path: string): string {
  return posix.join(VIEW_MOUNT, path);
}

/**
 * The laid entries as a view; nothing stands at the mount where nothing was laid. The volume resolves a link's text
 * lexically, `..` by name where the kernel climbs what the names before it reached; the two agree here because a laid
 * link's text names its resolved target from the link's own directory (`linkTo`), and every directory on that way is
 * laid as a directory.
 */
export function viewOf(named: string, laid: readonly Laid[]): LaidView {
  const volume = new Volume();
  const sources = new Map<string, string>();
  for (const entry of laid) {
    const at = viewPath(entry.path);
    if (entry.kind === "directory") {
      volume.mkdirSync(at, { recursive: true });
      continue;
    }

    volume.mkdirSync(posix.dirname(at), { recursive: true });
    if (entry.kind === "link") volume.symlinkSync(entry.link, at);
    else if (entry.kind === "copy") {
      volume.writeFileSync(at, "");
      sources.set(at, entry.from);
    } else volume.writeFileSync(at, Buffer.from(entry.bytes));
  }

  return { named, volume, sources };
}

/** An entry as a listing or a stat describes it: its name where listed, and what it is by its own stat. */
interface Described {
  isDirectory(): boolean;
  isFile(): boolean;
  isSymbolicLink(): boolean;
}

/** The kind of an entry by its own stat, as a walk reads it; nothing for what is never on a walk's way (a socket, a fifo). */
function kindOf(info: Described): ViewKind | undefined {
  if (info.isDirectory()) return "directory";
  if (info.isFile()) return "file";

  return info.isSymbolicLink() ? "link" : undefined;
}

/** A directory's listed entries as a walk reads them, each by its own kind, in byte order of their names; one of no kind left out. */
export function listedKinds(
  listed: readonly (Described & { readonly name: string | Buffer })[],
): [string, ViewKind][] {
  return listed
    .flatMap((entry): [string, ViewKind][] => {
      const kind = kindOf(entry);

      return kind === undefined ? [] : [[String(entry.name), kind]];
    })
    .toSorted(([a], [b]) => byUtf8Bytes(a, b));
}

/** What stands at a tree-relative path of the view: the entry itself, or what its links reach where `follow`; nothing where it reaches nothing (a missing path, a file on the way, a loop of links). */
export function viewKind(view: LaidView, path: string, follow: boolean): ViewKind | undefined {
  try {
    return kindOf(
      follow ? view.volume.statSync(viewPath(path)) : view.volume.lstatSync(viewPath(path)),
    );
  } catch (error) {
    if (isUnreached(error)) return undefined;

    throw error;
  }
}

/** The canonical tree-relative path a path of the view resolves to through its links, as the harness canonicalizes it; nothing where it reaches nothing or leaves the tree. */
export function viewCanonical(view: LaidView, path: string): string | undefined {
  let real: string;
  try {
    real = String(view.volume.realpathSync(viewPath(path)));
  } catch (error) {
    if (isUnreached(error)) return undefined;

    throw error;
  }
  const canonical = posix.relative(VIEW_MOUNT, real);

  return canonical === ".." || canonical.startsWith("../") ? undefined : canonical;
}

/** Removes what stands at a tree-relative path of the view, a link itself with its target kept, a file, or a directory whole; nothing where nothing stands there. A copy removed reads from its host file no more. */
export function viewRemove(view: LaidView, path: string): void {
  const kind = viewKind(view, path, false);
  if (kind === undefined) return;

  const at = viewPath(path);
  if (kind === "directory") view.volume.rmSync(at, { recursive: true, force: true });
  else view.volume.unlinkSync(at);
  for (const copied of [...view.sources.keys()]) {
    if (copied === at || copied.startsWith(`${at}/`)) view.sources.delete(copied);
  }
}

/** Writes a file of `text` at a tree-relative path of the view, the directories on the way made; a copy that stood there reads from its host file no more. */
export function viewWrite(view: LaidView, path: string, text: string): void {
  const at = viewPath(path);
  view.volume.mkdirSync(posix.dirname(at), { recursive: true });
  view.volume.writeFileSync(at, text);
  view.sources.delete(at);
}

/** Makes a directory at a tree-relative path of the view, the directories on the way with it. */
export function viewMkdir(view: LaidView, path: string): void {
  view.volume.mkdirSync(viewPath(path), { recursive: true });
}

/** The file at a path of the view, through its links: the host source of a copy, the text of a written file; nothing where no regular file stands there. */
export function viewFile(view: LaidView, path: string): ViewFile | undefined {
  const canonical = viewCanonical(view, path);
  if (canonical === undefined || viewKind(view, canonical, false) !== "file") return undefined;

  const at = viewPath(canonical);
  const from = view.sources.get(at);

  return from === undefined
    ? { kind: "text", text: String(view.volume.readFileSync(at, "utf8")) }
    : { kind: "host", from };
}

/** The entries of the directory at a path of the view, through its links, each by its own kind, in byte order of their names; none where no directory stands there. */
export function viewEntries(view: LaidView, path: string): [string, ViewKind][] {
  let listed: ReturnType<Volume["readdirSync"]>;
  try {
    listed = view.volume.readdirSync(viewPath(path), { withFileTypes: true });
  } catch (error) {
    if (isUnreached(error)) return [];

    throw error;
  }

  // memfs types the listing as names or entries whatever the options say; with file types asked, each is an entry.
  return listedKinds(
    listed.flatMap((entry) => (typeof entry === "string" || Buffer.isBuffer(entry) ? [] : [entry])),
  );
}
