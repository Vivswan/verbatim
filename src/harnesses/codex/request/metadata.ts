// The `x-codex-turn-metadata` string as Codex fills it (`responses_metadata.rs`): the key it travels under in the
// body's client metadata and the head, the payload's field order, its `workspaces` object read in-process through
// the git layer (`collect_git_workspaces`, core/src/turn_metadata.rs: every remote's fetch url, HEAD's commit, and
// whether the status lists anything), and the string's spelling (a remote map in byte order, every character
// outside ASCII escaped) within Codex's byte bound. The object composes from a canonical repository alone: each
// remote's first url in the recognised grammar, led by at most one insteadOf prefix, transfer.credentialsInUrl
// unset, a branch's upstream whole or absent; any other state refuses by name, pointing at --live, since what
// Codex's git makes of it is never modelled here.
import { isIPv4, isIPv6 } from "node:net";
import { isDeepStrictEqual } from "node:util";
import { fullFormats } from "ajv-formats/dist/formats.js";
import asciiJson from "ascii-json";
import { mapValues, omit, partition, pick, sortBy } from "es-toolkit";
import stableStringify from "json-stable-stringify";
import {
  ConfigError,
  type GitConfiguration,
  lastValue,
  type Rewrite,
  refuseUnenumerated,
  remoteUrls,
  rewritesOf,
  rewrittenUrl,
} from "../../../git/config.ts";
import {
  configuredRepository,
  headOid,
  RefError,
  type Repository,
} from "../../../git/repository.ts";
import type { StatusCommand } from "../../../git/status.ts";
import { shortStatusSync } from "../../../git/sync.ts";
import type { SlotValues } from "../../../profile/store/records.ts";
import {
  byUtf8Bytes,
  isJsonObject,
  type JsonObject,
  type JsonValue,
  parsedObject,
} from "../../../shared/json.ts";
import { FRESH, hostRealOf, lstatOf, viewOf } from "../../contract/placement/view.ts";
import type { Placement } from "../../contract/records/records.ts";
import { checkoutOf } from "../config/trust.ts";

/** The client metadata key whose string carries the turn's own ids, model, and start; the model slot's site inside it is declared by that key. */
export const TURN_METADATA = "x-codex-turn-metadata";

// The turn metadata payload's own fields, in the order Codex serializes them (`CodexTurnMetadataPayload`,
// `responses_metadata.rs`); every other key is one of its `extra` map, sorted after them.
const TURN_METADATA_FIELDS: readonly string[] = [
  "guardian_recorded_items",
  "installation_id",
  "session_id",
  "thread_id",
  "agent_name",
  "turn_id",
  "window_id",
  "window_number",
  "context_window_id",
  "request_kind",
  "history_initialization",
  "forked_from_thread_id",
  "forked_from_ordinal_exclusive",
  "parent_thread_id",
  "parent_turn_id",
  "root_turn_id",
  "sampling_request_id",
  "predecessor_response_ids",
  "subagent_kind",
  "thread_source",
  "turn_trigger",
  "sandbox",
  "sandbox_mode",
  "auto_review_enabled",
  "node_repl_auto_review_required",
  "node_repl_disabled",
  "workspaces",
  "tool_namespaces_info",
  "turn_started_at_unix_ms",
  "history_ingest_requested",
  "analytics_enabled",
  "compaction",
];

// The payload fields Codex fills from the asked model's catalog entry once, when it makes the turn's metadata
// state (`TurnMetadataState::new`, core/src/turn_metadata.rs: `computer_use_review_required` and
// `node_repl_disabled` of the turn context's `ModelInfo`), and keeps through `with_model` (turn_context.rs); a
// compaction's string takes no execution metadata, so under the previous model it carries the asked model's.
const ASKED_MODEL_FIELDS: readonly string[] = [
  "node_repl_auto_review_required",
  "node_repl_disabled",
];

/** The payload field holding the workspaces object: one entry per repository Codex's cwd sits in, keyed by its root. */
export const WORKSPACES_KEY = "workspaces";

const REMOTE_URLS_KEY = "associated_remote_urls";

