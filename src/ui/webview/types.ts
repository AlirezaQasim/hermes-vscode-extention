export type TabId = 'chat' | 'sessions' | 'skills' | 'plugins' | 'connectors' | 'mcp' | 'models' | 'settings';

export interface PlanTaskItem {
    id: string;
    label: string;
    status: 'pending' | 'running' | 'done' | 'error' | 'interrupted';
}

export interface McpServerInfo {
    name: string;
    transport: 'stdio' | 'http' | 'sse' | 'unknown';
    command?: string | undefined;
    args?: string[] | undefined;
    url?: string | undefined;
    enabled: boolean;
}

export interface PermissionCardData {
    requestId: string;
    title: string;
    targetPath?: string | undefined;
    command?: string | undefined;
    diffText?: string | undefined;
    decision?: 'pending' | 'approved' | 'session' | 'denied' | 'cancelled' | undefined;
}

export interface AttachmentItem {
    id: string;
    name: string;
    type: 'image' | 'file';
    mimeType?: string;
    size?: number;
    data?: string;
    content?: string;
    path?: string;
}

export interface ProjectFolderItem {
    name: string;
    path: string;
    isRoot?: boolean;
}

export interface ToolCallItem {
    id: string;
    name: string;
    title?: string;
    kind?: string;
    status: 'running' | 'done' | 'error' | 'interrupted';
    args?: any;
    arguments?: any;
    result?: any;
    error?: string;
    isSkill?: boolean;
    skillName?: string;
}

export interface ChatMessage {
    id: string;
    role: 'user' | 'assistant' | 'system' | 'tool';
    content: string;
    timestamp: string | Date;
    thinking?: string;
    toolCalls?: ToolCallItem[];
    attachments?: AttachmentItem[];
    isSkillLearning?: boolean;
    learnedSkill?: any;
    displayKind?: string;
    errorMessage?: string;
    errorCode?: string;
    permission?: PermissionCardData;
}

export interface HermesSession {
    id: string;
    title?: string;
    model?: string;
    cwd?: string;
    messageCount: number;
    source?: string;
    createdAt?: number;
    updatedAt?: number;
    lastActive?: number;
    archived?: boolean;
    endedAt?: number | null;
    endReason?: string;
    handoffState?: string;
    handoffPlatform?: string;
    handoffError?: string;
    latestAdmissionStatus?: string;
    errorToolCount?: number;
    interruptedToolCount?: number;
}

export interface MessagingPlatformInfo {
    id: string;
    label: string;
    source: 'bundled' | 'installed';
    installed: boolean;
    configured: boolean;
    hasHomeChannel: boolean;
    hasAllowlist: boolean;
    requiresEnvKeys: string[];
    homeEnvKey: string;
}

export interface RemoteControlSettings {
    handoffEnabled: boolean;
    defaultPlatform: string;
    mirrorEnabled: boolean;
    mirrorPlatform: string;
    mirrorToolProgress: boolean;
    mirrorApprovals: boolean;
    mirrorTurnSummary: boolean;
    mirrorIncludeDetails: boolean;
}

export interface RemoteControlState {
    settings: RemoteControlSettings;
    platforms: MessagingPlatformInfo[];
    approvalsMode: string;
    approvers: string[];
    approversIsWildcard: boolean;
    mirrorPluginEnabled: boolean;
    loading: boolean;
    error?: string | null;
}

export interface SkillInfo {
    name: string;
    description: string;
    category: string;
    path: string;
    dirPath: string;
    isLearned?: boolean;
    isCustom?: boolean;
    isRevoked?: boolean;
}

export interface PluginInfo {
    name: string;
    description?: string | undefined;
    version?: string | undefined;
    tier?: string | undefined;
    category?: string | undefined;
    repo?: string | undefined;
    docsUrl?: string | undefined;
    source?: string | undefined;
    installs?: number | undefined;
    weeklyInstalls?: number | undefined;
    updatedAt?: string | undefined;
    installed: boolean;
    enabled?: boolean | undefined;
    updateAvailable?: boolean | undefined;
    revision?: string | undefined;
    latestRevision?: string | undefined;
    path?: string | undefined;
}

export interface MarketplaceSkillItem {
    name: string;
    identifier: string;
    description: string;
    source?: string | undefined;
    trustLevel?: string | undefined;
    category?: string | undefined;
    installs?: number | undefined;
    weeklyInstalls?: number | undefined;
    updatedAt?: string | undefined;
    repoUrl?: string | undefined;
    detailUrl?: string | undefined;
}

