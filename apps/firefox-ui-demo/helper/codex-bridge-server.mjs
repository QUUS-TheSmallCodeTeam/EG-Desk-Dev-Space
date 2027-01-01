import { managedBridgeWorker } from './egdesk-managed-bridge.mjs'
import { engineWaitOptionsFromEnv } from './egdesk-engine-wait-status.mjs'
import { stallConfigFromEnv } from './egdesk-engine-stall.mjs'
import { registerConversationForgetters } from './egdesk-conversation-forgetters.mjs'
import { createChatPictureHttpHandler, createChatPictures } from './egdesk-chat-picture.mjs'
import { createServer as createHttpServer } from 'node:http'
import { spawn } from 'node:child_process'
import { writeSync } from 'node:fs' // round 20261215 EXITFIX: graceful-exit watchdog log (flag on only)
import { fingerprintNativeExecutable } from './codex-native-schema-probe.mjs'
import { createCodexProfileAppServers } from './codex-profile-app-servers.mjs'
import { AppServerRpc } from './codex-app-server-rpc.mjs'
import { accountAccessState, normalizeNativeAuth, publicAuthIdentityKey, publicPlanType, usageRefreshDue } from './codex-auth-state.mjs'
import { usageDisplay } from './codex-account-usage.mjs'
import { CodexChatRuntime, TURN_CONTEXT_BUDGET_MS, TURN_CONTEXT_COLD_BUDGET_MS } from './codex-chat-runtime.mjs'
import { createChatEngineAuth } from './codex-bridge-engine-auth.mjs'
import { CODEX_ENGINE_PROFILE_ID, codexDeviceLoginPatch, codexLoginInProgressResponse, codexLoginMode, codexLoginStartParams, createCodexEngineAdapter, describeCodexEngine, isStaleLoginFailure } from './codex-engine-adapter.mjs'
import { EngineRegistry, createEngineStatusEmitter } from './engine-registry.mjs'
import { claudeLoginTerminalCommand, createClaudeEngineStatus, probeClaudeEngine, resolveClaudeExecutable } from './claude-engine-auth.mjs'
import { createClaudeEngineAdapter } from './claude-engine-adapter.mjs'
import { createAntigravityBridgeWiring } from './antigravity-engine-bridge.mjs'
import { isSingleToolMcpEnabled } from './egdesk-mcp-core.mjs'
import { ANTIGRAVITY_ENGINE_PROFILE_ID, isAntigravityEngineEnabled } from './antigravity-engine-auth.mjs'
import { createModelCatalogSync } from './codex-model-catalog.mjs'
import { BrowserToolTransport } from './codex-browser-tool-transport.mjs'
import { createCodexBrowserToolProvider } from './codex-browser-tool-provider.mjs'
import { fixtureBrowserQaFromEnv } from './codex-browser-fixture-qa.mjs'
import { classifyPublicToolError } from './codex-tool-errors.mjs'
import { extractErrorText } from './egdesk-error-text.mjs'
import {
  collectTransitiveDroppedCanvasIds,
  createScreenSnapshotHttp,
  createScreenSnapshotStore,
  entryMatchesDroppedCanvasIds,
  isPrivateOrOpaqueCanvasEntry,
  normalizeCanvasRefId,
} from './egdesk-screen-snapshot.mjs'
import { createAccountAccessTracker, createChatHttpHandler, createComputerControlHttpHandler, createRateLimitSync, createReconnectBackoff, extractVisualBriefCanvasContext, guardBridgeRequest, guardBridgeRoute, readJsonBody, sendJson, setBridgeCors } from './codex-bridge-http.mjs'
import { bridgeBuildState, bridgeFolderId, expectedOverlayBuild, startBridgeBuild, startDeferredBridgeBuild, waitForBridgeBuild } from './egdesk-bridge-build.mjs'
import { createInheritedMcpSync } from './codex-inherited-mcp.mjs'
import { BoundedSseClient, formatSseFrame } from './codex-bridge-sse.mjs'
import { TerminalSessionRegistry } from './terminal-sessions.mjs'
import { createTerminalRunWatch } from './egdesk-terminal-run-watch.mjs'
import { createTerminalStateWatch } from './egdesk-terminal-state-watch.mjs'
import { createGitTargetInspector } from './egdesk-terminal-git-facts.mjs'
import { createOwnToolsWiring } from './egdesk-own-tools-wiring.mjs'
import { createPageToolsWiring } from './egdesk-page-tools-wiring.mjs'
import { createTerminalSessionFactory } from './terminal-platform.mjs'
import { createTerminalHttpHandler } from './terminal-http.mjs'
import { createTerminalOpenUrl } from './egdesk-terminal-open-url.mjs'
import { chatError, publicText } from './codex-chat-values.mjs'
import { createHash, createHmac, randomBytes } from 'node:crypto'
import * as os from 'node:os'
import path from 'node:path'
import { ImmutableContextStore, appDataDirectory } from './egdesk-context-store.mjs'
import { openChatStore } from './egdesk-chat-store.mjs'
import { openProfileStore } from './egdesk-profile-store.mjs'
import { createProfileHttpHandler } from './egdesk-profile-http.mjs'
import { openDeskStore } from './egdesk-desk-store.mjs'
import { openBridgeSettings } from './egdesk-bridge-settings.mjs'
import { DECISION_PROVIDERS, createDecisionBudget, createDecisionClient, decisionProviderFromEnv, decisionTopicRecipient } from './egdesk-decision-client.mjs'
import { decisionCallLogFromEnv, recordDecisionCalls } from './egdesk-decision-call-log.mjs' // u4
import { oneTimeRequest } from './egdesk-one-time-egress.mjs'
import { createFallbackDecisionClient, decisionFallbackEnabled, stampCalibrationProvider } from './egdesk-decision-provider-fallback.mjs' // round l (L102)
import { createDecisionTransport } from './egdesk-decision-transport.mjs'
import { createDecisionRelayHttpHandler, decisionRelayEnabled } from './egdesk-decision-relay.mjs'
import { createDecisionActivity, createDecisionWarmup, warmupConfigFromEnv } from './egdesk-decision-warmup.mjs'
import { createGeminiTierCredentialStore, openDecisionCredentialStore, validDecisionApiKey } from './egdesk-decision-credential.mjs'
import { createDecisionProviderUi, decisionProviderUiEnabled } from './egdesk-decision-provider-ui.mjs'
import { applyUpperBundle, describeUpperBundle, hudRoutingCapability, modeGatedClient as modeGatedClientBase } from './egdesk-upper-bundle.mjs'
import { createQaTalkLog, qaTalkLogOn, qaTimedClient } from './egdesk-qa-talk-log.mjs'
import { createScreenRecordingService } from './egdesk-screen-recording.mjs'
import { createTrackpadThreeFingerService } from './egdesk-trackpad-three-finger.mjs' // 임시 이름 (lane WHEEL3F)
import { createRecordingTimelineService } from './egdesk-recording-timeline.mjs' // Lane P6c (임시 이름: EGDESK_RECORDING_TIMELINE, default off)
import { createBrowserToolService } from './egdesk-browser-tool-runtime.mjs'
import { procedureFlagOn } from './egdesk-browser-procedure.mjs'
import { createProcedureService } from './egdesk-browser-procedure-service.mjs'
import { createAgentWikiRuntime, createAgentWikiHttpHandler } from './agent-wiki-runtime.mjs'
import { createProcedureHttp } from './egdesk-browser-procedure-http.mjs'
import { procedureAutoOn } from './egdesk-browser-procedure-auto-store.mjs'
import { createRecordingDrafts } from './egdesk-recording-to-procedure.mjs'
import { PROCEDURE_TALK_TOOL_NOTE, createProcedureTalk, procedureTalkOn } from './egdesk-procedure-talk.mjs'
import { openDiskActJournal } from './egdesk-browser-procedure-disk-journal.mjs'
import { PERSONAL_FLAGS_FILE, applyPersonalFlags, describePersonalFlags } from './egdesk-personal-flags.mjs'
import { openDecisionBudgetStore } from './egdesk-decision-budget-store.mjs'
import { openCalibrationLog } from './egdesk-decision-calibration-log.mjs'
import { openBriefingBindings } from './egdesk-briefing-bindings.mjs'
import { createWikiAdapter, openWikiWrites } from './egdesk-wiki-adapter.mjs'
import { createWikiAgentMemory, directAgentOf, wikiAgentReadOn, wikiOfEveryAgent } from './egdesk-wiki-agent-read.mjs'
import { createNunchiConfig } from './egdesk-nunchi-runtime.mjs'
import { resolveBridgePorts, appServerWsUrl } from './egdesk-bridge-ports.mjs'
import { createUserGuidanceHttpHandler } from './egdesk-user-guidance.mjs'
import { createTurnMemoryConfig, turnMemoryFlagsFromEnv } from './egdesk-turn-memory-wiring.mjs'
import { createBrowserEntryConfig } from './egdesk-browser-entry-wiring.mjs'
import { createDecisionGeminiTier, createDecisionHttpHandler, decisionGeminiTierEnabled } from './egdesk-decision-http.mjs'
import { createBoardPresentationHttpHandler } from './egdesk-board-presentation-http.mjs'
import { createVisualBriefStore } from './egdesk-brief-store.mjs'
import { createVisualBriefHttpHandler } from './egdesk-brief-http.mjs'
import { sanitizeCanvasContext } from '../overlay/resources/EGDeskTextSanitizer.sys.mjs'
import { createDeskToolsHttpHandler } from './egdesk-desk-tools-http.mjs'
import { createEarlierDesk } from './egdesk-desk-earlier.mjs'
import { OWNER_HOST_ID, openVpcSessionRegistry, VPC_FORBIDDEN_SCOPES } from './egdesk-vpc-session.mjs'
import { resolveVpcOntologySource } from './egdesk-vpc-ontology-bridge.mjs'
import { isAuthOpaqueUrl } from './egdesk-auth-opaque.mjs'
import { createOwnerResourceBroker } from './egdesk-resource-broker.mjs'
import { createVpcHttpHandler } from './egdesk-vpc-http.mjs'
import { briefingDeps } from './egdesk-briefing-engine.mjs'
import { createWorkPlacement, createWorkPlacementHttpHandler } from './egdesk-work-placement.mjs'
import { createHudRouting, createHudRoutingHttpHandler } from './egdesk-hud-routing.mjs'
import { createRoomAccountHttpHandler } from './egdesk-room-account-http.mjs'
import { createPresenceMirror, createPresenceMirrorHttpHandler, createRunRequesters, createRunRequesterHttpHandler, createRunRequesterReadHttpHandler } from './egdesk-presence-mirror.mjs'
import { createWindowWatch } from './egdesk-heartbeat.mjs'
import { collectDecisionCandidates } from './egdesk-decision-candidates.mjs'
import { MemoryEvidenceStore } from './egdesk-memory-evidence.mjs'
import { createMemoryEvidenceHttpHandler } from './egdesk-memory-http.mjs'
import { MAX_ENGINE_PROFILES, openEngineProfiles } from './egdesk-engine-profiles.mjs'
import { createEngineProfilesHttpHandler } from './egdesk-engine-profiles-http.mjs'
import { createDeskHttpHandler } from './egdesk-desk-http.mjs'
import { placeTopicsGraphEnabled, syncPlaceGraph } from './egdesk-place-topics-graph.mjs'
import { createPortableHttpHandler } from './egdesk-portable-http.mjs'
import { createBoardAgentAskService } from './egdesk-board-agent-ask.mjs'
import { createBoardAgentAskHttpHandler } from './egdesk-board-agent-ask-http.mjs'
import { selectBoardAgentContext } from './egdesk-board-agent-context.mjs'
import { createBoardAgentDraftTransport, BOARD_AGENT_DRAFT_INSTRUCTIONS, BOARD_AGENT_DRAFT_REPLY_STYLES } from './egdesk-board-agent-draft.mjs'
import { createBoardAgentDraftConfigReader } from './egdesk-board-agent-draft-config.mjs'
import { createContextAttachmentProvider, createManagedDraftProvider } from './egdesk-portable-providers.mjs'
import { NativeReaderClient } from './egdesk-native-reader.mjs'
import { ClaudeReaderClient, estimateClaudeReaderInput } from './egdesk-claude-reader.mjs'
import { createClaudeReaderEvidence } from './egdesk-claude-capacity.mjs'
import { createClaudeProcessBudget } from './egdesk-claude-limits.mjs'
import { ContextRuntime } from './egdesk-context-runtime.mjs'
import { createContextHttpHandler } from './egdesk-context-http.mjs'
import { buildCodexAppServerLaunch, capabilitiesOf, cleanupActiveAsyncProbesSync, createNativeCapabilityCache, engineEndingWithBridge, inspectNativeCapabilities, inspectNativeCapabilitiesAsync, preflightOwnedAppServer, recheckUnfinishedCapabilities, resolveCodexExecutable, NATIVE_SCHEMA_VERSION } from './egdesk-native-capabilities.mjs'
import { createSlotReadiness, isProfileSlot } from './egdesk-slot-readiness.mjs'
import { browserSchemaReady } from './egdesk-claude-browser-route.mjs' // u5 (U19): a Claude turn's Browser tools are judged by Claude's readiness, not the Codex slot's
import { createProfileReaders } from './egdesk-profile-readers.mjs'
import { createProfileAccessFailures } from './egdesk-profile-access.mjs'
import { createEGDeskFileMount, requireEGDeskNodeRuntime } from './egdesk-file-mount.mjs'
import { agentMultiSearchOn, agentProjectsOn, agentSidePlaceOn } from './egdesk-file-http.mjs'
import { boardMultiCollabOn } from './egdesk-board-multi-collab.mjs'
import { agentRemindersOn, createAgentReminderService } from './egdesk-agent-reminders.mjs'
import { createAgentReminderHttpHandler } from './egdesk-agent-reminder-http.mjs'
import { createSystemResourceMonitor } from './system-resource-monitor.mjs'
import { createResourceUtilizationHttpHandler } from './resource-utilization.mjs'
import {
  buildOntologyResourceNodes,
  createLocalQuotaWindowStore,
  extractBridgeQuotas,
  extractBridgeTelemetry,
  sampleDarwinActiveMemoryRatio,
} from './resource-utilization.mjs'
import { createLocalCapacity } from './egdesk-local-capacity.mjs'
import { WORKFLOW_OWNER, openWorkflowRuntime } from './egdesk-workflow-runtime.mjs'
import { describeOpenBrowserAwaits } from './egdesk-await-router.mjs'
import { createPlanToolProvider } from './egdesk-plan-tool-provider.mjs'
import { createAnnotationToolProvider } from './egdesk-annotation-tool-provider.mjs'
import { openOntologyStore } from './egdesk-ontology-store.mjs'
import { createWikiReader } from './egdesk-ontology-wiki-reader.mjs'
import { createMembrainOntology } from './egdesk-membrain-ontology.mjs'
import { createTalkResults, talkResultsOn } from './egdesk-talk-results.mjs'
import { createSettingsTalk } from './egdesk-chat-settings-talk.mjs'
import { createBoardBindTalk } from './egdesk-board-bind-talk.mjs'
import { createBoardMembershipTalk } from './egdesk-board-membership-talk.mjs'
import { createShowByTalk } from './egdesk-show-by-talk.mjs'
import { createBoardOpenTalk } from './egdesk-board-open-talk.mjs'
import { createMemoryFlowTalk } from './egdesk-memory-flow-talk.mjs'
import { createMemoryShowTalk } from './egdesk-memory-show-talk.mjs'
import { createMemoByTalk } from './egdesk-memo-by-talk.mjs'
import { createTalkUndoLayout } from './egdesk-talk-undo-layout.mjs'
import { createRunProjectTalk } from './egdesk-run-project-talk.mjs'
import { seedScopeFromEnv } from './egdesk-ontology-seed-scope.mjs'
import { createDreamCandidateSelector, createDreamGate } from './egdesk-membrain-dream-gate.mjs'
import { committedLabels } from './egdesk-host-compaction.mjs'
import { createDream, DREAM_QUESTION_TEXT } from './egdesk-membrain-dream.mjs'
import { memoryUpkeepOn } from './egdesk-memory-expiry.mjs'
import { createMemoryUpkeep, followConnectedFolders } from './egdesk-memory-upkeep.mjs'
import { TURN_READ_FLAG, createOntologyTurnRead } from './egdesk-ontology-turn-read.mjs'
import { agentScopeOn } from './egdesk-ontology-agent-scope.mjs'
import { createOntologyHttpHandler, ontologyHealth, openBoundOntologyStore, ontologyStoragePaths, readOntologyProfileBinding } from './egdesk-ontology-http.mjs'
import { introspectDatabases, storeFilesIn } from './egdesk-db-introspect.mjs'
import { loadScreenMapFile, resolveSourceRoot, screenCodeAreaEnabled, screenContextEnabled, screenTwoStepEnabled } from './egdesk-screen-context.mjs'
import { inspectSqliteRuntime } from './egdesk-sqlite-runtime.mjs'
import { createHostAgent, resolveHostAgentExecutable } from './egdesk-host-agent.mjs'
import { createHostControl, createHostControlHttpHandler } from './egdesk-host-control.mjs'
import { createComputerObserveWiring } from './egdesk-computer-observe-wiring.mjs'
import { BROWSER_STEP_FRAME_TYPE, browserStepsUiMode, createBrowserStepsChannel } from './egdesk-browser-steps-channel.mjs'
import { windowLogRoomName, windowLogRunRoomName } from './egdesk-ontology-window-log.mjs'
import { createCodeMapBridge, createCodeMapToolProvider, isCodeMapRustEnabled, trackCodeMapRoots } from './egdesk-codemap-bridge.mjs'
import { codeMapConceptText, reconcileCodeLinksForFiles } from './egdesk-ontology-codemap-sync.mjs'
// Lane GAP (EGDESK_DESIGN_ARRANGE_GAP, default off): 'on' is 24 screen pixels, a whole number 16~48 is itself, anything else is off. Same rule as overlay/resources/EGDeskArrangeGap.sys.mjs parseArrangeGapFlag.
const parseArrangeGapFlag = value => value === 'on' ? 24 : typeof value === 'string' && /^[1-9][0-9]$/.test(value) && Number(value) >= 16 && Number(value) <= 48 ? Number(value) : null
// 임시 이름 (Lane GRIP50, EGDESK_N3OPT_LOWZOOM_GRIP_HYBRID_THRESHOLD, 미설정 시 생략 -> 기본 0.405 불변): 0.05~0.99 범위의 소수만 허용. Same rule as overlay/resources/EGDeskCardChromeLayer.sys.mjs parseLowZoomHybridThresholdFlag.
const parseLowZoomGripHybridThreshold = value => typeof value === 'string' && /^0?\.\d+$/.test(value.trim()) && Number(value.trim()) >= 0.05 && Number(value.trim()) <= 0.99 ? Number(value.trim()) : null
// D1 (W1-W5), D2 (W6, S11), D3 (W9, W10, W14, W15), D4a, Z-C2, Z-DESIGN-B4, Z-DESIGN-V3, Z-DESIGN-V4, Z-FLAG-W1, Z-FLAG-W2, and Z-FLAG-W3 default-on flags: enabled when unset or not explicitly 'off', '0', 'false', 'no', or 'disabled' (case-insensitive, trimmed).
const isDefaultOnFlag = value => !['off', '0', 'false', 'no', 'disabled'].includes(String(value ?? '').trim().toLowerCase())

// Ignore prerelease variables; do not pass them on in direct bridge launches.
for (const name of Object.keys(process.env)) {
  if (/^EGDESK_BOARD_AGENT_DRAFT_(API_KEY|MODEL)$/i.test(name)) delete process.env[name]
}

// u1: EGDESK_UPPER=on switches the conversation path's turn-judgment developer flags on together (helper/egdesk-upper-bundle.mjs); a flag set explicitly keeps its value. Default off.
// This runs before anything below reads a flag. It sets developer flags only: the Decision model stays the person's setting (mode 끔/기록만/사용 and a saved key).
// 2026-11-26 (owner: "항상 킴으로 마치 내 개인 설정 하듯"): the person's saved feature flags (<data>/settings/egdesk-personal-flags.json) fill the flags the launch
// did not set, before the bundle reads them. An explicit environment value wins; no file, no effect (helper/egdesk-personal-flags.mjs).
const managedWorker = managedBridgeWorker()
if (managedWorker?.ready === false) process.exit(0)

const personalFlags = applyPersonalFlags(process.env, path.join(appDataDirectory(), 'settings', PERSONAL_FLAGS_FILE))
if (personalFlags.applied.length || personalFlags.kept.length) console.log(`[egdesk-codex-bridge] ${describePersonalFlags(personalFlags)}`)
const upperBundle = applyUpperBundle(process.env)
if (upperBundle.on) console.log(`[egdesk-codex-bridge] ${describeUpperBundle(upperBundle)}`)
const nodeRuntime = requireEGDeskNodeRuntime()

// EGDESK_BRIDGE_PORT / EGDESK_APP_SERVER_PORT (1024-65535) move the two ports; unset keeps 39218 / 39219 (helper/egdesk-bridge-ports.mjs).
const { bridge: BRIDGE_PORT, appServer: APP_SERVER_PORT } = resolveBridgePorts(process.env)
const APP_SERVER_WS_URL = appServerWsUrl(APP_SERVER_PORT)
const appServerLaunch = buildCodexAppServerLaunch({ env: process.env, listen: APP_SERVER_WS_URL })
const BRIDGE_PROTOCOL_VERSION = 1
const PROVIDER_ID = 'codex'
// Hash of the helper modules this process loaded, read once at start, so the
// overlay can tell a bridge left running on older source (/v1/state bridge).
const bridgeBuild = startBridgeBuild()

const clients = new Set()

let appServerProcess = null
let appServerSocket = null
let appServerReady = false
let reconnectTimer = null
const appServerBackoff = createReconnectBackoff()
let loginPollTimer = null
let rpc = null
let accountAccessEpoch = 0
let nativeCapabilities = { executable: null, version: null, schemaVersion: NATIVE_SCHEMA_VERSION, schemaMatch: false, experimentalApi: true, dynamicTools: false, readerReadOnly: false, qaReadOnly: false }
let launchConfigBlocked = false
let nativePreflight = {
  status: appServerLaunch.hasOverrides ? 'pending' : 'inherited',
  configuredModel: appServerLaunch.configuredModel, configuredEffort: appServerLaunch.configuredEffort,
  effectiveModel: null, effectiveEffort: null,
}
let memoryIsolation = { status: appServerLaunch.disableMemories ? 'pending' : 'not-requested', feature: 'memories' }

const authState = {
  isLoggedIn: false,
  authMode: null,
  accountId: null,
  accountEmail: null,
  planType: null,
  rateLimits: null,
  identityStatus: 'unknown',
  identityBasis: null,
  lastRefresh: null,
  source: 'app-server',
  statusText: 'Login required',
  loginInProgress: false,
  authSessionId: null,
  authUrl: null,
  verificationUrl: null,
  userCode: null,
  callbackUrl: null,
  loginMode: 'browser',
  requiresOpenaiAuth: true,
  loginError: null,
  accessFailure: null,
}

let recordingTimeline = null // Lane P6c (임시 이름: EGDESK_RECORDING_TIMELINE, default off)
const SAFE_AUTH_MODE_RE = /^[A-Za-z0-9._-]{1,64}$/
const SAFE_LOGIN_ID_RE = /^[^\u0000-\u001f\u007f]{1,256}$/
const MAX_WS_RPC_BYTES = 32 * 1024 * 1024
const MAX_SSE_CLIENTS = 32
const BUILTIN_ROUTE_METHODS = Object.freeze({
  '/events': 'GET',
  '/health': 'GET',
  '/system/resources': 'GET',
  '/v1/state': 'GET',
  '/auth/status': 'GET',
  '/auth/start': 'POST',
  '/auth/cancel': 'POST',
  '/auth/signout': 'POST',
  '/browser-tool/respond': 'POST',
  '/engines/claude/refresh': 'POST',
  '/engines/claude/login-command': 'GET',
  '/engines/claude/api-key-env': 'GET, POST',
})
const clampHttpErrorStatus = (value, fallback) => (Number.isInteger(value) && value >= 400 && value <= 599 ? value : fallback)
function safeHttpLoginUrl(value) {
  if (typeof value !== 'string' || !value || value.length > 4096 || /[\u0000-\u001f\u007f]/.test(value)) return null
  try {
    const parsed = new URL(value)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.toString() : null
  } catch { return null }
}
function broadcast(event, chatProtocol = 0) {
  // a1 (L1): a Browser step frame goes out only while EGDESK_BROWSER_STEPS_UI=on, checked again here (display only)
  if (event?.type === BROWSER_STEP_FRAME_TYPE && !(event = browserSteps.gate(event))) return
  if (event?.type === 'recording') void recordingTimeline?.onRecordingEvent?.(event)
  else if (event?.type === BROWSER_STEP_FRAME_TYPE) recordingTimeline?.onChatEvent?.(event)
  let payload
  try { payload = formatSseFrame('codex', event) } catch { return }
  for (const client of clients) {
    if (chatProtocol && client.chatProtocol !== chatProtocol) continue
    client.send(payload)
  }
}

// a1 (L1): Browser task step lines for Chat and the Card (developer flag EGDESK_BROWSER_STEPS_UI, default off); the runtime
// reports through decisionContext.browserSteps.publish(step). See egdesk-browser-steps-channel.mjs.
const browserSteps = createBrowserStepsChannel({ mode: () => browserStepsUiMode(), broadcast: frame => broadcast(frame, 2) })

function emitAuthStatus() {
  broadcast({
    type: 'auth.status',
    v: BRIDGE_PROTOCOL_VERSION,
    provider: PROVIDER_ID,
    status: authSnapshot(),
    ts: Date.now(),
  })
}

function emitAuthLifecycle(phase, details = {}) {
  broadcast({
    type: 'auth.lifecycle',
    v: BRIDGE_PROTOCOL_VERSION,
    provider: PROVIDER_ID,
    phase,
    status: authSnapshot(),
    details,
    ts: Date.now(),
  })
}

const nativeRespond = (id, result, error) => {
  if (!rpc) throw chatError('BRIDGE_OFFLINE', 'Codex app-server is offline', 503)
  rpc.respond(id, result, error)
}
const dataDir = appDataDirectory()
const sqliteRuntime = inspectSqliteRuntime()
let ontologyBinding = null
let ontologyStore = null
try { ontologyBinding = readOntologyProfileBinding(process.env.EGDESK_FIREFOX_PROFILE) }
catch { console.error('[egdesk-codex-bridge] ontology profile binding unavailable') }

// Only the launcher's verified Firefox profile can select this local DB. A
// failed first migration leaves the baseline and imported data intact for retry.
// An already initialized DB never reads or imports the seed again.
function ensureOntologyStore() {
  if (!ontologyBinding || ontologyStore) return ontologyStore
  try {
    ontologyStore = openBoundOntologyStore({ binding: ontologyBinding, dataDir, openStore: options => openOntologyStore({ ...options, correctedValues: () => process.env.EGDESK_MEMBRAIN_CONFLICT === 'on' && process.env.EGDESK_MEMBRAIN_CORRECTED_VALUES === 'on' }), seedScope: seedScopeFromEnv() })
  } catch {
    console.error('[egdesk-codex-bridge] ontology storage unavailable; original data retained')
  }
  return ontologyStore
}
ensureOntologyStore()
const systemResourceMonitor = createSystemResourceMonitor({
  profilePath: dataDir,
  ...(isDefaultOnFlag(process.env.EGDESK_IDLE_QUIET_POLLING) ? { idleQuietPolling: true, hasActiveClients: () => clients.size > 0 } : {}), // EGDESK_IDLE_QUIET_POLLING (default on)
})
const localCapacity = createLocalCapacity({ monitor: systemResourceMonitor })
let chatStore = null
let chatStoreError = null
try {
  chatStore = openChatStore({ dataDir: path.join(dataDir, 'chat'), ownerScope: 'local-desktop-v1' })
} catch (error) {
  chatStoreError = publicText(extractErrorText(error), 1000) || 'Local chat storage failed to open'
  console.error('[egdesk-codex-bridge] local chat storage unavailable:', chatStoreError)
}
// Agent profiles are local data like chat history: a failure leaves Chat and
// the bridge running, and profile routes answer 503.
let profileStore = null
let profileStoreError = null
try {
  // Flag EGDESK_BOARD_MULTI_COLLAB (default off): an Agent may be saved with the Antigravity engine too.
  if (boardMultiCollabOn()) profileStore = openProfileStore({ dataDir: path.join(dataDir, 'chat'), ownerHash: 'local-desktop-v1', antigravityProfiles: true })
  else profileStore = openProfileStore({ dataDir: path.join(dataDir, 'chat'), ownerHash: 'local-desktop-v1' })
  profileStore.seedTemplates()
} catch (error) {
  profileStoreError = publicText(extractErrorText(error), 1000) || 'Local profile storage failed to open'
  console.error('[egdesk-codex-bridge] local profile storage unavailable:', profileStoreError)
}
// RT-07/CTX-01/CTX-02 Desk recovery journal and saved Board revisions. A
// failure leaves the bridge running; /v1/desk and /v1/boards answer 503 and
// the screen keeps its preference values.
let deskStore = null
let deskStoreError = null
try {
  deskStore = openDeskStore({ dataDir: path.join(dataDir, 'desk'), ownerScope: 'local-desktop-v1' })
} catch (error) {
  deskStoreError = publicText(extractErrorText(error), 1000) || 'Local Desk storage failed to open'
  console.error('[egdesk-codex-bridge] local Desk storage unavailable:', deskStoreError)
}
// CU-01: settings the user chose that outlive a restart (computer control).
// Never throws; a broken file is set aside and logged, and the bridge starts
// with defaults (computerControl.persisted then tells the screen).
const bridgeSettings = openBridgeSettings({ dataDir: path.join(dataDir, 'settings') })
// Decision model (DECISION_MODEL_CONTEXT_SETUP.md): the OpenAI key lives in its
// own 0600 file in the same private settings directory (never in .egdesk
// exports); the mode is the bridge setting decisionContext ('off' unless chosen).
// No local monthly cap until the owner picks one (§5.4). Never throws. The
// month's input-token tally (and a cap, once chosen) is kept in its own 0600
// file beside the key so a restart does not reset the local guard; the key is
// never written there.
// Provider (temporary name EGDESK_DECISION_PROVIDER=gemini; default openai = unchanged behavior). The key store, client, send-target binding and
// Board client all follow the same provider; each provider has its own key file. EGDESK_GEMINI_DECISION_KEY_FILE (temporary name) may point at a
// file with a GEMINI_API_KEY=... line (default <data>/settings/gemini-decision-key.txt), used only while no Gemini key is saved in the store.
const decisionProviderUiOn = decisionProviderUiEnabled(process.env) // round l (L121, flag EGDESK_DECISION_PROVIDER_UI=on, default off): provider status line and per-provider key save/clear; a Gemini key file then wins and is never overwritten
const decisionGeminiTierOn = decisionGeminiTierEnabled(process.env) // Z-GEMINI-DUAL-KEY (flag EGDESK_DECISION_GEMINI_TIER=on, default off): paid/free dual Gemini key slots with fail-closed manual switching
const geminiKeyFile = process.env.EGDESK_GEMINI_DECISION_KEY_FILE || null
const geminiFreeStore = decisionGeminiTierOn ? openDecisionCredentialStore({ dataDir: path.join(dataDir, 'settings'), provider: 'gemini',
  keyFile: geminiKeyFile, keyFileName: 'gemini-decision-key.txt', keyFilePriority: decisionProviderUiOn || decisionGeminiTierOn }) : null
const geminiPaidStore = decisionGeminiTierOn ? openDecisionCredentialStore({ dataDir: path.join(dataDir, 'settings'), provider: 'gemini_paid',
  keyFile: null, keyFileName: null, keyFilePriority: false }) : null
const geminiTierStore = decisionGeminiTierOn ? createGeminiTierCredentialStore({ paidStore: geminiPaidStore, freeStore: geminiFreeStore,
  getTier: () => bridgeSettings.decisionGeminiTier.tier }) : null
const decisionProvider = decisionProviderFromEnv(process.env, { hasGeminiKey: () => (geminiTierStore ?? openDecisionCredentialStore({ dataDir: path.join(dataDir, 'settings'), provider: 'gemini',
  keyFile: geminiKeyFile, keyFileName: 'gemini-decision-key.txt' })).getApiKey() !== null }) // L110: the key is only tested for presence, and only with EGDESK_DECISION_PROVIDER_AUTO=on
const decisionCredentials = openDecisionCredentialStore({ dataDir: path.join(dataDir, 'settings'), provider: decisionProvider,
  keyFile: geminiKeyFile, keyFileName: 'gemini-decision-key.txt', keyFilePriority: decisionProviderUiOn,
  ...(decisionGeminiTierOn && decisionProvider === 'gemini' ? { existingStore: geminiTierStore } : {}) })
