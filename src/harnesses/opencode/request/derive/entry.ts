// The provider entry and the stored model the request goes under (entryUnder, requestRoot, movedFor), the
// identity the harness prints for it, and the live body the derive clones from the profile (cloneLive).

import { modelOf, rootModelProvider } from "../../../../atif/document/model.ts";
import type { FilledProfile } from "../../../../profile/measure/slots.ts";
import type { LiveRequest, Profile, SlotValues } from "../../../../profile/store/records.ts";
import { requestsUnder } from "../../../../profile/store/records.ts";
import { DIALECTS } from "../../../../request/dialects.ts";
import type { DialectName, History as TurnHistory } from "../../../../request/records.ts";
import { fieldPath, type JsonObject } from "../../../../shared/json.ts";
import type { SessionDocument, Turn } from "../../../contract/records/records.ts";
import { rootIndex } from "../../../contract/walk/paths.ts";
import type { Discovered } from "../../discovery/discovery.ts";
import {
  builtEntry,
  type Configuration,
  OWN_PROVIDER,
  type ProviderEntry,
  providerFor,
  refuseProjectOverrides,
  selectionOf,
  storedListing,
  unlistedVariant,
  withProvider,
} from "../../harness/provider.ts";
import {
  DEFAULT_VARIANT,
  type MessageModel,
  referenceOf,
  refusal,
  type SpelledModel,
  sameReference,
} from "../../harness/records.ts";
import { configurationUnder, type PreparedPlacement } from "../../launch/placement.ts";
import type { AdmittedSession } from "../../session/admitted.ts";
import { sessionModelColumn, sessionModelSpelling } from "../../session/write.ts";
import {
  type Cloned,
  type Compiled,
  type CompiledRequest,
  dialectOf,
  type LanguageModel,
  languageModelOf,
  systemOf,
} from "../wire/wire.ts";

import { fillInjected, isDeveloper, keptTool, promptMessage, type Regenerated } from "./prompt.ts";
import { MODEL_NAME_PREFIX, PROVIDER_ID_PREFIX } from "./slots.ts";

function liveRequest(profile: Profile, kind: Turn["type"], history: TurnHistory): LiveRequest {
  const { request } = requestsUnder(profile, history);
  const live = kind === "user" ? request.turn : request.compact;
  if (live === null) {
    throw new Error(
      `profile ${profile.harness.name}@${profile.harness.version} holds no live ${kind} request to clone`,
    );
  }

  return structuredClone(live);
}

export function agentOf(profile: Profile): string | undefined {
  const agent = profile.exemplars["message.assistant"]?.agent;

  return typeof agent === "string" ? agent : undefined;
}

// A live request for a turn kind: its filled body parsed by the model's dialect under its head as sent, so the
// dialect refuses a malformed body first, and its tools narrowed by the session's rules; its prompt regenerated from
// the marked body's, in the system blocks where the dialect carries them (every block is the profile's prompt), else
// in the leading developer messages, which the derived messages then open with.
export function cloneLive(
  profiles: FilledProfile,
  kind: Turn["type"],
  site: Regenerated,
  harness: { readonly name: string; readonly version: string },
): Cloned {
  const dialect = DIALECTS[site.dialect];
  const live = liveRequest(profiles.filled, kind, site.asked);
  const parsed = dialect.parse(live.body, harness, live);
  // The tools the session's rules leave (keptTool); the compiler marks the last one for the cache itself.
  const request =
    parsed.tools === undefined
      ? parsed
      : {
          ...parsed,
          tools: parsed.tools.filter(
            (tool) => tool.type !== "function" || keptTool(tool.name, site.policy),
          ),
        };
  const markedLive = liveRequest(profiles.marked, kind, site.asked);
  const marked = dialect.parse(markedLive.body, harness, markedLive);
  const messages = marked.messages ?? [];
  const leading = messages.findIndex((message) => !isDeveloper(message));
  const lead = messages.slice(0, leading === -1 ? messages.length : leading);
  const markedTexts = systemOf({ system: marked.system, prompt: lead });
  // Absent where the body carried no system key, as Responses bodies do, so the render writes none back.
  const system = marked.system?.map((block) => ({
    ...block,
    text: fillInjected(block.text, site),
    origin: { from: "prompt" } as const,
  }));
  const prompt = lead.map((message) => promptMessage(message, site));

  return {
    kind,
    request,
    body: live.body,
    head: { query: live.query, headers: live.headers },
    system,
    prompt,
    marked: markedTexts,
  };
}