export interface ConnectorAccountInfo {
    app: string;
    name: string;
    status: string;
    retired?: boolean | undefined;
}

export interface ConnectorInfo {
    name: string;
    connected: boolean;
    enabledForAgent: boolean;
    accounts: ConnectorAccountInfo[];
}

export interface NotificationItem {
    id: string;
    message: string;
    level: 'info' | 'success' | 'warning' | 'error';
    timestamp: number;
}

export interface SystemStatusInfo {
    hermesVersion?: string;
    configFormat?: string;
    hermesHome: string;
    acpAvailable: boolean;
    chromiumAvailable: boolean;
    cuaDriverVersion?: string;
    nodeVersion?: string;
    anydocReady?: boolean;
    nemoRelayReady?: boolean;
    pluginsCount: number;
}

export interface ModelItem {
    id: string;
    name: string;
    tag: string;
    reasoning?: boolean | undefined;
    reasoningEfforts?: string[] | undefined;
    reasoningMandatory?: boolean | undefined;
    contextLimit?: number | undefined;
}

export interface ModelProviderInfo {
    id: string;
    name: string;
    envVar: string;
    hasKey: boolean;
    keyStatus?: 'valid' | 'invalid' | 'missing' | 'oauth' | 'local' | 'unverified' | 'offline' | undefined;
    keyDetail?: string | undefined;
    keyMasked: string;
    baseUrl: string;
    docUrl: string;
    usageCount?: number | undefined;
    apiCallCount?: number | undefined;
    rank?: number | undefined;
    isTopPriority?: boolean | undefined;
    quota?: Record<string, any> | undefined;
    models: ModelItem[];
}

export interface ModelConfigData {
    current: {
        provider: string;
        model: string;
        baseUrl: string;
        reasoningEffort?: string | undefined;
    };
    providers: ModelProviderInfo[];
    quota?: Record<string, any> | undefined;
    todayRequests?: number | undefined;
    syncTimestamp?: number | undefined;
    topLimit?: number | undefined;
    totalProviders?: number | undefined;
}

export interface QuotaWindowItem {
    label: string;
    usedPercent: number;
    remainingPercent: number;
    resetsAt?: string | null;
    detail?: string;
}

export interface TokenUsageMetrics {
    prompt: number;
    completion: number;
    total: number;
    contextUsed?: number;
    contextRemaining?: number;
    maxContext: number;
    percentUsed: number;
    ceilingSource?: string;
    sessionInputTokens?: number;
    sessionOutputTokens?: number;
    sessionTotalTokens?: number;
    cachedTokens?: number;
    reasoningTokens?: number;
    apiCallCount?: number;
    todayRequests?: number;
    quotaProvider?: string;
    requestsUsed?: number | null;
    requestsLimit?: number | null;
    requestsRemaining?: number | null;
    creditsTotal?: number | null;
    creditsUsage?: number | null;
    creditsRemaining?: number | null;
    usageDaily?: number | null;
    usageWeekly?: number | null;
    isFreeTier?: boolean | null;
    quotaWindows?: QuotaWindowItem[];
    quotaPlan?: string;
    modelName?: string;
    providerName?: string;
}

export interface CatalogSyncState {
    syncing: boolean;
    stage: string;
    stageKey?: string | undefined;
    blocking?: boolean | undefined;
    error?: string | undefined;
    lastSyncedAt?: number | undefined;
    source?: 'first_activation' | 'startup' | 'manual' | 'background' | undefined;
}

export interface ExtensionConfig {
    autoApprove: boolean;
    autoSyncOnStartup?: boolean;
    language?: 'fa' | 'en';
    cwd: string;
    version?: string;
}

export interface GoalArchitectureSettings {
    injectEnvContext: boolean;
    requireVerification: boolean;
    proposeBeforeOutOfScope: boolean;
    injectAgentsMdSummary: boolean;
    circuitBreakerEnabled: boolean;
    circuitBreakerFailures: number;
    circuitBreakerMinutes: number;
}

export interface HermesGuardrailConfig {
    compressionEnabled: boolean;
    compressionThreshold: number;
    warningsEnabled: boolean;
    hardStopEnabled: boolean;
    hardStopExactFailure: number;
    hardStopSameToolFailure: number;
    memoryCharLimit: number;
    userCharLimit: number;
}

export interface MemoryFileEntry {
    kind: 'memory' | 'user' | 'agents';
    label: string;
    path: string;
    content: string;
    charCount: number;
    charLimit: number;
    exists: boolean;
}

