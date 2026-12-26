import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import * as crypto from 'crypto';
import { spawn, type ChildProcess } from 'child_process';
import type { Logger } from '../utils/logger';
import {
    ConfigService,
    ConnectorService,
    MarketplaceService,
    PluginService,
    SessionService,
    SkillService,
    type ConnectorInfo,
    type SystemStatusInfo
} from '../services';

interface ChatMessage {
    id: string;
    role: 'user' | 'assistant' | 'system' | 'tool';
    content: string;
    timestamp: Date;
    toolCalls?: any[];
    thinking?: string;
    attachments?: any[];
    displayKind?: string;
    errorMessage?: string;
    errorCode?: string;
}

export class ChatViewProvider implements vscode.WebviewViewProvider {
    public static readonly viewType = 'hermes.chat';
    private view?: vscode.WebviewView;
    private context: vscode.ExtensionContext;
    private logger: Logger;
    private getContext?: (() => any) | undefined;
    private configService: ConfigService;
    private sessionService: SessionService;
    private skillService: SkillService;
    private pluginService: PluginService;
    private marketplaceService: MarketplaceService;
    private connectorService: ConnectorService;
    private messages: ChatMessage[] = [];
    private connected = false;
    private currentSessionId: string | null = null;
    private sessionTitle: string = '';
    private tokenUsage: any = null;
    private quotaInfo: any = null;
    private catalogSyncState: {
        syncing: boolean;
        stage: string;
        stageKey?: string | undefined;
        blocking?: boolean | undefined;
        error?: string | undefined;
        lastSyncedAt?: number | undefined;
        source?: 'first_activation' | 'startup' | 'manual' | 'background' | undefined;
    } = {
        syncing: false,
        stage: '',
        stageKey: '',
        blocking: false
    };
    private syncInFlight: Promise<void> | null = null;
    private pendingAgentMessage: string = '';
    private pendingThinking: string = '';
    private selectedCwd: string | null = null;
    private isStreamingInsideThink: boolean = false;
    private activeTab: 'chat' | 'sessions' | 'skills' | 'plugins' | 'connectors' | 'models' | 'settings' = 'chat';
    private allSessions: any[] = [];
    private allSkills: any[] = [];
    private allPlugins: any[] = [];
    private allConnectors: ConnectorInfo[] = [];
    private systemStatus: SystemStatusInfo | null = null;
    private modelConfig: any = null;
    private agentActivity: {
        state: 'idle' | 'thinking' | 'streaming' | 'tool' | 'writing_skill' | 'syncing';
        label: string;
        detail?: string | undefined;
    } = {
        state: 'idle',
        label: 'Local CLI'
    };
    private activeRecorderProcess: ChildProcess | null = null;
    private activeRecordingOutputFile: string | null = null;
    private recordingTimer: NodeJS.Timeout | null = null;

    constructor(
        context: vscode.ExtensionContext,
        logger: Logger,
        getContext?: (() => any) | undefined,
        configService?: ConfigService,
        sessionService?: SessionService,
        skillService?: SkillService,
        pluginService?: PluginService,
        marketplaceService?: MarketplaceService,
        connectorService?: ConnectorService
    ) {
        this.context = context;
        this.logger = logger;
        this.getContext = getContext;
        this.configService = configService || new ConfigService(logger);
        this.sessionService = sessionService || new SessionService(logger);
        this.skillService = skillService || new SkillService(logger);
        this.pluginService = pluginService || new PluginService(logger);
        this.marketplaceService = marketplaceService || new MarketplaceService(logger);
        this.connectorService = connectorService || new ConnectorService(logger);

        // Hot-reload event when .env or config.yaml is edited in Notepad / terminal
        this.configService.on('configChanged', ({ modelConfig }) => {
            this.modelConfig = modelConfig;
            this.refresh();
        });

        // Auto non-blocking background sync when Hermes core or model caches update in-terminal (no VS Code restart needed)
        this.configService.on('hermesUpdated', () => {
            this.syncLiveCatalog(true, 'sync.stage.catalog', { blocking: false, source: 'background' }).catch(() => {});
        });

        // Bidirectional disk sync for shared Skills and Plugins directories (CLI / GUI <-> VS Code)
        this.skillService.startWatcher();
        this.skillService.on('skillsChanged', () => {
            this.skillService.getSkills().then((skills) => {
                this.allSkills = skills || [];
                this.refresh();
            }).catch(() => {});
        });

        this.pluginService.startWatcher();
        this.pluginService.on('pluginsChanged', () => {
            Promise.all([
                this.pluginService.getPlugins(false).catch(() => ({ plugins: [] })),
                this.pluginService.getSystemStatus().catch(() => null)
            ]).then(([res, sys]) => {
                this.allPlugins = res.plugins || [];
                if (sys) this.systemStatus = sys;
                this.refresh();
            }).catch(() => {});
        });
    }

    resolveWebviewView(webviewView: vscode.WebviewView): void {
        this.view = webviewView;
        webviewView.webview.options = {
            enableScripts: true,
            localResourceRoots: [this.context.extensionUri]
        };
        webviewView.webview.html = this.getHtml();

        webviewView.webview.onDidReceiveMessage(async (message) => {
            await this.handleMessage(message);
        });

        webviewView.onDidChangeVisibility(() => {
            if (webviewView.visible) {
                this.loadDashboardData().then(() => this.refresh());
            }
        });

        // First-ever activation shows blocking setup modal; subsequent launches sync non-blockingly in the dynamic capsule
        this.loadDashboardData()
            .then(() => this.refresh())
            .then(() => {
                const firstDone = this.context.globalState.get<boolean>('hermes.initialActivationSyncDone', false);
                if (!firstDone) {
                    return this.syncLiveCatalog(true, 'sync.stage.startup', {
                        blocking: true,
                        source: 'first_activation'
                    }).finally(() => {
                        this.context.globalState.update('hermes.initialActivationSyncDone', true);
                    });
                }
                const autoSync = vscode.workspace.getConfiguration('hermes').get<boolean>('autoSyncOnStartup', true);
                if (autoSync) {
                    return this.syncLiveCatalog(true, 'sync.stage.startup', {
                        blocking: false,
                        source: 'startup'
                    });
                }
                return undefined;
            });
    }

    private emitCatalogSyncState(
        syncing: boolean,
        stageKey: string,
        options?: {
            blocking?: boolean | undefined;
            source?: 'first_activation' | 'startup' | 'manual' | 'background' | undefined;
            error?: string | undefined;
        }
    ): void {
        this.catalogSyncState = {
            syncing,
            stage: '',
            stageKey,
            blocking: syncing ? Boolean(options?.blocking) : false,
            source: options?.source,
            error: options?.error,
            lastSyncedAt: syncing ? this.catalogSyncState.lastSyncedAt : Date.now()
        };
        if (this.view?.webview) {
            this.view.webview.postMessage({
                type: 'catalogSyncState',
                catalogSyncState: this.catalogSyncState
            });
        }
    }

    public async syncLiveCatalog(
        forceRefresh: boolean = true,
        stageKey: string = 'sync.stage.catalog',
        options?: {
            blocking?: boolean | undefined;
            source?: 'first_activation' | 'startup' | 'manual' | 'background' | undefined;
        }
    ): Promise<void> {
        if (this.syncInFlight) {
            return this.syncInFlight;
        }
        const effectiveStageKey = stageKey || 'sync.stage.catalog';
        const effectiveBlocking = Boolean(options?.blocking);
        const effectiveSource = options?.source || (effectiveBlocking ? 'first_activation' : 'background');

        const runSync = async (): Promise<void> => {
            this.emitCatalogSyncState(true, effectiveStageKey, {
                blocking: effectiveBlocking,
                source: effectiveSource
            });
            let syncError: string | undefined;
            try {
                const ctx = this.getContext ? this.getContext() : (global as any).hermesExtensionContext;
                const acpModels = ctx?.client ? await ctx.client.getAvailableModels(this.currentSessionId || undefined).catch(() => []) : [];
                const timeoutPromise = new Promise<null>((resolve) => setTimeout(() => resolve(null), 26000));
                const [synced, sysStatus, pluginsRes] = await Promise.all([
                    Promise.race([
                        this.configService.syncCatalogWithHermes(this.sessionService, acpModels, forceRefresh),
                        timeoutPromise
                    ]),
                    this.pluginService.getSystemStatus().catch(() => null),
                    this.pluginService.getPlugins(false).catch(() => null)
                ]);
                if (synced) {
                    this.modelConfig = synced;
                    if (synced.quota) {
                        this.quotaInfo = synced.quota;
                    }
                } else if (!this.modelConfig) {
                    this.modelConfig = await this.configService.getModelConfig();
                }
                if (sysStatus) this.systemStatus = sysStatus;
                if (pluginsRes?.plugins) this.allPlugins = pluginsRes.plugins;
                await this.hydrateSessionTokenUsage();
            } catch (error: any) {
                syncError = error?.message || String(error);
                this.logger.warn('Live catalog sync error:', error);
                if (!this.modelConfig) {
                    this.modelConfig = await this.configService.getModelConfig().catch(() => null);
                }
            } finally {
                this.emitCatalogSyncState(false, syncError ? 'sync.stage.error' : 'sync.stage.done', {
                    blocking: false,
                    source: effectiveSource,
                    error: syncError
                });
                this.refresh();
            }
        };

        const tracked = runSync().finally(() => {
            if (this.syncInFlight === tracked) {
                this.syncInFlight = null;
            }
        });
        this.syncInFlight = tracked;
        return tracked;
    }