const decisionEndpoint = DECISION_PROVIDERS[decisionProvider].endpoint
const decisionBudgetStore = openDecisionBudgetStore({ dataDir: path.join(dataDir, 'settings') })
// Content-free threshold-calibration record (canon 5.3): numbers and closed words only, own 0600 file, never exported.
const decisionCalibrationLogBase = openCalibrationLog({ dataDir: path.join(dataDir, 'settings') })
const decisionBudget = createDecisionBudget({ monthlyInputTokenCap: decisionBudgetStore.state?.cap ?? null, initial: decisionBudgetStore.state,
  onChange: state => { decisionBudgetStore.save(state) } })
const recipientForDecisionKey = (key, endpoint, model) => decisionTopicRecipient(key, decisionCredentials.savedAt(), endpoint ?? decisionEndpoint, model)
// One keep-alive transport for the single Decisions endpoint (never retries; see egdesk-decision-transport.mjs).
const decisionTransport = createDecisionTransport()
// Idle warm-up (c18; developer flag EGDESK_DECISION_WARMUP=advisory|on, default off; helper/egdesk-decision-warmup.mjs). Off: the client's fetch is the
// transport itself and nothing below exists. On or advisory: every Decisions request is noted (times only) so that "the last request was N
// minutes ago" is known for any kind of request, and one fixed content-free request may be sent when a composer is used or a turn starts.
const decisionWarmupConfig = warmupConfigFromEnv(process.env)
const decisionActivity = decisionWarmupConfig.mode === 'off' ? null : createDecisionActivity({ idleMs: decisionWarmupConfig.idleMs })
const decisionMainClient = createDecisionClient({ provider: decisionProvider, getApiKey: () => decisionCredentials.getApiKey(), budget: decisionBudget, recipientForKey: recipientForDecisionKey,
  fetchImpl: decisionActivity ? decisionActivity.wrap(decisionTransport.fetch) : decisionTransport.fetch })
// Round l (L102, flag EGDESK_DECISION_FALLBACK=on, default off): the other provider's key is read at the same time (its own file, unchanged format) and asked once
// when the main provider cannot answer; its answer is judged with its own settings (egdesk-decision-provider-fallback.mjs). Off: none of this exists and decisionClientBase is the plain client.
const decisionFallbackOn = decisionFallbackEnabled(process.env)
const decisionOtherProvider = decisionProvider === 'gemini' ? 'openai' : 'gemini'
const decisionOtherStore = (decisionFallbackOn || decisionProviderUiOn) ? openDecisionCredentialStore({ dataDir: path.join(dataDir, 'settings'), provider: decisionOtherProvider,
  keyFile: decisionOtherProvider === 'gemini' ? geminiKeyFile : null, keyFileName: 'gemini-decision-key.txt', keyFilePriority: decisionProviderUiOn,
  ...(decisionGeminiTierOn && decisionOtherProvider === 'gemini' ? { existingStore: geminiTierStore } : {}) }) : null
const decisionOtherCredentials = decisionFallbackOn ? decisionOtherStore : null
const decisionConfigured = () => decisionCredentials.getApiKey() !== null || (decisionOtherCredentials !== null && decisionOtherCredentials.getApiKey() !== null)
const decisionClientBase = !decisionFallbackOn ? decisionMainClient : createFallbackDecisionClient({
  main: { provider: decisionProvider, client: decisionMainClient, hasKey: () => decisionCredentials.getApiKey() !== null },
  other: { provider: decisionOtherProvider, hasKey: () => decisionOtherCredentials.getApiKey() !== null,
    client: createDecisionClient({ provider: decisionOtherProvider, getApiKey: () => decisionOtherCredentials.getApiKey(), budget: decisionBudget,
      recipientForKey: (key, endpoint, model) => decisionTopicRecipient(key, decisionOtherCredentials.savedAt(), endpoint ?? DECISION_PROVIDERS[decisionOtherProvider].endpoint, model),
      fetchImpl: decisionTransport.fetch }) } })
// u4: developer flag EGDESK_DECISION_CALL_LOG=on (default off): every decision call is noted as a closed row (kind, start/end ms, input and cached tokens, outcome) around THE client; off, this is the client itself
const decisionCallLog = decisionCallLogFromEnv(process.env)
const decisionClient = recordDecisionCalls(decisionClientBase, decisionCallLog)
// For a request whose screen named one company before the person said yes: the main provider alone, never the other one (fallback).
const decisionNamedClient = recordDecisionCalls(decisionMainClient, decisionCallLog)
// Round o (fixready): the same two facts modeGatedClient checks; the by-talk flows apply nothing while this is false.
const decisionUsable = () => { try { const mode = bridgeSettings.decisionContext.mode; return (mode === 'on' || mode === 'advisory') && decisionConfigured() === true } catch { return false } }
// Wave 46: foreground visual audit (`POST /v1/desk/visual-audit`) decision client resolver.
// Uses the active configured decision client when configured; otherwise lazily resolves a
// Gemini Decision 2 (`gemini-decision-2`) client when a Gemini key is present in settings or
// GEMINI_API_KEY (without flipping global default-off provider flags). Only 'on' ('사용')
// sends visual audit requests outside; 'off' (or never chosen) and 'advisory' ('기록만') send nothing.
let visualAuditGeminiStore = null
let visualAuditGeminiClient = null
function readSavedGeminiKey() {
  if (decisionGeminiTierOn && geminiTierStore) return geminiTierStore.getApiKey()
  if (decisionOtherStore && decisionOtherProvider === 'gemini') {
    const otherKey = decisionOtherStore.getApiKey()
    if (otherKey) return otherKey
  }
  if (!visualAuditGeminiStore || visualAuditGeminiStore.getApiKey() === null) {
    visualAuditGeminiStore = openDecisionCredentialStore({
      dataDir: path.join(dataDir, 'settings'),
      provider: 'gemini',
      keyFile: geminiKeyFile,
      keyFileName: 'gemini-decision-key.txt',
      keyFilePriority: decisionProviderUiOn,
    })
  }
  return visualAuditGeminiStore.getApiKey()
}
function readVisualAuditGeminiKey() {
  const savedKey = readSavedGeminiKey()
  if (savedKey) return savedKey
  if (!decisionGeminiTierOn && typeof process.env.GEMINI_API_KEY === 'string') {
    const envKey = process.env.GEMINI_API_KEY.trim()
    if (validDecisionApiKey(envKey)) return envKey
  }
  return null
}
function isVisualAuditDecisionOff() {
  try {
    return bridgeSettings.decisionContext.mode !== 'on'
  } catch {
    return true
  }
}
function resolveVisualAuditDecisionClient() {
  if (isVisualAuditDecisionOff()) return null
  if (decisionConfigured()) return decisionClient
  return resolveGeminiOnlyDecisionClient()
}
function resolveGeminiOnlyDecisionClient() {
  if (readVisualAuditGeminiKey() === null) return null
  if (!visualAuditGeminiClient) {
    const baseGeminiClient = createDecisionClient({
      provider: 'gemini',
      getApiKey: () => readVisualAuditGeminiKey(),
      budget: decisionBudget,
      recipientForKey: (key, endpoint, model) => decisionTopicRecipient(
        key,
        (decisionGeminiTierOn
          ? geminiTierStore?.savedAt()
          : (decisionOtherProvider === 'gemini' ? decisionOtherStore?.savedAt() : visualAuditGeminiStore?.savedAt())) ?? 0,
        endpoint ?? DECISION_PROVIDERS.gemini.endpoint,
        model,
      ),
      fetchImpl: decisionActivity ? decisionActivity.wrap(decisionTransport.fetch) : decisionTransport.fetch,
    })
    visualAuditGeminiClient = recordDecisionCalls(baseGeminiClient, decisionCallLog)
  }
  return visualAuditGeminiClient
}
// Developer-only flag EGDESK_TALK_JUDGMENT_LOG=on (default off, round p lane TALKQA; not a capability): every talk flow below gets a `log` callback that writes one closed stderr line per judgment (helper/egdesk-qa-talk-log.mjs). Off: no callback, no wrapper.
const qaTalkOpt = qaTalkLogOn() ? { log: createQaTalkLog() } : {}
const modeGatedClient = (client, gate) => (qaTalkLogOn() ? qaTimedClient(modeGatedClientBase(client, gate)) : modeGatedClientBase(client, gate))
// The dev-wiki relay's thresholds were measured with gemini-decision-2, so it asks Gemini or nobody: the main client when that is the provider, else the Gemini-only client above.
// Either way with a key the person saved in EG-Desk (the Gemini-only client reads it first); one that is only in GEMINI_API_KEY is for the visual audit, not for other programs.
function resolveDecisionRelayClient() {
  if (decisionProvider !== 'gemini') return readSavedGeminiKey() ? resolveGeminiOnlyDecisionClient() : null
  return decisionCredentials.getApiKey() === null ? null : decisionNamedClient
}
// Flag EGDESK_DECISION_RELAY=on (default off): POST /v1/decision/select for other local programs (helper/egdesk-decision-relay.mjs). Off: no handler, the path stays a 404.
const handleDecisionRelayHttp = !decisionRelayEnabled(process.env) ? null : createDecisionRelayHttpHandler({
  client: resolveDecisionRelayClient, mode: () => bridgeSettings.decisionContext.mode, port: BRIDGE_PORT })
// L121: the settings screen's provider block; each provider's key is checked by that provider's own client (the key is passed in, never read from a store here)
const decisionProviderUi = !decisionProviderUiOn ? null : (() => {
  const checker = provider => createDecisionClient({ provider, getApiKey: () => null, budget: decisionBudget, fetchImpl: decisionTransport.fetch })
  const stores = { [decisionProvider]: decisionCredentials, [decisionOtherProvider]: decisionOtherStore }
  return createDecisionProviderUi({ main: decisionProvider, stores, fallback: decisionFallbackOn ? decisionClientBase.fallback : null,
    verifiers: { [decisionProvider]: key => decisionClient.verifyKey(key), [decisionOtherProvider]: key => checker(decisionOtherProvider).verifyKey(key) } })
})()
const decisionGeminiTier = !decisionGeminiTierOn ? null : (() => {
  const geminiVerify = decisionProvider === 'gemini'
    ? key => decisionMainClient.verifyKey(key)
    : (() => { const checker = createDecisionClient({ provider: 'gemini', getApiKey: () => null, budget: decisionBudget, fetchImpl: decisionTransport.fetch }); return key => checker.verifyKey(key) })()
  return createDecisionGeminiTier({ settings: bridgeSettings.decisionGeminiTier, paidStore: geminiPaidStore, freeStore: geminiFreeStore, verifyKey: geminiVerify })
})()
// the calibration log's entries name the provider that answered (closed word; the turn's own answer when the call log knows the turn, else the latest)
const decisionCalibrationLog = decisionFallbackOn ? stampCalibrationProvider(decisionCalibrationLogBase, () => decisionClientBase.fallback.lastProvider()) : decisionCalibrationLogBase
const decisionWarmup = decisionActivity ? createDecisionWarmup({ client: decisionClient, activity: decisionActivity, mode: () => decisionWarmupConfig.mode,
  decisionsMode: () => bridgeSettings.decisionContext.mode, hasKey: () => decisionConfigured(), idleMs: decisionWarmupConfig.idleMs, joinMs: decisionWarmupConfig.joinMs }) : null
const recipientForCodexDecisions = ({ engineId, engineProfileId, ownerKey }) => {
  if (engineId !== 'codex') return null
  const auth = !engineProfileId || engineProfileId === CODEX_ENGINE_PROFILE_ID ? authState : codexProfileServers.snapshot(engineProfileId)?.auth
  if (auth?.isLoggedIn !== true || auth.authMode !== 'chatgpt' || publicAuthIdentityKey(auth) !== ownerKey) return null
  return recipientForDecisionKey(decisionCredentials.getApiKey(), undefined, decisionClient.model)
}
// Round k 2nd lane (L83, EGDESK_CLAUDE_AGENT_DM=on): [보기 추천] on a Claude Agent DM. The recipient is the same Decisions key fingerprint; the Claude owner identity is verified by the runtime's own scope check (the run's recorded account), so only its presence is checked here.
const recipientForChatChoice = auth => (auth?.engineId === 'claude' && process.env.EGDESK_CLAUDE_AGENT_DM === 'on' && auth.ownerKey && decisionCredentials.getApiKey())
  ? recipientForDecisionKey(decisionCredentials.getApiKey(), undefined, decisionClient.model) : recipientForCodexDecisions(auth)
// Round m (L168, EGDESK_BOARD_TOPIC_CLAUDE=on): a Claude Board member's topic record names the same Decisions key fingerprint (the runtime checks the Claude account itself); off, only Codex has a recipient.
const recipientForBoardTopic = auth => (auth?.engineId === 'claude' && process.env.EGDESK_BOARD_TOPIC_CLAUDE === 'on' && auth.ownerKey && decisionCredentials.getApiKey())
  ? recipientForDecisionKey(decisionCredentials.getApiKey(), undefined, decisionClient.model) : recipientForCodexDecisions(auth)
// SUB-11 Engine Profiles: the shared CLI logins plus EG-Desk-owned login
// folders (<appData>/settings/engines/<id>, 0700). Claude runs the active
// one (CLAUDE_CONFIG_DIR); an owned Codex account uses its own app-server.
const engineProfiles = openEngineProfiles({ dataDir: path.join(dataDir, 'settings'), isolatedCodex: true })
const claudeProfileRows = () => engineProfiles.list('claude').map(row => ({ ...row, configDir: row.owned ? engineProfiles.configDir(row.id) : null }))
const claudeProfileEnv = profileId => {
  if (profileId === 'claude-default') return process.env
  const dir = engineProfiles.configDir(profileId)
  if (!dir) throw new Error('Claude account folder unavailable')
  return { ...process.env, CLAUDE_CONFIG_DIR: dir }
}
// Flag EGDESK_WIKI_AGENT_READ (default off: null): an Agent's work goes to that Agent's memory, and its one-to-one conversation reads it before the answer.
const wikiAgentMemory = wikiAgentReadOn() ? createWikiAgentMemory({
  wiki: () => agentWikiRuntime,
  openProjects: () => localFiles.openAgentProjectReader(),
  roomOf: run => ({ board: chat.isSavedBoardTarget(run.clientThreadId), folders: [chat.ownFolders.get(run.conversationId), chat.threads.get(run.conversationId)?.cwd], projectId: chatStore.getConversation(run.clientThreadId)?.project?.projectId ?? null }),
}) : null
// RT-06/CHAT-06 workflow runtime (event bus, connected-root watcher, task
// graph). Opened after Chat below. Keep roots registered during construction
// until both the context tracker and workflow watcher can receive them.
let workflow = null
let agentReminders = null // flag EGDESK_AGENT_REMINDERS (default off: stays null, so no route, no table, no timer); opened after the workflow store
let contexts = null
let acceptingFileRoots = true
const pendingFileRoots = new Map()
const localFiles = createEGDeskFileMount({ dataDir, port: BRIDGE_PORT, onRootRegistered: root => {
  if (!acceptingFileRoots) return
  if (!contexts || !workflow) pendingFileRoots.set(root.rootId, root)
  contexts?.noteRoot(root)
  return workflow?.watchRoot(root)
}, onRootReleased: root => {
  pendingFileRoots.delete(root.rootId)
  workflow?.releaseRoot(root)
}, onAgentProjectWithdrawn: scope => agentReminders?.cancelByAgentProject(scope) })
const contextStore = new ImmutableContextStore({
  dataDir,
  managedFileView: localFiles.managedFileView,
  allowedRoots: process.env.EGDESK_CONTEXT_ROOTS ? process.env.EGDESK_CONTEXT_ROOTS.split(path.delimiter).filter(Boolean) : [process.cwd()],
  // Flag EGDESK_MULTIMODAL_DOCS (default off): PDF, HWPX, XLSX and DOCX files are read as words in the File card, the search and the chat, and Antigravity takes pictures and documents.
  ...(process.env.EGDESK_MULTIMODAL_DOCS === 'on' ? { multimodalDocs: true } : {}),
})
const nativeReader = new NativeReaderClient({ request: (method, params) => appServerRequest(method, params), respond: nativeRespond, getOwnerKey: () => publicAuthIdentityKey(authState) })
// Stock get_context_usage supplies partial window/usage metadata, not the
// verified tool-output/estimator and managed-policy evidence strict B3 needs.
// No fixture, model-name table, caller window or Codex metadata is a substitute.
// Wire authoritative exports here when available; ordinary chat/B2 stay ready.
// SUB-09: the parent conversation's native usage + applied MCP output limit
// and the managed-policy/hook inventory (egdesk-claude-capacity). Live only
// with EGDESK_CLAUDE_READER=live until a real subscription round trip is checked.
const claudeProcessBudget = createClaudeProcessBudget()
let claudeReaderEvidence = null
const getClaudeReadCapacity = options => claudeReaderEvidence?.readCapacity(options) ?? null
const getClaudeReaderIsolationProof = options => claudeReaderEvidence?.isolationProof(options) ?? null
let claudeReaderClient = null
const claudeReader = {
  estimateInput: estimateClaudeReaderInput,
  readiness(options) {
    if (!getClaudeReadCapacity(options)) return { ready: false, engineId: 'claude', code: 'ENGINE_CAPACITY_UNKNOWN' }
    return this.client().readiness(options)
  },
  client() {
    if (!claudeReaderClient) {
      const executablePath = resolveClaudeExecutable(process.env)
      if (!executablePath) throw chatError('ENGINE_NOT_INSTALLED', 'Claude Reader executable is unavailable', 409)
      claudeReaderClient = new ClaudeReaderClient({ executablePath, getScope: () => chat.contextAuthority({ engineId: 'claude' }),
        snapshot: () => claudeEngineStatus.snapshot(), getReadCapacity: getClaudeReadCapacity, getIsolationProof: getClaudeReaderIsolationProof,
        processBudget: claudeProcessBudget })
    }
    return claudeReaderClient
  },
  read(options) {
    if (!getClaudeReadCapacity(options)) throw chatError('ENGINE_CAPACITY_UNKNOWN', 'Strict Claude Reader capacity is not verified; no native process was started', 409)
    return this.client().read(options)
  },
  disconnect(options) { return claudeReaderClient?.disconnect(options) },
}
// L1 c24 (flag EGDESK_ROOM_ACCOUNT=on, default off): a room on an Agent profile reads big sources on THAT profile's app-server as that account (owner decision,
// U11); off, every Codex read goes through the shared reader as before.
const profileReaders = createProfileReaders({ enabled: () => process.env.EGDESK_ROOM_ACCOUNT === 'on', isProfileSlot,
  request: (id, method, params) => codexEngine.request(method, params, id), respond: (id, rpcId, result, error) => codexEngine.respond(rpcId, result, error, id), ownerKey: id => codexEngine.ownerKey(id) })
contexts = new ContextRuntime({
  store: contextStore, reader: nativeReader, readers: { claude: claudeReader }, profileReaders, getReadCapacity: getClaudeReadCapacity,
  getOwnerKey: () => publicAuthIdentityKey(authState),
  getAuthority: hints => chat.contextAuthority(hints),
  ...(process.env.EGDESK_MULTIMODAL_DOCS === 'on' ? { assertRoomOpen: room => chat.assertRoomProject(room) } : {}),
  // L1 c22: a run on another Codex engine profile is judged by THAT profile's server and binary (its own probe), not by the shared server being up
  schemaReady: authority => authority?.engineId === 'claude'
    ? claudeEngine.isReady() && claudeEngine.capabilities().has('dynamicTools')
    : isProfileSlot(authority?.engineProfileId) ? codexProfileServers.capabilities(authority.engineProfileId).dynamicTools === true
      : nativeCapabilities.schemaMatch && appServerReady,
})
for (const root of pendingFileRoots.values()) contexts.noteRoot(root)
// L1 c24 (flag EGDESK_ROOM_ACCOUNT=on, default off; owner decision U11): a Browser grant is bound to the account of the slot running the room. A room on an
// Agent profile uses THAT profile's account for binding and for every later check; the default room, and every room with the flag off, the default sign-in.
let antigravityBridge = null
const browserOwnerKeyFor = id => (id === ANTIGRAVITY_ENGINE_PROFILE_ID && antigravityBridge?.engine
  ? antigravityBridge.engine.ownerKey()
  : process.env.EGDESK_ROOM_ACCOUNT === 'on' && isProfileSlot(id) ? codexEngine.ownerKey(id) : publicAuthIdentityKey(authState))
const browserTransport = new BrowserToolTransport({ getOwnerKey: () => publicAuthIdentityKey(authState), ownerKeyFor: browserOwnerKeyFor })
// Browser-only transfer generation; restored settings never revive older work.
let browserDecisionGeneration = 0
// L1 c23: readiness of the slot that will run the turn. The shared slot reads the shared binary's probe and the shared server; a profile slot reads ITS
// OWN binary's probe and ITS OWN server (ready and signed in), so neither server being down affects the other's rooms.
const slotReadiness = createSlotReadiness({ shared: () => ({ schemaMatch: nativeCapabilities.schemaMatch, qaReadOnly: nativeCapabilities.qaReadOnly, ready: appServerReady }),
  profiles: { capabilities: id => codexProfileServers.capabilities(id) } })
// Round g (EGDESK_BROWSER_PROCEDURES, default off): the same service the provider built by default, made here so the procedure service can read its act journal.
// round g2 (owner 2026-11-29: keep the act journal on disk, not in memory): the tool service writes through this proxy; the disk journal opens
// next to the workflow store once that is open (flag EGDESK_BROWSER_PROCEDURES on). Until then, and with the flag off, nothing is journaled.
let procedureDiskJournal = null
const procedureJournal = {
  record: (...args) => procedureDiskJournal?.record(...args),
  lastRun: (...args) => procedureDiskJournal?.lastRun(...args) ?? [],
  run: (...args) => procedureDiskJournal?.run(...args) ?? [],
  lastRunOnCard: (...args) => procedureDiskJournal?.lastRunOnCard(...args) ?? [],
  runs: (...args) => procedureDiskJournal?.runs(...args) ?? [],
}
const browserToolService = createBrowserToolService({ sendToUi: wikiAgentMemory ? request => { const answer = browserTransport.sendToUi(request); wikiAgentMemory.noteMove(request, answer); return answer } : request => browserTransport.sendToUi(request), getOwnerKey: () => publicAuthIdentityKey(authState), ownerKeyFor: browserOwnerKeyFor, procedureJournal })
let procedureService = null // set once the workflow store is open, and only with the flag on
const procedures = () => (procedureFlagOn() ? procedureService : null)
// Flag EGDESK_PROCEDURE_BY_TALK (default off, needs EGDESK_BROWSER_PROCEDURES): a procedure is corrected by talking. The flow is made below, once the decision client exists.
let procedureTalk = null
// Flag EGDESK_BROWSER_PROCEDURE_AUTO (default off, needs EGDESK_BROWSER_PROCEDURES): a recording's step log read back as a draft. The two recording services are made below; both are asked for the one being recorded now.
const recordingDrafts = createRecordingDrafts({ recordingsDir: () => screenRecording.snapshot().dir, activeRecordingId: () => [screenRecording.snapshot().recording?.id, recordingTimeline.status().active ? recordingTimeline.status().id : null] })
const procedureHttp = createProcedureHttp({ service: procedures, port: BRIDGE_PORT, recordings: recordingDrafts, ...(procedureTalkOn() ? { talk: () => (procedureTalkOn() ? procedureTalk : null) } : {}) })
const browserProvider = createCodexBrowserToolProvider({ transport: browserTransport, getOwnerKey: () => publicAuthIdentityKey(authState), ownerKeyFor: browserOwnerKeyFor, schemaReady: browserSchemaReady({ claudeLive: () => { try { return chat.claudeBrowserLive() === true } catch { return false } }, claudeReady: () => claudeEngine.isReady() && claudeEngine.capabilities().has('boundedQa'), codexReady: route => slotReadiness.qaReady(route?.engineProfileId) }), fixtureQa: fixtureBrowserQaFromEnv(process.env), service: browserToolService,
  watchPopupLoad: (cardId, url) => workflow?.watchPopupLoad(cardId, url),
  // DECISION_MODEL_CONTEXT_SETUP.md §3.3: egdesk_browser_reflex only with a key and mode 'on'.
  decision: { mode: () => bridgeSettings.decisionContext.mode, configured: () => decisionConfigured(),
    recipient: () => recipientForDecisionKey(decisionCredentials.getApiKey(), undefined, decisionClient.model),
    generation: () => browserDecisionGeneration, client: decisionClient } })
// egdesk_propose_plan on ordinary threads: plans wait for approval in the
// workflow runtime opened below (null until then, so the tool answers unavailable).
const planProvider = createPlanToolProvider({ plans: () => workflow?.plans ?? null, schemaReady: route => slotReadiness.schemaReady(route) })
// CNV-05: egdesk_publish_annotation on ordinary threads (dotted '제안' over a card).
const annotationProvider = createAnnotationToolProvider({ schemaReady: route => slotReadiness.schemaReady(route) })
// The Codex models the signed-in account can choose (model/list, hidden ones
// excluded), read after each ready connection and on every account change;
// null while unknown or signed out. They fill the Codex engines[] row and
// bound /chat/send.
const modelCatalog = createModelCatalogSync({
  request: (method, params) => appServerRequest(method, params),
  ready: () => appServerReady && authState.isLoggedIn,
  identity: () => modelAccountKey(authState),
  onChange: () => engineStatus.check(),
})
// L1 c22: each profile server's binary is probed on its own (dynamicTools, ephemeral, turn/steer, thread/delete), remembered per binary; nothing is
// inherited from the shared app-server's probe.
const profileCapabilityCache = createNativeCapabilityCache()
// L1 c25 (flag EGDESK_ROOM_ACCOUNT=on): the last access failure (auth, quota, permission) of each profile's own server, as status data per profile
const profileAccess = createProfileAccessFailures({ enabled: () => process.env.EGDESK_ROOM_ACCOUNT === 'on', authOf: id => codexProfileServers.snapshot(id)?.auth ?? null })
const codexProfileServers = createCodexProfileAppServers({
  resolveHome: id => engineProfiles.ownedCodexHome(id),
  inspectCapabilities: bin => profileCapabilityCache(bin),
  recheckCapabilities: (capabilities, { current, found }) => recheckUnfinishedCapabilities(capabilities, { current: () => !shuttingDown && current(), found: native => found(capabilitiesOf(native)) }),
  // L1 c24: a profile's reader (flag) consumes the events of its own read-only child threads; everything else goes on as before
  onNotification: (id, message) => { profileAccess.notify(id, message); if (!profileReaders.handleNotification(id, message)) codexEngine.notify(message, id) },
  onServerRequest: (id, message) => { if (!profileReaders.handleServerRequest(id, message)) codexEngine.serverRequest(message, id) },
  onConnection: (id, state) => codexEngine.connection(state, id),
  onChange: () => engineStatus.check(),
  // Hooks can run in a profile's app-server too (reports/l5-c16.md): the same version pin, one session per profile process.
  onVersion: (id, info) => { try { chat.setEngineVersion({ engineId: 'codex', engineProfileId: id, userAgent: info?.userAgent ?? null }) } catch { /* recording only */ } },
})
// 임시 이름: EGDESK_SINGLE_TOOL_MCP (기본 켜짐, off 면 기존 다중 도구/서버 주입 유지)
const singleToolMcpEnabled = isSingleToolMcpEnabled(process.env)
// Each adapter owns its responses; the chat runtime routes engine RPC IDs.
const codexEngine = createCodexEngineAdapter({
  request: (method, params) => appServerRequest(method, params),
  respond: nativeRespond,
  // After an answer that ended in an error, changed settings wait for Codex to let go of the thread. Not shorter: a command Codex still runs in
  // the background ends with the thread, and a message lets go of its thread for a second or two before it opens it again.
  threadUnloadSeconds: 5,
  singleToolMcp: singleToolMcpEnabled,
  bridgePort: BRIDGE_PORT,
  // L1 c25: a turn/start rejection on a profile's server is recorded for THAT profile (flag EGDESK_ROOM_ACCOUNT=on); every other call passes straight through
  profiles: { ...codexProfileServers, request: (id, method, params) => profileAccess.request(id, method, () => codexProfileServers.request(id, method, params)) },
  getOwnerKey: () => publicAuthIdentityKey(authState),
  isReady: () => appServerReady,
  getModels: () => modelCatalog.snapshot(),
  getBoardPeerContract: () => appServerReady ? nativeCapabilities.boardPeerContract : null,
  // c23: a plain message may be steered into a working turn when this binary's own generated schema says so (no version pin)
  getSteerContract: () => appServerReady ? nativeCapabilities.steerContract : null,
  // thread/delete: the shared app-server only, when its binary's generated schema has it (egdesk-native-capabilities threadDelete). A profile's
  // own app-server is not proven here; deleting a conversation there records that the engine history remains (L2 c18).
  getThreadDelete: id => (id == null || id === CODEX_ENGINE_PROFILE_ID) && appServerReady && nativeCapabilities.threadDelete === true,
  describe: () => describeCodexEngine({
    ready: appServerReady, starting: Boolean(appServerProcess) && !appServerReady, blocked: launchConfigBlocked,
    installed: nativeCapabilities.installed ?? null,
    version: nativeCapabilities.version, versionSupported: nativeCapabilities.version && !nativeCapabilities.unfinished ? nativeCapabilities.schemaMatch : null,
    versionStatus: nativeCapabilities.versionStatus ?? null, versionCheck: nativeCapabilities.askedAgain ? 'unfinished' : null,
    auth: authState, usage: usageDisplay(authState.rateLimits, Date.now()),
    residentProcesses: (appServerProcess && appServerProcess.exitCode == null ? 1 : 0) + codexProfileServers.residentCount(),
    residentLimit: MAX_ENGINE_PROFILES,
    models: modelCatalog.snapshot(),
    extraProfiles: engineProfiles.list('codex').filter(row => row.owned).map(row => {
      const failure = profileAccess.failureOf(row.id)
      const snapshot = codexProfileServers.snapshot(row.id)
      // Only this signed-in slot's build, never the shared version or the probe's executable path.
      const version = snapshot?.auth?.isLoggedIn === true ? codexProfileServers.capabilities(row.id)?.version ?? null : null
      return { ...row, ...snapshot, version, ...(failure ? { accessFailure: failure } : {}) }
    }),
  }),
})
// D-S1 (b) (2026-10-24): the installed, unmodified `claude`, one child
// process per conversation over the SDK stdio control channel. Gated by the
// static check below (installed, version range, signed in); D-S2 isolation and
// D-S4 API key confirmation live in the adapter and its transport.
const claudeEngine = createClaudeEngineAdapter({
  snapshot: () => claudeEngineStatus.snapshot(),
  refreshStatus: options => claudeEngineStatus.refresh(options),
  defaultCwd: process.cwd(),
  onStatusChange: () => engineStatus.check(),
  processBudget: claudeProcessBudget,
  // Deleting a conversation also removes the session files Claude Code keeps for it (helper/claude-session-files.mjs). Developer flag, default off.
  deleteSessionFiles: () => process.env.EGDESK_CLAUDE_DELETE_SESSION === 'on',
  // L81: Claude branching (--fork-session) and one-time conversations (--no-session-persistence). Developer flag, default off.
  forkEphemeral: () => process.env.EGDESK_CLAUDE_FORK_EPHEMERAL === 'on',
  // L137: a resume that rebuilds equal tools does not end the live process (content comparison). Developer flag, default off.
  stableResume: () => process.env.EGDESK_CLAUDE_STABLE_RESUME === 'on',
  // L131: with EGDESK_CLAUDE_FORK_EPHEMERAL on, one line when a Claude conversation's process ends (kind and a closed reason word only)
  onProcessEnd: info => process.env.EGDESK_CLAUDE_FORK_EPHEMERAL === 'on' && console.log(`[egdesk-codex-bridge] claude process ended kind=${info.kind} reason=${info.reason} code=${info.code ?? 'none'} turnActive=${info.turnActive === true}`),
  singleToolMcp: singleToolMcpEnabled,
  bridgePort: BRIDGE_PORT,
  profiles: claudeProfileRows,
})
if (process.env.EGDESK_CLAUDE_READER === 'live') claudeReaderEvidence = createClaudeReaderEvidence({ adapter: claudeEngine, snapshot: () => claudeEngineStatus.snapshot() })
const engineRegistry = new EngineRegistry({ defaultEngineId: PROVIDER_ID })
engineRegistry.register(codexEngine)
engineRegistry.register(claudeEngine)
const canAddEngineProfileAndLogin = (id, row = engineRegistry.publicEngines().find(engine => engine.id === id)) =>
  engineProfiles.supportsAddAndLogin(id) && ['ready', 'loginRequired'].includes(row?.status) && row.versionStatus !== 'unsupported'
