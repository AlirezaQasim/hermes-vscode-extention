import * as fs from 'fs';
import * as path from 'path';
import type { Logger } from '../../utils/logger';
import { getHermesHome } from '../../utils/hermesPaths';

export interface GoalArchitectureSettings {
    injectEnvContext: boolean;
    requireVerification: boolean;
    proposeBeforeOutOfScope: boolean;
    injectAgentsMdSummary: boolean;
    circuitBreakerEnabled: boolean;
    circuitBreakerFailures: number;
    circuitBreakerMinutes: number;
}

export interface HermesGuardrailConfig {
    compressionEnabled: boolean;
    compressionThreshold: number;
    warningsEnabled: boolean;
    hardStopEnabled: boolean;
    hardStopExactFailure: number;
    hardStopSameToolFailure: number;
    memoryCharLimit: number;
    userCharLimit: number;
}

export type MemoryFileKind = 'memory' | 'user' | 'agents';

export interface MemoryFileEntry {
    kind: MemoryFileKind;
    label: string;
    path: string;
    content: string;
    charCount: number;
    charLimit: number;
    exists: boolean;
}

export const DEFAULT_GOAL_SETTINGS: GoalArchitectureSettings = {
    injectEnvContext: true,
    requireVerification: true,
    proposeBeforeOutOfScope: true,
    injectAgentsMdSummary: false,
    circuitBreakerEnabled: true,
    circuitBreakerFailures: 3,
    circuitBreakerMinutes: 15
};

export const DEFAULT_GUARDRAIL_CONFIG: HermesGuardrailConfig = {
    compressionEnabled: true,
    compressionThreshold: 0.52,
    warningsEnabled: true,
    hardStopEnabled: false,
    hardStopExactFailure: 5,
    hardStopSameToolFailure: 8,
    memoryCharLimit: 2200,
    userCharLimit: 1375
};

export function sanitizeGoalSettings(raw: Partial<GoalArchitectureSettings> | undefined): GoalArchitectureSettings {
    const src = raw || {};
    const failures = Number(src.circuitBreakerFailures);
    const minutes = Number(src.circuitBreakerMinutes);
    return {
        injectEnvContext: src.injectEnvContext !== undefined ? Boolean(src.injectEnvContext) : DEFAULT_GOAL_SETTINGS.injectEnvContext,
        requireVerification: src.requireVerification !== undefined ? Boolean(src.requireVerification) : DEFAULT_GOAL_SETTINGS.requireVerification,
        proposeBeforeOutOfScope: src.proposeBeforeOutOfScope !== undefined ? Boolean(src.proposeBeforeOutOfScope) : DEFAULT_GOAL_SETTINGS.proposeBeforeOutOfScope,
        injectAgentsMdSummary: src.injectAgentsMdSummary !== undefined ? Boolean(src.injectAgentsMdSummary) : DEFAULT_GOAL_SETTINGS.injectAgentsMdSummary,
        circuitBreakerEnabled: src.circuitBreakerEnabled !== undefined ? Boolean(src.circuitBreakerEnabled) : DEFAULT_GOAL_SETTINGS.circuitBreakerEnabled,
        circuitBreakerFailures: Number.isFinite(failures) ? Math.min(20, Math.max(2, Math.round(failures))) : DEFAULT_GOAL_SETTINGS.circuitBreakerFailures,
        circuitBreakerMinutes: Number.isFinite(minutes) ? Math.min(120, Math.max(3, Math.round(minutes))) : DEFAULT_GOAL_SETTINGS.circuitBreakerMinutes
    };
}

export function buildEnvContextLine(cwd: string, platform: NodeJS.Platform = process.platform): string {
    const shell = platform === 'win32' ? 'PowerShell (avoid Linux-only paths like /usr/local/bin or wine/which)' : 'POSIX shell';
    return `[Environment: OS=${platform} | Shell=${shell} | Workspace=${cwd}]`;
}

