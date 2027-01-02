// The config.toml file as Codex's loader reads it: its name under the harness home, the TOML parse that keeps
// integers apart from floats, and the home's read, the one strict read every layer's file gets.
import { join } from "node:path";
import { parse as parseToml, TomlError } from "smol-toml";
import { homeViewOf, type View } from "../../contract/placement/view.ts";
import type { Placement } from "../../contract/records/records.ts";
import { strictText } from "../harness/files.ts";

export const CONFIG_FILE = "config.toml";

/** A config.toml as the derive reads it: its table, and the file a refusal at a key path names, the one whose value won that path. */
export interface ConfigFile {
  /** The table, absent for a home with no config.toml. */
  readonly table: Record<string, unknown> | undefined;

  /** The file the value at `key`, or at a sub-key under it, came from, as the harness names it. */
  readonly fileOf: (key: string, ...within: readonly string[]) => string;
}

/** A project layer's config.toml as the loader loads it, trusted or not (`discover_project_layers`): a missing file is an empty table. */
export interface ProjectLayer extends ConfigFile {
  readonly table: Record<string, unknown>;
}

/** The home's config.toml as read once per derivation, or the same under the trusted layers' measured keys once `layeredSettings` laid them over it. */
export interface HomeConfig extends ConfigFile {
  /** The config.toml under the harness home, read or not; the launcher lays its forwarded keys there. */
  readonly path: string;

  /** The placement: the user home a path's leading `~` expands against (`dirs::home_dir`: HOME, which the fence sets to it), and the workspace whose files the tree holds. */
  readonly placement: Placement;

  /** The placement's view, which every read of a file the table names goes through. */
  readonly view: View;
}

/**
 * config.toml as TOML, its integers kept apart from its floats (`integersAsBigInt`: Codex's `Option<i64>` keys refuse
 * `10000.0`), for the derivation and the launcher alike.
 *
 * @throws {Error} a file Codex itself could not load, refused by its path and the parse position alone, since the
 * parser quotes the file's lines in its message and a config.toml can hold private values
 */
export function parsedConfig(path: string, text: string): Record<string, unknown> {
  try {
    return parseToml(text, { integersAsBigInt: true });
  } catch (error) {
    const position = error instanceof TomlError ? `:${error.line}:${error.column}` : "";
    throw new Error(`${path}${position} is not TOML`);
  }
}

/**
 * The table config.toml under the harness home holds, as the launcher and the derivation read it, through the one
 * strict read every layer gets (`read_file_text`); absent for a home with none, which has run Codex only under the
 * launcher, whose config every live run writes.
 *
 * @throws {Error} the file is not TOML, by its path and position; a directory at the path, or bytes that are not
 * UTF-8, which stop Codex before any turn
 */
export function homeTable(view: View, home: string): Record<string, unknown> | undefined {
  const path = join(home, CONFIG_FILE);
  const text = strictText(view, path, path);

  return text === undefined ? undefined : parsedConfig(path, text);
}

/** config.toml as the derivation reads it in `placement` over `view` (the home through `homeViewOf`), once per derivation; the home's file names every key of its own. */
export function homeConfig(view: View, placement: Placement): HomeConfig {
  const path = join(placement.home, CONFIG_FILE);

  return {
    path,
    table: homeTable(homeViewOf(view, placement), placement.home),
    placement,
    view,
    fileOf: () => path,
  };
}
