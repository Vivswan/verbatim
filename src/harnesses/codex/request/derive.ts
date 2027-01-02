// The next-turn request codex-cli 0.180.0 sends on resume, derived without the binary. The profile's live
// request for that kind of turn is the base: its params and tools stay, and Codex sends no `instructions`, its
// base instructions being a developer item in `input`. `input` is recomputed: the window's prefix, then the
// rollout's items in file order (a compaction putting its replacement history in place of all before it), then
// what Codex injects at the turn because the world differs from the rollout's last `world_state` (the skills
// listing, the permissions, and the deferred tool namespaces as one developer item, the AGENTS.md text and the
// environment as one user item, each block only where its state changed, every block where the rollout kept no
// state), then the turn item with this turn's text. A compact turn is one more resumed turn under a fixed text,
// the compaction request only once the context Codex last counted reached its limit, else the plain turn.
//
// The prefix follows the route the profile's live body shows. On the plain route (a model name the binary's
// catalog has no row for, or a row without the Lite mark) it is the base item, rebuilt on every request under the
// id Codex derives from the thread id and the text. On the Responses Lite route the tools declaration
// (`additional_tools`) comes before the base item, and both are the window's: a window with no history yet mints
// them (v7) and Codex persists them, a window whose history holds the declaration sends the persisted pair as
// history, and a window without one (a rollout `to` wrote from another harness's trajectory) has Codex rebuild
// both per request under ids derived from their content. The ids Codex mints at the turn (the injected items',
// the turn item's, the turn's own in `client_metadata`) are UUIDv7, random on its side too: the build names them
// as the harness's own variation and the comparison lets the grammar in unstable.ts settle them; everything else follows
// a rule here.
//
// The built-in `openai` provider keeps Codex's own request shape (`is_openai` in `client.rs`), which the profile
// built under it shows and the derivation reads off its live body: every message, call and output carries
// `internal_chat_message_metadata_passthrough` (a stored item's as stored, a message without content kinds given
// `unknown` per part; a fresh item's minted here with the turn's id, its creation time, and the kind and provenance
// of each block), and the turn's reasoning effort closes the input as a `configuration_update` item for a model
// that takes effort updates, the stored ones sent at their places; the launcher's own provider sends none of it.

import { randomUUID } from "node:crypto";
import { validateHeaderValue } from "node:http";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import asciiJson from "ascii-json";
import { difference, mapValues, omit, trim } from "es-toolkit";
import { encode as encodeEntities } from "html-entities";
import { v5, v7 } from "uuid";
import { modelOf, rootTrajectory } from "../../../atif/document/model.ts";
import type { Step, TrajectoryWithSteps } from "../../../atif/document/records.ts";
import { userGitPaths } from "../../../git/config.ts";
import { repositoryAt } from "../../../git/repository.ts";
import { type FilledProfile, fillProfile, rulesOf } from "../../../profile/measure/slots.ts";
import type {
  LiveRequest,
  Profile,
  SlotName,
  SlotSite,
  SlotSites,
  SlotValues,
} from "../../../profile/store/records.ts";
import { CATALOG_EXEMPLAR, openUnder } from "../../../profile/store/records.ts";
import { openaiResponses } from "../../../request/openai-responses.ts";
import {
  type Head,
  type Origin,
  type PartOrigin,
  type Request,
  withOrigins,
} from "../../../request/records.ts";
import { wire } from "../../../request/util.ts";
import type { JsonObject, JsonValue } from "../../../shared/json.ts";
import { isJsonObject, parsedObject } from "../../../shared/json.ts";
import { errorCode } from "../../../shared/paths.ts";
import {
  ExternalRunError,
  InexactProfileError,
  type RecordedProfiles,
  type RequestProfiles,
  type SlotProse,
} from "../../contract/harness/harness.ts";
import type { HomePath, Placement, SessionDocument, Turn } from "../../contract/records/records.ts";
import { CONFIG_FILE, type HomeConfig, homeConfig } from "../config/file.ts";
import { layeredSettings } from "../config/layers.ts";
import {
  type ConfiguredSettings,
  configuredHomePaths,
  homeDiscovery,
  projectTrust,
} from "../config/settings.ts";
import {
  type CheckoutTrust,
  checkoutTrustOf,
  hooksFileBeside,
  hooksFileRun,
  projectLayerRun,
  trustedLayers,
  trustLookup,
} from "../config/trust.ts";
import { BASE_INSTRUCTIONS } from "../harness/blocks.ts";
import { strictText } from "../harness/files.ts";
import {
  type BaseInstructionsProvenance,
  CODEX_VERSION,
  type ContextLine,
  type TrajectoryExtension,
  writtenProvider,
} from "../harness/records.ts";
import { storedExemplar } from "../launch/catalog.ts";
import { launchedProvider } from "../launch/launch.ts";
import { zoneRule } from "../launch/zone.ts";
import {
  type CatalogUpdate,
  catalogUpdates,
  namespacesListing,
  stringMap,
} from "../resumed/catalog.ts";
import { refuseCollaborationSection } from "../resumed/collaboration.ts";
import {
  exemplarRuntime,
  homeDifference,
  laidTable,
  refuseHomeDifference,
  refuseNonRootSource,
  refuseRestoredRuntime,
  refuseRestoredTools,
  refuseSelectedRoots,
  restoredDynamicTools,
  restoredRuntime,
} from "../resumed/home.ts";
import { exemplarCompHash, type Laid, laidPaginated, replayOf } from "../resumed/laid.ts";
import { type Reconstruction, unreportedItems } from "../resumed/replay.ts";
import {
  type PreviousCompaction,
  previousCompaction,
  switchedBlock,
  withoutUpdatePlanInstructions,
} from "../resumed/switch.ts";
import {
  type Block,
  type ContextUpdate,
  catalogContext,
  DECLARATION_ID,
  DECLARATION_TYPE,
  environmentDelta,
  type Fragment,
  type HostListing,
  hostSkillsBlock,
  mergeUpdates,
  multiAgentUpdates,
  selectedSkillsNotice,
  sessionsBlock,
} from "../resumed/updates.ts";
import { type LaidSettings, recordsProvider, type SettingsRecord } from "../session/snapshot.ts";
import { admitted, laidHeaders } from "../session/write.ts";
import { exemplarPayload, ItemBuilder } from "../store/items.ts";
import { type AdmittedTrajectory, type Plan, type PlannedLine, planLines } from "../store/plan.ts";
import {
  absolutized,
  keptExtension,
  laterHeaderOrdinals,
  leafLines,
  loadedOnResume,
  threadIdOf,
  trimWhiteSpace,
  uuidSpelled,
} from "../store/util.ts";
import {
  AGENTS_FILES,
  AGENTS_SKILLS,
  type AgentsDelta,
  agentsDelta,
  exemplarBlock,
  findExemplarBlock,
  previousAgents,
  skillsBlock,
  textParts,
  USER_SKILLS,
} from "./customizations.ts";
import {
  askedModelFields,
  boundedPayload,
  metadataText,
  TURN_METADATA,
  WORKSPACES_KEY,
  withField,
  withMarkedRemoteMaps,
  workspacesOf,
} from "./metadata.ts";
import {
  askedTurn,
  type CountedContext,
  catalogWindow,
  countedContext,
  type ResumeState,
  refuseStrippedPersonality,
  resumeState,
  type SettledRequest,
  settleRequest,
  skillsBudget,
} from "./settle.ts";
import {
  BLOCK_ATTRIBUTION,
  CONFIGURATION_UPDATE_TYPE,
  freshItem,
  latestAdjacentUpdates,
  MESSAGE_ID,
  type Minted,
  type OriginatedItem,
  sentItem,
  turnEntries,
  type WireShape,
  wireShape,
} from "./wire.ts";

// The OID namespace under which Codex derives the ids of the items it rebuilds on every request (`thread-context-ids`).
const NAMESPACE_OID = "6ba7b812-9dad-11d1-80b4-00c04fd430c8";

// The tag the environment context opens each of these slots with; the cwd's is a path, marked wherever it stands.
const ENVIRONMENT_TAGS = {
  shell: "<shell>",
  date: "<current_date>",
  timezone: "<timezone>",
} as const;

// The clock tool's two sentences (tools/handlers/current_time.rs at the tag): its description, and its output
// property's, which the `exec` tool's description renders as a comment of the TypeScript declaration under
// `clock__curr_time` where the tools ride as an input item. Constant text, where a build on a root whose zone is
// named `UTC` would otherwise list the timezone slot as an undeclared site.
const CLOCK_SENTENCES = [
  /Return the current time in UTC\./g,
  /Current UTC time formatted as YYYY-MM-DD HH:MM:SS UTC\./g,
];

/** The harness's own prose a zone name is a word of: the clock tool's two sentences, which name UTC whatever the zone. */
export const slotProse: SlotProse = { timezone: CLOCK_SENTENCES };

// No git line, platform, or token budget in the environment context at this version (`environment.rs` writes
// none), so a literal `false`, `linux`, or a count in its prose is never marked as one.
/** The slots Codex prints in a request. */
export const DECLARED_SLOTS: readonly SlotName[] = [
  "cwd",
  "home",
  "model",
  "date",
  "shell",
  "timezone",
];

/** The plug-in's own slot readings: the zone as Codex reads it from the root. */
export const OWN_SLOT_RULES = { timezone: zoneRule } as const;

// The form the turn metadata spells the model under: the string as Codex's ASCII JSON writes it.
const JSON_FORM = "json";

// The turn the compaction under the previous model runs as, whatever turn was asked.
const COMPACT_TURN: Turn = { type: "compact" };