export function buildGoalPromptPrefix(
    settings: GoalArchitectureSettings,
    cwd: string,
    agentsMdSnippet?: string,
    platform: NodeJS.Platform = process.platform
): string {
    const lines: string[] = [
        '[AUTONOMOUS GOAL MODE — Workspace-scoped]',
        'Execute the task below end-to-end using your available tools (`todo`, `delegate_task`, `terminal`, file tools):',
        '1. Plan: break work into clear checklist items via `todo` / ACP plan.',
        '2. Build: make minimal, clean edits strictly inside the active workspace.'
    ];
    let step = 3;
    if (settings.requireVerification) {
        lines.push(`${step}. Verify/Test: run relevant build/lint/test commands and confirm real exit codes.`);
        step++;
        lines.push(`${step}. Self-Fix: fix any failures you find and re-verify.`);
        step++;
    }
    if (settings.proposeBeforeOutOfScope) {
        lines.push(`${step}. Scope & Adaptation: apply explicit workspace/user conventions automatically on edited files; PROPOSE (do not silently execute) out-of-scope refactors, new dependencies, or system-path writes.`);
        step++;
    }
    lines.push(`${step}. Summary: finish concisely with exact files changed and verification results.`);
    if (settings.injectEnvContext) {
        lines.push(buildEnvContextLine(cwd, platform));
    }
    if (settings.injectAgentsMdSummary && agentsMdSnippet && agentsMdSnippet.trim()) {
        const trimmed = agentsMdSnippet.trim().slice(0, 1800);
        lines.push('[Workspace AGENTS.md excerpt]');
        lines.push(trimmed);
        lines.push('[/Workspace AGENTS.md]');
    }
    lines.push('---');
    return lines.join('\n');
}

function parseBool(val: string, fallback: boolean): boolean {
    if (val === 'true') return true;
    if (val === 'false') return false;
    return fallback;
}

