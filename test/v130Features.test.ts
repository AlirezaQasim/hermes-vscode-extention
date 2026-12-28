import * as path from 'path';
import { Writable } from 'stream';
import { HermesACPClient } from '../src/acp/client';
import { PermissionHandler } from '../src/handlers/permissionHandler';
import { SessionController } from '../src/ui/controllers/sessionController';
import { isValidWebviewMessage } from '../src/ui/controllers/rpcGuard';
import {
    buildEnvContextLine,
    buildGoalPromptPrefix,
    readGuardrailYaml,
    sanitizeGoalSettings,
    safeResolveMemoryPath,
    updateGuardrailYaml
} from '../src/ui/controllers/goalConfigController';
import { Logger } from '../src/utils/logger';
import { ConfigService } from '../src/services/ConfigService';
import { SessionService } from '../src/services/SessionService';

describe('v1.3.0 P0 session/cancel JSON-RPC notification contract', () => {
    it('sends session/cancel WITHOUT an id field so Hermes ACP notification router dispatches it', async () => {
        const written: string[] = [];
        const fakeStdin = new Writable({
            write(chunk, _enc, cb) {
                written.push(chunk.toString('utf8'));
                cb();
            }
        });
        const logger = new Logger();
        const client = new HermesACPClient(logger);
        (client as any).process = { stdin: fakeStdin };

        await client.cancelTurn('sess-123');
        expect(written).toHaveLength(1);
        const parsed = JSON.parse(written[0]!.trim());
        expect(parsed).toEqual({
            jsonrpc: '2.0',
            method: 'session/cancel',
            params: { sessionId: 'sess-123' }
        });
        expect('id' in parsed).toBe(false);
    });
});

describe('v1.3.0 active context window vs cumulative session token separation', () => {
    it('never lets cumulative DB tokens or PromptResponse totals overwrite active context window', () => {
        const logger = new Logger();
        const configService = new ConfigService(logger);
        const sessionService = new SessionService(logger);
        const sc = new SessionController(logger, configService, sessionService);
        const modelConfig = { current: { provider: 'openrouter', model: 'recursive/flint-v1.1:free' } };

        // 1. Live ACP usage_update reports 64,336 tokens inside a 262,144 context window
        const afterLive = sc.buildTokenUsageSnapshot({
            modelConfig,
            quotaInfo: null,
            prevTokenUsage: null,
            usage: { promptTokens: 64336, completionTokens: 0, totalTokens: 64336, maxContextTokens: 262144, isContextWindow: true },
            dbUsage: { inputTokens: 809149, outputTokens: 17182, cacheReadTokens: 1352960, apiCallCount: 51 }
        });
        expect(afterLive.contextUsed).toBe(64336);
        expect(afterLive.maxContext).toBe(262144);
        expect(afterLive.percentUsed).toBeCloseTo(24.5, 1);
        expect(afterLive.sessionInputTokens).toBe(809149);
        expect(afterLive.sessionOutputTokens).toBe(17182);
        expect(afterLive.sessionTotalTokens).toBe(826331);

        // 2. Subsequent cumulative PromptResponse.usage (isContextWindow: false) must NOT clobber contextUsed!
        const afterTurn = sc.buildTokenUsageSnapshot({
            modelConfig,
            quotaInfo: null,
            prevTokenUsage: afterLive,
            usage: { promptTokens: 810000, completionTokens: 18000, totalTokens: 828000, isContextWindow: false },
            dbUsage: { inputTokens: 810000, outputTokens: 18000, apiCallCount: 52 }
        });
        expect(afterTurn.contextUsed).toBe(64336);
        expect(afterTurn.percentUsed).toBeCloseTo(24.5, 1);
        expect(afterTurn.sessionTotalTokens).toBe(828000);
        configService.dispose();
        sessionService.dispose();
    });
});

describe('v1.3.0 PermissionHandler cancelAllPending', () => {
    it('cancels all pending request keys without clearing session allowlist', () => {
        const handler = new PermissionHandler(new Logger());
        (handler as any).pendingRequests.set('req-1', { sessionId: 's1', toolCall: {}, options: [] });
        (handler as any).pendingRequests.set('req-2', { sessionId: 's1', toolCall: {}, options: [] });
        const cancelled = handler.cancelAllPending();
        expect(cancelled.sort()).toEqual(['req-1', 'req-2']);
        expect(handler.getPendingRequests()).toHaveLength(0);
    });
});

