import * as vscode from 'vscode';
import * as path from 'path';
import type { Logger } from '../utils/logger';
import {
    ConfigService,
    ConnectorService,
    ContextService,
    MarketplaceService,
    McpService,
    PluginService,
    SessionService,
    SkillService,
    type ConnectorInfo,
    type McpServerInfo,
    type SystemStatusInfo
} from '../services';
import type { PermissionRequest } from '../handlers/permissionHandler';
import type { PermissionCardData, PlanTaskItem, TabId } from './webview/types';
import { buildWebviewHtml, generateWebviewNonce } from './controllers/webviewHtmlBuilder';
import { ALLOWED_TABS, isValidWebviewMessage } from './controllers/rpcGuard';
import { SyncController } from './controllers/syncController';
import { MarketplaceController } from './controllers/marketplaceController';
import { VoiceController } from './controllers/voiceController';
import { SessionController, extractThinkingAndContent, parsePlanEntries } from './controllers/sessionController';
import { WatcherCoordinator } from './controllers/watcherCoordinator';

interface ChatMessage {
    id: string;
    role: 'user' | 'assistant' | 'system' | 'tool';
    content: string;
    timestamp: Date;
    toolCalls?: any[] | undefined;
    thinking?: string | undefined;
    attachments?: any[] | undefined;
    displayKind?: string | undefined;
    errorMessage?: string | undefined;
    errorCode?: string | undefined;
    permission?: PermissionCardData | undefined;
}