    setConnected(connected: boolean): void {
        this.connected = connected;
        if (!connected) {
            this.agentActivity = { state: 'idle', label: 'Disconnected', detail: '' };
        } else {
            this.agentActivity = { state: 'idle', label: 'Local CLI', detail: '' };
        }
        this.refresh();
    }

    setConnecting(): void {
        this.agentActivity = { state: 'tool', label: 'Connecting...', detail: 'Hermes ACP' };
        this.refresh();
    }

    setSession(sessionId: string, sessionTitle?: string): void {
        this.currentSessionId = sessionId;
        this.sessionTitle = sessionTitle || '';
        this.messages = [];
        this.pendingAgentMessage = '';
        this.pendingThinking = '';
        this.agentActivity = { state: 'idle', label: this.connected ? 'Local CLI' : 'Disconnected', detail: '' };
        this.hydrateSessionTokenUsage().then(() => this.refresh());
    }

    setActiveTab(tab: 'chat' | 'sessions' | 'skills' | 'plugins' | 'connectors' | 'models' | 'settings'): void {
        this.activeTab = tab;
        this.refresh();
    }

    loadMessages(sessionId: string, messages: any[], sessionTitle?: string): void {
        this.currentSessionId = sessionId;
        this.sessionTitle = sessionTitle || '';
        this.messages = messages.map(msg => {
            let content = msg.content || '';
            let thinking = msg.thinking || '';
            if (msg.role === 'assistant' && !thinking && typeof content === 'string' && content.includes('<think>')) {
                const parsed = this.extractThinkingAndContent(content);
                thinking = parsed.thinking || '';
                content = parsed.content;
            }
            return {
                id: msg.id || `msg-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
                role: (msg.role || 'assistant') as any,
                content,
                timestamp: msg.timestamp ? new Date(msg.timestamp) : new Date(),
                toolCalls: msg.toolCalls,
                thinking,
                attachments: msg.attachments,
                displayKind: msg.displayKind,
                errorMessage: msg.errorMessage,
                errorCode: msg.errorCode
            };
        });
        this.pendingAgentMessage = '';
        this.pendingThinking = '';
        this.isStreamingInsideThink = false;
        this.agentActivity = { state: 'idle', label: this.connected ? 'Local CLI' : 'Disconnected', detail: '' };
        this.activeTab = 'chat';
        this.hydrateSessionTokenUsage().then(() => {
            this.refresh();
            if (this.view?.webview) {
                this.view.webview.postMessage({
                    type: 'turnComplete',
                    agentActivity: this.agentActivity
                });
            }
        });
    }

    resetAgentActivity(): void {
        this.pendingAgentMessage = '';
        this.pendingThinking = '';
        this.isStreamingInsideThink = false;
        this.agentActivity = { state: 'idle', label: this.connected ? 'Local CLI' : 'Disconnected', detail: '' };
        this.refresh();
        if (this.view?.webview) {
            this.view.webview.postMessage({
                type: 'turnComplete',
                agentActivity: this.agentActivity
            });
        }
    }

    addMessage(message: any): void {
        const chatMessage: ChatMessage = {
            id: message.id || `msg-${Date.now()}`,
            role: message.role || 'assistant',
            content: message.content || '',
            timestamp: new Date(),
            toolCalls: message.toolCalls,
            thinking: message.thinking,
            attachments: message.attachments,
            displayKind: message.displayKind
        };
        this.messages.push(chatMessage);
        this.refresh();
    }

    addAgentChunk(content: string): void {
        if (!content) return;

        let remaining = content;
        while (remaining.length > 0) {
            if (!this.isStreamingInsideThink) {
                const thinkStartIdx = remaining.indexOf('<think>');
                if (thinkStartIdx !== -1) {
                    const before = remaining.slice(0, thinkStartIdx);
                    if (before) {
                        this.appendAgentMessageContent(before);
                    }
                    this.isStreamingInsideThink = true;
                    remaining = remaining.slice(thinkStartIdx + 7);
                } else {
                    this.appendAgentMessageContent(remaining);
                    remaining = '';
                }
            } else {
                const thinkEndIdx = remaining.indexOf('</think>');
                if (thinkEndIdx !== -1) {
                    const thinkText = remaining.slice(0, thinkEndIdx);
                    if (thinkText) {
                        this.addThoughtChunk(thinkText);
                    }
                    this.isStreamingInsideThink = false;
                    remaining = remaining.slice(thinkEndIdx + 8);
                } else {
                    this.addThoughtChunk(remaining);
                    remaining = '';
                }
            }
        }
    }

    private appendAgentMessageContent(content: string): void {
        this.pendingAgentMessage += content;
        this.agentActivity = { state: 'streaming', label: 'Responding...', detail: '' };

        let lastMsg = this.messages[this.messages.length - 1];
        if (!lastMsg || lastMsg.role !== 'assistant') {
            lastMsg = {
                id: `msg-${Date.now()}`,
                role: 'assistant',
                content: this.pendingAgentMessage,
                timestamp: new Date()
            };
            this.messages.push(lastMsg);
        } else {
            lastMsg.content = this.pendingAgentMessage;
        }

        if (this.view?.webview) {
            this.view.webview.postMessage({
                type: 'streamChunk',
                chunkType: 'content',
                text: content,
                content: this.pendingAgentMessage,
                agentActivity: this.agentActivity
            });
        }
    }

    addUserChunk(content: string): void {
        this.addMessage({ role: 'user', content });
    }

    addThinkingChunk(content: string): void {
        this.addThoughtChunk(content);
    }

    addThoughtChunk(content: string): void {
        this.pendingThinking += content;
        this.agentActivity = { state: 'thinking', label: 'Thinking...', detail: '' };

        let lastMsg = this.messages[this.messages.length - 1];
        if (!lastMsg || lastMsg.role !== 'assistant') {
            lastMsg = {
                id: `msg-${Date.now()}`,
                role: 'assistant',
                content: '',
                thinking: this.pendingThinking,
                timestamp: new Date()
            };
            this.messages.push(lastMsg);
        } else {
            lastMsg.thinking = this.pendingThinking;
        }

        if (this.view?.webview) {
            this.view.webview.postMessage({
                type: 'streamChunk',
                chunkType: 'thought',
                text: content,
                thinking: this.pendingThinking,
                agentActivity: this.agentActivity
            });
        }
    }

    private detectSkillTool(toolCall: any): { isSkill: boolean; skillName?: string } {
        if (!toolCall) return { isSkill: false };
        const name = (toolCall.name || '').toLowerCase();
        const args = toolCall.args || {};
        const pathStr = String(args.path || args.file_path || args.target || '').toLowerCase();

        if (name.includes('skill') || pathStr.includes('skills') || pathStr.includes('skill.md')) {
            let skillName: string | undefined = args.name || args.skill_name;
            if (!skillName && pathStr) {
                const parts = pathStr.replace(/\\/g, '/').split('/');
                const sIdx = parts.findIndex((p: string) => p.includes('skill'));
                const nextPart = sIdx !== -1 ? parts[sIdx + 1] : undefined;
                if (nextPart && !nextPart.endsWith('.md')) {
                    skillName = nextPart;
                } else if (parts.length > 1) {
                    const candidate = parts[parts.length - 2];
                    skillName = candidate && candidate !== 'skills' ? candidate : parts[parts.length - 1];
                }
            }
            return { isSkill: true, skillName: skillName || 'new-skill' };
        }
        return { isSkill: false };
    }

    addToolCall(toolCall: any): void {
        const id = toolCall.id || toolCall.toolCallId || toolCall.tool_call_id || `tc-${Date.now()}`;
        const rawName = toolCall.name || toolCall.title?.split(':')[0]?.trim() || toolCall.kind || 'tool';
        const rawArgs = toolCall.args || toolCall.rawInput || toolCall.arguments || (toolCall.locations ? { locations: toolCall.locations } : {});
        const skillCheck = this.detectSkillTool({ name: rawName, args: rawArgs });

        if (skillCheck.isSkill) {
            this.agentActivity = {
                state: 'writing_skill',
                label: `Writing Skill: ${skillCheck.skillName || 'Skill'}`,
                detail: skillCheck.skillName || ''
            };
        } else {
            this.agentActivity = {
                state: 'tool',
                label: `Tool: ${rawName}`,
                detail: rawName
            };
        }

        let lastMsg = this.messages[this.messages.length - 1];
        if (!lastMsg || lastMsg.role !== 'assistant') {
            lastMsg = {
                id: `msg-${Date.now()}`,
                role: 'assistant',
                content: '',
                timestamp: new Date()
            };
            this.messages.push(lastMsg);
        }

        lastMsg.toolCalls = lastMsg.toolCalls || [];
        const existingIdx = lastMsg.toolCalls.findIndex((t: any) => t.id === id);
        const tcItem = {
            id,
            name: rawName,
            args: rawArgs,
            kind: toolCall.kind,
            status: 'running',
            title: toolCall.title,
            isSkill: skillCheck.isSkill,
            skillName: skillCheck.skillName
        };

        if (existingIdx !== -1) {
            lastMsg.toolCalls[existingIdx] = { ...lastMsg.toolCalls[existingIdx], ...tcItem };
        } else {
            lastMsg.toolCalls.push(tcItem);
        }

        if (this.view?.webview) {
            this.view.webview.postMessage({
                type: 'toolCall',
                toolCall: tcItem,
                agentActivity: this.agentActivity
            });
        }
    }

    updateToolCall(update: any): void {
        const updateId = update.id || update.toolCallId || update.tool_call_id;
        let isSkillUpdate = false;
        const lastMsg = this.messages[this.messages.length - 1];
        const status = update.status === 'completed' ? 'done' : (update.status || 'done');
        const result = update.result || update.rawOutput || (update.content ? this.extractResultText(update.content) : undefined);

        if (lastMsg && lastMsg.toolCalls) {
            const toolCall = lastMsg.toolCalls.find(t => t.id === updateId);
            if (toolCall) {
                toolCall.status = status;
                toolCall.result = result;
                toolCall.error = update.error;
                if (toolCall.isSkill && (toolCall.status === 'done')) {
                    isSkillUpdate = true;
                }
            }
        }

        // If a skill was learned, reload SSD skills list so count updates immediately
        if (isSkillUpdate) {
            this.loadDashboardData().then(() => this.refresh());
        }

        const hasRunningTools = lastMsg?.toolCalls?.some((t: any) => t.status === 'running');
        if (!hasRunningTools) {
            if (this.pendingAgentMessage) {
                this.agentActivity = { state: 'streaming', label: 'Responding...', detail: '' };
            } else {
                this.agentActivity = { state: 'thinking', label: 'Thinking...', detail: '' };
            }
        }

        if (this.view?.webview) {
            this.view.webview.postMessage({
                type: 'toolCallUpdate',
                update: {
                    id: updateId,
                    status,
                    result,
                    error: update.error
                },
                agentActivity: this.agentActivity
            });
        }
    }

    private extractResultText(content: any): string {
        if (!content) return '';
        if (typeof content === 'string') return content;
        if (content.text) return content.text;
        if (Array.isArray(content)) {
            return content.map(item => {
                if (typeof item === 'string') return item;
                if (item.text) return item.text;
                if (item.content) return this.extractResultText(item.content);
                return '';
            }).join('\n');
        }
        if (typeof content === 'object') {
            if (content.content) return this.extractResultText(content.content);
            try { return JSON.stringify(content, null, 2); } catch { return ''; }
        }
        return String(content);
    }

    private extractThinkingAndContent(rawText: string): { thinking?: string; content: string } {
        if (!rawText) return { content: '' };
        const thinkRegex = /<think>([\s\S]*?)(?:<\/think>|$)/i;
        const match = rawText.match(thinkRegex);
        if (match && match[1]) {
            const thinking = match[1].trim();
            const content = rawText.replace(thinkRegex, '').trim();
            return { thinking, content };
        }
        return { content: rawText };
    }

    addPlan(content: any): void {
        this.addMessage({
            role: 'system',
            content: `**Plan:**\n${typeof content === 'string' ? content : JSON.stringify(content, null, 2)}`
        });
    }

    updateCommands(_commands: any[]): void {
        this.refresh();
    }

    private buildTokenUsageSnapshot(usage?: any, dbUsage?: any): any {
        const activeModel = this.modelConfig?.current?.model || dbUsage?.model || '';
        const activeProvider = this.modelConfig?.current?.provider || dbUsage?.provider || '';
        const ceiling = this.configService.resolveModelContextWithSource(
            activeModel,
            activeProvider,
            usage?.maxContextTokens || usage?.size
        );
        const maxContext = ceiling.limit || 128000;
        const prompt = usage?.promptTokens ?? usage?.prompt ?? dbUsage?.inputTokens ?? 0;
        const completion = usage?.completionTokens ?? usage?.completion ?? dbUsage?.outputTokens ?? 0;
        const total = usage?.totalTokens ?? usage?.total ?? (prompt + completion);
        const contextUsed = total;
        const contextRemaining = Math.max(0, maxContext - contextUsed);
        const percentUsed = maxContext > 0 ? Math.min(100, Math.round((contextUsed / maxContext) * 1000) / 10) : 0;

        const q = this.quotaInfo || this.modelConfig?.quota || {};
        const todayRequests = Math.max(
            Number(dbUsage?.todayRequests ?? 0),
            Number(q?.todayRequests ?? this.modelConfig?.todayRequests ?? 0)
        );

        return {
            prompt,
            completion,
            total,
            contextUsed,
            contextRemaining,
            maxContext,
            percentUsed,
            ceilingSource: ceiling.source,
            cachedTokens: usage?.cachedTokens ?? dbUsage?.cacheReadTokens ?? 0,
            reasoningTokens: usage?.reasoningTokens ?? dbUsage?.reasoningTokens ?? 0,
            apiCallCount: Number(dbUsage?.apiCallCount ?? this.tokenUsage?.apiCallCount ?? 0),
            todayRequests,
            quotaProvider: q?.provider || activeProvider,
            requestsUsed: q?.requestsUsed ?? null,
            requestsLimit: q?.requestsLimit ?? null,
            requestsRemaining: q?.requestsRemaining ?? null,
            creditsTotal: q?.creditsTotal ?? null,
            creditsUsage: q?.creditsUsage ?? null,
            creditsRemaining: q?.creditsRemaining ?? null,
            usageDaily: q?.usageDaily ?? null,
            usageWeekly: q?.usageWeekly ?? null,
            isFreeTier: q?.isFreeTier ?? null,
            quotaWindows: Array.isArray(q?.windows) ? q.windows : [],
            quotaPlan: q?.plan || '',
            modelName: activeModel,
            providerName: activeProvider
        };
    }

    public async hydrateSessionTokenUsage(liveUsageOverride?: any): Promise<void> {
        try {
            const dbUsage = await this.sessionService.getSessionUsage(this.currentSessionId || undefined).catch(() => ({}));
            this.tokenUsage = this.buildTokenUsageSnapshot(liveUsageOverride, dbUsage);
        } catch (err) {
            this.logger.warn('Failed to hydrate session token usage:', err);
            if (!this.tokenUsage) {
                this.tokenUsage = this.buildTokenUsageSnapshot(liveUsageOverride, {});
            }
        }
    }

    updateTokenUsage(usage: any): void {
        this.tokenUsage = this.buildTokenUsageSnapshot(usage, undefined);
        const ctx = this.getContext ? this.getContext() : (global as any).hermesExtensionContext;
        ctx?.statusBar?.updateTokenUsage({
            promptTokens: this.tokenUsage.prompt,
            completionTokens: this.tokenUsage.completion,
            totalTokens: this.tokenUsage.total,
            maxContextTokens: this.tokenUsage.maxContext,
            percentUsed: this.tokenUsage.percentUsed
        });
        this.refresh();
        // Also refresh persisted DB call counters asynchronously
        this.sessionService.getSessionUsage(this.currentSessionId || undefined)
            .then((dbUsage) => {
                if (dbUsage && this.tokenUsage) {
                    this.tokenUsage = this.buildTokenUsageSnapshot(usage, dbUsage);
                    this.refresh();
                }
            })
            .catch(() => {});
    }

    private updateLastMessage(content: string): void {
        const lastMsg = this.messages[this.messages.length - 1];
        if (lastMsg && lastMsg.role === 'assistant') {
            lastMsg.content = content;
        } else {
            this.messages.push({
                id: `msg-${Date.now()}`,
                role: 'assistant',
                content,
                timestamp: new Date()
            });
        }
        this.refresh();
    }

    async loadDashboardData(): Promise<void> {
        try {
            const syncedCache = this.configService.getLastSyncedCatalog();
            const [sessions, skills, modelConfig, pluginsRes, systemStatus] = await Promise.all([
                this.sessionService.getSessions(50),
                this.skillService.getSkills(),
                syncedCache ? Promise.resolve(syncedCache) : this.configService.getModelConfig(),
                this.pluginService.getPlugins(false).catch(() => ({ plugins: [] })),
                this.pluginService.getSystemStatus().catch(() => null)
            ]);
            this.allSessions = sessions || [];
            this.allSkills = skills || [];
            this.allPlugins = pluginsRes.plugins || [];
            if (systemStatus) {
                this.systemStatus = systemStatus;
            }
            this.modelConfig = modelConfig;
            if (modelConfig?.quota) {
                this.quotaInfo = modelConfig.quota;
            }
            await this.hydrateSessionTokenUsage();
        } catch (error) {
            this.logger.error('Failed to load dashboard data', error);
        }
    }

    private isPathInsideSkillsDir(targetPath: string): boolean {
        try {
            const root = path.resolve(this.skillService.getSkillsDir());
            const resolved = path.resolve(targetPath);
            const normRoot = process.platform === 'win32' ? root.toLowerCase() : root;
            const normTarget = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
            return normTarget === normRoot || normTarget.startsWith(normRoot + path.sep);
        } catch {
            return false;
        }
    }

    private async handleMessage(message: any): Promise<void> {
        if (!message || typeof message.type !== 'string') return;
        const allowedTabs = new Set(['chat', 'sessions', 'skills', 'plugins', 'connectors', 'models', 'settings']);

        switch (message.type) {
            case 'sendPrompt':
                if (typeof message.text === 'string' || Array.isArray(message.attachments)) {
                    await this.sendPrompt(typeof message.text === 'string' ? message.text : '', message.attachments);
                }
                break;
            case 'pickAttachment':
                await this.handlePickAttachment();
                break;
            case 'getProjectFolders':
                await this.handleGetProjectFolders();
                break;
            case 'setCwd':
                if (typeof message.cwd === 'string' && message.cwd.trim()) {
                    await this.switchCwd(message.cwd);
                }
                break;
            case 'cancelTurn':
                await this.cancelTurn();
                break;
            case 'newSession':
                await this.createNewSession();
                break;
            case 'switchTab':
                this.activeTab = allowedTabs.has(message.tab) ? message.tab : 'chat';
                if (this.activeTab === 'connectors') {
                    this.refreshConnectorsAsync();
                } else if (this.activeTab !== 'chat') {
                    await this.loadDashboardData();
                }
                this.refresh();
                break;
            case 'loadSession':
                if (typeof message.sessionId === 'string' && message.sessionId.trim()) {
                    await vscode.commands.executeCommand('hermes.loadSession', message.sessionId);
                }
                break;
            case 'archiveSession':
                if (typeof message.sessionId === 'string' && message.sessionId.trim()) {
                    const shouldArchive = message.archive !== undefined ? Boolean(message.archive) : true;
                    const success = await this.sessionService.archiveSession(message.sessionId, shouldArchive);
                    if (success) {
                        vscode.window.showInformationMessage(`Updated archive status for session ${message.sessionId.slice(0, 8)}.`);
                        this.allSessions = await this.sessionService.getSessions(50);
                        this.refresh();
                    } else {
                        vscode.window.showErrorMessage('Failed to update session archive status.');
                    }
                }
                break;
            case 'deleteSession':
                if (typeof message.sessionId === 'string' && message.sessionId.trim()) {
                    const success = await this.sessionService.deleteSession(message.sessionId);
                    if (success) {
                        vscode.window.showInformationMessage(`Session ${message.sessionId.slice(0, 8)} permanently deleted.`);
                        if (this.currentSessionId === message.sessionId) {
                            this.currentSessionId = null;
                            this.messages = [];
                            try {
                                await this.createNewSession();
                            } catch {}
                        }
                        const ctx = this.getContext ? this.getContext() : (global as any).hermesExtensionContext;
                        await ctx?.sessionsProvider?.loadSessions();
                        this.allSessions = await this.sessionService.getSessions(50);
                        this.refresh();
                    } else {
                        vscode.window.showErrorMessage('Failed to delete session.');
                    }
                }
                break;
            case 'openSkillFile':
                if (typeof message.skillPath === 'string' && this.isPathInsideSkillsDir(message.skillPath)) {
                    await vscode.commands.executeCommand('hermes.openSkillFile', message.skillPath);
                }
                break;
            case 'readSkill':
                if (typeof message.skillPath === 'string' && this.isPathInsideSkillsDir(message.skillPath)) {
                    try {
                        const content = await this.skillService.readSkillContent(message.skillPath);
                        this.view?.webview.postMessage({
                            type: 'skillContentLoaded',
                            skillPath: message.skillPath,
                            description: content.description,
                            body: content.body
                        });
                    } catch (err: any) {
                        this.view?.webview.postMessage({
                            type: 'skillOperationResult',
                            success: false,
                            error: err?.message || 'Failed to read skill file'
                        });
                    }
                }
                break;
            case 'createSkill':
                if (typeof message.name === 'string' && typeof message.body === 'string') {
                    try {
                        await this.skillService.createSkill(
                            message.name,
                            typeof message.category === 'string' ? message.category : 'custom',
                            typeof message.description === 'string' ? message.description : '',
                            message.body
                        );
                        this.allSkills = await this.skillService.getSkills();
                        this.view?.webview.postMessage({ type: 'skillOperationResult', success: true, action: 'create' });
                        this.refresh();
                    } catch (err: any) {
                        this.view?.webview.postMessage({ type: 'skillOperationResult', success: false, action: 'create', error: err?.message || String(err) });
                    }
                }
                break;
            case 'updateSkill':
                if (typeof message.skillPath === 'string' && typeof message.body === 'string') {
                    try {
                        await this.skillService.updateSkill(
                            message.skillPath,
                            typeof message.description === 'string' ? message.description : '',
                            message.body
                        );
                        this.allSkills = await this.skillService.getSkills();
                        this.view?.webview.postMessage({ type: 'skillOperationResult', success: true, action: 'update' });
                        this.refresh();
                    } catch (err: any) {
                        this.view?.webview.postMessage({ type: 'skillOperationResult', success: false, action: 'update', error: err?.message || String(err) });
                    }
                }
                break;
            case 'deleteSkill':
                if (typeof message.skillPath === 'string') {
                    try {
                        await this.skillService.deleteSkill(message.skillPath);
                        this.allSkills = await this.skillService.getSkills();
                        this.view?.webview.postMessage({ type: 'skillOperationResult', success: true, action: 'delete' });
                        this.refresh();
                    } catch (err: any) {
                        this.view?.webview.postMessage({ type: 'skillOperationResult', success: false, action: 'delete', error: err?.message || String(err) });
                    }
                }
                break;
            case 'injectSkill':
                if (typeof message.skillName === 'string' && message.skillName.trim()) {
                    await vscode.commands.executeCommand('hermes.injectSkill', message.skillName);
                    this.activeTab = 'chat';
                    this.refresh();
                }
                break;
            case 'getModelConfig':
                if (message.forceRefresh) {
                    await this.syncLiveCatalog(true, 'sync.stage.catalog', { blocking: false, source: 'manual' });
                } else {
                    const cached = this.configService.getLastSyncedCatalog();
                    this.modelConfig = cached || await this.configService.getModelConfig();
                    this.refresh();
                }
                break;
            case 'syncCatalog':
                await this.syncLiveCatalog(
                    message.forceRefresh !== false,
                    'sync.stage.catalog',
                    {
                        blocking: false,
                        source: message.source === 'startup' || message.source === 'background' ? message.source : 'manual'
                    }
                );
                break;
            case 'refreshSessions':
                this.allSessions = await this.sessionService.getSessions(50);
                this.refresh();
                break;
            case 'refreshSkills':
                this.allSkills = await this.skillService.getSkills();
                this.refresh();
                break;
            case 'refreshPlugins': {
                const includeCatalog = Boolean(message.includeCatalog);
                const res = await this.pluginService.getPlugins(includeCatalog);
                this.allPlugins = res.plugins;
                this.view?.webview.postMessage({
                    type: 'pluginsList',
                    plugins: res.plugins,
                    fromCache: Boolean(res.fromCache),
                    catalogError: res.catalogError
                });
                this.refresh();
                break;
            }
            case 'refreshSkillsMarketplace': {
                const res = await this.marketplaceService.getSkillsMarketplace(Boolean(message.forceRefresh));
                this.view?.webview.postMessage({
                    type: 'skillsMarketplaceList',
                    skills: res.skills,
                    fromCache: res.fromCache,
                    error: res.error
                });
                break;
            }
            case 'installMarketplaceSkill': {
                if (typeof message.identifier === 'string' && message.identifier.trim()) {
                    const ctx = this.getContext ? this.getContext() : (global as any).hermesExtensionContext;
                    const acpCmd = ctx?.config?.get('acpCommand', 'hermes');
                    const result = await this.marketplaceService.installMarketplaceSkill(message.identifier, acpCmd);
                    this.allSkills = await this.skillService.getSkills();
                    this.view?.webview.postMessage({
                        type: 'skillMarketplaceInstallResult',
                        identifier: message.identifier,
                        success: result.success,
                        output: result.output
                    });
                    this.refresh();
                }
                break;
            }
            case 'refreshConnectors':
                await this.refreshConnectorsAsync();
                break;
            case 'connectorAction': {
                const ctx = this.getContext ? this.getContext() : (global as any).hermesExtensionContext;
                const acpCmd = ctx?.config?.get('acpCommand', 'hermes');
                if (typeof message.app !== 'string' || !message.app.trim()) break;
                const app = message.app.trim().toLowerCase();
                if (message.action === 'connect') {
                    const started = this.connectorService.startConnectFlow(app, {
                        alias: typeof message.alias === 'string' ? message.alias : undefined,
                        configuredCommand: acpCmd,
                        onAuthUrl: (url) => {
                            this.view?.webview.postMessage({ type: 'connectorConnectUrl', app, url });
                            vscode.env.openExternal(vscode.Uri.parse(url));
                        },
                        onComplete: async (result) => {
                            await this.refreshConnectorsAsync();
                            this.view?.webview.postMessage({
                                type: 'connectorActionResult',
                                action: 'connect',
                                app: result.app,
                                success: result.success,
                                output: result.output
                            });
                        }
                    });
                    if (!started.started) {
                        this.view?.webview.postMessage({
                            type: 'connectorActionResult',
                            action: 'connect',
                            app,
                            success: false,
                            output: started.error || 'Could not start connect flow'
                        });
                    }
                } else if (message.action === 'disconnect') {
                    const result = await this.connectorService.disconnectAccount(
                        app,
                        typeof message.alias === 'string' ? message.alias : undefined,
                        acpCmd
                    );
                    await this.refreshConnectorsAsync();
                    this.view?.webview.postMessage({
                        type: 'connectorActionResult',
                        action: 'disconnect',
                        app,
                        success: result.success,
                        output: result.output
                    });
                } else if (message.action === 'enable' || message.action === 'disable') {
                    const result = await this.connectorService.setConnectorEnabled(app, message.action === 'enable', acpCmd);
                    await this.refreshConnectorsAsync();
                    this.view?.webview.postMessage({
                        type: 'connectorActionResult',
                        action: message.action,
                        app,
                        success: result.success,
                        output: result.output
                    });
                }
                break;
            }
            case 'cancelConnectorConnect':
                this.connectorService.cancelConnectFlow();
                this.view?.webview.postMessage({ type: 'connectorActionResult', action: 'cancel', app: '', success: true, output: '' });
                break;
            case 'openExternalUrl':
                if (typeof message.url === 'string') {
                    try {
                        const parsed = new URL(message.url);
                        if (parsed.protocol === 'https:') {
                            await vscode.env.openExternal(vscode.Uri.parse(parsed.toString()));
                        }
                    } catch {
                        // ignore invalid URL
                    }
                }
                break;
            case 'runAuthUpgradeTerminal': {
                const term = vscode.window.createTerminal({ name: 'Hermes Auth Upgrade' });
                term.show();
                term.sendText('hermes auth upgrade');
                break;
            }
            case 'refreshSystemStatus':
                this.systemStatus = await this.pluginService.getSystemStatus();
                this.view?.webview.postMessage({
                    type: 'systemStatus',
                    systemStatus: this.systemStatus
                });
                this.refresh();
                break;
            case 'pluginAction': {
                const validActions = new Set(['install', 'update', 'enable', 'disable', 'remove']);
                if (validActions.has(message.action) && typeof message.name === 'string') {
                    const ctx = this.getContext ? this.getContext() : (global as any).hermesExtensionContext;
                    const acpCmd = ctx?.config?.get('acpCommand', 'hermes');
                    const result = await this.pluginService.runPluginAction(message.action, message.name, acpCmd);
                    const updated = await this.pluginService.getPlugins(false);
                    this.allPlugins = updated.plugins;
                    this.systemStatus = await this.pluginService.getSystemStatus().catch(() => this.systemStatus);
                    this.view?.webview.postMessage({
                        type: 'pluginActionResult',
                        name: message.name,
                        action: message.action,
                        success: result.success,
                        output: result.output
                    });
                    this.refresh();
                }
                break;
            }
            case 'refreshUsage':
                await this.hydrateSessionTokenUsage();
                this.refresh();
                break;
            case 'refreshDashboard':
            case 'refreshData':
                await this.loadDashboardData();
                this.refresh();
                break;
            case 'saveModelConfig':
                if (typeof message.provider === 'string' && typeof message.model === 'string') {
                    await this.handleSaveModelConfig(message.provider, message.model, message.apiKey, message.baseUrl, message.reasoningEffort);
                }
                break;
            case 'updateReasoningEffort':
                if (typeof message.effort === 'string' && message.effort.trim()) {
                    await this.handleUpdateReasoningEffort(message.effort);
                }
                break;
            case 'transcribeVoice':
                if (typeof message.audioData === 'string' && message.audioData) {
                    await this.handleTranscribeVoice(message.audioData, message.mimeType);
                }
                break;
            case 'toggleAutoApprove':
                await vscode.commands.executeCommand('hermes.toggleAutoApprove');
                this.refresh();
                break;
            case 'reconnect':
                this.setConnecting();
                await vscode.commands.executeCommand('hermes.connect');
                break;
            case 'runSetup':
            case 'runSetupTerminal':
                await vscode.commands.executeCommand('hermes.runSetup');
                break;
            case 'updateSetting':
                if (message.key === 'autoApprovePermissions' && typeof message.value === 'boolean') {
                    await vscode.workspace.getConfiguration('hermes').update(message.key, message.value, vscode.ConfigurationTarget.Global);
                    const ctx = this.getContext ? this.getContext() : (global as any).hermesExtensionContext;
                    if (ctx) {
                        ctx.permissionHandler?.setAutoApprove(message.value);
                        ctx.statusBar?.setAutoApprove(message.value);
                        if (ctx.client) {
                            ctx.client.setAutoApprove(message.value);
                            const curSession = ctx.client.getCurrentSessionId();
                            if (curSession) {
                                ctx.client.setSessionMode(curSession, message.value ? 'accept_edits' : 'default').catch(() => {});
                            }
                        }
                    }
                    this.refresh();
                } else if (message.key === 'autoSyncOnStartup' && typeof message.value === 'boolean') {
                    await vscode.workspace.getConfiguration('hermes').update(message.key, message.value, vscode.ConfigurationTarget.Global);
                    this.refresh();
                } else if (message.key === 'language' && (message.value === 'fa' || message.value === 'en')) {
                    await vscode.workspace.getConfiguration('hermes').update(message.key, message.value, vscode.ConfigurationTarget.Global);
                    this.refresh();
                }
                break;
            case 'pickSkill':
                vscode.commands.executeCommand('hermes.pickSkill');
                break;
            case 'switchModel':
                this.activeTab = 'models';
                await this.loadDashboardData();
                this.refresh();
                break;
            case 'startVoiceRecording':
                await this.startVoiceRecording();
                break;
            case 'stopVoiceRecording':
                await this.stopVoiceRecording();
                break;
            case 'clearChat':
            case 'clearHistory':
                await this.handleClearChat(message.sessionId);
                break;
            case 'compressContext':
                await this.handleCompressContext();
                break;
        }
    }

    private async handleSaveModelConfig(provider: string, model: string, apiKey?: string, baseUrl?: string, reasoningEffort?: string): Promise<void> {
        try {
            this.logger.info(`Updating model config: provider=${provider}, model=${model}, reasoningEffort=${reasoningEffort}`);
            const success = await this.configService.saveModelConfig(provider, model, apiKey, baseUrl, reasoningEffort);
            if (success) {
                const ctx = this.getContext ? this.getContext() : (global as any).hermesExtensionContext;
                if (ctx?.client && reasoningEffort) {
                    await ctx.client.setReasoningEffort(reasoningEffort, this.currentSessionId || undefined);
                }
                vscode.window.showInformationMessage(`Hermes model updated: ${model} on ${provider} (Reasoning: ${reasoningEffort || 'high'})`);
                // Create a fresh new session using the new model and run live sync to verify API key + models + quota
                await this.createNewSession();
                this.activeTab = 'chat';
                await this.syncLiveCatalog(true, 'sync.stage.validateKey', { blocking: false, source: 'manual' });
            } else {
                vscode.window.showErrorMessage('Failed to update Hermes model configuration.');
            }
        } catch (error) {
            this.logger.error('Error saving model config', error);
        }
    }

    private async handleUpdateReasoningEffort(effort: string): Promise<void> {
        try {
            this.logger.info(`Updating reasoning effort to: ${effort}`);
            const success = await this.configService.saveReasoningEffort(effort);
            if (success) {
                const ctx = this.getContext ? this.getContext() : (global as any).hermesExtensionContext;
                if (ctx?.client) {
                    await ctx.client.setReasoningEffort(effort, this.currentSessionId || undefined);
                }
                if (this.modelConfig?.current) {
                    this.modelConfig.current.reasoningEffort = effort;
                }
                await this.syncLiveCatalog(false, 'sync.stage.catalog', { blocking: false, source: 'background' });
                vscode.window.showInformationMessage(`Hermes reasoning effort set to "${effort}".`);
            }
        } catch (error) {
            this.logger.error('Failed to update reasoning effort', error);
        }
    }

    private async handleClearChat(sessionIdFromMsg?: string): Promise<void> {
        this.logger.info('Clearing conversation message history and active turn state...');
        const sid = sessionIdFromMsg || this.currentSessionId;
        this.messages = [];
        this.pendingAgentMessage = '';
        this.pendingThinking = '';
        this.isStreamingInsideThink = false;
        this.agentActivity = { state: 'idle', label: this.connected ? 'Local CLI' : 'Disconnected', detail: '' };

        try {
            await this.cancelTurn();
        } catch {}

        const ctx = this.getContext ? this.getContext() : (global as any).hermesExtensionContext;
        if (sid) {
            if (ctx?.client && this.connected) {
                try {
                    await ctx.client.resetSession(sid);
                } catch (resetErr) {
                    this.logger.warn(`ACP /reset warning for session ${sid}:`, resetErr);
                }
            }
            try {
                this.logger.info(`Purging message history for session ${sid} from DB (session stays in Sessions list)...`);
                await this.sessionService.clearSessionMessages(sid);
                const target = this.allSessions.find(s => s.id === sid);
                if (target) {
                    target.messageCount = 0;
                }
            } catch (err) {
                this.logger.warn(`Failed to clear messages for session ${sid} from DB:`, err);
            }
            this.currentSessionId = sid;
        } else {
            await this.createNewSession();
        }

        this.tokenUsage = this.buildTokenUsageSnapshot(
            { promptTokens: 0, completionTokens: 0, totalTokens: 0, cachedTokens: 0, reasoningTokens: 0 },
            { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, reasoningTokens: 0, apiCallCount: 0 }
        );
        await ctx?.sessionsProvider?.loadSessions();
        await this.loadDashboardData();
        this.refresh();

        if (this.view?.webview) {
            this.view.webview.postMessage({
                type: 'chatCleared',
                sessionId: this.currentSessionId
            });
        }
    }

    private async handleCompressContext(): Promise<void> {
        if (!this.currentSessionId) {
            vscode.window.showWarningMessage('Select or start a conversation first.');
            return;
        }
        const ctx = this.getContext ? this.getContext() : (global as any).hermesExtensionContext;
        if (!ctx?.client) {
            vscode.window.showErrorMessage('Hermes ACP client is not connected.');
            return;
        }

        try {
            this.logger.info(`Invoking context compression for session: ${this.currentSessionId}`);
            vscode.window.showInformationMessage('Compacting context window with Hermes...');
            await ctx.client.compressContext(this.currentSessionId);
            const refreshedMsgs = await this.sessionService.getSessionMessages(this.currentSessionId);
            this.loadMessages(this.currentSessionId, refreshedMsgs, this.sessionTitle);
            await this.loadDashboardData();
            this.refresh();
            if (this.view?.webview) {
                this.view.webview.postMessage({
                    type: 'contextCompressed',
                    success: true,
                    sessionId: this.currentSessionId
                });
            }
            vscode.window.showInformationMessage('Context window compacted successfully.');
        } catch (error: any) {
            this.logger.error('Failed to compress context:', error);
            if (this.view?.webview) {
                this.view.webview.postMessage({
                    type: 'contextCompressed',
                    success: false,
                    error: error?.message || String(error)
                });
            }
            vscode.window.showErrorMessage(`Failed to compact context: ${error?.message || error}`);
        }
    }

    private async startVoiceRecording(): Promise<void> {
        try {
            if (this.activeRecorderProcess) {
                this.logger.warn('Recording already in progress, stopping previous...');
                await this.stopVoiceRecording();
            }

            const tempDir = os.tmpdir();
            const outputFile = path.join(tempDir, `hermes_voice_${Date.now()}.wav`);
            this.activeRecordingOutputFile = outputFile;

            const scriptPath = path.join(__dirname, 'utils', 'recordAudio.ps1');
            const fallbackScriptPath = path.join(__dirname, '..', 'src', 'utils', 'recordAudio.ps1');
            const finalScriptPath = fs.existsSync(scriptPath) ? scriptPath : fallbackScriptPath;

            this.logger.info(`Starting voice recording via PowerShell script: ${finalScriptPath} -> ${outputFile}`);

            const proc = spawn('powershell.exe', [
                '-NoProfile',
                '-ExecutionPolicy', 'Bypass',
                '-File', finalScriptPath,
                '-OutputFile', outputFile
            ], {
                stdio: ['pipe', 'pipe', 'pipe']
            });

            this.activeRecorderProcess = proc;

            proc.stdout.on('data', (data) => {
                const str = data.toString();
                this.logger.info(`Voice recorder stdout: ${str.trim()}`);
                if (str.includes('HERMES_RECORDING_STARTED')) {
                    if (this.view?.webview) {
                        this.view.webview.postMessage({
                            type: 'voiceRecordingState',
                            state: 'recording'
                        });
                    }
                }
            });

            proc.stderr.on('data', (data) => {
                this.logger.warn(`Voice recorder stderr: ${data.toString()}`);
            });

            proc.on('close', (code) => {
                this.logger.info(`Voice recorder process closed with code ${code}`);
                this.activeRecorderProcess = null;
            });

            // Auto-stop after 90 seconds max safety limit
            if (this.recordingTimer) clearTimeout(this.recordingTimer);
            this.recordingTimer = setTimeout(() => {
                if (this.activeRecorderProcess) {
                    this.logger.info('Voice recording reached max duration (90s), auto-stopping...');
                    this.stopVoiceRecording();
                }
            }, 90000);

        } catch (error: any) {
            this.logger.error('Failed to start voice recording', error);
            if (this.view?.webview) {
                this.view.webview.postMessage({
                    type: 'voiceRecordingState',
                    state: 'error',
                    error: error?.message || 'Failed to start voice recording'
                });
            }
        }
    }

    private async stopVoiceRecording(): Promise<void> {
        if (this.recordingTimer) {
            clearTimeout(this.recordingTimer);
            this.recordingTimer = null;
        }

        const proc = this.activeRecorderProcess;
        const outputFile = this.activeRecordingOutputFile;
        this.activeRecorderProcess = null;

        if (!proc) {
            this.logger.warn('No active recording process to stop.');
            if (this.view?.webview) {
                this.view.webview.postMessage({
                    type: 'voiceRecordingState',
                    state: 'idle'
                });
            }
            return;
        }

        try {
            this.logger.info('Stopping voice recording...');
            if (this.view?.webview) {
                this.view.webview.postMessage({
                    type: 'voiceRecordingState',
                    state: 'processing'
                });
            }

            try {
                if (proc.stdin) {
                    proc.stdin.write('STOP\n');
                    proc.stdin.end();
                }
            } catch (e) {
                this.logger.warn('Error writing STOP to recorder stdin', e);
            }

            await new Promise<void>((resolve) => {
                const timeout = setTimeout(() => {
                    try { proc.kill(); } catch {}
                    resolve();
                }, 3000);
                proc.on('close', () => {
                    clearTimeout(timeout);
                    resolve();
                });
            });

            await new Promise(r => setTimeout(r, 200));

            if (!outputFile || !fs.existsSync(outputFile)) {
                throw new Error('Recorded audio file was not saved or is empty.');
            }

            const stats = fs.statSync(outputFile);
            this.logger.info(`Recorded WAV file size: ${stats.size} bytes`);

            if (stats.size <= 44) {
                throw new Error('No audio captured. Please check system microphone permissions.');
            }

            const audioBuffer = fs.readFileSync(outputFile);
            const base64Data = audioBuffer.toString('base64');
            const isVoiceModel = this.isVoiceCapableModel(this.modelConfig?.current?.model || '');

            if (isVoiceModel) {
                const attachment = {
                    id: `voice-${Date.now()}`,
                    name: `voice-note-${new Date().toLocaleTimeString().replace(/:/g, '-')}.wav`,
                    path: outputFile,
                    type: 'file',
                    mimeType: 'audio/wav',
                    size: stats.size,
                    content: `[Voice Note: ${path.basename(outputFile)}]`
                };
                if (this.view?.webview) {
                    this.view.webview.postMessage({
                        type: 'voiceAttachmentResult',
                        attachment
                    });
                }
                return;
            }

            let transcribedText = '';
            try {
                transcribedText = await this.performSpeechToText(base64Data, 'audio/wav');
            } catch (sttError: any) {
                this.logger.warn(`Speech-to-text failed: ${sttError?.message || sttError}`);
            }

            if (transcribedText) {
                if (this.view?.webview) {
                    this.view.webview.postMessage({
                        type: 'voiceTranscriptionResult',
                        success: true,
                        text: transcribedText
                    });
                }
            } else {
                const attachment = {
                    id: `voice-${Date.now()}`,
                    name: `voice-note-${new Date().toLocaleTimeString().replace(/:/g, '-')}.wav`,
                    path: outputFile,
                    type: 'file',
                    mimeType: 'audio/wav',
                    size: stats.size,
                    content: `[Voice Note (${(stats.size / 1024).toFixed(0)} KB)]`
                };
                if (this.view?.webview) {
                    this.view.webview.postMessage({
                        type: 'voiceAttachmentResult',
                        attachment,
                        warning: 'Auto transcription unavailable; attached recorded audio file to chat.'
                    });
                }
            }
        } catch (err: any) {
            this.logger.error('Error stopping voice recorder', err);
            if (this.view?.webview) {
                this.view.webview.postMessage({
                    type: 'voiceRecordingState',
                    state: 'error',
                    error: err?.message || 'Failed to process recorded audio'
                });
            }
        } finally {
            if (this.view?.webview) {
                this.view.webview.postMessage({
                    type: 'voiceRecordingState',
                    state: 'idle'
                });
            }
        }
    }

    private isVoiceCapableModel(modelName: string): boolean {
        if (!modelName) return false;
        const m = modelName.toLowerCase();
        return m.includes('audio') || m.includes('realtime') || m.includes('voice') || m.includes('omni');
    }

    private async performSpeechToText(audioData: string, mimeType: string): Promise<string> {
        const env = await this.configService.readEnv();
        const googleKey = env['GOOGLE_API_KEY'] || env['GEMINI_API_KEY'] || process.env.GOOGLE_API_KEY || process.env.GEMINI_API_KEY;
        const groqKey = env['GROQ_API_KEY'] || process.env.GROQ_API_KEY;
        const openaiKey = env['OPENAI_API_KEY'] || env['VOICE_TOOLS_OPENAI_KEY'] || process.env.OPENAI_API_KEY;

        const cleanMime = (mimeType && mimeType.split(';')[0]) ? mimeType.split(';')[0]!.trim() : 'audio/wav';

        if (googleKey) {
            try {
                this.logger.info('Transcribing audio via Google Gemini Fast Flash...');
                const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${googleKey}`, {
                    method: 'POST',
                    headers: { 
                        'Content-Type': 'application/json',
                        'x-goog-api-key': googleKey
                    },
                    body: JSON.stringify({
                        contents: [{
                            parts: [
                                {
                                    inline_data: {
                                        mime_type: cleanMime,
                                        data: audioData
                                    }
                                },
                                {
                                    text: 'Transcribe the spoken audio verbatim in the original spoken language. Output ONLY the exact transcribed words.'
                                }
                            ]
                        }],
                        generationConfig: { temperature: 0.1 }
                    })
                });
                if (response.ok) {
                    const resData = await response.json() as any;
                    const text = resData.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
                    if (text) return text;
                }
            } catch (e) {
                this.logger.warn('Google STT attempt error', e);
            }
        }

        if (groqKey) {
            try {
                this.logger.info('Transcribing audio via Groq Whisper...');
                const buffer = Buffer.from(audioData, 'base64');
                const formData = new FormData();
                formData.append('file', new Blob([buffer], { type: 'audio/wav' }), 'audio.wav');
                formData.append('model', 'whisper-large-v3-turbo');
                formData.append('response_format', 'text');

                const response = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
                    method: 'POST',
                    headers: { 'Authorization': `Bearer ${groqKey}` },
                    body: formData
                });
                if (response.ok) {
                    const text = (await response.text()).trim();
                    if (text) return text;
                }
            } catch (e) {
                this.logger.warn('Groq Whisper STT attempt error', e);
            }
        }

        if (openaiKey) {
            try {
                this.logger.info('Transcribing audio via OpenAI Whisper...');
                const buffer = Buffer.from(audioData, 'base64');
                const formData = new FormData();
                formData.append('file', new Blob([buffer], { type: 'audio/wav' }), 'audio.wav');
                formData.append('model', 'whisper-1');
                formData.append('response_format', 'text');

                const response = await fetch('https://api.openai.com/v1/audio/transcriptions', {
                    method: 'POST',
                    headers: { 'Authorization': `Bearer ${openaiKey}` },
                    body: formData
                });
                if (response.ok) {
                    const text = (await response.text()).trim();
                    if (text) return text;
                }
            } catch (e) {
                this.logger.warn('OpenAI Whisper STT attempt error', e);
            }
        }

        return '';
    }

    private async handleTranscribeVoice(audioData: string, mimeType: string): Promise<void> {
        try {
            const transcribedText = await this.performSpeechToText(audioData, mimeType);
            if (transcribedText) {
                if (this.view?.webview) {
                    this.view.webview.postMessage({
                        type: 'voiceTranscriptionResult',
                        success: true,
                        text: transcribedText
                    });
                }
            } else {
                throw new Error('No speech detected or no valid transcription API key configured.');
            }
        } catch (error: any) {
            this.logger.error('Failed to transcribe voice', error);
            if (this.view?.webview) {
                this.view.webview.postMessage({
                    type: 'voiceTranscriptionResult',
                    success: false,
                    error: error?.message || 'Voice transcription failed'
                });
            }
        }
    }
    private async handlePickAttachment(): Promise<void> {
        try {
            const uris = await vscode.window.showOpenDialog({
                canSelectMany: true,
                openLabel: 'Attach to chat',
                filters: {
                    'All Supported Files': ['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'txt', 'md', 'json', 'yaml', 'yml', 'py', 'ts', 'js', 'html', 'css', 'pdf', 'log'],
                    'Images': ['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg'],
                    'Code & Documents': ['txt', 'md', 'json', 'yaml', 'yml', 'py', 'ts', 'js', 'html', 'css', 'pdf', 'log']
                }
            });

            if (uris && uris.length > 0) {
                const attachments = await Promise.all(uris.map(async (u) => {
                    const stat = await vscode.workspace.fs.stat(u);
                    const ext = path.extname(u.fsPath).toLowerCase();
                    const isImage = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg'].includes(ext);
                    const rawData = await vscode.workspace.fs.readFile(u);
                    if (isImage) {
                        const base64 = Buffer.from(rawData).toString('base64');
                        const mimeType = ext === '.svg' ? 'image/svg+xml' : ext === '.webp' ? 'image/webp' : ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : 'image/png';
                        return {
                            id: `att-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                            name: path.basename(u.fsPath),
                            path: u.fsPath,
                            size: stat.size,
                            type: 'image',
                            mimeType,
                            data: base64
                        };
                    } else {
                        const textContent = Buffer.from(rawData).toString('utf8');
                        return {
                            id: `att-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                            name: path.basename(u.fsPath),
                            path: u.fsPath,
                            size: stat.size,
                            type: 'file',
                            content: textContent
                        };
                    }
                }));

                if (this.view?.webview) {
                    this.view.webview.postMessage({
                        type: 'attachmentsSelected',
                        attachments
                    });
                }
            }
        } catch (error) {
            this.logger.error('Failed to pick attachment', error);
        }
    }

    private async handleGetProjectFolders(): Promise<void> {
        const folders = await this.listProjectDirectories();
        if (this.view?.webview) {
            this.view.webview.postMessage({
                type: 'projectFolders',
                folders,
                currentCwd: this.getCurrentCwd()
            });
        }
    }

    private getCurrentCwd(): string {
        const ctx = this.getContext ? this.getContext() : (global as any).hermesExtensionContext;
        return this.selectedCwd || ctx?.config?.get('cwd', vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || process.cwd()) || '';
    }

    private async switchCwd(newCwd: string): Promise<void> {
        this.selectedCwd = newCwd;
        const dirName = path.basename(newCwd) || newCwd;
        vscode.window.showInformationMessage(`Active working directory changed to ${dirName}.`);
        
        // Add a clean notice to the chat timeline without wiping history or opening a new chat
        this.addMessage({
            role: 'system',
            content: `📁 **Working directory changed to \`${dirName}\`.** (Subsequent commands and tools run here.)`
        });

        // Do NOT send any prompt to the model here (a directory change is a local editor context change, not an LLM prompt)
        this.agentActivity = { state: 'idle', label: this.connected ? 'Local CLI' : 'Disconnected', detail: '' };
        this.refresh();
        if (this.view?.webview) {
            this.view.webview.postMessage({
                type: 'turnComplete',
                agentActivity: this.agentActivity
            });
        }
        await this.handleGetProjectFolders();
    }

    private async listProjectDirectories(): Promise<Array<{ name: string; path: string; isRoot: boolean }>> {
        const list: Array<{ name: string; path: string; isRoot: boolean }> = [];
        const workspaceFolders = vscode.workspace.workspaceFolders;
        if (!workspaceFolders || workspaceFolders.length === 0) return list;

        for (const wf of workspaceFolders) {
            list.push({
                name: `[Root] ${wf.name}`,
                path: wf.uri.fsPath,
                isRoot: true
            });
            try {
                const entries = await vscode.workspace.fs.readDirectory(wf.uri);
                for (const [name, type] of entries) {
                    if (type === vscode.FileType.Directory && !name.startsWith('.') && name !== 'node_modules' && name !== 'dist' && name !== 'venv' && name !== '__pycache__') {
                        list.push({
                            name: `${name}/`,
                            path: path.join(wf.uri.fsPath, name),
                            isRoot: false
                        });
                    }
                }
            } catch (err) {
                this.logger.debug('Error listing workspace subdirectories', err);
            }
        }
        return list;
    }

    private async sendPrompt(text: string, attachments?: any[]): Promise<void> {
        if (!text.trim() && (!attachments || attachments.length === 0)) return;

        let promptText = text.trim();
        const voiceAttachment = attachments?.find(a => (a.mimeType && a.mimeType.startsWith('audio/')) || (a.name && a.name.endsWith('.wav')));
        if (!promptText && voiceAttachment) {
            promptText = `[Attached Voice Note: ${voiceAttachment.name}]\nPlease review the attached audio message and respond.`;
        }

        this.addMessage({ role: 'user', content: text.trim() || promptText, attachments });
        this.pendingAgentMessage = '';
        this.pendingThinking = '';
        this.isStreamingInsideThink = false;
        this.agentActivity = { state: 'thinking', label: 'Thinking...', detail: '' };

        // Create initial assistant placeholder for live millisecond token streaming
        const assistantMsg: ChatMessage = {
            id: `msg-${Date.now() + 1}`,
            role: 'assistant',
            content: '',
            thinking: '',
            timestamp: new Date()
        };
        this.messages.push(assistantMsg);
        this.refresh();

        const ctx = this.getContext ? this.getContext() : (global as any).hermesExtensionContext;
        if (ctx?.client) {
            try {
                if (!this.currentSessionId) {
                    const sessionCwd = this.getCurrentCwd();
                    const session = await ctx.client.createSession(sessionCwd);
                    this.currentSessionId = session.sessionId;
                    this.sessionTitle = session.title || session.sessionId.slice(0, 8);
                    ctx.currentSessionId = session.sessionId;
                    ctx.sessionManager?.setCurrentSession(session.sessionId);
                    ctx.statusBar?.setSession(session.sessionId);
                    ctx.sessionsProvider?.refresh();
                }

                // If non-image file attachments exist, augment prompt text cleanly so all models can read them
                let effectivePrompt = promptText;
                if (attachments && attachments.length > 0) {
                    const textAttachments = attachments.filter(a => a.type === 'file' && a.content);
                    if (textAttachments.length > 0) {
                        const fileBlocks = textAttachments.map(a => `\n\n--- [Attached File: ${a.name} (${a.path})] ---\n${a.content}\n--- [End File: ${a.name}] ---`).join('\n');
                        effectivePrompt = `${promptText}\n${fileBlocks}`.trim();
                    }
                }

                if (this.selectedCwd) {
                    effectivePrompt = `[Active Working Directory: ${this.selectedCwd}]\n${effectivePrompt}`;
                }

                await ctx.client.sendPrompt(this.currentSessionId, effectivePrompt, attachments);
            } catch (error: any) {
                this.logger.error('Failed to send prompt', error);
                const errMsg = error?.message || String(error);
                const lastMsg = this.messages[this.messages.length - 1];
                if (lastMsg && lastMsg.role === 'assistant' && !lastMsg.content && !lastMsg.thinking) {
                    lastMsg.displayKind = 'failed_turn';
                    lastMsg.content = `Request failed: ${errMsg}`;
                    lastMsg.errorMessage = errMsg;
                    lastMsg.errorCode = errMsg.includes('429') ? 'rate_limit' : errMsg.includes('401') ? 'auth_error' : 'error';
                } else {
                    this.addMessage({ 
                        role: 'assistant', 
                        content: `Request failed: ${errMsg}`,
                        displayKind: 'failed_turn',
                        errorMessage: errMsg,
                        errorCode: errMsg.includes('429') ? 'rate_limit' : errMsg.includes('401') ? 'auth_error' : 'error'
                    });
                }
            } finally {
                this.agentActivity = { state: 'idle', label: this.connected ? 'Local CLI' : 'Disconnected', detail: '' };
                if (this.currentSessionId && this.sessionService) {
                    try {
                        const dbMessages = await this.sessionService.getSessionMessages(this.currentSessionId);
                        if (dbMessages && dbMessages.length > 0) {
                            this.messages = dbMessages.map((msg: any) => {
                                let content = msg.content || '';
                                let thinking = msg.thinking || '';
                                if (msg.role === 'assistant' && !thinking && typeof content === 'string' && content.includes('<think>')) {
                                    const parsed = this.extractThinkingAndContent(content);
                                    thinking = parsed.thinking || '';
                                    content = parsed.content;
                                }
                                return {
                                    id: msg.id,
                                    role: msg.role,
                                    content,
                                    timestamp: msg.timestamp,
                                    toolCalls: msg.toolCalls,
                                    thinking,
                                    displayKind: msg.displayKind,
                                    errorMessage: msg.errorMessage,
                                    errorCode: msg.errorCode
                                };
                            });
                        }
                    } catch (e) {
                        this.logger.warn('Failed to sync session messages after turn', e);
                    }
                }
                this.refresh();
                if (this.view?.webview) {
                    this.view.webview.postMessage({ 
                        type: 'turnComplete',
                        agentActivity: this.agentActivity 
                    });
                }
            }
        } else {
            this.agentActivity = { state: 'idle', label: 'Disconnected', detail: '' };
            this.addMessage({ role: 'system', content: 'Hermes is not connected. Click "Connect to Hermes" first.' });
            this.refresh();
        }
    }

    private async cancelTurn(): Promise<void> {
        this.agentActivity = { state: 'idle', label: this.connected ? 'Local CLI' : 'Disconnected', detail: '' };
        const ctx = this.getContext ? this.getContext() : (global as any).hermesExtensionContext;
        if (ctx?.client && this.currentSessionId) {
            await ctx.client.cancelTurn(this.currentSessionId);
        }
        this.refresh();
    }

    private async createNewSession(customCwd?: string): Promise<void> {
        const ctx = this.getContext ? this.getContext() : (global as any).hermesExtensionContext;
        if (ctx?.client) {
            const cwd = customCwd || this.getCurrentCwd();
            const session = await ctx.client.createSession(cwd);
            this.setSession(session.sessionId, session.title || session.sessionId.slice(0, 8));
            ctx.currentSessionId = session.sessionId;
            ctx.sessionManager?.setCurrentSession(session.sessionId);
            ctx.statusBar?.setSession(session.sessionId);
            ctx.sessionsProvider?.refresh();
            if (this.modelConfig?.current?.reasoningEffort) {
                ctx.client.setReasoningEffort(this.modelConfig.current.reasoningEffort, session.sessionId).catch(() => {});
            }
            await this.loadDashboardData();
            this.activeTab = 'chat';
            this.refresh();
        } else {
            this.currentSessionId = null;
            this.sessionTitle = '';
            this.messages = [];
            this.pendingAgentMessage = '';
            this.pendingThinking = '';
            this.activeTab = 'chat';
            this.refresh();
        }
    }

    private async refreshConnectorsAsync(): Promise<void> {
        const ctx = this.getContext ? this.getContext() : (global as any).hermesExtensionContext;
        const acpCmd = ctx?.config?.get('acpCommand', 'hermes');
        const res = await this.connectorService.listConnectors(acpCmd);
        this.allConnectors = res.connectors;
        this.view?.webview.postMessage({
            type: 'connectorsList',
            connectors: res.connectors,
            authRequired: res.authRequired,
            error: res.error
        });
        this.refresh();
    }

    refresh(): void {
        if (this.view) {
            const ctx = this.getContext ? this.getContext() : (global as any).hermesExtensionContext;
            const currentCwd = this.getCurrentCwd();
            const wsCfg = vscode.workspace.getConfiguration('hermes');
            const autoApprove = ctx?.config?.get('autoApprovePermissions', false) || false;
            const autoSyncOnStartup = wsCfg.get<boolean>('autoSyncOnStartup', true);
            const cfgLang = wsCfg.get<string>('language', 'en');
            const language: 'fa' | 'en' = cfgLang === 'fa' ? 'fa' : 'en';

            this.view.webview.postMessage({
                type: 'update',
                activeTab: this.activeTab,
                messages: this.messages,
                connected: this.connected,
                sessionId: this.currentSessionId,
                sessionTitle: this.sessionTitle,
                tokenUsage: this.tokenUsage,
                catalogSyncState: this.catalogSyncState,
                modelConfig: this.modelConfig,
                sessions: this.allSessions,
                skills: this.allSkills,
                plugins: this.allPlugins,
                connectors: this.allConnectors,
                systemStatus: this.systemStatus,
                agentActivity: this.agentActivity,
                config: {
                    autoApprove,
                    autoSyncOnStartup,
                    language,
                    cwd: currentCwd,
                    version: this.context.extension?.packageJSON?.version || '1.0.6'
                }
            });
        }
    }

    private getCss(): string {
        try {
            const outPath = path.join(this.context.extensionPath, 'out', 'ui', 'chatView.css');
            if (fs.existsSync(outPath)) {
                return fs.readFileSync(outPath, 'utf8');
            }
            const srcPath = path.join(this.context.extensionPath, 'src', 'ui', 'chatView.css');
            if (fs.existsSync(srcPath)) {
                return fs.readFileSync(srcPath, 'utf8');
            }
        } catch (e) {
            this.logger.error('Failed to read chatView.css', e);
        }
        return '';
    }

    private getJs(): string {
        try {
            const outPath = path.join(this.context.extensionPath, 'out', 'ui', 'chatView.js');
            if (fs.existsSync(outPath)) {
                return fs.readFileSync(outPath, 'utf8');
            }
            const srcPath = path.join(this.context.extensionPath, 'src', 'ui', 'chatView.js');
            if (fs.existsSync(srcPath)) {
                return fs.readFileSync(srcPath, 'utf8');
            }
        } catch (e) {
            this.logger.error('Failed to read chatView.js', e);
        }
        return '';
    }

    private getHtml(): string {
        const nonce = this.getNonce();
        const css = this.getCss();
        const js = this.getJs();
        const cspSource = this.view?.webview.cspSource || '';

        return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}' https://cdn.jsdelivr.net; img-src ${cspSource} data: https:; font-src ${cspSource};">
    <style nonce="${nonce}">${css}</style>
    <script nonce="${nonce}" src="https://cdn.jsdelivr.net/npm/marked/marked.min.js"></script>
    <script nonce="${nonce}" src="https://cdn.jsdelivr.net/npm/highlight.js@11.9.0/lib/highlight.min.js"></script>
    <title>Hermes Agent Dashboard</title>
</head>
<body>
    <div id="app" style="height: 100%; width: 100%; display: flex; flex-direction: column; flex: 1 1 0%; min-height: 0; overflow: hidden;"></div>
    <script nonce="${nonce}">${js}</script>
</body>
</html>`;
    }

    private getNonce(): string {
        return crypto.randomBytes(16).toString('hex');
    }
}