// The reason Codex writes into a previous-model compaction's turn metadata (`CompactionReason`, serialized in
// snake case), by the reading that decided it; measured on 0.180.0 on both.
const COMPACTION_REASONS = { hash: "comp_hash_changed", window: "model_downshift" } as const;

// The tags Codex XML-escapes the workspace path inside (`push_xml_escaped_text` in `environment.rs` and
// `environment_context.rs`): the cwd line, and each root of the filesystem line; everywhere else the path is raw.
const XML_PATH_TAGS = ["<cwd>", "<root>"] as const;

const XML_FORM = "xml";

// The client metadata minted for a turn, as `responses_metadata.rs` serializes it: the thread's and the turn's ids,
// the window and the installation, the identity the thread resumes under (its originator, and its parent where it
// has one), the turn metadata string and the settled effort; and the head, where Codex repeats the thread's id and
// some metadata values as headers.
const INSTALLATION_FILE = "installation_id";

/**
 * Where Codex prints a slot: the model in the body's `model` and, as ASCII JSON, inside the turn metadata string;
 * the shell, the date, and the zone after their environment context tags; the workspace path XML-escaped inside
 * the `<cwd>` and `<root>` tags (the escaped sites first, so a plain path marks those sites by their form too) and
 * as it is wherever else it refers to it; the home as it is wherever it stands.
 */
export function slotSite(name: SlotName, value: string): SlotSites {
  if (name === "model") {
    return [
      { at: "body.model", before: "", text: value },
      {
        at: `body.client_metadata.${TURN_METADATA}`,
        before: '"model":"',
        // The id as the metadata's ASCII JSON spells it, without the quotes `before` opens; measured on the binary
        // for an accented, an astral, and a DEL character, the last kept raw.
        text: asciiJson.stringify(value).slice(1, -1),
        form: JSON_FORM,
      },
    ];
  }
  if (name === "shell" || name === "date" || name === "timezone") {
    return [{ before: ENVIRONMENT_TAGS[name], text: value }];
  }

  const raw: SlotSite = { before: "", text: value };
  if (name !== "cwd") return [raw];

  const escaped = encodeEntities(value, { mode: "specialChars", level: "xml" });
  const [cwd, root] = XML_PATH_TAGS;

  return [
    { before: cwd, text: escaped, form: XML_FORM },
    { before: root, text: escaped, form: XML_FORM },
    raw,
  ];
}

// The rules the fill names a missing value by: the plug-in's own reading of the zone over the shared rule's.
const RULES = rulesOf({ slots: DECLARED_SLOTS, slotSite, slotRules: OWN_SLOT_RULES });

const ORIGINATOR_KEY = "originator";

const REASONING_EFFORT_KEY = "reasoning_effort";

const WINDOW_KEY = "x-codex-window-id";

const INSTALLATION_KEY = "x-codex-installation-id";

const PARENT_KEY = "x-codex-parent-thread-id";

const THREAD_KEYS = ["thread_id", "session_id"];

const TURN_KEYS = ["turn_id", "root_turn_id"];

// The headers Codex names the thread in (measured on 0.179.0), and the four its client metadata also carries as
// headers, spelled as the body spells them (the originator through `add_originator_header`, which puts the thread's
// over the process default's where they differ; the installation id on a trusted destination alone, client.rs
// `add_responses_installation_id`); the derive fills each where the probe's head carries it.
const THREAD_HEADERS = ["session-id", "thread-id", "x-client-request-id"];

const METADATA_HEADERS = [TURN_METADATA, WINDOW_KEY, ORIGINATOR_KEY, INSTALLATION_KEY];

// The header Codex adds for a thread's parent alone (`compatibility_headers`): it stands where the client metadata
// carries the key, whatever the probe's head had.
const CONDITIONAL_HEADERS = [PARENT_KEY];

/** What Codex injects at a turn: the command sessions block, the developer sections, the AGENTS.md section's render, the environment block, the deferred namespaces block, and the tool catalog's updates. */
interface Delta {
  readonly developer: readonly Block[];
  readonly agents: AgentsDelta;
  readonly environment: Block | undefined;
  readonly tools: Block | undefined;
  readonly selectedSkills: Block | undefined;
  /** The v2 runtime's usage hint and mode fragment, each as placed (resumed/updates.ts multiAgentUpdates); none under a v1 profile. */
  readonly multiAgent: readonly ContextUpdate[];
  readonly sessions: Block | undefined;
  readonly catalog: readonly CatalogUpdate[];
}

/** The window the turn runs in, as Codex opens it (`current_window_uses_incremental_tools`): no history yet, a history holding the tools declaration, or one without it. */
type Window = "new" | "incremental" | "legacy";

/** What the live body opens with: the tools declaration under the Responses Lite route and the base item after it, the base item alone on the plain route. */
interface Opening {
  readonly declaration: JsonObject | undefined;
  readonly base: JsonObject;
}

/** The window the turn runs in, as the prefix reads it: its kind, whether Codex opens it anew behind the history, and the thread it belongs to. */
interface WindowState {
  readonly kind: Window;
  readonly anew: boolean;
  readonly threadId: string;
}

/** The ids the client metadata carries for this turn: the thread's, the turn's, the window count so far, and the context window's. */
interface TurnIds {
  readonly threadId: string;
  readonly turnId: string;
  readonly windows: number;
  readonly contextWindow: string;
}

/** The thread a resumed one was forked from (`forked_from_id`) and, where the header names it, the first ordinal the fork left out. */
interface Fork {
  readonly id: string;
  readonly ordinal: number | undefined;
}

/**
 * The identity Codex restores a thread from its session_meta on resume: the originator it posts (none where no
 * record names one, so the live value stands), its `thread_source`, its fork, and its parent; each none where the
 * record names none. A sub-agent or internal `source` never reaches here (`refuseNonRootSource`).
 */
interface ThreadIdentity {
  readonly originator: string | undefined;
  readonly threadSource: string | undefined;
  readonly fork: Fork | undefined;
  readonly parent: string | undefined;
}

/**
 * What the turn's metadata is minted from: its ids, the identity the thread resumes under, the home whose
 * installation id it carries, the model, whether the request is a compaction (no execution metadata), the settled
 * effort (none where the live one stands), the home's extra entries, the workspaces object (`workspacesOf`; none
 * outside a repository), and the fields the asked model's catalog entry decides, as the own profile's live string
 * carries them (`askedModelFields`), whatever model composes the request.
 */
interface TurnMetadata {
  readonly ids: TurnIds;
  readonly identity: ThreadIdentity;
  readonly home: string;
  readonly model: string;
  /** The compaction this request is, with the reason Codex names where another than the recorded one (the previous model's `comp_hash_changed` or `model_downshift`; none keeps the live string's); undefined for an ordinary turn. */
  readonly compaction: { readonly reason: string | undefined } | undefined;
  readonly effort: string | undefined;
  readonly extras: readonly (readonly [string, string])[];
  readonly workspaces: JsonObject | undefined;
  readonly askedModel: Readonly<Record<string, JsonValue>>;
}

// The object with each key it has that `values` names set to that value; a key it lacks is not added, and a key
// named with no value keeps the object's own. Own keys alone: a configured key named like a prototype member
// (`constructor`) is its own.
function replacing(
  object: JsonObject,
  values: Readonly<Record<string, JsonValue | undefined>>,
): JsonObject {
  return mapValues(object, (value, key) =>
    Object.hasOwn(values, key) ? (values[key] ?? value) : value,
  );
}

/**
 * The identity Codex restores the thread from its session_meta on resume, each field as the record names it.
 *
 * @param header - the header the writer lays for the thread (write.ts laidHeader)
 */
// On resume Codex reads the thread's originator (`effective_originator` in `thread_manager.rs`;
// `get_session_originator` reads an empty one as none, so the process default stands, which the profile's live
// metadata carries), its `thread_source` (`effective_sources`, which `exec resume` leaves to the rollout), its
// fork (`forked_from_id` in history/src/lib.rs; the ordinal is the header's own, session.rs L945-973) and its
// parent (`get_resumed_parent_thread_id`). Not modelled: the app-server's service name map and the environment
// override around the originator, and a fork header without the ordinal reading it from `history_base` (GAPS
// `identity`).
function threadIdentity(header: JsonObject): ThreadIdentity {
  const {
    originator,
    thread_source: threadSource,
    forked_from_ordinal_exclusive: ordinal,
  } = header;
  // A thread id as `ThreadId` displays it: the hyphenated lower-case spelling of any form its parser takes.
  const forkedFrom = uuidSpelled(header.forked_from_id);

  return {
    originator: typeof originator === "string" && originator !== "" ? originator : undefined,
    threadSource: typeof threadSource === "string" ? threadSource : undefined,
    fork:
      forkedFrom === undefined
        ? undefined
        : { id: forkedFrom, ordinal: typeof ordinal === "number" ? ordinal : undefined },
    parent: uuidSpelled(header.parent_thread_id),
  };
}

// The id Codex reads from the home's installation_id file (`resolve_installation_id`): the file read whole as UTF-8
// before any parsing (a directory at the path, an unreadable file or bytes that are not UTF-8 stop Codex at
// startup, so they refuse by name); the text trimmed as Rust trims it is a UUID in any spelling its parser takes,
// posted canonical, and a missing, empty or malformed file gets a fresh v4 (Codex writes it into the file; the
// derivation writes nothing).
function installationId(home: string): string {
  const text = strictText(join(home, INSTALLATION_FILE), "the home's installation_id");

  return (text === undefined ? undefined : uuidSpelled(trimWhiteSpace(text))) ?? randomUUID();
}

