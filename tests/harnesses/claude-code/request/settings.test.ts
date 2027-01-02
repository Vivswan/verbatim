// The settings read is the measured set alone (GAPS `settings-files`), of three kinds: what a capture measured is
// followed (the attribution strings and the workflows switch among them); a key a capture showed moving nothing is
// read and nothing taken from it, at the values measured; a key a capture showed moving the body in a way no profile
// renders comes back as an `unrenderable` entry naming the effect, which the derive refuses by file. Every other key the settings reference's index names, and every variable the
// env-vars page documents but those read, refuses by name until a capture measures it, so a derived request stays
// exact or off; nothing is classified from the pages alone. The tables below are the census of the settings index
// (265 rows: 198 top-level keys and 67 sub-keys; `$schema` is read and is no row of it) and the env-vars page's
// variables section (455 variables; the names its subprocess-scrub table shows as examples are not variables of the
// harness), taken from the two pages on 2026-12-29, every name under its disposition, and the two names the pages do
// not document that a capture measured. Nothing in the repository or its CI reads the live pages, so a name the
// pages add or move after that date is a row to add here; the source holds the rule and its own lists, and the two
// must agree.
// The five tests at the end take the measured settings to the rendered request: the effort variable, its cap, the
// betas switch, the attribution strings, and the workflows switch.

import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { updateInUnsafe } from "@thi.ng/paths";
import { attempt } from "es-toolkit";
import { harness } from "../../../../src/harnesses/claude-code/harness/harness.ts";
import { PINNED_AT_ANY_STRING } from "../../../../src/harnesses/claude-code/launch/launch.ts";
import { requestSettings } from "../../../../src/harnesses/claude-code/request/settings.ts";
import { readSession } from "../../../../src/harnesses/claude-code/session/read.ts";
import { ExternalRunError } from "../../../../src/harnesses/contract/harness/harness.ts";
import { viewOf } from "../../../../src/harnesses/contract/placement/view.ts";
import type { SessionDocument, Turn } from "../../../../src/harnesses/contract/records/records.ts";
import type { Profile } from "../../../../src/profile/store/records.ts";
import { anthropic } from "../../../../src/request/anthropic.ts";
import type { Request } from "../../../../src/request/records.ts";
import { placementLayout } from "../../../../src/sandbox/process/placement.ts";
import type { JsonObject, JsonValue } from "../../../../src/shared/json.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import {
  ATTRIBUTION_ATTACHMENT,
  ATTRIBUTION_ROW_FIELDS,
  answeredForeign,
  attributionAgain,
  beforeCompaction,
  bodyEffortOf,
  CONTROL,
  deriveUnder,
  foreignDocument,
  LAB_SKILLS,
  PIECES,
  PROFILE_ATTRIBUTION_LINES,
  reminderOf,
  settingsLab,
  settingsPlacement,
  systemTurnsProfile,
  turnTexts,
  UNFINISHED,
  unplaced,
  withRows,
  withRowsBeforeCompaction,
  withScratch,
} from "../harness/fixtures.ts";

setDefaultTimeout(STORE_CAP);

// The settings keys read, each at the values the reader keeps (every one measured; a capture measured a few more,
// kept out as another file's words), the booleans at both: the followed keys at a value the derive renders; `$schema`, `permissions.allow`, `permissions.ask`, and `permissions.defaultMode` as
// `acceptEdits` beside a deny rule drew the deny rule's body; every other key drew a user file's body as the deny
// rule alone drew it. `skipWorkflowUsageWarning` is no row of the index.
const READ_KEYS: readonly (readonly [string, readonly JsonValue[]])[] = [
  ["$schema", ["https://json.schemastore.org/claude-code-settings.json"]],
  ["env", [{ CLAUDE_CODE_EFFORT_LEVEL: "low" }]],
  [
    "permissions",
    [
      { deny: [], allow: ["Bash(ls:*)"], ask: ["Bash(git push:*)"], defaultMode: "acceptEdits" },
      { deny: ["WebFetch"], defaultMode: "bypassPermissions", additionalDirectories: [] },
    ],
  ],
  ["maxEffortLevel", ["max", "low"]],
  ["modelSettings", [{ "claude-fable-5-1": { effortLevel: "low" } }]],
  ["effortLevel", ["low"]],
  ["model", ["claude-opus-5-5", "claude-opus-5-5[1m]"]],
  ["apiKeyHelper", ["echo sk-ant-probe"]],
  ["autoCompactWindow", [500000, 200000]],
  ["autoUpdatesChannel", ["latest", "stable"]],
  ["cleanupPeriodDays", [20, 3650]],
  ["editorMode", ["normal", "vim"]],
  ["enableWorkflows", [true, false]],
  [
    "attribution",
    [
      { commit: "Probe trailer", pr: "Probe footer" },
      { commit: "", pr: "" },
    ],
  ],
  ["preferredNotifChannel", ["auto", "terminal_bell", "notifications_disabled"]],
  ["skipDangerousModePermissionPrompt", [true, false]],
  ["skipWebFetchPreflight", [true, false]],
  ["skipWorkflowUsageWarning", [true, false]],
  [
    "statusLine",
    [
      { type: "command", command: "echo probe" },
      { type: "command", command: "echo probe two", padding: 2 },
    ],
  ],
  ["teammateMode", ["in-process", "auto"]],
  ["theme", ["dark", "light"]],
  ["useAutoModeDuringPlan", [false, true]],
];

// The keys naming a run outside the process, each at a value measured, with the key the run names and a phrase of
// its effect: a SessionStart hook's output leads the environment message (a silent one moved nothing, which the
// derive cannot know without running it).
const EXTERNAL_RUN_KEYS: readonly (readonly [string, JsonValue, string, RegExp])[] = [
  [
    "hooks",
    { SessionStart: [{ hooks: [{ type: "command", command: "true" }] }] },
    "hooks.SessionStart",
    /hook's output leads the environment message/,
  ],
];

// The index's other top-level keys, every one refused by name until measured (`remote`, which the index names only
// through its sub-key, refuses with it below).
const REFUSED_KEYS = [
  "advisorModel",
  "agent",
  "agentPushNotifEnabled",
  "allowAllClaudeAiMcps",
  "allowClaudeInChromeWithManagedMcp",
  "allowedAdminConsoleOrgUUIDs",
  "allowedChannelPlugins",
  "allowedHttpHookUrls",
  "allowedMcpServers",
  "allowedProviders",
  "allowManagedHooksOnly",
  "allowManagedMcpServersOnly",
  "allowManagedPermissionRulesOnly",
  "allowMobileSimulatorToolsOutsideSandbox",
  "allowNestedModelAccessUnderForceLogin",
  "alwaysThinkingEnabled",
  "askUserQuestionTimeout",
  "appendPlugins",
  "attributionProject",
  "attributionProjectPolicy",
  "autoCompactEnabled",
  "autoConnectIde",
  "autoContinueAtUsageLimit",
  "autoInstallIdeExtension",
  "autoMemoryDirectory",
  "autoMemoryEnabled",
  "autoMode",
  "autoScrollEnabled",
  "availableModels",
  "availableModelsMatch",
  "awaySummaryEnabled",
  "awsAuthRefresh",
  "awsCredentialExport",
  "axScreenReader",
  "bashEditDiffEnabled",
  "bashOutputMaxChars",
  "blockedMarketplaces",
  "browserExternalPageTools",
  "channelsEnabled",
  "claudeInChromeDefaultEnabled",
  "claudeMd",
  "claudeMdExcludes",
  "companyAnnouncements",
  "copyFullResponse",
  "copyOnSelect",
  "crossSessionInbound",
  "customHeadersHelper",
  "defaultShell",
  "defaultToAgentsView",
  "deniedMcpServers",
  "deniedModels",
  "desktopMcpServersListScope",
  "desktopSessionCleanupPeriodDays",
  "dialogExpiry",
  "diffTool",
  "disableAgentView",
  "disableAllHooks",
  "disableArtifact",
  "disableAutoMode",
  "disableBrowserExternalNavigation",
  "disableBundledSkills",
  "disableClaudeAiConnectors",
  "disableCommandPluginSources",
  "disableDeepLinkRegistration",
  "disableDesktopLocalSessions",
  "disableDirectMcpSkills",
  "disabledMcpjsonServers",
  "disableMobileSimulatorTools",
  "disableRemoteControl",
  "disableRemotePreviewScripts",
  "disableSideloadFlags",
  "disableSkillShellExecution",
  "disableWindowsBashCommandSplit",
  "disableWorkflows",
  "emojiCompletionEnabled",
  "enableAllProjectMcpServers",
  "enableArtifact",
  "enabledMcpjsonServers",
  "enforceAnthropicSignIn",
  "enforceAvailableModels",
  "externalEditorContext",
  "extraKnownMarketplaces",
  "fallbackModel",
  "fastMode",
  "fastModePerSessionOptIn",
  "feedbackDrafts",
  "feedbackSurveyRate",
  "fileCheckpointingEnabled",
  "fileSuggestion",
  "footerLinksRegexes",
  "forceLoginGatewayUrl",
  "forceLoginMethod",
  "forceLoginOrgUUID",
  "forceRemoteSettingsRefresh",
  "gatewayInternalNetworks",
  "gcpAuthRefresh",
  "httpHookAllowedEnvVars",
  "idleCompaction",
  "includeCoAuthoredBy",
  "includeGitInstructions",
  "inferenceIdpOidc",
  "inputNeededNotifEnabled",
  "isolatePeerMachines",
  "keybindingFlavor",
  "language",
  "leftArrowOpensAgents",
  "managedMcpServers",
  "managedSourcesBehavior",
  "maxProseWidth",
  "minimumVersion",
  "modelOverrides",
  "modelPicker",
  "modelPricing",
  "otelHeadersHelper",
  "outputStyle",
  "parentSettingsBehavior",
  "permissionExplainerEnabled",
  "plansDirectory",
  "pluginConfigs",
  "pluginSuggestionMarketplaces",
  "pluginTrustMessage",
  "policyHelper",
  "precomputeCompactionEnabled",
  "prefersReducedMotion",
  "prependPlugins",
  "processWrapper",
  "promptCacheTtl",
  "promptSuggestionEnabled",
  "prStatusFooterEnabled",
  "prUrlTemplate",
  "remoteControlAtStartup",
  "requiredMaximumVersion",
  "requiredMinimumVersion",
  "respectGitignore",
  "respondToBashCommands",
  "sandbox",
  "showClearContextOnPlanAccept",
  "showNotificationPreviews",
  "showThinkingSummaries",
  "showTurnDuration",
  "skillListingBudgetFraction",
  "skillListingMaxDescChars",
  "skillOverrides",
  "skipAutoPermissionPrompt",
  "spellcheck",
  "spinnerTipsEnabled",
  "spinnerTipsOverride",
  "spinnerVerbs",
  "sshConfigs",
  "sshHostAllowlist",
  "sshHostCommands",
  "strictKnownMarketplaces",
  "strictPluginOnlyCustomization",
  "subagentPromptCacheTtl",
  "switchModelsOnFlag",
  "syncClaudeAiPlugins",
  "syncClaudeAiSkills",
  "syntaxHighlightingDisabled",
  "taskOutputMaxChars",
  "teammateDefaultModel",
  "terminalProgressBarEnabled",
  "terminalTitleFromRename",
  "timeFormat",
  "timeZone",
  "tui",
  "ultracode",
  "verbose",
  "viewMode",
  "vimInsertModeRemaps",
  "voice",
  "voiceEnabled",
  "wheelScrollAccelerationEnabled",
  "workflowKeywordTriggerEnabled",
  "workflowSizeGuideline",
  "worktree",
  "wslInheritsWindowsSettings",
];

