import { clampFloatingRect } from '../src/ui/webview/utils/floatingPosition';
import { parseMcpServersYaml, toggleMcpServerInYaml } from '../src/services/McpService';
import { formatDiagnosticsSummary } from '../src/services/ContextService';
import { parsePlanEntries, extractThinkingAndContent, SessionController } from '../src/ui/controllers/sessionController';
import { isValidWebviewMessage } from '../src/ui/controllers/rpcGuard';
import { PermissionHandler } from '../src/handlers/permissionHandler';
import { Logger } from '../src/utils/logger';
import { ConfigService } from '../src/services/ConfigService';
import { SessionService } from '../src/services/SessionService';

describe('v1.2.0 floatingPosition clamp/flip geometry', () => {
    it('clamps right-edge overflow inside a 260px narrow sidebar (LTR)', () => {
        const res = clampFloatingRect(
            { width: 260, height: 600 },
            { left: 210, top: 530, right: 242, bottom: 562, width: 32, height: 32 },
            { width: 225, height: 300 },
            { preferTop: true, isRtl: false, padding: 8, gap: 8 }
        );
        expect(res.left).toBeGreaterThanOrEqual(8);
        expect(res.left + Math.min(225, res.maxWidth)).toBeLessThanOrEqual(252);
        expect(res.flipped).toBe(false);
        expect(res.top).toBeGreaterThanOrEqual(8);
    });

    it('clamps left-edge overflow in RTL mode at 360px', () => {
        const res = clampFloatingRect(
            { width: 360, height: 600 },
            { left: 10, top: 530, right: 42, bottom: 562, width: 32, height: 32 },
            { width: 240, height: 260 },
            { preferTop: true, isRtl: true, padding: 8, gap: 8 }
        );
        expect(res.left).toBe(8);
        expect(res.left + 240).toBeLessThanOrEqual(352);
        expect(res.flipped).toBe(false);
    });

    it('flips downward when there is not enough space above the anchor', () => {
        const res = clampFloatingRect(
            { width: 540, height: 600 },
            { left: 100, top: 40, right: 140, bottom: 72, width: 40, height: 32 },
            { width: 220, height: 300 },
            { preferTop: true, isRtl: false, padding: 8, gap: 8 }
        );
        expect(res.flipped).toBe(true);
        expect(res.top).toBe(80);
        expect(res.maxHeight).toBeGreaterThanOrEqual(120);
    });

    it('flips upward when anchor is near bottom and preferTop is false', () => {
        const res = clampFloatingRect(
            { width: 720, height: 500 },
            { left: 500, top: 450, right: 560, bottom: 482, width: 60, height: 32 },
            { width: 220, height: 220 },
            { preferTop: false, align: 'end', isRtl: false, padding: 8, gap: 8 }
        );
        expect(res.flipped).toBe(true);
        expect(res.top + 220).toBeLessThanOrEqual(450);
        expect(res.left).toBe(340);
    });
});

describe('v1.2.0 McpService YAML parsing and safe toggling', () => {
    const sampleYaml = [
        'model:',
        '  default: z-ai/glm-5.3:free',
        '  provider: openrouter',
        'mcp_servers:',
        '  filesystem:',
        '    command: npx',
        '    args: ["-y", "@modelcontextprotocol/server-filesystem", "."]',
        '    enabled: true',
        '  remote_docs:',
        '    url: https://docs.example.com/mcp',
        'agent:',
        '  reasoning_effort: high'
    ].join('\n');

    it('parses stdio and http servers from config.yaml without external deps', () => {
        const servers = parseMcpServersYaml(sampleYaml);
        expect(servers).toHaveLength(2);
        expect(servers[0]).toMatchObject({
            name: 'filesystem',
            transport: 'stdio',
            command: 'npx',
            args: ['-y', '@modelcontextprotocol/server-filesystem', '.'],
            enabled: true
        });
        expect(servers[1]).toMatchObject({
            name: 'remote_docs',
            transport: 'http',
            url: 'https://docs.example.com/mcp',
            enabled: true
        });
    });

    it('toggles enabled flag without clobbering unrelated config sections', () => {
        const off = toggleMcpServerInYaml(sampleYaml, 'filesystem', false);
        expect(off.changed).toBe(true);
        expect(off.content).toContain('default: z-ai/glm-5.3:free');
        expect(off.content).toContain('reasoning_effort: high');
        expect(parseMcpServersYaml(off.content).find((s) => s.name === 'filesystem')?.enabled).toBe(false);

        const inserted = toggleMcpServerInYaml(sampleYaml, 'remote_docs', false);
        expect(inserted.changed).toBe(true);
        expect(parseMcpServersYaml(inserted.content).find((s) => s.name === 'remote_docs')?.enabled).toBe(false);

        const missing = toggleMcpServerInYaml(sampleYaml, 'nonexistent', false);
        expect(missing.changed).toBe(false);
    });
});