const publicEngines = () => engineRegistry.publicEngines().map(row => ({ ...row, profileAddAndLogin: canAddEngineProfileAndLogin(row.id, row) }))
// SSE engine.status (design §7): sent whenever a public engines[] row changes
// (connection, sign-in or account change, model list), beside auth.status.
const engineStatus = createEngineStatusEmitter({
  engines: publicEngines,
  emit: event => broadcast(event),
  v: BRIDGE_PROTOCOL_VERSION,
})
// SUB-08/13: static Claude CLI check (`--version`, `auth status --json`) for
// the Claude row: installed, version range, signed-in plan and email. It
// never reads Keychain or credential files. A change re-gates the adapter;
// becoming ready (or not) reaches Chat as a Claude connection change.
const claudeEngineStatus = createClaudeEngineStatus({
  // SUB-11: the static check reads the active profile's login folder.
  getProfileId: () => engineProfiles.active('claude'),
  probe: profileId => probeClaudeEngine({ env: claudeProfileEnv(profileId) }),
  onChange: () => {
    claudeEngine.syncStatus()
    engineStatus.check()
  },
})
const antigravityAdapterOptions = process.env.EGDESK_MULTIMODAL_DOCS === 'on' ? { antigravityPictures: true } : undefined
// Google Antigravity third chat engine via official `agy acp` (Antigravity Additional Terms §6).
// D2 default-on flag EGDESK_ENGINE_ANTIGRAVITY (opt out with =off/0/false): when off, nothing is registered, probed, or routed.
antigravityBridge = isAntigravityEngineEnabled(process.env)
  ? createAntigravityBridgeWiring({ engineRegistry, publicEngines, onStatusChange: () => engineStatus.check(), sendJson, dataDir, getChatStore: () => chatStore, getDeskStore: () => deskStore, getScreenSnapshot: () => screenSnapshotStore.get(), browserTransport, browserToolService, getBrowserOwnerKey: () => browserOwnerKeyFor(ANTIGRAVITY_ENGINE_PROFILE_ID), browserOwnerKeyFor, singleToolMcp: singleToolMcpEnabled, bridgePort: BRIDGE_PORT, adapterOptions: antigravityAdapterOptions })
  : null
// Optional default engine override (EGDESK_DEFAULT_ENGINE=codex|claude|antigravity):
// applies only when the requested engine is registered and runnable; default stays PROVIDER_ID ('codex').
const requestedDefaultEngine = String(process.env.EGDESK_DEFAULT_ENGINE ?? '').trim().toLowerCase()
if (requestedDefaultEngine && engineRegistry.has(requestedDefaultEngine)) {
  engineRegistry.defaultEngineId = requestedDefaultEngine
}
// CU-01/02/05: this Mac's control lease behind the fail-closed input gate,
// the observe-only host helper (started when the host-activity view first
// asks) and the activity timeline. Lease events reach chat.noteHostControl.
// No shutdown step: the helper exits on its stdin EOF when the bridge exits.
// U1 B1 (developer flag EGDESK_COMPUTER_OBSERVE=on, default off: null): EG-Desk's own computer observe tools for both engines. The same host helper
// is started with --observe-content and the provider asks that agent (attach).
const computerObserve = createComputerObserveWiring({ env: process.env, getChat: () => chat, getHostControl: () => hostControl })
const hostControl = createHostControl({
  makeAgent: onEvent => {
    const agent = createHostAgent({ executable: resolveHostAgentExecutable(), onEvent, ...(computerObserve ? computerObserve.agentOptions : {}) })
    computerObserve?.attach(agent)
    return agent
  },
  onLeaseEvent: event => chat.noteHostControl(event),
  emit: event => broadcast({ ...event, v: BRIDGE_PROTOCOL_VERSION, provider: PROVIDER_ID, ts: Date.now() }),
})
let memoryEvidenceStore = null
const getMemoryEvidence = () => memoryEvidenceStore ??= new MemoryEvidenceStore({ dataDir, captures: contextStore })
// Advisory turn memory: off unless the bridge setting `turnMemory` is 'advisory'. The adapter and its write store open lazily.
let wikiAdapter = null
// Its internal options come from developer flags (turnMemoryFlagsFromEnv: EGDESK_TURN_MEMORY_ONE_PACKET / _WRITE_TARGET / _CONFIRM), default unchanged.
const turnMemoryConfig = createTurnMemoryConfig({ settings: bridgeSettings, ontologyStore: ensureOntologyStore, deskStore, ...turnMemoryFlagsFromEnv(process.env),
  getAdapter: () => wikiAdapter ??= createWikiAdapter({ writes: openWikiWrites({ dataDir: path.join(dataDir, 'settings') }) }) })
// Direct browser entry: developer flag EGDESK_BROWSER_ENTRY=advisory|on, default off (no settings screen entry). It reuses the turn-memory
// snapshot builder and the same adapter/write store; nothing opens while it is off.
// Nunchi (U17; EGDESK_NUNCHI=on, default off): the person's reactions are read by the decision model and guide the conversation; durable candidates go to the user guidance record
// (<data>/settings/egdesk-user-guidance.json), which the person applies or reverts through /v1/user-guidance. Nothing opens while the flag is off.
const nunchiConfig = createNunchiConfig({ dataDir: path.join(dataDir, 'settings') })
const handleUserGuidanceHttp = createUserGuidanceHttpHandler({ store: { list: a => nunchiConfig.store.list(a), setStatus: (...a) => nunchiConfig.store.setStatus(...a) }, enabled: () => nunchiConfig.enabled(), port: BRIDGE_PORT, guard: guardBridgeRequest, send: sendJson, receipts: n => chat.nunchiRecent(n) })
const browserEntryConfig = createBrowserEntryConfig({ flag: () => process.env.EGDESK_BROWSER_ENTRY, getAdapter: () => turnMemoryConfig.getAdapter(),
  wiki: args => turnMemoryConfig.wiki(args), openItemsFlag: () => process.env.EGDESK_BROWSER_OPEN_ITEMS })
// The Desk's presence snapshot as the window posts it (same rows the placement runtime reads there). Memory only; the route is off (404)
// unless the developer flag EGDESK_PRESENCE=on is set. Default off.
const presenceMirror = createPresenceMirror()
const handlePresenceMirrorHttp = createPresenceMirrorHttpHandler({ mirror: presenceMirror, enabled: () => process.env.EGDESK_PRESENCE === 'on', port: BRIDGE_PORT })
// Whose task a conversation's run is (another member's presence alias, told by the window; memory only). Same flag, default off.
const runRequesters = createRunRequesters({ presence: presenceMirror })
// Screen recording v1 (round d, L37; temporary flag name EGDESK_SCREEN_RECORDING, read inside the module, default off): control line for the window's recorder. See helper/egdesk-screen-recording.mjs.
// Lane P6a: emitSessionEvent broadcasts { type:'recording', state:'started'|'stopped', id, startedAtMs, dir } over SSE.
const screenRecording = createScreenRecordingService({ broadcast: event => broadcast(event), emitSessionEvent: event => broadcast(event), dataDir, port: BRIDGE_PORT })
// Lane WHEEL3F (임시 이름: EGDESK_TRACKPAD_THREE_FINGER_SCROLL, default off; read inside the module): trackpad 3-finger drag frames from the native helper go out on /events.
const trackpadThreeFinger = createTrackpadThreeFingerService({ broadcast: event => broadcast(event), port: BRIDGE_PORT })
// Lane P6c (임시 이름: EGDESK_RECORDING_TIMELINE, default off; inactive when EGDESK_SCREEN_RECORDING is off): recording-synchronized timeline writer.
recordingTimeline = createRecordingTimelineService({ env: process.env, port: BRIDGE_PORT, recordingsDir: screenRecording.snapshot().dir, recordingDirOf: id => screenRecording.dirOf(id) }) // H0CWIN F4 (임시 이름: recordingsDir): closes step logs a killed bridge left open; RECPATH (임시 이름: recordingDirOf): folder by recording id when the flag leaves dir out
decisionCallLog?.onCall?.((key, row) => recordingTimeline.onDecisionCall(key, row))
const handleRunRequesterHttp = createRunRequesterHttpHandler({ requesters: runRequesters, enabled: () => process.env.EGDESK_PRESENCE === 'on', port: BRIDGE_PORT })
// L1 c21 (5): a second Desk window reads a run's requester here
const handleRunRequesterReadHttp = createRunRequesterReadHttpHandler({ requesters: runRequesters, presence: presenceMirror, enabled: () => process.env.EGDESK_PRESENCE === 'on', port: BRIDGE_PORT })
// EG-Desk's own command and file tools, Codex as a pure model engine: developer flag EGDESK_OWN_TOOLS=on, default off (null: nothing changes).
const ownToolsWiring = createOwnToolsWiring({ env: process.env, dataDir, spawn, getChat: () => chat, inspect: createGitTargetInspector() })
// u1: the browser as EG-Desk tools for the conversation (a developer flag, default off: see egdesk-page-tools-wiring.mjs); approvals go through the own tools' ledger when that is on
const pageToolsWiring = createPageToolsWiring({ env: process.env, getChat: () => chat, ledger: ownToolsWiring?.ledger ?? null, procedures }) // round g: the procedure tools get the service (null while the flag is off)
const terminalGateConfig = ['advisory', 'on'].includes(process.env.EGDESK_TERMINAL_GATE) ? { mode: () => process.env.EGDESK_TERMINAL_GATE, inspect: createGitTargetInspector(),
  // EGDESK_TERMINAL_GATE_METHOD=score selects the old 0-4 score question, only to compare; content predicates are the default.
  method: process.env.EGDESK_TERMINAL_GATE_METHOD === 'score' ? 'score' : 'predicates' } : null
// A message typed while a run works is accepted into that run and handed to the session heartbeat (codex-chat-runtime.mjs, "Messages while a
// run works"). Developer flag, default off: without it the composer waits for the turn and the runtime refuses such a message, as before.
const IN_RUN_MESSAGES_ENABLED = process.env.EGDESK_INRUN_MESSAGES === 'on'
const engineStall = stallConfigFromEnv(process.env) // developer flag EGDESK_ENGINE_STALL_FIRST_EVENT_MS, default off (L5 c33): { firstEventMs } or null
const agentReloadReuse = process.env.EGDESK_AGENT_RELOAD_REUSE === 'on' // developer flag, default off (L7 c27)
const chatPictures = createChatPictures({ dataDir, ...(process.env.EGDESK_MULTIMODAL_DOCS === 'on' ? { antigravityPictures: true } : {}) })
const handleChatPictureHttp = createChatPictureHttpHandler({ pictures: chatPictures, port: BRIDGE_PORT })
const chat = new CodexChatRuntime({
  pictures: chatPictures,
  // Flag EGDESK_TALK_RESULTS_TO_ENGINE (default off): the engine is told what EG-Desk did in the conversation's last turns (the receipts the person saw). Off: no reader.
  ...(talkResultsOn() ? { talkResults: input => talkResultsReader(input) } : {}),
  localCapacity,
  engines: engineRegistry,
  contexts,
  resolveProjectWorkspace: request => localFiles.resolveProjectWorkspace(request),
  resolveRunProjectOrigin: request => localFiles.resolveRunProjectOrigin(request),
  ...(agentProjectsOn() ? { agentProjects: {
    inspect: args => localFiles.inspectAgentProject(args),
    bindRoom: args => localFiles.bindAgentProjectRoom(args),
    unbindRoom: args => localFiles.unbindAgentProjectRoom(args),
  } } : {}),
  ...(agentMultiSearchOn() ? { agentMultiSearch: true } : {}),
  // Flag EGDESK_BOARD_MULTI_COLLAB (default off): whose project a file on a Board message, or an open card, is in; from this computer's own records.
  ...(boardMultiCollabOn() ? { boardCollab: {
    inspectFile: args => localFiles.inspectFileProjectAccess({ ...args, roots: contextStore.allowedRoots }),
    openProjects: () => localFiles.openAgentProjectReader(),
  } } : {}),
  procedures,
  toolProviders: [browserProvider, planProvider, annotationProvider].concat(ownToolsWiring ? ownToolsWiring.toolProviders : []),
  ...(ownToolsWiring ? { ownTools: ownToolsWiring.ownTools } : {}),
  // developer flag, default off (L7 c27): an Agent-profile turn on a loaded thread skips the per-turn detach + resume while its resume parameters are unchanged
  ...(agentReloadReuse ? { agentReloadReuse: true } : {}),
  // developer flag, default off (L5 c33): a turn the engine accepted and then stayed silent on (no event for it within the flag's milliseconds) is interrupted and started once more
  ...engineWaitOptionsFromEnv(process.env),
  ...(engineStall ? { engineStall } : {}),
  // L1 c21 (owner decision, provisional): a room keeps its account; an explicit switch continues the same room. Off unless EGDESK_ROOM_ACCOUNT=on.
  roomAccount: { mode: () => (process.env.EGDESK_ROOM_ACCOUNT === 'on' ? 'on' : 'off') },
  store: chatStore,
  requireStore: true,
  getOwnerKey: () => publicAuthIdentityKey(authState),
  expectedProcessConfiguration: { model: appServerLaunch.configuredModel, effort: appServerLaunch.configuredEffort },
  qaReady: slot => slotReadiness.qaReady(slot),
  getNativeContractFingerprint: () => nativeCapabilities.contractFingerprint,
  profiles: profileStore,
  emit: event => { broadcast(event, 2); workflow?.onChatEvent(event); hostControl.onChatEvent(event); recordingTimeline?.onChatEvent?.(event) },
  emitLegacy: event => broadcast(event, 1),
  // CU-01: an MCP call's controlKind also reads the inherited classification
  // (declared below; a Computer Use marker makes node_repl 'computer').
  mcpServerKind: name => inheritedMcp.kindOf(name),
  // CU-01 stage 1: the saved choice, else 'inherit' until the decision; POST
  // /settings/computer-control changes and saves it.
  computerControlStore: bridgeSettings.computerControl,
  onComputerControlChange: computerControl => broadcast({ type: 'computer.control', v: BRIDGE_PROTOCOL_VERSION, provider: PROVIDER_ID, computerControl, ts: Date.now() }),
  hostLease: hostControl.lease,
  // Decision model context setup before each ordinary turn; nothing runs while
  // the mode is 'off' (default) or no key is saved.
  decisionContext: {
    settingsGeneration: () => browserDecisionGeneration,
    mode: () => bridgeSettings.decisionContext.mode,
    configured: () => decisionConfigured(),
    // u1 (U9): every turn-judgment feature reaches the Decision model through this client, which refuses to send while the person's mode is 끔 or no key is saved, whatever flag is on
    client: modeGatedClient(decisionClient, { mode: () => bridgeSettings.decisionContext.mode, configured: () => decisionConfigured() }),
    // turn_context budget (values in codex-chat-runtime.mjs TURN_CONTEXT_BUDGET_MS / TURN_CONTEXT_COLD_BUDGET_MS): cold = first turn of a
    // conversation or no warm Decisions socket (egdesk-decision-transport.mjs warm()).
    budgetMs: TURN_CONTEXT_BUDGET_MS, coldBudgetMs: TURN_CONTEXT_COLD_BUDGET_MS, warm: () => decisionTransport.warm(),
    // Round m (L171, EGDESK_SCREEN_CONTEXT=on with EGDESK_SCREEN_MAP=on, default off: the key is absent): the decision model picks the screen -> code -> data parts a message needs.
    // The static map is a file made by scripts/egdesk-screen-map.mjs (EGDESK_SCREEN_MAP_FILE); the snapshot is the overlay's latest summary; the database description is read per turn (read only).
    ...(screenContextEnabled(process.env) ? { screenContext: { enabled: () => screenContextEnabled(process.env), map: () => loadScreenMapFile(process.env.EGDESK_SCREEN_MAP_FILE), sourceRoot: map => resolveSourceRoot(map, process.env.EGDESK_SCREEN_MAP_FILE, process.env), snapshot: () => screenSnapshotStore.get(), ...(screenTwoStepEnabled(process.env) ? { twoStep: () => screenTwoStepEnabled(process.env) } : {}), // L217 (EGDESK_SCREEN_TWO_STEP, default off: the key is absent)
      ...(screenCodeAreaEnabled(process.env) ? { codeArea: () => screenCodeAreaEnabled(process.env) } : {}), // L219 (EGDESK_SCREEN_CODE_AREA, default off: the key is absent)

      db: () => { try { const extra = ontologyBinding ? [{ name: 'ontology', kind: 'ontology', file: ontologyStoragePaths({ dataDir, profileId: ontologyBinding.profileId }).dbPath }] : []; return introspectDatabases({ stores: storeFilesIn(dataDir, extra), recent: 5 }) } catch { return null } } } } : {}),
    // Idle warm-up (EGDESK_DECISION_WARMUP, default off): a turn tells it before its first Decisions request; null when off.
    ...(decisionWarmup ? { warmup: decisionWarmup } : {}),
    // The selection's 'action' rule set (egdesk-context-setup.mjs CONTEXT_RULE_SETS): developer flag EGDESK_CONTEXT_RELEVANCE=action, default off.
    ...(['action', 'action+status'].includes(process.env.EGDESK_CONTEXT_RELEVANCE) ? { relevanceRules: process.env.EGDESK_CONTEXT_RELEVANCE } : {}),
    calibrationLog: decisionCalibrationLog,
    turnMemory: turnMemoryConfig,
    nunchi: nunchiConfig,
    browserEntry: browserEntryConfig,
    // a1 (L1): where a Browser task's steps are reported for the screen (sends nothing while EGDESK_BROWSER_STEPS_UI is off)
    browserSteps,
    // Advisory draft check after an answer is posted (records only). Developer flag, default off; it has no settings screen entry.
    // The check asks per-sentence yes/no questions (default); EGDESK_DRAFT_CHECK_DESIGN=choice selects the old 4-way choice for comparison (developer flag).
    ...(['advisory', 'on'].includes(process.env.EGDESK_DRAFT_CHECK) ? { draftCheck: { mode: () => process.env.EGDESK_DRAFT_CHECK, design: () => (process.env.EGDESK_DRAFT_CHECK_DESIGN === 'choice' ? 'choice' : 'predicates'), ...(process.env.EGDESK_DRAFT_CHECK_FILES === 'on' ? { fileText: () => true } : {}), ...(process.env.EGDESK_DRAFT_CHECK_INCOMPLETE === 'hold' ? { incompleteEvidence: () => 'hold' } : {}) } } : {}), // u5: the check may read the text of a prefetched file the engine was given (default off)
    // Live-session heartbeat (egdesk-heartbeat.mjs) and, with EGDESK_DRAFT_CHECK=on (held, checked messages), intermediate messages while a run works. Developer flag, default off.
    // attentionPosted: the session posted its pointer message for a provider's attention fact; the placement runtime withdraws it.
    // With EGDESK_PRESENCE=on the audience rule also reads the Desk's presence snapshot (egdesk-presence-mirror.mjs); without it, as before, presence is unknown.
    ...(process.env.EGDESK_CONVERSATION_FLOW === 'on' ? { conversationFlow: { mode: () => 'on', ...(process.env.EGDESK_PRESENCE === 'on' ? { presence: presenceMirror, audience: ({ run }) => runRequesters.audience({ run }) } : {}),
      attentionPosted: ({ key, provider }) => { if (provider === 'work_placement') workPlacement.acknowledgePointer(key) }, ...(process.env.EGDESK_FLOW_STALLED_COPY === 'none' ? { stalledCopy: () => 'none' } : {}), ...(process.env.EGDESK_FLOW_NOTE_WORDING === 'waiting' ? { noteWording: () => 'waiting' } : {}) } } : {}),
    // Advisory state judge on the engine's own command executions: developer flag EGDESK_COMMAND_JUDGE=advisory, default off. Records only.
    ...(IN_RUN_MESSAGES_ENABLED ? { inRunMessages: { mode: () => 'on' } } : {}),
    ...(process.env.EGDESK_OPEN_ITEMS === 'on' ? { openItems: true } : {}), // c32: the open-item resolver (default off)
    ...(process.env.EGDESK_PROPOSAL_REGISTRY === 'on' ? { proposalRegistry: { mode: () => 'on' } } : {}), // c33: the answer's open proposals as defined items (L3), default off
    ...(process.env.EGDESK_COMMAND_JUDGE === 'advisory' ? { commandJudge: { mode: () => 'advisory' } } : {}),
    // Command gate before an engine approval card: developer flag EGDESK_TERMINAL_GATE=advisory|on, default off. It never answers an approval.
    ...(ownToolsWiring && !ownToolsWiring.shadow ? { terminalGate: ownToolsWiring.terminalGate(terminalGateConfig) } : terminalGateConfig ? { terminalGate: terminalGateConfig } : {}),
    // Working-memory gate at the EG-Desk tool-result boundary: developer flag EGDESK_WORKING_MEMORY=advisory|on, default off (results unchanged).
    ...(['advisory', 'on'].includes(process.env.EGDESK_WORKING_MEMORY) ? { workingMemory: { mode: () => process.env.EGDESK_WORKING_MEMORY } } : {}),
    topicRecipient: recipientForBoardTopic,
    recipientForChatChoice,
    reviewRevision: () => handleBoardPresentationHttp.settingsRevision(),
    // c45: the briefing's fill turn starts while the answer is written (EGDESK_BRIEFING_PREFILL=on, default off: the key is absent and the runtime does nothing)
    ...(process.env.EGDESK_BRIEFING_PREFILL === 'on' && process.env.EGDESK_BRIEFING_FLOW === 'on' ? { briefingPrefill: args => handleBoardPresentationHttp.prefill?.(args) } : {}),
    get memoryEvidence() { return getMemoryEvidence() },
    // Place layer (flag EGDESK_PLACE_CONTEXT=on, default off): the desk store is the place source (boardPath, visibleBoardsForAgent, board).
    placeContext: () => process.env.EGDESK_PLACE_CONTEXT === 'on',
    // Round j (L71): marks a plan-change report turn for the screen's confirmation line (EGDESK_MEMBRAIN_ONTOLOGY=on, default off: the key is absent).
    ...(process.env.EGDESK_MEMBRAIN_ONTOLOGY === 'on' ? { membrainOntology: () => true } : {}),
    placeSource: () => deskStore,
    // Place topics (round j, L70; flag EGDESK_PLACE_TOPICS=on, default off): the ontology items a Board's turns used are recorded in the Desk store and shown on the Board.
    placeTopics: () => process.env.EGDESK_PLACE_TOPICS === 'on',
    // Round l (L103; flag EGDESK_PLACE_TOPICS_GRAPH=on, needs EGDESK_PLACE_TOPICS=on, default off: the key is absent): a Board's topics are also written to the ontology graph.
    ...(process.env.EGDESK_PLACE_TOPICS_GRAPH === 'on' ? { placeTopicsGraph: { enabled: () => process.env.EGDESK_PLACE_TOPICS_GRAPH === 'on' && process.env.EGDESK_PLACE_TOPICS === 'on', ontology: ensureOntologyStore } } : {}),
    // Round k (L75, flag EGDESK_ONTOLOGY_SELF_SKIP=on, default off): ontology documents that describe the ontology itself are left out of the turn's candidates.
    ontologySelfSkip: () => process.env.EGDESK_ONTOLOGY_SELF_SKIP === 'on',
    // Flag EGDESK_AMBIGUITY_HINT=on (default off): report multi-candidate ontology structure in pre-turn context setup so the answering model avoids ungrounded assertions.
    ...(process.env.EGDESK_AMBIGUITY_HINT === 'on' ? { ambiguityHint: () => true } : {}),
    // Provisional flag EGDESK_ONTOLOGY_EVIDENCE_FINGERPRINT=on (default off): record version fingerprint, source and allowed scope of selected ontology items in the call record.
    ...(process.env.EGDESK_ONTOLOGY_EVIDENCE_FINGERPRINT === 'on' ? { ontologyEvidenceFingerprint: () => true } : {}),
    // Provisional flag EGDESK_DM_QUOTED_EVENT=on (default off): link quoted earlier DM events to original same-DM plan/report/execution records in pre-turn context setup.
    ...(process.env.EGDESK_DM_QUOTED_EVENT === 'on' ? { dmQuotedEvent: () => true } : {}),
    // Provisional flag EGDESK_CONTEXT_TOPIC_TWO_PASS=on (default off: the key is absent): when a message moves to another topic the engine is told to set the earlier topic's items aside, and an item it already holds for this topic is not sent again.
    ...(process.env.EGDESK_CONTEXT_TOPIC_TWO_PASS === 'on' ? { topicTwoPass: () => true } : {}),
    collect: async ({ body, context, memoryEvidenceFor, speech, quotedEventSource }) => (await collectDecisionCandidates({ body, memoryEvidenceFor, speech, clientThreadId: context.clientThreadId,
      excludeMessageId: context.localMessageId, chatStore, deskStore, ontologyStore: ensureOntologyStore,
      ontologySelfSkip: process.env.EGDESK_ONTOLOGY_SELF_SKIP === 'on',
      // Round l (L145, flag EGDESK_ONTOLOGY_SNAPSHOT_PARTS=on, default off): a snapshot's text and summary also list its parts (what the server was, not only that it was).
      ontologySnapshotParts: process.env.EGDESK_ONTOLOGY_SNAPSHOT_PARTS === 'on',
      ontologyConflictRead: process.env.EGDESK_MEMBRAIN_CONFLICT === 'on', // round o (CONFLICTREAD): superseded facts left out, contradicting facts given together
      ...(memoryUpkeepOn() ? { ontologyExcludeExpired: true, ontologyConflictRead: true } : {}), // flag EGDESK_MEMORY_UPKEEP (default off: no key): memories whose date has passed are left out at once, and a disagreement it wrote down is told as one
      ...(process.env.EGDESK_AMBIGUITY_HINT === 'on' ? { ontologyAmbiguityHint: true } : {}),
      ...(process.env.EGDESK_ONTOLOGY_EVIDENCE_FINGERPRINT === 'on' ? { ontologyEvidenceFingerprint: true } : {}),
      ...(process.env.EGDESK_CONTEXT_TOPIC_TWO_PASS === 'on' ? { ontologyWhenToRead: true } : {}), // the person's rules and guidelines say when they are to be read
      ...(process.env.EGDESK_DM_QUOTED_EVENT === 'on' ? { dmQuotedEvent: true, quotedEventSource } : {}),
      // Flag EGDESK_WIKI_AGENT_READ (default off: no key): in a one-to-one conversation with an Agent, what that Agent's memory holds now and may still read.
      ...(wikiAgentMemory ? { agentMemory: () => wikiAgentMemory.candidates({ agentId: directAgentOf({ body, context, boardRoom: chat.isSavedBoardTarget(context.clientThreadId) }), message: body?.message }) } : {}),
      // Round l (L104, flag EGDESK_ONTOLOGY_AGENT_SCOPE=on, default off: no key): this turn's Agent (a Board Thread member turn is that member's), read from the run's binding, never from the message.
      ...(agentScopeOn() ? { ontologyAgentScope: { agentProfileId: context?.profileRun?.binding?.profileId ?? context?.profileBinding?.profileId ?? context?.board?.profileId ?? null } } : {}) })).candidates,
  },
})
// U1 B1: EG-Desk's own computer observe tools (flag EGDESK_COMPUTER_OBSERVE=on; otherwise null and nothing is added). Registered after the runtime is built, so the
// toolProviders list above (which the own-tools wiring test pins) stays as it is. The provider needs no runtime handle; collectToolSpecs reads the live list.
if (computerObserve) chat.toolProviders.push(computerObserve.provider)
if (process.env[TURN_READ_FLAG] === 'on') chat.registerToolProvider(createOntologyTurnRead({
  enabled: () => process.env[TURN_READ_FLAG] === 'on', readGraph: () => ontologyStore?.readGraph(),
  options: actor => ({ agentScope: { agentProfileId: agentScopeOn() ? actor : null }, selfSkip: process.env.EGDESK_ONTOLOGY_SELF_SKIP === 'on',
    snapshotParts: process.env.EGDESK_ONTOLOGY_SNAPSHOT_PARTS === 'on', conflictRead: process.env.EGDESK_MEMBRAIN_CONFLICT === 'on', ...(memoryUpkeepOn() ? { excludeExpired: true, conflictRead: true } : {}) }),
}))
// Owned Codex events reach only Chat on their originating profile, never
// the shared Reader, WebSocket, default account state, or inherited MCP sync.
codexEngine.subscribe({
  notification: (engineId, message, engineProfileId) => { void chat.handleNotification(message, engineId, engineProfileId) },
  serverRequest: (engineId, message, engineProfileId) => { void chat.handleServerRequest(message, engineId, engineProfileId) },
  connection: (engineId, state, engineProfileId) => { chat.setConnection(engineId, state.ready, { processLost: state.processLost, engineProfileId }) },
})
// Claude conversation events reach the same runtime as app-server traffic.
// u1: the page tools join the runtime's providers after it is made (nothing when the wiring is off)
for (const provider of pageToolsWiring ? pageToolsWiring.toolProviders : []) chat.registerToolProvider(provider)
claudeEngine.subscribe({
  notification: (_engineId, message) => { void chat.handleNotification(message) },
  serverRequest: (_engineId, message) => { void chat.handleServerRequest(message) },
  connection: (_engineId, state) => { chat.setConnection('claude', state.ready, state.processLost ? { processLost: true } : undefined) },
})
antigravityBridge?.attachChat(chat)
if (chatStore) {
  try { chat.recoverInterruptedRuns() }
  catch (error) {
    chatStoreError = publicText(extractErrorText(error), 1000) || 'Local chat recovery failed'
    console.error('[egdesk-codex-bridge] local chat recovery unavailable:', chatStoreError)
  }
}
// CU-07: the user's Codex MCP servers ordinary threads inherit, by name and
// status only; read once per app-server connection, then kept current by
// startup notices. Bounded QA threads and a Card message's load disable them, so their notices are skipped.
const inheritedMcp = createInheritedMcpSync({
  request: (method, params) => appServerRequest(method, params),
  ready: () => appServerReady,
  ignoreThread: threadId => Boolean(threadId && (chat.threads.get(threadId)?.executionPolicy || chat.cardLoadedThreads.has(threadId))),
  onChange: servers => broadcast({ type: 'mcp.inherited', v: BRIDGE_PROTOCOL_VERSION, provider: PROVIDER_ID, inheritedMcp: servers, ts: Date.now() }),
})
const ensureChatAuth = createChatEngineAuth({ chat, refreshCodexAccount: refreshAccountState, getCodexAuth: () => authState })
// DM [보기 추천] (the person types options and asks for a recommendation) is hidden pending the owner's decision: it contradicts
// "the person just talks". Developer flag, default off: without it the capability is not listed and the route does not exist.
const CHAT_CHOICE_ENABLED = process.env.EGDESK_CHAT_CHOICE === 'on'
const handleChatHttp = createChatHttpHandler(chat, ensureChatAuth)
const handleComputerControlHttp = createComputerControlHttpHandler(chat, { port: BRIDGE_PORT })
// SUB-11: switching the Claude profile waits until no Claude turn runs (a
// running Run never moves); a new static check then re-gates the adapter.
const handleEngineProfilesHttp = createEngineProfilesHttpHandler({
  profiles: engineProfiles, port: BRIDGE_PORT, canAddAndLogin: canAddEngineProfileAndLogin,
  busy: engine => engine === 'claude' && claudeEngine.stats().activeTurns > 0,
  inUse: id => [...chat.threads].some(([cid, thread]) => thread.engineProfileId === id && chat.conversationBusy(cid)),
  refresh: async id => {
    await codexEngine.refresh(id)
    return publicEngines().find(row => row.id === 'codex') ?? null
  },
  onChange: () => {
    codexProfileServers.reconcile()
    // The new slot is unverified until its own probe returns. Retire the old
    // owner immediately, even if both slots later report the same address.
    claudeEngine.syncStatus()
    void claudeEngineStatus.refresh({ force: true }).catch(() => {})
    engineStatus.check()
  },
})
const handleHostControlHttp = createHostControlHttpHandler(hostControl, { port: BRIDGE_PORT })
// L4 c23: the briefing version chain survives a bridge restart (ids, kinds, material-key hashes, versions and content hashes only; 0600 in the bridge's data dir).
const briefingBindings = openBriefingBindings({ dataDir: path.join(dataDir, 'briefing') })
// Board arrangement gets a separate guarded client over the same isolated Decisions key and budget.
const handleBoardPresentationHttp = createBoardPresentationHttpHandler({ credentials: decisionCredentials, provider: decisionProvider,
  getMode: () => bridgeSettings.decisionContext.mode, budget: decisionBudget, port: BRIDGE_PORT, calibrationLog: decisionCalibrationLog, fetchImpl: decisionTransport.fetch,
  briefingBindings,
  // Briefing flow, `on` path. Publishing goes through the real context runtime; the design / redesign / new-component text comes from the answer's own model on a
  // private fork (egdesk-briefing-engine.mjs over codex-internal-turn.mjs). Off unless EGDESK_BRIEFING_FLOW=on here AND the chrome's egdesk.briefingFlow is "on" AND
  // the Decisions mode is on; otherwise the route answers 'no-engine' / 'mode' and does nothing. The advisory observe needs none of this.
  // Order: the Decision model decides the design guide and the subjective model fills the data (default); EGDESK_BRIEFING_ORDER=design-first keeps the earlier order for comparison.
  briefing: briefingDeps({ chat, contexts, enabled: process.env.EGDESK_BRIEFING_FLOW === 'on', order: process.env.EGDESK_BRIEFING_ORDER === 'design-first' ? 'design-first' : 'skeleton',
    // EGDESK_BRIEFING_FILL_CHECK=facts: judge only the filled pieces that carry a number, a date, a Latin word or a name (fewer tokens). Developer switch, default off (every piece).
    fillCheck: process.env.EGDESK_BRIEFING_FILL_CHECK === 'facts' ? 'facts' : 'all',
    // EGDESK_BRIEFING_COVERAGE=board: the cycle-19 whole-board coverage question, kept for comparison. Developer switch; default one question per fact.
    coverage: process.env.EGDESK_BRIEFING_COVERAGE === 'board' ? 'board' : 'facts',
    // EGDESK_BRIEFING_LAYERS=on (c44, default off): what the Decision settled before the fill is not reopened by the engine's wording (an undecided step sentence over sure cards stays).
    layers: process.env.EGDESK_BRIEFING_LAYERS === 'on' ? 'on' : 'off',
    // EGDESK_BRIEFING_PREFILL=on (c45, default off): the fill turn is sent while the answer is still being written and its reply is used when the request after the answer is identical.
    prefill: process.env.EGDESK_BRIEFING_PREFILL === 'on' ? 'on' : 'off',
    // EGDESK_BRIEFING_OUTPUT_SCHEMA=on: the briefing's fill / design turn is sent with a JSON Schema (Codex outputSchema) built from the render components' accepted shape. Default off.
    outputSchema: process.env.EGDESK_BRIEFING_OUTPUT_SCHEMA === 'on' ? 'on' : 'off' }) })