// The index's sub-keys outside `permissions` that refuse with their parent (`attribution.commit` and `.pr` are read;
// `attribution.sessionUrl` is asserted below beside the two required keys).
const REFUSED_NESTED_KEYS = [
  "autoMode.classifyAllShell",
  "policyHelper.path",
  "policyHelper.refreshIntervalMs",
  "policyHelper.timeoutMs",
  "remote.defaultEnvironmentId",
  "sandbox.allowAppleEvents",
  "sandbox.allowNestedUserNamespaces",
  "sandbox.allowNewRepositories",
  "sandbox.allowUnsandboxedCommands",
  "sandbox.autoAllowBashIfSandboxed",
  "sandbox.bwrapPath",
  "sandbox.credentials",
  "sandbox.credentials.allowPlaintextInject",
  "sandbox.credentials.awsPairs",
  "sandbox.credentials.envVars",
  "sandbox.credentials.files",
  "sandbox.credentials.preset",
  "sandbox.credentials.sigv4",
  "sandbox.enabled",
  "sandbox.enableWeakerNestedSandbox",
  "sandbox.enableWeakerNetworkIsolation",
  "sandbox.excludedCommands",
  "sandbox.failIfUnavailable",
  "sandbox.filesystem",
  "sandbox.filesystem.allowManagedReadPathsOnly",
  "sandbox.filesystem.allowRead",
  "sandbox.filesystem.allowWrite",
  "sandbox.filesystem.ask",
  "sandbox.filesystem.denyRead",
  "sandbox.filesystem.denyWrite",
  "sandbox.filesystem.disabled",
  "sandbox.ignoreViolations",
  "sandbox.network",
  "sandbox.network.allowAllUnixSockets",
  "sandbox.network.allowedDomains",
  "sandbox.network.allowLocalBinding",
  "sandbox.network.allowMachLookup",
  "sandbox.network.allowManagedDomainsOnly",
  "sandbox.network.allowUnixSockets",
  "sandbox.network.deniedDomains",
  "sandbox.network.httpProxyPort",
  "sandbox.network.socksProxyPort",
  "sandbox.network.strictAllowlist",
  "sandbox.network.tlsTerminate",
  "sandbox.ripgrep",
  "sandbox.socatPath",
  "strictPluginOnlyCustomization.agents",
  "strictPluginOnlyCustomization.hooks",
  "strictPluginOnlyCustomization.mcp",
  "strictPluginOnlyCustomization.skills",
  "worktree.baseRef",
  "worktree.bgIsolation",
  "worktree.location",
  "worktree.sparsePaths",
  "worktree.symlinkDirectories",
];

// The index's keys under `permissions`: five read, four refused by name.
const READ_PERMISSION_KEYS = ["allow", "ask", "deny", "defaultMode", "additionalDirectories"];
const REFUSED_PERMISSION_KEYS = [
  "blockReadsOutsideWorkingDirectories",
  "blockWritesOutsideWorkingDirectories",
  "denyInsteadOfPrompting",
  "disableBypassPermissionsMode",
];

// The variables the request follows, the shell override through the shell slot's rule (launch/shell.test.ts).
const READ_VARIABLES = [
  "CLAUDE_CODE_EFFORT_LEVEL",
  "CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS",
  "CLAUDE_CODE_ENABLE_TODO_TOOLS",
  "CLAUDE_CODE_ENABLE_TASKS",
  "CLAUDE_CODE_SHELL",
];

// The variables a capture showed moving nothing in a user file: the base URL, the two key variables, the custom
// headers, and the binary's temp directory at any string (the two values each lists are examples), since the
// launcher's `--settings` pin outranks the three files; every other one at the words the reader keeps, each measured
// (the advisor switch is no row of the env-vars page), a word outside the list refusing by field.
const PASSED_VARIABLES: readonly (readonly [string, readonly string[]])[] = [
  ["ANTHROPIC_API_KEY", ["a-key", "another key"]],
  ["ANTHROPIC_AUTH_TOKEN", ["a-token", "another token"]],
  ["ANTHROPIC_BASE_URL", ["http://127.0.0.1:9", "https://proxy.example.com/v1"]],
  ["ANTHROPIC_CUSTOM_HEADERS", ["X-Probe: 1", "X-Probe: 1\nX-Other: two words"]],
  ["CLAUDE_CODE_TMPDIR", ["/tmp", "/var/tmp/example scratch"]],
  ["ANTHROPIC_DEFAULT_HAIKU_MODEL", ["claude-haiku-5-5", "claude-fable-5-1"]],
  ["ANTHROPIC_DEFAULT_SONNET_MODEL", ["claude-sonnet-5-5", "claude-fable-5-1"]],
  ["CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY", ["1", "0"]],
  ["CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", ["1"]],
  ["CLAUDE_CODE_ENABLE_EXPERIMENTAL_ADVISOR_TOOL", ["1"]],
  ["CLAUDE_CODE_EXPERIMENTAL_CODE_MODE", ["1"]],
  ["CLAUDE_CODE_IDE_SKIP_AUTO_INSTALL", ["1", "0"]],
  ["CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS", ["8", "16"]],
  ["CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH", ["1", "2"]],
  ["CLAUDE_CODE_NO_FLICKER", ["1", "0"]],
  ["DISABLE_ERROR_REPORTING", ["1", "0"]],
  ["DISABLE_FEEDBACK_COMMAND", ["1", "0"]],
  ["DISABLE_TELEMETRY", ["1", "0"]],
];

// The agent-teams switch at `1` added three properties to the Agent tool's schema, which no profile keeps.
const TEAMS_VARIABLE = "CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS";

