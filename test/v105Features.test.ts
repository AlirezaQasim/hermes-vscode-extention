import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

jest.mock('svelte/store', () => {
    const writable = (initial: any) => {
        let value = initial;
        const subs = new Set<(v: any) => void>();
        return {
            subscribe(fn: (v: any) => void) {
                subs.add(fn);
                fn(value);
                return () => subs.delete(fn);
            },
            set(v: any) {
                value = v;
                subs.forEach((fn) => fn(value));
            },
            update(fn: (v: any) => any) {
                value = fn(value);
                subs.forEach((sub) => sub(value));
            }
        };
    };
    const derived = (store: any, fn: (v: any) => any) => ({
        subscribe(cb: (v: any) => void) {
            return store.subscribe((val: any) => cb(fn(val)));
        }
    });
    const get = (store: any) => {
        let value: any;
        const unsub = store.subscribe((v: any) => {
            value = v;
        });
        unsub();
        return value;
    };
    return { writable, derived, get };
});

import { get } from 'svelte/store';
import { en } from '../src/ui/webview/i18n/en';
import { fa } from '../src/ui/webview/i18n/fa';
import { locale, tStore, translate, formatMessage } from '../src/ui/webview/i18n';
import { SkillService } from '../src/services/SkillService';
import { PluginService, sanitizeChildEnv } from '../src/services/PluginService';
import { ChatViewProvider } from '../src/ui/chatView';
import { HermesACPClient } from '../src/acp/client';
import { Logger } from '../src/utils/logger';

function createTempHermesHome(): string {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-v105-test-'));
}

describe('v1.0.5 i18n parity & reactive store', () => {
    it('keeps identical key sets between en and fa dictionaries', () => {
        const enKeys = Object.keys(en).sort();
        const faKeys = Object.keys(fa).sort();
        const missingInFa = enKeys.filter((k) => !(k in fa));
        const missingInEn = faKeys.filter((k) => !(k in en));
        expect(missingInFa).toEqual([]);
        expect(missingInEn).toEqual([]);
    });

    it('interpolates parameters and switches reactively via tStore', () => {
        expect(formatMessage('Hello {name}, {count} items', { name: 'Hermes', count: 3 })).toBe('Hello Hermes, 3 items');
        expect(translate('en', 'models.effortToast', { effort: 'high' })).toContain('high');
        expect(translate('fa', 'models.effortToast', { effort: 'high' })).toContain('high');

        locale.set('en');
        expect(get(tStore)('tab.plugins')).toBe('Plugins');
        locale.set('fa');
        expect(get(tStore)('tab.plugins')).toBe('پلاگین‌ها');
        locale.set('en');
    });
});