const GOAL_MODE_PREFIX = [
    '[AUTONOMOUS GOAL MODE — Workspace-scoped]',
    'Execute the task below autonomously end-to-end using your available tools (`todo`, `delegate_task`, `terminal`, file tools):',
    '1. Plan: break work into clear checklist items via `todo` / ACP plan.',
    '2. Build: make minimal, clean edits strictly inside the active workspace.',
    '3. Verify/Test: run relevant checks/tests and confirm results.',
    '4. Self-Fix: fix any failures you find and re-verify.',
    '5. Summary: finish with a concise summary of changes and verification results.',
    '---'
].join('\n');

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
    private mcpService: McpService;
    private contextService: ContextService;

    private syncController: SyncController;
    private marketplaceController: MarketplaceController;
    private voiceController: VoiceController;
    private sessionController: SessionController;
    private watcherCoordinator: WatcherCoordinator;

    private messages: ChatMessage[] = [];
    private planTasks: PlanTaskItem[] = [];
    private connected = false;
    private currentSessionId: string | null = null;
    private sessionTitle = '';
    private tokenUsage: any = null;
    private quotaInfo: any = null;
    private pendingAgentMessage = '';
    private pendingThinking = '';
    private selectedCwd: string | null = null;
    private isStreamingInsideThink = false;
    private activeTab: TabId = 'chat';

    private allSessions: any[] = [];
    private allSkills: any[] = [];
    private allPlugins: any[] = [];
    private allConnectors: ConnectorInfo[] = [];
    private allMcpServers: McpServerInfo[] = [];
    private systemStatus: SystemStatusInfo | null = null;
    private modelConfig: any = null;

    private agentActivity: {
        state: 'idle' | 'thinking' | 'streaming' | 'tool' | 'writing_skill' | 'syncing';
        label: string;
        detail?: string | undefined;
    } = { state: 'idle', label: 'Local CLI' };

    private pendingPermissionResolvers = new Map<string, (decision: string) => void>();

    constructor(
        context: vscode.ExtensionContext,
        logger: Logger,
        getContext?: (() => any) | undefined,
        configService?: ConfigService,
        sessionService?: SessionService,
        skillService?: SkillService,
        pluginService?: PluginService,
        marketplaceService?: MarketplaceService,
        connectorService?: ConnectorService,
        mcpService?: McpService,
        contextService?: ContextService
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
        this.mcpService = mcpService || new McpService(logger);
        this.contextService = contextService || new ContextService();

        this.watcherCoordinator = new WatcherCoordinator(logger);
        this.sessionController = new SessionController(logger, this.configService, this.sessionService);

        this.syncController = new SyncController({
            logger,
            configService: this.configService,
            sessionService: this.sessionService,
            pluginService: this.pluginService,
            getClient: () => this.extCtx()?.client,
            getCurrentSessionId: () => this.currentSessionId,
            getFallbackModelConfig: () => this.modelConfig,
            postState: (_type, payload) => this.postMessage({ type: 'catalogSyncState', ...payload }),
            onSynced: async (data) => {
                if (data.modelConfig !== undefined) this.modelConfig = data.modelConfig;
                if (data.quotaInfo !== undefined) this.quotaInfo = data.quotaInfo;
                if (data.systemStatus !== undefined) this.systemStatus = data.systemStatus;
                if (data.plugins !== undefined) this.allPlugins = data.plugins;
                await this.hydrateSessionTokenUsage();
                this.refresh();
            }
        });

        this.marketplaceController = new MarketplaceController({
            pluginService: this.pluginService,
            marketplaceService: this.marketplaceService,
            connectorService: this.connectorService,
            skillService: this.skillService,
            mcpService: this.mcpService,
            getAcpCommand: () => this.extCtx()?.config?.get('acpCommand', 'hermes'),
            post: (payload) => this.postMessage(payload),
            onDataChanged: (patch) => {
                if (patch.skills) this.allSkills = patch.skills;
                if (patch.plugins) this.allPlugins = patch.plugins;
                if (patch.connectors) this.allConnectors = patch.connectors;
                if (patch.systemStatus) this.systemStatus = patch.systemStatus;
                if (patch.mcpServers) this.allMcpServers = patch.mcpServers;
                this.refresh();
            }
        });

        this.voiceController = new VoiceController({
            logger,
            configService: this.configService,
            extensionDir: this.context.extensionPath,
            getCurrentModel: () => this.modelConfig?.current?.model || '',
            post: (payload) => this.postMessage(payload)
        });

        this.configService.on('configChanged', ({ modelConfig }) => {
            this.modelConfig = modelConfig;
            this.mcpService.getServers().then((servers) => {
                this.allMcpServers = servers;
                this.refresh();
            }).catch(() => this.refresh());
        });

        this.configService.on('hermesUpdated', () => {
            this.syncLiveCatalog(true, 'sync.stage.catalog', { blocking: false, source: 'background' }).catch(() => {});
        });

        // Coordinated shared directory watchers with retry & leak-free dispose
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
        this.watcherCoordinator.watch('config-yaml', path.dirname(this.mcpService.getConfigPath()), () => {
            this.mcpService.getServers().then((servers) => {
                this.allMcpServers = servers;
                this.refresh();
            }).catch(() => {});
        }, false);
    }

    private extCtx(): any {
        return this.getContext ? this.getContext() : (global as any).hermesExtensionContext;
    }

    private postMessage(payload: Record<string, any>): void {
        if (this.view?.webview) {
            this.view.webview.postMessage(payload);
        }
    }

    resolveWebviewView(webviewView: vscode.WebviewView): void {
        this.view = webviewView;
        webviewView.webview.options = {
            enableScripts: true,
            localResourceRoots: [this.context.extensionUri]
        };
        webviewView.webview.html = buildWebviewHtml(
            this.context.extensionPath,
            webviewView.webview.cspSource || '',
            this.logger
        );

        webviewView.webview.onDidReceiveMessage(async (message) => {
            await this.handleMessage(message);
        });

        webviewView.onDidChangeVisibility(() => {
            if (webviewView.visible) {
                this.loadDashboardData().then(() => this.refresh());
            }
        });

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

    public async syncLiveCatalog(
        forceRefresh: boolean = true,
        stageKey: string = 'sync.stage.catalog',
        options?: {
            blocking?: boolean | undefined;
            source?: 'first_activation' | 'startup' | 'manual' | 'background' | undefined;
        }
    ): Promise<void> {
        return this.syncController.syncLiveCatalog(forceRefresh, stageKey, options);
    }

    setConnected(connected: boolean): void {
        this.connected = connected;
        this.agentActivity = { state: 'idle', label: connected ? 'Local CLI' : 'Disconnected', detail: '' };
        this.refresh();
    }

    setConnecting(): void {
        this.agentActivity = { state: 'tool', label: 'Connecting...', detail: 'Hermes ACP' };
        this.refresh();
    }

    setSession(sessionId: string, sessionTitle?: string): void {
        this.resolveAllPendingPermissions('deny');
        this.currentSessionId = sessionId;
        this.sessionTitle = sessionTitle || '';
        this.messages = [];
        this.planTasks = [];
        this.pendingAgentMessage = '';
        this.pendingThinking = '';
        this.agentActivity = { state: 'idle', label: this.connected ? 'Local CLI' : 'Disconnected', detail: '' };
        this.hydrateSessionTokenUsage().then(() => this.refresh());
    }

    setActiveTab(tab: TabId): void {
        this.activeTab = tab;
        this.refresh();
    }

    loadMessages(sessionId: string, messages: any[], sessionTitle?: string): void {
        this.currentSessionId = sessionId;
        this.sessionTitle = sessionTitle || '';
        this.messages = messages.map((msg) => {
            let content = msg.content || '';
            let thinking = msg.thinking || '';
            if (msg.role === 'assistant' && !thinking && typeof content === 'string' && content.includes('<think>')) {
                const parsed = extractThinkingAndContent(content);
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
            this.postMessage({ type: 'turnComplete', agentActivity: this.agentActivity });
        });
    }

    resetAgentActivity(): void {
        this.pendingAgentMessage = '';
        this.pendingThinking = '';
        this.isStreamingInsideThink = false;
        this.agentActivity = { state: 'idle', label: this.connected ? 'Local CLI' : 'Disconnected', detail: '' };
        this.refresh();
        this.postMessage({ type: 'turnComplete', agentActivity: this.agentActivity });
    }

    addMessage(message: any): void {
        this.messages.push({
            id: message.id || `msg-${Date.now()}`,
            role: message.role || 'assistant',
            content: message.content || '',
            timestamp: new Date(),
            toolCalls: message.toolCalls,
            thinking: message.thinking,
            attachments: message.attachments,
            displayKind: message.displayKind,
            errorMessage: message.errorMessage,
            errorCode: message.errorCode,
            permission: message.permission
        });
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
                    if (before) this.appendAgentMessageContent(before);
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
                    if (thinkText) this.addThoughtChunk(thinkText);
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
            lastMsg = { id: `msg-${Date.now()}`, role: 'assistant', content: this.pendingAgentMessage, timestamp: new Date() };
            this.messages.push(lastMsg);
        } else {
            lastMsg.content = this.pendingAgentMessage;
        }
        this.postMessage({
            type: 'streamChunk',
            chunkType: 'content',
            text: content,
            content: this.pendingAgentMessage,
            agentActivity: this.agentActivity
        });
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
            lastMsg = { id: `msg-${Date.now()}`, role: 'assistant', content: '', thinking: this.pendingThinking, timestamp: new Date() };
            this.messages.push(lastMsg);
        } else {
            lastMsg.thinking = this.pendingThinking;
        }
        this.postMessage({
            type: 'streamChunk',
            chunkType: 'thought',
            text: content,
            thinking: this.pendingThinking,
            agentActivity: this.agentActivity
        });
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
                if (nextPart && !nextPart.endsWith('.md')) skillName = nextPart;
                else if (parts.length > 1) {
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

        // Capture live tasks from Hermes `todo` / `todowrite` tool calls into the sticky Tasks & Activity strip
        const lowerName = String(rawName).toLowerCase();
        if (lowerName === 'todo' || lowerName.includes('todowrite') || lowerName.includes('write_todos')) {
            const parsed = parsePlanEntries(rawArgs);
            if (parsed.length > 0) {
                this.planTasks = parsed;
                this.postMessage({ type: 'planUpdate', planTasks: this.planTasks });
            }
        }

        this.agentActivity = skillCheck.isSkill
            ? { state: 'writing_skill', label: `Writing Skill: ${skillCheck.skillName || 'Skill'}`, detail: skillCheck.skillName || '' }
            : { state: 'tool', label: `Tool: ${rawName}`, detail: rawName };

        let lastMsg = this.messages[this.messages.length - 1];
        if (!lastMsg || lastMsg.role !== 'assistant') {
            lastMsg = { id: `msg-${Date.now()}`, role: 'assistant', content: '', timestamp: new Date() };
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

        if (existingIdx !== -1) lastMsg.toolCalls[existingIdx] = { ...lastMsg.toolCalls[existingIdx], ...tcItem };
        else lastMsg.toolCalls.push(tcItem);

        this.postMessage({ type: 'toolCall', toolCall: tcItem, agentActivity: this.agentActivity });
    }

    updateToolCall(update: any): void {
        const updateId = update.id || update.toolCallId || update.tool_call_id;
        let isSkillUpdate = false;
        const lastMsg = this.messages[this.messages.length - 1];
        const status = update.status === 'completed' ? 'done' : (update.status || 'done');
        const result = update.result || update.rawOutput || (update.content ? this.extractResultText(update.content) : undefined);

        if (lastMsg && lastMsg.toolCalls) {
            const toolCall = lastMsg.toolCalls.find((t) => t.id === updateId);
            if (toolCall) {
                toolCall.status = status;
                toolCall.result = result;
                toolCall.error = update.error;
                if (toolCall.isSkill && toolCall.status === 'done') isSkillUpdate = true;
            }
        }

        if (isSkillUpdate) {
            this.loadDashboardData().then(() => this.refresh());
        }

        const hasRunningTools = lastMsg?.toolCalls?.some((t: any) => t.status === 'running');
        if (!hasRunningTools) {
            this.agentActivity = this.pendingAgentMessage
                ? { state: 'streaming', label: 'Responding...', detail: '' }
                : { state: 'thinking', label: 'Thinking...', detail: '' };
        }

        this.postMessage({
            type: 'toolCallUpdate',
            update: { id: updateId, status, result, error: update.error },
            agentActivity: this.agentActivity
        });
    }

    addPlan(content: any): void {
        const parsed = parsePlanEntries(content);
        if (parsed.length > 0) {
            this.planTasks = parsed;
            this.postMessage({ type: 'planUpdate', planTasks: this.planTasks });
            this.refresh();
            return;
        }
        this.addMessage({
            role: 'system',
            content: `**Plan:**\n${typeof content === 'string' ? content : JSON.stringify(content, null, 2)}`
        });
    }

    /**
     * Pushes a full-width interactive Diff/Approval card inside the Chat Timeline.
     * Returns null when the webview isn't visible so PermissionHandler cleanly falls back to VS Code UI.
     */
    public async requestInlinePermission(request: PermissionRequest, reqKey: string): Promise<string | null> {
        if (!this.view || !this.view.visible) {
            return null;
        }
        const tc = request.toolCall || {};
        const raw = tc.rawInput || tc.args || {};
        const targetPath = raw.arguments?.path || raw.path || raw.file_path || raw.target;
        const command = raw.command || raw.cmd;
        let diffText = '';

        if (typeof raw.diff === 'string' && raw.diff.trim()) {
            diffText = raw.diff;
        } else if (typeof raw.old_string === 'string' || typeof raw.new_string === 'string') {
            const oldLines = String(raw.old_string || '').split(/\r?\n/).slice(0, 40).map((l) => `- ${l}`);
            const newLines = String(raw.new_string || '').split(/\r?\n/).slice(0, 40).map((l) => `+ ${l}`);
            diffText = [...oldLines, ...newLines].join('\n');
        } else if (Array.isArray(tc.content)) {
            const diffBlock = tc.content.find((c: any) => c?.type === 'diff' || typeof c?.oldText === 'string' || typeof c?.newText === 'string');
            if (diffBlock) {
                const oldLines = String(diffBlock.oldText || '').split(/\r?\n/).slice(0, 40).map((l) => `- ${l}`);
                const newLines = String(diffBlock.newText || '').split(/\r?\n/).slice(0, 40).map((l) => `+ ${l}`);
                diffText = [...oldLines, ...newLines].join('\n');
            }
        }

        const card: PermissionCardData = {
            requestId: reqKey,
            title: tc.title || tc.name || tc.kind || 'Tool Approval',
            targetPath: targetPath ? String(targetPath) : undefined,
            command: command ? String(command) : undefined,
            diffText: diffText || undefined,
            decision: 'pending'
        };

        this.activeTab = 'chat';
        this.addMessage({
            id: `perm-${reqKey}`,
            role: 'system',
            content: card.title,
            displayKind: 'edit_approval',
            permission: card
        });

        return await new Promise<string>((resolve) => {
            this.pendingPermissionResolvers.set(reqKey, resolve);
        });
    }

    private resolveAllPendingPermissions(fallback: string): void {
        for (const [key, resolver] of this.pendingPermissionResolvers.entries()) {
            resolver(fallback);
            this.pendingPermissionResolvers.delete(key);
        }
    }

    private extractResultText(content: any): string {
        if (!content) return '';
        if (typeof content === 'string') return content;
        if (content.text) return content.text;
        if (Array.isArray(content)) {
            return content.map((item) => (typeof item === 'string' ? item : item?.text || (item?.content ? this.extractResultText(item.content) : ''))).join('\n');
        }
        if (typeof content === 'object') {
            if (content.content) return this.extractResultText(content.content);
            try { return JSON.stringify(content, null, 2); } catch { return ''; }
        }
        return String(content);
    }

    updateCommands(_commands: any[]): void {
        this.refresh();
    }

    public async hydrateSessionTokenUsage(liveUsageOverride?: any): Promise<void> {
        this.tokenUsage = await this.sessionController.hydrateUsage({
            sessionId: this.currentSessionId,
            modelConfig: this.modelConfig,
            quotaInfo: this.quotaInfo,
            prevTokenUsage: this.tokenUsage,
            liveUsageOverride
        });
    }

    updateTokenUsage(usage: any): void {
        this.tokenUsage = this.sessionController.buildTokenUsageSnapshot({
            modelConfig: this.modelConfig,
            quotaInfo: this.quotaInfo,
            prevTokenUsage: this.tokenUsage,
            usage
        });
        this.extCtx()?.statusBar?.updateTokenUsage({
            promptTokens: this.tokenUsage.prompt,
            completionTokens: this.tokenUsage.completion,
            totalTokens: this.tokenUsage.total,
            maxContextTokens: this.tokenUsage.maxContext,
            percentUsed: this.tokenUsage.percentUsed
        });
        this.refresh();
        this.sessionService.getSessionUsage(this.currentSessionId || undefined).then((dbUsage) => {
            if (dbUsage && this.tokenUsage) {
                this.tokenUsage = this.sessionController.buildTokenUsageSnapshot({
                    modelConfig: this.modelConfig,
                    quotaInfo: this.quotaInfo,
                    prevTokenUsage: this.tokenUsage,
                    usage,
                    dbUsage
                });
                this.refresh();
            }
        }).catch(() => {});
    }

    async loadDashboardData(): Promise<void> {
        try {
            const syncedCache = this.configService.getLastSyncedCatalog();
            const [sessions, skills, modelConfig, pluginsRes, systemStatus, mcpServers] = await Promise.all([
                this.sessionService.getSessions(50),
                this.skillService.getSkills(),
                syncedCache ? Promise.resolve(syncedCache) : this.configService.getModelConfig(),
                this.pluginService.getPlugins(false).catch(() => ({ plugins: [] })),
                this.pluginService.getSystemStatus().catch(() => null),
                this.mcpService.getServers().catch(() => [])
            ]);
            this.allSessions = sessions || [];
            this.allSkills = skills || [];
            this.allPlugins = pluginsRes.plugins || [];
            this.allMcpServers = mcpServers || [];
            if (systemStatus) this.systemStatus = systemStatus;
            this.modelConfig = modelConfig;
            if (modelConfig?.quota) this.quotaInfo = modelConfig.quota;
            await this.hydrateSessionTokenUsage();
        } catch (error) {
            this.logger.error('Failed to load dashboard data', error);
        }
    }

    private getCurrentCwd(): string {
        return this.sessionController.resolveCurrentCwd(
            this.selectedCwd,
            this.extCtx()?.config?.get('cwd', '${workspaceFolder}')
        );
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
        if (!isValidWebviewMessage(message)) {
            this.logger.debug('Ignored invalid webview message:', message?.type);
            return;
        }

        switch (message.type) {
            case 'sendPrompt':
                await this.sendPrompt(
                    typeof message.text === 'string' ? message.text : '',
                    message.attachments,
                    Boolean((message as any).goalMode)
                );
                break;
            case 'permissionDecision': {
                const reqId = message.requestId;
                const dec = message.decision;
                const resolver = this.pendingPermissionResolvers.get(reqId);
                const msgItem = this.messages.find((m) => m.permission?.requestId === reqId);
                if (msgItem?.permission) {
                    msgItem.permission.decision = dec === 'deny' ? 'denied' : dec === 'allow_session' ? 'session' : 'approved';
                }
                if (resolver) {
                    this.pendingPermissionResolvers.delete(reqId);
                    resolver(dec);
                }
                this.refresh();
                break;
            }
            case 'collectContext': {
                const item = await this.contextService.collect(message.kind, this.getCurrentCwd());
                if (item) {
                    this.postMessage({ type: 'attachmentsSelected', attachments: [item] });
                } else {
                    this.postMessage({ type: 'contextEmpty', kind: message.kind });
                }
                break;
            }
            case 'quickSwapModel':
                if (typeof message.provider === 'string' && typeof message.model === 'string') {
                    await this.handleSaveModelConfig(message.provider, message.model);
                }
                break;
            case 'refreshMcpServers':
                await this.marketplaceController.refreshMcpServers();
                break;
            case 'toggleMcpServer':
                await this.marketplaceController.toggleMcpServer(message.name, Boolean(message.enabled));
                break;
            case 'openConfigFile':
                await this.marketplaceController.openConfigFile();
                break;
            case 'pickAttachment':
                await this.handlePickAttachment();
                break;
            case 'getProjectFolders': {
                const folders = await this.sessionController.listProjectDirectories();
                this.postMessage({ type: 'projectFolders', folders, currentCwd: this.getCurrentCwd() });
                break;
            }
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
                this.activeTab = ALLOWED_TABS.has(message.tab) ? message.tab : 'chat';
                if (this.activeTab === 'connectors') {
                    this.marketplaceController.refreshConnectors();
                } else if (this.activeTab === 'mcp') {
                    await this.marketplaceController.refreshMcpServers();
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
                    const ok = await this.sessionService.archiveSession(message.sessionId, message.archive !== undefined ? Boolean(message.archive) : true);
                    if (ok) {
                        this.allSessions = await this.sessionService.getSessions(50);
                        this.refresh();
                    } else {
                        vscode.window.showErrorMessage('Failed to update session archive status.');
                    }
                }
                break;
            case 'deleteSession':
                if (typeof message.sessionId === 'string' && message.sessionId.trim()) {
                    const ok = await this.sessionService.deleteSession(message.sessionId);
                    if (ok) {
                        if (this.currentSessionId === message.sessionId) {
                            this.currentSessionId = null;
                            this.messages = [];
                            try { await this.createNewSession(); } catch {}
                        }
                        await this.extCtx()?.sessionsProvider?.loadSessions();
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
                        this.postMessage({ type: 'skillContentLoaded', skillPath: message.skillPath, description: content.description, body: content.body });
                    } catch (err: any) {
                        this.postMessage({ type: 'skillOperationResult', success: false, error: err?.message || 'Failed to read skill file' });
                    }
                }
                break;
            case 'createSkill':
                try {
                    await this.skillService.createSkill(message.name, message.category || 'custom', message.description || '', message.body);
                    this.allSkills = await this.skillService.getSkills();
                    this.postMessage({ type: 'skillOperationResult', success: true, action: 'create' });
                    this.refresh();
                } catch (err: any) {
                    this.postMessage({ type: 'skillOperationResult', success: false, action: 'create', error: err?.message || String(err) });
                }
                break;
            case 'updateSkill':
                try {
                    await this.skillService.updateSkill(message.skillPath, message.description || '', message.body);
                    this.allSkills = await this.skillService.getSkills();
                    this.postMessage({ type: 'skillOperationResult', success: true, action: 'update' });
                    this.refresh();
                } catch (err: any) {
                    this.postMessage({ type: 'skillOperationResult', success: false, action: 'update', error: err?.message || String(err) });
                }
                break;
            case 'deleteSkill':
                try {
                    await this.skillService.deleteSkill(message.skillPath);
                    this.allSkills = await this.skillService.getSkills();
                    this.postMessage({ type: 'skillOperationResult', success: true, action: 'delete' });
                    this.refresh();
                } catch (err: any) {
                    this.postMessage({ type: 'skillOperationResult', success: false, action: 'delete', error: err?.message || String(err) });
                }
                break;
            case 'syncCatalog':
                await this.syncLiveCatalog(message.forceRefresh !== false, 'sync.stage.catalog', {
                    blocking: false,
                    source: message.source === 'startup' || message.source === 'background' ? message.source : 'manual'
                });
                break;
            case 'refreshSessions':
                this.allSessions = await this.sessionService.getSessions(50);
                this.refresh();
                break;
            case 'refreshSkills':
                this.allSkills = await this.skillService.getSkills();
                this.refresh();
                break;
            case 'refreshPlugins':
                await this.marketplaceController.refreshPlugins(Boolean(message.includeCatalog));
                break;
            case 'refreshSkillsMarketplace':
                await this.marketplaceController.refreshSkillsMarketplace(Boolean(message.forceRefresh));
                break;
            case 'installMarketplaceSkill':
                await this.marketplaceController.installMarketplaceSkill(message.identifier);
                break;
            case 'refreshConnectors':
                await this.marketplaceController.refreshConnectors();
                break;
            case 'connectorAction':
                await this.marketplaceController.handleConnectorAction(message);
                break;
            case 'cancelConnectorConnect':
                this.marketplaceController.cancelConnectorConnect();
                break;
            case 'openExternalUrl':
                if (typeof message.url === 'string') {
                    try {
                        const parsed = new URL(message.url);
                        if (parsed.protocol === 'https:') {
                            await vscode.env.openExternal(vscode.Uri.parse(parsed.toString()));
                        }
                    } catch {}
                }
                break;
            case 'runAuthUpgradeTerminal': {
                const term = vscode.window.createTerminal({ name: 'Hermes Auth Upgrade' });
                term.show();
                term.sendText('hermes auth upgrade');
                break;
            }
            case 'refreshSystemStatus':
                await this.marketplaceController.refreshSystemStatus();
                break;
            case 'pluginAction':
                await this.marketplaceController.runPluginAction(message.action, message.name);
                break;
            case 'refreshUsage':
                await this.hydrateSessionTokenUsage();
                this.refresh();
                break;
            case 'refreshData':
                await this.loadDashboardData();
                this.refresh();
                break;
            case 'saveModelConfig':
                await this.handleSaveModelConfig(message.provider, message.model, message.apiKey, message.baseUrl, message.reasoningEffort);
                break;
            case 'updateReasoningEffort':
                await this.handleUpdateReasoningEffort(message.effort);
                break;
            case 'transcribeVoice':
                await this.voiceController.handleTranscribe(message.audioData, message.mimeType);
                break;
            case 'startVoiceRecording':
                await this.voiceController.start();
                break;
            case 'stopVoiceRecording':
                await this.voiceController.stop();
                break;
            case 'reconnect':
                this.setConnecting();
                await vscode.commands.executeCommand('hermes.connect');
                break;
            case 'runSetupTerminal':
                await vscode.commands.executeCommand('hermes.runSetup');
                break;
            case 'clearChat':
                await this.handleClearChat(message.sessionId);
                break;
            case 'compressContext':
                await this.handleCompressContext();
                break;
            case 'updateSetting':
                await this.handleUpdateSetting(message.key, message.value);
                break;
            default: {
                const legacyType = (message as any).type;
                if (legacyType === 'getModelConfig') {
                    if ((message as any).forceRefresh) {
                        await this.syncLiveCatalog(true, 'sync.stage.catalog', { blocking: false, source: 'manual' });
                    } else {
                        this.modelConfig = this.configService.getLastSyncedCatalog() || await this.configService.getModelConfig();
                        this.refresh();
                    }
                } else if (legacyType === 'refreshDashboard') {
                    await this.loadDashboardData();
                    this.refresh();
                } else if (legacyType === 'toggleAutoApprove') {
                    await vscode.commands.executeCommand('hermes.toggleAutoApprove');
                    this.refresh();
                } else if (legacyType === 'runSetup') {
                    await vscode.commands.executeCommand('hermes.runSetup');
                } else if (legacyType === 'clearHistory') {
                    await this.handleClearChat((message as any).sessionId);
                } else if (legacyType === 'pickSkill') {
                    vscode.commands.executeCommand('hermes.pickSkill');
                } else if (legacyType === 'switchModel') {
                    this.activeTab = 'models';
                    await this.loadDashboardData();
                    this.refresh();
                }
            }
        }
    }

    private async handleUpdateSetting(key: string, value: any): Promise<void> {
        if (key === 'autoApprovePermissions' && typeof value === 'boolean') {
            await vscode.workspace.getConfiguration('hermes').update(key, value, vscode.ConfigurationTarget.Global);
            const ctx = this.extCtx();
            if (ctx) {
                ctx.permissionHandler?.setAutoApprove(value);
                ctx.statusBar?.setAutoApprove(value);
                if (ctx.client) {
                    ctx.client.setAutoApprove(value);
                    const curSession = ctx.client.getCurrentSessionId();
                    if (curSession) ctx.client.setSessionMode(curSession, value ? 'accept_edits' : 'default').catch(() => {});
                }
            }
            this.refresh();
        } else if (key === 'autoSyncOnStartup' && typeof value === 'boolean') {
            await vscode.workspace.getConfiguration('hermes').update(key, value, vscode.ConfigurationTarget.Global);
            this.refresh();
        } else if (key === 'language' && (value === 'fa' || value === 'en')) {
            await vscode.workspace.getConfiguration('hermes').update(key, value, vscode.ConfigurationTarget.Global);
            this.refresh();
        }
    }

    private async handleSaveModelConfig(provider: string, model: string, apiKey?: string, baseUrl?: string, reasoningEffort?: string): Promise<void> {
        try {
            const success = await this.configService.saveModelConfig(provider, model, apiKey, baseUrl, reasoningEffort);
            if (success) {
                const ctx = this.extCtx();
                if (ctx?.client && reasoningEffort) {
                    await ctx.client.setReasoningEffort(reasoningEffort, this.currentSessionId || undefined);
                }
                vscode.window.showInformationMessage(`Hermes model updated: ${model} on ${provider}`);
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
            const success = await this.configService.saveReasoningEffort(effort);
            if (success) {
                const ctx = this.extCtx();
                if (ctx?.client) {
                    await ctx.client.setReasoningEffort(effort, this.currentSessionId || undefined);
                }
                if (this.modelConfig?.current) this.modelConfig.current.reasoningEffort = effort;
                await this.syncLiveCatalog(false, 'sync.stage.catalog', { blocking: false, source: 'background' });
                vscode.window.showInformationMessage(`Hermes reasoning effort set to "${effort}".`);
            }
        } catch (error) {
            this.logger.error('Failed to update reasoning effort', error);
        }
    }

    private async handleClearChat(sessionIdFromMsg?: string): Promise<void> {
        const sid = sessionIdFromMsg || this.currentSessionId;
        this.resolveAllPendingPermissions('deny');
        this.messages = [];
        this.planTasks = [];
        this.pendingAgentMessage = '';
        this.pendingThinking = '';
        this.isStreamingInsideThink = false;
        this.agentActivity = { state: 'idle', label: this.connected ? 'Local CLI' : 'Disconnected', detail: '' };

        try { await this.cancelTurn(); } catch {}
        const ctx = this.extCtx();
        if (sid) {
            if (ctx?.client && this.connected) {
                try { await ctx.client.resetSession(sid); } catch {}
            }
            try {
                await this.sessionService.clearSessionMessages(sid);
                const target = this.allSessions.find((s) => s.id === sid);
                if (target) target.messageCount = 0;
            } catch {}
            this.currentSessionId = sid;
        } else {
            await this.createNewSession();
        }

        this.tokenUsage = this.sessionController.buildTokenUsageSnapshot({
            modelConfig: this.modelConfig,
            quotaInfo: this.quotaInfo,
            prevTokenUsage: this.tokenUsage,
            usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0, cachedTokens: 0, reasoningTokens: 0 },
            dbUsage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, reasoningTokens: 0, apiCallCount: 0 }
        });
        await ctx?.sessionsProvider?.loadSessions();
        await this.loadDashboardData();
        this.refresh();
        this.postMessage({ type: 'chatCleared', sessionId: this.currentSessionId });
    }

    private async handleCompressContext(): Promise<void> {
        if (!this.currentSessionId) {
            vscode.window.showWarningMessage('Select or start a conversation first.');
            return;
        }
        const ctx = this.extCtx();
        if (!ctx?.client) {
            vscode.window.showErrorMessage('Hermes ACP client is not connected.');
            return;
        }
        try {
            await ctx.client.compressContext(this.currentSessionId);
            const refreshedMsgs = await this.sessionService.getSessionMessages(this.currentSessionId);
            this.loadMessages(this.currentSessionId, refreshedMsgs, this.sessionTitle);
            await this.loadDashboardData();
            this.refresh();
            this.postMessage({ type: 'contextCompressed', success: true, sessionId: this.currentSessionId });
        } catch (error: any) {
            this.postMessage({ type: 'contextCompressed', success: false, error: error?.message || String(error) });
            vscode.window.showErrorMessage(`Failed to compact context: ${error?.message || error}`);
        }
    }

    private async handlePickAttachment(): Promise<void> {
        try {
            const uris = await vscode.window.showOpenDialog({
                canSelectMany: true,
                openLabel: 'Attach to chat',
                filters: {
                    'All Supported Files': ['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'txt', 'md', 'json', 'yaml', 'yml', 'py', 'ts', 'js', 'html', 'css', 'pdf', 'log'],
                    Images: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg'],
                    'Code & Documents': ['txt', 'md', 'json', 'yaml', 'yml', 'py', 'ts', 'js', 'html', 'css', 'pdf', 'log']
                }
            });
            if (uris && uris.length > 0) {
                const attachments = await Promise.all(
                    uris.map(async (u) => {
                        const stat = await vscode.workspace.fs.stat(u);
                        const ext = path.extname(u.fsPath).toLowerCase();
                        const isImage = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg'].includes(ext);
                        const rawData = await vscode.workspace.fs.readFile(u);
                        if (isImage) {
                            const mimeType = ext === '.svg' ? 'image/svg+xml' : ext === '.webp' ? 'image/webp' : ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : 'image/png';
                            return {
                                id: `att-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                                name: path.basename(u.fsPath),
                                path: u.fsPath,
                                size: stat.size,
                                type: 'image',
                                mimeType,
                                data: Buffer.from(rawData).toString('base64')
                            };
                        }
                        return {
                            id: `att-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                            name: path.basename(u.fsPath),
                            path: u.fsPath,
                            size: stat.size,
                            type: 'file',
                            content: Buffer.from(rawData).toString('utf8')
                        };
                    })
                );
                this.postMessage({ type: 'attachmentsSelected', attachments });
            }
        } catch (error) {
            this.logger.error('Failed to pick attachment', error);
        }
    }

    private async switchCwd(newCwd: string): Promise<void> {
        this.selectedCwd = newCwd;
        const dirName = path.basename(newCwd) || newCwd;
        this.addMessage({
            role: 'system',
            content: `📁 **Working directory changed to \`${dirName}\`.**`
        });
        this.agentActivity = { state: 'idle', label: this.connected ? 'Local CLI' : 'Disconnected', detail: '' };
        this.refresh();
        this.postMessage({ type: 'turnComplete', agentActivity: this.agentActivity });
        const folders = await this.sessionController.listProjectDirectories();
        this.postMessage({ type: 'projectFolders', folders, currentCwd: this.getCurrentCwd() });
    }

    private async sendPrompt(text: string, attachments?: any[], goalMode = false): Promise<void> {
        if (!text.trim() && (!attachments || attachments.length === 0)) return;
        let promptText = text.trim();
        const voiceAttachment = attachments?.find((a) => (a.mimeType && a.mimeType.startsWith('audio/')) || (a.name && a.name.endsWith('.wav')));
        if (!promptText && voiceAttachment) {
            promptText = `[Attached Voice Note: ${voiceAttachment.name}]\nPlease review the attached audio message and respond.`;
        }

        this.addMessage({ role: 'user', content: text.trim() || promptText, attachments });
        this.pendingAgentMessage = '';
        this.pendingThinking = '';
        this.isStreamingInsideThink = false;
        this.agentActivity = { state: 'thinking', label: 'Thinking...', detail: '' };
        this.messages.push({ id: `msg-${Date.now() + 1}`, role: 'assistant', content: '', thinking: '', timestamp: new Date() });
        this.refresh();

        const ctx = this.extCtx();
        if (!ctx?.client) {
            this.agentActivity = { state: 'idle', label: 'Disconnected', detail: '' };
            this.addMessage({ role: 'system', content: 'Hermes is not connected. Click "Connect to Hermes" first.' });
            this.refresh();
            return;
        }

        try {
            if (!this.currentSessionId) {
                const session = await ctx.client.createSession(this.getCurrentCwd());
                this.currentSessionId = session.sessionId;
                this.sessionTitle = session.title || session.sessionId.slice(0, 8);
                ctx.currentSessionId = session.sessionId;
                ctx.sessionManager?.setCurrentSession(session.sessionId);
                ctx.statusBar?.setSession(session.sessionId);
                ctx.sessionsProvider?.refresh();
            }

            let effectivePrompt = promptText;
            if (attachments && attachments.length > 0) {
                const textAttachments = attachments.filter((a) => a.type === 'file' && a.content);
                if (textAttachments.length > 0) {
                    const fileBlocks = textAttachments
                        .map((a) => `\n\n--- [Attached: ${a.name}${a.path ? ` (${a.path})` : ''}] ---\n${a.content}\n--- [End ${a.name}] ---`)
                        .join('\n');
                    effectivePrompt = `${promptText}\n${fileBlocks}`.trim();
                }
            }
            if (goalMode) {
                effectivePrompt = `${GOAL_MODE_PREFIX}\n${effectivePrompt}`;
            }
            if (this.selectedCwd) {
                effectivePrompt = `[Active Working Directory: ${this.selectedCwd}]\n${effectivePrompt}`;
            }

            await ctx.client.sendPrompt(this.currentSessionId, effectivePrompt, attachments);
        } catch (error: any) {
            this.logger.error('Failed to send prompt', error);
            const errMsg = error?.message || String(error);
            const errCode = errMsg.includes('429') ? 'rate_limit' : errMsg.includes('401') ? 'auth_error' : errMsg.includes('404') ? 'not_found' : 'error';
            const lastMsg = this.messages[this.messages.length - 1];
            if (lastMsg && lastMsg.role === 'assistant' && !lastMsg.content && !lastMsg.thinking) {
                lastMsg.displayKind = 'failed_turn';
                lastMsg.content = `Request failed: ${errMsg}`;
                lastMsg.errorMessage = errMsg;
                lastMsg.errorCode = errCode;
            } else {
                this.addMessage({
                    role: 'assistant',
                    content: `Request failed: ${errMsg}`,
                    displayKind: 'failed_turn',
                    errorMessage: errMsg,
                    errorCode: errCode
                });
            }
        } finally {
            this.agentActivity = { state: 'idle', label: this.connected ? 'Local CLI' : 'Disconnected', detail: '' };
            if (this.currentSessionId && this.sessionService) {
                try {
                    const dbMessages = await this.sessionService.getSessionMessages(this.currentSessionId);
                    if (dbMessages && dbMessages.length > 0) {
                        const approvalCards = this.messages.filter((m) => m.displayKind === 'edit_approval');
                        this.messages = dbMessages.map((msg: any) => {
                            let content = msg.content || '';
                            let thinking = msg.thinking || '';
                            if (msg.role === 'assistant' && !thinking && typeof content === 'string' && content.includes('<think>')) {
                                const parsed = extractThinkingAndContent(content);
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
                        if (approvalCards.length > 0) {
                            this.messages.push(...approvalCards);
                        }
                    }
                } catch (e) {
                    this.logger.warn('Failed to sync session messages after turn', e);
                }
            }
            this.refresh();
            this.postMessage({ type: 'turnComplete', agentActivity: this.agentActivity });
        }
    }

    private async cancelTurn(): Promise<void> {
        this.agentActivity = { state: 'idle', label: this.connected ? 'Local CLI' : 'Disconnected', detail: '' };
        const ctx = this.extCtx();
        if (ctx?.client && this.currentSessionId) {
            await ctx.client.cancelTurn(this.currentSessionId);
        }
        this.refresh();
    }

    private async createNewSession(customCwd?: string): Promise<void> {
        const ctx = this.extCtx();
        if (ctx?.client) {
            const cwd = customCwd || this.getCurrentCwd();
            ctx.permissionHandler?.clearSessionAllowlist();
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
            this.planTasks = [];
            this.pendingAgentMessage = '';
            this.pendingThinking = '';
            this.activeTab = 'chat';
            this.refresh();
        }
    }

    refresh(): void {
        if (!this.view) return;
        const ctx = this.extCtx();
        const wsCfg = vscode.workspace.getConfiguration('hermes');
        const cfgLang = wsCfg.get<string>('language', 'en');
        this.postMessage({
            type: 'update',
            activeTab: this.activeTab,
            messages: this.messages,
            connected: this.connected,
            sessionId: this.currentSessionId,
            sessionTitle: this.sessionTitle,
            tokenUsage: this.tokenUsage,
            catalogSyncState: this.syncController.getState(),
            modelConfig: this.modelConfig,
            sessions: this.allSessions,
            skills: this.allSkills,
            plugins: this.allPlugins,
            connectors: this.allConnectors,
            mcpServers: this.allMcpServers,
            planTasks: this.planTasks,
            systemStatus: this.systemStatus,
            agentActivity: this.agentActivity,
            config: {
                autoApprove: ctx?.config?.get('autoApprovePermissions', false) || false,
                autoSyncOnStartup: wsCfg.get<boolean>('autoSyncOnStartup', true),
                language: cfgLang === 'fa' ? 'fa' : 'en',
                cwd: this.getCurrentCwd(),
                version: this.context.extension?.packageJSON?.version || '1.2.1'
            }
        });
    }

    private getNonce(): string {
        return generateWebviewNonce();
    }

    public dispose(): void {
        this.resolveAllPendingPermissions('deny');
        this.watcherCoordinator.dispose();
        this.voiceController.dispose();
    }
}