const COMMIT_HASH_KEY = "latest_git_commit_hash";

const HAS_CHANGES_KEY = "has_changes";

const PREDECESSORS_KEY = "predecessor_response_ids";

const SAMPLING_ID_KEY = "sampling_request_id";

// Codex bounds the string at this many bytes (MAX_TURN_METADATA_BYTES, `bounded_turn_metadata_json`).
const TURN_METADATA_BYTES = 8096;

// Codex's status switches no filter driver off and passes the branch header's lines over
// (`get_worktree_status_in_repo`, `parse_worktree_status`).
const STATUS_COMMAND: StatusCommand = { disabledFilters: "none", branchHeader: "passed" };

const SCHEME_SEPARATOR = "://";

// The url grammar the derive recognises: the URL and scp-like forms Codex's sanitizer (`SanitizedGitUrl` over
// gix-url 0.40.1's own parser, simple_url.rs) keeps, read in its source; a local path or another scheme refuses by
// name. git-url-parse normalizes a spelling (the host lowercased, the path rebuilt), which is not what
// SanitizedGitUrl keeps, so the grammar is read here: http and https, and the three spellings gix-url reads as ssh
// (`Scheme::from`, exact in case).
const HTTP_SCHEMES = new Set(["http", "https"]);

const SSH_SCHEMES = new Set(["ssh", "ssh+git", "git+ssh"]);

const URL_SCHEMES = new Set([...HTTP_SCHEMES, ...SSH_SCHEMES]);

// A host name as DNS spells it: ajv-formats' `hostname` grammar (labels of letters, digits and inner hyphens, at
// most 63 each and 253 together).
const HOST_NAME = fullFormats.hostname as RegExp;

// ssh's conventional user, a transport identity SanitizedGitUrl keeps.
const SSH_GIT_USER = "git";

const GIT_SLOT_TRUE = "true";

// The remote name git gives this repository itself, a local branch's upstream (`branch.<name>.remote = .`).
const LOCAL_REMOTE = ".";

// The mark on a remote map, whose keys json-stable-stringify orders by bytes as Codex's BTreeMap does; a JS object
// lists a name of digits first whatever its insertion order, so the serializer reads the mark, never the object.
const BYTE_ORDERED = Symbol("byte ordered");

/** A URL form split at its authority: the scheme as spelled, the userinfo before the authority's last `@` where one stands, the host and port after it, and the path from where the authority ends. */
interface UrlForm {
  readonly scheme: string;
  readonly userinfo: string | undefined;
  readonly hostPort: string;
  readonly path: string;
}

/** The remotes of a configuration: its rewrites, and each remote's first spelled url by name. */
interface Remotes {
  readonly rewrites: readonly Rewrite[];
  readonly urls: ReadonlyMap<string, string>;
}

function unmeasuredWorkspaces(state: string): Error {
  return new Error(
    `${state}; what Codex sends in its turn metadata then is unmeasured (GAPS workspaces); run with --live`,
  );
}

/**
 * The turn metadata payload with `key` set: inserted where it lacks the key, or removed where `value` is none.
 *
 * Codex serializes the payload's own fields in their order and its `extra` map after them in key order
 * (`CodexTurnMetadataPayload` with a flattened BTreeMap, an absent option skipped), so an inserted key lands in its
 * run's order, a replaced one keeps its place.
 */
export function withField(
  object: JsonObject,
  key: string,
  value: JsonValue | undefined,
): JsonObject {
  if (value === undefined) return omit(object, [key]);
  if (Object.hasOwn(object, key)) return { ...object, [key]: value };

  const [own, extras] = partition([...Object.entries(object), [key, value] as const], ([name]) =>
    TURN_METADATA_FIELDS.includes(name),
  );

  return Object.fromEntries([
    ...sortBy(own, [([name]) => TURN_METADATA_FIELDS.indexOf(name)]),
    ...sortBy(extras, [([name]) => name]),
  ]);
}