// The newest response's model as the walk admitted it, with the field its spelling came from.
function newestResponse(root: AdmittedSession): SpelledModel | undefined {
  const step = root.steps.findLast((candidate) => candidate.kind === "agent");

  return step?.kind === "agent" ? { model: step.model, path: step.modelPath } : undefined;
}

// The model the launcher reads a held session on (locate.ts standing; runner/model.ts select): the column as the
// writer writes it, else the newest response's.
function storedModel(root: AdmittedSession): SpelledModel | undefined {
  return sessionModelSpelling(root) ?? newestResponse(root);
}

// An explicit compaction resolves the session as it stands before the compaction agent's model is picked (the
// compact route; runner/model.ts select). The row's column is required: one the harness's list lacks makes no
// request (measured). A null column's newest response is a candidate the default model replaces when the list
// lacks it (measured: such a session compacted under the pin). A found model's variant is the resolver's to apply,
// one its row lacks failing before any request (model-resolver.ts withVariant). Each refusal names the field the
// spelling came from.
function refuseUnservedStored(
  root: AdmittedSession,
  selection: MessageModel,
  configuration: Configuration | undefined,
): void {
  const column = sessionModelSpelling(root);
  const stored = column ?? newestResponse(root);
  if (stored === undefined) return;

  const { id, providerID, variant } = stored.model;
  const listing = storedListing(providerID, id, configuration, selection);
  if (listing === undefined) {
    if (column === null) return;

    throw refusal(
      stored.path,
      `the harness resolves the session row's model before it compacts, and ${referenceOf(providerID, id)} is no model its list serves (no enabled chat row of the catalog or the configuration); the compaction makes no request`,
    );
  }

  const unlisted = variant === undefined ? undefined : unlistedVariant(listing, variant);
  if (unlisted !== undefined) {
    throw refusal(
      stored.path,
      `the harness resolves the session's stored model before it compacts, and ${unlisted}; the compaction fails before any request`,
    );
  }
}

// A reference as a switch row's record spells it.
function referenceRecord(model: MessageModel): JsonObject {
  return {
    id: model.id,
    providerID: model.providerID,
    ...(model.variant === undefined ? {} : { variant: model.variant }),
  };
}

// The `model-switched` row the launch's move stores before a user turn (launch.ts resume, session.ts switchModel).
// The launcher compares the column, else the newest response's model, to the pin; the harness takes `previous`
// from the column alone, decoded with `default` for no variant, and names none on a null column.
function movedRow(root: AdmittedSession, selection: MessageModel): JsonObject | undefined {
  const column = sessionModelColumn(root);
  const stored = storedModel(root)?.model;
  if (stored !== undefined && sameReference(stored, selection)) return undefined;

  return {
    type: "model-switched",
    model: referenceRecord(selection),
    ...(column === null
      ? {}
      : { previous: referenceRecord({ ...column, variant: column.variant ?? DEFAULT_VARIANT }) }),
  };
}

// The switch a turn's history ends with: a user turn runs through `run`, whose move the launch makes (movedRow);
// an explicit compaction posts the compact route, which switches nothing and resolves the session as it stands
// (refuseUnservedStored).
export function movedFor(
  root: AdmittedSession,
  turn: Turn,
  selection: MessageModel,
  configuration: Configuration | undefined,
): JsonObject | undefined {
  if (turn.type === "user") return movedRow(root, selection);

  refuseUnservedStored(root, selection, configuration);

  return undefined;
}

/**
 * The entry a request runs under: its provider, the identity whose profile serves it and that identity's own
 * resolution (`built`), the entry itself, the selection as the harness reads it (the bare id every stored model is
 * compared to, the variant as spelled), the model the compiler builds on it, and the dialect that model speaks.
 */
interface EntryUnder {
  readonly provider: string;
  readonly under: string;
  readonly built: ProviderEntry;
  readonly entry: ProviderEntry;
  readonly selection: MessageModel;
  readonly languageModel: LanguageModel;
  readonly dialect: DialectName;
}

/** The two lines of the identity block that follow the entry: the model's display name and the provider id. */
export interface Identity {
  readonly name: string;
  readonly provider: string;
}

