import * as fs from 'fs';
import * as path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import type { Logger } from '../../utils/logger';
import { getHermesHome, getPythonExecutablePath } from '../../utils/hermesPaths';

const execFileAsync = promisify(execFile);

export const MIRROR_PLUGIN_NAME = 'hermes-vscode-remote-mirror';

export interface RemoteControlSettings {
    handoffEnabled: boolean;
    defaultPlatform: string;
    mirrorEnabled: boolean;
    mirrorPlatform: string;
    mirrorToolProgress: boolean;
    mirrorApprovals: boolean;
    mirrorTurnSummary: boolean;
    mirrorIncludeDetails: boolean;
}

export const DEFAULT_REMOTE_SETTINGS: RemoteControlSettings = {
    handoffEnabled: false,
    defaultPlatform: '',
    mirrorEnabled: false,
    mirrorPlatform: '',
    mirrorToolProgress: false,
    mirrorApprovals: true,
    mirrorTurnSummary: true,
    mirrorIncludeDetails: false
};

export interface MessagingPlatformInfo {
    id: string;
    label: string;
    source: 'bundled' | 'installed';
    installed: boolean;
    configured: boolean;
    hasHomeChannel: boolean;
    hasAllowlist: boolean;
    requiresEnvKeys: string[];
    homeEnvKey: string;
}

export interface DiscoveredPlatformsPayload {
    platforms: MessagingPlatformInfo[];
    approvalsMode: string;
    approvers: string[];
    approversIsWildcard: boolean;
    mirrorPluginEnabled: boolean;
}

export function sanitizeRemoteSettings(raw: Partial<RemoteControlSettings> | undefined): RemoteControlSettings {
    const src = raw || {};
    const safePlat = (v: unknown) => {
        const s = typeof v === 'string' ? v.trim().toLowerCase() : '';
        return /^[a-z0-9_-]{0,40}$/.test(s) ? s : '';
    };
    return {
        handoffEnabled: Boolean(src.handoffEnabled),
        defaultPlatform: safePlat(src.defaultPlatform),
        mirrorEnabled: Boolean(src.mirrorEnabled),
        mirrorPlatform: safePlat(src.mirrorPlatform),
        mirrorToolProgress: Boolean(src.mirrorToolProgress),
        mirrorApprovals: src.mirrorApprovals !== undefined ? Boolean(src.mirrorApprovals) : true,
        mirrorTurnSummary: src.mirrorTurnSummary !== undefined ? Boolean(src.mirrorTurnSummary) : true,
        mirrorIncludeDetails: Boolean(src.mirrorIncludeDetails)
    };
}

export function sanitizeApproversList(raw: string[] | string): string[] {
    const items = Array.isArray(raw) ? raw : String(raw || '').split(/[\s,;]+/);
    const out: string[] = [];
    for (const item of items) {
        const cleaned = String(item || '').trim();
        if (!cleaned) continue;
        if (!/^[A-Za-z0-9:@._+\-*]{1,80}$/.test(cleaned)) {
            throw new Error(`Invalid approver ID: ${cleaned}`);
        }
        if (!out.includes(cleaned)) out.push(cleaned);
    }
    return out;
}

