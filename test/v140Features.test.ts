import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { isValidWebviewMessage } from '../src/ui/controllers/rpcGuard';
import {
    MIRROR_PLUGIN_NAME,
    patchApproversInYaml,
    patchPluginToggleInYaml,
    sanitizeApproversList,
    sanitizeRemoteSettings
} from '../src/ui/controllers/remoteControlController';
import { getHermesHome, getPythonExecutablePath } from '../src/utils/hermesPaths';

describe('v1.4.0 Authoritative DB Status, Replay Guard & Dual-Mode Remote Control', () => {
    const py = getPythonExecutablePath();
    const dbScript = path.resolve(__dirname, '..', 'src', 'utils', 'hermesDb.py');
    const bridgeScript = path.resolve(__dirname, '..', 'src', 'utils', 'hermesGatewayBridge.py');

    it('derives done, error (including non-JSON warning suffix), interrupted, and running from state.db without hardcoding', () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-v140-db-'));
        const dbPath = path.join(tmpDir, 'state.db');
        try {
            const pyCode = `
import sqlite3, json, sys
sys.path.insert(0, ${JSON.stringify(path.dirname(dbScript))})
import hermesDb

con = sqlite3.connect(${JSON.stringify(dbPath)})
con.execute("""CREATE TABLE sessions (
  id TEXT PRIMARY KEY, source TEXT, title TEXT, model TEXT, cwd TEXT,
  message_count INTEGER, started_at REAL, ended_at REAL, end_reason TEXT,
  last_activity_at REAL, archived INTEGER DEFAULT 0,
  handoff_state TEXT, handoff_platform TEXT, handoff_error TEXT, turn_started_at REAL
)""")
con.execute("""CREATE TABLE messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT, role TEXT, content TEXT,
  tool_call_id TEXT, tool_calls TEXT, tool_name TEXT, timestamp REAL,
  reasoning TEXT, display_kind TEXT, display_metadata TEXT
)""")
con.execute("""CREATE TABLE session_admissions (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, target_session_id TEXT, status TEXT, outcome TEXT
)""")
# Closed session with 1 done, 1 error (trailing loop warning), 1 missing tool result (interrupted)
con.execute("INSERT INTO sessions VALUES ('s_closed','local','Closed Run','m','/',4,100,200,'stopped',200,0,'pending','telegram','',100)")
con.execute("INSERT INTO session_admissions (target_session_id, status, outcome) VALUES ('s_closed','failed','stopped')")
tcs = json.dumps([
  {"id":"c1","type":"function","function":{"name":"terminal","arguments":"{\\"command\\":\\"ok\\"}"}},
  {"id":"c2","type":"function","function":{"name":"terminal","arguments":"{\\"command\\":\\"fail\\"}"}},
  {"id":"c3","type":"function","function":{"name":"terminal","arguments":"{\\"command\\":\\"cut\\"}"}}
])
con.execute("INSERT INTO messages (session_id,role,content,tool_calls,timestamp) VALUES ('s_closed','assistant','',?,101)", (tcs,))
con.execute("INSERT INTO messages (session_id,role,content,tool_call_id,tool_name,timestamp) VALUES ('s_closed','tool',?,'c1','terminal',102)", ('{"output":"ok","exit_code":0}',))
con.execute("INSERT INTO messages (session_id,role,content,tool_call_id,tool_name,timestamp) VALUES ('s_closed','tool',?,'c2','terminal',103)", ('{"output":"","exit_code":2}\\n\\n[Tool loop warning: count=3]',))

# Active running session with 1 unpaired call
con.execute("INSERT INTO sessions VALUES ('s_live','local','Live Run','m','/',1,300,NULL,'',305,0,'','','',300)")
con.execute("INSERT INTO session_admissions (target_session_id, status, outcome) VALUES ('s_live','running','')")
tcs_live = json.dumps([{"id":"c9","type":"function","function":{"name":"terminal","arguments":"{}"}}])
con.execute("INSERT INTO messages (session_id,role,content,tool_calls,timestamp) VALUES ('s_live','assistant','',?,301)", (tcs_live,))
con.commit()
con.close()

closed_msgs = hermesDb.query_messages(${JSON.stringify(dbPath)}, 's_closed')
closed_tcs = {tc['id']: tc['status'] for m in closed_msgs for tc in (m.get('toolCalls') or [])}
live_msgs = hermesDb.query_messages(${JSON.stringify(dbPath)}, 's_live')
live_tcs = {tc['id']: tc['status'] for m in live_msgs for tc in (m.get('toolCalls') or [])}
sess = {s['id']: s for s in hermesDb.query_sessions(${JSON.stringify(dbPath)}, 20)}
print(json.dumps({"closed": closed_tcs, "live": live_tcs, "closedMeta": sess['s_closed']}))
`;
            const out = execFileSync(py, ['-c', pyCode], { encoding: 'utf8' });
            const parsed = JSON.parse(out.trim());
            expect(parsed.closed).toEqual({ c1: 'done', c2: 'error', c3: 'interrupted' });
            expect(parsed.live).toEqual({ c9: 'running' });
            expect(parsed.closedMeta.errorToolCount).toBe(1);
            expect(parsed.closedMeta.interruptedToolCount).toBe(1);
            expect(parsed.closedMeta.handoffPlatform).toBe('telegram');
            expect(parsed.closedMeta.handoffState).toBe('pending');
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    it('discovers messaging platforms dynamically without leaking secret token values', () => {
        const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-v140-home-'));
        try {
            const platDir = path.join(tmpHome, 'hermes-agent', 'plugins', 'platforms', 'telegram');
            fs.mkdirSync(platDir, { recursive: true });
            fs.writeFileSync(
                path.join(platDir, '__init__.py'),
                '# dummy\n',
                'utf8'
            );
            fs.writeFileSync(
                path.join(platDir, 'plugin.yaml'),
                'name: telegram-platform\nlabel: Telegram\nkind: platform\nrequires_env:\n  - name: TELEGRAM_BOT_TOKEN\noptional_env:\n  - name: TELEGRAM_HOME_CHANNEL\n  - name: TELEGRAM_ALLOWED_USERS\n',
                'utf8'
            );
            fs.writeFileSync(
                path.join(tmpHome, '.env'),
                'TELEGRAM_BOT_TOKEN=12345678:SUPER_SECRET_NEVER_LEAK\nTELEGRAM_HOME_CHANNEL=987654\n',
                'utf8'
            );
            fs.writeFileSync(path.join(tmpHome, 'config.yaml'), 'approvals:\n  mode: smart\n', 'utf8');

            const stdout = execFileSync(py, [dbScript, 'messaging_platforms', tmpHome], { encoding: 'utf8' });
            expect(stdout).not.toContain('SUPER_SECRET_NEVER_LEAK');
            const parsed = JSON.parse(stdout);
            expect(parsed.platforms.length).toBe(1);
            expect(parsed.platforms[0]).toMatchObject({
                id: 'telegram',
                configured: true,
                hasHomeChannel: true,
                hasAllowlist: false
            });
            expect(parsed.approversIsWildcard).toBe(true);
        } finally {
            fs.rmSync(tmpHome, { recursive: true, force: true });
        }
    });

    it('compiles hermesDb.py and hermesGatewayBridge.py cleanly', () => {
        execFileSync(py, ['-m', 'py_compile', dbScript, bridgeScript]);
    });

    it('sanitizes remote control settings and surgically patches config.yaml approvers & plugin toggles', () => {
        const clean = sanitizeRemoteSettings({
            handoffEnabled: true,
            defaultPlatform: '../evil',
            mirrorPlatform: 'telegram'
        });
        expect(clean.handoffEnabled).toBe(true);
        expect(clean.defaultPlatform).toBe('');
        expect(clean.mirrorPlatform).toBe('telegram');
        expect(clean.mirrorIncludeDetails).toBe(false);

        expect(sanitizeApproversList('123456, 789012')).toEqual(['123456', '789012']);
        expect(() => sanitizeApproversList('123456 && rm -rf /')).toThrow();

        const baseYaml = [
            'approvals:',
            '  mode: smart',
            'plugins:',
            '  enabled:',
            '    - google',
            '    - qqbot',
            '  disabled: []'
        ].join('\n');

        const withApprovers = patchApproversInYaml(baseYaml, ['111222']);
        expect(withApprovers).toContain('mode: smart');
        expect(withApprovers).toContain("approvers: ['111222']");

        const enabledYaml = patchPluginToggleInYaml(withApprovers, MIRROR_PLUGIN_NAME, true);
        expect(enabledYaml).toContain(`- ${MIRROR_PLUGIN_NAME}`);
        expect(enabledYaml).toContain('- google');
        expect(enabledYaml).toContain('- qqbot');

        const disabledYaml = patchPluginToggleInYaml(enabledYaml, MIRROR_PLUGIN_NAME, false);
        expect(disabledYaml).not.toMatch(/enabled:[\s\S]*hermes-vscode-remote-mirror[\s\S]*disabled:/);
    });

    it('validates new RPC types, panel spacing CSS, and session card rules', () => {
        expect(isValidWebviewMessage({ type: 'loadRemoteControl' })).toBe(true);
        expect(isValidWebviewMessage({ type: 'saveRemoteSettings', settings: {} })).toBe(true);
        expect(isValidWebviewMessage({ type: 'saveRemoteApprovers', approvers: '123' })).toBe(true);
        expect(isValidWebviewMessage({ type: 'handoffSession', sessionId: 's1', platform: 'telegram' })).toBe(true);
        expect(isValidWebviewMessage({ type: 'testMirrorAlert', platform: 'telegram' })).toBe(true);

        const css = fs.readFileSync(path.resolve(__dirname, '..', 'src', 'ui', 'chatView.css'), 'utf8');
        expect(css).toContain('.panel-header { display: flex; flex-direction: column; gap: 8px; }');
        expect(css).toMatch(/\.skill-card,\s*\.session-card/);
        expect(css).toContain('.badge-interrupted');
        expect(css).toContain('.remote-warning-box');
        expect(getHermesHome()).toBeTruthy();
    });
});