// Work-surface placement (egdesk-work-placement.mjs): where an Agent's visible work surface should open, judged at the conversation's heartbeat among options the
// canvas enumerated. Off unless EGDESK_WORK_PLACEMENT=advisory or on (and the Decisions mode is advisory or on, and the chrome's egdesk.workPlacement is "advisory" or "on"); it
// records what it would choose and changes nothing on the canvas.
const workPlacement = createWorkPlacement({ client: decisionClient, mode: () => bridgeSettings.decisionContext.mode, enabled: () => ['advisory', 'on'].includes(process.env.EGDESK_WORK_PLACEMENT),
  // 'on' additionally lets a decided "point" become a pointer fact, which the session heartbeat turns into ONE chat message (EGDESK_CONVERSATION_FLOW=on). Cards are never moved in either mode.
  live: () => process.env.EGDESK_WORK_PLACEMENT === 'on', calibrationLog: decisionCalibrationLog,
  // the run's own request and answer and its egress gate, for the content questions (L1 cycle 12); the card words come from the chrome (maySend cards only)
  contextFor: (key, options) => chat.placementContextFor(key, options) })
// A conversation the person deleted in the surface (POST /chat/conversation/forget): besides the runtime's own per-conversation state, the
// briefing bindings of its native conversation, the requester the window told for it, and its work-placement queue and pointer go.
registerConversationForgetters(chat, { briefingBindings, runRequesters, workPlacement, turnMemoryConfig }) // helper/egdesk-conversation-forgetters.mjs: briefing bindings, run requesters, work placement, pending readings (c17), conversation memory (c18)
registerConversationForgetters(chat, { chatPictures })
if (boardMultiCollabOn()) registerConversationForgetters(chat, { boardCollab: { forgetConversation: id => chat.forgetBoardCollab(id) } }) // what a Board room's members were given
if (wikiAgentMemory) {
  const emitEvent = chat.emitEvent
  chat.emitEvent = event => { emitEvent(event); wikiAgentMemory.onChatEvent(event) }
  registerConversationForgetters(chat, { wikiAgentMemory })
}
registerConversationForgetters(chat, { boardPresentation: handleBoardPresentationHttp }) // drop cached briefing prefills/lastViews when a conversation is forgotten
// The window's event streams (/events): when the last one has been gone for 10 s, nobody can read a message, so idle live sessions end
// (a working run keeps its heartbeat). A single conversation that is closed is told by the surface: POST /chat/session/close.
const windowWatch = createWindowWatch({ onGone: () => chat.closeIdleSessions() })
const handleWorkPlacementHttp = createWorkPlacementHttpHandler({ placement: workPlacement, heartbeatFor: key => chat.heartbeatFor(key), port: BRIDGE_PORT })
// L1 c20 Desk HUD routing: one yes/no question per row of the search field's own list; probabilities back, nothing runs. Off (404) unless
// EGDESK_HUD_ROUTING=advisory or on (and the Decisions mode is advisory or on; the chrome's egdesk.hudRouting decides whether it asks at all).
const hudRoutingEnabled = () => ['advisory', 'on'].includes(process.env.EGDESK_HUD_ROUTING)
const hudRouting = createHudRouting({ client: decisionClient, mode: () => bridgeSettings.decisionContext.mode, enabled: hudRoutingEnabled })
const handleHudRoutingHttp = createHudRoutingHttpHandler({ routing: hudRouting, enabled: hudRoutingEnabled, port: BRIDGE_PORT })
const handleRoomAccountHttp = createRoomAccountHttpHandler({ chat, enabled: () => process.env.EGDESK_ROOM_ACCOUNT === 'on', port: BRIDGE_PORT })
// Settings → 결정 모델 · OpenAI Decisions: key status/save/remove and the mode (works signed out).
const handleDecisionHttp = createDecisionHttpHandler({ store: decisionCredentials, provider: decisionProvider, verifyKey: key => decisionClient.verifyKey(key),
  budget: decisionBudget, model: decisionClient.model, mode: bridgeSettings.decisionContext, port: BRIDGE_PORT, boardPresentation: handleBoardPresentationHttp,
  providerUi: decisionProviderUi, geminiTier: decisionGeminiTier, warmup: decisionWarmup, onSettingsChanged: () => { browserDecisionGeneration++ } })
// Round j (L71, flag EGDESK_MEMBRAIN_ONTOLOGY=on, default off): the person's confirmation of a proposed plan change starts MemBrain's background ontology
// job. The decision model picks what changes; the subscription engine writes the new text on a private one-off turn of the confirming conversation
// (chat.internalText, no run or message); the store's write path applies it. Flag off: no object, no route, no capability.
const factSplitOn = () => process.env.EGDESK_MEMBRAIN_FACT_SPLIT === 'on'
// Round z (Z-O2): internal candidateSelection option under existing EGDESK_MEMBRAIN_DREAM flag (on+candidateSelection, default off).
const dreamRaw = process.env.EGDESK_MEMBRAIN_DREAM
const dreamCandidateSelectionOn = dreamRaw === 'on+candidateSelection'
const dreamOn = dreamRaw === 'on' || dreamCandidateSelectionOn
if (dreamOn) {
  // Deliberately use the selected Gemini client, not the cross-provider fallback. A missed call runs the private writer instead.
  const client = decisionProvider === 'gemini' ? modeGatedClient(recordDecisionCalls(decisionMainClient, decisionCallLog), {
    mode: () => bridgeSettings.decisionContext.mode, configured: () => decisionCredentials.getApiKey() !== null,
  }) : null
  chat.dream = createDream({ store: ensureOntologyStore, gate: createDreamGate({ client }), engine: (run, prompt) => chat.dreamText(run, prompt),
    ...(dreamCandidateSelectionOn ? { candidateSelector: createDreamCandidateSelector({ client }), candidateSelection: true } : {}),
    ...(factSplitOn() ? { factSplit: true } : {}),
    ...(chat.dreamAskNext ? { pendingQuestions: chat.dreamAskNext.pending } : {}),
    ...(chat.hostCompaction || chat.dreamAskNext ? { onCommitted(cid, profile, graph, id, run, resolves) {
      if (chat.runs.get(run.answerId) !== run || chat.deletedConversations.has(run.clientThreadId)) return
      chat.hostCompaction?.record(cid, profile, committedLabels(graph, id, cid, profile))
      chat.dreamAskNext?.committed(cid, profile, graph, id, resolves)
    } } : {}) })
}
const membrainOntology = dreamOn || process.env.EGDESK_MEMBRAIN_ONTOLOGY === 'on'
  ? createMembrainOntology({ oneTimeOf: turn => chat.oneTimeConversation(turn?.conversationId), dreamFor: dreamOn ? turn => chat.dreamEligible(chat.runFor(turn || {})) : null, dreamQuestions: dreamOn ? (conversationId => (ensureOntologyStore()?.changeLog() ?? []).filter(r => r.kind === 'dream_question' && !r.revertedAt && r.provenance.conversationId === conversationId && r.provenance.answerId).map(r=>({ answerId:r.provenance.answerId, changeId:r.changeId, state:'question', text:DREAM_QUESTION_TEXT }))) : null, enabled: () => process.env.EGDESK_MEMBRAIN_ONTOLOGY === 'on', createEnabled: () => process.env.EGDESK_MEMBRAIN_CREATE === 'on', planTime: () => process.env.EGDESK_MEMBRAIN_PLAN_TIME === 'on', planNoParts: () => process.env.EGDESK_MEMBRAIN_PLAN_NO_PARTS === 'on', factsEnabled: () => process.env.EGDESK_MEMBRAIN_FACTS === 'on', factSplit: factSplitOn, past: () => process.env.EGDESK_MEMBRAIN_PAST === 'on', replace: () => process.env.EGDESK_MEMBRAIN_REPLACE === 'on', recentContext: () => process.env.EGDESK_MEMBRAIN_RECENT_CONTEXT === 'on', completeCheck: () => process.env.EGDESK_MEMBRAIN_COMPLETE_CHECK === 'on', planSummary: () => process.env.EGDESK_MEMBRAIN_PLAN_SUMMARY === 'on', planQuestion: () => process.env.EGDESK_MEMBRAIN_PLAN_QUESTION === 'on', partialStep: () => process.env.EGDESK_MEMBRAIN_PARTIAL_STEP === 'on', structureQuestion: () => process.env.EGDESK_MEMBRAIN_STRUCTURE_QUESTION === 'on', subjectDetail: () => process.env.EGDESK_MEMBRAIN_SUBJECT_DETAIL === 'on', factTargets: () => process.env.EGDESK_MEMBRAIN_FACT_TARGETS === 'on', changeFact: () => process.env.EGDESK_MEMBRAIN_CHANGE_FACT === 'on', newThing: () => process.env.EGDESK_MEMBRAIN_NEW_THING === 'on', factRecent: () => process.env.EGDESK_MEMBRAIN_FACT_RECENT === 'on', multiThing: () => process.env.EGDESK_MEMBRAIN_MULTI_THING === 'on', rememberPrev: () => process.env.EGDESK_MEMBRAIN_REMEMBER_PREV === 'on', guide: () => process.env.EGDESK_MEMBRAIN_GUIDE === 'on', split: () => process.env.EGDESK_MEMBRAIN_SPLIT === 'on', splitBatch: () => process.env.EGDESK_MEMBRAIN_SPLIT_BATCH === 'on', research: () => process.env.EGDESK_MEMBRAIN_RESEARCH === 'on', auto: () => process.env.EGDESK_MEMBRAIN_AUTO === 'on', unsure: () => process.env.EGDESK_MEMBRAIN_UNSURE === 'on', failLine: () => process.env.EGDESK_MEMBRAIN_FAIL_LINE === 'on', failLog: qaTalkLogOn() ? line => console.error(line) : null, conflict: () => process.env.EGDESK_MEMBRAIN_CONFLICT === 'on', correctionFirst: () => process.env.EGDESK_MEMBRAIN_CORRECTION_FIRST === 'on', receiptValue: () => process.env.EGDESK_RECEIPT_VALUE === 'on', store: ensureOntologyStore,
    // Round l (L104, flag EGDESK_ONTOLOGY_AGENT_SCOPE): the Agent of the turn a proposal came from (its run's binding), so a DM report is written as that Agent's own record.
    agentScope: () => agentScopeOn(),
    // Round l (L109, flag EGDESK_ONTOLOGY_WINDOW_LOG, Z-FLAG-W3 default on; opt out with =off/0/false/no/disabled): the conversation's title (the room's name) goes into the change record for the ontology window.
    windowLog: () => isDefaultOnFlag(process.env.EGDESK_ONTOLOGY_WINDOW_LOG),
    roomOf: turn => { const run = chat.runFor(turn ?? {}); return windowLogRunRoomName({ run, titleOf: id => chat.store?.getConversation?.(id)?.title,
      boardTitleOf: room => { const boardId = chat.store?.getRoomBoard?.(room); return boardId ? (ensureOntologyStore()?.placeNodes?.().find(place => place.boardId === boardId)?.label ?? null) : null } }) || null },
    // Round m (L169, flag EGDESK_MEMBRAIN_REMEMBER_PREV): the assistant's last finished answer before this turn's message, in this turn's own conversation ('' when there is none; the caller masks and clips it).
    prevOf: turn => { const run = chat.runFor(turn ?? {}); const id = run?.clientThreadId ?? null; if (!id || typeof chat.store?.listMessages !== 'function') return ''
      let rows = []; let after = 0
      for (let i = 0; i < 30; i++) { const page = chat.store.listMessages(id, { afterSeq: after, limit: 100 }); rows = rows.concat(page?.messages ?? []); if (!page?.hasMore || page.nextCursor == null) break; after = page.nextCursor }
      const own = rows.findIndex(m => m?.role === 'user' && ((run.localRunId && m.localRunId === run.localRunId) || (run.requestId && m.requestId === run.requestId)))
      const before = (own >= 0 ? rows.slice(0, own) : rows).filter(m => m?.role === 'assistant' && m.status !== 'streaming' && m.status !== 'error' && typeof m.text === 'string' && m.text.trim())
      return before.length ? before[before.length - 1].text : '' },
    // Round l (L128): the person's own messages just before this turn's message, in this turn's own conversation (the Board member's thread when it is one): at most 3, 500 characters each, oldest first.
    recentOf: turn => { const run = chat.runFor(turn ?? {}); const id = run?.clientThreadId ?? null; if (!id || typeof chat.store?.listMessages !== 'function') return []
      let rows = []; let after = 0
      for (let i = 0; i < 30; i++) { const page = chat.store.listMessages(id, { afterSeq: after, limit: 100 }); rows = rows.concat(page?.messages ?? []); if (!page?.hasMore || page.nextCursor == null) break; after = page.nextCursor }
      const own = rows.findIndex(m => m?.role === 'user' && ((run.localRunId && m.localRunId === run.localRunId) || (run.requestId && m.requestId === run.requestId)))
      const before = (own >= 0 ? rows.slice(0, own) : rows).filter(m => m?.role === 'user' && typeof m.text === 'string' && m.text.trim())
      return before.slice(-3).map(m => m.text.trim().slice(0, 500)) },
    agentOf: turn => { const run = chat.runFor(turn ?? {}); if (!run) return undefined
      const profileId = run.profileBinding?.profileId ?? run.board?.profileId ?? null
      if (!profileId) return null
      let label = run?.board?.label ?? null
      if (!label) { try { const p = chat.profiles?.runProfile?.(profileId); label = p?.name ?? p?.binding?.name ?? p?.label ?? null } catch { label = null } }
      return { profileId, label: typeof label === 'string' && label.trim() ? label.trim().slice(0, 80) : null } },
    client: modeGatedClient(decisionClient, { mode: () => bridgeSettings.decisionContext.mode, configured: () => decisionConfigured() }),
    ...(decisionFallbackOn ? { fallbackActive: () => decisionClientBase.fallback.degraded() } : {}),
    // The runs of a conversation that are still its own: whether the answer that was to ask the person about the memory everyone reads did, and which message an answer belongs to.
    runsOf: conversationId => [...chat.runs.values()].filter(run => run.conversationId === conversationId && !chat.deletedRunBindings.has(run) && !(run.clientThreadId && chat.deletedConversations.has(run.clientThreadId))),
    writeText: async ({ prompt, turn, signal }) => {
      const run = chat.runFor(turn ?? {})
      return run ? chat.membrainText(run, prompt, { timeoutMs: 80_000, signal }) : null
    } })
  : null
// Round y (O-14): execute memory cancel/forbid before turn/start under existing MemBrain AUTO flags and pass verified outcome to the engine.
if (membrainOntology && process.env.EGDESK_MEMBRAIN_AUTO === 'on') chat.membrainPreTurn = input => membrainOntology.handlePreTurn(input)
// Flag EGDESK_AGENT_PROJECTS: the words of an Agent's other projects go along only without what was forgotten or corrected. Whatever wrote the memory, and whether it still does: also with the MemBrain flags off.
// No memory to read is an error, so that nothing goes along.
if (agentProjectsOn()) chat.readMemoryGraph = () => { const store = ensureOntologyStore(); if (!store) throw new Error('memory store unavailable'); return store.readGraph() }
// Flag EGDESK_MEMBRAIN_CORRECTION_FIRST (default off; only with AUTO): what the person corrected in this conversation goes first in the attached material, also before its record is finished (egdesk-membrain-correction-first.mjs).
if (membrainOntology && process.env.EGDESK_MEMBRAIN_AUTO === 'on' && process.env.EGDESK_MEMBRAIN_CORRECTION_FIRST === 'on') chat.membrainCorrections = input => membrainOntology.corrections(input)
if (chat.membrainCorrections) registerConversationForgetters(chat, { corrections: membrainOntology }) // the words waiting for their record go with the conversation
if (chat.membrainPreTurn && agentScopeOn()) registerConversationForgetters(chat, { corrections: membrainOntology }) // so does the question whether a forgotten value also goes from the memory everyone reads (the same forgetter, once)
// Flag EGDESK_CHAT_SETTINGS_BY_TALK (default off): a person's words that ask this conversation to answer more carefully or faster move its effort one step.
const chatSettingsTalk = process.env.EGDESK_CHAT_SETTINGS_BY_TALK === 'on'
  ? createSettingsTalk({ ...qaTalkOpt, enabled: () => process.env.EGDESK_CHAT_SETTINGS_BY_TALK === 'on', store: () => chatStore, client: modeGatedClient(decisionClient, { mode: () => bridgeSettings.decisionContext.mode, configured: () => decisionConfigured() }) })
  : null
// Flag EGDESK_BOARD_BIND_BY_TALK (default off; only with EGDESK_BOARD_THREAD_BIND): a person's words that ask to connect this Board Thread to a Board, disconnect it or take that back.
const boardBindOn = () => process.env.EGDESK_BOARD_BIND_BY_TALK === 'on' && process.env.EGDESK_BOARD_THREAD_BIND === 'on'
const boardBindTalk = boardBindOn()
  ? createBoardBindTalk({ ...qaTalkOpt, enabled: boardBindOn, store: () => chatStore, client: modeGatedClient(decisionClient, { mode: () => bridgeSettings.decisionContext.mode, configured: () => decisionConfigured() }) })
  : null
// Flag EGDESK_RUN_PROJECT_BY_TALK (default off): a person's words that ask to do this request in another project set that request's run project (one decision question before the send).
const runProjectTalk = process.env.EGDESK_RUN_PROJECT_BY_TALK === 'on'
  ? createRunProjectTalk({ ...qaTalkOpt, enabled: () => process.env.EGDESK_RUN_PROJECT_BY_TALK === 'on', store: () => chatStore, client: modeGatedClient(decisionClient, { mode: () => bridgeSettings.decisionContext.mode, configured: () => decisionConfigured() }) })
  : null
if (procedureTalkOn()) pageToolsWiring?.setProcedureTalk?.({ on: () => procedureTalkOn() && procedureTalk !== null && decisionUsable(), note: args => procedureTalk?.note(args), toolNote: PROCEDURE_TALK_TOOL_NOTE })
if (procedureTalkOn()) procedureTalk = createProcedureTalk({ ...qaTalkOpt, enabled: () => procedureTalkOn(), procedures, store: () => chatStore, client: modeGatedClient(decisionClient, { mode: () => bridgeSettings.decisionContext.mode, configured: () => decisionConfigured() }) })
// Flag EGDESK_TALK_RESULTS_TO_ENGINE (default off): reads the receipts of the flows that are on now (a flow that is off showed the person nothing); MemBrain's automatic records come with their times.
const talkResultsReader = createTalkResults({ enabled: () => talkResultsOn(), store: () => chatStore,
  shown: () => ({ membership: boardMembershipTalk !== null, bind: boardBindTalk !== null, procedure: procedureTalkOn() && procedureTalk !== null, settings: chatSettingsTalk !== null, memo: memoByTalk !== null, membrain: membrainOntology !== null }),
  records: async conversationId => (await membrainOntology?.receipts?.({ conversationId, times: true }))?.receipts ?? null })
// Flag EGDESK_BOARD_MEMBERSHIP_BY_TALK (default off): a person's words in a DM that ask to put the focused card or the conversation's own chat card into a Board, take it out or take that back.
const boardMembershipOn = () => process.env.EGDESK_BOARD_MEMBERSHIP_BY_TALK === 'on'
const boardMembershipTalk = boardMembershipOn()
  ? createBoardMembershipTalk({ ...qaTalkOpt, enabled: boardMembershipOn, store: () => chatStore, client: modeGatedClient(decisionClient, { mode: () => bridgeSettings.decisionContext.mode, configured: () => decisionConfigured() }) })
  : null
// Flag EGDESK_SHOW_BY_TALK (default off, round o lane SHOWBYTALK): a person's words in a DM that ask to see a card on the Desk; the screen brings it into view and rings it (no receipt, nothing stored).
const showByTalkOn = () => process.env.EGDESK_SHOW_BY_TALK === 'on'
const showByTalk = showByTalkOn()
  ? createShowByTalk({ ...qaTalkOpt, enabled: showByTalkOn, client: modeGatedClient(decisionClient, { mode: () => bridgeSettings.decisionContext.mode, configured: () => decisionConfigured() }) })
  : null
// Flag EGDESK_BOARD_OPEN_BY_TALK (default off, round p lane BOARDOPEN): a person's words in a DM that ask to open or switch to a saved Board; the screen opens it through the rail's own function (no receipt, nothing stored).
const boardOpenOn = () => process.env.EGDESK_BOARD_OPEN_BY_TALK === 'on'
const boardOpenTalk = boardOpenOn()
  ? createBoardOpenTalk({ ...qaTalkOpt, enabled: () => boardOpenOn() && decisionUsable(), client: modeGatedClient(decisionClient, { mode: () => bridgeSettings.decisionContext.mode, configured: () => decisionConfigured() }) })
  : null
// Flag EGDESK_MEMORY_SHOW_BY_TALK (default off, round p lane MEMSHOW): a person's words in a DM that ask to see what is remembered about a thing; the screen opens the Ontology window on that concept (no receipt, nothing stored).
const memoryShowOn = () => process.env.EGDESK_MEMORY_SHOW_BY_TALK === 'on'
const memoryShowTalk = memoryShowOn()
  ? createMemoryShowTalk({ ...qaTalkOpt, enabled: () => memoryShowOn() && decisionUsable(), graph: async () => (await ensureOntologyStore())?.readGraph?.() ?? null, client: modeGatedClient(decisionClient, { mode: () => bridgeSettings.decisionContext.mode, configured: () => decisionConfigured() }) })
  : null
const memoryFlowOn = () => process.env.EGDESK_MEMORY_FLOW_BY_TALK === 'on'
const memoryFlowTalk = memoryFlowOn()
  ? createMemoryFlowTalk({ ...qaTalkOpt, enabled: () => memoryFlowOn() && decisionUsable(), graph: async () => (await ensureOntologyStore())?.readGraph?.() ?? null, client: modeGatedClient(decisionClient, { mode: () => bridgeSettings.decisionContext.mode, configured: () => decisionConfigured() }) })
  : null
// Flag EGDESK_MEMO_BY_TALK (default off, round p lane MEMOBYTALK): a person's words in a DM that ask to keep something (their words or the answer just given) as a memo card, or to take that memo back.
const memoByTalkOn = () => process.env.EGDESK_MEMO_BY_TALK === 'on'
const memoByTalk = memoByTalkOn()
  ? createMemoByTalk({ ...qaTalkOpt, enabled: memoByTalkOn, store: () => chatStore, client: modeGatedClient(decisionClient, { mode: () => bridgeSettings.decisionContext.mode, configured: () => decisionConfigured() }) })
  : null
// Flag EGDESK_TALK_UNDO_LAYOUT (default off, round z+ Z-S4 / G2-10): a person's words in a DM that ask to undo or redo recent manual card placement on the Desk.
const talkUndoLayoutOn = () => process.env.EGDESK_TALK_UNDO_LAYOUT === 'on'
const talkUndoLayout = talkUndoLayoutOn()
  ? createTalkUndoLayout({ ...qaTalkOpt, enabled: () => talkUndoLayoutOn() && decisionUsable(), client: modeGatedClient(decisionClient, { mode: () => bridgeSettings.decisionContext.mode, configured: () => decisionConfigured() }) })
  : null
// Shared live telemetry + quota readers for /v1/resource-utilization and opt-in GET /ontology/graph?includeResources=1 (read-only, zero SQLite writes, zero PII).
const sampleLiveSystemResources = () => systemResourceMonitor.sample(
  isDefaultOnFlag(process.env.EGDESK_IDLE_QUIET_POLLING) ? { detailOpen: false, occluded: false } : undefined
)
let localQuotaWindowStore = null
try {
  localQuotaWindowStore = createLocalQuotaWindowStore({ dataDir })
} catch {
  localQuotaWindowStore = null
}
const readLiveLocalQuotaWindows = () => {
  if (!localQuotaWindowStore) return []
  try { return localQuotaWindowStore.list() } catch { return [] }
}
const countLiveActiveWorkers = () => {
  let activeChatRuns = 0
  try {
    for (const run of chat.runs.values()) {
      if (!['completed', 'interrupted', 'failed', 'cancelled', 'unknown', 'unavailable'].includes(run?.status)) {
        activeChatRuns += 1
      }
    }
  } catch {}
  let claudeTurns = 0
  try { claudeTurns = Number(claudeEngine.stats?.().activeTurns) || 0 } catch {}
  return Math.max(activeChatRuns, claudeTurns)
}
// For the launcher: may this bridge be ended now to start newer code? Anything a person started and could lose counts: turns,
// open terminals, a recording, a sign-in, a planned step, a request still being answered. Unreadable is null, never zero.
const bridgeFolder = (() => { try { return bridgeFolderId() } catch { return null } })()
let openRequests = 0
const countRunningWork = () => {
  try {
    const turns = [...chat.runs.values()].filter(run => !['completed', 'interrupted', 'failed', 'cancelled'].includes(run?.status)).length
    const engines = claudeEngine.stats().activeTurns + (antigravityBridge ? antigravityBridge.engine.stats().activeTurns : 0)
    const others = Number(authState.loginInProgress === true) + Number(screenRecording.snapshot().status !== 'idle')
      + Math.max(0, openRequests - clients.size - 1) // without the event streams and this very request
    const count = Math.max(turns, engines) + terminalRegistry.active.size + (workflow?.runningTasks() ?? 0) + others
    return Number.isInteger(count) ? count : null
  } catch { return null }
}
const isLiveUserForegroundActive = () => {
  try {
    const rows = presenceMirror.snapshot()
    return Array.isArray(rows) && rows.some(row => row?.self === true && row?.active === true)
  } catch { return false }
}
const readLiveResourceTelemetry = async () => {
  let systemSnapshot = null
  try { systemSnapshot = await sampleLiveSystemResources() } catch { systemSnapshot = null }
  const totalBytes =
    systemSnapshot?.memory?.status === 'ok' &&
    typeof systemSnapshot.memory.totalBytes === 'number' &&
    Number.isFinite(systemSnapshot.memory.totalBytes) &&
    systemSnapshot.memory.totalBytes > 0
      ? systemSnapshot.memory.totalBytes
      : undefined
  let darwinMemory = null
  if (process.platform === 'darwin') {
    try {
      darwinMemory = sampleDarwinActiveMemoryRatio({ totalBytes, cacheMs: 5000 })
    } catch {
      darwinMemory = null
    }
  }
  return extractBridgeTelemetry({
    sample: systemSnapshot,
    darwinMemory,
    activeWorkers: countLiveActiveWorkers(),
    userForegroundActive: isLiveUserForegroundActive(),
  })
}
const readLiveCodexAuthSnapshot = () => ({
  isLoggedIn: authState.isLoggedIn === true,
  authMode: authState.authMode ?? null,
  rateLimits: authState.rateLimits ?? null,
})
const readLiveClaudeEngineSnapshot = () => {
  try { return claudeEngine.summary?.() ?? null } catch { return null }
}
const readLiveOntologyResourceNodes = async () => {
  const nowMs = Date.now()
  const telemetry = await readLiveResourceTelemetry()
  const quotas = extractBridgeQuotas({
    codexAuth: readLiveCodexAuthSnapshot(),
    claudeEngine: readLiveClaudeEngineSnapshot(),
    localQuotas: readLiveLocalQuotaWindows(),
    nowMs,
  })
  return buildOntologyResourceNodes({ telemetry, quotas, nowMs }).nodes
}

const resolveLiveOntologyVpcSource = ({ originHost, resourceHost, transcriptRef } = {}) => {
  if (!vpcRegistry) return null
  const resolved = resolveVpcOntologySource({ registry: vpcRegistry, originHost, transcriptRef })
  const sess = vpcRegistry.getSession(originHost)
  return {
    ...resolved,
    resourceHost: sess?.resourceHost || resourceHost || OWNER_HOST_ID,
    label: sess?.label || null,
    archivedAt: sess?.archivedAt ?? null,
    purgedAt: sess?.transcriptsPurgedAt ?? resolved.purgedAt ?? null,
  }
}

const handleOntologyHttp = createOntologyHttpHandler({ binding: () => ontologyBinding, store: ensureOntologyStore, runtime: sqliteRuntime, port: BRIDGE_PORT, membrain: membrainOntology, settingsTalk: chatSettingsTalk, boardBindTalk, runProjectTalk, ...(boardMembershipTalk ? { boardMembershipTalk } : {}), ...(showByTalk ? { showTalk: showByTalk } : {}), ...(boardOpenTalk ? { boardOpenTalk } : {}), ...(memoryShowTalk ? { memoryShowTalk } : {}), ...(memoByTalk ? { memoTalk: memoByTalk } : {}), ...(talkUndoLayout ? { talkUndoLayout } : {}),
  ...(memoryFlowTalk ? { memoryFlowTalk } : {}),
  ...(memoryUpkeepOn() ? { upkeep: () => memoryUpkeep } : {}), // GET /ontology/upkeep/notices and the routes beside it; absent flag: unknown routes
  // Round l (L109, flag EGDESK_ONTOLOGY_WINDOW_LOG, Z-FLAG-W3 default on; opt out with =off/0/false/no/disabled): the window's MemBrain log and its revert path.
  windowLog: () => isDefaultOnFlag(process.env.EGDESK_ONTOLOGY_WINDOW_LOG),
  // Round o (ONTOLINT, flag EGDESK_ONTOLOGY_LINT, default on; opt out with =off/0/false/no/disabled): GET /ontology/lint, POST /ontology/lint/repair, and findings on the graph.
  lint: () => isDefaultOnFlag(process.env.EGDESK_ONTOLOGY_LINT),
  // Lane CONFLICT2 (EGDESK_ONTOLOGY_LOG_LINK, Z-FLAG-W3 default on; opt out with =off/0/false/no/disabled; only with the window log): a log row names its fact and links to it on the window's graph.
  logLink: () => isDefaultOnFlag(process.env.EGDESK_ONTOLOGY_LOG_LINK),
  // A separate, host-pinned development source. No DB opens until an authorized map read.
  wikiReader: createWikiReader(process.env, dataDir),
  // Flag EGDESK_ONTOLOGY_MAP_V2: marks /ontology/graph for the power-user ontology world debug view.
  // Enabled by default via EGDESK_ONTOLOGY_HUMAN_MAP (W2, D1 default on unless =off/0/false/no/disabled) unless explicitly disabled by EGDESK_ONTOLOGY_MAP_V2=off/0/false/no/disabled.
  mapV2: () => process.env.EGDESK_ONTOLOGY_MAP_V2 === 'on'
    || (!['off', '0', 'false', 'no', 'disabled'].includes(String(process.env.EGDESK_ONTOLOGY_HUMAN_MAP ?? '').trim().toLowerCase())
      && !['off', '0', 'false', 'no', 'disabled'].includes(String(process.env.EGDESK_ONTOLOGY_MAP_V2 ?? '').trim().toLowerCase())),
  // Flag EGDESK_MEMBRAIN_FACT_SPLIT (default off): marks /ontology/graph for displayFact/quote split rendering.
  factSplit: factSplitOn,
  // Opt-in GET /ontology/graph?includeResources=1: ephemeral projection of live local machine + quota reset timelines (never persisted to SQLite).
  readResourceNodes: readLiveOntologyResourceNodes,
  // Wave 46: live VPC provenance resolution (`active | archived | purged` + P15 notice) for VPC-originated membrainLog entries.
  resolveVpcSource: resolveLiveOntologyVpcSource,
  resolveProjectWorkspace: request => localFiles.resolveProjectWorkspace(request),
  codeMapBridge: () => codeMapBridge,
  codeMapRepoRoot: () => codeMapRoots?.roots?.()[0] ?? null })
const handleMemoryEvidenceHttp = createMemoryEvidenceHttpHandler({ port: BRIDGE_PORT,
  ensureAuth: hints => ensureChatAuth(hints, { allowIsolated: true, requireClientPair: true }),
  resolveDm: hints => chat.memoryDmAuthority(hints), captures: contextStore, getEvidence: getMemoryEvidence,
  getMode: () => bridgeSettings.decisionContext.mode, getModel: () => decisionMainClient.model, sourceLink: () => isDefaultOnFlag(process.env.EGDESK_MEMORY_SOURCE_LINK) })