export function patchApproversInYaml(yamlContent: string, approvers: string[]): string {
    const lines = yamlContent.split(/\r?\n/);
    const literal = approvers.length === 0
        ? '[]'
        : `[${approvers.map((a) => `'${a.replace(/'/g, "''")}'`).join(', ')}]`;
    let secStart = -1;
    let secEnd = lines.length;
    for (let i = 0; i < lines.length; i++) {
        const l = lines[i]!;
        if (l.search(/\S/) === 0 && l.trim() === 'approvals:') {
            secStart = i;
            for (let j = i + 1; j < lines.length; j++) {
                const nl = lines[j]!;
                if (nl.trim() && !nl.trim().startsWith('#') && nl.search(/\S/) === 0) {
                    secEnd = j;
                    break;
                }
            }
            break;
        }
    }
    if (secStart === -1) {
        if (lines.length > 0 && lines[lines.length - 1]!.trim() !== '') lines.push('');
        lines.push('approvals:', `  approvers: ${literal}`);
        return lines.join('\n');
    }
    // Replace existing `approvers:` key (scalar or block list)
    for (let i = secStart + 1; i < secEnd; i++) {
        if (/^\s{2}approvers\s*:/.test(lines[i]!)) {
            let removeEnd = i + 1;
            while (removeEnd < secEnd && /^\s{4}-\s+/.test(lines[removeEnd]!)) {
                removeEnd++;
            }
            lines.splice(i, removeEnd - i, `  approvers: ${literal}`);
            return lines.join('\n');
        }
    }
    lines.splice(secStart + 1, 0, `  approvers: ${literal}`);
    return lines.join('\n');
}

