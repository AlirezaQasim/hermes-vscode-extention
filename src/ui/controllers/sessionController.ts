import * as vscode from 'vscode';
import * as path from 'path';
import type { ConfigService, SessionService } from '../../services';
import type { Logger } from '../../utils/logger';
import { getHermesSafeCwd } from '../../utils/hermesPaths';
import type { PlanTaskItem } from '../webview/types';

/**
 * Pure helper converting ACP `plan` payloads OR Hermes `todo` tool args into
 * structured checklist items for the unified `Tasks & Activity` strip.
 */
export function parsePlanEntries(raw: any): PlanTaskItem[] {
    if (!raw) return [];
    const arr = Array.isArray(raw)
        ? raw
        : Array.isArray(raw?.entries)
        ? raw.entries
        : Array.isArray(raw?.todos)
        ? raw.todos
        : Array.isArray(raw?.tasks)
        ? raw.tasks
        : null;

    if (arr) {
        const items: PlanTaskItem[] = [];
        for (let i = 0; i < arr.length; i++) {
            const entry = arr[i];
            if (!entry) continue;
            if (typeof entry === 'string') {
                items.push({ id: `plan-${i}`, label: entry.trim(), status: 'pending' });
                continue;
            }
            const label = String(entry.content || entry.title || entry.label || entry.text || entry.task || '').trim();
            if (!label) continue;
            const stRaw = String(entry.status || entry.state || '').toLowerCase();
            let status: PlanTaskItem['status'] = 'pending';
            if (['completed', 'done', 'finished', 'ok'].includes(stRaw) || entry.completed === true || entry.done === true) {
                status = 'done';
            } else if (['in_progress', 'running', 'active', 'working'].includes(stRaw)) {
                status = 'running';
            } else if (['error', 'failed', 'blocked'].includes(stRaw)) {
                status = 'error';
            }
            items.push({ id: String(entry.id || `plan-${i}`), label, status });
        }
        return items;
    }

    if (typeof raw === 'string') {
        const lines = raw.split(/\r?\n/);
        const items: PlanTaskItem[] = [];
        lines.forEach((line, idx) => {
            const m = line.match(/^\s*(?:[-*]|\d+\.)\s+\[([ xX~])\]\s+(.+)$/);
            if (m && m[2]) {
                const mark = m[1] || ' ';
                const status: PlanTaskItem['status'] = mark.toLowerCase() === 'x' ? 'done' : mark === '~' ? 'running' : 'pending';
                items.push({ id: `plan-md-${idx}`, label: m[2].trim(), status });
            }
        });
        return items;
    }

    return [];
}

/**
 * Pure helper extracting `<think>...</think>` blocks from assistant content.
 */
export function extractThinkingAndContent(rawText: string): { thinking?: string; content: string } {
    if (!rawText) return { content: '' };
    const thinkRegex = /<think>([\s\S]*?)(?:<\/think>|$)/i;
    const match = rawText.match(thinkRegex);
    if (match && match[1]) {
        return {
            thinking: match[1].trim(),
            content: rawText.replace(thinkRegex, '').trim()
        };
    }
    return { content: rawText };
}

/**
 * Handles token-usage snapshots, resolved workspace CWD listing (never leaking raw `${workspaceFolder}`),
 * and shared session/folder helpers.
 */
export class SessionController {
    private logger: Logger;
    private configService: ConfigService;
    private sessionService: SessionService;

    constructor(logger: Logger, configService: ConfigService, sessionService: SessionService) {
        this.logger = logger;
        this.configService = configService;
        this.sessionService = sessionService;
    }

    public resolveCurrentCwd(selectedCwd: string | null, configuredCwd?: string): string {
        if (selectedCwd && selectedCwd.trim() && selectedCwd !== '${workspaceFolder}') {
            return selectedCwd;
        }
        const workspaceCwd = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
        return getHermesSafeCwd(configuredCwd, workspaceCwd);
    }