function parseSectionMap(yamlContent: string): Map<string, Map<string, string>> {
    const sections = new Map<string, Map<string, string>>();
    let topSection = '';
    let subSection = '';

    for (const rawLine of yamlContent.split(/\r?\n/)) {
        const noComment = rawLine.replace(/#.*$/, '');
        if (!noComment.trim()) continue;
        const indent = noComment.search(/\S/);
        const trimmed = noComment.trim();
        const colon = trimmed.indexOf(':');
        if (colon === -1) continue;
        const key = trimmed.slice(0, colon).trim();
        const val = trimmed.slice(colon + 1).trim();

        if (indent === 0) {
            topSection = key;
            subSection = '';
            if (!sections.has(topSection)) sections.set(topSection, new Map());
            if (val !== '') sections.get(topSection)!.set('', val);
        } else if (topSection && indent === 2) {
            if (val === '') {
                subSection = key;
            } else {
                subSection = '';
                sections.get(topSection)!.set(key, val);
            }
        } else if (topSection && subSection && indent >= 4 && val !== '') {
            sections.get(topSection)!.set(`${subSection}.${key}`, val);
        }
    }
    return sections;
}

export function readGuardrailYaml(yamlContent: string): HermesGuardrailConfig {
    const sec = parseSectionMap(yamlContent);
    const comp = sec.get('compression');
    const guard = sec.get('tool_loop_guardrails');
    const mem = sec.get('memory');

    const thresh = Number(comp?.get('threshold'));
    const exactFail = Number(guard?.get('hard_stop_after.exact_failure'));
    const sameToolFail = Number(guard?.get('hard_stop_after.same_tool_failure'));
    const memLimit = Number(mem?.get('memory_char_limit'));
    const userLimit = Number(mem?.get('user_char_limit'));

    return {
        compressionEnabled: parseBool(comp?.get('enabled') || '', DEFAULT_GUARDRAIL_CONFIG.compressionEnabled),
        compressionThreshold: Number.isFinite(thresh) && thresh >= 0.2 && thresh <= 0.95 ? thresh : DEFAULT_GUARDRAIL_CONFIG.compressionThreshold,
        warningsEnabled: parseBool(guard?.get('warnings_enabled') || '', DEFAULT_GUARDRAIL_CONFIG.warningsEnabled),
        hardStopEnabled: parseBool(guard?.get('hard_stop_enabled') || '', DEFAULT_GUARDRAIL_CONFIG.hardStopEnabled),
        hardStopExactFailure: Number.isFinite(exactFail) && exactFail >= 2 ? Math.round(exactFail) : DEFAULT_GUARDRAIL_CONFIG.hardStopExactFailure,
        hardStopSameToolFailure: Number.isFinite(sameToolFail) && sameToolFail >= 2 ? Math.round(sameToolFail) : DEFAULT_GUARDRAIL_CONFIG.hardStopSameToolFailure,
        memoryCharLimit: Number.isFinite(memLimit) && memLimit >= 200 ? Math.round(memLimit) : DEFAULT_GUARDRAIL_CONFIG.memoryCharLimit,
        userCharLimit: Number.isFinite(userLimit) && userLimit >= 200 ? Math.round(userLimit) : DEFAULT_GUARDRAIL_CONFIG.userCharLimit
    };
}

function setNestedYamlKey(lines: string[], section: string, keyPath: string, valueLiteral: string): string[] {
    const parts = keyPath.split('.');
    const sectionHeader = `${section}:`;
    let secStart = -1;
    let secEnd = lines.length;

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i]!;
        if (line.search(/\S/) === 0 && line.trim() === sectionHeader) {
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
        const out = [...lines];
        if (out.length > 0 && out[out.length - 1]!.trim() !== '') out.push('');
        out.push(sectionHeader);
        if (parts.length === 1) {
            out.push(`  ${parts[0]}: ${valueLiteral}`);
        } else {
            out.push(`  ${parts[0]}:`);
            out.push(`    ${parts[1]}: ${valueLiteral}`);
        }
        return out;
    }

    const out = [...lines];
    if (parts.length === 1) {
        const target = parts[0]!;
        const keyRe = new RegExp(`^(\\s{2})${target}\\s*:.*$`);
        for (let i = secStart + 1; i < secEnd; i++) {
            const m = out[i]!.match(keyRe);
            if (m) {
                out[i] = `${m[1]}${target}: ${valueLiteral}`;
                return out;
            }
        }
        out.splice(secStart + 1, 0, `  ${target}: ${valueLiteral}`);
        return out;
    }

    const sub = parts[0]!;
    const leaf = parts[1]!;
    let subStart = -1;
    let subEnd = secEnd;
    const subRe = new RegExp(`^\\s{2}${sub}\\s*:\\s*$`);
    for (let i = secStart + 1; i < secEnd; i++) {
        if (subRe.test(out[i]!)) {
            subStart = i;
            for (let j = i + 1; j < secEnd; j++) {
                const nl = out[j]!;
                if (nl.trim() && !nl.trim().startsWith('#') && nl.search(/\S/) <= 2) {
                    subEnd = j;
                    break;
                }
            }
            break;
        }
    }
    if (subStart === -1) {
        out.splice(secEnd, 0, `  ${sub}:`, `    ${leaf}: ${valueLiteral}`);
        return out;
    }
    const leafRe = new RegExp(`^(\\s{4})${leaf}\\s*:.*$`);
    for (let i = subStart + 1; i < subEnd; i++) {
        const m = out[i]!.match(leafRe);
        if (m) {
            out[i] = `${m[1]}${leaf}: ${valueLiteral}`;
            return out;
        }
    }
    out.splice(subStart + 1, 0, `    ${leaf}: ${valueLiteral}`);
    return out;
}

export function updateGuardrailYaml(yamlContent: string, patch: Partial<HermesGuardrailConfig>): string {
    const eol = yamlContent.includes('\r\n') ? '\r\n' : '\n';
    let lines = yamlContent.split(/\r?\n/);

    if (patch.compressionEnabled !== undefined) {
        lines = setNestedYamlKey(lines, 'compression', 'enabled', patch.compressionEnabled ? 'true' : 'false');
    }
    if (patch.compressionThreshold !== undefined && Number.isFinite(patch.compressionThreshold)) {
        const clamped = Math.min(0.95, Math.max(0.2, Math.round(patch.compressionThreshold * 100) / 100));
        lines = setNestedYamlKey(lines, 'compression', 'threshold', String(clamped));
    }
    if (patch.warningsEnabled !== undefined) {
        lines = setNestedYamlKey(lines, 'tool_loop_guardrails', 'warnings_enabled', patch.warningsEnabled ? 'true' : 'false');
    }
    if (patch.hardStopEnabled !== undefined) {
        lines = setNestedYamlKey(lines, 'tool_loop_guardrails', 'hard_stop_enabled', patch.hardStopEnabled ? 'true' : 'false');
    }
    if (patch.hardStopExactFailure !== undefined && Number.isFinite(patch.hardStopExactFailure)) {
        const clamped = Math.min(50, Math.max(2, Math.round(patch.hardStopExactFailure)));
        lines = setNestedYamlKey(lines, 'tool_loop_guardrails', 'hard_stop_after.exact_failure', String(clamped));
    }
    if (patch.hardStopSameToolFailure !== undefined && Number.isFinite(patch.hardStopSameToolFailure)) {
        const clamped = Math.min(50, Math.max(2, Math.round(patch.hardStopSameToolFailure)));
        lines = setNestedYamlKey(lines, 'tool_loop_guardrails', 'hard_stop_after.same_tool_failure', String(clamped));
    }

    return lines.join(eol);
}