// The turn metadata's compaction object with its `reason` set: a compaction under the previous model names its
// own (`CompactionReason`, serialized in snake case) where the live string recorded the probe's `context_limit`.
function withReason(object: JsonObject, reason: string): JsonObject {
  const compaction = object.compaction;
  if (!isJsonObject(compaction)) return object;

  return { ...object, compaction: { ...compaction, reason } };
}

/**
 * The client metadata Codex posts for the turn: the live one with the thread's and the turn's ids, the window and
 * the installation, the identity the thread resumes under, and the turn metadata string rewritten the same way.
 */
function clientMetadata(live: JsonObject, turn: TurnMetadata): JsonObject {
  const { identity, home, model, compaction, effort, extras } = turn;
  const { threadId, turnId, windows, contextWindow } = turn.ids;
  const installation = installationId(home);
  const window = `${threadId}:${windows}`;
  // A parent-owned thread posts no fork (`responses_metadata_template`, turn_metadata.rs L533-538; the ordinal
  // follows the fork, session.rs L857-859).
  const fork = identity.parent === undefined ? identity.fork : undefined;
  // The thread's own keys follow the thread, the window key the compactions so far, the installation key the id
  // Codex wrote into the home, the originator the thread's where it names one; the parent's key stands only where
  // the thread has one (`client_metadata`, responses_metadata.rs).
  const derived: Record<string, JsonValue | undefined> = {
    ...Object.fromEntries(THREAD_KEYS.map((key) => [key, threadId])),
    ...Object.fromEntries(TURN_KEYS.map((key) => [key, turnId])),
    [WINDOW_KEY]: window,
    [INSTALLATION_KEY]: installation,
    [ORIGINATOR_KEY]: identity.originator,
  };
  const metadata = wire({ ...replacing(live, derived), [PARENT_KEY]: identity.parent });
  const turnMetadata =
    typeof live[TURN_METADATA] === "string" ? parsedObject(live[TURN_METADATA]) : undefined;
  if (turnMetadata === undefined) return metadata;

  // The turn's own ids are minted here as Codex mints them there, and the string is the live one with the same
  // keys replaced and the identity fields set as the thread has them.
  const inner: Record<string, JsonValue> = {
    ...Object.fromEntries(THREAD_KEYS.map((key) => [key, threadId])),
    ...Object.fromEntries(TURN_KEYS.map((key) => [key, turnId])),
    installation_id: installation,
    window_id: window,
    window_number: windows,
    context_window_id: contextWindow,
    turn_started_at_unix_ms: Date.now(),
    sampling_request_id: randomUUID(),
    model,
  };
  const identified: Record<string, JsonValue | undefined> = {
    forked_from_thread_id: fork?.id,
    forked_from_ordinal_exclusive: fork?.ordinal,
    parent_thread_id: identity.parent,
    thread_source: identity.threadSource,
  };
  // The home's `responses_api_metadata` entries go among the extras first (`set_responses_api_metadata`), then the
  // identity fields, then the asked model's catalog fields, which follow the turn's metadata state on either kind
  // (measured on a compaction under the previous model: the live string carried the asked model's).
  const configured = [
    ...extras,
    ...Object.entries(identified),
    ...Object.entries(turn.askedModel),
  ].reduce((object, [key, value]) => withField(object, key, value), turnMetadata);
  // An ordinary turn's execution metadata goes over them (`ExecutionMetadata::apply_to`): the model as run and
  // the effort in effect; a compaction's string takes none (`compaction_responses_metadata_for_window`; measured:
  // the recorded compaction request's string ends at `analytics_enabled` and `compaction`, the user turn's at
  // `model` and `reasoning_effort`), so a configured `model` or `reasoning_effort` entry stands there as given.
  const replaced = replacing(configured, compaction === undefined ? inner : omit(inner, ["model"]));
  const reasoned =
    compaction?.reason === undefined ? replaced : withReason(replaced, compaction.reason);
  const written = compaction === undefined ? executed(reasoned, turnMetadata, effort) : reasoned;

  const payload = boundedPayload(withField(written, WORKSPACES_KEY, turn.workspaces));

  return { ...metadata, [TURN_METADATA]: metadataText(payload) };
}

// An ordinary turn's execution metadata over the configured extras (`ExecutionMetadata::apply_to`): the effort in
// effect, the settled one else the live string's own, set among the extras, or the key removed where neither names
// one.
function executed(object: JsonObject, live: JsonObject, effort: string | undefined): JsonObject {
  const own = live[REASONING_EFFORT_KEY];

  return withField(
    object,
    REASONING_EFFORT_KEY,
    effort ?? (typeof own === "string" ? own : undefined),
  );
}

// Codex projects its turn metadata twice (`responses_metadata.rs`): the body's `client_metadata` string carries
// `sampling_request_id` and `predecessor_response_ids` under the built-in provider and `tool_namespaces_info` where
// it has one, the header's projection leaves all three out (`compatibility_headers`), so the header is the body's
// string less the keys the live body carries and the live header lacks.
function projectTurnMetadata(header: string, body: JsonValue | undefined, derived: string): string {
  const had = parsedObject(header);
  const carried = typeof body === "string" ? parsedObject(body) : undefined;
  const minted = parsedObject(derived);
  // A string no JSON object decodes (a fixture's placeholder) keeps the body's, as before this rule.
  if (had === undefined || carried === undefined || minted === undefined) return derived;

  return metadataText(
    boundedPayload(
      withMarkedRemoteMaps(omit(minted, difference(Object.keys(carried), Object.keys(had)))),
    ),
  );
}

// A header value as node:http validates one, which agrees byte for byte with `HeaderValue::from_str` of http 1.4.0
// (the crate codex rust-v0.180.0 pins) over the Latin-1 rendering; the crate's master (`is_valid_ascii`) tightens
// the grammar to ASCII, so a codex bump moves this rule.
function isHeaderValue(name: string, rendered: string): boolean {
  try {
    validateHeaderValue(name, rendered);
  } catch (error) {
    if (errorCode(error) === "ERR_INVALID_CHAR") return false;
    throw error;
  }

  return true;
}

// A metadata value as the recorder reads the header Codex inserts from it (`HeaderValue::from_str`): less the
// outer spaces and tabs the field grammar leaves out, its UTF-8 bytes read as Latin-1 the way node:http reads them;
// none where it is no header value, which Codex inserts no header from (`insert_header`; `add_originator_header`,
// default_client.rs L127-141). The metadata keeps the raw string.
function headerValue(name: string, own: string): string | undefined {
  const rendered = Buffer.from(trim(own, [" ", "\t"]), "utf8").toString("latin1");

  return isHeaderValue(name, rendered) ? rendered : undefined;
}

// A header the client metadata also carries: the turn metadata as the header projects it, the originator where it
// is a header value (else the probe's process default stands), any other as the metadata spells it.
function metadataHeader(
  name: string,
  value: string,
  own: string,
  carried: JsonValue | undefined,
): string {
  if (name === TURN_METADATA) return projectTurnMetadata(value, carried, own);
  if (name !== ORIGINATOR_KEY) return own;

  return headerValue(name, own) ?? value;
}

/**
 * The probe's head with the thread's id where Codex names the thread, the client metadata's own values where a
 * header repeats one of its keys (the turn metadata's as the header projects it), and the parent header where the
 * metadata carries it; any other header the probe's head lacks is never added.
 */
function headOf(
  live: Head,
  carried: JsonValue | undefined,
  metadata: JsonValue | undefined,
  threadId: string,
): Head {
  const own = (name: string): string | undefined => {
    const value = isJsonObject(metadata) ? metadata[name] : undefined;

    return typeof value === "string" ? value : undefined;
  };
  const headers = mapValues(live.headers, (value, name) => {
    if (THREAD_HEADERS.includes(name)) return threadId;
    const spelled = own(name);
    if (!METADATA_HEADERS.includes(name) || spelled === undefined) return value;

    return metadataHeader(name, value, spelled, isJsonObject(carried) ? carried[name] : undefined);
  });
  const conditional = CONDITIONAL_HEADERS.flatMap((name) => {
    const spelled = own(name);
    const rendered = spelled === undefined ? undefined : headerValue(name, spelled);

    return rendered === undefined ? [] : [[name, rendered] as const];
  });

  return {
    query: live.query,
    headers: { ...omit(headers, CONDITIONAL_HEADERS), ...Object.fromEntries(conditional) },
  };
}

// The world the probe's first run recorded, as the profile keeps it: the state every block is compared against.
function profileWorld(profile: Profile): JsonObject {
  const payload = profile.exemplars.world_state?.payload;

  return isJsonObject(payload) && isJsonObject(payload.state) ? payload.state : {};
}

// The deferred tool namespaces block (`tools.rs`), rendered by the port on every turn: at a first one it must be
// the block the profile's live body carries, or the port does not hold for this profile.
function toolsDelta(stored: JsonObject | undefined, profiles: FilledProfile): Block | undefined {
  const known = stringMap(stored?.tools);
  const text = namespacesListing(known, stringMap(profileWorld(profiles.filled).tools) ?? {});
  if (known === undefined && text !== findExemplarBlock(profiles, "tools")) {
    throw new Error(
      "the deferred namespaces listing the derivation renders from the profile's world differs from the block its live body carries, so the port of Codex's listing does not hold for this profile; use --live",
    );
  }

  return text === undefined ? undefined : { kind: "tools", text };
}

/** The turn the blocks are compared for: the lite route's incremental window or not, what the file holds behind the turn, and the live body's opening. */
interface ComparedTurn {
  readonly carried: boolean;
  readonly behind: Pick<Reconstruction, "reference" | "world">;
  readonly opening: Opening;
}

