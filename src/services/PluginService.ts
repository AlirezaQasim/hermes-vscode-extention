import { EventEmitter } from 'events';
import { spawn } from 'child_process';
import * as fs from 'fs';
import * as https from 'https';
import * as path from 'path';
import type { Logger } from '../utils/logger';
import { getHermesCliPath, getHermesHome } from '../utils/hermesPaths';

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

export interface SystemStatusInfo {
    hermesVersion?: string | undefined;
    configFormat?: string | undefined;
    hermesHome: string;
    acpAvailable: boolean;
    chromiumAvailable: boolean;
    cuaDriverVersion?: string | undefined;
    nodeVersion?: string | undefined;
    anydocReady?: boolean | undefined;
    nemoRelayReady?: boolean | undefined;
    pluginsCount: number;
}

// Verified from hermes_cli/plugin_catalog.py (LIVE_CATALOG_URLS & _LIVE_CATALOG_HOSTS)
export const PLUGIN_CATALOG_URLS = [
    'https://hermes-assets.nousresearch.com/api/plugin-catalog.json',
    'https://hermes-agent.nousresearch.com/docs/api/plugin-catalog.json'
] as const;
export const PLUGIN_CATALOG_URL = PLUGIN_CATALOG_URLS[0];
export const ALLOWED_CATALOG_HOSTS = new Set<string>([
    'hermes-assets.nousresearch.com',
    'hermes-agent.nousresearch.com',
    'nousresearch.github.io'
]);
export const MAX_CATALOG_BYTES = 16 * 1024 * 1024; // Official doc passed 2 MiB on 2026-11-09
const MAX_REDIRECTS = 5;
const SAFE_PLUGIN_NAME = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,80}$/;

export function isAllowedCatalogUrl(rawUrl: string): boolean {
    try {
        const parsed = new URL(rawUrl);
        return parsed.protocol === 'https:' && ALLOWED_CATALOG_HOSTS.has(parsed.hostname.toLowerCase());
    } catch {
        return false;
    }
}

export function sanitizeHttpsUrl(raw: unknown): string | undefined {
    if (typeof raw !== 'string' || !raw.trim()) return undefined;
    try {
        const parsed = new URL(raw.trim());
        return parsed.protocol === 'https:' ? parsed.toString() : undefined;
    } catch {
        return undefined;
    }
}

export function sanitizeChildEnv(baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
    const clean: NodeJS.ProcessEnv = { ...baseEnv };
    delete clean.VSCODE_IPC_HOOK;
    delete clean.VSCODE_GIT_ASKPASS_NODE;
    delete clean.VSCODE_GIT_ASKPASS_MAIN;
    return clean;
}

export class PluginService extends EventEmitter {
    private logger: Logger;
    private watcher: fs.FSWatcher | null = null;
    private debounceTimer: NodeJS.Timeout | null = null;
    private catalogEtag: string | null = null;
    private cachedCatalogEntries: any[] | null = null;
    private lastCatalogFetchAt = 0;

    constructor(logger: Logger) {
        super();
        this.logger = logger;
    }

    public getPluginsDir(): string {
        return path.join(getHermesHome(), 'plugins');
    }

    public startWatcher(): void {
        if (this.watcher) return;
        const dir = this.getPluginsDir();
        if (!fs.existsSync(dir)) return;
        try {
            this.watcher = fs.watch(dir, () => {
                if (this.debounceTimer) clearTimeout(this.debounceTimer);
                this.debounceTimer = setTimeout(() => {
                    this.emit('pluginsChanged');
                }, 250);
            });
            this.watcher.on('error', (err) => this.logger.warn('PluginService watcher warning:', err));
        } catch {
            // Ignore watcher init error
        }
    }

