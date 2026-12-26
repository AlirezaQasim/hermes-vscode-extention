import * as fs from 'fs';
import * as path from 'path';
import type { Logger } from '../utils/logger';
import { getHermesHome } from '../utils/hermesPaths';

export interface McpServerInfo {
    name: string;
    transport: 'stdio' | 'http' | 'sse' | 'unknown';
    command?: string | undefined;
    args?: string[] | undefined;
    url?: string | undefined;
    enabled: boolean;
}

/**
 * Reads and updates `mcp_servers` directly inside Hermes's shared `config.yaml`.
 * Zero separate database — changes stay strictly in sync with Hermes CLI & Desktop GUI.
 */
export class McpService {
    private logger: Logger;
    private configPath: string;

    constructor(logger: Logger, customConfigPath?: string) {
        this.logger = logger;
        this.configPath = customConfigPath || path.join(getHermesHome(), 'config.yaml');
    }

    public getConfigPath(): string {
        return this.configPath;
    }

    public async getServers(): Promise<McpServerInfo[]> {
        try {
            if (!fs.existsSync(this.configPath)) return [];
            const raw = await fs.promises.readFile(this.configPath, 'utf8');
            return parseMcpServersYaml(raw);
        } catch (err) {
            this.logger.warn('Failed to read mcp_servers from config.yaml:', err);
            return [];
        }
    }

    public async setServerEnabled(name: string, enabled: boolean): Promise<{ success: boolean; error?: string }> {
        const cleanName = String(name || '').trim();
        if (!cleanName || /[\r\n:]/.test(cleanName)) {
            return { success: false, error: 'Invalid MCP server name' };
        }
        try {
            if (!fs.existsSync(this.configPath)) {
                return { success: false, error: 'Hermes config.yaml not found' };
            }
            const raw = await fs.promises.readFile(this.configPath, 'utf8');
            const updated = toggleMcpServerInYaml(raw, cleanName, enabled);
            if (!updated.changed) {
                return { success: false, error: `MCP server "${cleanName}" not found in config.yaml` };
            }
            await fs.promises.writeFile(this.configPath, updated.content, 'utf8');
            this.logger.info(`Set MCP server "${cleanName}" enabled=${enabled} in config.yaml`);
            return { success: true };
        } catch (err: any) {
            this.logger.error('Failed to update MCP server in config.yaml', err);
            return { success: false, error: err?.message || String(err) };
        }
    }
}

/**
 * Pure parser for the top-level `mcp_servers:` YAML section (no external YAML dep required).
 */
export function parseMcpServersYaml(content: string): McpServerInfo[] {
    const lines = content.split(/\r?\n/);
    let inSection = false;
    let sectionIndent = 0;
    let currentName = '';
    let currentIndent = -1;
    const rawMap = new Map<string, Record<string, any>>();

    for (const rawLine of lines) {
        const withoutComment = rawLine.replace(/\s+#.*$/, '');
        if (!withoutComment.trim() || withoutComment.trim().startsWith('#')) continue;

        const indent = withoutComment.search(/\S/);
        const trimmed = withoutComment.trim();

        if (!inSection) {
            if (/^mcp_servers:\s*(\{\})?\s*$/.test(trimmed) && indent === 0) {
                inSection = true;
                sectionIndent = indent;
                currentName = '';
            }
            continue;
        }

        if (indent <= sectionIndent) {
            break;
        }

        const colonIdx = trimmed.indexOf(':');
        if (colonIdx === -1) continue;

        const key = trimmed.slice(0, colonIdx).trim().replace(/^['"]|['"]$/g, '');
        const val = trimmed.slice(colonIdx + 1).trim();

        if (currentName === '' || indent <= currentIndent) {
            currentName = key;
            currentIndent = indent;
            if (!rawMap.has(currentName)) {
                rawMap.set(currentName, {});
            }
            continue;
        }

        const entry = rawMap.get(currentName);
        if (!entry) continue;

        if (key === 'enabled') {
            entry.enabled = val.toLowerCase() !== 'false';
        } else if (key === 'disabled') {
            entry.enabled = val.toLowerCase() !== 'true';
        } else if (key === 'command') {
            entry.command = stripYamlQuotes(val);
        } else if (key === 'url' || key === 'server_url') {
            entry.url = stripYamlQuotes(val);
        } else if (key === 'transport' || key === 'type') {
            entry.transport = stripYamlQuotes(val).toLowerCase();
        } else if (key === 'args' && val.startsWith('[') && val.endsWith(']')) {
            entry.args = val
                .slice(1, -1)
                .split(',')
                .map((s) => stripYamlQuotes(s.trim()))
                .filter(Boolean);
        }
    }

    const servers: McpServerInfo[] = [];
    for (const [name, entry] of rawMap.entries()) {
        let transport: McpServerInfo['transport'] = 'unknown';
        if (entry.transport === 'stdio' || entry.transport === 'http' || entry.transport === 'sse') {
            transport = entry.transport;
        } else if (entry.url) {
            transport = String(entry.url).includes('/sse') ? 'sse' : 'http';
        } else if (entry.command) {
            transport = 'stdio';
        }
        servers.push({
            name,
            transport,
            command: entry.command,
            args: entry.args,
            url: entry.url,
            enabled: entry.enabled !== undefined ? Boolean(entry.enabled) : true
        });
    }
    return servers;
}

/**
 * Updates or inserts `enabled: true|false` inside a named entry under `mcp_servers:`
 * while leaving all unrelated YAML lines untouched.
 */
export function toggleMcpServerInYaml(
    content: string,
    serverName: string,
    enabled: boolean
): { changed: boolean; content: string } {
    const eol = content.includes('\r\n') ? '\r\n' : '\n';
    const lines = content.split(/\r?\n/);
    let inSection = false;
    let inTarget = false;
    let targetIndent = -1;
    let targetStartIdx = -1;
    let targetEndIdx = lines.length;
    let enabledLineIdx = -1;
    let childIndent = '    ';

    for (let i = 0; i < lines.length; i++) {
        const raw = lines[i] ?? '';
        const trimmed = raw.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const indent = raw.search(/\S/);

        if (!inSection) {
            if (/^mcp_servers:\s*$/.test(trimmed) && indent === 0) {
                inSection = true;
            }
            continue;
        }

        if (indent === 0) {
            if (inTarget) targetEndIdx = i;
            break;
        }

        if (!inTarget) {
            const m = trimmed.match(/^(['"]?)([^:'"]+)\1:\s*$/);
            if (m && m[2] === serverName) {
                inTarget = true;
                targetIndent = indent;
                targetStartIdx = i;
                childIndent = ' '.repeat(indent + 2);
            }
            continue;
        }

        if (indent <= targetIndent) {
            targetEndIdx = i;
            break;
        }

        childIndent = ' '.repeat(indent);
        if (/^enabled:\s*/.test(trimmed)) {
            enabledLineIdx = i;
        }
    }

    if (targetStartIdx === -1) {
        return { changed: false, content };
    }

    if (enabledLineIdx !== -1) {
        lines[enabledLineIdx] = `${childIndent}enabled: ${enabled ? 'true' : 'false'}`;
    } else {
        const insertAt = Math.min(targetEndIdx, targetStartIdx + 1);
        lines.splice(insertAt, 0, `${childIndent}enabled: ${enabled ? 'true' : 'false'}`);
    }

    return { changed: true, content: lines.join(eol) };
}

function stripYamlQuotes(val: string): string {
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        return val.slice(1, -1);
    }
    return val;
}