/** The document the blocks are derived from, with the profile and the placement they are rendered under, the home's config.toml as read, and the history as sent. */
interface DerivedFrom {
  readonly document: SessionDocument;
  readonly trajectory: TrajectoryWithSteps;
  readonly history: readonly OriginatedItem[];
  readonly profiles: FilledProfile;
  readonly slots: SlotValues;
  readonly placement: Placement;
  readonly configured: ConfiguredSettings;
  readonly trust: CheckoutTrust;
}

// The blocks of an ordinary turn, once the stored world is held to what the derivation can render. With no turn
// reference Codex opens the window anew and renders every block as at a first turn. With one but no snapshot the
// baseline is gone: the history's difference against none, which on an incremental window re-sends the catalog in
// items the derivation has no measured copy of. Otherwise an incremental window compares its stored catalog and
// its stored base hash, and renders what the catalog comparison draws.
function checkedDelta(
  stored: JsonObject | undefined,
  from: DerivedFrom,
  turn: ComparedTurn,
): Delta {
  const uncompared = { catalog: [] };
  if (!turn.behind.reference) {
    return { ...deltaBlocks(undefined, from, true), ...uncompared };
  }
  if (turn.carried && turn.behind.world === undefined) {
    throw new Error(
      "an incremental window with a turn reference and no world baseline; Codex re-sends its tools declaration and base instructions there in items the derivation has no measured copy of, so use --live",
    );
  }
  if (!turn.carried || turn.opening.declaration === undefined) {
    return { ...deltaBlocks(stored, from), ...uncompared };
  }

  const world = profileWorld(from.profiles.filled);
  const catalog = catalogUpdates(
    turn.opening.declaration,
    world.top_level_tools,
    stored?.top_level_tools,
    new Set(Object.keys(stringMap(world.tools) ?? {})),
    from.configured.features.incrementalExecTools,
  );

  return { ...deltaBlocks(stored, from), catalog };
}

// The prefix items around the history: the window's at the front, and behind the history the fresh pair of a
// lite window Codex opens anew, which then takes no prefix at the front (measured, with and without a declaration
// in the history). A compaction request keeps the window's own prefix, Codex compacting before it publishes the
// fresh context, and takes no base item when the history holds the persisted base fragment or a tools declaration
// (`compact.rs` empties the prompt's base instructions at either, whatever the current profile's route, so
// `client.rs` prepends none).
function windowPrefix(
  opening: Opening,
  window: WindowState,
  text: Instructions,
  turn: Turn & { readonly history: readonly OriginatedItem[] },
  minted: Minted,
): { readonly front: OriginatedItem[]; readonly behind: OriginatedItem[] } {
  const { kind, anew, threadId } = window;
  if (turn.type === "compact") {
    const front = turn.history.some(
      (entry) => entry.baseFragment || entry.item.type === DECLARATION_TYPE,
    )
      ? []
      : prefixItems(opening, kind, threadId, text.prompt, turn, minted);

    return { front, behind: [] };
  }
  if (!anew || opening.declaration === undefined) {
    return {
      front: prefixItems(opening, kind, threadId, text.prompt, turn, minted),
      behind: [],
    };
  }

  return {
    front: [],
    behind: prefixItems(opening, "new", threadId, text.incremental, turn, minted),
  };
}

// What the host section has to list: nothing under `skills.include_instructions` off, else the placement's listing,
// or none where it lists no skill (skillsBlock).
function hostListing(from: DerivedFrom): HostListing {
  const { profiles, slots, placement, configured } = from;
  if (!configured.skillsListing) return { kind: "hidden" };

  const text = skillsBlock(profiles, placement, slots, slotSite, RULES, {
    budget: skillsBudget(configured, catalogWindow(profiles.filled)),
    markers: configured.rootMarkers,
  });

  return text === undefined ? { kind: "empty" } : { kind: "listed", text };
}

/** What Codex injects at this turn: each block whose state differs from the stored world, every block without one. */
function deltaBlocks(
  stored: JsonObject | undefined,
  from: DerivedFrom,
  opened = false,
): Omit<Delta, "catalog"> {
  const { profiles, placement, configured, history, trust } = from;
  const profile = profiles.filled;
  // A project the `projects` table marks untrusted loads no project document (`load_project_instructions` returns
  // before reading), whatever the budget.
  const untrusted =
    projectTrust(configured.projects, trustLookup(placement, trust)) === "untrusted";
  const skills = hostListing(from);
  const permissions = profileWorld(profile).permissions;
  const samePermissions =
    stored !== undefined &&
    permissions !== undefined &&
    isDeepStrictEqual(stored.permissions, permissions);
  // A window opened anew takes the home's developer instructions as its first developer fragment
  // (`assemble_initial_context`, measured inert on a resumed window).
  const instructions = configured.developerInstructions;
  const developer: Block[] = [
    ...(opened && instructions !== undefined
      ? [{ kind: "developer_instructions" as const, text: instructions }]
      : []),
    ...hostSkillsBlock(stored, skills, history),
    ...(samePermissions
      ? []
      : [
          {
            kind: "permissions_instructions" as const,
            text: exemplarBlock(profiles, "permissions_instructions"),
          },
        ]),
  ];
  const agents = agentsDelta(
    previousAgents(history, stored, opened),
    placement,
    untrusted ? 0n : configured.budget,
    configured.rootMarkers,
  );
  const environment = configured.environment
    ? environmentDelta(configured, stored, exemplarBlock(profiles, "environment_context"))
    : undefined;
  // A profile whose probe threads ran under the v2 runtime keeps the two blocks in its live body and the hint's
  // fingerprint in its world; one built on v1 threads holds neither, and a thread under another runtime than the
  // profile's refused before (refuseRestoredRuntime, reading the same exemplar).
  const multiAgent =
    exemplarRuntime(profile) === "v2"
      ? multiAgentUpdates({
          role: exemplarBlock(profiles, "multi_agent_role"),
          mode: exemplarBlock(profiles, "multi_agent_mode"),
          stored,
          history,
          threadLimit: configured.threadLimit,
          opened,
        })
      : [];

  return {
    developer,
    agents,
    environment:
      environment === undefined ? undefined : { kind: "environment_context", text: environment },
    tools: toolsDelta(stored, profiles),
    multiAgent,
    // A window opened anew renders the full context, every section absent, so no notice (`render_full`).
    selectedSkills: opened
      ? undefined
      : selectedSkillsNotice(stored, history, configured.skillsListing),
    sessions: opened ? undefined : sessionsBlock(history, profile),
  };
}

// The blocks in the order Codex's sections render them (`session/world_state.rs`, in `add_section` order): the
// AGENTS.md section before the developer sections, the environment after them, the deferred namespaces, then the
// v2 runtime's usage hint and mode. A first context (a new window, or the pair reasserted behind a written
// compaction) renders the AGENTS.md text and the environment with the turn's input, behind every other section
// (the input step's sections, `sections()` in `context/world_state/mod.rs`; measured with and without AGENTS.md);
// any other turn, a legacy window behind a written compaction included (measured), moves them there only when
// AGENTS.md text is loaded and changed (`with_input`, `group_environment`), the removal notice keeping the order.
function fragmentsOf(delta: Delta, first: boolean): ContextUpdate[] {
  const under = (role: Fragment["role"], blocks: readonly (Block | undefined)[]): ContextUpdate[] =>
    blocks.flatMap((block) =>
      block === undefined ? [] : [{ placement: "mergeable" as const, fragment: { role, block } }],
    );
  const developer = under("developer", delta.developer);
  const tools = under("developer", [delta.tools, delta.selectedSkills]);
  const agents = under("user", [
    delta.agents.kind === "none" ? undefined : { kind: "agents_md", text: delta.agents.block },
  ]);
  const environment = under("user", [delta.environment]);

  return first || delta.agents.kind === "loaded"
    ? [...developer, ...tools, ...delta.multiAgent, ...agents, ...environment]
    : [...agents, ...developer, ...environment, ...tools, ...delta.multiAgent];
}

// The items the blocks ride in: the command sessions block first (its section renders before every other), then
// the tool catalog's updates, then the model switch, then the blocks in their order, each run of blocks under one
// role an item. Measured: the first context's developer item before its user item; on a session moved to another
// workspace the removal notice first, the developer item, then the environment in a user item of its own; the
// catalog's items before them all; the sessions block before the catalog's items; the switch an item of its own
// behind a context reference (`model.rs` renders it standalone) and the head of the first context's developer
// item (the full render merges it).
function injectedItems(
  profile: Profile,
  delta: Delta,
  first: boolean,
  minted: Minted,
  switched: Block | undefined,
): OriginatedItem[] {
  const mergeable = (fragment: Fragment): ContextUpdate => ({ placement: "mergeable", fragment });
  // The sessions fragment's section renders before the catalog's, the blocks' sections after.
  const sessions =
    delta.sessions === undefined ? [] : [mergeable({ role: "developer", block: delta.sessions })];
  const blocks = fragmentsOf(delta, first);
  const catalog = catalogContext(delta.catalog, minted);
  const model: ContextUpdate[] =
    switched === undefined
      ? []
      : [
          {
            placement: first ? "mergeable" : "standalone",
            fragment: { role: "developer", block: switched },
          },
        ];

  return mergeUpdates([...sessions, ...catalog, ...model, ...blocks]).flatMap((run) =>
    "item" in run ? [run.item] : injectedItem(profile, run.role, run.blocks, minted),
  );
}