/**
 * Strictly maps an allowlisted memory kind to its canonical file path with containment verification.
 */
export function safeResolveMemoryPath(kind: MemoryFileKind, hermesHome: string, workspaceCwd: string): string {
    if (kind === 'memory' || kind === 'user') {
        const memDir = path.resolve(hermesHome, 'memories');
        const target = path.resolve(memDir, kind === 'memory' ? 'MEMORY.md' : 'USER.md');
        if (!target.startsWith(memDir + path.sep)) {
            throw new Error('Invalid memory file target');
        }
        return target;
    }
    if (kind === 'agents') {
        const root = path.resolve(workspaceCwd);
        const target = path.resolve(root, 'AGENTS.md');
        if (!target.startsWith(root + path.sep)) {
            throw new Error('Invalid AGENTS.md target');
        }
        return target;
    }
    throw new Error(`Unsupported memory kind: ${String(kind)}`);
}

export class GoalConfigController {
    private logger: Logger;
    private hermesHome: string;
    private configPath: string;

    constructor(logger: Logger) {
        this.logger = logger;
        this.hermesHome = getHermesHome();
        this.configPath = path.join(this.hermesHome, 'config.yaml');
    }

    public readGuardrails(): HermesGuardrailConfig {
        try {
            if (!fs.existsSync(this.configPath)) return { ...DEFAULT_GUARDRAIL_CONFIG };
            const raw = fs.readFileSync(this.configPath, 'utf8');
            return readGuardrailYaml(raw);
        } catch (err) {
            this.logger.warn('Failed to read Hermes guardrail config:', err);
            return { ...DEFAULT_GUARDRAIL_CONFIG };
        }
    }

    public async saveGuardrails(patch: Partial<HermesGuardrailConfig>): Promise<HermesGuardrailConfig> {
        const currentRaw = fs.existsSync(this.configPath) ? await fs.promises.readFile(this.configPath, 'utf8') : '';
        const updated = updateGuardrailYaml(currentRaw, patch);
        await fs.promises.mkdir(path.dirname(this.configPath), { recursive: true });
        await fs.promises.writeFile(this.configPath, updated, 'utf8');
        return readGuardrailYaml(updated);
    }

    public readMemoryFiles(workspaceCwd: string): MemoryFileEntry[] {
        const guard = this.readGuardrails();
        const specs: Array<{ kind: MemoryFileKind; label: string; limit: number }> = [
            { kind: 'memory', label: 'MEMORY.md (Hermes)', limit: guard.memoryCharLimit },
            { kind: 'user', label: 'USER.md (Hermes)', limit: guard.userCharLimit },
            { kind: 'agents', label: 'AGENTS.md (Workspace)', limit: 12000 }
        ];
        return specs.map((spec) => {
            const p = safeResolveMemoryPath(spec.kind, this.hermesHome, workspaceCwd);
            let exists = false;
            let content = '';
            try {
                if (fs.existsSync(p)) {
                    exists = true;
                    content = fs.readFileSync(p, 'utf8');
                }
            } catch (err) {
                this.logger.warn(`Failed reading ${spec.kind} file:`, err);
            }
            return {
                kind: spec.kind,
                label: spec.label,
                path: p,
                content,
                charCount: content.length,
                charLimit: spec.limit,
                exists
            };
        });
    }

    public async saveMemoryFile(kind: MemoryFileKind, content: string, workspaceCwd: string): Promise<MemoryFileEntry[]> {
        const target = safeResolveMemoryPath(kind, this.hermesHome, workspaceCwd);
        await fs.promises.mkdir(path.dirname(target), { recursive: true });
        await fs.promises.writeFile(target, content, 'utf8');
        return this.readMemoryFiles(workspaceCwd);
    }
}