const handleContextHttp = createContextHttpHandler(contexts, ensureChatAuth, { port: BRIDGE_PORT })
// Like /chat/history, profiles stay editable while Codex is signed out.
const handleProfileHttp = createProfileHttpHandler({ store: () => profileStore, port: BRIDGE_PORT })
// Desk and Board routes also work signed out (local data only).
const handleDeskHttp = createDeskHttpHandler({ store: () => deskStore, port: BRIDGE_PORT })
// Round l (L103, flag EGDESK_PLACE_TOPICS_GRAPH=on + EGDESK_PLACE_TOPICS=on, default off): after a Board write (rename, trash, delete, restore) the graph's place nodes are brought in step with the Desk.
const placeGraphOn = () => placeTopicsGraphEnabled(process.env.EGDESK_PLACE_TOPICS_GRAPH, process.env.EGDESK_PLACE_TOPICS)
function syncPlaceGraphSoon(req) {
  if (req.method === 'GET' || !placeGraphOn() || !/\/boards\/|board-agent|ask/i.test(String(req.url ?? ''))) return
  setImmediate(() => { syncPlaceGraph({ ontology: ensureOntologyStore, desk: () => deskStore, ...(isDefaultOnFlag(process.env.EGDESK_PERF_BOARD_SCALE) ? { perfBoardScale: true } : {}) }) })
}
function syncPlaceGraphAfter(req, res) {
  if (req.method === 'GET' || !placeGraphOn() || !/\/boards\/|board-agent|ask/i.test(String(req.url ?? ''))) return
  res.once('finish', () => { if (res.statusCode < 400) syncPlaceGraphSoon(req) })
}
if (placeGraphOn()) setImmediate(() => { syncPlaceGraph({ ontology: ensureOntologyStore, desk: () => deskStore, ...(isDefaultOnFlag(process.env.EGDESK_PERF_BOARD_SCALE) ? { perfBoardScale: true } : {}) }) })
// RT-03 .egdesk export/inspect/import over the same local stores (signed out too).
// Exports go to ~/Downloads/EG-Desk, or <app data>/exports without a Downloads folder.
// RT-03 opt-in extras: captures of the signed-in account and local File drafts (off unless asked, D-R3).
const portableAttachments = createContextAttachmentProvider({ store: contextStore, ownerKey: () => publicAuthIdentityKey(authState),
  // L1 c25 (flag EGDESK_ROOM_ACCOUNT=on): captures of rooms on Agent profiles are stored under those accounts; the export lists them too
  ...(process.env.EGDESK_ROOM_ACCOUNT === 'on' ? { ownerKeys: () => [publicAuthIdentityKey(authState), ...codexProfileServers.residentIds().map(id => codexEngine.ownerKey(id))] } : {}) })
const portableFileDrafts = createManagedDraftProvider({ directory: path.join(dataDir, 'file-drafts') })
const boardAskBindingKey = randomBytes(32)
const boardAgentAsk = createBoardAgentAskService({
  desk: deskStore, profiles: profileStore, selectContext: selectBoardAgentContext, calibrationLog: decisionCalibrationLog,
  decisionStatus: () => {
    const key = decisionCredentials.getApiKey()
    const mode = bridgeSettings.decisionContext.mode
    if (!key || mode === 'off') return null
    const bindingId = createHmac('sha256', boardAskBindingKey).update(JSON.stringify([key, decisionCredentials.savedAt(), mode, decisionNamedClient.model])).digest('hex')
    return { mode, model: decisionNamedClient.model, client: decisionNamedClient, bindingId }
  },
  draft: createBoardAgentDraftTransport({ readConfig: createBoardAgentDraftConfigReader({ dataDir, getDecisionApiKey: () => decisionCredentials.getApiKey() }) }),
  draftPreview: replyStyle => `${BOARD_AGENT_DRAFT_INSTRUCTIONS}\n${BOARD_AGENT_DRAFT_REPLY_STYLES[replyStyle]}`,
})
const handleBoardAgentAskHttp = createBoardAgentAskHttpHandler({ service: boardAgentAsk, port: BRIDGE_PORT })
const handlePortableHttp = createPortableHttpHandler({ desk: () => deskStore, chat: () => chatStore, profiles: () => profileStore, attachments: portableAttachments, fileDrafts: portableFileDrafts, appDataDir: dataDir, port: BRIDGE_PORT })
// Task graph (CHAT-06): /tasks/*, /task-sources; events (RT-06): /events/browser,
// /events/recent; SSE workflow.event and task.graph frames on /events.
workflow = await openWorkflowRuntime({
  dataDir, chat, port: BRIDGE_PORT, broadcast: event => broadcast(event),
  ensureAuth: hints => ensureChatAuth(hints), getOwnerKey: () => publicAuthIdentityKey(authState), maxConcurrency: 2, localCapacity,
  // L1 c25 (flag EGDESK_ROOM_ACCOUNT=on, default off; owner decision U11): a plan belongs to the account of its room's profile slot; steps, sources and the
  // delegation scope use that account. Off: roomSlotOf answers nothing and every plan uses the default sign-in, as before.
  ownerKeyFor: browserOwnerKeyFor, roomKeyed: () => process.env.EGDESK_ROOM_ACCOUNT === 'on',
  rootInUse: rootId => contexts.usesRoot(rootId),
  roomSlotOf: origin => {
    if (process.env.EGDESK_ROOM_ACCOUNT !== 'on') return undefined
    const slot = origin?.engineProfileId ?? chat.threadEngineProfile(origin?.conversationId)
    return isProfileSlot(slot) ? slot : undefined
  },
})
// Flag EGDESK_MEMORY_UPKEEP (default off): the memory's upkeep, made further down, and the connected folders it may hold a file against.
let memoryUpkeep = null
const memoryFolder = memoryUpkeepOn() ? followConnectedFolders(workflow) : null
let codeMapBridge = null
const codeMapRoots = isCodeMapRustEnabled(process.env) ? trackCodeMapRoots(workflow) : null
// What a person asked an Agent to say again at a time they named (/chat/reminders). Deleting a conversation, archiving or deleting its Agent, or taking back its project calls off what waits there.
if (agentRemindersOn()) {
  agentReminders = createAgentReminderService({
    store: () => workflow?.workflowStore?.reminders, chat, chatStore: () => chatStore, profiles: () => profileStore,
    projectState: agentProjectsOn() ? scope => localFiles.inspectAgentProject(scope) : null,
    broadcast: event => broadcast({ v: BRIDGE_PROTOCOL_VERSION, provider: PROVIDER_ID, ...event, ts: Date.now() }, 2),
  })
  registerConversationForgetters(chat, { agentReminders })
  // It hears that a room got free, and stops before the stores close, where the workflow runtime does; an Agent's end it hears where the profile store saves it. Off, all three are as they were.
  const { onChatEvent, close } = workflow
  workflow.onChatEvent = event => { agentReminders.onChatEvent(event); return onChatEvent(event) }
  workflow.close = async () => { await agentReminders.close(); return close() }
  if (profileStore) {
    const { lifecycle } = profileStore
    profileStore.lifecycle = (profileId, action) => {
      const profile = lifecycle(profileId, action)
      try { agentReminders.onProfileLifecycle({ profileId, action }) } catch {} // the Agent has changed either way, and it is looked at again before anything is said
      return profile
    }
  }
}
const handleAgentReminderHttp = agentReminders ? createAgentReminderHttpHandler({ service: agentReminders, port: BRIDGE_PORT }) : null
if (procedureFlagOn() && workflow.workflowStore) {
  try {
    procedureDiskJournal = openDiskActJournal({ filename: path.join(dataDir, 'workflow-store', 'procedure-journal.sqlite') })
    registerConversationForgetters(chat, { procedureJournal: procedureDiskJournal }) // deleting a conversation drops its journaled acts
  } catch (error) { console.error('[egdesk-codex-bridge] procedure journal unavailable:', publicText(extractErrorText(error), 1000) || 'error') }
  procedureService = createProcedureService({ store: workflow.workflowStore, journal: browserToolService.procedureJournal })
  if (procedureAutoOn() || procedureService.keepsSuggestion()) registerConversationForgetters(chat, { procedureAuto: procedureService }) // deleting a conversation drops the shorter ways seen in it that nobody took yet, also those left from when the switch was on
}
if (wikiAgentMemory) {
  const watchRoot = workflow.watchRoot
  workflow.watchRoot = root => { wikiAgentMemory.noteRoot(root); return watchRoot(root) }
}
const detachContextServices = contexts.attachServices({ bus: workflow.bus, settings: bridgeSettings.contextSuggest, boards: deskStore, onSourcesTracked: () => workflow.settleRoots() })
let agentWikiRuntime = null
if (typeof createAgentWikiRuntime === 'function') {
  try {
    agentWikiRuntime = createAgentWikiRuntime({ dataDir, ...(wikiAgentMemory ? { maxOpenStores: 64 } : {}) }) // on, the '기억' tab looks at every Agent's store each time it is opened
    if (wikiAgentMemory) wikiAgentMemory.attach(workflow.bus, { owner: 'egdesk-local' })
    else agentWikiRuntime.attachWorkflowEventBus(workflow.bus, { owner: 'egdesk-local' })
  } catch (error) {
    console.error('[egdesk-codex-bridge] agent wiki runtime unavailable:', publicText(extractErrorText(error), 1000) || 'error')
  }
}
const handleAgentWikiHttp = typeof createAgentWikiHttpHandler === 'function'
  ? createAgentWikiHttpHandler({
    runtime: wikiAgentMemory && agentWikiRuntime ? wikiOfEveryAgent(agentWikiRuntime) : agentWikiRuntime,
    enabled: () => Boolean(agentWikiRuntime),
    send: sendJson,
    readBody: readJsonBody,
    port: BRIDGE_PORT,
    guard: guardBridgeRequest,
  })
  : async () => false
for (const root of pendingFileRoots.values()) workflow.watchRoot(root)
pendingFileRoots.clear()
if (workflow.snapshot().taskError) console.error('[egdesk-codex-bridge] local task storage unavailable:', workflow.snapshot().taskError)
// Flag EGDESK_MEMORY_UPKEEP (default off: no object, no file, no subscription, no route): memories that are wrong or past their time are put right in the background, whoever is looking.
if (memoryUpkeepOn()) {
  memoryUpkeep = createMemoryUpkeep({ dataDir, store: ensureOntologyStore, wiki: agentWikiRuntime, engine: request => chat.upkeepText(request), readTurn: turn => chat.upkeepWords(turn),
    resolveRoot: memoryFolder, autoOn: () => Boolean(membrainOntology) && process.env.EGDESK_MEMBRAIN_AUTO === 'on', agentScope: agentScopeOn,
    agentLabelOf: id => { try { const profile = profileStore?.get(id); return profile && profile.lifecycle !== 'deleted' ? (profile.active ?? profile.head)?.body?.name ?? null : null } catch { return null } },
    notify: notice => broadcast({ type: 'memory.upkeep.notice', v: BRIDGE_PROTOCOL_VERSION, notice }), log: line => console.error(`[egdesk-codex-bridge] ${line}`) })
  chat.memoryUpkeep = memoryUpkeep
  registerConversationForgetters(chat, { memoryUpkeep })
  membrainOntology?.onTurnSettled(turn => memoryUpkeep.leaveTurn(turn)) // what the person took back or asked not to keep is not written later either
  workflow.bus.subscribe({ owner: 'egdesk-local', topics: ['file.changed'], batch: 64 }, events => { memoryUpkeep.onFilesChanged(events.map(event => event.payload)) })
  // Shutdown closes the workflow while the stores are still open: the upkeep stops just before it, and what is left stays on its list.
  const closeWorkflow = workflow.close
  workflow.close = async () => { try { await memoryUpkeep.close() } catch {} return closeWorkflow.call(workflow) }
  memoryUpkeep.sweepPending({ reason: 'startup' })
}
// Flag EGDESK_CODEMAP_RUST (default off: zero process, zero subscription): lazy Rust `code-map serve --stdio` client for internal context, links and file.changed refresh (R2).
if (isCodeMapRustEnabled(process.env)) {
  codeMapBridge = createCodeMapBridge({
    env: process.env,
    resolveRoot: codeMapRoots.resolveRoot,
    allowedRoots: () => {
      const mounted = codeMapRoots.roots()
      const configured = Array.isArray(contextStore.allowedRoots) ? contextStore.allowedRoots : []
      return configured.length > 0 ? [...new Set([...configured, ...mounted])] : null
    },
    log: line => console.error(`[egdesk-codex-bridge] ${line}`),
  })
  chat.codeMap = {
    provider: createCodeMapToolProvider(codeMapBridge),
    enabled: () => codeMapBridge.isEnabled(),
    context: (params, options) => codeMapBridge.context(params, options),
    concepts: (params, result) => codeMapConceptText({ store: ontologyStore, codeMap: codeMapBridge, params, result }),
    refresh: (params, options) => codeMapBridge.refresh(params, options),
    links: (params, options) => codeMapBridge.links(params, options),
  }
  chat.registerToolProvider(chat.codeMap.provider)
  workflow.bus.subscribe({ owner: 'egdesk-local', topics: ['file.changed'], batch: 64 }, events => {
    const payloads = events.map(event => event.payload)
    void codeMapBridge.onFilesChanged(payloads).then(async () => {
      const grouped = new Map()
      for (const item of payloads) {
        if (!item || typeof item !== 'object') continue
        const rootDir = typeof item.cwd === 'string' && path.isAbsolute(item.cwd) ? item.cwd
          : typeof item.rootId === 'string' ? codeMapRoots.resolveRoot(item.rootId) : null
        const rel = typeof item.relativePath === 'string' ? item.relativePath : typeof item.path === 'string' ? item.path : null
        if (!rootDir || !rel || rel.includes('#')) continue
        let list = grouped.get(rootDir)
        if (!list) { list = new Set(); grouped.set(rootDir, list) }
        list.add(rel)
      }
      if (grouped.size === 0) return
      let store = null
      try { store = ensureOntologyStore() } catch { store = null }
      if (!store) return
      for (const [repoRoot, files] of grouped) {
        try {
          await reconcileCodeLinksForFiles({ store, codeMap: codeMapBridge, repoRoot, filePaths: [...files] })
        } catch (error) {
          console.error(`[egdesk-codex-bridge] code-map ontology reconcile failed: ${String(error?.code ?? error?.message ?? 'error').slice(0, 120)}`)
        }
      }
    }).catch(error => {
      console.error(`[egdesk-codex-bridge] code-map file.changed reconcile failed: ${String(error?.code ?? error?.message ?? 'error').slice(0, 120)}`)
    })
  })
  const closeForCodeMap = workflow.close
  workflow.close = async () => { try { await codeMapBridge.close() } catch {} return closeForCodeMap.call(workflow) }
  process.once('exit', () => { try { codeMapBridge?.disposeSync?.() } catch {} })
}
// ChatGPT plan usage of the signed-in identity, refreshed after sign-in and
// after each turn; a failed read leaves rateLimits as it was (null at first).
const rateLimitSync = createRateLimitSync({
  request: (method, params) => appServerRequest(method, params),
  auth: () => authState,
  ready: () => appServerReady,
  update: patch => updateAuthState(patch),
})
// SUB-14: auth/quota/permission rejections of Codex turns → authState.accessFailure.
const accessTracker = createAccountAccessTracker({ auth: () => authState, update: patch => updateAuthState(patch) })

function authSnapshot() {
  const usage = usageDisplay(authState.rateLimits, Date.now())
  // `access` tells 로그인 필요 / 인증 만료 / 한도 도달 / 권한 부족 apart (SUB-14).
  return { ...authState, usage, access: accountAccessState(authState, usage, Date.now()) }
}

function updateAuthState(patch, { broadcastStatus = true } = {}) {
  const previousAccount = modelAccountKey(authState)
  Object.assign(authState, patch, { lastRefresh: Date.now() })
  if (modelAccountKey(authState) !== previousAccount) accountAccessEpoch += 1
  if (broadcastStatus) {
    emitAuthStatus()
    broadcast({ type: 'auth-status', status: authSnapshot() })
  }
  // auth.changed carries signedIn only; the account key is compared in memory.
  workflow?.observeAuth({ signedIn: authState.isLoggedIn === true, accountKey: modelAccountKey(authState) })
  engineStatus.check()
}

function authStatusTextFor(snapshot) {
  if (snapshot.isLoggedIn) {
    return snapshot.accountEmail
      ? `Logged in as ${snapshot.accountEmail}`
      : snapshot.authMode === 'chatgpt'
        ? 'Logged in with ChatGPT'
        : 'Logged in'
  }
  if (snapshot.loginInProgress) {
    return 'Signing in…'
  }
  return snapshot.requiresOpenaiAuth ? 'Login required' : 'Ready'
}

function resetLoginState() {
  if (loginPollTimer) {
    clearInterval(loginPollTimer)
    loginPollTimer = null
  }
  authState.loginInProgress = false
  authState.authSessionId = null
  authState.authUrl = null
  authState.verificationUrl = null
  authState.userCode = null
  authState.callbackUrl = null
  authState.loginMode = 'browser'
  authState.loginError = null
}

// Sign-in, sign-out and an account switch all change this, including a
// signed-in account without a public identity key.
function modelAccountKey(state) {
  return `${state.isLoggedIn === true}:${publicAuthIdentityKey(state) ?? ''}`
}

function appServerRequest(method, params) {
  if (!appServerReady || !rpc) return Promise.reject(chatError('BRIDGE_OFFLINE', 'Codex app-server is offline', 503))
  const connection = rpc
  if (method !== 'turn/start') return connection.request(method, params)
  const epoch = accountAccessEpoch
  return accessTracker.request(method, () => connection.request(method, params),
    () => appServerReady && rpc === connection && accountAccessEpoch === epoch)
}

async function refreshAccountState({ refreshToken = false } = {}) {
  const [authResult, accountResult] = await Promise.all([
    appServerRequest('getAuthStatus', { includeToken: false, refreshToken }),
    appServerRequest('account/read', { refreshToken: false }),
  ])

  const normalized = normalizeNativeAuth(authResult, accountResult)
  const identityChanged = authState.isLoggedIn && (!normalized.isLoggedIn || publicAuthIdentityKey(authState) !== publicAuthIdentityKey(normalized))
  const previousAccount = modelAccountKey(authState)
  if (identityChanged) chat.reset()
  const nextSnapshot = {
    ...authState,
    ...normalized,
    // Usage belongs to one identity; never show the previous account's numbers.
    rateLimits: identityChanged || !normalized.isLoggedIn ? null : authState.rateLimits,
    loginInProgress: normalized.isLoggedIn ? false : authState.loginInProgress,
  }

  updateAuthState({
    ...nextSnapshot,
    statusText: authStatusTextFor(nextSnapshot),
  })
  if (authState.isLoggedIn && (identityChanged || !authState.rateLimits || usageRefreshDue(authState, usageDisplay(authState.rateLimits, Date.now()), Date.now()))) void rateLimitSync.refresh({ force: identityChanged })
  // Models belong to one account; never keep the previous account's list.
  if (modelAccountKey(authState) !== previousAccount) void modelCatalog.refresh({ clear: true })
}

function handleAppServerNotification(message) {
  accessTracker.notify(message)
  switch (message.method) {
    case 'account/updated': {
      const nextAuthMode = typeof message.params?.authMode === 'string' && SAFE_AUTH_MODE_RE.test(message.params.authMode)
        ? message.params.authMode
        : null
      updateAuthState({
        authMode: nextAuthMode,
        planType: publicPlanType(message.params?.planType) ?? authState.planType,
        statusText: authStatusTextFor({
          ...authState,
          authMode: nextAuthMode,
        }),
      })
      void refreshAccountState().catch(() => {})
      return
    }
    case 'account/login/completed': {
      // The browser login cancelled on a switch to code entry ends with its
      // own loginId; it must not end the code sign-in now running.
      if (isStaleLoginFailure(message.params, authState.authSessionId)) return
      if (loginPollTimer) {
        clearInterval(loginPollTimer)
        loginPollTimer = null
      }
      const success = message.params?.success === true
      const error = publicText(extractErrorText(message.params?.error), 2000) || null
      const nextSnapshot = {
        ...authState,
        loginInProgress: false,
        loginError: error,
        // A finished login's page link and one-time code are no longer valid.
        authSessionId: null,
        authUrl: null,
        verificationUrl: null,
        userCode: null,
      }
      updateAuthState({
        ...nextSnapshot,
        statusText: success ? authStatusTextFor(nextSnapshot) : (error || 'Login did not complete'),
      }, { broadcastStatus: false })
      if (success) {
        void refreshAccountState({ refreshToken: true }).catch(() => {})
      } else {
        updateAuthState({
          statusText: error || 'Login did not complete',
        })
      }
      broadcast({
        type: 'login-finished',
        success,
        status: authSnapshot(),
      })
      emitAuthLifecycle('finished', { success, error })
      return
    }
    // Returning here is safe: onNotification still passes the message to
    // the native Reader and Chat runtime afterwards.
    case 'account/rateLimits/updated':
      rateLimitSync.notify(message)
      return
    case 'turn/completed':
      void rateLimitSync.refresh({ force: true })
      return
    case 'mcpServer/startupStatus/updated':
      inheritedMcp.notify(message)
      return
  }
}

function startLoginPolling() {
  if (loginPollTimer) clearInterval(loginPollTimer)
  loginPollTimer = setInterval(async () => {
    if (!authState.loginInProgress) {
      clearInterval(loginPollTimer)
      loginPollTimer = null
      return
    }
    try {
      const wasLoggedIn = authState.isLoggedIn
      await refreshAccountState({ refreshToken: true })
      if (!wasLoggedIn && authState.isLoggedIn) {
        resetLoginState()
        updateAuthState({
          isLoggedIn: true,
          authMode: authState.authMode,
          accountId: authState.accountId,
          accountEmail: authState.accountEmail,
          source: authState.source,
          requiresOpenaiAuth: authState.requiresOpenaiAuth,
          statusText: authStatusTextFor({ ...authState, loginInProgress: false }),
        }, { broadcastStatus: false })
        broadcast({
          type: 'login-finished',
          success: true,
          status: authSnapshot(),
        })
        emitAuthLifecycle('finished', { success: true })
      }
    } catch {
      // Keep polling; transient callback timing issues are expected.
    }
  }, 1000)
  loginPollTimer.unref?.()
}

function scheduleAppServerReconnect() {
  if (shuttingDown || reconnectTimer || launchConfigBlocked) return
  // 1s, 2s, 4s … up to 30s with jitter; a ready connection starts over at 1s.
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null
    if (shuttingDown) return
    appServerBackoff.attempting()
    connectToAppServer()
  }, appServerBackoff.next())
  reconnectTimer.unref?.()
}

// EGDESK_PERF_ASYNC_STARTUP_PROBE-BEGIN
let nativeProbeGeneration = 0
let activeNativeProbeController = null
function failClosedNativeCapabilities(executable = null) {
  return {
    executable, version: null, schemaVersion: NATIVE_SCHEMA_VERSION,
    versionStatus: null,
    schemaMatch: false, experimentalApi: true,
    dynamicTools: false, readerReadOnly: false, qaReadOnly: false,
    boardPeerContract: null, threadDelete: false, steerContract: null,
    binaryFingerprint: null, schemaFingerprint: null, contractFingerprint: null,
  }
}
function cancelActiveNativeProbe({ syncCleanup = false } = {}) {
  nativeProbeGeneration += 1
  const prev = activeNativeProbeController
  activeNativeProbeController = null
  if (prev) {
    try { prev.abort() } catch {}
  }
  if (syncCleanup) {
    try { cleanupActiveAsyncProbesSync() } catch {}
  }
}
function startAsyncNativeProbe(executable) {
  cancelActiveNativeProbe()
  const generation = nativeProbeGeneration
  const controller = new AbortController()
  activeNativeProbeController = controller
  nativeCapabilities = failClosedNativeCapabilities(executable)
  void inspectNativeCapabilitiesAsync({ executable, signal: controller.signal })
    .then(probed => {
      if (activeNativeProbeController === controller) activeNativeProbeController = null
      if (shuttingDown || controller.signal.aborted || generation !== nativeProbeGeneration) return
      nativeCapabilities = probed
      if (probed.unfinished) recheckNativeCapabilities()
      engineStatus.check()
    })
    .catch(() => {
      if (activeNativeProbeController === controller) activeNativeProbeController = null
      if (shuttingDown || controller.signal.aborted || generation !== nativeProbeGeneration) return
      nativeCapabilities = { ...failClosedNativeCapabilities(executable), unfinished: true }
      recheckNativeCapabilities()
      engineStatus.check()
    })
}
// EGDESK_PERF_ASYNC_STARTUP_PROBE-END

// A check that did not finish closes the tools of this process only until it is asked again (`askedAgain`: it did not finish then either, and the screen says so).
function recheckNativeCapabilities() {
  const child = appServerProcess
  recheckUnfinishedCapabilities(nativeCapabilities, {
    current: () => !shuttingDown && child != null && appServerProcess === child && nativeCapabilities.unfinished === true,
    found: native => { nativeCapabilities = native; engineStatus.check() },
    still: () => { nativeCapabilities = { ...nativeCapabilities, askedAgain: true }; engineStatus.check() },
  })
}

function spawnAppServer() {
  if (appServerProcess && appServerProcess.exitCode == null && !appServerProcess.killed) return
  if (appServerLaunch.disableMemories) memoryIsolation = { status: 'pending', feature: 'memories' }
  let executable
  try { executable = resolveCodexExecutable() } catch (error) {
    nativeCapabilities = { ...nativeCapabilities, version: null, installed: false }
    throw error
  }
  if (process.env.EGDESK_PERF_ASYNC_STARTUP_PROBE === 'on') { // EGDESK_PERF_ASYNC_STARTUP_PROBE (default off)
    startAsyncNativeProbe(executable)
  } else {
    nativeCapabilities = inspectNativeCapabilities({ executable })
  }
  const start = engineEndingWithBridge(executable, appServerLaunch.args)
  const child = spawn(start.command, start.args, {
    cwd: process.cwd(),
    env: process.env,
    shell: false,
    stdio: [start.stdin, 'pipe', 'pipe'],
  })
  child.stdin?.on('error', () => {})
  appServerProcess = child
  recheckNativeCapabilities()
  engineStatus.check()
  child.stdout.on('data', chunk => { const text = publicText(chunk.toString(), 4000).trim(); if (text) console.log(text) })
  child.stderr.on('data', chunk => { const text = publicText(chunk.toString(), 4000).trim(); if (text) console.error(text) })
  const lost = () => {
    if (appServerProcess !== child) return
    if (process.env.EGDESK_PERF_ASYNC_STARTUP_PROBE === 'on') cancelActiveNativeProbe() // EGDESK_PERF_ASYNC_STARTUP_PROBE (default off)
    appServerProcess = null
    appServerReady = false
    rpc?.close(new Error('Local Codex app-server exited'))
    chat.setConnection(false, { processLost: true })
    inheritedMcp.reset()
    modelCatalog.reset()
    try { appServerSocket?.close() } catch {}
    updateAuthState({ statusText: 'Codex app-server offline', loginInProgress: false })
    scheduleAppServerReconnect()
  }
  child.on('error', lost)
  child.on('close', lost)
}

async function connectToAppServer() {
  if (appServerSocket && [WebSocket.OPEN, WebSocket.CONNECTING].includes(appServerSocket.readyState)) return
  try { spawnAppServer() } catch (error) {
    updateAuthState({ statusText: publicText(extractErrorText(error), 1000) || 'Codex request failed' })
    scheduleAppServerReconnect()
    return
  }
  let socket
  try { socket = new WebSocket(APP_SERVER_WS_URL) } catch {
    scheduleAppServerReconnect()
    return
  }
  appServerSocket = socket
  const connection = new AppServerRpc({
    send: payload => socket.send(payload),
    experimentalApi: true,
    onNotification: message => {
      handleAppServerNotification(message)
      if (!nativeReader.handleNotification(message)) codexEngine.notify(message, CODEX_ENGINE_PROFILE_ID)
    },
    onRequest: message => { if (!nativeReader.handleServerRequest(message)) codexEngine.serverRequest(message, CODEX_ENGINE_PROFILE_ID) },
  })
  rpc = connection
  socket.onopen = async () => {
    try {
      await connection.initialize()
      if (appServerSocket !== socket) return
      // The command gate's hook path was source-checked for some Codex builds only (egdesk-codex-version-pin.mjs): record, never refuse.
      try { chat.setEngineVersion({ engineId: 'codex', userAgent: connection.serverInfo?.userAgent ?? null }) } catch { /* recording only */ }
      const preflight = await preflightOwnedAppServer({
        launch: appServerLaunch, cwd: process.cwd(),
        request: (method, params) => connection.request(method, params),
        isCurrent: () => appServerSocket === socket,
        stopOwnedChild: () => {
          // Only this bridge's spawned child may be stopped; never signal a
          // user daemon or another App Server merely sharing the endpoint.
          // Fence reconnect before SIGTERM can trigger the child's exit event.
          launchConfigBlocked = true
          appServerReady = false
          if (appServerProcess && appServerProcess.exitCode == null && !appServerProcess.killed) appServerProcess.kill('SIGTERM')
        },
      })
      if (preflight.stale) return
      if (preflight.modelProof) nativePreflight = preflight.modelProof
      if (preflight.memoryProof) memoryIsolation = preflight.memoryProof
      if (!preflight.ready) {
        launchConfigBlocked = preflight.reconnectBlocked
        if (preflight.failedStage === 'model') nativePreflight = { ...nativePreflight, status: 'blocked', effectiveModel: null, effectiveEffort: null, errorCode: preflight.error.code || 'CODEX_LAUNCH_CONFIG_UNVERIFIED' }
        if (appServerLaunch.disableMemories) memoryIsolation = { status: 'blocked', feature: 'memories', errorCode: preflight.error.code || 'CODEX_MEMORY_ISOLATION_UNVERIFIED' }
        throw preflight.error
      }
      appServerReady = true
      appServerBackoff.reset()
      chat.setConnection(true)
      void inheritedMcp.refresh()
      await refreshAccountState()
      void modelCatalog.refresh()
    } catch (error) {
      console.error('[egdesk-codex-bridge] initialization failed:', publicText(error.message, 1000))
      socket.close()
    }
  }
  socket.onmessage = event => {
    if (appServerSocket !== socket) return
    const raw = event?.data
    let text = null
    if (typeof raw === 'string') {
      if (raw.length > MAX_WS_RPC_BYTES) { try { socket.close() } catch {} return }
      text = raw
    } else if (raw instanceof ArrayBuffer) {
      if (raw.byteLength > MAX_WS_RPC_BYTES) { try { socket.close() } catch {} return }
      text = Buffer.from(raw).toString('utf8')
    } else if (ArrayBuffer.isView(raw)) {
      if (raw.byteLength > MAX_WS_RPC_BYTES) { try { socket.close() } catch {} return }
      text = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength).toString('utf8')
    }
    if (text !== null) connection.receive(text)
  }
  socket.onerror = () => {
    if (appServerSocket !== socket) return
    appServerReady = false
    chat.setConnection(false)
    engineStatus.check()
  }
  socket.onclose = () => {
    connection.close()
    if (appServerSocket !== socket) return
    appServerSocket = null
    appServerReady = false
    if (!launchConfigBlocked && appServerLaunch.hasOverrides) nativePreflight = { ...nativePreflight, status: 'pending', effectiveModel: null, effectiveEffort: null }
    if (rpc === connection) rpc = null
    chat.setConnection(false)
    inheritedMcp.reset()
    modelCatalog.reset()
    engineStatus.check()
    if (appServerLaunch.disableMemories && !launchConfigBlocked) memoryIsolation = { status: 'pending', feature: 'memories' }
    scheduleAppServerReconnect()
  }
}

async function startChatgptLogin() {
  const result = await appServerRequest('account/login/start', { type: 'chatgpt' })
  const authUrl = safeHttpLoginUrl(result?.authUrl)
  const loginId = typeof result?.loginId === 'string' && SAFE_LOGIN_ID_RE.test(result.loginId) ? result.loginId : null
  if (!result || result.type !== 'chatgpt' || !loginId || !authUrl) {
    throw new Error('Unexpected login response')
  }
  updateAuthState({
    loginInProgress: true,
    authSessionId: loginId,
    authUrl,
    verificationUrl: null,
    userCode: null,
    callbackUrl: null,
    loginMode: 'browser',
    statusText: 'Signing in…',
  }, { broadcastStatus: false })
  startLoginPolling()
  broadcast({ type: 'login-started' })
  emitAuthLifecycle('started', { loginId, mode: 'browser' })
  emitAuthStatus()
  broadcast({ type: 'auth-status', status: authSnapshot() })
  return { ...result, loginId, authUrl }
}