// A compaction that fires before the turn runs before the context updates are recorded (`run_pre_sampling_compact`
// in `turn.rs`), so its request carries the history and the prompt alone, no world compared and no switch
// announced (measured: the pre-turn compaction above the limit carried none, the turn after it did).
function turnInjected(
  asked: Turn,
  profile: Profile,
  minted: Minted,
  switched: Block | undefined,
  first: boolean,
  delta: () => Delta,
): OriginatedItem[] {
  return asked.type === "compact" ? [] : injectedItems(profile, delta(), first, minted, switched);
}

// The passthrough a harness block carries under the built-in provider; a catalog block never reaches here under
// one, catalogContext having refused the turn.
function blockAttribution(
  kind: Block["kind"],
): (typeof BLOCK_ATTRIBUTION)[keyof typeof BLOCK_ATTRIBUTION] {
  if (!(kind in BLOCK_ATTRIBUTION)) {
    throw new Error(
      `the ${kind} block's passthrough under the built-in provider is unmeasured, so use --live`,
    );
  }

  return BLOCK_ATTRIBUTION[kind as keyof typeof BLOCK_ATTRIBUTION];
}

// An injected item takes the exemplar's keys, under an id minted as Codex mints it at the turn and the passthrough
// the provider's shape asks for; it is the blocks it carries, each part naming its own kind.
function injectedItem(
  profile: Profile,
  role: "developer" | "user",
  blocks: readonly Block[],
  minted: Minted,
): OriginatedItem[] {
  if (blocks.length === 0) return [];

  const payload = exemplarPayload(profile, `response_item.message.${role}`);
  const parts = blocks.map((block): Origin => ({ from: "injected", kind: block.kind }));
  const item = freshItem(
    {
      ...payload,
      id: `${MESSAGE_ID}_${v7()}`,
      content: blocks.map((block) => ({ type: "input_text", text: block.text })),
    },
    minted,
    true,
    minted.shape.attributed ? blocks.map((block) => blockAttribution(block.kind)) : [],
  );

  return [
    {
      item,
      origin: { from: "injected", kind: blocks.map((block) => block.kind).join(", ") },
      parts,
      baseFragment: false,
    },
  ];
}

function openingOf(liveInput: readonly JsonValue[]): Opening {
  const [first, second] = liveInput;
  if (!isJsonObject(first))
    throw new Error("the live request has no base developer item first in input");
  if (first.type !== DECLARATION_TYPE) return { declaration: undefined, base: first };
  if (!isJsonObject(second)) {
    throw new Error(
      "the live request opens on the tools declaration with no base developer item after it",
    );
  }

  return { declaration: first, base: second };
}

// The prefix the window takes (`client.rs`, the world state's prefix items): on the plain route the base item,
// under the v5 UUID of its text under the v5 UUID of the thread id in the OID namespace (`thread-context-ids`);
// on the lite route the tools declaration before it, both minted at a new window (v7, and Codex persists them),
// both derived in a legacy window (the declaration's id from its tools' JSON, the base's from its text), and
// neither in an incremental window, whose history carries the persisted pair. A compaction request declares no
// tools (its prompt is `Default` in `compact.rs`), so a legacy window's carries the base alone; an empty base
// text makes no item on either path. Under the built-in provider the base item carries its kind and provenance,
// and a new lite window's, which Codex records before sending, the turn's stamp too; the plain route's is rebuilt
// per request and never recorded, so it carries no stamp.
function prefixItems(
  opening: Opening,
  window: Window,
  threadId: string,
  text: string,
  turn: Turn,
  minted: Minted,
): OriginatedItem[] {
  const namespace = v5(threadId, NAMESPACE_OID);
  const base = (id: string): OriginatedItem[] =>
    text === ""
      ? []
      : [
          {
            item: freshItem(
              { ...opening.base, id, content: [{ type: "input_text", text }] },
              minted,
              window === "new" && opening.declaration !== undefined,
              [BLOCK_ATTRIBUTION[BASE_INSTRUCTIONS]],
            ),
            origin: { from: "injected", kind: BASE_INSTRUCTIONS },
            parts: [],
            baseFragment: false,
          },
        ];
  if (opening.declaration === undefined || (window !== "incremental" && turn.type === "compact")) {
    return base(`${MESSAGE_ID}_${v5(text, namespace)}`);
  }
  if (window === "incremental") return [];

  const tools = JSON.stringify(opening.declaration.tools ?? []);
  const declared = window === "new" ? v7() : v5(tools, namespace);
  const own = window === "new" ? v7() : v5(text, namespace);

  return [
    {
      item: { ...opening.declaration, id: `${DECLARATION_ID}_${declared}` },
      origin: { from: "injected", kind: DECLARATION_TYPE },
      parts: [],
      baseFragment: false,
    },
    ...base(`${MESSAGE_ID}_${own}`),
  ];
}

// Whether Codex reads the thread's base instructions as the model's own (`base_instructions_provenance`,
// `session.rs` L920-939): the laid header's provenance says (the kept header's own, or the exemplar's shape the
// writer takes around a text the kept header lacks); a header without one is the model's where its text equals
// the bundled template, else nobody's; no header text at all is the model's.
//
// A profile carries the template only as the prompt copy (its live base item, the template without the
// checklist-tool guidance), so a text that strips to the copy without equalling it may or may not be the
// template, and refuses by name.
function modelsOwnText(
  provenance: BaseInstructionsProvenance | undefined,
  own: string | undefined,
  rendered: string,
): boolean {
  if (provenance !== undefined) return provenance.type === "model";
  if (own === undefined) return true;
  if (own === rendered || withoutUpdatePlanInstructions(own) !== rendered) return false;

  throw new Error(
    "the header carries no provenance and its text differs from the model's rendered instructions by the checklist-tool guidance alone; whether it is the bundled template, which Codex then reads as the model's own, no profile tells, so use --live",
  );
}

/** The thread's instructions as the request carries them: the prompt copy an ordinary or legacy prefix and a compaction's base carry, and the text an incremental window renders and hashes. */
interface Instructions {
  readonly prompt: string;
  readonly incremental: string;
}

// The thread inherits the header's text, the trajectory's own as the walk settled it (`own`, Admission.baseText),
// else the current model's, which the profile's live base item carries (the writer then writes no header and
// Codex renders its own; `get_base_instructions`, `session/mod.rs`). The prompt copy
// (`get_prompt_base_instructions`) is that text without the checklist-tool guidance where the model's own, whole
// otherwise; Codex's two other conditions hold on every derived request, since `tools` and `model_catalog_json`
// in config.toml refuse by name as unmeasured (settings.ts). An incremental window renders and hashes the current
// model's own text instead where the model's (`world_state.rs`), the inherited text otherwise (measured: a header
// carrying the guidance went without it in the prefix under the model provenance, whole under the custom one).
function instructionsOf(
  provenance: BaseInstructionsProvenance | undefined,
  opening: Opening,
  own: string | undefined,
): Instructions {
  const rendered = textParts(opening.base)[0] ?? "";
  const inherited = own ?? rendered;
  const model = modelsOwnText(provenance, own, rendered);

  return {
    prompt: model ? withoutUpdatePlanInstructions(inherited) : inherited,
    incremental: model ? rendered : inherited,
  };
}

// The live request of the turn's kind, head and body. Under the built-in provider the compaction goes through the
// provider's own
// route (`compact_remote_v2`), which the recorder cannot answer, so the profile built there holds no compaction
// body and a fenced live run fails the turn before sampling: a thread past its limit refuses by name there.
function liveRequest(profile: Profile, turn: Turn): LiveRequest {
  const live = turn.type === "compact" ? profile.request.compact : profile.request.turn;
  if (live === null) {
    const ref = `${profile.harness.name}@${profile.harness.version}`;
    const route =
      profile.provider === undefined
        ? "use --live"
        : `under the provider ${profile.provider} Codex compacts through the provider's own route (compact_remote_v2), which the recorder cannot answer, so no fenced run measures it, --live included`;
    throw new Error(`the profile of ${ref} holds no live compaction request; ${route}`);
  }

  return live;
}

// The history as the provider receives it: a stored effort update only where the model takes effort updates
// (`build_responses_request_base` filters them out otherwise), each item in the wire's shape.
function sentHistory(history: readonly OriginatedItem[], shape: WireShape): OriginatedItem[] {
  return history
    .filter(
      (entry) => shape.effortUpdate !== undefined || entry.item.type !== CONFIGURATION_UPDATE_TYPE,
    )
    .map((entry) => ({ ...entry, item: sentItem(entry.item, shape) }));
}

// The window the turn opens (`current_window_uses_incremental_tools`): new with no step at all, incremental while
// the history holds the tools declaration, legacy otherwise.
function windowOf(trajectory: TrajectoryWithSteps, history: readonly OriginatedItem[]): Window {
  if (trajectory.steps.length === 0) return "new";

  return history.some((entry) => entry.item.type === DECLARATION_TYPE) ? "incremental" : "legacy";
}

// The live body with this turn's input and model, the thread's cache key, and the metadata minted for the turn, an
// ordinary turn's effort among it: a compaction's carries none (`compaction_responses_metadata_for_window` applies
// no execution metadata; measured on the recorded pair), so the caller passes none for one.
function requestBody(
  wire: JsonObject,
  input: readonly OriginatedItem[],
  turn: TurnMetadata,
): JsonObject {
  const body: Record<string, JsonValue> = {
    ...wire,
    model: turn.model,
    input: input.map((entry) => entry.item),
  };
  if (wire.prompt_cache_key !== undefined) body.prompt_cache_key = turn.ids.threadId;
  if (isJsonObject(wire.client_metadata)) {
    body.client_metadata = clientMetadata(wire.client_metadata, turn);
  }

  return body;
}

