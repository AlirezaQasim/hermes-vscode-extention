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
    repo?: string | undefined;
    source?: string | undefined;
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

export const PLUGIN_CATALOG_URL = 'https://hermes-assets.nousresearch.com/api/plugin-catalog.json';
const SAFE_PLUGIN_NAME = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,80}$/;

export function sanitizeChildEnv(baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
    const clean: NodeJS.ProcessEnv = { ...baseEnv };
    // Avoid accidentally leaking arbitrary VS Code session secrets into plugin helpers
    delete clean.VSCODE_IPC_HOOK;
    delete clean.VSCODE_GIT_ASKPASS_NODE;
    delete clean.VSCODE_GIT_ASKPASS_MAIN;
    return clean;
}

export class PluginService extends EventEmitter {
    private logger: Logger;
    private watcher: fs.FSWatcher | null = null;
    private debounceTimer: NodeJS.Timeout | null = null;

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
            const dm = block.match(/disabled:\s*\[([^\]]*)\]/);
            if (dm && dm[1]) {
                for (const item of dm[1].split(',')) {
                    const name = item.trim().replace(/^["']|["']$/g, '');
                    if (name) disabled.add(name);
                }
            }
        } catch {
            // Ignore config parse failure
        }
        return disabled;
    }

    public async getPlugins(includeCatalog: boolean = false): Promise<{ plugins: PluginInfo[]; catalogError?: string | undefined }> {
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
                        repo: meta.catalog?.repo || '',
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
        if (includeCatalog) {
            try {
                const catalog = await this.fetchCatalogJson(PLUGIN_CATALOG_URL, 5000);
                const list: any[] = Array.isArray(catalog)
                    ? catalog
                    : (Array.isArray(catalog?.plugins) ? catalog.plugins : Object.values(catalog || {}));

                for (const entry of list) {
                    if (!entry || typeof entry !== 'object') continue;
                    const name = String(entry.name || entry.id || '').trim();
                    if (!name) continue;
                    const latestRev = entry.sha || entry.pin || entry.revision || '';
                    const existing = resultMap.get(name);
                    if (existing) {
                        existing.description = existing.description || entry.description || '';
                        existing.tier = existing.tier || entry.tier || 'official';
                        existing.latestRevision = latestRev || undefined;
                        if (latestRev && existing.revision && latestRev !== existing.revision) {
                            existing.updateAvailable = true;
                        }
                    } else {
                        resultMap.set(name, {
                            name,
                            description: entry.description || '',
                            version: entry.version || (latestRev ? String(latestRev).slice(0, 7) : undefined),
                            tier: entry.tier || 'official',
                            repo: entry.repo || '',
                            source: entry.source || '',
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
            return a.name.localeCompare(b.name);
        });

        return { plugins, catalogError };
    }

    private fetchCatalogJson(url: string, timeoutMs: number): Promise<any> {
        return new Promise((resolve, reject) => {
            const req = https.get(url, { timeout: timeoutMs, headers: { 'User-Agent': 'Hermes-VSCode/1.0.5' } }, (res) => {
                if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                    res.resume();
                    this.fetchCatalogJson(res.headers.location, timeoutMs).then(resolve).catch(reject);
                    return;
                }
                if (res.statusCode !== 200) {
                    res.resume();
                    reject(new Error(`HTTP ${res.statusCode}`));
                    return;
                }
                let raw = '';
                res.setEncoding('utf8');
                res.on('data', (chunk) => {
                    raw += chunk;
                    if (raw.length > 2 * 1024 * 1024) {
                        req.destroy(new Error('Catalog response too large'));
                    }
                });
                res.on('end', () => {
                    try {
                        resolve(JSON.parse(raw));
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

    /**
     * Reads Hermes Core v1.1.0+ runtime status strictly from shared disk metadata.
     */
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
                const vm = cfg.match(/^\s*config_version:\s*['"]?([^\r\n'"]+)/m);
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