// SUB-04 code entry: the screen shows verificationUrl and userCode; the user
// signs in there and types the code, so no browser callback is needed. The
// code reaches the screen only (auth status and this answer), never a log.
async function startChatgptDeviceLogin() {
  const result = await appServerRequest('account/login/start', codexLoginStartParams('device'))
  let patch
  try { patch = codexDeviceLoginPatch(result) }
  catch (error) {
    // An incomplete answer must not leave a half-started login behind.
    if (typeof result?.loginId === 'string') void appServerRequest('account/login/cancel', { loginId: result.loginId }).catch(() => {})
    throw error
  }
  updateAuthState(patch, { broadcastStatus: false })
  startLoginPolling()
  broadcast({ type: 'login-started' })
  emitAuthLifecycle('started', { loginId: patch.authSessionId, mode: 'device' })
  emitAuthStatus()
  broadcast({ type: 'auth-status', status: authSnapshot() })
  return patch
}

// ── Terminal PTY support ──
// CODE-06: a user-typed test/build command's result rides on the next /terminal/read.
const terminalRunWatch = createTerminalRunWatch({ bus: workflow?.bus ?? null, owner: WORKFLOW_OWNER })
// Terminal state judge: developer flag EGDESK_TERMINAL_JUDGE=advisory|on, default off (then this wrapper only passes calls through).
// Every Terminal card is the person's own terminal and belongs to no run: no session is agent-owned and none has an egress gate,
// so no terminal text is sent to the decision model from here; rules and process facts are recorded with zero requests.
// terminalStateWatch.terminalFacts() is the read-only, content-free fact provider for other system parts (a live-session heartbeat may also call beat()).
const terminalStateWatch = createTerminalStateWatch({ runWatch: terminalRunWatch, flag: () => process.env.EGDESK_TERMINAL_JUDGE,
  decision: { mode: () => bridgeSettings.decisionContext.mode, configured: () => decisionConfigured(), client: decisionClient, calibrationLog: decisionCalibrationLog },
  egressFor: () => null, isAgentOwned: () => false, sendKey: (id, key) => terminalRegistry.write(id, key) })
const terminalRegistry = new TerminalSessionRegistry({ onExit: receipt => { terminalStateWatch.noteExit(receipt); workflow?.publishTerminalExit(receipt); recordingTimeline?.onTerminalExit?.(receipt) }, runWatch: recordingTimeline?.enabled?.() ? recordingTimeline.wrapTerminalRunWatch(terminalStateWatch) : terminalStateWatch }) // Lane P6S-b: flag off -> the original runWatch, no Proxy

// npm 설치 과정에서 node-pty spawn-helper의 실행 비트가 소실되는 경우가 있어
// (posix_spawnp failed → 조용히 child_process fallback 강등) 기동 시 복구한다.
try {
  const { chmodSync, readdirSync } = await import('node:fs')
  const { fileURLToPath } = await import('node:url')
  const path = await import('node:path')
  const prebuilds = path.join(path.dirname(fileURLToPath(import.meta.url)), 'node_modules', 'node-pty', 'prebuilds')
  for (const dir of readdirSync(prebuilds)) {
    if (!dir.startsWith('darwin')) continue
    try { chmodSync(path.join(prebuilds, dir, 'spawn-helper'), 0o755) } catch {}
  }
} catch {}

// c34 (flag EGDESK_TERMINAL_OPEN_URL=on, default off): an address a program in a Terminal card asks the system to open opens in an EG-Desk Browser Card instead (egdesk-terminal-open-url.mjs)
const terminalOpenUrl = process.env.EGDESK_TERMINAL_OPEN_URL === 'on' ? createTerminalOpenUrl({ dir: path.join(dataDir, 'terminal-opener'), port: BRIDGE_PORT }) : null
if (terminalOpenUrl) { try { terminalOpenUrl.install(); terminalRegistry.urlOpen = terminalOpenUrl } catch (error) { console.warn('[terminal] open-url opener could not be installed:', error?.code ?? 'error') } }
const terminalFactory = createTerminalSessionFactory({ registry: terminalRegistry, ...(terminalRegistry.urlOpen ? { openUrl: terminalOpenUrl } : {}) })
const handleTerminalHttp = createTerminalHttpHandler({ registry: terminalRegistry, factory: terminalFactory, port: BRIDGE_PORT, ...(terminalRegistry.urlOpen ? { urlOpen: terminalOpenUrl } : {}) })

// Round m (L162): latest screen summary, memory only; routes and capability exist only while EGDESK_SCREEN_MAP=on (default off).
const screenSnapshotStore = createScreenSnapshotStore()

const handleScreenSnapshotHttp = createScreenSnapshotHttp({
  store: screenSnapshotStore, readBody: readJsonBody, broadcast: event => broadcast(event),
  send(res, status, body) {
    if (!body?.snapshot) return sendJson(res, status, body)
    let deskCurrent
    try { deskCurrent = deskStore?.current({ forScreen: false }) } catch { return sendJson(res, 404, { error: 'No screen snapshot yet' }) }
    const { safeScreenSnapshot } = filterPrivateCanvasSources({
      deskCurrent, screenSnapshot: body.snapshot, droppedWindowIds: screenSnapshotStore.getDroppedWindowIds(),
      windowAliasEntries: screenSnapshotStore.getWindowAliasEntries(),
    })
    return sendJson(res, status, { snapshot: safeScreenSnapshot })
  },
})

// 임시 이름 (hunt-bridge): 사설·인증·제외 카드 공통 필터 (VPC deskInspector, /v1/brief/context, 오프라인 /v1/desk/inspect 공용)
const filterPrivateCanvasSources = ({ screenSnapshot = null, deskCurrent = null, droppedWindowIds = null, hadDroppedSnapWindows = false, windowAliasEntries = null } = {}) => { // 임시 이름
  const seedDroppedIds = new Set()
  let hasDroppedSnapIds = hadDroppedSnapWindows === true
  if (droppedWindowIds) {
    for (const cid of droppedWindowIds) {
      if (cid === null) { seedDroppedIds.add(null); hasDroppedSnapIds = true; continue }
      const norm = normalizeCanvasRefId(cid)
      if (norm) {
        seedDroppedIds.add(norm)
        hasDroppedSnapIds = true
      }
    }
  }
  const deskCards = deskCurrent?.state && typeof deskCurrent.state === 'object' && Array.isArray(deskCurrent.state.cards)
    ? deskCurrent.state.cards
    : null
  const snapWindows = screenSnapshot && typeof screenSnapshot === 'object' && Array.isArray(screenSnapshot.windows)
    ? screenSnapshot.windows
    : null
  const hadSnapWindows = Boolean((snapWindows && snapWindows.length > 0) || hasDroppedSnapIds)
  const aliasEntries = Array.isArray(windowAliasEntries) ? windowAliasEntries : []
  const aliasSet = new Set(aliasEntries)
  const combined = [...(deskCards || []), ...(snapWindows || []), ...aliasEntries]
  const droppedPrivateCardIds = collectTransitiveDroppedCanvasIds(combined, {
    isDroppedEntry: entry => (aliasSet.has(entry) ? false : isPrivateOrOpaqueCanvasEntry(entry)),
    seedDroppedIds,
  })
  const safeDeskCurrent = deskCards
    ? {
        ...deskCurrent,
        state: {
          ...deskCurrent.state,
          cards: deskCards.filter(card => !isPrivateOrOpaqueCanvasEntry(card) && !entryMatchesDroppedCanvasIds(card, droppedPrivateCardIds)),
        },
      }
    : deskCurrent
  const safeScreenSnapshot = snapWindows
    ? {
        ...screenSnapshot,
        controls: (screenSnapshot.controls || []).filter(c => !entryMatchesDroppedCanvasIds(c, droppedPrivateCardIds)),
        windows: snapWindows.filter(win => !isPrivateOrOpaqueCanvasEntry(win) && !entryMatchesDroppedCanvasIds(win, droppedPrivateCardIds)),
      }
    : screenSnapshot
  return { safeDeskCurrent, safeScreenSnapshot, droppedPrivateCardIds, hadSnapWindows }
}

// Visual Brief v2 (EGDESK_VISUAL_BRIEF, default on; opt out with =off/0/false/no/disabled):
// localhost-only external/internal Visual Brief store, HTTP routes (/v1/brief/*), and live SSE push.
const visualBriefStore = createVisualBriefStore({ dataDir })
const handleVisualBriefHttp = createVisualBriefHttpHandler({
  store: visualBriefStore,
  enabled: () => isDefaultOnFlag(process.env.EGDESK_VISUAL_BRIEF),
  port: BRIDGE_PORT,
  send: sendJson,
  readBody: readJsonBody,
  broadcast: event => broadcast(event),
  clientCount: () => clients.size,
  getCanvasContext: () => {
    let screenSnapshot = null
    let deskCurrent = null
    let droppedWindowIds = null
    let hadDroppedSnapWindows = false
    let windowAliasEntries = null
    try {
      screenSnapshot = screenSnapshotStore.get()
      droppedWindowIds = screenSnapshotStore.getDroppedWindowIds?.() ?? null
      hadDroppedSnapWindows = screenSnapshotStore.hadDroppedWindows?.() === true
      windowAliasEntries = screenSnapshotStore.getWindowAliasEntries?.() ?? null
    } catch {}
    try { deskCurrent = deskStore ? deskStore.current({ forScreen: false }) : null } catch {}
    const { safeScreenSnapshot, safeDeskCurrent, hadSnapWindows } = filterPrivateCanvasSources({ screenSnapshot, deskCurrent, droppedWindowIds, hadDroppedSnapWindows, windowAliasEntries })
    if (hadSnapWindows && (!Array.isArray(safeScreenSnapshot?.windows) || safeScreenSnapshot.windows.length === 0)) {
      return {
        board: { id: null, title: typeof screenSnapshot?.activeBoard === 'string' ? screenSnapshot.activeBoard.trim().slice(0, 120) : '' },
        cards: [],
        capturedAt: screenSnapshot?.capturedAt ?? null,
      }
    }
    return extractVisualBriefCanvasContext({ screenSnapshot: safeScreenSnapshot, deskCurrent: safeDeskCurrent })
  },
})

// Virtual PC logical isolation registry, Owner Resource Broker, and HTTP routes (/v1/vpc/*);
// loopback-guarded and default-on (EGDESK_VPC=off disables). Failure to initialize leaves the bridge running.
let vpcRegistry = null
let vpcBroker = null
try {
  vpcRegistry = openVpcSessionRegistry({ dataDir })
  vpcBroker = createOwnerResourceBroker({
    registry: vpcRegistry,
    deskInspector: ({ tool, boardId }) => {
      if (tool === 'board_read' && boardId) {
        try {
          const rec = deskStore ? deskStore.board(boardId) : null
          if (!rec) return {}
          return {
            boardId: rec.boardId,
            title: rec.title,
            revision: rec.head?.revision ?? null,
            body: rec.head?.body ?? null,
          }
        } catch {
          return {}
        }
      }
      let screenSnapshot = null
      let deskCurrent = null
      let droppedWindowIds = null
      let hadDroppedSnapWindows = false
      let windowAliasEntries = null
      try {
        screenSnapshot = screenSnapshotStore.get()
        droppedWindowIds = screenSnapshotStore.getDroppedWindowIds?.() ?? null
        hadDroppedSnapWindows = screenSnapshotStore.hadDroppedWindows?.() === true
        windowAliasEntries = screenSnapshotStore.getWindowAliasEntries?.() ?? null
      } catch {}
      try { deskCurrent = deskStore ? deskStore.current({ forScreen: false }) : null } catch {}

      const deskBoardIdRaw = [
        deskCurrent?.state?.agenda?.id,
        deskCurrent?.state?.desk?.activeAgendaId,
        deskCurrent?.agenda?.id,
      ].find(v => typeof v === 'string' && v.trim())
      let activeBoardId = deskBoardIdRaw ? deskBoardIdRaw.trim() : null
      const deskBoardTitle = [
        deskCurrent?.state?.agenda?.title,
        deskCurrent?.agenda?.title,
      ].find(v => typeof v === 'string' && v.trim())?.trim() || ''

      // Defense-in-depth: strip private/opaque/auth/excluded cards symmetrically across both
      // deskCurrent and screenSnapshot before extractVisualBriefCanvasContext drops card metadata flags.
      const { safeDeskCurrent: privacyFilteredDesk, safeScreenSnapshot: privacyFilteredSnap, hadSnapWindows } = filterPrivateCanvasSources({
        screenSnapshot,
        deskCurrent,
        droppedWindowIds,
        hadDroppedSnapWindows,
        windowAliasEntries,
      })
      let safeDeskCurrent = privacyFilteredDesk
      if (privacyFilteredDesk?.state && typeof privacyFilteredDesk.state === 'object' && Array.isArray(privacyFilteredDesk.state.cards)) {
        const filteredStateCards = privacyFilteredDesk.state.cards.filter(card => {
          const cardBoardId = typeof card.boardId === 'string' ? card.boardId.trim() : ''
          if (cardBoardId && activeBoardId && cardBoardId !== activeBoardId) return false
          return true
        })
        safeDeskCurrent = {
          ...privacyFilteredDesk,
          state: {
            ...privacyFilteredDesk.state,
            cards: filteredStateCards,
          },
        }
      }

      // If screenSnapshot has windows, require positive board confirmation before attributing
      // screenSnapshot windows to deskCurrent's activeBoardId (fail closed), and pre-filter
      // individual windows for private/opaque markers, auth-opaque URLs, and foreign win.board.
      const hasScreenWindows = hadSnapWindows
      let safeScreenSnapshot = privacyFilteredSnap
      let snapBoardTitle = ''
      if (hasScreenWindows) {
        snapBoardTitle = typeof screenSnapshot.activeBoard === 'string' ? screenSnapshot.activeBoard.trim() : ''
        if (
          !snapBoardTitle
          || (!deskBoardTitle && snapBoardTitle !== activeBoardId)
          || (deskBoardTitle && snapBoardTitle !== deskBoardTitle && snapBoardTitle !== activeBoardId)
        ) {
          activeBoardId = null
        }
        const filteredWindows = privacyFilteredSnap.windows.filter(win => {
          const winBoard = typeof win.board === 'string' ? win.board.trim() : ''
          if (winBoard) {
            const matchesDeskTitle = Boolean(deskBoardTitle) && winBoard === deskBoardTitle
            const matchesBoardId = Boolean(activeBoardId) && winBoard === activeBoardId
            if (!matchesDeskTitle && !matchesBoardId) return false
          }
          const winBoardId = typeof win.boardId === 'string' ? win.boardId.trim() : ''
          if (winBoardId && activeBoardId && winBoardId !== activeBoardId) return false
          return true
        })
        safeScreenSnapshot = {
          ...privacyFilteredSnap,
          windows: filteredWindows,
        }
      }

      const ctx = (hasScreenWindows && safeScreenSnapshot.windows.length === 0)
        ? sanitizeCanvasContext({
          board: { id: null, title: snapBoardTitle },
          cards: [],
          capturedAt: screenSnapshot.capturedAt ?? null,
        })
        : sanitizeCanvasContext(extractVisualBriefCanvasContext({ screenSnapshot: safeScreenSnapshot, deskCurrent: safeDeskCurrent }))
      if (!activeBoardId && !hasScreenWindows && typeof ctx?.board?.id === 'string' && ctx.board.id.trim()) {
        activeBoardId = ctx.board.id.trim()
      }

      const board = ctx.board && typeof ctx.board === 'object'
        ? { ...ctx.board, id: activeBoardId }
        : (activeBoardId
          ? { id: activeBoardId, title: activeBoardId }
          : (hasScreenWindows ? { id: null, title: snapBoardTitle } : null))
      const cards = Array.isArray(ctx.cards)
        ? ctx.cards.map(card => (
          card && typeof card === 'object'
            ? { ...card, boardId: card.boardId ?? activeBoardId }
            : card
        ))
        : []

      return {
        ...ctx,
        boardId: activeBoardId,
        board,
        cards,
      }
    },
    ontologyReader: () => {
      const store = ensureOntologyStore()
      return store && typeof store.readGraph === 'function' ? store.readGraph() : { nodes: [], edges: [] }
    },
  })
} catch (error) {
  console.error('[egdesk-codex-bridge] VPC subsystem unavailable:', publicText(extractErrorText(error), 400) || 'init error')
}

// Phase 2 Native Desk Canvas Choreography routes (/v1/desk/*): loopback-guarded SSE RPC
// bound per active chatProtocol=2 surface transportId (prevents multi-window duplication
// and spoofed /v1/desk/respond), exposing desk_inspect, desk_arrange, desk_connect,
// desk_annotate, desk_choreograph.
const deskSurfaceClients = new Map()
const handleDeskToolsHttp = createDeskToolsHttpHandler({
  enabled: () => isDefaultOnFlag(process.env.EGDESK_DESK_TOOLS),
  lookProfile: ontologyBinding?.profileId === process.env.EGDESK_PROJECT_LOOK_PROFILE ? ontologyBinding?.profileId : null,
  port: BRIDGE_PORT,
  guard: guardBridgeRequest,
  send: sendJson,
  readBody: readJsonBody,
  dispatchEvent: (event) => {
    let chosenId = null
    let chosenClient = null
    for (const [tid, cli] of [...deskSurfaceClients.entries()]) {
      if (!cli || cli.closed) {
        deskSurfaceClients.delete(tid)
        handleDeskToolsHttp.onClientClose(tid)
        continue
      }
      chosenId = tid
      chosenClient = cli
    }
    if (!chosenClient) return { ok: false }
    if (!chosenClient.send(`data: ${JSON.stringify({ ...event, transportId: chosenId })}\n\n`)) {
      deskSurfaceClients.delete(chosenId)
      handleDeskToolsHttp.onClientClose(chosenId)
      return { ok: false }
    }
    return { ok: true, transportId: chosenId }
  },
  clientCount: () => {
    let count = 0
    for (const [tid, cli] of [...deskSurfaceClients.entries()]) {
      if (!cli || cli.closed) {
        deskSurfaceClients.delete(tid)
        handleDeskToolsHttp.onClientClose(tid)
        continue
      }
      count += 1
    }
    return count
  },
  getOfflineContext: () => {
    let screenSnapshot = null
    let deskCurrent = null
    let droppedWindowIds = null
    let hadDroppedSnapWindows = false
    let windowAliasEntries = null
    try {
      screenSnapshot = screenSnapshotStore.get()
      droppedWindowIds = screenSnapshotStore.getDroppedWindowIds?.() ?? null
      hadDroppedSnapWindows = screenSnapshotStore.hadDroppedWindows?.() === true
      windowAliasEntries = screenSnapshotStore.getWindowAliasEntries?.() ?? null
    } catch {}
    try { deskCurrent = deskStore ? deskStore.current({ forScreen: false }) : null } catch {}
    const { safeScreenSnapshot, safeDeskCurrent, hadSnapWindows } = filterPrivateCanvasSources({ screenSnapshot, deskCurrent, droppedWindowIds, hadDroppedSnapWindows, windowAliasEntries })
    if (hadSnapWindows && (!Array.isArray(safeScreenSnapshot?.windows) || safeScreenSnapshot.windows.length === 0)) {
      return sanitizeCanvasContext({
        board: { id: null, title: typeof screenSnapshot?.activeBoard === 'string' ? screenSnapshot.activeBoard.trim().slice(0, 120) : '' },
        cards: [],
        capturedAt: screenSnapshot?.capturedAt ?? null,
      })
    }
    return sanitizeCanvasContext(extractVisualBriefCanvasContext({ screenSnapshot: safeScreenSnapshot, deskCurrent: safeDeskCurrent }))
  },
  getDecisionClient: () => resolveVisualAuditDecisionClient(),
  isDecisionConfigured: () => Boolean(resolveVisualAuditDecisionClient()),
  isDecisionModeOff: () => isVisualAuditDecisionOff(),
  vpcBroker,
  vpcRegistry,
  earlierDesk: createEarlierDesk({ store: () => deskStore }),
})
const ownerChatDbPath = path.join(dataDir, 'chat', `chat-${createHash('sha256').update('local-desktop-v1').digest('hex')}.sqlite`)
const handleVpcHttp = createVpcHttpHandler({
  enabled: () => isDefaultOnFlag(process.env.EGDESK_VPC),
  port: BRIDGE_PORT,
  guard: guardBridgeRequest,
  send: sendJson,
  readBody: readJsonBody,
  registry: vpcRegistry,
  broker: vpcBroker,
  getOntologyStore: () => ensureOntologyStore(),
  getOwnerChatDbPath: () => (chatStore ? ownerChatDbPath : null),
  dataDir,
})

// Phase R3/R4/R5: loopback-authenticated continuous resource-utilization endpoints
// (GET /v1/resource-utilization, GET /v1/resource-utilization/brief, and
// GET/POST/DELETE /v1/resource-utilization/quotas[/:id]) combining live host
// telemetry (macOS vm_stat active memory when available), merged engine & local
// quota metadata, Spatial Visual Brief v2.5 projection, and read-only Ontology
// backlog counts without raw text or secrets.
const handleResourceUtilizationHttp = createResourceUtilizationHttpHandler({
  port: BRIDGE_PORT,
  guard: guardBridgeRequest,
  send: sendJson,
  readTelemetry: readLiveResourceTelemetry,
  sampleSystemResources: sampleLiveSystemResources,
  getActiveWorkers: countLiveActiveWorkers,
  getUserForegroundActive: isLiveUserForegroundActive,
  getCodexAuth: readLiveCodexAuthSnapshot,
  getClaudeEngine: readLiveClaudeEngineSnapshot,
  quotaStore: localQuotaWindowStore,
  getLocalQuotas: readLiveLocalQuotaWindows,
  getOntologyStore: () => ensureOntologyStore(),
  getWikiHealth: () => (agentWikiRuntime?.getHealth?.() || null),
  getPendingDreamTurns: () => {
    if (!chat.dream || typeof chat.dream.pending !== 'function') return 0
    let count = 0
    try {
      for (const cid of chat.threads.keys()) {
        if (chat.dream.pending(cid)) count += 1
      }
    } catch {}
    return count
  },
  getPolicy: () => ({ autonomy: 'suggest', maxWorkers: 4 }),
})

// 화면이 묻는 말이 '기록 없이 시작'한 대화의 것이면 판단 모델로 나가지 않는다(egdesk-one-time-egress.mjs)
const createServer = handle => createHttpServer(oneTimeRequest(talk => chat.namesOneTime(talk), handle))
const bridgeServer = createServer(async (req, res) => {
  if (!req.url) {
    sendJson(res, 404, { error: 'Not found' })
    return
  }

  if (!guardBridgeRequest(req, BRIDGE_PORT)) {
    sendJson(res, 403, { error: 'Loopback origin required' })
    return
  }
  setBridgeCors(req, res, BRIDGE_PORT)
  let url
  try { url = new URL(req.url, `http://127.0.0.1:${BRIDGE_PORT}`) } catch {
    sendJson(res, 400, { error: 'Invalid request URL' })
    return
  }
  const route = url.pathname
  // The paid closed-choice route is POST-only, including at the server's preflight boundary.
  // Flag off: the route does not exist (no later handler may serve it either).
  if (route === '/chat/choice' && !CHAT_CHOICE_ENABLED) { sendJson(res, 404, { code: 'CHAT_CHOICE_DISABLED' }); return }
  if (route === '/chat/choice' && await handleChatHttp(req, res, url)) return
  // Private management has its own POST-only contract, including preflight.
  if (route.startsWith('/memory-evidence/') && await handleMemoryEvidenceHttp(req, res, url)) return

  if (req.method === 'OPTIONS' && (route.startsWith('/v1/resource-utilization/quotas/') || route.startsWith('/ontology/code-links/'))) {
    res.writeHead(204, {
      'Access-Control-Allow-Headers': 'Content-Type, X-EGDesk-Overlay-Build, X-EGDesk-Ontology-Profile, X-EGDesk-Ontology-Token, X-EGDesk-Terminal-Owner, X-EGDesk-Terminal-View',
      'Access-Control-Allow-Methods': 'GET,POST,DELETE,OPTIONS',
    })
    res.end()
    return
  }

  if (req.method === 'OPTIONS' && (route.startsWith('/v1/desk') || route.startsWith('/v1/vpc'))) {
    res.writeHead(204, {
      'Access-Control-Allow-Headers': 'Content-Type, X-EGDesk-Overlay-Build, X-EGDesk-Ontology-Profile, X-EGDesk-Ontology-Token, X-EGDesk-Terminal-Owner, X-EGDesk-Terminal-View, X-EGDesk-VPC-Id, X-EGDesk-VPC-Lease-Revision',
      'Access-Control-Allow-Methods': 'GET,POST,PUT,OPTIONS',
    })
    res.end()
    return
  }

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Headers': 'Content-Type, X-EGDesk-Overlay-Build, X-EGDesk-Ontology-Profile, X-EGDesk-Ontology-Token, X-EGDesk-Terminal-Owner, X-EGDesk-Terminal-View',
      'Access-Control-Allow-Methods': 'GET,POST,PUT,OPTIONS'
    })
    res.end()
    return
  }

  // Profile-bound local ontology; no provider login or account identity needed.
  if (await handleOntologyHttp(req, res, url)) return

  // File routes have their own bounded 18 MiB draft reader and local owner.
  // Dispatch before any generic body reader or Codex/account authentication.
  await guardBridgeRoute(res, () => dispatchBridgeRoute(req, res, url), {
    onError: error => console.error('[egdesk-codex-bridge] unhandled route error:', error?.code || error?.name || 'Error'),
  })
})