export function patchPluginToggleInYaml(yamlContent: string, pluginName: string, enable: boolean): string {
    const lines = yamlContent.split(/\r?\n/);
    let pStart = -1;
    let pEnd = lines.length;
    for (let i = 0; i < lines.length; i++) {
        const l = lines[i]!;
        if (l.search(/\S/) === 0 && l.trim() === 'plugins:') {
            pStart = i;
            for (let j = i + 1; j < lines.length; j++) {
                const nl = lines[j]!;
                if (nl.trim() && !nl.trim().startsWith('#') && nl.search(/\S/) === 0) {
                    pEnd = j;
                    break;
                }
            }
            break;
        }
    }
    if (pStart === -1) {
        if (!enable) return yamlContent;
        if (lines.length > 0 && lines[lines.length - 1]!.trim() !== '') lines.push('');
        lines.push('plugins:', '  enabled:', `    - ${pluginName}`, '  disabled: []');
        return lines.join('\n');
    }

    const extractList = (key: 'enabled' | 'disabled'): { start: number; end: number; items: string[] } => {
        for (let i = pStart + 1; i < pEnd; i++) {
            const line = lines[i]!;
            const m = line.match(new RegExp(`^\\s{2}${key}\\s*:(.*)$`));
            if (m) {
                const rhs = (m[1] || '').trim();
                if (rhs.startsWith('[') && rhs.endsWith(']')) {
                    const inner = rhs.slice(1, -1).trim();
                    const items = inner ? inner.split(',').map((s) => s.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean) : [];
                    return { start: i, end: i + 1, items };
                }
                const items: string[] = [];
                let j = i + 1;
                while (j < pEnd && /^\s{4}-\s+/.test(lines[j]!)) {
                    items.push(lines[j]!.replace(/^\s{4}-\s+/, '').trim().replace(/^['"]|['"]$/g, ''));
                    j++;
                }
                return { start: i, end: j, items };
            }
        }
        return { start: -1, end: -1, items: [] };
    };

    const en = extractList('enabled');
    const dis = extractList('disabled');
    const nextEn = en.items.filter((x) => x !== pluginName);
    const nextDis = dis.items.filter((x) => x !== pluginName);
    if (enable) nextEn.push(pluginName);
    else if (en.items.includes(pluginName) || dis.items.includes(pluginName)) nextDis.push(pluginName);

    const renderList = (key: string, arr: string[]): string[] => {
        if (arr.length === 0) return [`  ${key}: []`];
        return [`  ${key}:`, ...arr.map((x) => `    - ${x}`)];
    };

    // Rebuild plugins section cleanly preserving unrelated keys
    const head = lines.slice(0, pStart);
    const tail = lines.slice(pEnd);
    const middle: string[] = [];
    for (let i = pStart + 1; i < pEnd; i++) {
        if (i >= en.start && i < en.end) continue;
        if (i >= dis.start && i < dis.end) continue;
        middle.push(lines[i]!);
    }
    const rebuilt = [
        ...head,
        'plugins:',
        ...renderList('enabled', nextEn),
        ...renderList('disabled', nextDis),
        ...middle,
        ...tail
    ];
    return rebuilt.join('\n');
}

function buildMirrorPluginYaml(): string {
    return [
        `name: ${MIRROR_PLUGIN_NAME}`,
        'label: VS Code Remote Mirror',
        'kind: extension',
        'version: "1.4.0"',
        'description: "Optional outbound progress and approval alerts routed through Hermes native gateway delivery_queue. Managed by Hermes VS Code Extension (disabled by default)."',
        'provides_hooks:',
        '  - on_session_prompt',
        '  - on_session_prompt_settled',
        '  - on_tool_start',
        '  - post_tool_call',
        '  - on_session_end',
        '  - agent_loop_stopped',
        ''
    ].join('\n');
}

function buildMirrorPluginPy(): string {
    return `"""Hermes VS Code Remote Mirror plugin (managed by extension settings).

Routes concise, redacted status and approval notices through Hermes's own
\`cron.delivery_queue.enqueue\` so the running Hermes gateway delivers them via
its existing platform adapter (no duplicate bot token, no second polling loop).
"""

from __future__ import annotations

import json
import re
import uuid
from pathlib import Path

_CFG_PATH = Path(__file__).with_name("mirror_config.json")


def _load_cfg() -> dict:
    try:
        if _CFG_PATH.exists():
            data = json.loads(_CFG_PATH.read_text(encoding="utf-8"))
            return data if isinstance(data, dict) else {}
    except Exception:
        pass
    return {}


def _redact(text: str) -> str:
    try:
        from agent.redact import redact_sensitive_text
        return redact_sensitive_text(text)
    except Exception:
        cleaned = re.sub(r"\\b(?:sk|ghp|gho|xoxb|xoxp)-[A-Za-z0-9_\\-]{12,}\\b", "[REDACTED]", text)
        return re.sub(r"\\b\\d{8,12}:[A-Za-z0-9_\\-]{25,}\\b", "[REDACTED_TOKEN]", cleaned)


def _send(text: str) -> None:
    cfg = _load_cfg()
    if not cfg.get("mirrorEnabled"):
        return
    platform = str(cfg.get("mirrorPlatform") or "").strip().lower()
    if not platform or not re.fullmatch(r"[a-z0-9_\\-]+", platform):
        return
    try:
        from cron.delivery_queue import enqueue
        exec_id = f"vscode-mirror-{uuid.uuid4().hex}"
        enqueue(exec_id, {"id": exec_id, "name": "VS Code Mirror", "deliver": platform}, _redact(text)[:1500])
    except Exception:
        pass


def _short_sid(session_id) -> str:
    s = str(session_id or "")
    return s[:12] if s else "session"


def register(ctx) -> None:
    def on_prompt(session_id=None, kind=None, prompt_id=None, params=None, **_kwargs):
        cfg = _load_cfg()
        if not cfg.get("mirrorApprovals", True):
            return
        msg = f"[Hermes · {_short_sid(session_id)}] Waiting for input ({kind or 'approval'}) id={str(prompt_id or '')[:16]}."
        if cfg.get("mirrorIncludeDetails") and isinstance(params, dict):
            detail = str(params.get("command") or params.get("title") or params.get("question") or "")[:300]
            if detail:
                msg += f"\\n{detail}"
        msg += "\\nUse /approve or /deny (or hand off the session) to respond via your gateway."
        _send(msg)

    def on_prompt_settled(session_id=None, kind=None, prompt_id=None, reason=None, **_kwargs):
        cfg = _load_cfg()
        if not cfg.get("mirrorApprovals", True):
            return
        _send(f"[Hermes · {_short_sid(session_id)}] Prompt settled ({kind or 'approval'}): {reason or 'resolved'}.")

    def on_tool_start(tool_name=None, session_id=None, **_kwargs):
        cfg = _load_cfg()
        if not cfg.get("mirrorToolProgress", False):
            return
        _send(f"[Hermes · {_short_sid(session_id)}] Running tool: {tool_name or 'tool'}")

    def on_post_tool(tool_name=None, is_error=None, session_id=None, **_kwargs):
        cfg = _load_cfg()
        if not cfg.get("mirrorToolProgress", False):
            return
        st = "error" if is_error else "done"
        _send(f"[Hermes · {_short_sid(session_id)}] Tool {st}: {tool_name or 'tool'}")

    def on_session_end(session_id=None, reason=None, **_kwargs):
        cfg = _load_cfg()
        if not cfg.get("mirrorTurnSummary", True):
            return
        _send(f"[Hermes · {_short_sid(session_id)}] Session ended ({reason or 'complete'}).")

    def on_loop_stopped(session_key=None, reason=None, **_kwargs):
        cfg = _load_cfg()
        if not cfg.get("mirrorTurnSummary", True):
            return
        _send(f"[Hermes · {_short_sid(session_key)}] Turn stopped ({reason or 'cancelled'}).")

    ctx.register_hook("on_session_prompt", on_prompt)
    ctx.register_hook("on_session_prompt_settled", on_prompt_settled)
    ctx.register_hook("on_tool_start", on_tool_start)
    ctx.register_hook("post_tool_call", on_post_tool)
    ctx.register_hook("on_session_end", on_session_end)
    ctx.register_hook("agent_loop_stopped", on_loop_stopped)
`;
}

export class RemoteControlController {
    constructor(
        private readonly logger: Logger,
        private readonly extensionPath?: string
    ) {}

    private findHermesVenvPython(hermesHome: string): string {
        const installsDir = path.join(hermesHome, 'installs');
        try {
            if (fs.existsSync(installsDir)) {
                for (const inst of fs.readdirSync(installsDir)) {
                    const envsDir = path.join(installsDir, inst, 'environments');
                    if (!fs.existsSync(envsDir)) continue;
                    for (const envName of fs.readdirSync(envsDir)) {
                        const candidate = process.platform === 'win32'
                            ? path.join(envsDir, envName, 'venv', 'Scripts', 'python.exe')
                            : path.join(envsDir, envName, 'venv', 'bin', 'python');
                        if (fs.existsSync(candidate)) return candidate;
                    }
                }
            }
        } catch (err) {
            this.logger.debug('Could not scan Hermes venv directory:', err);
        }
        return getPythonExecutablePath();
    }

    private resolveScriptPath(filename: string): string {
        const candidates = [
            this.extensionPath ? path.join(this.extensionPath, 'out', 'utils', filename) : '',
            this.extensionPath ? path.join(this.extensionPath, 'src', 'utils', filename) : '',
            path.resolve(__dirname, '..', '..', 'utils', filename),
            path.resolve(__dirname, '..', 'utils', filename)
        ].filter(Boolean);
        for (const c of candidates) {
            if (fs.existsSync(c)) return c;
        }
        return candidates[0] || filename;
    }

    public async discoverPlatforms(): Promise<DiscoveredPlatformsPayload> {
        const hermesHome = getHermesHome();
        const py = getPythonExecutablePath();
        const script = this.resolveScriptPath('hermesDb.py');
        const { stdout } = await execFileAsync(py, [script, 'messaging_platforms', hermesHome], {
            timeout: 15000,
            maxBuffer: 1024 * 1024
        });
        return JSON.parse(stdout) as DiscoveredPlatformsPayload;
    }

    public saveApprovers(raw: string[] | string): string[] {
        const approvers = sanitizeApproversList(raw);
        const cfgPath = path.join(getHermesHome(), 'config.yaml');
        const existing = fs.existsSync(cfgPath) ? fs.readFileSync(cfgPath, 'utf8') : '';
        const updated = patchApproversInYaml(existing, approvers);
        fs.mkdirSync(path.dirname(cfgPath), { recursive: true });
        fs.writeFileSync(cfgPath, updated, 'utf8');
        this.logger.info(`Updated approvals.approvers (${approvers.length} entries)`);
        return approvers;
    }

    public syncMirrorPlugin(settings: RemoteControlSettings): { pluginPath: string; enabled: boolean } {
        const hermesHome = getHermesHome();
        const pluginsRoot = path.resolve(hermesHome, 'plugins');
        const pluginDir = path.resolve(pluginsRoot, MIRROR_PLUGIN_NAME);
        if (!pluginDir.startsWith(pluginsRoot + path.sep)) {
            throw new Error('Blocked unsafe plugin path');
        }

        const cfgPath = path.join(hermesHome, 'config.yaml');
        const existingYaml = fs.existsSync(cfgPath) ? fs.readFileSync(cfgPath, 'utf8') : '';

        if (settings.mirrorEnabled) {
            fs.mkdirSync(pluginDir, { recursive: true });
            fs.writeFileSync(path.join(pluginDir, 'plugin.yaml'), buildMirrorPluginYaml(), 'utf8');
            fs.writeFileSync(path.join(pluginDir, '__init__.py'), buildMirrorPluginPy(), 'utf8');
            fs.writeFileSync(
                path.join(pluginDir, 'mirror_config.json'),
                JSON.stringify({
                    mirrorEnabled: true,
                    mirrorPlatform: settings.mirrorPlatform,
                    mirrorToolProgress: settings.mirrorToolProgress,
                    mirrorApprovals: settings.mirrorApprovals,
                    mirrorTurnSummary: settings.mirrorTurnSummary,
                    mirrorIncludeDetails: settings.mirrorIncludeDetails
                }, null, 2),
                'utf8'
            );
            const updatedYaml = patchPluginToggleInYaml(existingYaml, MIRROR_PLUGIN_NAME, true);
            fs.writeFileSync(cfgPath, updatedYaml, 'utf8');
            this.logger.info(`Enabled ${MIRROR_PLUGIN_NAME} for platform=${settings.mirrorPlatform || '(unset)'}`);
            return { pluginPath: pluginDir, enabled: true };
        }

        if (fs.existsSync(pluginDir)) {
            fs.writeFileSync(
                path.join(pluginDir, 'mirror_config.json'),
                JSON.stringify({ mirrorEnabled: false }, null, 2),
                'utf8'
            );
        }
        const updatedYaml = patchPluginToggleInYaml(existingYaml, MIRROR_PLUGIN_NAME, false);
        if (updatedYaml !== existingYaml) {
            fs.writeFileSync(cfgPath, updatedYaml, 'utf8');
        }
        this.logger.info(`Disabled ${MIRROR_PLUGIN_NAME}`);
        return { pluginPath: pluginDir, enabled: false };
    }

    public async requestHandoff(sessionId: string, platform: string): Promise<{ success: boolean; result?: any; error?: string }> {
        const hermesHome = getHermesHome();
        const py = this.findHermesVenvPython(hermesHome);
        const script = this.resolveScriptPath('hermesGatewayBridge.py');
        try {
            const { stdout } = await execFileAsync(py, [script, 'handoff', hermesHome, sessionId, platform], {
                timeout: 25000,
                maxBuffer: 512 * 1024
            });
            return JSON.parse(stdout);
        } catch (err: any) {
            return { success: false, error: err?.message || String(err) };
        }
    }

    public async sendMirrorAlert(platform: string, message: string): Promise<{ success: boolean; error?: string; executionId?: string }> {
        const hermesHome = getHermesHome();
        const py = this.findHermesVenvPython(hermesHome);
        const script = this.resolveScriptPath('hermesGatewayBridge.py');
        try {
            const { stdout } = await execFileAsync(py, [script, 'mirror_alert', hermesHome, platform, message], {
                timeout: 15000,
                maxBuffer: 512 * 1024
            });
            return JSON.parse(stdout);
        } catch (err: any) {
            return { success: false, error: err?.message || String(err) };
        }
    }
}