describe('v1.3.0 Goal architecture prompt builder, YAML guardrails & memory path safety', () => {
    const sampleYaml = [
        'model:',
        '  default: recursive/flint-v1.1:free',
        'compression:',
        '  enabled: true',
        '  threshold: 0.52',
        'tool_loop_guardrails:',
        '  warnings_enabled: true',
        '  hard_stop_enabled: false',
        '  hard_stop_after:',
        '    exact_failure: 5',
        '    same_tool_failure: 8',
        'memory:',
        '  memory_char_limit: 2200',
        '  user_char_limit: 1375'
    ].join('\n');

    it('reads and surgically updates compression & tool_loop_guardrails without touching other keys', () => {
        const parsed = readGuardrailYaml(sampleYaml);
        expect(parsed.compressionThreshold).toBe(0.52);
        expect(parsed.hardStopEnabled).toBe(false);
        expect(parsed.hardStopExactFailure).toBe(5);
        expect(parsed.memoryCharLimit).toBe(2200);

        const updated = updateGuardrailYaml(sampleYaml, {
            compressionThreshold: 0.80,
            hardStopEnabled: true,
            hardStopExactFailure: 3,
            hardStopSameToolFailure: 6
        });
        expect(updated).toContain('default: recursive/flint-v1.1:free');
        const reParsed = readGuardrailYaml(updated);
        expect(reParsed.compressionThreshold).toBe(0.8);
        expect(reParsed.hardStopEnabled).toBe(true);
        expect(reParsed.hardStopExactFailure).toBe(3);
        expect(reParsed.hardStopSameToolFailure).toBe(6);

        // Clamp out-of-range values
        const clamped = readGuardrailYaml(updateGuardrailYaml(sampleYaml, { compressionThreshold: 5.0, hardStopExactFailure: 0 }));
        expect(clamped.compressionThreshold).toBe(0.95);
        expect(clamped.hardStopExactFailure).toBe(2);
    });

    it('builds environment-aware Goal Mode prefix honoring toggles and sanitizes bounds', () => {
        const s = sanitizeGoalSettings({
            injectEnvContext: true,
            requireVerification: true,
            proposeBeforeOutOfScope: true,
            injectAgentsMdSummary: true,
            circuitBreakerFailures: 999
        });
        expect(s.circuitBreakerFailures).toBe(20);
        const prompt = buildGoalPromptPrefix(s, 'C:\\Projects\\Fury', 'Use cargo check.', 'win32');
        expect(prompt).toContain('PowerShell');
        expect(prompt).toContain('PROPOSE');
        expect(prompt).toContain('Use cargo check.');
        expect(buildEnvContextLine('/work', 'linux')).toContain('POSIX shell');
    });

    it('resolves memory paths strictly inside Hermes memories dir or workspace root', () => {
        const memPath = safeResolveMemoryPath('memory', 'C:\\Hermes', 'C:\\Work');
        const userPath = safeResolveMemoryPath('user', 'C:\\Hermes', 'C:\\Work');
        const agentsPath = safeResolveMemoryPath('agents', 'C:\\Hermes', 'C:\\Work');
        expect(path.basename(memPath)).toBe('MEMORY.md');
        expect(path.basename(userPath)).toBe('USER.md');
        expect(path.basename(agentsPath)).toBe('AGENTS.md');
        expect(() => safeResolveMemoryPath('../secret' as any, 'C:\\Hermes', 'C:\\Work')).toThrow();
    });

    it('accepts new v1.3.0 RPC messages in guard', () => {
        expect(isValidWebviewMessage({ type: 'saveGoalSettings', settings: {} })).toBe(true);
        expect(isValidWebviewMessage({ type: 'saveGuardrailConfig', patch: {} })).toBe(true);
        expect(isValidWebviewMessage({ type: 'loadMemoryFiles' })).toBe(true);
        expect(isValidWebviewMessage({ type: 'saveMemoryFile', kind: 'user', content: 'ok' })).toBe(true);
    });

    it('uses Hermes Portal CSS selectors for Marketplace capsule without missing trigger or sort pill styles', () => {
        const fs = require('fs');
        const css: string = fs.readFileSync(path.join(process.cwd(), 'src', 'ui', 'chatView.css'), 'utf8');
        expect(css).toContain('.marketplace-capsule-trigger');
        expect(css).toContain('.marketplace-hover-panel');
        expect(css).toContain('.mkt-sort-pill.active');
        expect(css).toContain('.mkt-refresh-btn');
        expect(css).toContain('body.vscode-light .tasks-drawer-body');
        expect(css).toContain('.gateway-notice-card');
        expect(css).toContain('@media (prefers-reduced-motion: reduce)');
    });
});