describe('v1.2.0 plan/todo parsing, thinking split, diagnostics & RPC guard', () => {
    it('parses ACP plan entries, Hermes todo payloads, and markdown checklists', () => {
        const acp = parsePlanEntries([
            { content: 'Fix clamping', status: 'completed' },
            { title: 'Verify RTL', status: 'in_progress' },
            { label: 'Package VSIX', status: 'pending' }
        ]);
        expect(acp.map((i) => i.status)).toEqual(['done', 'running', 'pending']);

        const todo = parsePlanEntries({
            todos: [{ id: 't1', task: 'Run tests', done: true }]
        });
        expect(todo).toEqual([{ id: 't1', label: 'Run tests', status: 'done' }]);

        const md = parsePlanEntries('- [x] Done step\n- [~] Active step\n- [ ] Queued step');
        expect(md.map((i) => i.status)).toEqual(['done', 'running', 'pending']);
    });

    it('extracts <think> blocks cleanly from assistant responses', () => {
        const parsed = extractThinkingAndContent('<think>checking math</think>Result is 42.');
        expect(parsed.thinking).toBe('checking math');
        expect(parsed.content).toBe('Result is 42.');
    });

    it('formats VS Code diagnostics summary cleanly', () => {
        expect(formatDiagnosticsSummary([])).toContain('No errors');
        const out = formatDiagnosticsSummary([
            { file: 'app.ts', line: 12, severity: 'ERROR', message: 'Missing type', source: 'ts' }
        ]);
        expect(out).toBe('ERROR app.ts:12 [ts] — Missing type');
    });

    it('validates Webview RPC message shapes strictly', () => {
        expect(isValidWebviewMessage({ type: 'sendPrompt', text: 'hi' })).toBe(true);
        expect(isValidWebviewMessage({ type: 'permissionDecision', requestId: '1', decision: 'allow_once' })).toBe(true);
        expect(isValidWebviewMessage({ type: 'bogusUnknownEvent' })).toBe(false);
        expect(isValidWebviewMessage(null)).toBe(false);
        expect(isValidWebviewMessage('raw-string')).toBe(false);
    });

    it('never leaks raw "${workspaceFolder}" from SessionController.resolveCurrentCwd', () => {
        const logger = new Logger('TestSessCtrl');
        const cfg = new ConfigService(logger);
        const sess = new SessionService(logger);
        const ctrl = new SessionController(logger, cfg, sess);
        const resolved = ctrl.resolveCurrentCwd('${workspaceFolder}', '${workspaceFolder}');
        expect(resolved).not.toBe('${workspaceFolder}');
        expect(resolved.length).toBeGreaterThan(0);
        cfg.dispose();
        sess.dispose();
    });
});

describe('v1.2.0 PermissionHandler inline approval & allow_session scoping', () => {
    it('routes approval to inline callback and remembers allow_session until cleared', async () => {
        const logger = new Logger('TestPermV120');
        logger.setLevel('error');
        const ph = new PermissionHandler(logger);

        const inlineMock = jest.fn().mockResolvedValue('allow_session');
        ph.setInlineApprovalHandler(inlineMock);

        const req = {
            sessionId: 's1',
            requestId: 'r1',
            toolCall: { title: 'Edit file', kind: 'edit' },
            options: [
                { optionId: 'allow_once', kind: 'allow_once', name: 'Allow' },
                { optionId: 'deny', kind: 'reject_once', name: 'Deny' }
            ]
        };

        const first = await ph.handleRequest(req);
        expect(first).toBe('allow_once');
        expect(inlineMock).toHaveBeenCalledTimes(1);

        // Second edit request in same session auto-allows without re-prompting
        const second = await ph.handleRequest({ ...req, requestId: 'r2' });
        expect(second).toBe('allow_once');
        expect(inlineMock).toHaveBeenCalledTimes(1);

        // Clearing allowlist re-prompts next edit
        ph.clearSessionAllowlist();
        const third = await ph.handleRequest({ ...req, requestId: 'r3' });
        expect(third).toBe('allow_once');
        expect(inlineMock).toHaveBeenCalledTimes(2);
    });
});