async function dispatchBridgeRoute(req, res, url) {
  const route = url.pathname
  recordingTimeline?.observeFileHttp?.(req, res, url)
  if (await localFiles.handle(req, res, url)) return

  if (req.method === 'GET' && route === '/events') {
    if (shuttingDown) {
      sendJson(res, 503, { code: 'BRIDGE_SHUTTING_DOWN', error: 'Bridge is shutting down' })
      return
    }
    if (clients.size >= MAX_SSE_CLIENTS) {
      sendJson(res, 429, { code: 'SSE_CLIENT_LIMIT', error: 'Too many active event stream clients' })
      return
    }
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    })
    let browserTransportId = null
    let deskSurfaceReleased = false
    const releaseDeskSurface = () => {
      if (!browserTransportId || deskSurfaceReleased) return
      deskSurfaceReleased = true
      deskSurfaceClients.delete(browserTransportId)
      handleDeskToolsHttp.onClientClose(browserTransportId)
    }
    const client = new BoundedSseClient(res, {
      chatProtocol: url.searchParams.get('chatProtocol') === '2' ? 2 : 1,
      onClose: () => { clients.delete(client); windowWatch.left(clients.size); if (browserTransportId) browserTransport.closeClient(browserTransportId); releaseDeskSurface() },
    })
    clients.add(client); windowWatch.arrived(); startEngines()
    if (client.chatProtocol === 2) {
      browserTransportId = browserTransport.registerClient(client)
      if (browserTransportId) {
        deskSurfaceClients.set(browserTransportId, client)
        res.once('close', releaseDeskSurface)
      }
    }
    const readySent = client.send(formatSseFrame('ready', { ok: true, streamId: chat.streamId, seq: chat.seq, resyncRequired: true, ...(browserTransportId ? { browserTransportId } : {}) }, { retry: 1000 }))
    if (browserTransportId && (!readySent || client.closed || res.destroyed || res.writableEnded)) {
      releaseDeskSurface()
    }
    return
  }

  // Workflow events and task graph routes have their own loopback/Origin guard.
  if (await workflow.handle(req, res, url)) return

  // Flag EGDESK_BROWSER_BACKGROUND_LIVE (default off): the sign-ins the task graph still waits on, read only, behind the server's loopback/Origin guard. Off: the address does not exist (404 below).
  if (process.env.EGDESK_BROWSER_BACKGROUND_LIVE === 'on' && route === '/v1/workflow/browser-awaits') {
    if (req.method !== 'GET') {
      if (!res.destroyed && !res.writableEnded && !res.headersSent) res.setHeader('Allow', 'GET')
      sendJson(res, 405, { code: 'METHOD_NOT_ALLOWED', error: 'Method not allowed' })
    } else if (url.search) sendJson(res, 400, { code: 'INVALID_BROWSER_AWAITS_QUERY', error: 'This address takes no query' })
    else if (!workflow.graph) sendJson(res, 503, { code: 'TASK_STORAGE_UNAVAILABLE', error: 'Local task storage is unavailable' })
    else sendJson(res, 200, { ok: true, awaits: describeOpenBrowserAwaits(workflow.graph.openGates()) })
    return
  }

  // Visual Brief v2 routes (/v1/brief/*); loopback-guarded and default-on (EGDESK_VISUAL_BRIEF=off disables).
  if (await handleVisualBriefHttp(req, res, url)) return

  // Phase 2 Native Desk Canvas Choreography routes (/v1/desk/*).
  if (await handleDeskToolsHttp(req, res, url)) return

  // Virtual PC logical isolation routes (/v1/vpc/*); loopback-guarded and default-on (EGDESK_VPC=off disables).
  if (await handleVpcHttp(req, res, url)) return

  // Agent Wiki W0-W5 live routes (/v1/agent-wiki/*); loopback-guarded local runtime.
  if (await handleAgentWikiHttp(req, res, url)) return

  if (req.method === 'POST' && route === '/browser-tool/respond') {
    try {
      const body = await readJsonBody(req, { maxBytes: 190000 })
      sendJson(res, 200, browserTransport.receive(body.browserTransportId, body.response))
    } catch (error) {
      const failure = classifyPublicToolError(error, { browser: true })
      sendJson(res, clampHttpErrorStatus(error?.httpStatus, 409), { accepted: false, code: failure.code, error: failure.message })
    }
    return
  }

  if (req.method === 'GET' && route === '/health') {
    // The unauthenticated bridge probe identifies the bound profile, not its
    // graph metadata. Full migration health requires the profile token below.
    if (process.env.EGDESK_PERF_FAST_BRIDGE_BOOT === 'on') await waitForBridgeBuild(bridgeBuild) // EGDESK_PERF_FAST_BRIDGE_BOOT (default off)
    let ontology = { profileId: ontologyBinding?.profileId ?? null, ready: false, sqlite: sqliteRuntime }
    try {
      const { profileId, ready, sqlite } = await ontologyHealth({ binding: ontologyBinding, store: ontologyStore, runtime: sqliteRuntime })
      ontology = { profileId, ready, sqlite }
    } catch {}
    const visualBriefEnabled = isDefaultOnFlag(process.env.EGDESK_VISUAL_BRIEF)
    const deskToolsEnabled = isDefaultOnFlag(process.env.EGDESK_DESK_TOOLS)
    const agentWikiEnabled = Boolean(agentWikiRuntime)
    const vpcEnabled = isDefaultOnFlag(process.env.EGDESK_VPC)
    sendJson(res, 200, { ok: true, port: BRIDGE_PORT, appServerReady, chatStorageReady: Boolean(chatStore && chat.storeHealthy), chatStorageError: chatStoreError, profileStorageReady: Boolean(profileStore), profileStorageError: profileStoreError, deskStorageReady: Boolean(deskStore), deskStorageError: deskStoreError, native: nativeCapabilities, engineConfiguration: nativePreflight, memoryIsolation, node: nodeRuntime, bridge: { buildHash: bridgeBuild.buildHash }, process: { pid: process.pid, folderId: bridgeFolder, work: countRunningWork(), screens: clients.size }, ontology, visualBrief: visualBriefEnabled, briefApi: visualBriefEnabled ? '/v1/brief' : null, deskTools: deskToolsEnabled, deskApi: deskToolsEnabled ? '/v1/desk' : null, agentWiki: { ready: agentWikiEnabled, api: agentWikiEnabled ? '/v1/agent-wiki' : null }, vpc: { ready: Boolean(vpcRegistry) && vpcEnabled, api: vpcEnabled ? '/v1/vpc' : null }, ...(codeMapBridge ? { codeMapRust: true } : {}) })
    return
  }

  if (req.method === 'GET' && route === '/system/resources') {
    try {
      // The bridge's loopback/Origin/Fetch Metadata guard above is the local
      // caller boundary. Host metrics must work before any AI account login.
      const idleQuietSampleOpts = isDefaultOnFlag(process.env.EGDESK_IDLE_QUIET_POLLING) ? { detailOpen: url.searchParams.get('detail') === '1', occluded: url.searchParams.get('occluded') === '1' } : undefined // EGDESK_IDLE_QUIET_POLLING (default on)
      sendJson(res, 200, await systemResourceMonitor.sample(idleQuietSampleOpts))
    } catch (error) {
      sendJson(res, 503, { code: 'RESOURCE_MONITOR_UNAVAILABLE', error: 'System resource monitor unavailable' })
    }
    return
  }

  if (await handleResourceUtilizationHttp(req, res, url)) return

  // Round m (L161, flag EGDESK_SCREEN_MAP, default off): a read-only description of the bridge's own stores. Off: the route does not exist (404 below).
  if (req.method === 'GET' && route === '/v1/introspect/db' && process.env.EGDESK_SCREEN_MAP === 'on') {
    try {
      const extra = ontologyBinding ? [{ name: 'ontology', kind: 'ontology', file: ontologyStoragePaths({ dataDir, profileId: ontologyBinding.profileId }).dbPath }] : []
      sendJson(res, 200, introspectDatabases({ stores: storeFilesIn(dataDir, extra), recent: url.searchParams.get('recent') ?? undefined }))
    } catch { sendJson(res, 500, { error: 'Introspection failed' }) }
    return
  }
  if (await handleScreenSnapshotHttp(req, res, url)) return

  if (req.method === 'GET' && route === '/v1/state') {
    try {
      await refreshAccountState()
    } catch {}
    // At most once a minute, in the background; a change arrives as engine.status.
    void claudeEngineStatus.refresh()
    void antigravityBridge?.refresh()
    if (process.env.EGDESK_PERF_FAST_BRIDGE_BOOT === 'on') await waitForBridgeBuild(bridgeBuild) // EGDESK_PERF_FAST_BRIDGE_BOOT (default off)
    sendJson(res, 200, {
      protocolVersion: BRIDGE_PROTOCOL_VERSION,
      provider: PROVIDER_ID,
      appServerReady,
      chatStorageReady: Boolean(chatStore && chat.storeHealthy),
      profileStorageReady: Boolean(profileStore),
      native: nativeCapabilities,
      engineConfiguration: nativePreflight,
      memoryIsolation,
      node: nodeRuntime,
      auth: authSnapshot(),
      chat: chat.snapshot(),
      capabilities: {
        auth: ['status', 'start', 'cancel', 'signout', 'usage', 'device-code'],
        chat: chatStore && chat.storeHealthy ? ['send', 'stream', 'resume', 'interrupt', 'approvals', 'user-input', 'subagent-status', 'typed-activity', 'artifact-refs', 'local-history', 'legacy-import', 'stateless', 'fork', ...(CHAT_CHOICE_ENABLED ? ['choice'] : []), ...(IN_RUN_MESSAGES_ENABLED ? ['in-run-messages'] : []), ...(process.env.EGDESK_TERMINAL_OPEN_URL === 'on' ? ['terminal-open-url'] : []), ...(process.env.EGDESK_CLAUDE_BOARD === 'on' ? ['claude-board'] : []), ...(process.env.EGDESK_CLAUDE_PUBLISH === 'on' ? ['claude-publish'] : []), ...(process.env.EGDESK_CLAUDE_AGENT_DM === 'on' ? ['claude-agent-dm'] : []), ...(process.env.EGDESK_REMEMBER_ENGINE === 'on' ? ['remember-engine'] : []), ...(pageToolsWiring && ownToolsWiring?.ownTools?.claudeHarness?.() ? ['claude-browser'] : []), ...(process.env.EGDESK_CLAUDE_BROWSER_MIXED === 'on' && pageToolsWiring && ownToolsWiring?.ownTools?.claudeHarness?.() ? ['claude-browser-mixed'] : []), ...(hudRoutingCapability(process.env) ? [hudRoutingCapability(process.env)] : []), ...(nativeCapabilities.qaReadOnly ? ['read-only-qa'] : [])] : ['local-history-unavailable'],
        context: nativeCapabilities.schemaMatch ? ['capture', 'immutable-inspect', 'native-dynamic-tools', 'smart-read', 'read-only-reader', 'answer-briefing'] : ['capture', 'immutable-inspect'],
        files: ['native-picker', 'scoped-read', 'managed-drafts', 'create-only-save-as'],
        profiles: profileStore ? ['local-store', 'revisions', 'run-binding'] : ['local-store-unavailable'],
        engines: ['registry', 'thread-lock'],
        boardDeliveryIntent: true,
        boardPresentation: true,
        channelContext: true,
        ...(browserSteps.enabled() ? { browserSteps: true } : {}),
        ...(procedureFlagOn() ? { browserProcedures: true } : {}),
        ...(procedureAutoOn() ? { browserProcedureAuto: true } : {}),
        ...(chatPictures ? { chatPictures: true } : {}),
        // Documents open in the File card and go to the chat, and Antigravity takes pictures, only while this is listed (EGDESK_MULTIMODAL_DOCS=on, default off).
        ...(process.env.EGDESK_MULTIMODAL_DOCS === 'on' ? { multimodalDocs: true } : {}),
        // Flag EGDESK_PROCEDURE_BY_TALK (default off): the screen rests the procedure editor behind "고급" and asks whether a finished turn's message corrects the conversation's procedure.
        ...(procedureTalkOn() && decisionUsable() ? { procedureByTalk: true } : {}),
        // Round i (L64): drawing a Board on the canvas; the screen asks nothing else of the bridge (flag EGDESK_BOARD_DRAW=on, default off).
        ...(process.env.EGDESK_BOARD_DRAW === 'on' ? { boardDraw: true } : {}),
        // Round i (L65): the screen draws Agents on Boards only while this is listed (EGDESK_BOARD_AGENTS=on, default off).
        ...(process.env.EGDESK_BOARD_AGENTS === 'on' ? { boardAgents: true } : {}),
        // The list of conversations has one row per Agent instead of one per room only while this is listed (EGDESK_AGENT_CHAT_LIST=on, default off); screen only.
        ...(process.env.EGDESK_AGENT_CHAT_LIST === 'on' ? { agentChatList: true } : {}),
        // Projects can be given to an Agent (/v1/files/projects/entrust and the routes beside it) only while this is listed (EGDESK_AGENT_PROJECTS=on, default off, and only with the list by Agent above).
        ...(agentProjectsOn() ? { agentProjects: true } : {}),
        // The screen may ask to keep a reminder (/chat/reminders) only while this is listed (EGDESK_AGENT_REMINDERS=on, default off, and only with the list by Agent above).
        ...(agentRemindersOn() ? { agentReminders: true } : {}),
        ...(agentSidePlaceOn() ? { agentSidePlace: true } : {}),
        // The screen may send to several projects of an Agent at once, search through its talk, and attach past words only while this is listed (EGDESK_AGENT_MULTI_SEARCH=on, default off, and only with EGDESK_AGENT_PROJECTS=on).
        ...(agentMultiSearchOn() ? { agentMultiSearch: true } : {}),
        // Round i (L67): the screen sends placeBoardId (the Board a chat card sits on) only while this is listed (EGDESK_PLACE_CONTEXT=on, default off).
        ...(process.env.EGDESK_PLACE_CONTEXT === 'on' ? { placeContext: true } : {}),
        // Round j (L71): the screen may offer the plan-change confirmation (POST /ontology/transitions/*) only while this is listed (EGDESK_MEMBRAIN_ONTOLOGY=on, default off).
        ...(membrainOntology ? { membrainOntology: true } : {}),
        // Round l (L101): the screen asks for the creation proposal on every finished turn only while this is listed (EGDESK_MEMBRAIN_CREATE=on and EGDESK_MEMBRAIN_ONTOLOGY=on, default off).
        ...(membrainOntology && process.env.EGDESK_MEMBRAIN_CREATE === 'on' ? { membrainCreate: true } : {}),
        // Round l (L114): the fact memo also asks on every finished turn (the screen's same 'ask every turn' capability)
        ...(membrainOntology && process.env.EGDESK_MEMBRAIN_FACTS === 'on' ? { membrainCreate: true } : {}),
        // Round o (lane ONTOCONFLICT, EGDESK_MEMBRAIN_CONFLICT, default off; only with EGDESK_MEMBRAIN_AUTO): an automatic fact about a thing that already has a recorded value asks whether it replaces, adds to or conflicts with it.
        ...(membrainOntology && process.env.EGDESK_MEMBRAIN_AUTO === 'on' && process.env.EGDESK_MEMBRAIN_CONFLICT === 'on' ? { membrainConflict: true } : {}),
        // Flag EGDESK_CHAT_SETTINGS_BY_TALK (default off): the screen asks whether a finished turn's message changes the answering effort.
        ...(chatSettingsTalk && decisionUsable() ? { chatSettingsTalk: true } : {}),
        // Flag EGDESK_BOARD_BIND_BY_TALK (default off; only with EGDESK_BOARD_THREAD_BIND): the Board chip and menu hide and a finished turn's message may change the Board Thread's Board.
        ...(boardBindTalk && decisionUsable() ? { boardBindByTalk: true } : {}),
        // Flag EGDESK_BOARD_MEMBERSHIP_BY_TALK (default off): a finished DM turn's message may change which Board the focused card or the conversation's own chat card belongs to.
        ...(boardMembershipTalk && decisionUsable() ? { boardMembershipByTalk: true } : {}),
        // Flag EGDESK_SHOW_BY_TALK (default off): a finished DM turn's message may ask to see a card on the Desk; the screen brings it into view and rings it.
        ...(showByTalk && decisionUsable() ? { showByTalk: true } : {}),
        // Flag EGDESK_BOARD_OPEN_BY_TALK (default off; only while the Decision model is usable): a finished DM turn's message may ask to open or switch to a saved Board; the screen opens it through the rail's own function.
        ...(boardOpenTalk && decisionUsable() ? { boardOpenByTalk: true } : {}),
        // Flag EGDESK_MEMORY_SHOW_BY_TALK (default off; only while the Decision model is usable): a finished DM turn's message may ask to see what is remembered about a thing; the screen opens the Ontology window on that concept.
        ...(memoryFlowTalk && decisionUsable() ? { memoryFlowByTalk: true } : {}),
        ...(memoryShowTalk && decisionUsable() ? { memoryShowByTalk: true } : {}),
        // Flag EGDESK_MEMO_BY_TALK (default off; listed only while the Decision model is usable): a finished DM turn's message may keep something as a memo card or take that memo back.
        ...(memoByTalk && decisionUsable() ? { memoByTalk: true } : {}),
        // Flag EGDESK_TALK_UNDO_LAYOUT (default off; listed only while the Decision model is usable): a finished DM turn's message may undo or redo recent manual card placement via the shared layout history.
        ...(talkUndoLayout && decisionUsable() ? { talkUndoLayout: true } : {}),
        // Flag EGDESK_TALK_RESULTS_TO_ENGINE (default off): each turn tells the engine the talk receipts of the conversation's last turns (nothing changes on the screen).
        ...(talkResultsOn() ? { talkResultsToEngine: true } : {}),
        // Flag EGDESK_ONTOLOGY_LINT (default on; opt out with =off/0/false/no/disabled): read-only structure findings of the ontology store (GET /ontology/lint & Map V2 lint panel).
        ...(isDefaultOnFlag(process.env.EGDESK_ONTOLOGY_LINT) ? { ontologyLint: true } : {}),
        // Flag EGDESK_ONTOLOGY_LOG_LINK (Z-FLAG-W3 default on; opt out with =off/0/false/no/disabled; coupled with EGDESK_ONTOLOGY_WINDOW_LOG): a record row of the ontology window log is a quiet link to its fact on the window's graph.
        ...(isDefaultOnFlag(process.env.EGDESK_ONTOLOGY_LOG_LINK) && isDefaultOnFlag(process.env.EGDESK_ONTOLOGY_WINDOW_LOG) ? { ontologyLogLink: true } : {}),
        // Flag EGDESK_ONTOLOGY_SINCE (Z-FLAG-W1 default on; opt out with =off/0/false/no/disabled): the Ontology window rings, once, the concepts that changed since the person last saw the graph (screen only, nothing is stored).
        ...(isDefaultOnFlag(process.env.EGDESK_ONTOLOGY_SINCE) ? { ontologySince: true } : {}),
        // Flag EGDESK_MEMORY_USED_MARK (Z-FLAG-W1 default on; opt out with =off/0/false/no/disabled): the screen marks the newest answer of an Agent DM that received memory rows (one '/memory-evidence/state' read per finished answer).
        ...(isDefaultOnFlag(process.env.EGDESK_MEMORY_USED_MARK) ? { memoryUsedMark: true } : {}),
        // Flag EGDESK_MEMORY_USED_FACTS (default off; listed only while the Decision model is usable; the screen draws it only with the memory-used mark): the mark also counts the ontology facts the run record says were given to the turn and opens the Ontology window on them.
        ...(process.env.EGDESK_MEMORY_USED_FACTS === 'on' && decisionUsable() ? { memoryUsedFacts: true } : {}),
        // Flag EGDESK_RECEIPT_VALUE (default off): the MemBrain receipt line under an answer adds the fact's own value (else its label, cut short) so a person can tell what was recorded.
        ...(process.env.EGDESK_RECEIPT_VALUE === 'on' ? { receiptValue: true } : {}),
        // Flag EGDESK_MEMORY_SOURCE_LINK (Z-FLAG-W1 default on; opt out with =off/0/false/no/disabled): a '기억 근거' row that was delivered to exactly one saved answer links back to that answer.
        ...(isDefaultOnFlag(process.env.EGDESK_MEMORY_SOURCE_LINK) ? { memorySourceLink: true } : {}),
        // Flag EGDESK_JUMP_BACK (Z-FLAG-W1 default on; opt out with =off/0/false/no/disabled): the receipt link to a memo, the talk 'show me' reveal and the record link to the Chat card remember the view they leave, so the zoom bar's back button returns; the button is reached by one short flight.
        ...(process.env.EGDESK_MEMBRAIN_AUTO === 'on' && process.env.EGDESK_MEMBRAIN_UNSURE === 'on' ? { membrainUnsure: true } : {}),
        ...(process.env.EGDESK_MEMBRAIN_AUTO === 'on' && process.env.EGDESK_MEMBRAIN_FAIL_LINE === 'on' ? { membrainFailLine: true } : {}),
        ...(isDefaultOnFlag(process.env.EGDESK_JUMP_BACK) ? { jumpBack: true } : {}),
        // Flag EGDESK_SPAWN_BACK (Z-FLAG-W1 default on; opt out with =off/0/false/no/disabled): a card the person made from the Dock or the 새 카드 menu, closed untouched with its dot while the camera is where the spawn put it, sends the camera back to where it was.
        ...(isDefaultOnFlag(process.env.EGDESK_SPAWN_BACK) ? { spawnBack: true } : {}),
        ...(isDefaultOnFlag(process.env.EGDESK_REOPEN_CLOSED) ? { reopenClosed: true } : {}),
        ...(isDefaultOnFlag(process.env.EGDESK_BOARD_OPEN_ICON) ? { boardOpenIcon: true } : {}),
        // Flag EGDESK_MEMORY_QUIET (default on; opt out with =off/0/false/no/disabled): a memory record is one line under its own answer with its undo, and nothing to close.
        ...(isDefaultOnFlag(process.env.EGDESK_MEMORY_QUIET) ? { memoryQuiet: true } : {}),
        // Flag EGDESK_MEMORY_UPKEEP (default off): the screen listens for the one line about a memory that could not be put right (memory.upkeep.notice) only while this is listed.
        ...(memoryUpkeepOn() ? { memoryUpkeep: true } : {}),
        ...(isDefaultOnFlag(process.env.EGDESK_MENU_IN_VIEW) ? { menuInView: true } : {}),
        // Flag EGDESK_RUN_PROJECT_BY_TALK (default off): the screen asks before a send whether the message names another project.
        ...(runProjectTalk && decisionUsable() ? { runProjectTalk: true } : {}),
        // Flag EGDESK_MEMO_ASK_BY_TALK (default off): a memo question names its Agent with @이름 and the picker hides.
        ...(process.env.EGDESK_MEMO_ASK_BY_TALK === 'on' && decisionUsable() ? { memoAskByTalk: true } : {}),
        // Round j (L70): the screen shows a Board's topic cards only while this is listed (EGDESK_PLACE_TOPICS=on, default off).
        ...(process.env.EGDESK_PLACE_TOPICS === 'on' ? { placeTopics: true } : {}),
        // Round k (L77): the screen shows and sets a Board Thread's Board only while this is listed (EGDESK_BOARD_THREAD_BIND=on, default off).
        ...(process.env.EGDESK_BOARD_THREAD_BIND === 'on' ? { boardThreadBind: true } : {}),
        // Round l (L127, Z-FLAG-W3 default on; opt out with =off/0/false/no/disabled): a Board's chat card reopens its saved conversation while this is listed (EGDESK_BOARD_CHAT_RESTORE).
        ...(isDefaultOnFlag(process.env.EGDESK_BOARD_CHAT_RESTORE) ? { boardChatRestore: true } : {}),
        // Round m (L162): the screen sends its summary only while this is listed (EGDESK_SCREEN_MAP=on, default off).
        ...(screenSnapshotStore.enabled() ? { screenMap: true } : {}),
        // Lane P6a (임시 이름: screenRecording): EGDESK_SCREEN_RECORDING=on 일 때만 데스크 HUD 녹화 버튼을 표시 (기본 꺼짐).
        ...(process.env.EGDESK_SCREEN_RECORDING === 'on' ? { screenRecording: true } : {}),
        // Lane P6c / TLFIX (임시 이름: recordingTimeline): 마스터(EGDESK_SCREEN_RECORDING=on)와 타임라인(EGDESK_RECORDING_TIMELINE=on) 둘 다 켜졌을 때만 광고 (기본 꺼짐).
        ...(process.env.EGDESK_SCREEN_RECORDING === 'on' && process.env.EGDESK_RECORDING_TIMELINE === 'on' ? { recordingTimeline: true } : {}),
        // Flag EGDESK_DESIGN_QUIET_EMPTY (default off): head cells that hold no value rest unseen only while this is listed.
        ...(process.env.EGDESK_DESIGN_QUIET_EMPTY === 'on' ? { designQuietEmpty: true } : {}),
        // Flag EGDESK_LONG_WAIT_LINE (Z-FLAG-W1 default on; opt out with =off/0/false/no/disabled, round p lane LONGWAIT): after 10 seconds of waiting a File or Terminal card shows the facts it knows and the elapsed time.
        ...(process.env.EGDESK_ENGINE_WAIT_STATUS === 'on' ? { engineWaitStatus: true } : {}),
        ...(isDefaultOnFlag(process.env.EGDESK_LONG_WAIT_LINE) ? { longWaitLine: true } : {}),
        // Round k (L78): the screen offers the Board consent choice only while this is listed (EGDESK_BOARD_CONSENT=on, default off).
        ...(process.env.EGDESK_BOARD_CONSENT === 'on' ? { boardConsent: true } : {}),
        // Members of one Board room on different engines, with sources and open cards for each of them; only while this is listed (EGDESK_BOARD_MULTI_COLLAB=on, default off).
        ...(process.env.EGDESK_BOARD_MULTI_COLLAB === 'on' ? { boardMultiCollab: true } : {}),
        // Round l (L126): the consent menu lists the two topic choices only while this is listed (EGDESK_BOARD_TOPIC=on and EGDESK_BOARD_CONSENT=on, default off).
        ...(process.env.EGDESK_BOARD_CONSENT === 'on' && process.env.EGDESK_BOARD_TOPIC === 'on' ? { boardTopic: true } : {}),
        // Round m (L187): the screen turns the 'virtual' look on while this is listed (EGDESK_DESIGN_VIRTUAL=on); since 12-01 the look is on by default, so 'off' reports false and an unset env adds no key.
        ...(process.env.EGDESK_DESIGN_VIRTUAL === 'off' ? { designVirtual: false } : process.env.EGDESK_DESIGN_VIRTUAL === 'on' ? { designVirtual: true } : {}),
        // Plan B3: the screen loosens the overview (tile gaps, Board frame as space) only while this is listed (EGDESK_DESIGN_LOOSE_GRID=on, default off).
        ...(process.env.EGDESK_DESIGN_LOOSE_GRID === 'on' ? { designLooseGrid: true } : {}),
        // Round n (lane HDR, plan B1): the screen merges a card's two head rows into one line only while this is listed (EGDESK_DESIGN_HEADER_ONE=on, default off).
        ...(process.env.EGDESK_DESIGN_HEADER_ONE === 'on' ? { designHeaderOne: true } : {}),
        // 임시 이름 (Lane D5A): code lines inside a Desk card wrap at the card width only while this is listed (EGDESK_DESIGN_DESK_CODE_WRAP=on, default off). Focus view and the side dock keep their unwrapped lines.
        ...(process.env.EGDESK_DESIGN_DESK_CODE_WRAP === 'on' ? { designDeskCodeWrap: true } : {}),
        // 임시 이름 (Lane D5C): wide tables and unwrapped wide blocks in a Desk card clip horizontally without breaking character-by-character and cue the existing Focus-view entry only while this is listed (EGDESK_DESIGN_DESK_WIDE_TABLE_CLIP=on, default off).
        ...(process.env.EGDESK_DESIGN_DESK_WIDE_TABLE_CLIP === 'on' ? { designDeskWideTableClip: true } : {}),
        // Lane GAP: arranging actions on the screen keep a wider clear space only while this is listed (EGDESK_DESIGN_ARRANGE_GAP='on' = 24, or a whole number 16~48 screen pixels; default off). The one key that carries a number.
        ...(parseArrangeGapFlag(process.env.EGDESK_DESIGN_ARRANGE_GAP) ? { designArrangeGap: parseArrangeGapFlag(process.env.EGDESK_DESIGN_ARRANGE_GAP) } : {}),
        // W1 (EGDESK_DESK_REVEAL_TRANSITION, D1 default on; opt out with =off/0/false): continuous zoom-out reveal from focused Browser to Desk.
        ...(isDefaultOnFlag(process.env.EGDESK_DESK_REVEAL_TRANSITION) ? { deskRevealTransition: true } : {}),
        // W2 (EGDESK_ONTOLOGY_HUMAN_MAP, D1 default on; opt out with =off/0/false): human-readable memory card and provenance jump for Ontology Map V2.
        ...(isDefaultOnFlag(process.env.EGDESK_ONTOLOGY_HUMAN_MAP) ? { ontologyHumanMap: true } : {}),
        // W3 (EGDESK_DESK_OBJECT_PHYSICS, D1 default on; opt out with =off/0/false): desk object physics (free placement default, drag lift/inert/settle, direct relation lines).
        ...(isDefaultOnFlag(process.env.EGDESK_DESK_OBJECT_PHYSICS) ? { deskObjectPhysics: true } : {}),
        // W4 (EGDESK_AGENT_ONSITE_PRESENCE, D1 default on; opt out with =off/0/false): unified on-site agent presence across cards and edge completion cue without completion toast.
        ...(isDefaultOnFlag(process.env.EGDESK_AGENT_ONSITE_PRESENCE) ? { agentOnsitePresence: true } : {}),
        // Z-S6 (EGDESK_MULTI_AGENT_CONFLICT, Z-FLAG-W1 default on; opt out with =off/0/false/no/disabled): show conflict badge and waiting-agent line on a card when 2+ agents contend for it.
        ...(isDefaultOnFlag(process.env.EGDESK_MULTI_AGENT_CONFLICT) ? { multiAgentConflict: true } : {}),
        // Z-S8 (EGDESK_RECEIPT_CARD_JUMP, Z-FLAG-W1 default on; opt out with =off/0/false/no/disabled): click-to-jump from chat receipts, memory evidence, and read receipts to general canvas cards (browser, file, memo, terminal).
        ...(isDefaultOnFlag(process.env.EGDESK_RECEIPT_CARD_JUMP) ? { receiptCardJump: true } : {}),
        // Z-S9 (EGDESK_QUIET_SUGGEST_RETRY, Z-FLAG-W1 default on; opt out with =off/0/false/no/disabled): suppress composer context-suggest failure banner and silently retry transient failures with bounded backoff.
        ...(isDefaultOnFlag(process.env.EGDESK_QUIET_SUGGEST_RETRY) ? { quietSuggestRetry: true } : {}),
        // W5 (EGDESK_AMBIENT_DESK_CHROME, D1 default on; opt out with =off/0/false): ambient 4-edge desk chrome quieting, primary/secondary chrome hierarchy, Board popup overflow fix, left-rail clearance, M1-M9 state hierarchy and dark-mode rings.
        ...(isDefaultOnFlag(process.env.EGDESK_AMBIENT_DESK_CHROME) ? { ambientDeskChrome: true } : {}),
        // W6 (EGDESK_ZOOM_CONTENT_LANDMARKS, D2 default on; opt out with =off/0/false): visual landmark LOD zoom-out tiles with sensitive page masking.
        ...(isDefaultOnFlag(process.env.EGDESK_ZOOM_CONTENT_LANDMARKS) ? { zoomContentLandmarks: true } : {}),
        // S11 (EGDESK_PROGRESSIVE_DISCLOSURE, D2 default on; opt out with =off/0/false): progressive disclosure of advanced tools (workspace tools, engine selector, ontology map, diagnostics/debug) behind usage milestones and a minimal Dock menu escape hatch.
        ...(isDefaultOnFlag(process.env.EGDESK_PROGRESSIVE_DISCLOSURE) ? { progressiveDisclosure: true } : {}),
        // W7 (EGDESK_ONTOLOGY_WORLD_LOOP, Z-FLAG-W3 default on; opt out with =off/0/false/no/disabled): bidirectional chat-memory-source loop (used-memory receipt line, fact conflicts/as-of/deleted-source/P4 protection, talk-based correction and forbid).
        ...(isDefaultOnFlag(process.env.EGDESK_ONTOLOGY_WORLD_LOOP) ? { ontologyWorldLoop: true } : {}),
        // W8 (EGDESK_PLACE_OBJECT_ONTOLOGY, default off): place (Board) x object (Card) visual ontology, Desk principle 5 membership clarity, 1:N object-place references, and lightweight place switcher.
        ...(process.env.EGDESK_PLACE_OBJECT_ONTOLOGY === 'on' ? { placeObjectOntology: true } : {}),
        // W9 (EGDESK_STATE_TOKEN_UNIFICATION, D3 default on; opt out with =off/0/false): V6 accent meaning separation, V7 5-level state hierarchy (M1-M9), and object craft polish.
        ...(isDefaultOnFlag(process.env.EGDESK_STATE_TOKEN_UNIFICATION) ? { stateTokenUnification: true } : {}),
        // W10 (EGDESK_CANVAS_ANSWER_BRIEFING, D3 default on; opt out with =off/0/false): spatial answer briefing step chips under chat answers with ephemeral canvas on-site annotations, interruptible glide, JUMPBACK return, and one-line follow-up ask.
        ...(isDefaultOnFlag(process.env.EGDESK_CANVAS_ANSWER_BRIEFING) ? { canvasAnswerBriefing: true } : {}),
        // W11 (EGDESK_UNIFIED_DEBUG_DRAWER, Z-FLAG-W3 default on; opt out with =off/0/false/no/disabled): power-user unified hidden debug drawer (world/ontology debug, execution context & decision trace, engine/MCP/resources, recovery/bridge diagnostics).
        ...(isDefaultOnFlag(process.env.EGDESK_UNIFIED_DEBUG_DRAWER) ? { unifiedDebugDrawer: true } : {}),
        // W12 (EGDESK_FIRST_RUN_CALM_ONBOARDING, Z-FLAG-W2 default on; opt out with =off/0/false/no/disabled): behavior-driven first-3-minute calm onboarding (V10 empty-state spec, P14 empty/loading/error separation, quiet one-shot milestone glow, P7 fact protection, shortcut/search natural unlock).
        ...(isDefaultOnFlag(process.env.EGDESK_FIRST_RUN_CALM_ONBOARDING) ? { firstRunCalmOnboarding: true } : {}),
        // W13 (EGDESK_CHAT_FIRST_COMPOSER, Z-FLAG-W2 default on; opt out with =off/0/false/no/disabled): chat-first composer quieting (collapses idle manual attach/project strip behind a single trigger, auto-reveals on active items or P7 facts, and offers non-intrusive speech intent hints).
        ...(isDefaultOnFlag(process.env.EGDESK_CHAT_FIRST_COMPOSER) ? { chatFirstComposer: true } : {}),
        // W14 (EGDESK_FOCUS_VIEW_QUIET_CHROME, D3 default on; opt out with =off/0/false): hide resource rings inside focus view browser toolbar (preserving P7 warning/error/critical alerts), dismiss lingering zoom tooltips, and avoid 35% zoom board label overlaps.
        ...(isDefaultOnFlag(process.env.EGDESK_FOCUS_VIEW_QUIET_CHROME) ? { focusViewQuietChrome: true } : {}),
        // W15 (EGDESK_ZOOM_TILE_AND_RAIL_CRAFT, D3 default on; opt out with =off/0/false): 20%/35% zoom landmark tile readability (narrow chat line, settings text spacing, 35% memo preview with sensitive guard), left-rail single-line label ellipsis, and stale pending memo distinction.
        ...(isDefaultOnFlag(process.env.EGDESK_ZOOM_TILE_AND_RAIL_CRAFT) ? { zoomTileAndRailCraft: true } : {}),
        // W16 (EGDESK_BOARD_SWITCHER_CALM, Z-FLAG-W2 default on; opt out with =off/0/false/no/disabled): the Board switcher popup keeps switch, search and new Board in view, moves save, quick arrange, share, list views and trash behind (...), reveals row actions on hover or focus, and paints on a solid token background.
        ...(isDefaultOnFlag(process.env.EGDESK_BOARD_SWITCHER_CALM) ? { boardSwitcherCalm: true } : {}),
        // W18 (EGDESK_ACCENT_ROLE_DISCIPLINE, Z-DESIGN-B4 default on; opt out with =off/0/false/no/disabled): reserve --egd-primary for selection and keyboard focus by neutralizing search popup type/current badges and pointer hover, memo ask send button fill and truncation, and topbar save button accent fill.
        ...(isDefaultOnFlag(process.env.EGDESK_ACCENT_ROLE_DISCIPLINE) ? { accentRoleDiscipline: true } : {}),
        // Zoom-out left rail card clearance (EGDESK_ZOOM_RAIL_CARD_CLEARANCE, Z-FLAG-W2 default on; opt out with =off/0/false/no/disabled): visually yields #egd-preset-bag when zoomed-out left-side cards or landmark proxies overlap it, without moving stored card coordinates, restoring immediately on hover, focus, drag or open menu.
        ...(isDefaultOnFlag(process.env.EGDESK_ZOOM_RAIL_CARD_CLEARANCE) ? { zoomRailCardClearance: true } : {}),
        // Round w 10b (EGDESK_MEMBRAIN_FACT_SPLIT, default off): separates model-normalized displayFact from verbatim provenance quote in MemBrain/DREAM and W2 memory card.
        ...(process.env.EGDESK_MEMBRAIN_FACT_SPLIT === 'on' ? { membrainFactSplit: true } : {}),
        // Round w-perf-e (EGDESK_PERF_ZOOM_COMPOSITE, default on): while the camera glides, card and tile shadow transitions stand still and the camera CSS variables are stepped or throttled; the settled look is unchanged (screen only).
        ...(isDefaultOnFlag(process.env.EGDESK_PERF_ZOOM_COMPOSITE) ? { perfZoomComposite: true } : {}),
        // Idle quiet polling (EGDESK_IDLE_QUIET_POLLING, default on): reduces idle resource polling and external netstat/ioreg forks, skips closed resource detail popup DOM updates, filters roving MutationObserver rAF triggers, and adds exponential backoff with dormant sleep to EventSource(39217).
        ...(isDefaultOnFlag(process.env.EGDESK_PERF_DRAWER_REUSE) ? { perfDrawerReuse: true } : {}),
        ...(isDefaultOnFlag(process.env.EGDESK_PERF_CAMERA_BATCH) ? { perfCameraBatch: true } : {}),
        // Lane PERFBATCH (임시 이름: EGDESK_PERF_SETTLE_DEFER, default off): a late camera glide frame no longer forces the exact settle render mid-gesture: the camera batch stall timer waits (at most 3 more 140 ms periods) while the next frame is still scheduled in a visible window, and a slow frame snaps to the target only after input stopped moving it; the settled pose and look are unchanged (screen only).
        ...(process.env.EGDESK_PERF_SETTLE_DEFER === 'on' ? { perfSettleDefer: true } : {}),
        ...(isDefaultOnFlag(process.env.EGDESK_IDLE_QUIET_POLLING) ? { idleQuietPolling: true } : {}),
        ...(isDefaultOnFlag(process.env.EGDESK_DESK_AUTOSAVE_413_NOTICE) ? { deskAutosaveNotice: true } : {}),
        // Round w-E7b (EGDESK_PERF_BOARD_SCALE, Z-FLAG-W1 default on; opt out with =off/0/false/no/disabled): board-scale performance optimizations (indexed/batched syncPlaceGraph, 2D spatial grid nearestFreeCanvasSpot, and invalidation-key agenda store parse cache).
        ...(isDefaultOnFlag(process.env.EGDESK_PERF_BOARD_SCALE) ? { perfBoardScale: true } : {}),
        ...(process.env.EGDESK_PERF_ASYNC_STARTUP_PROBE === 'on' ? { perfAsyncStartupProbe: true } : {}),
        // Z-S5 (EGDESK_CALM_CONTENT_SURFACE, Z-DESIGN-B4 default on; opt out with =off/0/false/no/disabled): removes residual backdrop-filter blur and frosted translucency on the open HUD drawer, modals, and content-layer panels.
        ...(isDefaultOnFlag(process.env.EGDESK_CALM_CONTENT_SURFACE) ? { calmContentSurface: true } : {}),
        // Z-S7 (EGDESK_CHAT_HEADER_SINGLE_LINE, Z-DESIGN-V3 default on; opt out with =off/0/false/no/disabled): simplifies Canvas Chat card dual header chrome into a single row while preserving Browser card 2-line (title + URL) header.
        ...(isDefaultOnFlag(process.env.EGDESK_CHAT_HEADER_SINGLE_LINE) ? { chatHeaderSingleLine: true } : {}),
        // Z-S10 (EGDESK_PLAN_SINGLE_APPROVAL, default off): collapses redundant 2-step plan approval into 1 explicit approval for unchanged safe plans while preserving all safety, prohibition, permission, and rejection gates.
        ...(process.env.EGDESK_PLAN_SINGLE_APPROVAL === 'on' ? { planSingleApproval: true } : {}),
        // Z-S13 (EGDESK_TYPE_SCALE_INTEGER, Z-DESIGN-B4 default on; opt out with =off/0/false/no/disabled): snaps half-pixel font sizes and typography tokens to integer px steps.
        ...(isDefaultOnFlag(process.env.EGDESK_TYPE_SCALE_INTEGER) ? { typeScaleInteger: true } : {}),
        // Z-GEMINI-DUAL-KEY (EGDESK_DECISION_GEMINI_TIER, default off): dual paid/free Gemini API key slots with manual switching.
        ...(decisionGeminiTierOn ? { decisionGeminiTier: true } : {}),
        // Visual Brief v2 (EGDESK_VISUAL_BRIEF, default on; opt out with =off/0/false/no/disabled): external/internal visual brief endpoints (/v1/brief/*), SSE brief.presented push, and rich 8-block canvas/side-dock renderer.
        ...(isDefaultOnFlag(process.env.EGDESK_VISUAL_BRIEF) ? { visualBrief: true } : {}),
        // Top 4 (EGDESK_DESK_AUTHORING_PLUS, default off): direct widget structure/variant editing, human Storyline authoring + snapshot persistence + step feedback -> chat draft, and native widget routing for Resource/Ontology briefs (legacy Visual Brief files untouched).
        ...(process.env.EGDESK_DESK_AUTHORING_PLUS === 'on' ? { deskAuthoringPlus: true } : {}),
        // Viewport Side-Dock (EGDESK_SIDE_DOCK, default on; opt out with =off/0/false/no/disabled): fixed 1x right-side viewport dock for pinning Chat, Visual Brief, Memo, Ontology, or Tool cards alongside Canvas and Focus Mode.
        ...(isDefaultOnFlag(process.env.EGDESK_SIDE_DOCK) ? { sideDock: true } : {}),
        // Lane P1 (임시 이름: EGDESK_CARD_CHROME_LAYER, default on; opt out with =off/0/false/no/disabled): fixed screen-size card chrome layer outside #egd-canvas-layer transform.
        ...(isDefaultOnFlag(process.env.EGDESK_CARD_CHROME_LAYER) ? { cardChromeLayer: true } : {}),
        // Lane LOOKOFFCHROME (임시 이름: EGDESK_CARD_CHROME_LOOKOFF, default off): keeps Layer 2 card chrome layer and selection rings active when the virtual look is off (Decision 16 option (나)), while hiding legacy card chrome and keeping Look-OFF decorations and Focus View behavior unchanged.
        ...(process.env.EGDESK_CARD_CHROME_LOOKOFF === 'on' ? { cardChromeLookOff: true } : {}),
        // Lane N3OPT-D (임시 이름: EGDESK_N3OPT_LOWZOOM_GRIP_HYBRID, default off): at zoom <= 40%, resting cards show a 6px gap-safe top grip strip and active/selected/hovered cards expand to a 24px compact bar (including 25% outline/marker).
        ...(process.env.EGDESK_N3OPT_LOWZOOM_GRIP_HYBRID === 'on' ? { lowZoomGripHybrid: true } : {}),
        // Lane N6CORNER (임시 이름: EGDESK_CHROME_CORNER_HANDLE_OUTSET, default off): moves Layer 2 card chrome NW/NE resize corner handles outward (top: -44px; left/right: -12px) independently of EGDESK_N3OPT_LOWZOOM_GRIP_HYBRID to remove the 2x2px chrome bar corner overlap.
        ...(process.env.EGDESK_CHROME_CORNER_HANDLE_OUTSET === 'on' ? { chromeCornerHandleOutset: true } : {}),
        // Lane GRIP50 (임시 이름: EGDESK_N3OPT_LOWZOOM_GRIP_HYBRID_THRESHOLD, unset -> default 0.405 unchanged): selectable zoom threshold (e.g. 0.505 for <= 50%) for low-zoom grip hybrid.
        ...(parseLowZoomGripHybridThreshold(process.env.EGDESK_N3OPT_LOWZOOM_GRIP_HYBRID_THRESHOLD) ? { lowZoomGripHybridThreshold: parseLowZoomGripHybridThreshold(process.env.EGDESK_N3OPT_LOWZOOM_GRIP_HYBRID_THRESHOLD) } : {}),
        // Lane BACKBARDIM (임시 이름: EGDESK_CHROME_OCCLUDED_BAR_DIM, default off): owner decision 16 option (na), renders the occluded portion of a back card chrome bar dimmed with existing tokens while keeping pointer hit-testing excluded so clicks/hover/drag go to the front card.
        ...(process.env.EGDESK_CHROME_OCCLUDED_BAR_DIM === 'on' ? { chromeOccludedBarDim: true } : {}),
        // Lane WHEEL3F (임시 이름: EGDESK_TRACKPAD_THREE_FINGER_SCROLL, default off): trackpad 3-finger drag scrolls the hovered (else the active) desk card through the native helper (helper-native/trackpad-three-finger).
        ...(process.env.EGDESK_TRACKPAD_THREE_FINGER_SCROLL === 'on' ? { trackpadThreeFingerScroll: true } : {}),
        // Lane P7CHROME-A (임시 이름: EGDESK_CARD_CHROME_SUBBAR, default off): screen-fixed Layer 2 subbar for Browser toolbar and Memo targetbar (at zoom <= 40%, visible only on active/selected/hovered cards).
        ...(process.env.EGDESK_CARD_CHROME_SUBBAR === 'on' ? { cardChromeSubbar: true } : {}),
        // Lane LOOKOFFFOCUS (임시 이름: EGDESK_FOCUS_LOOKOFF, default off): with the virtual look off, places the Focus View capsule and its exit pill at the bottom center inside the viewport and takes the 4 magnetic desk ports out of the card flow (edge-anchored, hidden at rest) using existing --egd-* tokens only.
        ...(process.env.EGDESK_FOCUS_LOOKOFF === 'on' ? { focusLookOff: true } : {}),
        // Lane P7CHROME-D (임시 이름: EGDESK_CARD_CHROME_PILL, default off): with the card chrome layer on, a connector label pill placed below its line and the label edit field opened from a pill keep a screen size and a screen-px gap at every zoom (screen only).
        ...(process.env.EGDESK_CARD_CHROME_PILL === 'on' ? { cardChromePill: true } : {}),
        // Lane P7CHROME-E (임시 이름: EGDESK_CHROME_LAYER_PILL, default off): with the card chrome layer on, moves the connector label pills and the label edit field opened from a pill into a host inside Layer 2 (#egd-card-chrome-layer) that copies the canvas camera, so a chrome bar no longer covers a pill (screen only).
        ...(process.env.EGDESK_CHROME_LAYER_PILL === 'on' ? { chromeLayerPill: true } : {}),
        // Lane QBAR (임시 이름: EGDESK_QUICKBAR_HIDE_AT_1X, default off): hides Layer 2 quick-action bar at zoom >= 1x while keeping zoom < 1x quickbar, selection rings, and scroll rail unchanged.
        ...(process.env.EGDESK_QUICKBAR_HIDE_AT_1X === 'on' ? { quickbarHideAtZoomOne: true } : {}),
        // Lane QBARN2 (임시 이름: EGDESK_QUICKBAR_HIDE_WHEN_CHROME_BAR, default off): P7 reaudit N-2 option: hides Layer 2 quick-action bar when the active card shows a full/compact chrome bar (including 0.4x), showing quickbar only for outline/marker/narrow/tight/chromeless cards.
        ...(process.env.EGDESK_QUICKBAR_HIDE_WHEN_CHROME_BAR === 'on' ? { quickbarHideWhenChromeBar: true } : {}),
        // Lane N4FIX2 (임시 이름: EGDESK_WIDGET_TITLE_EDIT_BUTTON, default off): owner decision ② option A, a pencil button in the widget card chrome bar opens the existing widget title editor in the bar title place
        ...(process.env.EGDESK_WIDGET_TITLE_EDIT_BUTTON === 'on' ? { widgetTitleEditButton: true } : {}),
        // Lane WIDGETC (임시 이름: EGDESK_WIDGET_TITLE_NAME_BOX, default off): owner decision 17 option C, the widget's old name box (kind icon, kind badge, title) shown again as the card content's top line, where its existing double click opens the existing widget title editor
        ...(process.env.EGDESK_WIDGET_TITLE_NAME_BOX === 'on' ? { widgetTitleNameBox: true } : {}),
        // Lane FOCUSTAB (임시 이름: EGDESK_CHROME_FOCUS_TAB, default off): excludes non-focused card chrome Tab stops during focus/2-split views without blocking pointer input, and keeps off-screen desk card chrome bars in Tab order while revealing focused off-screen cards.
        ...(process.env.EGDESK_CHROME_FOCUS_TAB === 'on' ? { chromeFocusTab: true } : {}),
        // Lane TOPCLAMP (임시 이름: EGDESK_CARD_CHROME_TOP_CLAMP, default off): decision 25 option (나) + extra 29 alternative; clamps the card chrome bar inside the viewport/split top edge when the card top rises above it, and hides the bar when the card is fully off-screen.
        ...(process.env.EGDESK_CARD_CHROME_TOP_CLAMP === 'on' ? { cardChromeTopClamp: true } : {}),
        // Lane ACTIVEBAR (임시 이름: EGDESK_CARD_CHROME_ACTIVE_BAR_HEAD, default off, 결정 16번 대안 (나)): active card chrome bar reuses the existing active card header gradient tokens without altering selection borders, back-bar occlusion, or look-off behavior.
        ...(process.env.EGDESK_CARD_CHROME_ACTIVE_BAR_HEAD === 'on' ? { cardChromeActiveBarHead: true } : {}),
        // Lane PERFXLATE (임시 이름: EGDESK_CARD_CHROME_TRANSLATE, default off): positions Layer 2 card chrome bars, selection rings, quickbar, and screen-fixed scroll rail with transform: translate3d instead of left/top and reuses precomputed scroll-rail screen geometry in syncNow.
        ...(process.env.EGDESK_CARD_CHROME_TRANSLATE === 'on' ? { cardChromeTranslate: true } : {}),
        // Lane PERFOCC (임시 이름: EGDESK_CARD_CHROME_OCCLUSION_CACHE, default off): reuses Layer 2 chrome occlusion and overlayOccluders across pure-pan frames and keeps useFastCamera active for clean cards when dirtyMetadataIds is partial.
        ...(process.env.EGDESK_CARD_CHROME_OCCLUSION_CACHE === 'on' ? { cardChromeOcclusionCache: true } : {}),
        // Lane FOCUSLABEL (임시 이름: EGDESK_FOCUS_HIDE_BOARD_LABEL, default off): hides canvas board region frames and name labels during Focus View so they never overlap focused card bodies, chrome bars, or the focus capsule.
        ...(process.env.EGDESK_FOCUS_HIDE_BOARD_LABEL === 'on' ? { focusHideBoardLabel: true } : {}),
        // Lane FOCUSLABEL (임시 이름: EGDESK_TILE_TITLE_SEPARATOR, default off): joins multi-child card identity text (such as widget kind badge and title) with the existing middle-dot separator in zoom-out outline and landmark tiles.
        ...(process.env.EGDESK_TILE_TITLE_SEPARATOR === 'on' ? { tileTitleSeparator: true } : {}),
        // Lane PERFRAIL (임시 이름: EGDESK_SCROLL_RAIL_CAMERA_DEFER, default off): pauses scroll-rail metric re-measurement while camera is moving, projects the last cached rail geometry during motion, re-measures once after settle, and invalidates immediately on card scroll, size, or content change.
        ...(process.env.EGDESK_SCROLL_RAIL_CAMERA_DEFER === 'on' ? { scrollRailCameraDefer: true } : {}),
        // Lane PERFCHROME (임시 이름: EGDESK_CARD_CHROME_PARTIAL_SYNC, default off): off-screen card chrome bars are hidden by a temporary marker and inline visibility instead of the hidden attribute (no frame rebuild), a chrome-bar drag re-measures only the dragged card and cards whose geometry signature changed, and card class or semantic-level changes keep the fast camera path while re-measuring only that card.
        ...(process.env.EGDESK_CARD_CHROME_PARTIAL_SYNC === 'on' ? { cardChromePartialSync: true } : {}),
        // Lane P7CHROME-C (임시 이름: EGDESK_CARD_EDGE_SCREEN_PX, default off): with the virtual look on, the canvas card bottom corner radius (and the talk pulse factor) keeps its 100% screen size at every camera zoom; card edge and shadows stay as they are (paint only, screen only).
        ...(process.env.EGDESK_CARD_EDGE_SCREEN_PX === 'on' ? { cardEdgeScreenPx: true } : {}),
        // Lane WHEELDEV (임시 이름: EGDESK_WHEEL_BY_INPUT, default off): on the Desk a precise (pixel) wheel pans the canvas everywhere and a line/page wheel (ordinary mouse) scrolls only the element under the pointer or the active card; Ctrl/Cmd wheel, Focus/Maximize/2-split and Side-Dock keep today's rules (screen only).
        ...(process.env.EGDESK_WHEEL_BY_INPUT === 'on' ? { wheelByInput: true } : {}),
        // Lane P2F (임시 이름: EGDESK_CAMERA_FOCUS_ZOOM, default on; opt out with =off/0/false/no/disabled): Focus View and Maximize frame the card by camera zoom and pan (Lane P2); off returns to the 1x crisp focus stage of before P2 (screen only).
        ...(isDefaultOnFlag(process.env.EGDESK_CAMERA_FOCUS_ZOOM) ? { cameraFocusZoom: true } : {}),
        // A closed Browser card a sign-in, an Agent or a download still needs can keep its page running out of sight and come back as it was only while this is listed (EGDESK_BROWSER_BACKGROUND_LIVE=on, default off).
        ...(process.env.EGDESK_BROWSER_BACKGROUND_LIVE === 'on' ? { browserBackgroundLive: true } : {}),
        ...(codeMapBridge ? { codeMapRust: true } : {}),
        desk: deskStore ? ['local-store', 'generations', 'restore', 'board-revisions', 'board-revert', 'prefs-import'] : ['local-store-unavailable'],
        portable: [
          ...(deskStore ? ['export', 'inspect', 'import-as-new', 'passphrase', 'exports-list', 'attachments', 'file-drafts'] : ['local-store-unavailable']),
          ...(await handlePortableHttp.supportsReviewHandoff() ? ['reviewHandoff'] : []),
          ...(boardAgentAsk.available() ? ['boardAgentAsk'] : []),
        ],
      },
      bridge: bridgeBuildState(bridgeBuild, expectedOverlayBuild(req.headers, url.searchParams)),
      appServerReconnect: appServerBackoff.snapshot(),
      // Settings 'Accounts & AI engines' rows; the top-level Codex fields stay for older overlays.
      engines: publicEngines(),
      // CU-07 rows { name, enabled, status, controlsExternal, kind }, or null when unknown.
      inheritedMcp: inheritedMcp.snapshot(),
      // RT-06/CHAT-06 { tasks, taskError, maxConcurrency, eventSeq, droppedEvents, watchedRoots, maxWatchedRoots, refusedRoots, droppedFileEvents }.
      workflow: workflow.snapshot(),
      // CU-01 { policy: 'inherit'|'off', verified: true|false|null, persisted: boolean } for ordinary Codex threads.
      computerControl: chat.computerControlSnapshot(),
      // RT-07 Desk store ready; false means the screen keeps its preference values.
      deskStorageReady: Boolean(deskStore),
    })
    return
  }

  if (req.method === 'GET' && route === '/auth/status') {
    try {
      await refreshAccountState()
    } catch {}
    sendJson(res, 200, authSnapshot())
    return
  }

  if (req.method === 'POST' && route === '/auth/start') {
    try {
      // { mode: 'device' } starts code entry (SUB-04); no body keeps the browser flow.
      const body = await readJsonBody(req, { maxBytes: 1024 })
      const mode = codexLoginMode(body.mode)
      await refreshAccountState()
      if (authState.isLoggedIn) {
        sendJson(res, 200, {
          started: false,
          alreadyLoggedIn: true,
          message: authState.statusText,
        })
        return
      }
      if (authState.loginInProgress && authState.authSessionId) {
        if (authState.loginMode === mode) {
          sendJson(res, 200, codexLoginInProgressResponse(authState))
          return
        }
        // Switching between browser and code entry ends the running login first.
        try { await appServerRequest('account/login/cancel', { loginId: authState.authSessionId }) } catch {}
        resetLoginState()
      }
      if (mode === 'device') {
        const patch = await startChatgptDeviceLogin()
        sendJson(res, 200, { started: true, mode, loginId: patch.authSessionId, verificationUrl: patch.verificationUrl, userCode: patch.userCode })
        return
      }
      const result = await startChatgptLogin()
      sendJson(res, 200, {
        started: true,
        mode,
        loginId: result.loginId,
        authUrl: result.authUrl,
      })
    } catch (error) {
      const message = publicText(extractErrorText(error), 2000) || 'Codex request failed'
      // A malformed request (body, mode) is the caller's error, not a failed login.
      if (Number.isInteger(error?.httpStatus) && error.httpStatus >= 400 && error.httpStatus < 500) {
        sendJson(res, error.httpStatus, { started: false, code: error.code || 'INVALID_REQUEST', message })
        return
      }
      emitAuthLifecycle('failed', { error: message })
      const status = Number.isInteger(error?.httpStatus) && error.httpStatus >= 500 && error.httpStatus <= 599 ? error.httpStatus : 500
      sendJson(res, status, {
        started: false,
        ...(typeof error?.code === 'string' && error.code ? { code: error.code } : {}),
        message,
      })
    }
    return
  }

  // 'Check again' for the Claude row (e.g. after `claude auth login` in a
  // terminal): one static check, coalesced, then the public row.
  if (req.method === 'POST' && route === '/engines/claude/refresh') {
    try {
      await claudeEngineStatus.refresh({ force: true })
      sendJson(res, 200, { engine: publicEngines().find(row => row.id === 'claude') ?? null })
    } catch (error) {
      sendJson(res, 500, { code: 'CLAUDE_REFRESH_FAILED', error: publicText(extractErrorText(error), 300) || 'Claude refresh failed' })
    }
    return
  }

  // D-S1 login button: the line a Terminal card runs (`claude auth login
  // --claudeai|--console`). The CLI keeps the credential; EG-Desk never sees it.
  if (req.method === 'GET' && route === '/engines/claude/login-command') {
    try {
      sendJson(res, 200, claudeLoginTerminalCommand(url.searchParams.get('method') ?? undefined))
    } catch (error) {
      sendJson(res, clampHttpErrorStatus(error?.httpStatus, 400), { code: error?.code || 'CLAUDE_LOGIN_METHOD_INVALID', error: publicText(extractErrorText(error), 300) || 'CLAUDE_LOGIN_METHOD_INVALID' })
    }
    return
  }

  // D-S4: an Anthropic API key in EG-Desk's environment stops Claude starts
  // until the user confirms running on the subscription without it. Names
  // only, never values; the confirmation lasts for this helper run.
  if (route === '/engines/claude/api-key-env' && (req.method === 'GET' || req.method === 'POST')) {
    try {
      if (req.method === 'POST') {
        const body = await readJsonBody(req, { maxBytes: 1024 })
        if (typeof body.confirm !== 'boolean') throw chatError('INVALID_CONFIRMATION', 'confirm must be true or false', 400)
        claudeEngine.confirmApiKeyEnv(body.confirm)
      }
      sendJson(res, 200, { ...claudeEngine.apiKeyEnv(), engine: publicEngines().find(row => row.id === 'claude') ?? null })
    } catch (error) {
      sendJson(res, clampHttpErrorStatus(error?.httpStatus, 400), { code: error?.code || 'INVALID_REQUEST', error: publicText(extractErrorText(error), 300) || 'INVALID_REQUEST' })
    }
    return
  }

  if (antigravityBridge && await antigravityBridge.handleHttp(req, res, route)) return

  if (req.method === 'POST' && route === '/auth/cancel') {
    try {
      if (!authState.authSessionId) {
        sendJson(res, 200, { status: 'notFound' })
        return
      }
      const result = await appServerRequest('account/login/cancel', { loginId: authState.authSessionId })
      resetLoginState()
      updateAuthState({ statusText: 'Login cancelled' })
      sendJson(res, 200, result)
    } catch (error) {
      const status = Number.isInteger(error?.httpStatus) && error.httpStatus >= 400 && error.httpStatus <= 599 ? error.httpStatus : 500
      sendJson(res, status, { ...(typeof error?.code === 'string' && error.code ? { code: error.code } : {}), error: publicText(extractErrorText(error), 2000) || 'Codex request failed' })
    }
    return
  }

  if (req.method === 'POST' && route === '/auth/signout') {
    try {
      await appServerRequest('account/logout', undefined)
      chat.reset()
      resetLoginState()
      await refreshAccountState()
      sendJson(res, 200, authSnapshot())
    } catch (error) {
      const status = Number.isInteger(error?.httpStatus) && error.httpStatus >= 400 && error.httpStatus <= 599 ? error.httpStatus : 500
      sendJson(res, status, { ...(typeof error?.code === 'string' && error.code ? { code: error.code } : {}), error: publicText(extractErrorText(error), 2000) || 'Codex request failed' })
    }
    return
  }

  if (await handleComputerControlHttp(req, res, url)) return
  if (await handleDecisionHttp(req, res, url)) return
  if (handleDecisionRelayHttp && await handleDecisionRelayHttp(req, res, url)) return
  if (await handleBoardPresentationHttp(req, res, url)) return
  if (await handleWorkPlacementHttp(req, res, url)) return
  if (await handleHudRoutingHttp(req, res, url)) return
  if (await handleRoomAccountHttp(req, res, url)) return
  if (await handleUserGuidanceHttp(req, res, url)) return
  if (await handlePresenceMirrorHttp(req, res, url)) return
  if (await recordingTimeline?.handleHttp?.(req, res, url)) return
  if (await screenRecording.handle(req, res, url)) return
  if (await trackpadThreeFinger.handle(req, res, url)) return // 임시 이름 (lane WHEEL3F): 404 while the flag is off
  if (await procedureHttp.handle(req, res, url)) return
  if (await handleRunRequesterReadHttp(req, res, url)) return
  if (await handleRunRequesterHttp(req, res, url)) return
  if (await handleEngineProfilesHttp(req, res, url)) return
  if (await handleProfileHttp(req, res, url)) return
  syncPlaceGraphAfter(req, res) // round l (L103): a Board write's place nodes follow once the response is done (flag-gated, no effect otherwise)
  if (await handleDeskHttp(req, res, url)) return
  if (await handleBoardAgentAskHttp(req, res, url)) return
  if (await handlePortableHttp(req, res, url)) return
  if (await handleContextHttp(req, res, url)) return
  if (await handleAgentReminderHttp?.(req, res, url)) return
  if (await handleChatPictureHttp(req, res, url)) return
  if (await handleChatHttp(req, res, url)) return

  // ── Terminal endpoints ──
  if (await handleTerminalHttp(req, res, url)) return

  // ── CU-01/02 host activity and control lease (local, works signed out) ──
  if (await handleHostControlHttp(req, res, url)) return
  if (Object.hasOwn(BUILTIN_ROUTE_METHODS, route)) {
    if (!res.destroyed && !res.writableEnded && !res.headersSent) res.setHeader('Allow', BUILTIN_ROUTE_METHODS[route])
    sendJson(res, 405, { code: 'METHOD_NOT_ALLOWED', error: 'Method not allowed' })
    return
  }
  sendJson(res, 404, { error: 'Not found' })
}