// The env-vars page's other variables, every one refused by name until measured.
const REFUSED_VARIABLES = [
  "ANTHROPIC_AWS_API_KEY",
  "ANTHROPIC_AWS_BASE_URL",
  "ANTHROPIC_AWS_WORKSPACE_ID",
  "ANTHROPIC_BEDROCK_BASE_URL",
  "ANTHROPIC_BEDROCK_MANTLE_BASE_URL",
  "ANTHROPIC_BEDROCK_REGION_PREFIX",
  "ANTHROPIC_BEDROCK_SERVICE_TIER",
  "ANTHROPIC_BETAS",
  "ANTHROPIC_CONFIG_DIR",
  "ANTHROPIC_CUSTOM_MODEL_OPTION",
  "ANTHROPIC_CUSTOM_MODEL_OPTION_DESCRIPTION",
  "ANTHROPIC_CUSTOM_MODEL_OPTION_NAME",
  "ANTHROPIC_CUSTOM_MODEL_OPTION_SUPPORTED_CAPABILITIES",
  "ANTHROPIC_DEFAULT_FABLE_MODEL",
  "ANTHROPIC_DEFAULT_FABLE_MODEL_DESCRIPTION",
  "ANTHROPIC_DEFAULT_FABLE_MODEL_NAME",
  "ANTHROPIC_DEFAULT_FABLE_MODEL_SUPPORTED_CAPABILITIES",
  "ANTHROPIC_DEFAULT_HAIKU_MODEL_DESCRIPTION",
  "ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME",
  "ANTHROPIC_DEFAULT_HAIKU_MODEL_SUPPORTED_CAPABILITIES",
  "ANTHROPIC_DEFAULT_MODEL",
  "ANTHROPIC_DEFAULT_OPUS_MODEL",
  "ANTHROPIC_DEFAULT_OPUS_MODEL_DESCRIPTION",
  "ANTHROPIC_DEFAULT_OPUS_MODEL_NAME",
  "ANTHROPIC_DEFAULT_OPUS_MODEL_SUPPORTED_CAPABILITIES",
  "ANTHROPIC_DEFAULT_SONNET_MODEL_DESCRIPTION",
  "ANTHROPIC_DEFAULT_SONNET_MODEL_NAME",
  "ANTHROPIC_DEFAULT_SONNET_MODEL_SUPPORTED_CAPABILITIES",
  "ANTHROPIC_FEDERATION_RULE_ID",
  "ANTHROPIC_FOUNDRY_API_KEY",
  "ANTHROPIC_FOUNDRY_AUTH_TOKEN",
  "ANTHROPIC_FOUNDRY_BASE_URL",
  "ANTHROPIC_FOUNDRY_RESOURCE",
  "ANTHROPIC_GOOGLE_CLOUD_BASE_URL",
  "ANTHROPIC_GOOGLE_CLOUD_LOCATION",
  "ANTHROPIC_GOOGLE_CLOUD_PROJECT",
  "ANTHROPIC_GOOGLE_CLOUD_WORKSPACE_ID",
  "ANTHROPIC_MODEL",
  "ANTHROPIC_ORGANIZATION_ID",
  "ANTHROPIC_PROFILE",
  "ANTHROPIC_SMALL_FAST_MODEL",
  "ANTHROPIC_SMALL_FAST_MODEL_AWS_REGION",
  "ANTHROPIC_VERTEX_BASE_URL",
  "ANTHROPIC_VERTEX_PROJECT_ID",
  "ANTHROPIC_WORKSPACE_ID",
  "API_FORCE_IDLE_TIMEOUT",
  "API_TIMEOUT_MS",
  "AWS_BEARER_TOKEN_BEDROCK",
  "BASH_DEFAULT_TIMEOUT_MS",
  "BASH_MAX_OUTPUT_LENGTH",
  "BASH_MAX_TIMEOUT_MS",
  "BETA_TRACING_ENDPOINT",
  "CCR_FORCE_BUNDLE",
  "CLAUDECODE",
  "CLAUDE_AGENT_SDK_DISABLE_BUILTIN_AGENTS",
  "CLAUDE_AGENT_SDK_MCP_NO_PREFIX",
  "CLAUDE_ASYNC_AGENT_STALL_TIMEOUT_MS",
  "CLAUDE_AUTOCOMPACT_PCT_OVERRIDE",
  "CLAUDE_AUTO_BACKGROUND_TASKS",
  "CLAUDE_AX_ANNOUNCEMENT_HOLD_MS",
  "CLAUDE_AX_PREPARK_MS",
  "CLAUDE_AX_SCREEN_READER",
  "CLAUDE_AX_STARTUP_QUIET_MS",
  "CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR",
  "CLAUDE_BYTE_STREAM_IDLE_TIMEOUT_MS",
  "CLAUDE_CLIENT_PRESENCE_FILE",
  "CLAUDE_CODE_ACCESSIBILITY",
  "CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD",
  "CLAUDE_CODE_ALT_SCREEN_FULL_REPAINT",
  "CLAUDE_CODE_ALWAYS_ENABLE_EFFORT",
  "CLAUDE_CODE_API_KEY_HELPER_TTL_MS",
  "CLAUDE_CODE_ARTIFACT_AUTO_OPEN",
  "CLAUDE_CODE_ARTIFACT_COMMENTS",
  "CLAUDE_CODE_ARTIFACT_COMMENTS_AUTOREACT",
  "CLAUDE_CODE_ARTIFACT_PUBLISH_EDITS",
  "CLAUDE_CODE_ATTRIBUTION_HEADER",
  "CLAUDE_CODE_ATTRIBUTION_PROJECT",
  "CLAUDE_CODE_AUTO_BACKGROUND_TIMEOUT_MS",
  "CLAUDE_CODE_AUTO_BACKGROUND_WORKER_CHECKIN_SECONDS",
  "CLAUDE_CODE_AUTO_COMPACT_WINDOW",
  "CLAUDE_CODE_AUTO_CONNECT_IDE",
  "CLAUDE_CODE_AUTO_MODE_MODEL",
  "CLAUDE_CODE_AUTO_MODE_SERVER",
  "CLAUDE_CODE_AUTOMOUNT_ROOTS",
  "CLAUDE_CODE_AWS_CHAIN_RESOLVE_TIMEOUT_MS",
  "CLAUDE_CODE_BASH_EDIT_DIFF",
  "CLAUDE_CODE_BG_TASKS_REPORT_RUNNING",
  "CLAUDE_CODE_BRIDGE_SESSION_ID",
  "CLAUDE_CODE_BS_AS_CTRL_BACKSPACE",
  "CLAUDE_CODE_CERT_STORE",
  "CLAUDE_CODE_CHILD_SESSION",
  "CLAUDE_CODE_CLIENT_CERT",
  "CLAUDE_CODE_CLIENT_KEY",
  "CLAUDE_CODE_CLIENT_KEY_PASSPHRASE",
  "CLAUDE_CODE_CONFIG_LOCK_WAIT_MS",
  "CLAUDE_CODE_CONNECT_TIMEOUT_MS",
  "CLAUDE_CODE_CUSTOM_HEADERS_HELPER_TTL_MS",
  "CLAUDE_CODE_DEBUG_LOGS_DIR",
  "CLAUDE_CODE_DEBUG_LOG_LEVEL",
  "CLAUDE_CODE_DIM_BEHIND_DIALOGS",
  "CLAUDE_CODE_DISABLE_1M_CONTEXT",
  "CLAUDE_CODE_DISABLE_ADAPTIVE_THINKING",
  "CLAUDE_CODE_DISABLE_ADVISOR_TOOL",
  "CLAUDE_CODE_DISABLE_AGENT_PROGRESS_SUMMARIES",
  "CLAUDE_CODE_DISABLE_AGENT_VIEW",
  "CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN",
  "CLAUDE_CODE_DISABLE_ARTIFACT",
  "CLAUDE_CODE_DISABLE_ATTACHMENTS",
  "CLAUDE_CODE_DISABLE_AUTH_REFRESH_LOCK",
  "CLAUDE_CODE_DISABLE_AUTO_MEMORY",
  "CLAUDE_CODE_DISABLE_BACKGROUND_TASKS",
  "CLAUDE_CODE_DISABLE_BEDROCK_CONTENT_TYPE_DEFAULT",
  "CLAUDE_CODE_DISABLE_BEDROCK_CONTENT_TYPE_GUARD",
  "CLAUDE_CODE_DISABLE_BG_EXIT_HANDOFF",
  "CLAUDE_CODE_DISABLE_BG_SHELL_PRESSURE_REAP",
  "CLAUDE_CODE_DISABLE_BG_STABLE_PATH",
  "CLAUDE_CODE_DISABLE_BUNDLED_SKILLS",
  "CLAUDE_CODE_DISABLE_CFC_PROMPT",
  "CLAUDE_CODE_DISABLE_CLAUDE_MDS",
  "CLAUDE_CODE_DISABLE_CRON",
  "CLAUDE_CODE_DISABLE_DANGEROUS_RM_TIMEOUT",
  "CLAUDE_CODE_DISABLE_DEFERRED_TOOL_RESUME",
  "CLAUDE_CODE_DISABLE_EARLY_KEY_GUARD",
  "CLAUDE_CODE_DISABLE_EXPLORE_PLAN_AGENTS",
  "CLAUDE_CODE_DISABLE_FAST_MODE",
  "CLAUDE_CODE_DISABLE_FEATURE_FLAGS",
  "CLAUDE_CODE_DISABLE_FILE_CHECKPOINTING",
  "CLAUDE_CODE_DISABLE_FILE_MENTIONS",
  "CLAUDE_CODE_DISABLE_GIT_INSTRUCTIONS",
  "CLAUDE_CODE_DISABLE_INLINE_SHELL_RM_PROMPT",
  "CLAUDE_CODE_DISABLE_IN_PROCESS_SHELL_READS",
  "CLAUDE_CODE_DISABLE_LEGACY_MODEL_REMAP",
  "CLAUDE_CODE_DISABLE_LOOPED_CROSS_CERT_DROP",
  "CLAUDE_CODE_DISABLE_MCP_TASK_BACKGROUND",
  "CLAUDE_CODE_DISABLE_MODEL_ACCESS_FALLBACK",
  "CLAUDE_CODE_DISABLE_MOUNTED_DRIVE_RM_PROMPT",
  "CLAUDE_CODE_DISABLE_MOUSE",
  "CLAUDE_CODE_DISABLE_MOUSE_CLICKS",
  "CLAUDE_CODE_DISABLE_MTLS_RELOAD_ON_STALE_CONNECTION",
  "CLAUDE_CODE_DISABLE_NESTED_SESSION_ID",
  "CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK",
  "CLAUDE_CODE_DISABLE_NOTIFICATION_PRESENCE_CHECK",
  "CLAUDE_CODE_DISABLE_OFFICIAL_MARKETPLACE_AUTOINSTALL",
  "CLAUDE_CODE_DISABLE_PERMISSION_PROMPT_NOTIFY_HOOKS",
  "CLAUDE_CODE_DISABLE_POLICY_SKILLS",
  "CLAUDE_CODE_DISABLE_POWERSHELL_CMD_RM_DENY",
  "CLAUDE_CODE_DISABLE_PROXY_SCHEME_REPAIR",
  "CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK",
  "CLAUDE_CODE_DISABLE_REPLAYED_THINKING_PROBE",
  "CLAUDE_CODE_DISABLE_RESPONSE_COMPRESSION",
  "CLAUDE_CODE_DISABLE_SHELL_HEAD_START",
  "CLAUDE_CODE_DISABLE_SHIP",
  "CLAUDE_CODE_DISABLE_STREAM_DAMAGE_CHECK",
  "CLAUDE_CODE_DISABLE_STRUCTURED_OUTPUTS",
  "CLAUDE_CODE_DISABLE_SUBSTITUTION_RM_PROMPT",
  "CLAUDE_CODE_DISABLE_TERMINAL_TITLE",
  "CLAUDE_CODE_DISABLE_THINKING",
  "CLAUDE_CODE_DISABLE_ULTRAREVIEW_TRUST_CHECK",
  "CLAUDE_CODE_DISABLE_ULTRATHINK",
  "CLAUDE_CODE_DISABLE_UNCHECKED_ACTIONS_ERROR",
  "CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT",
  "CLAUDE_CODE_DISABLE_VIRTUAL_SCROLL",
  "CLAUDE_CODE_DISABLE_WEB_FETCH",
  "CLAUDE_CODE_DISABLE_WINDOWS_SHELL_LAUNCHER",
  "CLAUDE_CODE_DISABLE_WORKFLOWS",
  "CLAUDE_CODE_DROP_UNAVAILABLE_DEFERRED_TOOL",
  "CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS",
  "CLAUDE_CODE_EMIT_STARTUP_TIMING",
  "CLAUDE_CODE_ENABLE_AUTO_MODE",
  "CLAUDE_CODE_ENABLE_AWAY_SUMMARY",
  "CLAUDE_CODE_ENABLE_BACKGROUND_PLUGIN_REFRESH",
  "CLAUDE_CODE_ENABLE_CFC",
  "CLAUDE_CODE_ENABLE_DEPRECATED_ADVISOR",
  "CLAUDE_CODE_ENABLE_FEEDBACK_SURVEY_FOR_OTEL",
  "CLAUDE_CODE_ENABLE_FINE_GRAINED_TOOL_STREAMING",
  "CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY",
  "CLAUDE_CODE_ENABLE_OPUS_4_7_FAST_MODE",
  "CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION",
  "CLAUDE_CODE_ENABLE_SHARE_BUNDLE",
  "CLAUDE_CODE_ENABLE_TELEMETRY",
  "CLAUDE_CODE_EVEN_MORE_DANGEROUSLY_SKIP_PERMISSIONS",
  "CLAUDE_CODE_EXIT_AFTER_STOP_DELAY",
  "CLAUDE_CODE_EXPERIMENTAL_MCP_EVENTS",
  "CLAUDE_CODE_EXTRA_BODY",
  "CLAUDE_CODE_FILE_READ_MAX_OUTPUT_TOKENS",
  "CLAUDE_CODE_FORCE_SESSION_PERSISTENCE",
  "CLAUDE_CODE_FORCE_STRIKETHROUGH",
  "CLAUDE_CODE_FORCE_SYNC_OUTPUT",
  "CLAUDE_CODE_FORCE_TERMINAL_IMAGES",
  "CLAUDE_CODE_FORK_SUBAGENT",
  "CLAUDE_CODE_FORWARD_SUBAGENT_TEXT",
  "CLAUDE_CODE_FULL_SIGN_IN_LINK",
  "CLAUDE_CODE_GATEWAY_HINT_HEADERS",
  "CLAUDE_CODE_GATEWAY_MODEL_DISCOVERY_TIMEOUT_MS",
  "CLAUDE_CODE_GIT_BASH_PATH",
  "CLAUDE_CODE_GLOB_HIDDEN",
  "CLAUDE_CODE_GLOB_NO_IGNORE",
  "CLAUDE_CODE_GLOB_TIMEOUT_SECONDS",
  "CLAUDE_CODE_GOAL_CHECKIN_MINUTES",
  "CLAUDE_CODE_GOOGLE_CREDENTIAL_HOSTS",
  "CLAUDE_CODE_GZIP_REQUEST_BODIES",
  "CLAUDE_CODE_HIDE_CWD",
  "CLAUDE_CODE_IDE_HOST_OVERRIDE",
  "CLAUDE_CODE_IDE_SKIP_VALID_CHECK",
  "CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS",
  "CLAUDE_CODE_IMAGE_THUMBNAILS",
  "CLAUDE_CODE_LOOP_KEEPALIVE",
  "CLAUDE_CODE_MAX_CONTEXT_TOKENS",
  "CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH",
  "CLAUDE_CODE_MAX_OUTPUT_TOKENS",
  "CLAUDE_CODE_MAX_RETRIES",
  "CLAUDE_CODE_MAX_SUBAGENTS_PER_SESSION",
  "CLAUDE_CODE_MAX_TOOL_USE_CONCURRENCY",
  "CLAUDE_CODE_MAX_TURNS",
  "CLAUDE_CODE_MAX_WEB_SEARCHES_PER_SESSION",
  "CLAUDE_CODE_MCP_ALLOWLIST_ENV",
  "CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS",
  "CLAUDE_CODE_MCP_STARTUP_WAIT_MS",
  "CLAUDE_CODE_MCP_TOOL_DISCOVERY",
  "CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT",
  "CLAUDE_CODE_MESSAGING_SOCKET",
  "CLAUDE_CODE_MESSAGING_TOKEN",
  "CLAUDE_CODE_NATIVE_CURSOR",
  "CLAUDE_CODE_NEW_INIT",
  "CLAUDE_CODE_NEW_PAINTER",
  "CLAUDE_CODE_NEW_RENDERER",
  "CLAUDE_CODE_NEW_VIRTUAL_LIST",
  "CLAUDE_CODE_NONBLOCKING_STDOUT",
  "CLAUDE_CODE_NONSTREAMING_TIMEOUT_RETRIES",
  "CLAUDE_CODE_OAUTH_REFRESH_TOKEN",
  "CLAUDE_CODE_OAUTH_SCOPES",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "CLAUDE_CODE_OPUS_4_6_FAST_MODE_OVERRIDE",
  "CLAUDE_CODE_OTEL_CONTENT_MAX_LENGTH",
  "CLAUDE_CODE_OTEL_DIAG_STDERR",
  "CLAUDE_CODE_OTEL_FLUSH_TIMEOUT_MS",
  "CLAUDE_CODE_OTEL_HEADERS_HELPER_DEBOUNCE_MS",
  "CLAUDE_CODE_OTEL_SHUTDOWN_TIMEOUT_MS",
  "CLAUDE_CODE_OVERLOADED_RETRY_BASE_DELAY_MS",
  "CLAUDE_CODE_OVERLOADED_RETRY_MAX_DELAY_MS",
  "CLAUDE_CODE_PACKAGE_MANAGER_AUTO_UPDATE",
  "CLAUDE_CODE_PERFORCE_MODE",
  "CLAUDE_CODE_PLUGIN_CACHE_DIR",
  "CLAUDE_CODE_PLUGIN_DIRS",
  "CLAUDE_CODE_PLUGIN_DIR_WATCH",
  "CLAUDE_CODE_PLUGIN_GIT_TIMEOUT_MS",
  "CLAUDE_CODE_PLUGIN_KEEP_MARKETPLACE_ON_FAILURE",
  "CLAUDE_CODE_PLUGIN_PREFER_HTTPS",
  "CLAUDE_CODE_PLUGIN_SEED_DIR",
  "CLAUDE_CODE_POWERSHELL_RESPECT_EXECUTION_POLICY",
  "CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS",
  "CLAUDE_CODE_PROCESS_WRAPPER",
  "CLAUDE_CODE_PROJECT_DIR_NAME",
  "CLAUDE_CODE_PROMPT_CACHE_TTL",
  "CLAUDE_CODE_PROPAGATE_TRACEPARENT",
  "CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST",
  "CLAUDE_CODE_PROXY_RESOLVES_HOSTS",
  "CLAUDE_CODE_REMOTE",
  "CLAUDE_CODE_REMOTE_SESSION_ID",
  "CLAUDE_CODE_RESTORE_CONFIG_FROM_BACKUP",
  "CLAUDE_CODE_RESTRICTED",
  "CLAUDE_CODE_RESUME_HINT_COMMAND",
  "CLAUDE_CODE_RESUME_INTERRUPTED_TURN",
  "CLAUDE_CODE_RESUME_INTERRUPTED_TURN_MAX_AGE_MS",
  "CLAUDE_CODE_RESUME_PROMPT",
  "CLAUDE_CODE_RESUME_SHOWS_CUT_OFF_CALLS",
  "CLAUDE_CODE_RETRY_WATCHDOG",
  "CLAUDE_CODE_RETRY_WATCHDOG_MAX_WAIT_MS",
  "CLAUDE_CODE_RETRY_WATCHDOG_USAGE_LIMIT_RECHECK_MS",
  "CLAUDE_CODE_SAFE_MODE",
  "CLAUDE_CODE_SCRIPT_CAPS",
  "CLAUDE_CODE_SCROLL_SPEED",
  "CLAUDE_CODE_SEND_FEEDBACK",
  "CLAUDE_CODE_SESSIONEND_HOOKS_TIMEOUT_MS",
  "CLAUDE_CODE_SESSION_ID",
  "CLAUDE_CODE_SHELL_PREFIX",
  "CLAUDE_CODE_SHOW_HIDDEN_CHARACTERS",
  "CLAUDE_CODE_SIMPLE",
  "CLAUDE_CODE_SIMPLE_SYSTEM_PROMPT",
  "CLAUDE_CODE_SKIP_ANTHROPIC_AWS_AUTH",
  "CLAUDE_CODE_SKIP_ANTHROPIC_GOOGLE_CLOUD_AUTH",
  "CLAUDE_CODE_SKIP_AWS_CRED_CACHE",
  "CLAUDE_CODE_SKIP_BEDROCK_AUTH",
  "CLAUDE_CODE_SKIP_FAST_MODE_NETWORK_ERRORS",
  "CLAUDE_CODE_SKIP_FAST_MODE_ORG_CHECK",
  "CLAUDE_CODE_SKIP_FOUNDRY_AUTH",
  "CLAUDE_CODE_SKIP_MANTLE_AUTH",
  "CLAUDE_CODE_SKIP_MODEL_ACCESS_MEMORY",
  "CLAUDE_CODE_SKIP_PROMPT_HISTORY",
  "CLAUDE_CODE_SKIP_VERTEX_AUTH",
  "CLAUDE_CODE_STARTUP_FAILURE_RESULTS",
  "CLAUDE_CODE_STOP_HOOK_BLOCK_CAP",
  "CLAUDE_CODE_STRICT_INLINE_SHELL_RM_PROMPT",
  "CLAUDE_CODE_SUBAGENT_EFFORT",
  "CLAUDE_CODE_SUBAGENT_HISTORY",
  "CLAUDE_CODE_SUBAGENT_MODEL",
  "CLAUDE_CODE_SUBAGENT_MODEL_FORCE",
  "CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL",
  "CLAUDE_CODE_SUBPROCESS_ENV_SCRUB",
  "CLAUDE_CODE_SYNC_PLUGIN_INSTALL",
  "CLAUDE_CODE_SYNC_PLUGIN_INSTALL_TIMEOUT_MS",
  "CLAUDE_CODE_SYNC_SKILLS",
  "CLAUDE_CODE_SYNC_SKILLS_INSTALL_TIMEOUT_MS",
  "CLAUDE_CODE_SYNC_SKILLS_WAIT_TIMEOUT_MS",
  "CLAUDE_CODE_SYNTAX_HIGHLIGHT",
  "CLAUDE_CODE_TASK_LIST_ID",
  "CLAUDE_CODE_TMUX_TRUECOLOR",
  "CLAUDE_CODE_TOOL_MEMORY_CGROUP_EXCLUDE",
  "CLAUDE_CODE_TOOL_MEMORY_LIMIT",
  "CLAUDE_CODE_TRANSCRIPT_LOCAL_GC",
  "CLAUDE_CODE_USER_DIALOG_TIMEOUT_MS",
  "CLAUDE_CODE_USE_ANTHROPIC_AWS",
  "CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD",
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_FOUNDRY",
  "CLAUDE_CODE_USE_MANTLE",
  "CLAUDE_CODE_USE_POWERSHELL_TOOL",
  "CLAUDE_CODE_USE_VERTEX",
  "CLAUDE_CODE_WARN_DISK_FREE_GIB",
  "CLAUDE_CODE_WARN_MEMORY_FREE_GIB",
  "CLAUDE_CODE_WEBFETCH_CACHE_TTL_MS",
  "CLAUDE_CODE_WEBFETCH_DEADLINE_MS",
  "CLAUDE_CODE_WEBFETCH_SILENCE_MS",
  "CLAUDE_CODE_WEB_SEARCH_MODEL",
  "CLAUDE_CODE_WEB_SEARCH_REFILLS_PER_HOUR",
  "CLAUDE_CODE_WORKER_CHECKIN_SCHEDULE",
  "CLAUDE_CODE_WORKFLOW_MAX_CONCURRENT_AGENTS",
  "CLAUDE_CODE_WORKFLOW_PREFIX_STAGGER_MS",
  "CLAUDE_CODE_YOU_SHOULD_KNOW_DEBUG",
  "CLAUDE_CONFIG_DIR",
  "CLAUDE_EFFORT",
  "CLAUDE_ENABLE_BYTE_WATCHDOG",
  "CLAUDE_ENABLE_BYTE_WATCHDOG_BEDROCK",
  "CLAUDE_ENABLE_STREAM_WATCHDOG",
  "CLAUDE_ENV_FILE",
  "CLAUDE_GATEWAY_KEY_EXCHANGES",
  "CLAUDE_JOB_DIR",
  "CLAUDE_PID",
  "CLAUDE_REMOTE_CONTROL_SESSION_NAME_PREFIX",
  "CLAUDE_STREAM_FIRST_BYTE_TIMEOUT_MS",
  "CLAUDE_STREAM_IDLE_TIMEOUT_MS",
  "CLAUDE_SUBAGENT_BG_SHELL_MAX_MS",
  "DEBUG",
  "DISABLE_AUTOUPDATER",
  "DISABLE_AUTO_COMPACT",
  "DISABLE_COMPACT",
  "DISABLE_COST_WARNINGS",
  "DISABLE_DOCTOR_COMMAND",
  "DISABLE_EXTRA_USAGE_COMMAND",
  "DISABLE_GROWTHBOOK",
  "DISABLE_INSTALLATION_CHECKS",
  "DISABLE_INSTALL_GITHUB_APP_COMMAND",
  "DISABLE_INTERLEAVED_THINKING",
  "DISABLE_LOGIN_COMMAND",
  "DISABLE_LOGOUT_COMMAND",
  "DISABLE_PROMPT_CACHING",
  "DISABLE_PROMPT_CACHING_FABLE",
  "DISABLE_PROMPT_CACHING_HAIKU",
  "DISABLE_PROMPT_CACHING_OPUS",
  "DISABLE_PROMPT_CACHING_SONNET",
  "DISABLE_UPDATES",
  "DISABLE_UPGRADE_COMMAND",
  "DO_NOT_TRACK",
  "ENABLE_BETA_TRACING_DETAILED",
  "ENABLE_CLAUDEAI_MCP_SERVERS",
  "ENABLE_PROMPT_CACHING_1H",
  "ENABLE_PROMPT_CACHING_1H_BEDROCK",
  "ENABLE_TOOL_SEARCH",
  "FORCE_AUTOUPDATE_PLUGINS",
  "FORCE_HYPERLINK",
  "FORCE_PROMPT_CACHING_5M",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "IS_DEMO",
  "MAX_MCP_OUTPUT_TOKENS",
  "MAX_STRUCTURED_OUTPUT_RETRIES",
  "MAX_THINKING_TOKENS",
  "MCP_CLIENT_SECRET",
  "MCP_CONNECTION_NONBLOCKING",
  "MCP_CONNECT_TIMEOUT_MS",
  "MCP_DISCOVERY_CACHE",
  "MCP_DISCOVERY_CACHE_MAX_STALE_S",
  "MCP_DISCOVERY_CACHE_STRIKES",
  "MCP_DISCOVERY_CACHE_TTL_S",
  "MCP_OAUTH_CALLBACK_PORT",
  "MCP_PROTOCOL_NEGOTIATION",
  "MCP_REMOTE_SERVER_CONNECTION_BATCH_SIZE",
  "MCP_SDK_GENERATION",
  "MCP_SERVER_CONNECTION_BATCH_SIZE",
  "MCP_TIMEOUT",
  "MCP_TOOL_TIMEOUT",
  "NO_PROXY",
  "OTEL_ATTRIBUTE_VALUE_LENGTH_LIMIT",
  "OTEL_LOG_ASSISTANT_RESPONSES",
  "OTEL_LOG_MANAGED_SETTINGS",
  "OTEL_LOG_RAW_API_BODIES",
  "OTEL_LOG_TOOL_CONTENT",
  "OTEL_LOG_TOOL_DETAILS",
  "OTEL_LOG_USER_PROMPTS",
  "OTEL_METRICS_INCLUDE_ACCOUNT_UUID",
  "OTEL_METRICS_INCLUDE_ENTRYPOINT",
  "OTEL_METRICS_INCLUDE_REPOSITORY",
  "OTEL_METRICS_INCLUDE_RESOURCE_ATTRIBUTES",
  "OTEL_METRICS_INCLUDE_SESSION_ID",
  "OTEL_METRICS_INCLUDE_VERSION",
  "OTEL_RESOURCE_INCLUDE_HOST",
  "SLASH_COMMAND_TOOL_CHAR_BUDGET",
  "TASK_MAX_OUTPUT_LENGTH",
  "USE_BUILTIN_RIPGREP",
  "VERTEX_REGION_CLAUDE_3_5_HAIKU",
  "VERTEX_REGION_CLAUDE_3_5_SONNET",
  "VERTEX_REGION_CLAUDE_3_7_SONNET",
  "VERTEX_REGION_CLAUDE_4_0_OPUS",
  "VERTEX_REGION_CLAUDE_4_0_SONNET",
  "VERTEX_REGION_CLAUDE_4_1_OPUS",
  "VERTEX_REGION_CLAUDE_4_5_OPUS",
  "VERTEX_REGION_CLAUDE_4_5_SONNET",
  "VERTEX_REGION_CLAUDE_4_6_OPUS",
  "VERTEX_REGION_CLAUDE_4_6_SONNET",
  "VERTEX_REGION_CLAUDE_4_7_OPUS",
  "VERTEX_REGION_CLAUDE_4_8_OPUS",
  "VERTEX_REGION_CLAUDE_5_5_OPUS",
  "VERTEX_REGION_CLAUDE_5_5_SONNET",
  "VERTEX_REGION_CLAUDE_5_6_OPUS",
  "VERTEX_REGION_CLAUDE_5_6_SONNET",
  "VERTEX_REGION_CLAUDE_5_OPUS",
  "VERTEX_REGION_CLAUDE_5_SONNET",
  "VERTEX_REGION_CLAUDE_FABLE_5",
  "VERTEX_REGION_CLAUDE_FABLE_5_1",
  "VERTEX_REGION_CLAUDE_FABLE_5_2",
  "VERTEX_REGION_CLAUDE_HAIKU_4_5",
  "VERTEX_REGION_CLAUDE_HAIKU_5_5",
];

