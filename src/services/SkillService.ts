import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as path from 'path';
import type { Logger } from '../utils/logger';
import { getHermesHome } from '../utils/hermesPaths';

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

const SLUG_PATTERN = /^[a-z0-9][a-z0-9-_]{0,63}$/i;

export class SkillService extends EventEmitter {
    private logger: Logger;
    private watcher: fs.FSWatcher | null = null;
    private debounceTimer: NodeJS.Timeout | null = null;

    constructor(logger: Logger) {
        super();
        this.logger = logger;
    }

    public getSkillsDir(): string {
        return path.join(getHermesHome(), 'skills');
    }

    /** Ensure a path resolves strictly inside `<hermesHome>/skills/` to block path traversal. */
    private assertInsideSkillsDir(targetPath: string): string {
        const root = path.resolve(this.getSkillsDir());
        const resolved = path.resolve(targetPath);
        const normRoot = process.platform === 'win32' ? root.toLowerCase() : root;
        const normTarget = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
        if (normTarget !== normRoot && !normTarget.startsWith(normRoot + path.sep)) {
            throw new Error(`Invalid skill path outside Hermes skills directory: ${targetPath}`);
        }
        return resolved;
    }

    private sanitizeSlug(raw: string, fallback?: string): string {
        const cleaned = (raw || '').trim().toLowerCase().replace(/[^a-z0-9-_]+/g, '-').replace(/^-+|-+$/g, '');
        if (cleaned && SLUG_PATTERN.test(cleaned)) {
            return cleaned;
        }
        if (fallback) return fallback;
        throw new Error('Invalid skill slug. Use letters, numbers, hyphens, or underscores.');
    }

    /**
     * Start lightweight filesystem watch for bidirectional sync with Hermes CLI / GUI.
     */
    public startWatcher(): void {
        if (this.watcher) return;
        const skillsDir = this.getSkillsDir();
        if (!fs.existsSync(skillsDir)) return;
        try {
            this.watcher = fs.watch(skillsDir, { recursive: true }, () => {
                if (this.debounceTimer) clearTimeout(this.debounceTimer);
                this.debounceTimer = setTimeout(() => {
                    this.emit('skillsChanged');
                }, 250);
            });
            this.watcher.on('error', (err) => this.logger.warn('SkillService watcher warning:', err));
        } catch (err) {
            this.logger.debug('Recursive fs.watch unavailable for skillsDir:', err);
        }
    }

    /**
     * Streams skills directly from shared Hermes SSD storage (`<hermesHome>/skills/`).
     * Zero separate database, zero stale duplication with CLI/GUI.
     */
    public async getSkills(filterQuery?: string): Promise<SkillInfo[]> {
        const skillsDir = this.getSkillsDir();
        if (!fs.existsSync(skillsDir)) {
            return [];
        }

        const curatedSkills = new Set<string>();
        const ledgerFile = path.join(skillsDir, '.curator_ledger.jsonl');
        if (fs.existsSync(ledgerFile)) {
            try {
                const ledgerContent = await fs.promises.readFile(ledgerFile, 'utf8');
                for (const line of ledgerContent.split(/\r?\n/)) {
                    const trimmed = line.trim();
                    if (!trimmed) continue;
                    try {
                        const entry = JSON.parse(trimmed);
                        const sName = entry.skill_name || entry.name;
                        if (sName) curatedSkills.add(sName);
                    } catch {
                        // Ignore malformed ledger entry
                    }
                }
            } catch (err) {
                this.logger.debug('Error reading skills ledger:', err);
            }
        }

        const bundledNames = new Set<string>();
        const bundledManifest = path.join(skillsDir, '.bundled_manifest');
        if (fs.existsSync(bundledManifest)) {
            try {
                const manifestText = await fs.promises.readFile(bundledManifest, 'utf8');
                for (const line of manifestText.split(/\r?\n/)) {
                    const key = line.trim().split(/[:=\s]/)[0];
                    if (key) bundledNames.add(key);
                }
            } catch {
                // Ignore manifest parse error
            }
        }

        const skills: SkillInfo[] = [];

        try {
            const catDirs = await fs.promises.readdir(skillsDir, { withFileTypes: true });
            for (const catDirent of catDirs) {
                if (!catDirent.isDirectory() || catDirent.name.startsWith('.')) continue;

                const category = catDirent.name;
                const catPath = path.join(skillsDir, category);

                let skillDirs: fs.Dirent[] = [];
                try {
                    skillDirs = await fs.promises.readdir(catPath, { withFileTypes: true });
                } catch {
                    continue;
                }

                for (const sDirent of skillDirs) {
                    if (!sDirent.isDirectory() || sDirent.name.startsWith('.')) continue;

                    const skillName = sDirent.name;
                    const sDirPath = path.join(catPath, skillName);
                    const skillFile = path.join(sDirPath, 'SKILL.md');

                    if (fs.existsSync(skillFile)) {
                        const meta = await this.extractSkillMetadata(skillFile);
                        const isLearned = curatedSkills.has(skillName);
                        const isCustom = meta.isCustom || category === 'custom' || (bundledNames.size > 0 && !bundledNames.has(skillName) && !bundledNames.has(`${category}/${skillName}`));
                        const isRevoked = meta.isRevoked;

                        if (filterQuery) {
                            const q = filterQuery.toLowerCase();
                            if (!skillName.toLowerCase().includes(q) &&
                                !category.toLowerCase().includes(q) &&
                                !(meta.description && meta.description.toLowerCase().includes(q))) {
                                continue;
                            }
                        }

                        skills.push({
                            name: skillName,
                            description: meta.description || 'Hermes Skill',
                            category,
                            path: skillFile,
                            dirPath: sDirPath,
                            isLearned,
                            isCustom,
                            isRevoked
                        });
                    }
                }
            }

            skills.sort((a, b) => {
                if (Boolean(a.isCustom) !== Boolean(b.isCustom)) return a.isCustom ? -1 : 1;
                if (Boolean(a.isLearned) !== Boolean(b.isLearned)) return a.isLearned ? -1 : 1;
                if (a.category !== b.category) return a.category.localeCompare(b.category);
                return a.name.localeCompare(b.name);
            });

            return skills;
        } catch (error) {
            this.logger.error('Failed to list skills directly from disk:', error);
            return [];
        }
    }

