import { spawn } from 'child_process';
import * as fs from 'fs';
import * as https from 'https';
import * as path from 'path';
import type { Logger } from '../utils/logger';
import { getHermesCliPath, getHermesHome } from '../utils/hermesPaths';
import { isAllowedCatalogUrl, MAX_CATALOG_BYTES, sanitizeChildEnv, sanitizeHttpsUrl } from './PluginService';

// Verified from tools/skills_hub_search.py (HERMES_INDEX_URLS)
export const SKILLS_INDEX_URLS = [
    'https://hermes-assets.nousresearch.com/api/skills-index.json',
    'https://hermes-agent.nousresearch.com/docs/api/skills-index.json'
] as const;

const MAX_REDIRECTS = 5;
const SAFE_SKILL_IDENTIFIER = /^[a-zA-Z0-9][a-zA-Z0-9._/:+-]{0,180}$/;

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

export interface SkillsMarketplaceResponse {
    skills: MarketplaceSkillItem[];
    fromCache: boolean;
    error?: string | undefined;
}

export class MarketplaceService {
    private logger: Logger;
    private cachedItems: MarketplaceSkillItem[] | null = null;
    private cachedEtag: string | null = null;
    private lastFetchAt = 0;

    constructor(logger: Logger) {
        this.logger = logger;
    }

    public normalizeSkillIdentifier(raw: string): string | null {
        const clean = (raw || '').trim();
        if (!clean || clean.includes('..') || !SAFE_SKILL_IDENTIFIER.test(clean)) {
            return null;
        }
        return clean;
    }

    public parseSkillsIndex(rawJson: any): MarketplaceSkillItem[] {
        const rawList: any[] = Array.isArray(rawJson)
            ? rawJson
            : (Array.isArray(rawJson?.skills)
                ? rawJson.skills
                : (Array.isArray(rawJson?.entries) ? rawJson.entries : []));

        const out: MarketplaceSkillItem[] = [];
        const seen = new Set<string>();

        for (const item of rawList) {
            if (!item || typeof item !== 'object') continue;
            const name = String(item.name || item.slug || '').trim();
            const identifier = String(item.identifier || item.id || item.install_id || item.path || name).trim();
            if (!name || !identifier || seen.has(identifier)) continue;
            seen.add(identifier);

            const extra = item.extra && typeof item.extra === 'object' ? item.extra : {};
            const installsRaw = item.installs ?? extra.installs;
            const weeklyRaw = item.weekly_installs ?? item.weeklyInstalls ?? extra.weekly_installs;

            out.push({
                name,
                identifier,
                description: typeof item.description === 'string' ? item.description : '',
                source: typeof item.source === 'string' ? item.source : undefined,
                trustLevel: typeof (item.trust_level || item.trustLevel || item.tier) === 'string'
                    ? String(item.trust_level || item.trustLevel || item.tier)
                    : undefined,
                category: typeof item.category === 'string' ? item.category : undefined,
                installs: typeof installsRaw === 'number' && Number.isFinite(installsRaw) ? installsRaw : undefined,
                weeklyInstalls: typeof weeklyRaw === 'number' && Number.isFinite(weeklyRaw) ? weeklyRaw : undefined,
                updatedAt: typeof (item.updated_at || item.updatedAt || item.date) === 'string'
                    ? String(item.updated_at || item.updatedAt || item.date)
                    : undefined,
                repoUrl: sanitizeHttpsUrl(item.repo_url || item.repoUrl || extra.repo_url),
                detailUrl: sanitizeHttpsUrl(item.detail_url || item.detailUrl || extra.detail_url)
            });
        }
        return out;
    }

    private readLocalHermesIndexFallback(): MarketplaceSkillItem[] | null {
        const candidates = [
            path.join(getHermesHome(), 'skills', '.hub', 'index-cache', 'hermes-index.json'),
            path.join(getHermesHome(), 'skills', '.hub', 'hermes-index.json')
        ];
        for (const p of candidates) {
            try {
                if (fs.existsSync(p)) {
                    const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
                    const items = this.parseSkillsIndex(parsed);
                    if (items.length > 0) return items;
                }
            } catch {
                // ignore malformed cache
            }
        }
        return null;
    }

    public async getSkillsMarketplace(forceRefresh = false): Promise<SkillsMarketplaceResponse> {
        if (!forceRefresh && this.cachedItems && Date.now() - this.lastFetchAt < 60_000) {
            return { skills: this.cachedItems, fromCache: true };
        }

        let lastErr: Error | null = null;
        for (const url of SKILLS_INDEX_URLS) {
            try {
                const res = await this.fetchIndexJson(url, 12000, forceRefresh ? null : this.cachedEtag, 0);
                if (res.notModified && this.cachedItems) {
                    this.lastFetchAt = Date.now();
                    return { skills: this.cachedItems, fromCache: true };
                }
                const items = this.parseSkillsIndex(res.data);
                this.cachedItems = items;
                this.cachedEtag = res.etag || null;
                this.lastFetchAt = Date.now();
                return { skills: items, fromCache: false };
            } catch (err: any) {
                lastErr = err instanceof Error ? err : new Error(String(err));
                this.logger.warn(`Skills index fetch failed (${url}):`, err);
            }
        }

        if (this.cachedItems) {
            return { skills: this.cachedItems, fromCache: true, error: lastErr?.message };
        }

        const diskFallback = this.readLocalHermesIndexFallback();
        if (diskFallback) {
            return { skills: diskFallback, fromCache: true, error: lastErr?.message };
        }

        return {
            skills: [],
            fromCache: false,
            error: lastErr?.message || 'Unable to reach Hermes skills marketplace'
        };
    }

    private fetchIndexJson(
        url: string,
        timeoutMs: number,
        etag: string | null,
        redirectCount: number
    ): Promise<{ data?: any; etag?: string | undefined; notModified?: boolean }> {
        if (!isAllowedCatalogUrl(url)) {
            return Promise.reject(new Error(`Refused untrusted skills index host: ${url}`));
        }
        if (redirectCount > MAX_REDIRECTS) {
            return Promise.reject(new Error('Too many redirects'));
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
                    this.fetchIndexJson(nextUrl, timeoutMs, etag, redirectCount + 1).then(resolve).catch(reject);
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
                        req.destroy(new Error(`Skills index exceeded ${MAX_CATALOG_BYTES} bytes`));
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
            req.on('timeout', () => req.destroy(new Error('Skills index timeout')));
            req.on('error', reject);
        });
    }

    public async installMarketplaceSkill(
        identifier: string,
        configuredCommand?: string
    ): Promise<{ success: boolean; output: string }> {
        const safeId = this.normalizeSkillIdentifier(identifier);
        if (!safeId) {
            return { success: false, output: 'Invalid skill identifier.' };
        }
        const exe = getHermesCliPath(configuredCommand);
        const args = ['skills', 'install', safeId, '--yes'];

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
                    resolve({ success: false, output: 'Skill install timed out.' });
                }, 60000);
                cp.stdout?.on('data', (d) => { stdout += d.toString('utf8'); });
                cp.stderr?.on('data', (d) => { stderr += d.toString('utf8'); });
                cp.on('close', (code) => {
                    clearTimeout(timer);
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
}
