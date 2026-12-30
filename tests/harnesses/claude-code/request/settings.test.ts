// The settings read is the measured set alone (GAPS `settings-files`): what a capture measured is followed, and
// every other key the settings reference's index names, and every variable the env-vars page documents but those
// read, refuses by name until a capture measures it, so a derived request stays exact or off; nothing is classified
// from the pages alone. The tables below are the census of the settings index (265 rows: 198 top-level keys and 67
// sub-keys; `$schema` is read and is no row of it) and the env-vars page's variables section (455 variables; the names its subprocess-scrub table shows as
// examples are not variables of the harness), taken from the two pages on 2026-12-29, every name under its
// disposition. Nothing in the repository or its CI reads the live pages, so a name the pages add or move after that
// date is a row to add here; the source holds the rule and its own lists, and the two must agree.

import { expect, test } from "bun:test";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { requestSettings } from "../../../../src/harnesses/claude-code/request/settings.ts";
import type { JsonValue } from "../../../../src/shared/json.ts";
import { settingsPlacement, withScratch } from "../harness/fixtures.ts";

// The settings keys the request follows, each with a value a capture measured: `$schema`, `permissions.allow`,
// `permissions.ask`, and `permissions.defaultMode` as `acceptEdits` beside a deny rule drew the deny rule's body.
const READ_KEYS: readonly (readonly [string, JsonValue])[] = [
  ["$schema", "https://json.schemastore.org/claude-code-settings.json"],
  ["env", {}],
  [
    "permissions",
    { deny: [], allow: ["Bash(ls:*)"], ask: ["Bash(git push:*)"], defaultMode: "acceptEdits" },
  ],
  ["maxEffortLevel", "max"],
  ["modelSettings", { "claude-fable-5-1": { effortLevel: "low" } }],
  ["effortLevel", "low"],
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
  "apiKeyHelper",
  "askUserQuestionTimeout",
  "appendPlugins",
  "attribution",
  "attributionProject",
  "attributionProjectPolicy",
  "autoCompactEnabled",
  "autoCompactWindow",
  "autoConnectIde",
  "autoContinueAtUsageLimit",
  "autoInstallIdeExtension",
  "autoMemoryDirectory",
  "autoMemoryEnabled",
  "autoMode",
  "autoScrollEnabled",
  "autoUpdatesChannel",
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
  "cleanupPeriodDays",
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
  "editorMode",
  "emojiCompletionEnabled",
  "enableAllProjectMcpServers",
  "enableArtifact",
  "enabledMcpjsonServers",
  "enabledPlugins",
  "enableWorkflows",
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
  "hooks",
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
  "model",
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
  "preferredNotifChannel",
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
  "skipDangerousModePermissionPrompt",
  "skipWebFetchPreflight",
  "spellcheck",
  "spinnerTipsEnabled",
  "spinnerTipsOverride",
  "spinnerVerbs",
  "sshConfigs",
  "sshHostAllowlist",
  "sshHostCommands",
  "statusLine",
  "strictKnownMarketplaces",
  "strictPluginOnlyCustomization",
  "subagentPromptCacheTtl",
  "switchModelsOnFlag",
  "syncClaudeAiPlugins",
  "syncClaudeAiSkills",
  "syntaxHighlightingDisabled",
  "taskOutputMaxChars",
  "teammateDefaultModel",
  "teammateMode",
  "terminalProgressBarEnabled",
  "terminalTitleFromRename",
  "theme",
  "timeFormat",
  "timeZone",
  "tui",
  "ultracode",
  "useAutoModeDuringPlan",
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

// The index's sub-keys outside `permissions`, each refused with its parent.
const REFUSED_NESTED_KEYS = [
  "attribution.commit",
  "attribution.pr",
  "attribution.sessionUrl",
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

// The env-vars page's other variables, every one refused by name until measured.
const REFUSED_VARIABLES = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_AWS_API_KEY",
  "ANTHROPIC_AWS_BASE_URL",
  "ANTHROPIC_AWS_WORKSPACE_ID",
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_BEDROCK_BASE_URL",
  "ANTHROPIC_BEDROCK_MANTLE_BASE_URL",
  "ANTHROPIC_BEDROCK_REGION_PREFIX",
  "ANTHROPIC_BEDROCK_SERVICE_TIER",
  "ANTHROPIC_BETAS",
  "ANTHROPIC_CONFIG_DIR",
  "ANTHROPIC_CUSTOM_HEADERS",
  "ANTHROPIC_CUSTOM_MODEL_OPTION",
  "ANTHROPIC_CUSTOM_MODEL_OPTION_DESCRIPTION",
  "ANTHROPIC_CUSTOM_MODEL_OPTION_NAME",
  "ANTHROPIC_CUSTOM_MODEL_OPTION_SUPPORTED_CAPABILITIES",
  "ANTHROPIC_DEFAULT_FABLE_MODEL",
  "ANTHROPIC_DEFAULT_FABLE_MODEL_DESCRIPTION",
  "ANTHROPIC_DEFAULT_FABLE_MODEL_NAME",
  "ANTHROPIC_DEFAULT_FABLE_MODEL_SUPPORTED_CAPABILITIES",
  "ANTHROPIC_DEFAULT_HAIKU_MODEL",
  "ANTHROPIC_DEFAULT_HAIKU_MODEL_DESCRIPTION",
  "ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME",
  "ANTHROPIC_DEFAULT_HAIKU_MODEL_SUPPORTED_CAPABILITIES",
  "ANTHROPIC_DEFAULT_MODEL",
  "ANTHROPIC_DEFAULT_OPUS_MODEL",
  "ANTHROPIC_DEFAULT_OPUS_MODEL_DESCRIPTION",
  "ANTHROPIC_DEFAULT_OPUS_MODEL_NAME",
  "ANTHROPIC_DEFAULT_OPUS_MODEL_SUPPORTED_CAPABILITIES",
  "ANTHROPIC_DEFAULT_SONNET_MODEL",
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
  "CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY",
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
  "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC",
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
  "CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS",
  "CLAUDE_CODE_EXPERIMENTAL_CODE_MODE",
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
  "CLAUDE_CODE_IDE_SKIP_AUTO_INSTALL",
  "CLAUDE_CODE_IDE_SKIP_VALID_CHECK",
  "CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS",
  "CLAUDE_CODE_IMAGE_THUMBNAILS",
  "CLAUDE_CODE_LOOP_KEEPALIVE",
  "CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS",
  "CLAUDE_CODE_MAX_CONTEXT_TOKENS",
  "CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH",
  "CLAUDE_CODE_MAX_OUTPUT_TOKENS",
  "CLAUDE_CODE_MAX_RETRIES",
  "CLAUDE_CODE_MAX_SUBAGENTS_PER_SESSION",
  "CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH",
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
  "CLAUDE_CODE_NO_FLICKER",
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
  "CLAUDE_CODE_TMPDIR",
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
  "DISABLE_ERROR_REPORTING",
  "DISABLE_EXTRA_USAGE_COMMAND",
  "DISABLE_FEEDBACK_COMMAND",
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
  "DISABLE_TELEMETRY",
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

test("every top-level key the settings index names is read or refused by name as the census says; a key the index does not name refuses by name", async () => {
  await withScratch((scratch) => {
    const { placement, files, set } = settingsPlacement(scratch);
    for (const [key, value] of READ_KEYS) {
      set(files.user, { [key]: value });
      expect(() => requestSettings(placement), key).not.toThrow();
    }
    for (const key of REFUSED_KEYS) {
      set(files.user, { [key]: key === "hooks" || key === "sandbox" ? {} : "x" });
      expect(() => requestSettings(placement), key).toThrow(`${files.user} sets ${key}`);
    }
    set(files.user, { aKeyThePagesDoNotName: 1 });
    expect(() => requestSettings(placement)).toThrow(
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
      expect(() => requestSettings(placement), path).toThrow(`${files.user} sets ${parent}`);
    }
    for (const key of READ_PERMISSION_KEYS) {
      set(files.user, { permissions: { [key]: key === "defaultMode" ? "acceptEdits" : [] } });
      expect(() => requestSettings(placement), key).not.toThrow();
    }
    for (const key of REFUSED_PERMISSION_KEYS) {
      set(files.user, { permissions: { [key]: [] } });
      expect(() => requestSettings(placement), key).toThrow(
        `${files.user} sets permissions.${key}`,
      );
    }
    set(files.user, { permissions: { defaultMode: "plan" } });
    expect(() => requestSettings(placement)).toThrow(
      'permissions.defaultMode: must be one of ["acceptEdits"], a value outside the measured settings',
    );
    set(files.user, { modelSettings: { "claude-fable-5-1": { maxEffortLevel: "low" } } });
    expect(() => requestSettings(placement)).toThrow(/modelSettings.*maxEffortLevel/);
    set(files.user, { modelSettings: { "claude-fable-5-1": { effortLevel: "max" } } });
    expect(() => requestSettings(placement)).toThrow(
      'modelSettings["claude-fable-5-1"].effortLevel: must be one of',
    );
    set(files.user, { effortLevel: "max" });
    expect(() => requestSettings(placement)).toThrow("effortLevel: must be one of");
  });
});

test("every documented variable is read or refused by name as the census says; an undocumented one under a prefix refuses, one outside rides along", async () => {
  await withScratch((scratch) => {
    const { placement, files, set } = settingsPlacement(scratch);
    // Each at a measured word: the effort variable a level, the tasks switch off, the other two on.
    const measured: Readonly<Record<string, string>> = {
      CLAUDE_CODE_EFFORT_LEVEL: "low",
      CLAUDE_CODE_ENABLE_TASKS: "0",
    };
    for (const name of READ_VARIABLES) {
      set(files.user, { env: { [name]: measured[name] ?? "1" } });
      expect(() => requestSettings(placement), name).not.toThrow();
    }
    for (const name of [...REFUSED_VARIABLES, "CLAUDE_CODE_A_VARIABLE_THE_PAGE_DOES_NOT_NAME"]) {
      set(files.user, { env: { [name]: "1" } });
      expect(() => requestSettings(placement), name).toThrow(`${files.user} sets env.${name}`);
    }
    for (const [name, word] of [
      ["CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS", "yes"],
      ["CLAUDE_CODE_ENABLE_TODO_TOOLS", "true"],
      ["CLAUDE_CODE_ENABLE_TASKS", "false"],
    ] as const) {
      set(files.user, { env: { [name]: word } });
      expect(() => requestSettings(placement), name).toThrow(`env.${name}: must be one of`);
    }
    set(files.user, { env: { FOO: "1", MY_APP_URL: "https://example.com" } });
    expect(requestSettings(placement)).toEqual({
      environment: { FOO: "1", MY_APP_URL: "https://example.com" },
      effort: undefined,
      cap: undefined,
      betasOff: undefined,
      todoTools: undefined,
      tasksOff: undefined,
      denied: { rules: [], names: new Set() },
      mcpServers: { file: files.config, names: new Map() },
      deviceId: "",
      directories: [],
    });
  });
});

// The MCP servers a request reaches are the config file's user scope alone (a stdio server there was measured in
// the fence, GAPS mcp-row-tool), each matched by the form its tools' names carry, a character outside letters,
// digits, `_` and `-` as `_` (the permissions page: `my.server` writes `mcp__my_server__*`): the local scope, the
// config file's entry for the workspace with its servers or its per-project toggles, and the project scope, the
// workspace's .mcp.json, which the harness loads under -p without asking (the MCP page), are unmeasured and refuse
// by file; an entry for another workspace counts for nothing.
test("the config file names its MCP servers in their tool-name form and the device id; two keys of one form, a non-object, the workspace's entry with servers or toggles, and a .mcp.json with servers refuse; another workspace's entry passes", async () => {
  await withScratch((scratch) => {
    const { placement, files, set } = settingsPlacement(scratch);
    const projectFile = join(placement.tree, ".mcp.json");
    const server = { type: "stdio", command: "node", args: ["server.mjs"] };

    expect(requestSettings(placement).mcpServers).toEqual({ file: files.config, names: new Map() });
    set(files.config, {
      userID: "0123",
      mcpServers: { example: server, "my.server": server, "a b": server },
    });
    expect(requestSettings(placement)).toMatchObject({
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
    expect(() => requestSettings(placement)).toThrow(
      `${files.config} names the MCP servers my.server and my_server, whose tools would share the name form my_server`,
    );

    set(files.config, { mcpServers: ["example"] });
    expect(() => requestSettings(placement)).toThrow(
      `${files.config} sets mcpServers to no object`,
    );

    const other = { [join(scratch, "elsewhere")]: { mcpServers: { example: server } } };
    set(files.config, { mcpServers: {}, projects: { ...other, [placement.workspace]: {} } });
    expect(requestSettings(placement).mcpServers).toEqual({ file: files.config, names: new Map() });
    for (const key of ["mcpServers", "disabledMcpServers", "enabledMcpServers"]) {
      const entry = key === "mcpServers" ? { example: server } : ["example"];
      set(files.config, { projects: { [placement.workspace]: { [key]: entry } } });
      expect(() => requestSettings(placement), key).toThrow(
        `${files.config} sets ${key} under projects for this workspace, the local scope`,
      );
    }

    set(files.config, undefined);
    set(projectFile, { mcpServers: {} });
    expect(requestSettings(placement).mcpServers).toEqual({ file: files.config, names: new Map() });
    set(projectFile, { mcpServers: { shared: server } });
    expect(() => requestSettings(placement)).toThrow(
      `${projectFile} names MCP servers, the project scope`,
    );
  });
});

// Measured in the fence (2.1.353 under claude-fable-5-1, one shape per capture) through the user file: a trailing
// separator is not printed, a repeated path prints once, a missing directory prints nothing, and a relative entry
// printed nothing where the fence's cwd held no such directory. The permissions page holds a project file's
// entries for the workspace's trust and a local file's to whether git tracks it, neither measured, so the key
// refuses in either file, an empty list included; the errors page has the harness refuse an automount path
// without looking it up, unmeasured too, as is a dangling link or a file at the path. The settings key is a list,
// so a path with a space in it is one entry. A path missing anywhere (a parent, a leaf under a resolved link) is
// a missing path; a link to a directory is listed under its configured spelling, which no capture verified.
test("the user file's additional directories are resolved, listed once, and kept where a directory stands; a relative, automount, dangling, or file entry refuses, and so does the key in the project or local file", async () => {
  await withScratch((scratch) => {
    const { placement, files, set } = settingsPlacement(scratch);
    const alpha = join(scratch, "alpha");
    const beta = join(scratch, "beta");
    const spaced = join(scratch, "shared docs");
    mkdirSync(alpha);
    mkdirSync(beta);
    mkdirSync(spaced);
    symlinkSync(beta, join(scratch, "to-beta"));
    set(files.user, {
      permissions: {
        additionalDirectories: [
          `${beta}/`,
          alpha,
          spaced,
          beta,
          join(scratch, "missing"),
          join(scratch, "missing", "docs"),
          join(scratch, "to-beta", "docs"),
          join(scratch, "to-beta"),
        ],
      },
    });
    expect(requestSettings(placement).directories).toEqual([
      beta,
      alpha,
      spaced,
      join(scratch, "to-beta"),
    ]);

    set(files.user, { permissions: { additionalDirectories: ["docs/"] } });
    expect(() => requestSettings(placement)).toThrow(
      `${files.user} sets permissions.additionalDirectories with "docs/", a relative path, unmeasured`,
    );
    symlinkSync("/net/example.com/docs", join(scratch, "to-net"));
    symlinkSync(join(scratch, "nowhere"), join(scratch, "dangling"));
    writeFileSync(join(scratch, "a-file"), "");
    symlinkSync(join(scratch, "a-file", "child"), join(scratch, "through-file"));
    for (const [entry, reason] of [
      ["/net/example.com/docs", `"/net/example.com/docs", under /net, a network path`],
      [join(scratch, "to-net"), `"${join(scratch, "to-net")}", under /net, a network path`],
      [
        join(scratch, "dangling"),
        `"${join(scratch, "dangling")}", a dangling link, its target missing or under a file`,
      ],
      [join(scratch, "a-file"), `"${join(scratch, "a-file")}", a file where a directory was named`],
      [
        join(scratch, "through-file"),
        `"${join(scratch, "through-file")}", a dangling link, its target missing or under a file`,
      ],
    ] as const) {
      set(files.user, { permissions: { additionalDirectories: [alpha, entry] } });
      expect(() => requestSettings(placement), entry).toThrow(
        `${files.user} sets permissions.additionalDirectories with ${reason}`,
      );
    }

    set(files.user, undefined);
    set(files.project, { permissions: { additionalDirectories: [] } });
    expect(() => requestSettings(placement)).toThrow(
      `${files.project} sets permissions.additionalDirectories, whose entries wait for the workspace's trust`,
    );
    set(files.project, undefined);
    set(files.local, { permissions: { additionalDirectories: [alpha] } });
    expect(() => requestSettings(placement)).toThrow(
      `${files.local} sets permissions.additionalDirectories, whose entries apply unless git tracks the file or .claude is a link`,
    );
  });
});

// The contract: the workspace's files stand under the placement's tree and are named under the workspace, so an
// entry under the claimed workspace is judged by the tree, whether or not the claim stands on this host, and a
// workspace recorded with a trailing separator maps the same; an entry under the automount root is refused
// however the workspace maps it into the tree.
test("an additional directory under the claimed workspace is kept by what the placement's tree holds and named under the workspace", async () => {
  await withScratch((scratch) => {
    const { placement, files, set } = settingsPlacement(scratch);
    const claim = join(scratch, "claim");
    mkdirSync(join(claim, "docs"), { recursive: true });
    mkdirSync(join(placement.tree, "notes"), { recursive: true });
    const claimed = { ...placement, workspace: claim };
    set(files.user, {
      permissions: {
        additionalDirectories: [join(claim, "notes"), join(claim, "docs"), join(scratch, "alpha")],
      },
    });
    mkdirSync(join(scratch, "alpha"));

    expect(requestSettings(claimed).directories).toEqual([
      join(claim, "notes"),
      join(scratch, "alpha"),
    ]);
    expect(requestSettings({ ...claimed, workspace: `${claim}/` }).directories).toEqual([
      join(claim, "notes"),
      join(scratch, "alpha"),
    ]);
    const elsewhere = { ...placement, workspace: "/home/example/project" };
    set(files.user, {
      permissions: {
        additionalDirectories: ["/home/example/project/notes", "/home/example/project/docs"],
      },
    });
    expect(requestSettings(elsewhere).directories).toEqual(["/home/example/project/notes"]);

    mkdirSync(join(placement.tree, "net", "example.com", "docs"), { recursive: true });
    set(files.user, { permissions: { additionalDirectories: ["/net/example.com/docs"] } });
    expect(() => requestSettings({ ...placement, workspace: "/" })).toThrow(
      `${files.user} sets permissions.additionalDirectories with "/net/example.com/docs", under /net, a network path`,
    );

    // A workspace recorded with a `..` after a link is read as spelled: a configured path is the tree's only when
    // it is spelled under that spelling, never by what the `..` collapses to.
    const repo = join(scratch, "repo");
    mkdirSync(join(repo, "actual", "sub"), { recursive: true });
    mkdirSync(join(repo, "actual", "notes"));
    mkdirSync(join(repo, "docs"));
    symlinkSync(join("actual", "sub"), join(repo, "link"));
    // Spelled by hand: `join` would collapse the `..` that the recorded workspace keeps.
    const spelled = { ...placement, workspace: `${repo}/link/..`, tree: join(repo, "actual") };
    set(files.user, {
      permissions: { additionalDirectories: [join(repo, "docs"), join(repo, "notes")] },
    });
    expect(requestSettings(spelled).directories).toEqual([join(repo, "docs")]);
  });
});

test("a fault names its field in the record grammar, an object key of digits as a key and an array position as an index; a file that is not JSON is refused by its path", async () => {
  await withScratch((scratch) => {
    const { placement, files, set } = settingsPlacement(scratch);
    set(files.project, { env: { "001": 3 } });
    expect(() => requestSettings(placement)).toThrow('env["001"]: must be string');
    set(files.project, { permissions: { deny: ["Bash", 1] } });
    expect(() => requestSettings(placement)).toThrow("permissions.deny[1]: must be string");
    set(files.project, { env: "low" });
    expect(() => requestSettings(placement)).toThrow("env: must be object");
    set(files.project, { modelSettings: { "provider/foo~bar": 3 } });
    expect(() => requestSettings(placement)).toThrow(
      'modelSettings["provider/foo~bar"]: must be object',
    );
    set(files.project, { env: { CLAUDE_CODE_EFFORT_LEVEL: "auto" } });
    expect(() => requestSettings(placement)).toThrow(
      "env.CLAUDE_CODE_EFFORT_LEVEL: must be one of",
    );
    set(files.project, "{");
    expect(() => requestSettings(placement)).toThrow(`${files.project} is not JSON`);
    set(files.project, "[]");
    expect(() => requestSettings(placement)).toThrow(`${files.project} is not a JSON object`);
  });
});

// The permissions page: a rule is a bare tool name or `Tool(content)`; `Tool(*)` and a name with a glob cover a
// whole tool; `mcp__server` covers a server's every tool and `mcp__server__tool` one. The settings page: a rule in
// neither form is skipped with a warning. Of these only a bare built-in name and a command pattern were measured.
test("the three files merge in order for a variable, the user file first, and their deny rules add up, a command pattern counting for nothing; whole-tool, glob, MCP, empty, scoped, and malformed rules refuse", async () => {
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
    const settings = requestSettings(placement);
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

    for (const [rule, form] of [
      ["Bash(*)", "a whole-tool form"],
      ["Web*", "a glob in the tool's name"],
      ["Bash?", "a glob in the tool's name"],
      ["Web[F]etch", "a glob in the tool's name"],
      ["Web?etch(x)", "a glob in the tool's name"],
      ["mcp__server__*", "an MCP rule"],
      ["mcp__docs", "an MCP rule"],
      ["mcp__docs__lookup", "an MCP rule"],
      ["Bash()", "a pattern with empty content"],
      ["Agent(reviewer)", "a scoped rule on Agent, whose listing or reminder the derive renders"],
      ["Skill(deploy)", "a scoped rule on Skill, whose listing or reminder the derive renders"],
      ["Read(./.env)", "a scoped rule on Read, whose listing or reminder the derive renders"],
      [
        "ToolSearch(x)",
        "a scoped rule on ToolSearch, whose listing or reminder the derive renders",
      ],
      ["Bash(ls) x", "a rule in neither documented form"],
      ["Bash(ls) *", "a rule in neither documented form"],
      ["foo bar?", "a rule in neither documented form"],
      ["Bash(*", "a rule in neither documented form"],
      ["foo bar?(x)", "a rule in neither documented form"],
      ["(x)", "a rule in neither documented form"],
      ["", "a rule in neither documented form"],
    ] as const) {
      set(files.local, { permissions: { deny: [rule] } });
      expect(() => requestSettings(placement), rule).toThrow(`${JSON.stringify(rule)}, ${form}`);
    }
  });
});
