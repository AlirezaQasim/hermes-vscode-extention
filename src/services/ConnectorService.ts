import { spawn, type ChildProcess } from 'child_process';
import type { Logger } from '../utils/logger';
import { getHermesCliPath } from '../utils/hermesPaths';
import { sanitizeChildEnv } from './PluginService';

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

export interface ConnectorListResult {
    connectors: ConnectorInfo[];
    authRequired?: boolean | undefined;
    error?: string | undefined;
}

const SAFE_CONNECTOR_SLUG = /^[a-z0-9][a-z0-9_-]{0,48}$/i;
const SAFE_ALIAS_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;

/**
 * Drives the official `hermes connectors` CLI directly — zero hardcoding, zero separate DB.
 * OAuth sign-in uses Hermes's native connect URL + 2s polling (no local HTTP callback server needed).
 */
export class ConnectorService {
    private logger: Logger;
    private activeConnectProc: ChildProcess | null = null;
    private activeConnectApp: string | null = null;

    constructor(logger: Logger) {
        this.logger = logger;
    }

    public isValidSlug(app: string): boolean {
        return SAFE_CONNECTOR_SLUG.test((app || '').trim());
    }

    public isValidAlias(alias: string): boolean {
        return SAFE_ALIAS_RE.test((alias || '').trim());
    }

    private runCli(args: string[], configuredCommand?: string, timeoutMs = 15000): Promise<{ code: number; stdout: string; stderr: string }> {
        const exe = getHermesCliPath(configuredCommand);
        return new Promise((resolve) => {
            try {
                const cp = spawn(exe, args, {
                    env: sanitizeChildEnv(),
                    windowsHide: true,
                    shell: process.platform === 'win32' && exe.toLowerCase().endsWith('.cmd')
                });
                let stdout = '';
                let stderr = '';
                const timer = setTimeout(() => {
                    try { cp.kill(); } catch {}
                    resolve({ code: -1, stdout, stderr: (stderr + '\nCommand timed out.').trim() });
                }, timeoutMs);
                cp.stdout?.on('data', (d) => { stdout += d.toString('utf8'); });
                cp.stderr?.on('data', (d) => { stderr += d.toString('utf8'); });
                cp.on('close', (code) => {
                    clearTimeout(timer);
                    resolve({ code: code ?? -1, stdout, stderr });
                });
                cp.on('error', (err) => {
                    clearTimeout(timer);
                    resolve({ code: -1, stdout, stderr: err.message });
                });
            } catch (err: any) {
                resolve({ code: -1, stdout: '', stderr: err?.message || 'Failed to spawn Hermes CLI' });
            }
        });
    }

    /** Parse stdout of `hermes connectors list` (format in hermes_cli/connectors_cmd.py: `<app>  connected|not connected[, off for this agent]`). */
    public parseConnectorsList(stdout: string): ConnectorInfo[] {
        const out: ConnectorInfo[] = [];
        for (const rawLine of (stdout || '').split(/\r?\n/)) {
            const line = rawLine.trim();
            if (!line || line.startsWith('No connectors are available')) continue;
            const match = line.match(/^([a-z0-9_-]+)\s{2,}(.+)$/i);
            if (!match || !match[1] || !match[2]) continue;
            const name = match[1].toLowerCase();
            const stateText = match[2].toLowerCase();
            const connected = stateText.startsWith('connected');
            const enabledForAgent = !stateText.includes('off for this agent');
            out.push({ name, connected, enabledForAgent, accounts: [] });
        }
        return out.sort((a, b) => {
            if (a.connected !== b.connected) return a.connected ? -1 : 1;
            return a.name.localeCompare(b.name);
        });
    }

    /** Parse stdout of `hermes connectors accounts` (`<app>  <name>  <status>`). */
    public parseConnectorAccounts(stdout: string): ConnectorAccountInfo[] {
        const out: ConnectorAccountInfo[] = [];
        for (const rawLine of (stdout || '').split(/\r?\n/)) {
            const line = rawLine.trim();
            if (!line || line.startsWith('You have no ') || /\d+\s+retired/i.test(line)) continue;
            const parts = line.split(/\s{2,}/).map((p) => p.trim()).filter(Boolean);
            if (parts.length < 3) continue;
            const app = parts[0]!.toLowerCase();
            const name = parts[1]!;
            const statusRaw = parts[2]!;
            out.push({
                app,
                name,
                status: statusRaw.replace(/\s*\(retired\)\s*$/i, '').trim(),
                retired: /\(retired\)/i.test(statusRaw)
            });
        }
        return out;
    }

    public async listConnectors(configuredCommand?: string): Promise<ConnectorListResult> {
        const [listRes, accRes] = await Promise.all([
            this.runCli(['connectors', 'list'], configuredCommand, 15000),
            this.runCli(['connectors', 'accounts'], configuredCommand, 15000)
        ]);
        const combinedErr = `${listRes.stderr}\n${listRes.stdout}`.toLowerCase();
        const authRequired = combinedErr.includes('hermes auth upgrade')
            || combinedErr.includes('sign in')
            || combinedErr.includes('not authenticated')
            || listRes.code === 3;

        if (listRes.code !== 0 && !listRes.stdout.trim()) {
            return {
                connectors: [],
                authRequired,
                error: (listRes.stderr || listRes.stdout || 'Failed to query Hermes connectors').trim().slice(0, 400)
            };
        }

        const connectors = this.parseConnectorsList(listRes.stdout);
        const accounts = accRes.code === 0 ? this.parseConnectorAccounts(accRes.stdout) : [];
        const byApp = new Map<string, ConnectorAccountInfo[]>();
        for (const acc of accounts) {
            const bucket = byApp.get(acc.app) || [];
            bucket.push(acc);
            byApp.set(acc.app, bucket);
        }
        for (const conn of connectors) {
            conn.accounts = byApp.get(conn.name) || [];
        }
        return { connectors, authRequired: authRequired || undefined };
    }

