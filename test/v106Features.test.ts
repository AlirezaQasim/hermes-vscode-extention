import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { en } from '../src/ui/webview/i18n/en';
import { fa } from '../src/ui/webview/i18n/fa';
import { ConfigService } from '../src/services/ConfigService';
import {
    MAX_CATALOG_BYTES,
    PLUGIN_CATALOG_URLS,
    isAllowedCatalogUrl,
    sanitizeHttpsUrl
} from '../src/services/PluginService';
import { MarketplaceService, SKILLS_INDEX_URLS } from '../src/services/MarketplaceService';
import { ConnectorService } from '../src/services/ConnectorService';
import { Logger } from '../src/utils/logger';

function makeTmpDir(): string {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-v106-test-'));
}

describe('v1.0.6 i18n parity', () => {
    it('keeps identical key sets between en and fa dictionaries', () => {
        const enKeys = Object.keys(en).sort();
        const faKeys = Object.keys(fa).sort();
        expect(enKeys.filter((k) => !(k in fa))).toEqual([]);
        expect(faKeys.filter((k) => !(k in en))).toEqual([]);
    });
});

describe('v1.0.6 ConfigService provider sanitization & install-stamp watcher', () => {
    let origHome: string | undefined;
    let tmpHome: string;
    let service: ConfigService;

    beforeEach(() => {
        origHome = process.env.HERMES_HOME;
        tmpHome = makeTmpDir();
        process.env.HERMES_HOME = tmpHome;
        service = new ConfigService(new Logger('TestConfigV106'));
    });

    afterEach(() => {
        service.dispose();
        if (origHome === undefined) delete process.env.HERMES_HOME;
        else process.env.HERMES_HOME = origHome;
        fs.rmSync(tmpHome, { recursive: true, force: true });
    });

    it('sanitizes malformed provider strings like "openrouter_api_mode: chat_completions" in fallback config', async () => {
        fs.writeFileSync(
            path.join(tmpHome, 'config.yaml'),
            'model:\n  default: z-ai/glm-5.3:free\n  provider: openrouter api_mode: chat_completions\n',
            'utf8'
        );
        const cfg = await service.getModelConfig();
        expect(cfg.current.provider).toBe('openrouter');
        expect(cfg.providers.some((p) => p.id.includes('api_mode'))).toBe(false);
    });

    it('emits hermesUpdated when install-stamp.json or cache files change', (done) => {
        const stampListener = jest.fn(() => {
            expect(stampListener).toHaveBeenCalledWith(expect.objectContaining({ filename: 'install-stamp.json' }));
            done();
        });
        service.on('hermesUpdated', stampListener);
        (service as any).onFileChanged('install-stamp.json');
    });
});

describe('v1.0.6 MarketplaceService & PluginService catalog guardrails', () => {
    it('enforces 16 MiB cap, official HTTPS mirrors, and safe URL sanitization', () => {
        expect(MAX_CATALOG_BYTES).toBe(16 * 1024 * 1024);
        expect(PLUGIN_CATALOG_URLS.length).toBeGreaterThanOrEqual(2);
        expect(SKILLS_INDEX_URLS.length).toBeGreaterThanOrEqual(2);

        expect(isAllowedCatalogUrl('https://hermes-assets.nousresearch.com/api/plugin-catalog.json')).toBe(true);
        expect(isAllowedCatalogUrl('https://hermes-agent.nousresearch.com/docs/api/skills-index.json')).toBe(true);
        expect(isAllowedCatalogUrl('https://nousresearch.github.io/hermes-agent/api/plugin-catalog.json')).toBe(true);
        expect(isAllowedCatalogUrl('http://hermes-assets.nousresearch.com/api/plugin-catalog.json')).toBe(false);
        expect(isAllowedCatalogUrl('https://evil.example.com/plugin-catalog.json')).toBe(false);

        expect(sanitizeHttpsUrl('javascript:alert(1)')).toBeUndefined();
        expect(sanitizeHttpsUrl('https://hermesagent.com/marketplace')).toBe('https://hermesagent.com/marketplace');
    });

    it('parses real skills-index.json shapes and validates install identifiers', () => {
        const mkt = new MarketplaceService(new Logger('TestMkt'));
        const items = mkt.parseSkillsIndex({
            skills: [
                {
                    name: 'pr-review',
                    identifier: 'openai/skills/pr-review',
                    description: 'Review PRs carefully',
                    trust_level: 'verified',
                    installs: 420,
                    updated_at: '2026-12-20',
                    repo_url: 'https://github.com/openai/skills'
                },
                {
                    name: 'dup',
                    identifier: 'openai/skills/pr-review',
                    description: 'Duplicate should be skipped'
                }
            ]
        });
        expect(items.length).toBe(1);
        expect(items[0]?.installs).toBe(420);
        expect(items[0]?.trustLevel).toBe('verified');

        expect(mkt.normalizeSkillIdentifier('openai/skills/pr-review')).toBe('openai/skills/pr-review');
        expect(mkt.normalizeSkillIdentifier('../escape')).toBeNull();
        expect(mkt.normalizeSkillIdentifier('bad; rm -rf /')).toBeNull();
        expect(mkt.normalizeSkillIdentifier('-flag')).toBeNull();
    });
});

describe('v1.0.6 ConnectorService parsing & input validation', () => {
    it('parses live hermes connectors list & accounts outputs and rejects shell injection', async () => {
        const svc = new ConnectorService(new Logger('TestConn'));
        const parsed = svc.parseConnectorsList(
            [
                'figma   connected',
                'github  connected, off for this agent',
                'notion  not connected'
            ].join('\n')
        );
        expect(parsed.length).toBe(3);
        expect(parsed.find((c) => c.name === 'figma')).toMatchObject({ connected: true, enabledForAgent: true });
        expect(parsed.find((c) => c.name === 'github')).toMatchObject({ connected: true, enabledForAgent: false });
        expect(parsed.find((c) => c.name === 'notion')).toMatchObject({ connected: false, enabledForAgent: true });

        const accounts = svc.parseConnectorAccounts(
            [
                'figma   work      active',
                'github  personal  expired (retired)',
                '1 retired (use --all to list)'
            ].join('\n')
        );
        expect(accounts.length).toBe(2);
        expect(accounts[0]).toMatchObject({ app: 'figma', name: 'work', status: 'active', retired: false });
        expect(accounts[1]).toMatchObject({ app: 'github', name: 'personal', status: 'expired', retired: true });

        expect(svc.isValidSlug('figma')).toBe(true);
        expect(svc.isValidSlug('figma; calc')).toBe(false);
        expect(svc.isValidAlias('work-1')).toBe(true);
        expect(svc.isValidAlias('Bad Alias!')).toBe(false);

        const badToggle = await svc.setConnectorEnabled('figma; rm -rf /', true);
        expect(badToggle.success).toBe(false);
        svc.dispose();
    });
});