test("every top-level key the index names is read or refused by name as the census says: a read key leaves no effect at every value measured, one naming a run comes back as its external run, an unknown key refuses by name", async () => {
  await withScratch((scratch) => {
    const { placement, files, set } = settingsPlacement(scratch);
    for (const [key, values] of READ_KEYS) {
      for (const value of values) {
        set(files.user, { [key]: value });
        expect(
          requestSettings(viewOf(placement), placement).unrenderable,
          `${key} ${JSON.stringify(value)}`,
        ).toEqual([]);
      }
    }
    for (const [key, value, name, effect] of EXTERNAL_RUN_KEYS) {
      set(files.user, { [key]: value });
      const settings = requestSettings(viewOf(placement), placement);
      expect(settings.unrenderable, key).toEqual([]);
      expect(settings.externalRuns, key).toEqual([
        {
          kind: "hook",
          file: files.user,
          key: name,
          effect: expect.stringMatching(effect),
          row: "settings-files",
        },
      ]);
    }
    for (const key of REFUSED_KEYS) {
      set(files.user, { [key]: key === "sandbox" ? {} : "x" });
      expect(() => requestSettings(viewOf(placement), placement), key).toThrow(
        `${files.user} sets ${key}`,
      );
    }
    set(files.user, { aKeyThePagesDoNotName: 1 });
    expect(() => requestSettings(viewOf(placement), placement)).toThrow(
      `${files.user} sets aKeyThePagesDoNotName, which is outside the measured settings`,
    );
  });
});