/** The turn metadata fields the asked model's catalog entry decides (`ASKED_MODEL_FIELDS`), as the live client metadata `metadata` carries them in its string: each standing there with its value; none where it lacks them or no object decodes. */
export function askedModelFields(metadata: JsonValue | undefined): Record<string, JsonValue> {
  const text = isJsonObject(metadata) ? metadata[TURN_METADATA] : undefined;
  const payload = typeof text === "string" ? parsedObject(text) : undefined;

  return payload === undefined ? {} : pick(payload, ASKED_MODEL_FIELDS);
}

// The parts of a URL form, none where the text has no `://`: the authority to gix-url's boundary (the first slash,
// or under http the first of `/`, `?` and `#`), its userinfo before the last `@` (`rsplit_once`, as Codex splits
// it too).
function urlFormOf(url: string): UrlForm | undefined {
  const separator = url.indexOf(SCHEME_SEPARATOR);
  if (separator === -1) return undefined;

  const scheme = url.slice(0, separator);
  const rest = url.slice(separator + SCHEME_SEPARATOR.length);
  const stops = HTTP_SCHEMES.has(scheme) ? ["/", "?", "#"] : ["/"];
  const ends = stops.map((stop) => rest.indexOf(stop)).filter((index) => index !== -1);
  const end = ends.length === 0 ? rest.length : Math.min(...ends);
  const authority = rest.slice(0, end);
  const at = authority.lastIndexOf("@");

  return {
    scheme,
    userinfo: at === -1 ? undefined : authority.slice(0, at),
    hostPort: authority.slice(at + 1),
    path: rest.slice(end),
  };
}

// A percent-encoded text decoded as gix-url decodes a user; the text itself where it decodes to no UTF-8.
function percentDecoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

// A refusal of a remote's url by the remote and the reason alone: the url's bytes, which may carry a credential,
// reach no message.
function unrecognizedUrl(name: string, what: string): Error {
  return unmeasuredWorkspaces(
    `remote.${name}.url ${what}, outside the grammar this reader spells as Codex's sanitizer would`,
  );
}

// A host as an authority spells it after its userinfo, before `:` and the port where one stands; a bracketed IPv6
// literal keeps its colons.
function hostOf(hostPort: string): string {
  const close = hostPort.startsWith("[") ? hostPort.indexOf("]") : -1;
  const colon = hostPort.indexOf(":", close + 1);

  return colon === -1 ? hostPort : hostPort.slice(0, colon);
}

// Whether a host is one the grammar reads: a DNS name, an IPv4 address, or a bracketed IPv6 address.
function hostRead(host: string): boolean {
  if (host.startsWith("[") && host.endsWith("]")) return isIPv6(host.slice(1, -1));

  return isIPv4(host) || HOST_NAME.test(host);
}

// The first of `refusals` that holds, thrown by name; none where the grammar reads the url whole.
function refuseOutsideGrammar(
  name: string,
  refusals: readonly (readonly [holds: boolean, what: string])[],
): void {
  const refused = refusals.find(([holds]) => holds);
  if (refused !== undefined) throw unrecognizedUrl(name, refused[1]);
}

// A URL form less its authority's userinfo, as SanitizedGitUrl rebuilds it over gix-url's parse (the user
// percent-decoded; ssh's `git` kept, alone where a password rides with it, the text as spelled where none does);
// refused by name outside the grammar.
function recognizedUrlForm(name: string, url: string, form: UrlForm): string {
  const { scheme, userinfo, hostPort, path } = form;
  refuseOutsideGrammar(name, [
    [!URL_SCHEMES.has(scheme), "spells a scheme outside http, https and ssh"],
    [!hostRead(hostOf(hostPort)), "names a host outside DNS names and IP addresses"],
  ]);
  if (userinfo === undefined) return url;

  const colon = userinfo.indexOf(":");
  const user = percentDecoded(colon === -1 ? userinfo : userinfo.slice(0, colon));
  const password = colon !== -1 && userinfo.slice(colon + 1) !== "";
  const gitUser = SSH_SCHEMES.has(scheme) && user === SSH_GIT_USER;
  if (gitUser && !password) return url;

  return `${scheme}${SCHEME_SEPARATOR}${gitUser ? `${SSH_GIT_USER}@` : ""}${hostPort}${path}`;
}