describe('v1.0.5 SkillService CRUD & path-traversal protection', () => {
    let origHome: string | undefined;
    let tmpHome: string;
    let service: SkillService;

    beforeEach(() => {
        origHome = process.env.HERMES_HOME;
        tmpHome = createTempHermesHome();
        process.env.HERMES_HOME = tmpHome;
        service = new SkillService(new Logger('TestSkillService'));
    });

    afterEach(() => {
        service.dispose();
        if (origHome === undefined) delete process.env.HERMES_HOME;
        else process.env.HERMES_HOME = origHome;
        fs.rmSync(tmpHome, { recursive: true, force: true });
    });

    it('creates, reads, lists, updates, and deletes custom skills on shared disk', async () => {
        const created = await service.createSkill('my-helper', 'custom', 'Helps review PRs', '# Rules\nCheck tests.');
        expect(created.name).toBe('my-helper');
        expect(created.isCustom).toBe(true);
        expect(fs.existsSync(created.path)).toBe(true);

        const listed = await service.getSkills();
        expect(listed.some((s) => s.name === 'my-helper' && s.isCustom === true)).toBe(true);

        const readBack = await service.readSkillContent(created.path);
        expect(readBack.description).toBe('Helps review PRs');
        expect(readBack.body).toContain('Check tests.');

        await service.updateSkill(created.path, 'Updated desc', '# Updated\nRun lint.');
        const readUpdated = await service.readSkillContent(created.path);
        expect(readUpdated.description).toBe('Updated desc');
        expect(readUpdated.body).toContain('Run lint.');

        const deleted = await service.deleteSkill(created.path);
        expect(deleted).toBe(true);
        expect(fs.existsSync(created.path)).toBe(false);
    });

    it('marks revoked skills and blocks path traversal attempts', async () => {
        const revDir = path.join(tmpHome, 'skills', 'custom', 'old-skill');
        fs.mkdirSync(revDir, { recursive: true });
        fs.writeFileSync(
            path.join(revDir, 'SKILL.md'),
            '---\nname: old-skill\ndescription: "Legacy"\norigin: custom\nrevoked: true\n---\n\nOld body\n',
            'utf8'
        );

        const skills = await service.getSkills();
        const old = skills.find((s) => s.name === 'old-skill');
        expect(old?.isRevoked).toBe(true);

        const outside = path.join(tmpHome, 'secret.txt');
        fs.writeFileSync(outside, 'top-secret', 'utf8');
        await expect(service.readSkillContent(outside)).rejects.toThrow(/outside Hermes skills directory/i);
        await expect(service.updateSkill(outside, 'x', 'y')).rejects.toThrow(/outside Hermes skills directory/i);
        await expect(service.deleteSkill(outside)).rejects.toThrow(/outside Hermes skills directory/i);
    });
});

describe('v1.0.5 PluginService, env sanitization & SystemStatus', () => {
    let origHome: string | undefined;
    let tmpHome: string;
    let service: PluginService;

    beforeEach(() => {
        origHome = process.env.HERMES_HOME;
        tmpHome = createTempHermesHome();
        process.env.HERMES_HOME = tmpHome;
        service = new PluginService(new Logger('TestPluginService'));
    });

    afterEach(() => {
        service.dispose();
        if (origHome === undefined) delete process.env.HERMES_HOME;
        else process.env.HERMES_HOME = origHome;
        fs.rmSync(tmpHome, { recursive: true, force: true });
    });

    it('scans installed plugins, metadata, and disabled list from config.yaml', async () => {
        const pDir = path.join(tmpHome, 'plugins');
        fs.mkdirSync(path.join(pDir, 'google'), { recursive: true });
        fs.mkdirSync(path.join(pDir, 'qqbot'), { recursive: true });
        fs.writeFileSync(
            path.join(pDir, '.install-metadata.json'),
            JSON.stringify({
                google: { version: '1.2.0', description: 'Google connector', catalog: { tier: 'official' } }
            }),
            'utf8'
        );
        fs.writeFileSync(
            path.join(tmpHome, 'config.yaml'),
            'config_version: 61\nplugins:\n  disabled: [qqbot]\n',
            'utf8'
        );

        const { plugins } = await service.getPlugins(false);
        expect(plugins.length).toBe(2);
        expect(plugins.find((p) => p.name === 'google')?.enabled).toBe(true);
        expect(plugins.find((p) => p.name === 'google')?.version).toBe('1.2.0');
        expect(plugins.find((p) => p.name === 'qqbot')?.enabled).toBe(false);
    });

    it('rejects unsafe plugin names and sanitizes child process environment', async () => {
        const res = await service.runPluginAction('install', 'foo; rm -rf /');
        expect(res.success).toBe(false);
        expect(res.output).toMatch(/Invalid plugin name/i);

        const cleaned = sanitizeChildEnv({
            PATH: 'C:\\Windows',
            VSCODE_IPC_HOOK: 'secret-hook',
            VSCODE_GIT_ASKPASS_NODE: 'node',
            VSCODE_GIT_ASKPASS_MAIN: 'main'
        });
        expect(cleaned.PATH).toBe('C:\\Windows');
        expect(cleaned.VSCODE_IPC_HOOK).toBeUndefined();
        expect(cleaned.VSCODE_GIT_ASKPASS_NODE).toBeUndefined();
        expect(cleaned.VSCODE_GIT_ASKPASS_MAIN).toBeUndefined();
    });

    it('reads Hermes Core v1.1.0+ runtime status from shared disk files', async () => {
        const agentDir = path.join(tmpHome, 'hermes-agent');
        fs.mkdirSync(path.join(agentDir, 'acp_adapter'), { recursive: true });
        fs.writeFileSync(path.join(agentDir, 'acp_adapter', 'entry.py'), '# acp', 'utf8');
        fs.writeFileSync(path.join(agentDir, 'install-stamp.json'), JSON.stringify({ displayVersion: 'v1.1.0+267' }), 'utf8');
        fs.writeFileSync(path.join(agentDir, 'pyproject.toml'), 'dependencies = ["firecrawl-anydoc==0.2.5", "nemo-relay>=1.0"]', 'utf8');

        const toolsDir = path.join(tmpHome, 'tools');
        fs.mkdirSync(toolsDir, { recursive: true });
        fs.writeFileSync(
            path.join(toolsDir, 'facts.json'),
            JSON.stringify({ packages: { chromium: { entry: 'chrome.exe' }, 'cua-driver': { version: '0.82.1' }, node: { version: '26.15.1' } } }),
            'utf8'
        );
        fs.mkdirSync(path.join(tmpHome, 'plugins', 'google'), { recursive: true });
        fs.writeFileSync(path.join(tmpHome, 'config.yaml'), 'config_version: 61\n', 'utf8');

        const status = await service.getSystemStatus();
        expect(status.hermesVersion).toBe('v1.1.0+267');
        expect(status.configFormat).toBe('v61');
        expect(status.acpAvailable).toBe(true);
        expect(status.chromiumAvailable).toBe(true);
        expect(status.cuaDriverVersion).toBe('0.82.1');
        expect(status.nodeVersion).toBe('26.15.1');
        expect(status.anydocReady).toBe(true);
        expect(status.nemoRelayReady).toBe(true);
        expect(status.pluginsCount).toBe(1);
    });
});