test("every sub-key the settings index names refuses with its parent or is read or refused under permissions as the census says; a value or sub-key outside the measured set refuses", async () => {
  await withScratch((scratch) => {
    const { placement, files, set } = settingsPlacement(scratch);
    for (const path of REFUSED_NESTED_KEYS) {
      const [parent, ...rest] = path.split(".");
      const value = rest.reduceRight<JsonValue>((inner, key) => ({ [key]: inner }), true);
      set(files.user, { [String(parent)]: value });
      expect(() => requestSettings(viewOf(placement), placement), path).toThrow(
        `${files.user} sets ${parent}`,
      );
    }
    for (const key of READ_PERMISSION_KEYS) {
      set(files.user, { permissions: { [key]: key === "defaultMode" ? "acceptEdits" : [] } });
      expect(() => requestSettings(viewOf(placement), placement), key).not.toThrow();
    }
    for (const key of REFUSED_PERMISSION_KEYS) {
      set(files.user, { permissions: { [key]: [] } });
      expect(() => requestSettings(viewOf(placement), placement), key).toThrow(
        `${files.user} sets permissions.${key}`,
      );
    }
    set(files.user, { permissions: { defaultMode: "plan" } });
    expect(() => requestSettings(viewOf(placement), placement)).toThrow(
      'permissions.defaultMode: must be one of ["acceptEdits","bypassPermissions"], a value outside the measured settings',
    );
    set(files.user, { modelSettings: { "claude-fable-5-1": { maxEffortLevel: "low" } } });
    expect(() => requestSettings(viewOf(placement), placement)).toThrow(
      /modelSettings.*maxEffortLevel/,
    );
    set(files.user, { modelSettings: { "claude-fable-5-1": { effortLevel: "max" } } });
    expect(() => requestSettings(viewOf(placement), placement)).toThrow(
      'modelSettings["claude-fable-5-1"].effortLevel: must be one of',
    );
    set(files.user, { effortLevel: "max" });
    expect(() => requestSettings(viewOf(placement), placement)).toThrow(
      "effortLevel: must be one of",
    );
    set(files.user, { hooks: { SessionStart: [{ matcher: "resume", hooks: [] }] } });
    expect(() => requestSettings(viewOf(placement), placement)).toThrow(
      `${files.user} sets hooks.SessionStart[0].matcher`,
    );
    set(files.user, { hooks: { PreToolUse: [] } });
    expect(() => requestSettings(viewOf(placement), placement)).toThrow(
      `${files.user} sets hooks.PreToolUse`,
    );
    set(files.user, { attribution: { commit: "", pr: "", sessionUrl: false } });
    expect(() => requestSettings(viewOf(placement), placement)).toThrow(
      `${files.user} sets attribution.sessionUrl`,
    );
  });
});

// The launcher pins these through `--settings`, above the user, project, and local files, so a file's value never
// reaches the run and the reader passes it at any string; a variable pinned here and refused there would refuse a
// session the fenced run accepts, as CLAUDE_CODE_TMPDIR once did.
test("every variable the launcher pins at any string is accepted by the reader at any string, so a newly pinned one cannot drift into the refused census", async () => {
  await withScratch((scratch) => {
    const { placement, files, set } = settingsPlacement(scratch);
    for (const name of PINNED_AT_ANY_STRING) {
      set(files.user, { env: { [name]: "any string the file names" } });
      expect(requestSettings(viewOf(placement), placement).unrenderable, name).toEqual([]);
    }
    expect([...PINNED_AT_ANY_STRING].sort()).toEqual(
      PASSED_VARIABLES.map(([name]) => name)
        .filter((name) =>
          PINNED_AT_ANY_STRING.includes(name as (typeof PINNED_AT_ANY_STRING)[number]),
        )
        .sort(),
    );
  });
});