/** The profile's live request of the turn's kind, its input, and the body and items' shape as the thread's settings leave them. */
interface SettledLive {
  readonly live: LiveRequest;
  readonly liveInput: JsonValue[];
  readonly settled: SettledRequest;
}

// The live body of the turn's kind with the home's and the thread's settings rendered into it; the turn body
// decides the items' shape, since a compaction request keeps the stored effort updates by the same gate.
function settledLive(
  profile: Profile,
  asked: Turn,
  configured: ConfiguredSettings,
  record: SettingsRecord | undefined,
  effort: string | null | undefined = configured.effort,
): SettledLive {
  const live = liveRequest(profile, asked);
  const liveInput = Array.isArray(live.body.input) ? live.body.input : [];
  const turnInput = Array.isArray(profile.request.turn.body.input)
    ? profile.request.turn.body.input
    : [];
  const settled = settleRequest(
    configured,
    record,
    structuredClone(live.body),
    wireShape(liveInput, turnInput),
    profile.provider !== undefined,
    effort,
  );

  return { live, liveInput, settled };
}

// The provider the launcher lays for the thread: the one the written thread resumes under (`writtenProvider`: the
// trajectory's provider on the header where it names one, that value on every settings event), under the
// launcher's rule on a built-in (`launchedProvider`); the kept header's own is rewritten, so it is not read.
function laidProvider(trajectory: TrajectoryWithSteps): string {
  return launchedProvider(writtenProvider(trajectory.trajectory));
}

// What the writer supplies on every kept settings line it lays (laidSnapshot), as the derivation judges one: the
// placement's workspace as the deserialize absolutizes it, the provider the launcher lays, and the kept header's cwd.
function laidSettingsOf(
  placement: Placement,
  trajectory: TrajectoryWithSteps,
  kept: ReturnType<typeof keptExtension>,
): LaidSettings {
  return {
    workspace: absolutized(placement.workspace),
    provider: laidProvider(trajectory),
    from: kept?.rollout.meta.payload.cwd,
  };
}

// What the resumed home and thread bring that the fence's never did stops every turn kind, a compaction too: the
// dynamic tools and the capability roots the thread restores, a sub-agent or internal source, and one of the
// launcher's own config.toml keys set away from the laid value.
function refuseUnmeasuredResume(
  trajectory: TrajectoryWithSteps,
  kept: ReturnType<typeof keptExtension>,
  laid: Pick<Replayed, "header" | "checkpoints">,
  profile: Profile,
  config: ReturnType<typeof homeConfig>,
  model: string,
): void {
  const { header, checkpoints } = laid;
  const keptId = kept?.rollout.meta.payload.id;
  refuseRestoredTools(
    restoredDynamicTools(checkpoints, header, keptId, profile, trajectory.trajectory_id),
  );
  refuseSelectedRoots(header);
  refuseNonRootSource(header.source);
  // The thread records a provider where the trajectory names one (the writer puts it on every header it lays and
  // drops a kept header's otherwise) or where the kept leaf segment holds a settings event that decodes once
  // written (`recordsProvider`: the writer supplies its cwd and a provider); Codex's backfill reads the newest file
  // alone (GAPS `model-provider`).
  const recorded =
    trajectory.trajectory.agent.model?.provider !== undefined ||
    (kept !== undefined &&
      leafLines(kept).some((line) =>
        recordsProvider(line, laidSettingsOf(config.placement, trajectory, kept)),
      ));
  refuseHomeDifference(
    homeDifference(config, laidTable(model, laidProvider(trajectory)), recorded),
  );
}

// The ids a settings record may name for this thread: the thread's, and the id the kept rollout was recorded under,
// which the writer renames to the thread's (`settleIdentity`).
function ownersOf(threadId: string, kept: TrajectoryExtension | undefined): string[] {
  const recorded = kept?.rollout.meta.payload.id;

  return typeof recorded === "string" ? [threadId, recorded] : [threadId];
}

/** What the resume is read from: the trajectory, the lines Codex loads on resume, the owners whose settings records count, and the filled profile. */
interface ResumeInputs {
  readonly trajectory: TrajectoryWithSteps;
  readonly lines: readonly PlannedLine[];
  readonly owners: readonly string[];
  readonly laid: LaidSettings;
  readonly profile: Profile;
}

/** The turn Codex runs for the one asked, with what it judged on: the resume's count and record, and the counted context. */
interface JudgedTurn {
  readonly resumed: ResumeState;
  readonly counted: CountedContext;
  readonly asked: Turn;
}

/** What Codex reads of the laid file on resume: the replay, the lines it loads (the token count, the settings records, the turn contexts and the restored tools come from these), the compaction steps among them, and the laid header. */
interface Replayed {
  readonly replay: Reconstruction;
  readonly loaded: readonly PlannedLine[];
  readonly checkpoints: readonly Step[];
  readonly header: JsonObject;
}

// The laid lines as Codex loads them on resume (store/util.ts `loadedOnResume`): under a paginated header the
// newest compaction the writer lays and the lines after it, under a legacy header every line. The resume readings
// and the restored tools (resumed/home.ts) read from this one scan; the replay keeps `select_input_compaction`'s
// own bound (resumed/replay.ts), which asks a legacy header's newest compaction for resume metadata too.
function replayed(
  plan: Plan,
  trajectory: AdmittedTrajectory,
  builder: ItemBuilder,
  header: JsonObject,
  profile: Profile,
  model: string | undefined,
): Replayed {
  const laid: Laid = { plan, trajectory, builder, header, profile, model };
  const loaded = loadedOnResume(
    plan.lines,
    (line) => line.kind === "compacted",
    laidPaginated(laid),
  );

  return {
    replay: replayOf(laid),
    loaded,
    checkpoints: loaded.flatMap((line) =>
      line.kind === "compacted" ? [trajectory.steps[line.step] as Step] : [],
    ),
    header,
  };
}

// The history is restored before the usage is seeded and the turn chosen (`apply_rollout_reconstruction`, then
// `last_token_info_from_rollout`, session/mod.rs L2043-2070), so a rolled-back turn's reasoning counts for nothing;
// the count reads the history as restored, before the prompt pairs a call with its aborted output.
function judgedTurn(
  turn: Turn,
  replay: Reconstruction,
  configured: ConfiguredSettings,
  inputs: ResumeInputs,
): JudgedTurn {
  const resumed = resumeState(
    inputs.trajectory,
    inputs.lines,
    inputs.owners,
    inputs.laid,
    inputs.profile,
    replay.retainedReasoning,
  );
  refuseStrippedPersonality(configured, resumed.record);
  const unreported = unreportedItems(replay.restored.map((entry) => entry.item));
  const counted = countedContext(resumed, configured, unreported);

  return { resumed, counted, asked: askedTurn(turn, counted, configured, unreported) };
}

/**
 * What the model section is judged against at a turn: the replay, the window's kind, the live body's opening, the
 * history as sent, the thread's instructions (the prompt copy and the text an incremental window hashes), the
 * home's settings (the suppress switch, the collaboration section's), and the laid header's base-instructions
 * provenance.
 */
interface SwitchTurn {
  readonly provenance: BaseInstructionsProvenance | undefined;
  readonly replay: Reconstruction;
  readonly window: Window;
  readonly opening: Opening;
  readonly history: readonly OriginatedItem[];
  readonly text: Instructions;
  readonly configured: ConfiguredSettings;
}

/** What the resume gave the turn: the lines Codex loads on resume (`loadedOnResume`) and the judged turn. */
interface ResumedTurn {
  readonly lines: readonly PlannedLine[];
  readonly judged: JudgedTurn;
}

// The model section's block of the turn (switchedBlock) under the mode the section renders in
// (`build_world_state_for_step`, `current_window_uses_incremental_tools`): a window opened anew or a stepless
// thread takes the lite route's incremental tools, an existing one keeps them only while its history holds the
// declaration (measured: a legacy window under the lite route announces, a window opened anew there reasserts its
// base); the settings the replay restored are the thread's previous turn's.
function modelSectionFor(turn: SwitchTurn, resume: ResumedTurn, model: string): Block | undefined {
  const { replay, opening } = turn;
  // The collaboration mode section renders beside the model's from the same restored thread; the derive holds
  // none of its text, so its readings refuse by name first (resumed/collaboration.ts).
  refuseCollaborationSection({
    enabled: turn.configured.collaborationSection,
    lines: resume.lines,
    selection: resume.judged.resumed.selection,
    stored: replay.world,
    reference: replay.reference,
    history: turn.history,
  });
  const incremental =
    opening.declaration !== undefined && (turn.window !== "legacy" || !replay.reference);

  return switchedBlock(
    {
      provenance: turn.provenance,
      incremental,
      stored: replay.world,
      reference: replay.reference,
      history: turn.history,
      settings: replay.previousTurnSettings,
      prompt: turn.text.prompt,
      base: textParts(opening.base)[0] ?? "",
      incrementalInstructions: turn.text.incremental,
      suppress: turn.configured.features.suppressModelChangeAnnouncements,
    },
    model,
  );
}

// The ids the turn's metadata carries: the thread's, the turn's minted here, and the replay's window count and
// window id; no window id from the replay has the session mint one (`apply_rollout_reconstruction`), masked as
// every minted id.
function turnIds(threadId: string, minted: Minted, replay: Reconstruction): TurnIds {
  return {
    threadId,
    turnId: minted.turnId,
    windows: replay.windowNumber,
    contextWindow: replay.windowId ?? v7(),
  };
}

/** The fill for a request: `named` the model the trajectory or the last kept turn context names (none where neither does), which seeded the fill with the profile's own where absent. */
interface RequestFill {
  readonly profiles: FilledProfile;
  readonly named: string | undefined;
}