export interface HostUpdateMessage {
    type: 'update';
    activeTab?: TabId;
    messages?: ChatMessage[];
    connected?: boolean;
    sessionId?: string | null;
    sessionTitle?: string;
    tokenUsage?: TokenUsageMetrics | null;
    catalogSyncState?: CatalogSyncState;
    modelConfig?: ModelConfigData | null;
    sessions?: HermesSession[];
    skills?: SkillInfo[];
    plugins?: PluginInfo[];
    connectors?: ConnectorInfo[];
    mcpServers?: McpServerInfo[];
    planTasks?: PlanTaskItem[];
    systemStatus?: SystemStatusInfo | null;
    goalSettings?: GoalArchitectureSettings;
    guardrailConfig?: HermesGuardrailConfig;
    memoryFiles?: MemoryFileEntry[];
    remoteControl?: RemoteControlState;
    config?: ExtensionConfig;
}

export type WebviewToHostMessage =
    | { type: 'sendPrompt'; text: string; attachments?: AttachmentItem[] | undefined; goalMode?: boolean }
    | { type: 'cancelTurn' }
    | { type: 'newSession' }
    | { type: 'clearChat'; sessionId?: string | undefined }
    | { type: 'compressContext' }
    | { type: 'syncCatalog'; forceRefresh?: boolean; source?: 'manual' | 'startup' | 'background' }
    | { type: 'refreshUsage' }
    | { type: 'refreshSessions' }
    | { type: 'refreshSkills' }
    | { type: 'refreshPlugins'; includeCatalog?: boolean }
    | { type: 'refreshSkillsMarketplace'; forceRefresh?: boolean }
    | { type: 'installMarketplaceSkill'; identifier: string }
    | { type: 'refreshConnectors' }
    | { type: 'connectorAction'; action: 'connect' | 'disconnect' | 'enable' | 'disable'; app: string; alias?: string }
    | { type: 'cancelConnectorConnect' }
    | { type: 'openExternalUrl'; url: string }
    | { type: 'runAuthUpgradeTerminal' }
    | { type: 'refreshSystemStatus' }
    | { type: 'createSkill'; name: string; category: string; description: string; body: string }
    | { type: 'readSkill'; skillPath: string }
    | { type: 'updateSkill'; skillPath: string; description: string; body: string }
    | { type: 'deleteSkill'; skillPath: string }
    | { type: 'pluginAction'; action: 'install' | 'update' | 'enable' | 'disable' | 'remove'; name: string; source?: string }
    | { type: 'openSkillFile'; skillPath: string }
    | { type: 'loadSession'; sessionId: string }
    | { type: 'archiveSession'; sessionId: string; archive: boolean }
    | { type: 'deleteSession'; sessionId: string }
    | { type: 'switchTab'; tab: TabId }
    | { type: 'saveModelConfig'; provider: string; model: string; apiKey?: string; baseUrl?: string; reasoningEffort?: string }
    | { type: 'updateReasoningEffort'; effort: string }
    | { type: 'transcribeVoice'; audioData: string; mimeType: string }
    | { type: 'startVoiceRecording' }
    | { type: 'stopVoiceRecording' }
    | { type: 'refreshData' }
    | { type: 'reconnect' }
    | { type: 'runSetupTerminal' }
    | { type: 'pickAttachment' }
    | { type: 'getProjectFolders' }
    | { type: 'setCwd'; cwd: string }
    | { type: 'updateSetting'; key: string; value: any }
    | { type: 'collectContext'; kind: 'file' | 'selection' | 'problems' | 'git' }
    | { type: 'refreshMcpServers' }
    | { type: 'toggleMcpServer'; name: string; enabled: boolean }
    | { type: 'openConfigFile' }
    | { type: 'permissionDecision'; requestId: string; decision: 'allow_once' | 'allow_session' | 'deny' }
    | { type: 'quickSwapModel'; provider: string; model: string }
    | { type: 'saveGoalSettings'; settings: Partial<GoalArchitectureSettings> }
    | { type: 'saveGuardrailConfig'; patch: Partial<HermesGuardrailConfig> }
    | { type: 'loadMemoryFiles' }
    | { type: 'saveMemoryFile'; kind: 'memory' | 'user' | 'agents'; content: string }
    | { type: 'loadRemoteControl' }
    | { type: 'saveRemoteSettings'; settings: Partial<RemoteControlSettings> }
    | { type: 'saveRemoteApprovers'; approvers: string[] | string }
    | { type: 'handoffSession'; sessionId: string; platform?: string }
    | { type: 'testMirrorAlert'; platform: string };
