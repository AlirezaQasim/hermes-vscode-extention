import type { TabId, WebviewToHostMessage } from '../webview/types';

export const ALLOWED_TABS = new Set<TabId>([
    'chat',
    'sessions',
    'skills',
    'plugins',
    'connectors',
    'mcp',
    'models',
    'settings'
]);

const ALLOWED_MSG_TYPES = new Set<WebviewToHostMessage['type']>([
    'sendPrompt',
    'cancelTurn',
    'newSession',
    'clearChat',
    'compressContext',
    'syncCatalog',
    'refreshUsage',
    'refreshSessions',
    'refreshSkills',
    'refreshPlugins',
    'refreshSkillsMarketplace',
    'installMarketplaceSkill',
    'refreshConnectors',
    'connectorAction',
    'cancelConnectorConnect',
    'openExternalUrl',
    'runAuthUpgradeTerminal',
    'refreshSystemStatus',
    'createSkill',
    'readSkill',
    'updateSkill',
    'deleteSkill',
    'pluginAction',
    'openSkillFile',
    'loadSession',
    'archiveSession',
    'deleteSession',
    'switchTab',
    'saveModelConfig',
    'updateReasoningEffort',
    'transcribeVoice',
    'startVoiceRecording',
    'stopVoiceRecording',
    'refreshData',
    'reconnect',
    'runSetupTerminal',
    'pickAttachment',
    'getProjectFolders',
    'setCwd',
    'updateSetting',
    'collectContext',
    'refreshMcpServers',
    'toggleMcpServer',
    'openConfigFile',
    'permissionDecision',
    'quickSwapModel',
    'saveGoalSettings',
    'saveGuardrailConfig',
    'loadMemoryFiles',
    'saveMemoryFile',
    'loadRemoteControl',
    'saveRemoteSettings',
    'saveRemoteApprovers',
    'handoffSession',
    'testMirrorAlert'
]);

/**
 * Runtime type guard validating untrusted messages arriving from the Webview postMessage bridge.
 */
export function isValidWebviewMessage(raw: unknown): raw is WebviewToHostMessage {
    if (!raw || typeof raw !== 'object') return false;
    const rec = raw as Record<string, unknown>;
    if (typeof rec.type !== 'string') return false;
    // Accept legacy aliases from older buttons cleanly
    if (['getModelConfig', 'refreshDashboard', 'toggleAutoApprove', 'runSetup', 'pickSkill', 'switchModel', 'clearHistory'].includes(rec.type)) {
        return true;
    }
    return ALLOWED_MSG_TYPES.has(rec.type as WebviewToHostMessage['type']);
}