bridgeServer.headersTimeout = 10_000
bridgeServer.requestTimeout = 30_000
bridgeServer.keepAliveTimeout = 5_000
bridgeServer.maxHeadersCount = 64
bridgeServer.on('upgrade', (_req, socket) => {
  try { socket.destroy() } catch {}
})

bridgeServer.prependListener('request', (_req, res) => { openRequests++; res.once('close', () => { openRequests-- }) })
bridgeServer.on('error', (error) => {
  if (error?.code === 'EADDRINUSE') {
    // 이미 다른 브리지가 떠 있음 — 자동 기동(런처)과의 이중 실행은 정상 시나리오
    console.error(`[egdesk-codex-bridge] port ${BRIDGE_PORT} already in use — another bridge is running. Exiting.`)
    if (gracefulExitOn()) { void shutdownWithExitCode(0); return } // 임시 이름 (EXITFIX): flag on only; off = the process.exit below, as before
    process.exit(0)
  }
  console.error('[egdesk-codex-bridge] server error:', error)
  if (gracefulExitOn()) { void shutdownWithExitCode(1); return } // 임시 이름 (EXITFIX): flag on only
  process.exit(1)
})

bridgeServer.listen(BRIDGE_PORT, '127.0.0.1', () => {
  managedWorker?.watch(bridgeServer, shutdown, { windows: () => clients.size, work: countRunningWork,
    closeWindows: () => { for (const client of [...clients]) client.close('shutdown', true) } })
  console.log(`[egdesk-codex-bridge] listening on http://127.0.0.1:${BRIDGE_PORT}`)
  console.log(`[egdesk-codex-bridge] Node.js ${nodeRuntime.version}; requires ${nodeRuntime.minimumVersion}+, integration baseline ${nodeRuntime.integrationBaseline}; node:sqlite available`)
  broadcast({
    type: 'bridge.ready',
    v: BRIDGE_PROTOCOL_VERSION,
    provider: PROVIDER_ID,
    ts: Date.now(),
  })
  if (process.env.EGDESK_PERF_FAST_BRIDGE_BOOT === 'on') void startDeferredBridgeBuild(bridgeBuild) // EGDESK_PERF_FAST_BRIDGE_BOOT (default off)
  if (!managedWorker) startEngines()
})
// The bridge T3 starts opens the engines only once an EG-Desk window is on it.
let enginesStarted = false
function startEngines() {
  if (enginesStarted) return
  enginesStarted = true
  void connectToAppServer()
  void claudeEngineStatus.refresh()
  void antigravityBridge?.refresh()
  void agentReminders?.start()
}

let shuttingDown = false
// Round 20261215 EXITFIX (임시 이름: EGDESK_GRACEFUL_EXIT, gracefulExitOn, shutdownWithExitCode, closeOwnedHandlesForExit,
// finishGracefulShutdown, armGracefulExitWatchdog, GRACEFUL_EXIT_WATCHDOG_MS, GRACEFUL_RECORDING_DRAIN_MS; default off, only 'on' turns it on).
// On: shutdown() also closes the handles only the 'exit' handler closed before (resident app-server, profile servers, rpc,
// socket, terminal watch), waits (capped) for a recording finish still writing its sidecar, then sets process.exitCode and lets
// the event loop empty (no process.exit() on the normal path; Node 24.22.1 can deadlock inside process.exit). An unref'd
// watchdog calls process.exit only if something still holds the loop after GRACEFUL_EXIT_WATCHDOG_MS, and logs what it was.
// Off: every step and the final process.exit(0) are the same as before.
const gracefulExitOn = () => process.env.EGDESK_GRACEFUL_EXIT === 'on'
const GRACEFUL_EXIT_WATCHDOG_MS = 3000
const GRACEFUL_RECORDING_DRAIN_MS = 2000
let shutdownExitCode = 0
function shutdownWithExitCode(code) {
  shutdownExitCode = code
  return shutdown()
}
function closeOwnedHandlesForExit() {
  try { workflow?.files.close() } catch {}
  try { codexProfileServers.killAll() } catch {}
  try { rpc?.close() } catch {}
  try { appServerSocket?.close() } catch {}
  try { appServerProcess?.kill() } catch {}
  try { terminalRegistry.requestStopAll() } catch {}
  try { terminalStateWatch.close() } catch {}
  try { bridgeServer.closeAllConnections?.() } catch {}
}
function finishGracefulShutdown() {
  closeOwnedHandlesForExit()
  process.exitCode = shutdownExitCode
  armGracefulExitWatchdog()
}
function armGracefulExitWatchdog() {
  const timer = setTimeout(() => {
    let active = []
    try { active = process.getActiveResourcesInfo() } catch {}
    try { writeSync(2, `[egdesk-codex-bridge] graceful exit: event loop still busy after ${GRACEFUL_EXIT_WATCHDOG_MS}ms; active=${JSON.stringify(active)}\n`) } catch {}
    process.exit(process.exitCode ?? 0)
  }, GRACEFUL_EXIT_WATCHDOG_MS)
  timer.unref?.()
}
async function shutdown() {
  if (shuttingDown) return
  shuttingDown = true
  if (process.env.EGDESK_PERF_ASYNC_STARTUP_PROBE === 'on') cancelActiveNativeProbe({ syncCleanup: true }) // EGDESK_PERF_ASYNC_STARTUP_PROBE (default off)
  if (typeof loginPollTimer !== 'undefined' && loginPollTimer) { clearInterval(loginPollTimer); loginPollTimer = null }
  if (typeof reconnectTimer !== 'undefined' && reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null }
  try { await screenRecording.closing() } catch {} // a running recording is told to stop and finish its file; round 20261215 P6S-a: awaited (capped) so the 'stopped' event and the sidecar end go out before the connections close
  if (gracefulExitOn()) { try { await screenRecording.drain?.({ capMs: GRACEFUL_RECORDING_DRAIN_MS }) } catch {} } // 임시 이름 (EXITFIX, R8B L1): a finish closing() stopped waiting for
  try { await recordingTimeline?.closing?.() } catch {}
  try { await trackpadThreeFinger.closing() } catch {} // 임시 이름 (lane WHEEL3F)
  boardAgentAsk.close()
  try { terminalRegistry.requestStopAll() } catch {}
  acceptingFileRoots = false
  pendingFileRoots.clear()
  try { detachContextServices() }
  catch { console.error('[egdesk-codex-bridge] context services did not detach cleanly') }
  try { handleDeskToolsHttp.dispose?.() } catch {}
  if (typeof clients !== 'undefined') for (const client of [...clients]) { try { client.close('shutdown', true) } catch {} }
  bridgeServer.close()
  localCapacity.close()
  systemResourceMonitor.close()
  try { decisionTransport.close() } catch {} // release parked and warm Decisions sockets
  try { await workflow?.close() }
  catch { console.error('[egdesk-codex-bridge] workflow runtime did not close cleanly') }
  // Keep the wiki subscribed until the workflow owner has fenced and drained its bus.
  try { agentWikiRuntime?.close?.() }
  catch { console.error('[egdesk-codex-bridge] agent wiki runtime did not close cleanly') }
  try { await codexEngine.dispose() }
  catch { console.error('[egdesk-codex-bridge] Owned Codex conversations did not close cleanly') }
  try { await claudeEngine.dispose() }
  catch { console.error('[egdesk-codex-bridge] Claude conversations did not close cleanly') }
  if (typeof antigravityBridge !== 'undefined' && antigravityBridge) {
    try { await antigravityBridge.dispose() }
    catch { console.error('[egdesk-codex-bridge] Antigravity conversations did not close cleanly') }
  }
  try { await localFiles.close() }
  catch { console.error('[egdesk-codex-bridge] managed file store did not close cleanly') }
  try { memoryEvidenceStore?.close() } catch {}
  try { chatStore?.close() }
  catch { console.error('[egdesk-codex-bridge] local chat store did not close cleanly') }
  try { profileStore?.close() }
  catch { console.error('[egdesk-codex-bridge] local profile store did not close cleanly') }
  try { deskStore?.close() }
  catch { console.error('[egdesk-codex-bridge] local Desk store did not close cleanly') }
  try { ontologyStore?.close() }
  catch { console.error('[egdesk-codex-bridge] ontology store did not close cleanly') }
  if (gracefulExitOn()) return finishGracefulShutdown() // 임시 이름 (EXITFIX): flag on only; off = the process.exit(0) below, as before
  process.exit(0)
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
process.on('exit', () => {
  if (process.env.EGDESK_PERF_ASYNC_STARTUP_PROBE === 'on') cancelActiveNativeProbe({ syncCleanup: true }) // EGDESK_PERF_ASYNC_STARTUP_PROBE (default off)
  try { trackpadThreeFinger.stop() } catch {} // 임시 이름 (lane WHEEL3F): the helper also exits on its own when its stdin closes
  acceptingFileRoots = false
  pendingFileRoots.clear()
  try { agentWikiRuntime?.close?.() } catch {}
  try { detachContextServices() } catch {}
  localCapacity.close()
  systemResourceMonitor.close()
  workflow?.files.close()
  codexProfileServers.killAll()
  rpc?.close()
  try { appServerSocket?.close(); } catch {}
  try { appServerProcess?.kill(); } catch {}
  terminalRegistry.requestStopAll()
  terminalStateWatch.close() // also closes the run watch it wraps
})