    public async setConnectorEnabled(app: string, enabled: boolean, configuredCommand?: string): Promise<{ success: boolean; output: string }> {
        const clean = (app || '').trim().toLowerCase();
        if (!this.isValidSlug(clean)) {
            return { success: false, output: 'Invalid connector name.' };
        }
        const res = await this.runCli(['connectors', enabled ? 'enable' : 'disable', clean], configuredCommand, 15000);
        return { success: res.code === 0, output: (res.stdout || res.stderr || '').trim().slice(0, 600) };
    }

    public async disconnectAccount(app: string, alias?: string, configuredCommand?: string): Promise<{ success: boolean; output: string }> {
        const clean = (app || '').trim().toLowerCase();
        if (!this.isValidSlug(clean)) {
            return { success: false, output: 'Invalid connector name.' };
        }
        const args = ['connectors', 'disconnect', clean, '--yes'];
        if (alias && alias.trim()) {
            const cleanAlias = alias.trim().toLowerCase();
            if (!this.isValidAlias(cleanAlias)) {
                return { success: false, output: 'Invalid account alias.' };
            }
            args.push('--alias', cleanAlias);
        }
        const res = await this.runCli(args, configuredCommand, 20000);
        return { success: res.code === 0, output: (res.stdout || res.stderr || '').trim().slice(0, 600) };
    }

    public startConnectFlow(
        app: string,
        options: {
            alias?: string | undefined;
            configuredCommand?: string | undefined;
            onAuthUrl: (url: string) => void;
            onComplete: (result: { app: string; success: boolean; output: string; authUrl?: string | undefined }) => void;
        }
    ): { started: boolean; error?: string | undefined } {
        const clean = (app || '').trim().toLowerCase();
        if (!this.isValidSlug(clean)) {
            return { started: false, error: 'Invalid connector name.' };
        }
        const args = ['connectors', 'connect', clean];
        if (options.alias && options.alias.trim()) {
            const cleanAlias = options.alias.trim().toLowerCase();
            if (!this.isValidAlias(cleanAlias)) {
                return { started: false, error: 'Invalid account alias (lowercase letters, digits, hyphens, max 32).' };
            }
            args.push('--alias', cleanAlias);
        }

        this.cancelConnectFlow();

        const exe = getHermesCliPath(options.configuredCommand);
        try {
            const cp = spawn(exe, args, {
                env: sanitizeChildEnv(),
                windowsHide: true,
                shell: process.platform === 'win32' && exe.toLowerCase().endsWith('.cmd')
            });
            this.activeConnectProc = cp;
            this.activeConnectApp = clean;

            let stdout = '';
            let stderr = '';
            let emittedUrl: string | undefined;

            const tryExtractUrl = (chunk: string) => {
                if (emittedUrl) return;
                const match = chunk.match(/https:\/\/[^\s"'<>]+/i);
                if (match && match[0]) {
                    try {
                        const parsed = new URL(match[0]);
                        if (parsed.protocol === 'https:') {
                            emittedUrl = parsed.toString();
                            options.onAuthUrl(emittedUrl);
                        }
                    } catch {
                        // ignore invalid URL
                    }
                }
            };

            const timer = setTimeout(() => {
                if (this.activeConnectProc === cp) {
                    this.cancelConnectFlow();
                }
            }, 180_000);

            cp.stdout?.on('data', (d) => {
                const text = d.toString('utf8');
                stdout += text;
                tryExtractUrl(text);
            });
            cp.stderr?.on('data', (d) => {
                const text = d.toString('utf8');
                stderr += text;
                tryExtractUrl(text);
            });
            cp.on('close', (code) => {
                clearTimeout(timer);
                if (this.activeConnectProc === cp) {
                    this.activeConnectProc = null;
                    this.activeConnectApp = null;
                }
                options.onComplete({
                    app: clean,
                    success: code === 0,
                    output: (stdout || stderr || '').trim().slice(0, 600),
                    authUrl: emittedUrl
                });
            });
            cp.on('error', (err) => {
                clearTimeout(timer);
                if (this.activeConnectProc === cp) {
                    this.activeConnectProc = null;
                    this.activeConnectApp = null;
                }
                this.logger.warn(`Connector connect error for ${clean}:`, err);
                options.onComplete({
                    app: clean,
                    success: false,
                    output: err.message
                });
            });
            return { started: true };
        } catch (err: any) {
            return { started: false, error: err?.message || 'Failed to spawn Hermes CLI' };
        }
    }

    public cancelConnectFlow(): boolean {
        if (!this.activeConnectProc) return false;
        const proc = this.activeConnectProc;
        this.activeConnectProc = null;
        this.activeConnectApp = null;
        try {
            proc.kill('SIGTERM');
        } catch {
            try { proc.kill(); } catch {}
        }
        return true;
    }

    public getActiveConnectApp(): string | null {
        return this.activeConnectApp;
    }

    public dispose(): void {
        this.cancelConnectFlow();
    }
}
