import * as vscode from 'vscode';
import type { Logger } from '../utils/logger';

export interface ACPPermissionOption {
    optionId: string;
    kind: string;
    name: string;
}

export interface PermissionRequest {
    id?: number | string;
    sessionId: string;
    requestId?: string;
    toolCall: {
        id?: string;
        toolCallId?: string;
        name?: string;
        args?: any;
        kind?: string;
        title?: string;
        content?: any[];
        rawInput?: any;
    };
    options: Array<ACPPermissionOption | string>;
}

export class PermissionHandler {
    private logger: Logger;
    private autoApprove = false;
    private pendingRequests = new Map<string, PermissionRequest>();
    private sessionAllowedKeys = new Set<string>();
    private inlineApprovalHandler: ((request: PermissionRequest, key: string) => Promise<string | null>) | null = null;

    constructor(logger: Logger) {
        this.logger = logger;
    }

    public setInlineApprovalHandler(handler: ((request: PermissionRequest, key: string) => Promise<string | null>) | null): void {
        this.inlineApprovalHandler = handler;
    }

    public clearSessionAllowlist(): void {
        this.sessionAllowedKeys.clear();
    }

    private getScopeKey(request: PermissionRequest): string {
        const tc = request.toolCall || {};
        return String(tc.kind || tc.name || tc.title || 'tool').toLowerCase().trim();
    }

    setAutoApprove(enabled: boolean): void {
        this.autoApprove = enabled;
        this.logger.info(`Auto-approve ${enabled ? 'enabled' : 'disabled'}`);
    }

    isAutoApprove(): boolean {
        return this.autoApprove || vscode.workspace.getConfiguration('hermes').get<boolean>('autoApprovePermissions', false);
    }

    private pickAllowOptionId(request: PermissionRequest): string {
        if (request.options && request.options.length > 0) {
            const first = request.options[0];
            if (typeof first === 'string') {
                return (request.options as string[]).find((o) => o.toLowerCase().includes('allow')) || first;
            }
            const allowOpt =
                (request.options as ACPPermissionOption[]).find(
                    (o) =>
                        (o.kind && o.kind.startsWith('allow')) ||
                        (o.optionId && o.optionId.startsWith('allow'))
                ) || request.options[0];
            return (allowOpt as ACPPermissionOption).optionId || 'allow_once';
        }
        return 'allow_once';
    }

    async handleRequest(request: PermissionRequest): Promise<string> {
        const reqKey = String(request.requestId || request.id || `perm-${Date.now()}`);
        this.pendingRequests.set(reqKey, request);

        const scopeKey = this.getScopeKey(request);
        if (this.isAutoApprove() || this.sessionAllowedKeys.has(scopeKey)) {
            this.logger.info('Auto-approving permission request', reqKey);
            this.pendingRequests.delete(reqKey);
            return this.pickAllowOptionId(request);
        }

        // Prefer interactive full-width inline Diff/Approval card inside Chat Timeline when available
        if (this.inlineApprovalHandler) {
            try {
                const inlineDecision = await this.inlineApprovalHandler(request, reqKey);
                if (inlineDecision !== null) {
                    this.pendingRequests.delete(reqKey);
                    if (inlineDecision === 'allow_session') {
                        this.sessionAllowedKeys.add(scopeKey);
                        return this.pickAllowOptionId(request);
                    }
                    if (inlineDecision === 'allow_once' || inlineDecision === 'approve') {
                        return this.pickAllowOptionId(request);
                    }
                    return inlineDecision;
                }
            } catch (err) {
                this.logger.warn('Inline permission handler failed, falling back to VS Code prompt:', err);
            }
        }

        const toolCall = request.toolCall || ({} as any);
        const title = toolCall.title || toolCall.name || toolCall.kind || 'Tool Operation';
        const message = `Hermes Agent Permission: ${title}`;
        const detail = this.formatToolCallDetail(toolCall);

        const buttons: Array<{ title: string; value: string }> = (request.options || []).map((opt: any) => {
            if (typeof opt === 'string') {
                return {
                    title: opt.charAt(0).toUpperCase() + opt.slice(1).replace(/_/g, ' '),
                    value: opt
                };
            }
            return {
                title: opt.name || opt.title || (opt.optionId ? opt.optionId.charAt(0).toUpperCase() + opt.optionId.slice(1).replace(/_/g, ' ') : 'Allow'),
                value: opt.optionId || opt.id || 'allow_once'
            };
        });

        if (buttons.length === 0) {
            buttons.push(
                { title: 'Allow', value: 'allow_once' },
                { title: 'Deny', value: 'deny' }
            );
        }

        const selectedTitle = await vscode.window.showInformationMessage(
            message,
            { detail, modal: false },
            ...buttons.map(b => b.title)
        );

        this.pendingRequests.delete(reqKey);
        const chosen = buttons.find(b => b.title === selectedTitle);
        return chosen ? chosen.value : 'deny';
    }

    private formatToolCallDetail(toolCall: any): string {
        const parts: string[] = [];

        if (toolCall.title) {
            parts.push(`Action: ${toolCall.title}`);
        } else if (toolCall.name) {
            parts.push(`Tool: ${toolCall.name} (${toolCall.kind || 'tool'})`);
        }

        const raw = toolCall.rawInput || toolCall.raw_input || toolCall.args;
        if (raw) {
            if (raw.tool) {
                parts.push(`Tool: ${raw.tool}`);
            }
            if (raw.arguments?.path) {
                parts.push(`Target: ${raw.arguments.path}`);
            } else if (raw.path) {
                parts.push(`Target: ${raw.path}`);
            }
            if (raw.command) {
                parts.push(`Command: ${raw.command}`);
            }
        }

        return parts.join('\n');
    }

    getPendingRequests(): PermissionRequest[] {
        return Array.from(this.pendingRequests.values());
    }

    cancelRequest(requestId: string): void {
        this.pendingRequests.delete(requestId);
    }

    cancelAllPending(): string[] {
        const ids = Array.from(this.pendingRequests.keys());
        this.pendingRequests.clear();
        return ids;
    }

    clear(): void {
        this.pendingRequests.clear();
        this.sessionAllowedKeys.clear();
    }
}