// The model is a slot of the live body, so the fill is seeded before the body is chosen: with the caller's, the
// trajectory's, or the last kept turn context's model (the one in effect when the trajectory names none), else
// the one the profile was built for, which a marked leaf then spells as the live body did.
function requestFill(
  profile: Profile,
  slots: SlotValues,
  document: SessionDocument,
  context: readonly ContextLine[],
): RequestFill {
  const readModel = context.findLast((entry) => entry.type === "turn_context")?.payload.model;
  const named = modelOf(document.trajectory) ?? readModel;
  const seed = slots.model ?? named ?? profile.model;
  const filled = fillProfile(profile, { ...slots, model: seed }, slotSite, RULES);

  return { profiles: { marked: profile, filled }, named };
}

/** What a placement settles before anything is composed: the home's configuration, its settings, and the checkout trust. */
interface ConfiguredPlacement {
  readonly config: HomeConfig;
  readonly configured: ConfiguredSettings;
  readonly trust: CheckoutTrust;
}

// The placement read once for a derive: the home's config.toml, the checkout trust, and the trusted project layers
// the home alone decides; what any of them names that Codex would start outside the process (the home's hooks.json,
// a run table or hooks.json of a layer) refuses first, since the derive starts none of it, and the settings are
// then read off the home's table under the layers' keys.
function configuredPlacement(placement: Placement): ConfiguredPlacement {
  const config = homeConfig(placement);
  const discovery = homeDiscovery(config);
  const homeHooks = hooksFileBeside(placement.home);
  const trust = checkoutTrustOf(placement);
  const stack = trustedLayers(discovery, placement, trust);
  const run = hooksFileRun(homeHooks, homeHooks) ?? projectLayerRun(stack, placement);
  if (run !== undefined) throw new ExternalRunError(run);

  return { config, configured: layeredSettings(config, discovery, stack), trust };
}

// A compaction's string takes no execution metadata (`compaction_responses_metadata_for_window`), so it settles no
// effort and names the reason the decision gave it (none keeps the live string's); an ordinary turn settles the
// thread's.
function executionOf(
  asked: Turn,
  settled: SettledRequest,
  reason: string | undefined,
): Pick<TurnMetadata, "compaction" | "effort"> {
  return asked.type === "compact"
    ? { compaction: { reason }, effort: undefined }
    : { compaction: undefined, effort: settled.effort };
}

/**
 * The thread as Codex restores it for a turn, what every request composed for it reads: the document with its
 * admitted trajectory, the own profile filled, the placement with its settings and trust, the laid header and its
 * base-instructions provenance, the lines Codex loads on resume, the replay, the turn judged on the count, the own
 * live body settled, and the model asked for.
 */
interface RestoredThread {
  readonly document: SessionDocument;
  readonly trajectory: AdmittedTrajectory;
  readonly profiles: FilledProfile;
  readonly baseText: string | undefined;
  readonly placement: Placement;
  readonly slots: SlotValues;
  readonly configured: ConfiguredSettings;
  readonly trust: CheckoutTrust;
  readonly threadId: string;
  readonly header: JsonObject;
  readonly provenance: BaseInstructionsProvenance | undefined;
  readonly loaded: readonly PlannedLine[];
  readonly replay: Reconstruction;
  readonly judged: JudgedTurn;
  readonly own: SettledLive;
  readonly model: string;
}

/** What one request is composed under: the profile it clones, filled, the live body of its turn's kind as settled, the turn it runs, the model it names, and a compaction's reason where Codex names another than the recorded one. */
interface Composed {
  readonly profiles: FilledProfile;
  readonly live: SettledLive;
  readonly asked: Turn;
  readonly model: string;
  readonly reason: string | undefined;
}

// The head of every derive, which `namedModels` runs too so the strings it names are the ones the derive reads:
// the admission, the plan and the replay, the turn judged on the count, the own live body settled, and what the
// resumed home and thread bring that no fenced run measured refused.
function restoredThread(
  document: SessionDocument,
  profile: Profile,
  turn: Turn,
  placement: Placement,
  slots: SlotValues,
): RestoredThread {
  const root = rootTrajectory(document.trajectory);
  const kept = keptExtension(document, root.trajectory_id);
  const context = kept?.rollout.lines ?? [];
  const { profiles, named } = requestFill(profile, slots, document, context);
  const { filled } = profiles;
  const { steps, baseText } = admitted(
    document,
    filled,
    placement.workspace,
    new Date().toISOString(),
  );
  const trajectory: AdmittedTrajectory = { ...root, steps };
  const { config, configured, trust } = configuredPlacement(placement);
  const threadId = threadIdOf(trajectory.trajectory_id);
  const plan = planLines(trajectory.steps, context, laterHeaderOrdinals(kept));
  const builder = new ItemBuilder(filled, { id: threadId, steps: trajectory.steps, context });
  const { payload: header, baseInstructions } = laidHeaders(kept, filled, baseText).leaf.laid;
  const laid = replayed(plan, trajectory, builder, header, filled, named);
  const { replay, loaded } = laid;
  const owners = ownersOf(threadId, kept);
  const judged = judgedTurn(turn, replay, configured, {
    trajectory,
    lines: loaded,
    owners,
    laid: laidSettingsOf(placement, trajectory, kept),
    profile: filled,
  });
  const own = settledLive(filled, judged.asked, configured, judged.resumed.record);
  // The model the request asks for: the caller's, the named one, else the chosen live body's as sent.
  const model = slots.model ?? named ?? String(own.settled.wire.model ?? "");
  refuseUnmeasuredResume(trajectory, kept, laid, filled, config, model);

  return {
    document,
    trajectory,
    profiles,
    baseText,
    placement,
    slots,
    configured,
    trust,
    threadId,
    header,
    provenance: baseInstructions?.provenance,
    loaded,
    replay,
    judged,
    own,
    model,
  };
}

// The compaction Codex runs under the previous model before this turn, where it runs or decides one
// (resumed/switch.ts). Codex compares the two hashes only where both stand (turn.rs L1772-1799), so the asked
// model's, which the turn context exemplar alone carries, is read only where the restored previous settings carry
// one; a profile without that exemplar's payload then serves a thread whose settings name no hash. A config.toml
// `model_context_window` the settings admit (one within the asked model's catalog window, `compactionLimits`) caps
// the previous model's window too (`with_config_overrides`, model_info.rs), so on the window reason it is never the
// larger: the asked model's own stands and no profile is named; the hash reason names the previous model still.
function previousOf(thread: RestoredThread): PreviousCompaction | undefined {
  const settings = thread.replay.previousTurnSettings;
  const compHash =
    settings?.compHash === undefined ? undefined : exemplarCompHash(thread.profiles.filled);
  const previous = previousCompaction(settings, thread.model, compHash, thread.judged.counted);

  const decided =
    previous?.reason === "window" && thread.configured.window !== undefined ? undefined : previous;
  // Under the built-in provider a compaction runs through the provider's remote route whatever model it runs under
  // (`with_model` keeps the provider, turn_context.rs), which no profile built there holds a body for: the own
  // profile's refusal names that remedy before any profile is named or read, the named one being read under the
  // same provider.
  if (decided !== undefined) liveRequest(thread.profiles.filled, COMPACT_TURN);

  return decided;
}

// One request from the restored thread: the window's prefix, the history as sent, what the turn injects (nothing
// for a compaction, which runs before the world state is diffed, `run_pre_sampling_compact`, so the model section
// is neither rendered nor judged for it), and the turn's own entries, in the live body of the turn's kind under
// the thread's metadata.
function composeRequest(thread: RestoredThread, under: Composed): Request {
  const { document, trajectory, header, placement, slots, configured, trust, threadId, replay } =
    thread;
  const { profiles, asked, model } = under;
  const { filled } = profiles;
  // A compaction runs before the world state is diffed (`run_pre_sampling_compact`), so the thread's runtime
  // reaches nothing of its request (measured: a thread under another runtime compacted exact).
  if (asked.type !== "compact") {
    refuseRestoredRuntime(restoredRuntime(header, thread.loaded, trajectory.steps, filled), filled);
  }
  const { live, liveInput, settled } = under.live;
  // The turn's id and its creation time are minted once: the metadata and every fresh item's passthrough carry them.
  const minted: Minted = { shape: settled.shape, turnId: v7(), createTime: Date.now() / 1000 };
  const opening = openingOf(liveInput);
  const history = sentHistory(replay.history, minted.shape);
  const window = windowOf(trajectory, history);
  // An incremental window of the lite route carries the persisted pair as history and compares its stored
  // catalog; every other window takes the prefix.
  const carried = opening.declaration !== undefined && window === "incremental";
  // The session's instructions are the asked model's whatever model composes the request
  // (`get_prompt_base_instructions`, the session's; compact.rs reads them for the previous model's compaction too).
  const text = instructionsOf(thread.provenance, openingOf(thread.own.liveInput), thread.baseText);
  const stored = replay.world;
  const switched =
    asked.type === "compact"
      ? undefined
      : modelSectionFor(
          { provenance: thread.provenance, replay, window, opening, history, text, configured },
          { lines: thread.loaded, judged: thread.judged },
          model,
        );
  const injected = turnInjected(asked, filled, minted, switched, !replay.reference, () =>
    checkedDelta(
      stored,
      { document, trajectory, history, profiles, slots, placement, configured, trust },
      { carried, behind: replay, opening },
    ),
  );
  const prefix = windowPrefix(
    opening,
    { kind: window, anew: !replay.reference, threadId },
    text,
    { ...asked, history },
    minted,
  );
  const input = latestAdjacentUpdates([
    ...prefix.front,
    ...history,
    ...prefix.behind,
    ...injected,
    ...turnEntries(asked, liveInput, minted, configured.compactPrompt),
  ]);
  const body = requestBody(settled.wire, input, {
    ids: turnIds(threadId, minted, replay),
    identity: threadIdentity(header),
    home: placement.home,
    model,
    ...executionOf(asked, settled, under.reason),
    extras: configured.metadata,
    workspaces: workspacesOf(placement, slots),
    askedModel: askedModelFields(thread.own.settled.wire.client_metadata),
  });

  const head = headOf(live, settled.wire.client_metadata, body.client_metadata, threadId);

  return originated(openaiResponses.parse(body, filled.harness, head), input);
}