    public buildTokenUsageSnapshot(opts: {
        modelConfig: any;
        quotaInfo: any;
        prevTokenUsage: any;
        usage?: any;
        dbUsage?: any;
    }): any {
        const { modelConfig, quotaInfo, prevTokenUsage, usage, dbUsage } = opts;
        const activeModel = modelConfig?.current?.model || dbUsage?.model || '';
        const activeProvider = modelConfig?.current?.provider || dbUsage?.provider || '';
        const isWindowUsage = usage?.isContextWindow === true;
        const ceiling = this.configService.resolveModelContextWithSource(
            activeModel,
            activeProvider,
            isWindowUsage ? (usage?.maxContextTokens || usage?.size) : prevTokenUsage?.maxContext
        );
        const maxContext = ceiling.limit || 128000;

        // Strictly separate active single-request context occupancy (`usage_update`)
        // from cumulative session counters (`state.db` / `PromptResponse.usage`).
        const modelChanged = Boolean(prevTokenUsage?.modelName && activeModel && prevTokenUsage.modelName !== activeModel);
        const contextUsed = isWindowUsage
            ? Math.max(0, Number(usage?.totalTokens ?? usage?.promptTokens ?? 0))
            : modelChanged
            ? 0
            : Math.max(0, Number(prevTokenUsage?.contextUsed ?? 0));

        const sessionInputTokens = !isWindowUsage && (usage?.promptTokens !== undefined || dbUsage?.inputTokens !== undefined)
            ? Number(usage?.promptTokens ?? dbUsage?.inputTokens ?? 0)
            : Number(dbUsage?.inputTokens ?? prevTokenUsage?.sessionInputTokens ?? 0);
        const sessionOutputTokens = !isWindowUsage && (usage?.completionTokens !== undefined || dbUsage?.outputTokens !== undefined)
            ? Number(usage?.completionTokens ?? dbUsage?.outputTokens ?? 0)
            : Number(dbUsage?.outputTokens ?? prevTokenUsage?.sessionOutputTokens ?? 0);
        const sessionTotalTokens = !isWindowUsage && usage?.totalTokens !== undefined
            ? Number(usage.totalTokens)
            : Math.max(sessionInputTokens + sessionOutputTokens, Number(prevTokenUsage?.sessionTotalTokens ?? 0));

        const contextRemaining = Math.max(0, maxContext - contextUsed);
        const percentUsed = maxContext > 0 ? Math.min(100, Math.round((contextUsed / maxContext) * 1000) / 10) : 0;

        const q = quotaInfo || modelConfig?.quota || {};
        const todayRequests = Math.max(
            Number(dbUsage?.todayRequests ?? 0),
            Number(q?.todayRequests ?? modelConfig?.todayRequests ?? 0)
        );

        return {
            prompt: sessionInputTokens,
            completion: sessionOutputTokens,
            total: contextUsed,
            contextUsed,
            contextRemaining,
            maxContext,
            percentUsed,
            ceilingSource: ceiling.source,
            sessionInputTokens,
            sessionOutputTokens,
            sessionTotalTokens,
            cachedTokens: usage?.cachedTokens ?? dbUsage?.cacheReadTokens ?? prevTokenUsage?.cachedTokens ?? 0,
            reasoningTokens: usage?.reasoningTokens ?? dbUsage?.reasoningTokens ?? prevTokenUsage?.reasoningTokens ?? 0,
            apiCallCount: Number(dbUsage?.apiCallCount ?? prevTokenUsage?.apiCallCount ?? 0),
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

    public async hydrateUsage(opts: {
        sessionId: string | null;
        modelConfig: any;
        quotaInfo: any;
        prevTokenUsage: any;
        liveUsageOverride?: any;
    }): Promise<any> {
        try {
            const dbUsage = await this.sessionService.getSessionUsage(opts.sessionId || undefined).catch(() => ({}));
            return this.buildTokenUsageSnapshot({
                modelConfig: opts.modelConfig,
                quotaInfo: opts.quotaInfo,
                prevTokenUsage: opts.prevTokenUsage,
                usage: opts.liveUsageOverride,
                dbUsage
            });
        } catch (err) {
            this.logger.warn('Failed to hydrate session token usage:', err);
            return this.buildTokenUsageSnapshot({
                modelConfig: opts.modelConfig,
                quotaInfo: opts.quotaInfo,
                prevTokenUsage: opts.prevTokenUsage,
                usage: opts.liveUsageOverride,
                dbUsage: {}
            });
        }
    }

    public async listProjectDirectories(): Promise<Array<{ name: string; path: string; isRoot: boolean }>> {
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
                    if (
                        type === vscode.FileType.Directory &&
                        !name.startsWith('.') &&
                        name !== 'node_modules' &&
                        name !== 'dist' &&
                        name !== 'venv' &&
                        name !== '__pycache__'
                    ) {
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
}