// Where an scp-like form's colon stands: after a bracketed IPv6 host, leading or after the user's `@` (gix-url's
// `find_scheme` reads the leading one, Codex's fallback the one after a user), else the first; none for a local
// path, which has no colon or a slash before it.
function scpColon(url: string): number | undefined {
  const afterUser = url.indexOf("@[");
  let open = afterUser === -1 ? -1 : afterUser + 1;
  if (url.startsWith("[")) open = 0;
  const close = open === -1 ? -1 : url.indexOf("]", open);
  const colon = url.indexOf(":", close + 1);
  if (colon === -1 || url.slice(0, colon).includes("/")) return undefined;

  return colon;
}

// An scp-like form less its user where it is not ssh's `git`, the user the text before the last `@` of the host
// part as gix-url and OpenSSH split it; refused by name where the host is outside the grammar.
function recognizedScpForm(name: string, url: string, colon: number): string {
  const hostPart = url.slice(0, colon);
  const at = hostPart.lastIndexOf("@");
  const user = at === -1 ? undefined : hostPart.slice(0, at);
  refuseOutsideGrammar(name, [
    [!hostRead(hostPart.slice(at + 1)), "names a host outside DNS names and IP addresses"],
  ]);
  if (user === undefined || user === SSH_GIT_USER) return url;

  return url.slice(at + 1);
}

// A remote's url as Codex's SanitizedGitUrl keeps it (protocol/src/sanitized_git_url.rs) where the grammar reads
// it, a URL form or an scp-like one; a local path, or a scheme outside the grammar, refuses by name.
function recognizedUrl(name: string, url: string): string {
  const form = urlFormOf(url);
  if (form !== undefined) return recognizedUrlForm(name, url, form);

  const colon = scpColon(url);
  if (colon === undefined) throw unrecognizedUrl(name, "is a local path");

  return recognizedScpForm(name, url, colon);
}

// The remote map with the mark `metadataText` orders its keys by, set here where the map is made.
function byteOrdered(urls: Record<string, string>): JsonObject {
  return Object.defineProperty(urls, BYTE_ORDERED, { value: true });
}

// The configuration gate (`refuseUnenumerated`): every entry under the sections git consults is an enumerated key
// in its plain spelling, else the object refuses by key.
function refuseOutsideGate(configuration: GitConfiguration): void {
  try {
    refuseUnenumerated(configuration.entries);
  } catch (error) {
    if (error instanceof ConfigError) throw unmeasuredWorkspaces(error.message);
    throw error;
  }
}

// The remotes of `configuration`, every key of which the gate has judged: each remote named by a url key, with the
// first url it spells (the one git fetches from and `ls-remote --get-url` prints).
function remotesOf(configuration: GitConfiguration): Remotes {
  const entries = configuration.entries;
  const urls = new Map<string, string>();
  for (const [name, [first]] of remoteUrls(entries)) {
    if (first !== undefined) urls.set(name, first);
  }

  return { rewrites: rewritesOf(entries), urls };
}

// A remote's url under the rewrites (`rewrittenUrl`: as spelled where no insteadOf prefix leads it, rewritten where
// one does, what `ls-remote --get-url` prints); led by several, whose longest git applies, it refuses by name.
function remoteUrlUnder(name: string, url: string, rewrites: readonly Rewrite[]): string {
  const rewritten = rewrittenUrl(url, rewrites);
  if (rewritten.led !== undefined) {
    throw unmeasuredWorkspaces(
      `remote.${name}.url is led by ${rewritten.led} insteadOf prefixes, where the derive composes one`,
    );
  }

  return rewritten.url;
}

// The fetch urls Codex collects (`get_git_remote_urls_with_progress`): every remote's url as spelled, or as its one
// insteadOf rewrites it, each as the sanitizer keeps it; none where the repository names no remote.
function remoteUrlsOf(remotes: Remotes): JsonObject | undefined {
  const resolved = [...remotes.urls].map(
    ([name, url]) =>
      [name, recognizedUrl(name, remoteUrlUnder(name, url, remotes.rewrites))] as const,
  );

  return resolved.length === 0 ? undefined : byteOrdered(Object.fromEntries(resolved));
}