test("every documented variable is read or refused by name as the census says; a passed one is quiet at its words and refuses at another; the teams switch comes back as an entry; an unknown one under a prefix refuses, outside it rides along", async () => {
  await withScratch((scratch) => {
    const { placement, files, set } = settingsPlacement(scratch);
    // Each at a measured word: the effort variable a level, the tasks switch off, the other two on.
    const measured: Readonly<Record<string, string>> = {
      CLAUDE_CODE_EFFORT_LEVEL: "low",
      CLAUDE_CODE_ENABLE_TASKS: "0",
    };
    for (const name of READ_VARIABLES) {
      set(files.user, { env: { [name]: measured[name] ?? "1" } });
      expect(() => requestSettings(viewOf(placement), placement), name).not.toThrow();
    }
    for (const [name, words] of PASSED_VARIABLES) {
      for (const word of words) {
        set(files.user, { env: { [name]: word } });
        expect(
          requestSettings(viewOf(placement), placement).unrenderable,
          `${name}=${word}`,
        ).toEqual([]);
      }
    }
    set(files.user, { env: { [TEAMS_VARIABLE]: "1" } });
    expect(requestSettings(viewOf(placement), placement).unrenderable).toEqual([
      {
        name: TEAMS_VARIABLE,
        value: "1",
        file: files.user,
        effect: expect.stringMatching(/Agent tool's schema/),
      },
    ]);
    for (const name of [...REFUSED_VARIABLES, "CLAUDE_CODE_A_VARIABLE_THE_PAGE_DOES_NOT_NAME"]) {
      set(files.user, { env: { [name]: "1" } });
      expect(() => requestSettings(viewOf(placement), placement), name).toThrow(
        `${files.user} sets env.${name}`,
      );
    }
    for (const [name, word] of [
      ["CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS", "yes"],
      ["CLAUDE_CODE_ENABLE_TODO_TOOLS", "true"],
      ["CLAUDE_CODE_ENABLE_TASKS", "false"],
      [TEAMS_VARIABLE, "true"],
      ["CLAUDE_CODE_EXPERIMENTAL_CODE_MODE", "0"],
      ["DISABLE_TELEMETRY", "true"],
      ["CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS", "2"],
      ["CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH", "0"],
    ] as const) {
      set(files.user, { env: { [name]: word } });
      expect(() => requestSettings(viewOf(placement), placement), name).toThrow(
        `env.${name}: must be one of`,
      );
    }
    set(files.user, { env: { FOO: "1", MY_APP_URL: "https://example.com" } });
    expect(requestSettings(viewOf(placement), placement)).toEqual({
      environment: { FOO: "1", MY_APP_URL: "https://example.com" },
      effort: undefined,
      cap: undefined,
      todoTools: undefined,
      tasksOff: undefined,
      denied: { rules: [], names: new Set(), mcp: [] },
      attribution: undefined,
      workflowsOff: undefined,
      unrenderable: [],
      externalRuns: [],
      mcpServers: { file: files.config, names: new Map() },
      deviceId: "",
      directories: [],
    });
  });
});

// A harness home inside the claimed workspace: the fence shows the laid tree at the claim whole and lays the home
// apart, so an additional directory spelled under that home is the tree's there, not the host home's; one the
// tree lacks is listed by nothing inside, and the derive lists nothing for it either.
test("an additional directory under a harness home nested in the workspace is read from the laid tree, not the host home", async () => {
  await withScratch((scratch) => {
    const workspace = join(scratch, "work");
    const home = join(workspace, ".cfg");
    const tree = join(scratch, "tree");
    const placement = { home, userHome: scratch, workspace, tree };
    const docs = join(home, "docs");
    mkdirSync(docs, { recursive: true });
    mkdirSync(tree, { recursive: true });
    writeFileSync(
      join(home, "settings.json"),
      JSON.stringify({ permissions: { additionalDirectories: [docs] } }),
    );

    expect(requestSettings(viewOf(placement), placement).directories).toEqual([]);

    mkdirSync(join(tree, ".cfg", "docs"), { recursive: true });
    expect(requestSettings(viewOf(placement), placement).directories).toEqual([docs]);

    // A link into the workspace whose place neither tree holds dangles inside, and is refused by name as a
    // dangling link is, never dropped in silence.
    const gone = join(scratch, "gone-link");
    symlinkSync(join(workspace, "gone"), gone);
    writeFileSync(
      join(home, "settings.json"),
      JSON.stringify({ permissions: { additionalDirectories: [gone] } }),
    );
    expect(() => requestSettings(viewOf(placement), placement)).toThrow("a dangling link");

    // A child missing after a link's target that both trees hold is a missing path, as the kernel has it: listed by
    // nothing, refused by nothing.
    const docsLink = join(scratch, "docs-link");
    symlinkSync(join(workspace, ".cfg", "docs"), docsLink);
    const listed = (entries: string[]): readonly string[] => {
      writeFileSync(
        join(home, "settings.json"),
        JSON.stringify({ permissions: { additionalDirectories: entries } }),
      );

      return requestSettings(viewOf(placement), placement).directories;
    };
    expect(listed([join(docsLink, "missing")])).toEqual([]);

    // A link reaching the tree through another link, its own target missing there, dangles, where the same missing
    // name on the entry's own path is a missing path; made in the tree, both are listed.
    const outer = join(scratch, "outer");
    symlinkSync(join(docsLink, "gone"), outer);
    expect(() => listed([outer])).toThrow("a dangling link");
    mkdirSync(join(tree, ".cfg", "docs", "gone"));
    expect(listed([outer, join(docsLink, "gone")])).toEqual([outer, join(docsLink, "gone")]);

    // A name missing before a `..` on a link's way ends the walk there, the link dangling, never the `..` taken
    // over it; with that directory made, the link reaches the tree's directory. A `.` or `..` after a link enters
    // the workspace is walked in the tree.
    const ref = join(scratch, "ref");
    symlinkSync(`${scratch}/missing/../work/.cfg/docs`, ref);
    expect(() => listed([ref])).toThrow("a dangling link");
    mkdirSync(join(scratch, "missing"));
    expect(listed([ref])).toEqual([ref]);
    const dotted = join(scratch, "dotted");
    symlinkSync(`${workspace}/./.cfg/../.cfg/docs`, dotted);
    expect(listed([dotted])).toEqual([dotted]);

    // A link to the claim's parent, absent on this host: the fence makes a fresh directory there, so the entry is
    // listed as a directory; the launch hands the plan the same link, which refuses it where no tree carries it.
    const alias = join(scratch, "alias");
    symlinkSync(join(scratch, "gone", "work"), alias);
    writeFileSync(
      join(home, "settings.json"),
      JSON.stringify({ permissions: { additionalDirectories: [alias] } }),
    );
    const deep = { ...placement, workspace: join(scratch, "gone", "work", "deep") };
    expect(requestSettings(viewOf(deep), deep).directories).toEqual([alias]);
  });
});

// The MCP servers a request reaches are the config file's user scope alone (a stdio server there was measured in
// the fence, GAPS mcp-row-tool), each matched by the form its tools' names carry, a character outside letters,
// digits, `_` and `-` as `_` (the permissions page: `my.server` writes `mcp__my_server__*`): the local scope, the
// config file's entry for the workspace with its servers or its per-project toggles, and the project scope, the
// workspace's .mcp.json, which the harness loads under -p without asking (the MCP page), are unmeasured and start
// servers no row stands for, so they come back as external runs, which the derive refuses and the launch's shell
// rule reads past; an entry for another workspace counts for nothing.
test("the config file names its MCP servers in their tool-name form and the device id; two keys of one form and a non-object refuse; the workspace's entry and a .mcp.json with servers come back as runs; another workspace's entry passes", async () => {
  await withScratch((scratch) => {
    const { placement, files, set } = settingsPlacement(scratch);
    const projectFile = join(placement.tree, ".mcp.json");
    const server = { type: "stdio", command: "node", args: ["server.mjs"] };

    expect(requestSettings(viewOf(placement), placement).mcpServers).toEqual({
      file: files.config,
      names: new Map(),
    });
    set(files.config, {
      userID: "0123",
      mcpServers: { example: server, "my.server": server, "a b": server },
    });
    expect(requestSettings(viewOf(placement), placement)).toMatchObject({
      mcpServers: {
        file: files.config,
        names: new Map([
          ["example", "example"],
          ["my_server", "my.server"],
          ["a_b", "a b"],
        ]),
      },
      deviceId: "0123",
    });
    set(files.config, { mcpServers: { "my.server": server, my_server: server } });
    expect(() => requestSettings(viewOf(placement), placement)).toThrow(
      `${files.config} names the MCP servers my.server and my_server, whose tools would share the name form my_server`,
    );

    set(files.config, { mcpServers: ["example"] });
    expect(() => requestSettings(viewOf(placement), placement)).toThrow(
      `${files.config} sets mcpServers to no object`,
    );

    const other = { [join(scratch, "elsewhere")]: { mcpServers: { example: server } } };
    set(files.config, { mcpServers: {}, projects: { ...other, [placement.workspace]: {} } });
    expect(requestSettings(viewOf(placement), placement).mcpServers).toEqual({
      file: files.config,
      names: new Map(),
    });
    for (const key of ["mcpServers", "disabledMcpServers", "enabledMcpServers"]) {
      const entry = key === "mcpServers" ? { example: server } : ["example"];
      set(files.config, { projects: { [placement.workspace]: { [key]: entry } } });
      expect(requestSettings(viewOf(placement), placement).externalRuns, key).toEqual([
        {
          kind: "server",
          file: files.config,
          key: `projects[${JSON.stringify(placement.workspace)}].${key}`,
          effect: expect.stringContaining("the local scope"),
          row: "mcp-row-tool",
        },
      ]);
    }

    set(files.config, undefined);
    set(projectFile, { mcpServers: {} });
    expect(requestSettings(viewOf(placement), placement).mcpServers).toEqual({
      file: files.config,
      names: new Map(),
    });
    set(projectFile, { mcpServers: { shared: server } });
    expect(requestSettings(viewOf(placement), placement).externalRuns).toEqual([
      {
        kind: "server",
        file: projectFile,
        key: "mcpServers",
        effect: expect.stringContaining("the project scope"),
        row: "mcp-row-tool",
      },
    ]);
  });
});

// A value the harness's own schema rejects skips the whole file, deny rules included (measured: `cleanupPeriodDays`
// at `0` and at a string brought the denied tool back), so a value outside the measured set refuses by field rather
// than reading the rest of the file; a word the harness does not check (an unknown theme) left the file read, so
// refusing it is off, never wrong.
test("a fault names its field in the record grammar, an object key of digits as a key and an array position as an index, a value outside the measured set by its allowed values; a file that is not JSON is refused by its path", async () => {
  await withScratch((scratch) => {
    const { placement, files, set } = settingsPlacement(scratch);
    set(files.project, { env: { "001": 3 } });
    expect(() => requestSettings(viewOf(placement), placement)).toThrow(
      'env["001"]: must be string',
    );
    set(files.project, { permissions: { deny: ["Bash", 1] } });
    expect(() => requestSettings(viewOf(placement), placement)).toThrow(
      "permissions.deny[1]: must be string",
    );
    set(files.project, { env: "low" });
    expect(() => requestSettings(viewOf(placement), placement)).toThrow("env: must be object");
    set(files.project, { modelSettings: { "provider/foo~bar": 3 } });
    expect(() => requestSettings(viewOf(placement), placement)).toThrow(
      'modelSettings["provider/foo~bar"]: must be object',
    );
    set(files.project, { env: { CLAUDE_CODE_EFFORT_LEVEL: "auto" } });
    expect(() => requestSettings(viewOf(placement), placement)).toThrow(
      "env.CLAUDE_CODE_EFFORT_LEVEL: must be one of",
    );
    set(files.project, { theme: "no-such-theme" });
    expect(() => requestSettings(viewOf(placement), placement)).toThrow(
      'theme: must be one of ["dark","light"]',
    );
    set(files.project, { cleanupPeriodDays: 0 });
    expect(() => requestSettings(viewOf(placement), placement)).toThrow(
      "cleanupPeriodDays: must be one of [20,3650]",
    );
    set(files.project, { cleanupPeriodDays: "20" });
    expect(() => requestSettings(viewOf(placement), placement)).toThrow(
      "cleanupPeriodDays: must be number",
    );
    set(files.project, { statusLine: { type: "command", command: "echo", padding: 3 } });
    expect(() => requestSettings(viewOf(placement), placement)).toThrow(
      "statusLine.padding: must be one of [2]",
    );
    set(files.project, { statusLine: {} });
    expect(() => requestSettings(viewOf(placement), placement)).toThrow(
      "statusLine.type: a required property",
    );
    set(files.project, { apiKeyHelper: "" });
    expect(() => requestSettings(viewOf(placement), placement)).toThrow(
      "apiKeyHelper: must NOT have fewer than 1 characters",
    );
    set(files.project, { statusLine: { type: "command", command: "" } });
    expect(() => requestSettings(viewOf(placement), placement)).toThrow(
      "statusLine.command: must NOT have fewer than 1 characters",
    );
    set(files.project, { attribution: { commit: "" } });
    expect(() => requestSettings(viewOf(placement), placement)).toThrow(
      "attribution.pr: a required property",
    );
    set(files.project, { hooks: { SessionStart: [{}] } });
    expect(() => requestSettings(viewOf(placement), placement)).toThrow(
      "hooks.SessionStart[0].hooks: a required property",
    );
    set(files.project, { hooks: { SessionStart: [{ hooks: ["echo probe"] }] } });
    expect(() => requestSettings(viewOf(placement), placement)).toThrow(
      "hooks.SessionStart[0].hooks[0]: must be object",
    );
    set(files.project, "{");
    expect(() => requestSettings(viewOf(placement), placement)).toThrow(
      `${files.project} is not JSON`,
    );
    set(files.project, "[]");
    expect(() => requestSettings(viewOf(placement), placement)).toThrow(
      `${files.project} is not a JSON object`,
    );
  });
});

// The permissions page: a rule is a bare tool name or `Tool(content)`; `Tool(*)` and a name with a glob cover a
// whole tool; `mcp__server` covers a server's every tool and `mcp__server__tool` one. The settings page: a rule in
// neither form is skipped with a warning. Measured: a bare built-in name, a command pattern, and an MCP rule as a
// tool's name bare or with a pattern, with no server configured (the derive refuses them beside an MCP tool); a rule
// on a whole server (bare, or a parameter rule, which the permissions page says the harness skips), the glob form,
// a hyphenated name, and an empty segment are unmeasured.
test("the three files merge in order for a variable, the user file first, and their deny rules add up, a pattern counting for nothing and an MCP tool's rule kept apart; other MCP, whole-tool, glob, empty, scoped, or malformed rules refuse", async () => {
  await withScratch((scratch) => {
    const { placement, files, set } = settingsPlacement(scratch);
    set(files.user, {
      env: { CLAUDE_CODE_EFFORT_LEVEL: "low" },
      permissions: { deny: ["WebFetch"] },
    });
    set(files.project, {
      env: { CLAUDE_CODE_EFFORT_LEVEL: "high" },
      permissions: { deny: ["Bash(rm -rf *)", "WebFetch(domain:example.com)"] },
    });
    set(files.local, { env: { CLAUDE_CODE_ENABLE_TASKS: "0" }, permissions: { deny: ["Read"] } });
    const settings = requestSettings(viewOf(placement), placement);
    expect(settings.effort).toEqual({
      name: "CLAUDE_CODE_EFFORT_LEVEL",
      value: "high",
      file: files.project,
    });
    expect(settings.tasksOff).toEqual({
      name: "CLAUDE_CODE_ENABLE_TASKS",
      value: "0",
      file: files.local,
    });
    expect(settings.denied.rules).toEqual([
      { name: "permissions.deny", value: "WebFetch", file: files.user },
      { name: "permissions.deny", value: "Read", file: files.local },
    ]);
    expect(settings.denied.names).toEqual(new Set(["WebFetch", "Read"]));

    set(files.local, {
      permissions: { deny: ["mcp__docs__lookup", "mcp__server__tool(x)"] },
    });
    expect(requestSettings(viewOf(placement), placement).denied).toEqual({
      rules: [{ name: "permissions.deny", value: "WebFetch", file: files.user }],
      names: new Set(["WebFetch"]),
      mcp: ["mcp__docs__lookup", "mcp__server__tool(x)"].map((value) => ({
        name: "permissions.deny",
        value,
        file: files.local,
      })),
    });

    for (const [rule, form] of [
      ["Bash(*)", "a whole-tool form"],
      ["Web*", "a glob in the tool's name"],
      ["Bash?", "a glob in the tool's name"],
      ["Web[F]etch", "a glob in the tool's name"],
      ["Web?etch(x)", "a glob in the tool's name"],
      ["mcp__server__*", "a glob in the tool's name"],
      ["mcp__plugin_my-plugin_database-tools__query", "an MCP name spelled with a hyphen"],
      ["Bash()", "a pattern with empty content"],
      ["mcp__docs__lookup()", "a pattern with empty content"],
      ["mcp__docs__lookup(", "a rule in neither documented form"],
      ["mcp__docs", "an MCP rule outside the measured mcp__server__tool shape"],
      ["mcp__github(repo:x)", "an MCP rule outside the measured mcp__server__tool shape"],
      ["mcp__", "an MCP rule outside the measured mcp__server__tool shape"],
      ["mcp__server__", "an MCP rule outside the measured mcp__server__tool shape"],
      ["mcp___tool", "an MCP rule outside the measured mcp__server__tool shape"],
      ["mcp__a__b__c", "an MCP rule outside the measured mcp__server__tool shape"],
      ["Agent(reviewer)", "a scoped rule on Agent, whose listing or reminder the derive renders"],
      ["Skill(deploy)", "a scoped rule on Skill, whose listing or reminder the derive renders"],
      ["Read(./.env)", "a scoped rule on Read, whose listing or reminder the derive renders"],
      [
        "ToolSearch(x)",
        "a scoped rule on ToolSearch, whose listing or reminder the derive renders",
      ],
      ["Web-Fetch", "a rule in neither documented form"],
      ["Bash(ls) x", "a rule in neither documented form"],
      ["Bash(ls) *", "a rule in neither documented form"],
      ["foo bar?", "a rule in neither documented form"],
      ["Bash(*", "a rule in neither documented form"],
      ["foo bar?(x)", "a rule in neither documented form"],
      ["(x)", "a rule in neither documented form"],
      ["", "a rule in neither documented form"],
    ] as const) {
      set(files.local, { permissions: { deny: [rule] } });
      expect(() => requestSettings(viewOf(placement), placement), rule).toThrow(
        `${JSON.stringify(rule)}, ${form}`,
      );
    }
  });
});

// The captures measured each effect alone and one user file carrying every key at once (workflows on, a silent
// hook, no betas switch), which drew the sum of the single effects and nothing more; the three-file combination
// below is the reader's own order, not a captured body. A hook handler under a context-adding event comes back as
// an external run per file and event, in file order, which the derive refuses by the first; an empty hook group
// and an empty list left the file read and moved nothing; a later file's switch word stands over an earlier one's,
// as the harness merges variables; the attribution strings and the workflows switch in one file are followed.
test("a hook handler under a context-adding event comes back as each file's external run, the merged switches as unrenderable entries; a later off-word leaves no betas entry, an empty group or list no run, a followed key no entry", async () => {
  await withScratch((scratch) => {
    const { placement, files, set } = settingsPlacement(scratch);
    const hook = { hooks: [{ type: "command", command: "true" }] };
    set(files.user, {
      attribution: { commit: "", pr: "" },
      hooks: { SessionStart: [hook], PostModelSwitch: [hook] },
      enableWorkflows: false,
      env: { CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: "1", [TEAMS_VARIABLE]: "1" },
    });
    set(files.project, {
      hooks: { SessionStart: [], UserPromptSubmit: [hook] },
      env: { CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: "0" },
    });
    set(files.local, {
      hooks: {
        SessionStart: [{ hooks: [] }, { hooks: [{ type: "command", command: "echo probe" }] }],
        UserPromptExpansion: [hook],
      },
    });
    const names = (): (readonly [string, string])[] =>
      requestSettings(viewOf(placement), placement).unrenderable.map(({ name, file }) => [
        name,
        file,
      ]);
    const runs = (): (readonly [string | undefined, string])[] =>
      requestSettings(viewOf(placement), placement).externalRuns.map(({ key, file }) => [
        key,
        file,
      ]);
    expect(runs()).toEqual([
      ["hooks.SessionStart", files.user],
      ["hooks.PostModelSwitch", files.user],
      ["hooks.UserPromptSubmit", files.project],
      ["hooks.SessionStart", files.local],
      ["hooks.UserPromptExpansion", files.local],
    ]);
    expect(requestSettings(viewOf(placement), placement).externalRuns[0]).toEqual({
      kind: "hook",
      file: files.user,
      key: "hooks.SessionStart",
      effect: "whose hook's output leads the environment message (a command hook measured)",
      row: "settings-files",
    });
    expect(names()).toEqual([[TEAMS_VARIABLE, files.user]]);

    set(files.project, { env: { CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: "true" } });
    expect(names()).toEqual([
      ["CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS", files.project],
      [TEAMS_VARIABLE, files.user],
    ]);

    set(files.user, { hooks: { SessionStart: [{ hooks: [] }] } });
    set(files.project, undefined);
    set(files.local, undefined);
    expect(requestSettings(viewOf(placement), placement).unrenderable).toEqual([]);
    expect(requestSettings(viewOf(placement), placement).externalRuns).toEqual([]);
  });
});

// The settings page: a single-value key set in several files takes the last file's value; no capture measured the
// combination, so it refuses naming that precedence, whichever values the files hold, and the derive gets neither.
test("attribution or enableWorkflows in several files comes back as the last file's entry naming the documented precedence, whatever the values, and as no followed setting", async () => {
  await withScratch((scratch) => {
    const { placement, files, set } = settingsPlacement(scratch);
    set(files.user, { enableWorkflows: false, attribution: { commit: "", pr: "" } });
    set(files.local, { enableWorkflows: true, attribution: { commit: "x", pr: "y" } });
    const several = requestSettings(viewOf(placement), placement);
    expect(several.attribution).toBeUndefined();
    expect(several.workflowsOff).toBeUndefined();
    expect(several.unrenderable).toMatchObject([
      {
        name: "attribution",
        value: JSON.stringify({ commit: "x", pr: "y" }),
        file: files.local,
        effect: expect.stringMatching(/settings page's precedence/),
      },
      {
        name: "enableWorkflows",
        value: "true",
        file: files.local,
        effect: expect.stringMatching(/settings page's precedence/),
      },
    ]);
    set(files.user, undefined);
    set(files.local, { enableWorkflows: true });
    expect(requestSettings(viewOf(placement), placement).unrenderable).toEqual([]);

    set(files.user, { enableWorkflows: false });
    set(files.project, { enableWorkflows: true });
    set(files.local, { enableWorkflows: false });
    expect(requestSettings(viewOf(placement), placement).unrenderable).toEqual([
      {
        name: "enableWorkflows",
        value: "false",
        file: files.local,
        effect: expect.stringContaining(`beside ${files.user} and ${files.project}`),
      },
    ]);
  });
});

// Measured: a sonnet target beside a request naming a full model id moved nothing, and beside a request naming
// `sonnet` it drew the target model's whole body (its layout and max_tokens); another alias beside a target is
// unmeasured. The model-config page lists the aliases in lower case.
test("an alias target variable is quiet under a request naming a full model id and refuses under a request naming an alias, in any case, with or without the long-context suffix, its own alias named as resolving through it", async () => {
  await withScratch((scratch) => {
    const { placement, files, set } = settingsPlacement(scratch);
    set(files.user, { env: { ANTHROPIC_DEFAULT_SONNET_MODEL: "claude-sonnet-5-5" } });
    expect(requestSettings(viewOf(placement), placement, "claude-fable-5-1").unrenderable).toEqual(
      [],
    );
    expect(requestSettings(viewOf(placement), placement).unrenderable).toEqual([]);
    const entry = (effect: string) => ({
      name: "ANTHROPIC_DEFAULT_SONNET_MODEL",
      value: "claude-sonnet-5-5",
      file: files.user,
      effect: expect.stringContaining(effect),
    });
    for (const alias of ["sonnet", "sonnet[1m]", "Sonnet"]) {
      expect(requestSettings(viewOf(placement), placement, alias).unrenderable, alias).toEqual([
        entry(`alias ${alias} resolves to`),
      ]);
    }
    for (const alias of ["opusplan", "default", "haiku"]) {
      expect(requestSettings(viewOf(placement), placement, alias).unrenderable, alias).toEqual([
        entry(`alias ${alias}, a pair no capture measured`),
      ]);
    }
    set(files.user, { env: { CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH: "2" } });
    expect(requestSettings(viewOf(placement), placement, "sonnet").unrenderable).toEqual([]);
  });
});

// Measured under claude-fable-5-1 (GAPS `settings-files`): the variable moved the body's control and the new turn's
// over rows at xhigh and took the Agent tool's `effort` parameter away, a later file's variable won.
test("the env effort variable sets the body's control and the new turn's over the session's own, takes the Agent tool's effort parameter, and the later file wins, user, project, local", async () => {
  const foreign = unplaced(foreignDocument());
  await withScratch(async (scratch) => {
    const lab = await settingsLab(scratch);
    const { files, set, env, at } = lab;
    const unset = bodyEffortOf(at(foreign));
    expect(unset).not.toBe("low");
    expect(lab.agentParameters(at(foreign))).toContain("effort");

    set(files.user, env({ CLAUDE_CODE_EFFORT_LEVEL: "low" }));
    const opening = at(foreign);
    expect(bodyEffortOf(opening)).toBe("low");
    expect(lab.controls(opening)).toEqual([{ effort: "low" }]);
    expect(lab.agentParameters(opening)).not.toContain("effort");

    expect(bodyEffortOf(at(lab.stored(), lab.fixturePlacement))).toBe("xhigh");
    set(files.fixtureUser, env({ CLAUDE_CODE_EFFORT_LEVEL: "low" }));
    const overridden = at(lab.stored(), lab.fixturePlacement);
    expect(bodyEffortOf(overridden)).toBe("low");
    expect(lab.controls(overridden)).toEqual([{ effort: "xhigh" }, { effort: "low" }]);

    set(files.project, env({ CLAUDE_CODE_EFFORT_LEVEL: "xhigh" }));
    expect(bodyEffortOf(at(foreign))).toBe("xhigh");
    set(files.local, env({ CLAUDE_CODE_EFFORT_LEVEL: "medium" }));
    expect(bodyEffortOf(at(foreign))).toBe("medium");

    set(files.local, env({ CLAUDE_CODE_EFFORT_LEVEL: "auto" }));
    expect(() => at(foreign)).toThrow(files.local);
    set(files.local, env({ CLAUDE_CODE_EFFORT_LEVEL: "max" }));
    expect(() => at(foreign)).toThrow(files.local);
  });
});

// Measured: a cap of low alone drew low on the body and the control, and low beside a variable of high drew low;
// the cases no capture measured refuse by file.
test("maxEffortLevel caps the variable and the default, clamps max, leaves a lower variable, and is no cap at max; a second file's cap, a stored turn above it, and a cap under modelSettings refuse", async () => {
  const foreign = unplaced(foreignDocument());
  await withScratch(async (scratch) => {
    const lab = await settingsLab(scratch);
    const { files, set, env, at } = lab;
    const unset = bodyEffortOf(at(foreign));

    set(files.user, { maxEffortLevel: "low" });
    expect(bodyEffortOf(at(foreign))).toBe("low");
    expect(lab.controls(at(foreign))).toEqual([{ effort: "low" }]);
    set(files.user, { maxEffortLevel: "low", ...env({ CLAUDE_CODE_EFFORT_LEVEL: "high" }) });
    expect(bodyEffortOf(at(foreign))).toBe("low");
    set(files.user, { maxEffortLevel: "medium", ...env({ CLAUDE_CODE_EFFORT_LEVEL: "max" }) });
    expect(bodyEffortOf(at(foreign))).toBe("medium");
    set(files.user, { maxEffortLevel: "xhigh", ...env({ CLAUDE_CODE_EFFORT_LEVEL: "low" }) });
    expect(bodyEffortOf(at(foreign))).toBe("low");
    set(files.user, { maxEffortLevel: "max" });
    expect(bodyEffortOf(at(foreign))).toBe(unset);

    set(files.user, { maxEffortLevel: "low" });
    set(files.project, { maxEffortLevel: "medium" });
    expect(() => at(foreign)).toThrow(files.project);
    set(files.project, undefined);
    set(files.user, { modelSettings: { "claude-fable-5-1": { maxEffortLevel: "low" } } });
    expect(() => at(foreign)).toThrow(/modelSettings/);
    set(files.fixtureUser, { maxEffortLevel: "low" });
    expect(() => at(lab.stored(), lab.fixturePlacement)).toThrow(/xhigh/);
  });
});

// The betas switch loads the deferred tools' schemas inline, which no profile keeps (measured), so it refuses by
// the file a live run lays from the config directory into the sandbox's; `0` leaves the request as it was.
test("the betas switch refuses naming the user settings file, the one the live placement lays under the sandbox home; off, it leaves the request as it was", async () => {
  const foreign = unplaced(foreignDocument());
  await withScratch(async (scratch) => {
    const lab = await settingsLab(scratch);
    const { files, set, env, at, placement } = lab;
    const control = anthropic.render(at(foreign));

    set(files.user, env({ CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: "true" }));
    expect(() => at(foreign)).toThrow(files.user);
    const laid = (await placementLayout(harness, placement))({
      ...placement,
      home: join(scratch, "sandbox"),
    });
    expect(laid).toContainEqual(
      expect.objectContaining({
        kind: "copy",
        root: "home",
        path: "settings.json",
        from: files.user,
      }),
    );
    set(files.user, env({ CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: "0" }));
    expect(anthropic.render(at(foreign))).toEqual(control);
  });
});

// The derive starts nothing outside the process (GAPS settings-files, mcp-row-tool): a settings file naming a
// hook handler whose output the harness adds as context, or an MCP server the session's rows cannot stand for,
// refuses as ExternalRunError naming the file and key and pointing at --live, where the live run lays the file and
// leaves the run to the harness; the same placement without them derives with the workspace's CLAUDE.md quoted, so
// the refusal is about the run, never about the documents beside it. A handler of another documented type, or with
// the page's other fields, refuses the same way rather than as a shape outside the measured settings.
test("a hook handler or a project-scope MCP server refuses the derive as ExternalRunError naming the file and key and pointing at --live; the same placement without them derives with the CLAUDE.md quoted", async () => {
  const foreign = unplaced(foreignDocument());
  await withScratch(async (scratch) => {
    const lab = await settingsLab(scratch);
    const { files, set, at, placement } = lab;
    const rule = "Answer in one short line.";
    writeFileSync(join(placement.tree, "CLAUDE.md"), `# Example project\n\n${rule}\n`);
    const quoted = (): string => JSON.stringify(anthropic.render(at(foreign)));
    expect(quoted()).toContain(rule);

    const hook = { hooks: [{ type: "command", command: "echo probe" }] };
    set(files.project, { hooks: { SessionStart: [hook] } });
    const [refused] = attempt(() => at(foreign));
    expect(refused).toBeInstanceOf(ExternalRunError);
    expect((refused as Error).message).toBe(
      `${files.project} sets hooks.SessionStart, whose hook's output leads the environment message (a command hook measured); the derive starts no hook outside the process (GAPS settings-files); run with --live, which leaves it to the harness`,
    );
    set(files.project, { hooks: { UserPromptSubmit: [hook] } });
    expect(() => at(foreign)).toThrow(
      `${files.project} sets hooks.UserPromptSubmit, whose hook's output the hooks page says is added as context beside the prompt; the derive starts no hook outside the process`,
    );
    const timed = { type: "command", command: "echo probe", timeout: 5, statusMessage: "probing" };
    const prompted = { type: "prompt", prompt: "Summarize the session.", model: "haiku" };
    set(files.project, { hooks: { UserPromptSubmit: [{ hooks: [timed, prompted] }] } });
    expect(attempt(() => at(foreign))[0]).toBeInstanceOf(ExternalRunError);
    // A plug-in the file enables is a run too (the settings reference's enabledPlugins), named by its entry; one
    // switched off enables nothing.
    set(files.project, { enabledPlugins: { "example@local": true } });
    const [plugged] = attempt(() => at(foreign));
    expect(plugged).toBeInstanceOf(ExternalRunError);
    expect((plugged as ExternalRunError).run).toMatchObject({
      kind: "plug-in",
      file: files.project,
      key: 'enabledPlugins["example@local"]',
    });
    set(files.project, { enabledPlugins: { "example@local": false } });
    expect(quoted()).toContain(rule);
    // The switches merge in file order: a project file's off stands over the user file's on, and the reverse refuses
    // by the project file.
    set(files.user, { enabledPlugins: { "example@local": true } });
    expect(quoted()).toContain(rule);
    set(files.user, { enabledPlugins: { "example@local": false } });
    set(files.project, { enabledPlugins: { "example@local": true } });
    expect((attempt(() => at(foreign))[0] as ExternalRunError).run).toMatchObject({
      file: files.project,
    });
    set(files.user, undefined);

    set(files.project, undefined);
    const projectFile = join(placement.tree, ".mcp.json");
    set(projectFile, { mcpServers: { shared: { type: "stdio", command: "node" } } });
    expect(() => at(foreign)).toThrow(
      `${projectFile} sets mcpServers, the project scope, which the harness loads without asking under -p (the MCP page) and no capture measured; the derive starts no MCP server outside the process (GAPS mcp-row-tool); run with --live`,
    );
    set(projectFile, undefined);
    expect(quoted()).toContain(rule);
  });
});

// The harness's withdrawal of its earlier attribution guidance, in its own words (two fenced resumes at 2.1.353).
const ATTRIBUTION_WITHDRAWN =
  "From here on, do not add attribution lines to git commit messages or pull request descriptions (this replaces " +
  "Claude Code's own earlier attribution guidance, such as a previous copy of this reminder, and applies even if a " +
  "CLAUDE.md or memory rule asks for attribution lines).";

// Measured in a user file at an opening (GAPS `settings-files`): the two strings replaced the reminder's commit and
// PR lines, one empty string dropped its heading pair, both empty dropped the block, the seam newline then on the
// block before it. On a turn after the opening the harness sent the reminder again with the strings, the stored row
// holding the model's own lines, and both empty its withdrawal over such a row (GAPS `listings`); a compaction's
// request carries no reminder of the turn's. A reminder without a heading is unmeasured.
test(
  "the attribution strings replace the reminder's two lines at an opening, an empty one drops its pair, both empty drop the block; a later turn " +
    "announces them where its row holds other lines, both empty the withdrawal over a row; a headless reminder refuses",
  async () => {
    const foreign = unplaced(foreignDocument());
    await withScratch(async (scratch) => {
      const lab = await settingsLab(scratch);
      const { files, set, at, placement } = lab;
      writeFileSync(join(placement.tree, "CLAUDE.md"), "# Probe\n");
      const [instructions = "", control, text] = turnTexts(at(foreign));
      expect(instructions).toStartWith("<system-reminder>\nCodebase and user instructions");
      // The fixture profile's reminder, its five lines read back out of the wrapper and the seam newline.
      const reminder = attributionAgain(PROFILE_ATTRIBUTION_LINES.commit);
      expect(control).toBe(reminder);
      expect(text).toBe("Next.");
      const lines = reminder
        .slice("<system-reminder>\n".length, -"\n</system-reminder>\n".length)
        .split("\n");
      const [opener = "", commitHeading = "", , prHeading = ""] = lines;
      // A document's turn message under the lab's fixture placement.
      const turnOf = (document: SessionDocument): string[] =>
        turnTexts(at(document, lab.fixturePlacement));

      set(files.user, { attribution: { commit: "Probe trailer", pr: "Probe footer" } });
      expect(turnTexts(at(foreign))).toEqual([
        instructions,
        reminderOf(...lines.with(2, "Probe trailer").with(4, "Probe footer")),
        "Next.",
      ]);
      set(files.user, { attribution: { commit: "", pr: "Probe footer" } });
      expect(turnTexts(at(foreign))[1]).toBe(reminderOf(opener, prHeading, "Probe footer"));
      set(files.user, { attribution: { commit: "Probe trailer", pr: "" } });
      expect(turnTexts(at(foreign))[1]).toBe(reminderOf(opener, commitHeading, "Probe trailer"));
      set(files.user, { attribution: { commit: "", pr: "" } });
      expect(turnTexts(at(foreign))).toEqual([`${instructions}\n`, "Next."]);
      // A commit string that reads like the PR heading is a line, never the heading: the PR pair still goes.
      set(files.user, { attribution: { commit: prHeading, pr: "" } });
      expect(turnTexts(at(foreign))[1]).toBe(reminderOf(opener, commitHeading, prHeading));

      // The reminder without its PR heading: the strings have no line to replace.
      const headless = updateInUnsafe(
        lab.profile,
        ["request", "turn", "body", "messages", 0, "content", 3, "text"],
        (text: string) => text.replace(`${prHeading}\n`, ""),
      ) as Profile;
      set(files.user, { attribution: { commit: "Probe trailer", pr: "Probe footer" } });
      expect(() =>
        deriveUnder(foreign, headless, { type: "user", text: "Next." }, placement),
      ).toThrow(`carries no ${JSON.stringify(prHeading)} line`);

      // The stored fixture ends in the harness's own compaction, so its next turn reopens; the session before that
      // boundary continues. A continuing session with no attribution row, or one holding the model's own lines in
      // the harness's shape, gets the reminder with the strings again; one whose row holds the strings themselves
      // gets none, the strings held against the row as given (a multiline string whole, one reading like the PR
      // heading as a line, an empty one as empty); both empty draw the withdrawal over a row and nothing without one.
      set(files.user, undefined);
      const strings = (commit: string, pr: string): void =>
        set(files.fixtureUser, { attribution: { commit, pr } });
      const continuing = await readSession(await beforeCompaction(scratch));
      const withStrings = reminderOf(
        opener,
        commitHeading,
        "Probe trailer",
        prHeading,
        "Probe footer",
      );
      const stored = (row: JsonObject): SessionDocument =>
        withRows(continuing, [
          { type: "remote_session_change", url: null, ...ATTRIBUTION_ROW_FIELDS, ...row },
        ]);
      strings("Probe trailer", "Probe footer");
      expect(turnOf(continuing)).toEqual([withStrings, UNFINISHED, "Next."]);
      expect(turnOf(stored(PROFILE_ATTRIBUTION_LINES))).toEqual([withStrings, UNFINISHED, "Next."]);
      expect(turnOf(stored({ commit: "Probe trailer", pr: "Probe footer" }))).toEqual([
        UNFINISHED,
        "Next.",
      ]);
      strings("", "Probe footer");
      expect(turnOf(stored(PROFILE_ATTRIBUTION_LINES))).toEqual([
        reminderOf(opener, prHeading, "Probe footer"),
        UNFINISHED,
        "Next.",
      ]);
      expect(turnOf(stored({ commit: "", pr: "Probe footer" }))).toEqual([UNFINISHED, "Next."]);
      strings("Probe trailer\nsecond line", "Probe footer");
      expect(turnOf(stored({ commit: "Probe trailer\nsecond line", pr: "Probe footer" }))).toEqual([
        UNFINISHED,
        "Next.",
      ]);
      expect(turnOf(stored({ commit: "Probe trailer", pr: "Probe footer" }))).toEqual([
        reminderOf(opener, commitHeading, "Probe trailer\nsecond line", prHeading, "Probe footer"),
        UNFINISHED,
        "Next.",
      ]);
      strings(prHeading, "");
      expect(turnOf(stored({ commit: prHeading, pr: "" }))).toEqual([UNFINISHED, "Next."]);
      // The reopening: the fixture's compacted session with the harness's attribution row before the boundary.
      strings("Probe trailer", "Probe footer");
      const compacted = withRowsBeforeCompaction(lab.stored(), [ATTRIBUTION_ATTACHMENT]);
      expect(turnOf(compacted)).toContainEqual(withStrings);
      const compaction = (document: SessionDocument): Request =>
        deriveUnder(document, lab.profile, { type: "compact" }, lab.fixturePlacement);
      for (const document of [continuing, answeredForeign()]) {
        expect(JSON.stringify(compaction(document))).not.toContain("Probe trailer");
      }
      // Both empty: the harness withdraws its earlier guidance over a row, in these words (two fenced resumes at
      // 2.1.353), and sends nothing where no row stands or where it reopens the session.
      strings("", "");
      expect(turnOf(stored(PROFILE_ATTRIBUTION_LINES))).toEqual([
        reminderOf(ATTRIBUTION_WITHDRAWN),
        UNFINISHED,
        "Next.",
      ]);
      expect(turnOf(continuing)).toEqual([UNFINISHED, "Next."]);
      expect(JSON.stringify(at(compacted, lab.fixturePlacement))).not.toContain("attribution");
    });
  },
);

// Measured in a user file (GAPS `settings-files`): at an opening workflows off took the Workflow tool out of the tools
// and the workflow-authoring entry out of the skills listing, on moved nothing; on the first turn after the harness's
// own compaction the tool left again, the stored listing standing; a turn and a compaction on a session the harness
// continues kept it, a listing announced on such a turn losing the entry all the same. A compaction on a session it
// opens made no model call, one on a session it reopens and a profile listing the tool among the deferred tools are
// unmeasured: all three refuse by file.
test("enableWorkflows false takes the Workflow tool out at an opening and a reopening and its skill out of every listing sent, a continued session keeping the tool; an opened or reopened session's compaction and a deferred Workflow refuse", async () => {
  const foreign = unplaced(foreignDocument());
  await withScratch(async (scratch) => {
    const lab = await settingsLab(scratch);
    const { files, set, at, heading } = lab;
    const control = at(foreign);
    expect(lab.toolNames(control)).toContain("Workflow");
    expect(lab.listing(control)).toContain(LAB_SKILLS);

    set(files.user, { enableWorkflows: false });
    const off = at(foreign);
    expect(lab.toolNames(off)).toEqual(
      lab.toolNames(control).filter((name) => name !== "Workflow"),
    );
    expect(lab.listing(off)).toContain(`${PIECES.skills}\n\n`);
    expect(lab.listing(off)).not.toContain("workflow-authoring");
    set(files.user, { enableWorkflows: true });
    expect(anthropic.render(at(foreign))).toEqual(anthropic.render(control));

    // The stored fixture ends in the harness's own compaction, so its next turn reopens; the session before that
    // boundary continues. Under another model string than the stored requests name, the clone's tools stand in
    // place of the stored shape's, so Workflow is among them, the compaction body given the turn body's tools.
    set(files.user, undefined);
    set(files.fixtureUser, { enableWorkflows: false });
    const continuing = await readSession(await beforeCompaction(scratch));
    const { turn: turnRequest, compact: compactRequest } = lab.profile.request;
    const switched: Profile = {
      ...lab.profile,
      request: {
        turn: { ...turnRequest, body: { ...turnRequest.body, model: "other-model" } },
        compact:
          compactRequest === null
            ? null
            : {
                ...compactRequest,
                body: {
                  ...compactRequest.body,
                  model: "other-model",
                  tools: turnRequest.body.tools ?? [],
                },
              },
        members: lab.profile.request.members,
        process: lab.profile.request.process,
      },
    };
    const under = (document: SessionDocument, turn: Turn): string[] =>
      lab.toolNames(deriveUnder(document, switched, turn, lab.fixturePlacement));
    expect(under(continuing, { type: "user", text: "Next." })).toContain("Workflow");
    expect(under(continuing, { type: "compact" })).toContain("Workflow");
    expect(under(lab.stored(), { type: "user", text: "Next." })).not.toContain("Workflow");
    // A continued session with no skill_listing row announces the listing again, the entry gone from it while
    // the tool stays (measured in the fence, the harness's own session with that row removed).
    const announced = deriveUnder(
      continuing,
      switched,
      { type: "user", text: "Next." },
      lab.fixturePlacement,
    );
    expect(lab.listing(announced)).toContain(PIECES.skills);
    expect(lab.listing(announced)).not.toContain("workflow-authoring");
    for (const document of [foreign, lab.stored()]) {
      expect(() => under(document, { type: "compact" })).toThrow(
        /enableWorkflows, unmeasured on a compaction's request for a session the harness opens or reopens/,
      );
    }

    // A profile listing the tool among the deferred tools: its removal there is unmeasured.
    const deferred = systemTurnsProfile(
      [PIECES.environment, `${heading}\nWebFetch\nWorkflow`, PIECES.date],
      CONTROL,
    );
    set(files.user, { enableWorkflows: false });
    expect(() =>
      deriveUnder(foreign, deferred, { type: "user", text: "Next." }, lab.placement),
    ).toThrow(/listing the Workflow tool among the deferred tools/);
  });
});