    public async readSkillContent(skillPath: string): Promise<{ description: string; body: string }> {
        const safePath = this.assertInsideSkillsDir(skillPath);
        const content = await fs.promises.readFile(safePath, 'utf8');
        const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
        if (!match) {
            return { description: '', body: content };
        }
        const fm = match[1] || '';
        const body = match[2] || '';
        const descLine = fm.split(/\r?\n/).find(l => l.trim().startsWith('description:'));
        let description = '';
        if (descLine) {
            description = descLine.trim().slice('description:'.length).trim().replace(/^["']|["']$/g, '');
        }
        return { description, body: body.trim() };
    }

    public async createSkill(name: string, category: string, description: string, body: string): Promise<SkillInfo> {
        const safeName = this.sanitizeSlug(name);
        const safeCategory = this.sanitizeSlug(category || 'custom', 'custom');
        const cleanDesc = (description || '').replace(/\r?\n/g, ' ').trim();
        const cleanBody = (body || '').trim();
        if (!cleanBody) {
            throw new Error('Skill instructions body is required.');
        }

        const dirPath = this.assertInsideSkillsDir(path.join(this.getSkillsDir(), safeCategory, safeName));
        const skillFile = path.join(dirPath, 'SKILL.md');
        await fs.promises.mkdir(dirPath, { recursive: true });

        const yamlDesc = JSON.stringify(cleanDesc || safeName);
        const content = [
            '---',
            `name: ${safeName}`,
            `description: ${yamlDesc}`,
            'origin: custom',
            '---',
            '',
            cleanBody,
            ''
        ].join('\n');

        await fs.promises.writeFile(skillFile, content, 'utf8');
        this.emit('skillsChanged');
        return {
            name: safeName,
            description: cleanDesc || safeName,
            category: safeCategory,
            path: skillFile,
            dirPath,
            isCustom: true,
            isLearned: false,
            isRevoked: false
        };
    }

    public async updateSkill(skillPath: string, description: string, body: string): Promise<boolean> {
        const safeFile = this.assertInsideSkillsDir(skillPath);
        if (!fs.existsSync(safeFile) || path.basename(safeFile) !== 'SKILL.md') {
            throw new Error('Skill file not found.');
        }
        const raw = await fs.promises.readFile(safeFile, 'utf8');
        const nameMatch = raw.match(/^\s*name:\s*(.+)$/m);
        const skillName = nameMatch && nameMatch[1] ? nameMatch[1].trim() : path.basename(path.dirname(safeFile));
        const cleanDesc = (description || '').replace(/\r?\n/g, ' ').trim();
        const cleanBody = (body || '').trim();
        if (!cleanBody) {
            throw new Error('Skill instructions body is required.');
        }

        const content = [
            '---',
            `name: ${skillName}`,
            `description: ${JSON.stringify(cleanDesc || skillName)}`,
            'origin: custom',
            '---',
            '',
            cleanBody,
            ''
        ].join('\n');

        await fs.promises.writeFile(safeFile, content, 'utf8');
        this.emit('skillsChanged');
        return true;
    }

    public async deleteSkill(skillPath: string): Promise<boolean> {
        const safeFile = this.assertInsideSkillsDir(skillPath);
        const skillDir = path.dirname(safeFile);
        const safeDir = this.assertInsideSkillsDir(skillDir);
        if (path.resolve(safeDir) === path.resolve(this.getSkillsDir())) {
            throw new Error('Refusing to delete the root skills directory.');
        }
        if (fs.existsSync(safeDir)) {
            await fs.promises.rm(safeDir, { recursive: true, force: true });
            this.emit('skillsChanged');
            return true;
        }
        return false;
    }

    private async extractSkillMetadata(skillFile: string): Promise<{ description: string | null; isCustom: boolean; isRevoked: boolean }> {
        let description: string | null = null;
        let isCustom = false;
        let isRevoked = false;
        try {
            const content = await fs.promises.readFile(skillFile, 'utf8');
            const lines = content.split(/\r?\n/);
            let inFrontmatter = false;

            for (const line of lines) {
                const t = line.trim();
                if (t === '---') {
                    if (!inFrontmatter) {
                        inFrontmatter = true;
                    } else {
                        break;
                    }
                    continue;
                }
                if (!inFrontmatter) continue;
                if (t.startsWith('description:')) {
                    let desc = t.slice('description:'.length).trim();
                    if ((desc.startsWith('"') && desc.endsWith('"')) || (desc.startsWith("'") && desc.endsWith("'"))) {
                        desc = desc.slice(1, -1);
                    }
                    description = desc;
                } else if (t === 'origin: custom' || t === 'author: user') {
                    isCustom = true;
                } else if (t === 'revoked: true' || t === 'enabled: false') {
                    isRevoked = true;
                }
            }
        } catch {
            // Ignore read errors
        }
        return { description, isCustom, isRevoked };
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