describe('v1.0.5 ChatViewProvider modal guard & lightweight refreshes', () => {
    function makeProvider(initialDone: boolean) {
        const store = new Map<string, any>([['hermes.initialActivationSyncDone', initialDone]]);
        const context: any = {
            extensionPath: path.resolve(process.cwd()),
            extensionUri: { fsPath: path.resolve(process.cwd()) },
            extension: { packageJSON: { version: '1.0.5' } },
            globalState: {
                get: jest.fn((k: string, def: any) => (store.has(k) ? store.get(k) : def)),
                update: jest.fn((k: string, v: any) => {
                    store.set(k, v);
                    return Promise.resolve();
                })
            }
        };
        const configSvc: any = {
            on: jest.fn(),
            getLastSyncedCatalog: jest.fn(() => ({ current: { provider: 'openrouter', model: 'm', baseUrl: '' }, providers: [] })),
            getModelConfig: jest.fn(async () => ({ current: { provider: 'openrouter', model: 'm', baseUrl: '' }, providers: [] })),
            resolveModelContextWithSource: jest.fn(() => ({ limit: 128000, source: 'test' })),
            syncCatalogWithHermes: jest.fn(async () => ({ current: { provider: 'openrouter', model: 'm', baseUrl: '' }, providers: [] }))
        };
        const sessionSvc: any = {
            getSessions: jest.fn(async () => []),
            getSessionUsage: jest.fn(async () => ({}))
        };
        const skillSvc: any = {
            startWatcher: jest.fn(),
            on: jest.fn(),
            getSkillsDir: jest.fn(() => path.join(os.tmpdir(), 'hermes-skills')),
            getSkills: jest.fn(async () => [])
        };
        const pluginSvc: any = {
            startWatcher: jest.fn(),
            on: jest.fn(),
            getPlugins: jest.fn(async () => ({ plugins: [] })),
            getSystemStatus: jest.fn(async () => ({ hermesHome: os.tmpdir(), acpAvailable: true, chromiumAvailable: false, pluginsCount: 0 }))
        };
        const provider = new ChatViewProvider(context, new Logger('TestChatView'), undefined, configSvc, sessionSvc, skillSvc, pluginSvc);
        return { provider, context, store, sessionSvc, skillSvc, pluginSvc };
    }

    it('shows blocking sync modal ONLY on first-ever activation and non-blocking afterwards', async () => {
        const first = makeProvider(false);
        const syncSpy1 = jest.spyOn(first.provider, 'syncLiveCatalog').mockResolvedValue();
        const webviewView1: any = {
            webview: { options: {}, html: '', cspSource: '', onDidReceiveMessage: jest.fn(), postMessage: jest.fn() },
            onDidChangeVisibility: jest.fn(),
            visible: true
        };
        first.provider.resolveWebviewView(webviewView1);
        await new Promise((r) => setTimeout(r, 30));
        expect(syncSpy1).toHaveBeenCalledWith(true, 'sync.stage.startup', expect.objectContaining({ blocking: true, source: 'first_activation' }));
        expect(first.context.globalState.update).toHaveBeenCalledWith('hermes.initialActivationSyncDone', true);

        const second = makeProvider(true);
        const syncSpy2 = jest.spyOn(second.provider, 'syncLiveCatalog').mockResolvedValue();
        const webviewView2: any = {
            webview: { options: {}, html: '', cspSource: '', onDidReceiveMessage: jest.fn(), postMessage: jest.fn() },
            onDidChangeVisibility: jest.fn(),
            visible: true
        };
        second.provider.resolveWebviewView(webviewView2);
        await new Promise((r) => setTimeout(r, 30));
        expect(syncSpy2).toHaveBeenCalledWith(true, 'sync.stage.startup', expect.objectContaining({ blocking: false, source: 'startup' }));
    });

    it('keeps refreshSessions, refreshSkills, refreshUsage, and refreshData free of syncLiveCatalog', async () => {
        const { provider, sessionSvc, skillSvc } = makeProvider(true);
        const syncSpy = jest.spyOn(provider, 'syncLiveCatalog').mockResolvedValue();

        await (provider as any).handleMessage({ type: 'refreshSessions' });
        await (provider as any).handleMessage({ type: 'refreshSkills' });
        await (provider as any).handleMessage({ type: 'refreshUsage' });
        await (provider as any).handleMessage({ type: 'refreshData' });

        expect(syncSpy).not.toHaveBeenCalled();
        expect(sessionSvc.getSessions).toHaveBeenCalled();
        expect(skillSvc.getSkills).toHaveBeenCalled();
    });

    it('generates distinct cryptographic hex nonces', () => {
        const { provider } = makeProvider(true);
        const n1 = (provider as any).getNonce();
        const n2 = (provider as any).getNonce();
        expect(n1).toMatch(/^[a-f0-9]{32}$/);
        expect(n2).toMatch(/^[a-f0-9]{32}$/);
        expect(n1).not.toBe(n2);
    });
});

describe('v1.0.5 HermesACPClient.probeHealth', () => {
    it('treats -32601 Method not found from ping as healthy per Hermes v1.1.0 entry.py', async () => {
        const client = new HermesACPClient({ command: 'hermes', args: ['acp'], cwd: process.cwd(), env: {}, logLevel: 'info' });
        expect(await client.probeHealth()).toBe(false);

        (client as any).process = {};
        (client as any).isConnected = true;
        jest.spyOn(client as any, 'sendRequest').mockRejectedValueOnce(new Error('ACP Error -32601: Method not found'));
        expect(await client.probeHealth()).toBe(true);

        jest.spyOn(client as any, 'sendRequest').mockRejectedValueOnce(new Error('Timeout'));
        expect(await client.probeHealth()).toBe(false);
    });
});