// The cloned body with the identity block naming the run's entry (`to`) where the profile's prompt names what it
// was built under (`from`): the harness prints the model's display name and the entry the run goes under on the
// block's Name and Provider ID lines (plugin/identity.ts), so a configured entry, or a row naming its model, takes
// the lines with its own words, in the system blocks and in the leading developer messages alike; the clone itself
// where the two are one. The block is the first place the prompt names the model and the identity on neighbouring
// lines, ahead of any instruction file quoting the same words, so the first such pair across the texts alone is
// renamed.
export function namedForEntry(cloned: Cloned, from: Identity, to: Identity): Cloned {
  if (from.name === to.name && from.provider === to.provider) return cloned;

  const block = (identity: Identity): string =>
    `${MODEL_NAME_PREFIX}${identity.name}\n${PROVIDER_ID_PREFIX}${identity.provider}\n`;
  let renamedOnce = false;
  const renamed = (text: string): string => {
    if (renamedOnce || !text.includes(block(from))) return text;

    renamedOnce = true;

    return text.replace(block(from), () => block(to));
  };

  return {
    ...cloned,
    system: cloned.system?.map((block) => ({ ...block, text: renamed(block.text) })),
    prompt: cloned.prompt.map((message) => ({
      ...message,
      parts: message.parts.map((part) =>
        part.type === "text" ? { ...part, text: renamed(part.text) } : part,
      ),
    })),
  };
}

// The entry the request runs under: the one the request resolved (`requested`, a provider its model spelled, the
// launch's pin, whatever the root records), else the document's provider, else the one `model` resolves to; served
// under the profile's identity and held to that identity's catalog package (builtEntry), never parsed with the
// profile's dialect under another.
export function entryUnder(
  document: SessionDocument,
  model: string,
  profile: Profile,
  configuration: Configuration | undefined,
  requested: string | undefined,
): EntryUnder {
  const named = rootModelProvider(document.trajectory);
  const provider =
    requested ?? named?.provider ?? providerFor(model, fieldPath("agent", "model"), configuration);
  const under = profile.provider ?? OWN_PROVIDER;
  const served = builtEntry(provider, model, configuration);
  if (served.under !== under) {
    throw refusal(
      named?.path ?? "agent.model.provider",
      served.under === provider
        ? `the session runs under ${provider} while the profile was built under ${under}; a profile is built under the provider the trajectory's agent names`
        : `the session runs under ${provider}, a configured entry the catalog's ${served.under} row serves, while the profile was built under ${under}`,
    );
  }

  const { entry, built } = served;
  const languageModel = languageModelOf(entry);

  return {
    provider,
    under,
    built,
    entry,
    selection: selectionOf(provider, model),
    languageModel,
    dialect: dialectOf(languageModel),
  };
}

// The compile's output as the head reads it: under the entry, in the API the model speaks, the kind of body sent,
// and the headers the entry's configuration lays.
export function compiledUnder(
  entry: ProviderEntry,
  languageModel: LanguageModel,
  compiled: Compiled,
  kind: Cloned["kind"],
): CompiledRequest {
  return {
    provider: entry.id,
    api: languageModel.api.name,
    ...compiled,
    kind,
    ...(entry.headers === undefined ? {} : { configured: entry.headers }),
  };
}

/** The document a request is derived from: its root resolved under the placement's configuration, that configuration, and the model the request is for. */
interface RequestRoot {
  readonly document: SessionDocument;
  readonly configuration: Configuration | undefined;
  readonly model: string;
}

// The root alone is resolved: the request is the root's; an unreachable trajectory, or a root naming a parent, is the
// walk's to name (admitted). The configuration is read under the prepared placement, as every stage reads it.
export function requestRoot(
  given: SessionDocument,
  slots: SlotValues,
  discovered: Discovered,
  prepared: PreparedPlacement,
): RequestRoot {
  refuseProjectOverrides(discovered.projectConfigurations());
  const configuration = configurationUnder(prepared);
  const document = withProvider(
    given,
    configuration,
    (index) => index === rootIndex(given.trajectory),
  );
  const model = slots.model ?? modelOf(document.trajectory);
  if (model === undefined) {
    throw refusal(
      "agent.model.name",
      "neither it nor any step names a model, and the request has to name one; the model slot stands in for it",
    );
  }

  return { document, configuration, model };
}