// HEAD's commit as `git rev-parse --verify --quiet HEAD` prints it, none on an unborn branch.
function latestCommit(repository: Repository): string | undefined {
  try {
    return headOid(repository);
  } catch (error) {
    if (error instanceof RefError) throw unmeasuredWorkspaces(error.message);
    throw error;
  }
}

// A branch's upstream as the derive composes it, which Codex's status reads under `--branch`: `branch.<name>.remote`
// and `branch.<name>.merge` both set, the remote a configured one or `.` (this repository), or both unset; one
// without the other, or a remote no `remote.<name>.url` configures, refuses by name, what git's branch reading
// makes of it never composed.
function refuseBrokenUpstream(
  remotes: Remotes,
  configuration: GitConfiguration,
  branch: string | undefined,
): void {
  if (branch === undefined) return;

  const remoteKey = `branch.${branch}.remote`;
  const mergeKey = `branch.${branch}.merge`;
  const remote = lastValue(configuration.entries, remoteKey);
  const merge = lastValue(configuration.entries, mergeKey);
  if (remote === undefined && merge === undefined) return;

  if (remote === undefined) throw unmeasuredWorkspaces(`${mergeKey} stands without ${remoteKey}`);
  if (merge === undefined) throw unmeasuredWorkspaces(`${remoteKey} stands without ${mergeKey}`);

  if (remote !== LOCAL_REMOTE && !remotes.urls.has(remote)) {
    throw unmeasuredWorkspaces(`${remoteKey} names no configured remote`);
  }
}

// Whether Codex's status lists an entry (an ordinary change, a rename, an unmerged or an untracked path), which the
// short status lists alike under Codex's command; a status the reader refuses, or one git refuses outright,
// refuses by name.
function hasChanges(
  repository: Repository,
  configuration: GitConfiguration,
  userHome: string,
): boolean {
  const outcome = shortStatusSync(
    repository,
    configuration,
    userHome,
    repository.top,
    STATUS_COMMAND,
  );
  if (outcome.kind === "refused") throw unmeasuredWorkspaces(outcome.state);
  if (outcome.kind === "unavailable") {
    throw unmeasuredWorkspaces(
      `the status of ${repository.top} is one git refuses (a status setting outside its grammar, or an excludes file that is a directory), which the status reader names by kind alone`,
    );
  }

  return outcome.lines.length > 0;
}

// The directory Codex keys the object by (`find_ancestor_git_entry`, git-utils/src/info.rs: the nearest `.git`
// entry up from its cwd, trust.ts's marker walk over the placement's view, spelled as the harness sees it), which
// composes only where the host directory behind it is the repository git discovers (its real path, as the
// repository's top is).
function workspaceKey(placement: Placement, repository: Repository): string {
  const view = viewOf(placement);
  const checkout = checkoutOf(view);
  const behind = checkout === undefined ? undefined : lstatOf(view, checkout);
  const host = behind === undefined || behind === FRESH ? undefined : behind.host;
  if (checkout === undefined || host === undefined || hostRealOf(host)?.real !== repository.top) {
    throw unmeasuredWorkspaces(
      `the .git entry Codex's walk up from ${placement.tree} settles on is not the repository git discovers there`,
    );
  }

  return checkout;
}

/**
 * The turn metadata's workspaces object for `placement` under `slots`: the one entry for the tree's repository,
 * keyed by the directory Codex finds its `.git` entry at (`workspaceKey`: the claimed workspace under a fence, else
 * the checkout on this host); where the git slot reads true (git on the harness's PATH and a work tree at the
 * tree), with the facts the repository holds; nothing otherwise.
 *
 * @throws {Error} the repository stands outside the canonical shape the derive composes (GAPS workspaces): what the
 *   shared reader refuses (reftable refs, an include it cannot judge), a configuration entry outside the gate, a
 *   remote url outside the grammar or led by several insteadOf prefixes, a branch's upstream half set or naming no
 *   remote, a `.git` entry Codex finds elsewhere than git's top, a status or HEAD the readers refuse
 */