    private readDisabledPlugins(): Set<string> {
        const disabled = new Set<string>();
        try {
            const cfgPath = path.join(getHermesHome(), 'config.yaml');
            if (!fs.existsSync(cfgPath)) return disabled;
            const text = fs.readFileSync(cfgPath, 'utf8');
            const m = text.match(/(?:^|\n)plugins:\s*\n([\s\S]*?)(?=\n[a-zA-Z_]|$)/);
            if (!m || !m[1]) return disabled;
            const block = m[1];
            const inline = block.match(/disabled:\s*\[([^\]]*)\]/);
            if (inline && inline[1]) {
                for (const item of inline[1].split(',')) {
                    const name = item.trim().replace(/^["']|["']$/g, '');
                    if (name) disabled.add(name);
                }
            } else {
                const listMatch = block.match(/disabled:\s*\r?\n((?:\s+-\s+[^\r\n]+\r?\n?)+)/);
                if (listMatch && listMatch[1]) {
                    for (const line of listMatch[1].split(/\r?\n/)) {
                        const nm = line.trim().replace(/^-\s+/, '').replace(/^["']|["']$/g, '').trim();
                        if (nm) disabled.add(nm);
                    }
                }
            }
        } catch {
            // Ignore config parse failure
        }
        return disabled;
    }

    private extractCatalogList(catalog: any): any[] {
        if (!catalog) return [];
        if (Array.isArray(catalog)) return catalog;
        if (Array.isArray(catalog.plugins)) return catalog.plugins;
        if (Array.isArray(catalog.entries)) return catalog.entries;
        if (typeof catalog === 'object') return Object.values(catalog);
        return [];
    }

    public async getPlugins(includeCatalog: boolean = false): Promise<{ plugins: PluginInfo[]; catalogError?: string | undefined; fromCache?: boolean | undefined }> {
        const pluginsDir = this.getPluginsDir();
        const resultMap = new Map<string, PluginInfo>();
        const disabled = this.readDisabledPlugins();
        let metadata: Record<string, any> = {};

        const metaPath = path.join(pluginsDir, '.install-metadata.json');
        if (fs.existsSync(metaPath)) {
            try {
                metadata = JSON.parse(await fs.promises.readFile(metaPath, 'utf8')) || {};
            } catch (err) {
                this.logger.warn('Failed to parse plugins .install-metadata.json:', err);
            }
        }

        if (fs.existsSync(pluginsDir)) {
            try {
                const entries = await fs.promises.readdir(pluginsDir, { withFileTypes: true });
                for (const ent of entries) {
                    if (!ent.isDirectory() || ent.name.startsWith('.')) continue;
                    const pName = ent.name;
                    const meta = metadata[pName] || {};
                    const rev = typeof meta.revision === 'string' ? meta.revision : undefined;
                    resultMap.set(pName, {
                        name: pName,
                        description: meta.description || meta.catalog?.description || '',
                        version: meta.version || (rev ? rev.slice(0, 7) : undefined),
                        tier: meta.catalog?.tier || 'local',
                        category: meta.catalog?.category || undefined,
                        repo: meta.catalog?.repo || '',
                        docsUrl: sanitizeHttpsUrl(meta.catalog?.docs_url),
                        source: meta.source || '',
                        installed: true,
                        enabled: !disabled.has(pName),
                        revision: rev,
                        path: path.join(pluginsDir, pName)
                    });
                }
            } catch (err) {
                this.logger.warn('Failed to scan plugins directory:', err);
            }
        }

        let catalogError: string | undefined;
        let fromCache: boolean | undefined;

        if (includeCatalog) {
            try {
                const fetched = await this.fetchCatalogWithMirrors();
                const list = fetched.entries;
                fromCache = fetched.fromCache;

                for (const entry of list) {
                    if (!entry || typeof entry !== 'object') continue;
                    const name = String(entry.name || entry.id || '').trim();
                    if (!name) continue;
                    const latestRev = typeof (entry.sha || entry.pin || entry.revision) === 'string'
                        ? String(entry.sha || entry.pin || entry.revision)
                        : '';
                    const installs = typeof entry.installs === 'number' && Number.isFinite(entry.installs) ? entry.installs : undefined;
                    const weeklyInstalls = typeof entry.weekly_installs === 'number' && Number.isFinite(entry.weekly_installs)
                        ? entry.weekly_installs
                        : (typeof entry.weeklyInstalls === 'number' && Number.isFinite(entry.weeklyInstalls) ? entry.weeklyInstalls : undefined);
                    const updatedAt = typeof (entry.updated_at || entry.updatedAt || entry.date || entry.added_at) === 'string'
                        ? String(entry.updated_at || entry.updatedAt || entry.date || entry.added_at)
                        : undefined;
                    const docsUrl = sanitizeHttpsUrl(entry.docs_url || entry.docsUrl || entry.homepage);

                    const existing = resultMap.get(name);
                    if (existing) {
                        existing.description = existing.description || entry.description || '';
                        existing.tier = existing.tier && existing.tier !== 'local' ? existing.tier : (entry.tier || 'official');
                        existing.category = existing.category || (typeof entry.category === 'string' ? entry.category : undefined);
                        existing.docsUrl = existing.docsUrl || docsUrl;
                        existing.installs = installs;
                        existing.weeklyInstalls = weeklyInstalls;
                        existing.updatedAt = updatedAt;
                        existing.latestRevision = latestRev || undefined;
                        if (latestRev && existing.revision && latestRev !== existing.revision) {
                            existing.updateAvailable = true;
                        }
                    } else {
                        resultMap.set(name, {
                            name,
                            description: typeof entry.description === 'string' ? entry.description : '',
                            version: typeof entry.version === 'string' ? entry.version : (latestRev ? latestRev.slice(0, 7) : undefined),
                            tier: typeof entry.tier === 'string' ? entry.tier : 'official',
                            category: typeof entry.category === 'string' ? entry.category : undefined,
                            repo: typeof entry.repo === 'string' ? entry.repo : '',
                            docsUrl,
                            source: typeof entry.source === 'string' ? entry.source : '',
                            installs,
                            weeklyInstalls,
                            updatedAt,
                            installed: false,
                            enabled: false,
                            latestRevision: latestRev || undefined
                        });
                    }
                }
            } catch (err: any) {
                catalogError = err?.message || 'Catalog fetch failed';
                this.logger.warn('Could not fetch Hermes plugin catalog:', err);
            }
        }

        const plugins = Array.from(resultMap.values()).sort((a, b) => {
            if (a.installed !== b.installed) return a.installed ? -1 : 1;
            const instDiff = (b.installs ?? b.weeklyInstalls ?? -1) - (a.installs ?? a.weeklyInstalls ?? -1);
            if (instDiff !== 0) return instDiff;
            return a.name.localeCompare(b.name);
        });

        return { plugins, catalogError, fromCache };
    }

    private async fetchCatalogWithMirrors(): Promise<{ entries: any[]; fromCache: boolean }> {
        // Short 60s in-memory throttle unless cache empty
        if (this.cachedCatalogEntries && Date.now() - this.lastCatalogFetchAt < 60_000) {
            return { entries: this.cachedCatalogEntries, fromCache: true };
        }
        let lastErr: Error | null = null;
        for (const url of PLUGIN_CATALOG_URLS) {
            try {
                const res = await this.fetchCatalogJson(url, 12000, this.catalogEtag, 0);
                if (res.notModified && this.cachedCatalogEntries) {
                    this.lastCatalogFetchAt = Date.now();
                    return { entries: this.cachedCatalogEntries, fromCache: true };
                }
                const entries = this.extractCatalogList(res.data);
                this.cachedCatalogEntries = entries;
                this.catalogEtag = res.etag || null;
                this.lastCatalogFetchAt = Date.now();
                return { entries, fromCache: false };
            } catch (err: any) {
                lastErr = err instanceof Error ? err : new Error(String(err));
            }
        }
        if (this.cachedCatalogEntries) {
            return { entries: this.cachedCatalogEntries, fromCache: true };
        }
        throw lastErr || new Error('All plugin catalog mirrors failed');
    }

    private fetchCatalogJson(
        url: string,
        timeoutMs: number,
        etag: string | null,
        redirectCount: number
    ): Promise<{ data?: any; etag?: string | undefined; notModified?: boolean }> {
        if (!isAllowedCatalogUrl(url)) {
            return Promise.reject(new Error(`Refused untrusted catalog host: ${url}`));
        }
        if (redirectCount > MAX_REDIRECTS) {
            return Promise.reject(new Error('Too many catalog redirects'));
        }
        return new Promise((resolve, reject) => {
            const headers: Record<string, string> = { 'User-Agent': 'Hermes-VSCode/1.0.6' };
            if (etag) headers['If-None-Match'] = etag;

            const req = https.get(url, { timeout: timeoutMs, headers }, (res) => {
                if (res.statusCode === 304) {
                    res.resume();
                    resolve({ notModified: true, etag: etag || undefined });
                    return;
                }
                if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                    const nextUrl = new URL(res.headers.location, url).toString();
                    res.resume();
                    this.fetchCatalogJson(nextUrl, timeoutMs, etag, redirectCount + 1).then(resolve).catch(reject);
                    return;
                }
                if (res.statusCode !== 200) {
                    res.resume();
                    reject(new Error(`HTTP ${res.statusCode}`));
                    return;
                }
                const chunks: Buffer[] = [];
                let totalBytes = 0;
                res.on('data', (chunk: Buffer) => {
                    totalBytes += chunk.length;
                    if (totalBytes > MAX_CATALOG_BYTES) {
                        req.destroy(new Error(`Catalog response exceeded ${MAX_CATALOG_BYTES} bytes`));
                        return;
                    }
                    chunks.push(chunk);
                });
                res.on('end', () => {
                    try {
                        const raw = Buffer.concat(chunks).toString('utf8');
                        const respEtag = typeof res.headers.etag === 'string' ? res.headers.etag : undefined;
                        resolve({ data: JSON.parse(raw), etag: respEtag });
                    } catch (e) {
                        reject(e);
                    }
                });
            });
            req.on('timeout', () => req.destroy(new Error('Catalog timeout')));
            req.on('error', reject);
        });
    }

    public async runPluginAction(
        action: 'install' | 'update' | 'enable' | 'disable' | 'remove',
        name: string,
        configuredCommand?: string
    ): Promise<{ success: boolean; output: string }> {
        const cleanName = (name || '').trim();
        if (!SAFE_PLUGIN_NAME.test(cleanName)) {
            return { success: false, output: 'Invalid plugin name.' };
        }
        const subCmd = action === 'remove' ? 'uninstall' : action;
        const exe = getHermesCliPath(configuredCommand);
        const args = ['plugins', subCmd, cleanName];
        if (subCmd === 'uninstall') {
            args.push('--yes');
        }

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
                    resolve({ success: false, output: 'Plugin command timed out.' });
                }, 45000);
                cp.stdout?.on('data', (d) => { stdout += d.toString('utf8'); });
                cp.stderr?.on('data', (d) => { stderr += d.toString('utf8'); });
                cp.on('close', (code) => {
                    clearTimeout(timer);
                    this.emit('pluginsChanged');
                    resolve({
                        success: code === 0,
                        output: (stdout || stderr || '').trim().slice(0, 800)
                    });
                });
                cp.on('error', (err) => {
                    clearTimeout(timer);
                    resolve({ success: false, output: err.message });
                });
            } catch (err: any) {
                resolve({ success: false, output: err?.message || 'Failed to spawn Hermes CLI' });
            }
        });
    }

    public async getSystemStatus(): Promise<SystemStatusInfo> {
        const hermesHome = getHermesHome();
        let hermesVersion: string | undefined;
        let configFormat: string | undefined;
        let chromiumAvailable = false;
        let cuaDriverVersion: string | undefined;
        let nodeVersion: string | undefined;
        let pluginsCount = 0;

        try {
            const stampPath = path.join(hermesHome, 'hermes-agent', 'install-stamp.json');
            if (fs.existsSync(stampPath)) {
                const stamp = JSON.parse(await fs.promises.readFile(stampPath, 'utf8'));
                hermesVersion = stamp.displayVersion || stamp.baseVersion || undefined;
            }
        } catch {
            // ignore
        }

        try {
            const factsPath = path.join(hermesHome, 'tools', 'facts.json');
            if (fs.existsSync(factsPath)) {
                const facts = JSON.parse(await fs.promises.readFile(factsPath, 'utf8'));
                const pkgs = facts.packages || {};
                chromiumAvailable = Boolean(pkgs.chromium?.entry);
                cuaDriverVersion = pkgs['cua-driver']?.version || undefined;
                nodeVersion = pkgs.node?.version || undefined;
            }
        } catch {
            // ignore
        }

        try {
            const cfgPath = path.join(hermesHome, 'config.yaml');
            if (fs.existsSync(cfgPath)) {
                const cfg = await fs.promises.readFile(cfgPath, 'utf8');
                const vm = cfg.match(/^\s*_?config_version:\s*['"]?([^\r\n'"]+)/m);
                if (vm && vm[1]) configFormat = `v${vm[1].replace(/^v/i, '')}`;
            }
        } catch {
            // ignore
        }

        const acpAvailable = fs.existsSync(path.join(hermesHome, 'bin', 'hermes-acp.exe'))
            || fs.existsSync(path.join(hermesHome, 'bin', 'hermes-acp.cmd'))
            || fs.existsSync(path.join(hermesHome, 'hermes-agent', 'acp_adapter', 'entry.py'));

        let anydocReady = false;
        let nemoRelayReady = false;
        try {
            const pyProjPath = path.join(hermesHome, 'hermes-agent', 'pyproject.toml');
            if (fs.existsSync(pyProjPath)) {
                const pyProj = await fs.promises.readFile(pyProjPath, 'utf8');
                anydocReady = pyProj.includes('firecrawl-anydoc');
                nemoRelayReady = pyProj.includes('nemo-relay');
            }
        } catch {
            // ignore
        }

        try {
            const pDir = this.getPluginsDir();
            if (fs.existsSync(pDir)) {
                pluginsCount = (await fs.promises.readdir(pDir, { withFileTypes: true }))
                    .filter(e => e.isDirectory() && !e.name.startsWith('.')).length;
            }
        } catch {
            // ignore
        }

        return {
            hermesVersion,
            configFormat,
            hermesHome,
            acpAvailable,
            chromiumAvailable,
            cuaDriverVersion,
            nodeVersion,
            anydocReady,
            nemoRelayReady,
            pluginsCount
        };
    }

    public dispose(): void {
        if (this.watcher) {
            this.watcher.close();
            this.watcher = null;
        }
        if (this.debounceTimer) {
            clearTimeout(this.debounceTimer);
            this.debounceTimer = null;
        }
        this.removeAllListeners();
    }
}