// The previous model's profile: the own one under the same name, else the one the caller read under its string
// (`namedModels`); refused by name where none was handed (the build hands none).
function handedProfile(
  thread: RestoredThread,
  previous: PreviousCompaction,
  named: RecordedProfiles,
): Profile {
  const profile =
    previous.model === thread.model ? thread.profiles.marked : named.get(previous.model);
  if (profile === undefined) {
    throw new Error(
      `${previous.reading}, and this derive was handed no profile under ${previous.model}, so use --live`,
    );
  }

  return profile;
}

// Whether Codex compacts under the previous model: on a moved hash whatever the count; past the limit where the
// previous model's usable window, the catalog's as its profile names it, is the larger than the asked model's
// (`old_context_window <= new_context_window` returns, turn.rs). The window is read off the profile whatever its
// exactness, since a window not the larger leaves the asked model's own compaction, which needs none of it.
function compactsUnder(previous: PreviousCompaction, profile: Profile): boolean {
  if (previous.reason === "hash") return true;

  const usable = catalogWindow(profile);
  if (usable === undefined) {
    throw new Error(
      `the ${previous.model} profile names no context window (its token_count exemplar), which decides whether Codex compacts under ${previous.model} first, so use --live`,
    );
  }

  return BigInt(usable) > previous.against;
}

// The gate the own profile meets before a served derive (src/api/request/request.ts, refuseInexact; a check derives
// under an inexact own profile): a profile named beside it, which the compaction is composed from, is held to the
// same exactness through the same error, named under the previous model, so the caller's recovery (the live flag,
// less the flags a live run cannot take) is the one.
function exactProfile(profile: Profile, model: string): Profile {
  const open = openUnder(profile, "resumed");
  if (open.length > 0) {
    throw new InexactProfileError(profile.harness, CODEX_VERSION, "resumed", open, model);
  }

  return profile;
}

// The reasoning effort of the compaction under the previous model (`with_model`, turn_context.rs L937-951): the
// asked turn's configured effort where that model's catalog entry lists it, else the middle of the listed levels
// (index (count - 1) / 2), else the entry's default, else none, which Codex leaves out of the body (the metadata
// it makes for a string the catalog does not list has no level, `model_info_from_slug`). The entry is the
// profile's `catalog` exemplar, the pinned binary's own, read at build; measured on 0.180.0: gpt-5.5's four levels
// gave medium, gpt-6.2-sol's six high.
function previousEffort(
  profile: Profile,
  model: string,
  configured: string | undefined,
): string | null {
  const entry = storedExemplar(profile.exemplars[CATALOG_EXEMPLAR]?.payload);
  if (entry === undefined) {
    throw new Error(
      `the ${model} profile carries no catalog exemplar, which decides the reasoning effort of the compaction Codex runs under ${model} (with_model, turn_context.rs); rebuild it, or use --live`,
    );
  }

  const levels = entry.supported_reasoning_levels.map((level) => level.effort);
  if (configured !== undefined && levels.includes(configured)) return configured;

  return levels[Math.floor((levels.length - 1) / 2)] ?? entry.default_reasoning_level ?? null;
}

// The compaction under the previous model, composed from its profile as the own one is composed from: its
// compaction body and head under that model, its reasoning effort by `with_model`'s rule through the one settled
// writer, the history and the prompt alone (`run_compact_task_inner_impl`, compact.rs, under the previous model's
// turn context). Measured on 0.180.0 in the fence against the live request (GAPS `previous-model-compaction`).
function compactionUnder(
  thread: RestoredThread,
  previous: PreviousCompaction,
  profile: Profile,
): Request {
  const { configured, judged, slots } = thread;
  const filled = fillProfile(profile, { ...slots, model: previous.model }, slotSite, RULES);
  const effort = previousEffort(profile, previous.model, configured.effort);

  return composeRequest(thread, {
    profiles: { marked: profile, filled },
    live: settledLive(filled, COMPACT_TURN, configured, judged.resumed.record, effort),
    asked: COMPACT_TURN,
    model: previous.model,
    reason: COMPACTION_REASONS[previous.reason],
  });
}

/**
 * The previous model, where Codex compacts under it before the turn or decides that on its window
 * (previousCompaction), under another name than the asked one: the profile the derive composes that compaction
 * from, which the caller reads before the derive runs.
 *
 * @throws as `deriveRequest` throws before any request is composed: the admission, the placement, and the resume
 */
export function namedModels(
  document: SessionDocument,
  profile: Profile,
  turn: Turn,
  placement: Placement,
  slots: SlotValues,
): readonly string[] {
  const thread = restoredThread(document, profile, turn, placement, slots);
  const previous = previousOf(thread);

  return previous === undefined || previous.model === thread.model ? [] : [previous.model];
}

/**
 * The request Codex would send for `turn` on the document's root trajectory, parsed into the neutral form; the
 * placement's files decide the skills listing and the AGENTS.md text, the profile's filled blocks the rest, and
 * the head names the thread as the body's client metadata does. Where Codex compacts under the previous model
 * before the turn, the request is that compaction, composed from that model's profile.
 *
 * @param profiles - `own` as built, its slots marked, which the derive fills with `slots` and the model it settles;
 *   `named` the previous model's, under its string, where `namedModels` named it
 * @param slots - `model` defaults to the trajectory's, then the last kept turn context's, then the chosen live
 *   body's as sent (a marked leaf filled with the profile's own)
 * @throws {UnsupportedFieldsError} the document carries a field the rollout has no place for, every one named: the
 * walk admits the document first, the one way to the item builder
 * @throws {UnwritableDocumentError} the document holds no trajectory, or writes a turn context or usage record
 * and names no model for it
 * @throws {ExternalRunError} the home's config.toml or hooks.json, or a trusted project's `.codex/config.toml` or
 * hooks.json (a linked worktree's from the main checkout), names an MCP server, a hook, or a plugin, which Codex
 * would start outside the process and the derive never does
 * @throws {Error} the profile holds no live request of the turn's kind, lacks a block or an exemplar a step
 * needs, the home's config.toml or a trusted project layer holds a value Codex's loader refuses or a key no
 * fenced run measured there, a compact turn finds no threshold in config.toml nor a window in the profile, a
 * placement file cannot be read for a reason other than its absence, or the compaction Codex runs under the previous model meets no profile handed
 * under it, one naming no window where the window decides, a named one that is inexact, or one built before the catalog
 * exemplar was read
 */
export function deriveRequest(
  document: SessionDocument,
  { own, named }: RequestProfiles,
  turn: Turn,
  placement: Placement,
  slots: SlotValues,
): Request {
  const thread = restoredThread(document, own, turn, placement, slots);
  const previous = previousOf(thread);
  if (previous !== undefined) {
    const handed = handedProfile(thread, previous, named);
    if (compactsUnder(previous, handed)) {
      // The own profile, under the same name, passed the caller's gate already; a named one is held here.
      const profile =
        previous.model === thread.model ? handed : exactProfile(handed, previous.model);

      return compactionUnder(thread, previous, profile);
    }
  }

  return composeRequest(thread, {
    profiles: thread.profiles,
    live: thread.own,
    asked: thread.judged.asked,
    model: thread.model,
    reason: undefined,
  });
}

// The parsed request with each message's origin and each part's, in input order.
function originated(parsed: Request, input: readonly OriginatedItem[]): Request {
  return withOrigins(parsed, {
    system: [],
    messages: input.map((entry) => entry.origin),
    parts: input.flatMap((entry, message) =>
      entry.parts.flatMap((origin, part): PartOrigin[] =>
        origin === undefined ? [] : [{ message, part, origin }],
      ),
    ),
  });
}

/**
 * What Codex reads under the homes for a request: its own skills (the system root under them), its AGENTS.md, its
 * installation id, and its config.toml under the harness home, the `.agents/skills` host root under the user home,
 * git's user-level files under the user home, which its git reads for the workspaces object (`userGitPaths`), and
 * the files that config.toml names under either home (`configuredHomePaths`). The home's hooks.json, which the
 * hooks page places beside config.toml, is laid too.
 *
 * @throws {Error} the home's config.toml is not TOML, or names a relative path that walks out of its home or a
 *   directory; a user-level git configuration names a path outside the user home
 */
export function placementPaths(placement: Placement): readonly HomePath[] {
  return [
    { root: "home", path: USER_SKILLS },
    ...AGENTS_FILES.map((path) => ({ root: "home", path }) as const),
    { root: "home", path: INSTALLATION_FILE },
    { root: "home", path: CONFIG_FILE },
    { root: "home", path: hooksFileBeside("") },
    { root: "userHome", path: AGENTS_SKILLS },
    ...userGitPaths(placement.userHome, repositoryAt(placement.tree)).map(
      (path) => ({ root: "userHome", path }) as const,
    ),
    ...configuredHomePaths(homeConfig(placement)),
  ];
}