export function workspacesOf(placement: Placement, slots: SlotValues): JsonObject | undefined {
  if (slots.git !== GIT_SLOT_TRUE) return undefined;

  const read = configuredRepository(placement);
  if (read.kind === "none") {
    throw unmeasuredWorkspaces(`the git slot reads true and no repository holds ${placement.tree}`);
  }

  if (read.kind === "refused") throw unmeasuredWorkspaces(read.state);

  const { repository, branch, configuration } = read;
  refuseOutsideGate(configuration);
  const remotes = remotesOf(configuration);
  refuseBrokenUpstream(remotes, configuration, branch);

  const facts: [string, JsonValue | undefined][] = [
    [REMOTE_URLS_KEY, remoteUrlsOf(remotes)],
    [COMMIT_HASH_KEY, latestCommit(repository)],
    [HAS_CHANGES_KEY, hasChanges(repository, configuration, placement.userHome)],
  ];
  const kept = facts.filter((fact): fact is [string, JsonValue] => fact[1] !== undefined);

  return { [workspaceKey(placement, repository)]: Object.fromEntries(kept) };
}

/**
 * The turn metadata string as Codex's serializer spells `payload` (`to_ascii_json_string`): every object in its own
 * order but a remote map, a BTreeMap in byte order, which json-stable-stringify sorts where the mark stands (a JS
 * object lists a name of digits first); every character outside ASCII then as its UTF-16 code units escaped.
 */
export function metadataText(payload: JsonObject): string {
  const text = stableStringify(payload, {
    cmp: (left, right, getter) =>
      getter.get(BYTE_ORDERED as unknown as string) === true ? byUtf8Bytes(left.key, right.key) : 0,
  });

  return asciiJson.escapeNonAsciis(text ?? "");
}

/** A payload parsed from a string, its remote maps marked anew for `metadataText`. */
export function withMarkedRemoteMaps(payload: JsonObject): JsonObject {
  const workspaces = payload[WORKSPACES_KEY];
  for (const entry of isJsonObject(workspaces) ? Object.values(workspaces) : []) {
    const urls = isJsonObject(entry) ? entry[REMOTE_URLS_KEY] : undefined;
    if (isJsonObject(urls)) byteOrdered(urls as Record<string, string>);
  }

  return payload;
}

// The payload with every workspace entry's remote map removed, what Codex measures before fitting urls back in.
function withoutRemoteUrls(payload: JsonObject): JsonObject {
  const workspaces = payload[WORKSPACES_KEY];
  if (!isJsonObject(workspaces)) return payload;

  return {
    ...payload,
    [WORKSPACES_KEY]: mapValues(workspaces, (entry) =>
      isJsonObject(entry) ? omit(entry, [REMOTE_URLS_KEY]) : entry,
    ),
  };
}

/**
 * The payload within Codex's bound (`bounded_turn_metadata_json`): over it, the predecessor list goes, else the
 * sampling id, and the string is measured again; still over, a payload without a workspaces object goes whole, and
 * so does one whose entries name no remote or stay over the bound without them.
 *
 * @throws {Error} Codex would fit the remote urls back into the string by size, a rule unread here (GAPS
 *   workspaces)
 */
export function boundedPayload(payload: JsonObject): JsonObject {
  const over = (candidate: JsonObject): boolean =>
    Buffer.byteLength(metadataText(candidate)) > TURN_METADATA_BYTES;
  if (!over(payload)) return payload;
  if (Object.hasOwn(payload, PREDECESSORS_KEY))
    return boundedPayload(omit(payload, [PREDECESSORS_KEY]));
  if (Object.hasOwn(payload, SAMPLING_ID_KEY))
    return boundedPayload(omit(payload, [SAMPLING_ID_KEY]));

  const workspaces = payload[WORKSPACES_KEY];
  if (!isJsonObject(workspaces)) return payload;
  const stripped = withoutRemoteUrls(payload);
  if (isDeepStrictEqual(stripped, payload) || over(stripped)) return payload;

  throw unmeasuredWorkspaces(
    `the turn metadata string runs past the ${TURN_METADATA_BYTES} bytes Codex bounds it at, where it fits the remote urls back in by size`,
  );
}
