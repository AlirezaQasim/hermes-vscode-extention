import * as vscode from 'vscode';
import * as path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import type { AttachmentItem } from '../ui/webview/types';

const execFileAsync = promisify(execFile);

export type ContextKind = 'file' | 'selection' | 'problems' | 'git';

const MAX_CONTEXT_CHARS = 18000;

/**
 * Pure formatter converting VS Code Diagnostics into compact LLM-readable text.
 */
export function formatDiagnosticsSummary(
    entries: Array<{ file: string; line: number; severity: string; message: string; source?: string | undefined }>
): string {
    if (!entries.length) {
        return 'No errors or warnings reported in open workspace diagnostics.';
    }
    const capped = entries.slice(0, 60);
    const lines = capped.map((d) => {
        const src = d.source ? ` [${d.source}]` : '';
        return `${d.severity} ${d.file}:${d.line}${src} — ${d.message}`;
    });
    if (entries.length > capped.length) {
        lines.push(`... (${entries.length - capped.length} more diagnostic item(s) omitted)`);
    }
    return lines.join('\n').slice(0, MAX_CONTEXT_CHARS);
}

/**
 * Collects live VS Code context (`@file`, `@selection`, `@problems`, `@git`) as safe AttachmentItems.
 */
export class ContextService {
    public async collect(kind: ContextKind, cwd: string): Promise<AttachmentItem | null> {
        switch (kind) {
            case 'file':
                return this.collectActiveFile();
            case 'selection':
                return this.collectSelection();
            case 'problems':
                return this.collectProblems();
            case 'git':
                return this.collectGitContext(cwd);
            default:
                return null;
        }
    }

    private collectActiveFile(): AttachmentItem | null {
        const editor = vscode.window.activeTextEditor;
        if (!editor) return null;
        const doc = editor.document;
        const content = doc.getText().slice(0, MAX_CONTEXT_CHARS);
        const name = path.basename(doc.uri.fsPath) || 'active-file';
        return {
            id: `ctx-file-${Date.now()}`,
            name: `@file:${name}`,
            type: 'file',
            path: doc.uri.fsPath,
            size: content.length,
            content: `# Active File: ${doc.uri.fsPath}\n\`\`\`${doc.languageId || ''}\n${content}\n\`\`\``
        };
    }

    private collectSelection(): AttachmentItem | null {
        const editor = vscode.window.activeTextEditor;
        if (!editor) return null;
        const sel = editor.selection;
        const selected = sel && !sel.isEmpty ? editor.document.getText(sel) : '';
        if (!selected.trim()) {
            return null;
        }
        const doc = editor.document;
        const name = path.basename(doc.uri.fsPath) || 'selection';
        const lineRange = `L${sel.start.line + 1}-L${sel.end.line + 1}`;
        const content = selected.slice(0, MAX_CONTEXT_CHARS);
        return {
            id: `ctx-sel-${Date.now()}`,
            name: `@selection:${name}:${lineRange}`,
            type: 'file',
            path: doc.uri.fsPath,
            size: content.length,
            content: `# Editor Selection: ${doc.uri.fsPath} (${lineRange})\n\`\`\`${doc.languageId || ''}\n${content}\n\`\`\``
        };
    }

    private collectProblems(): AttachmentItem {
        const raw = vscode.languages.getDiagnostics();
        const items: Array<{ file: string; line: number; severity: string; message: string; source?: string | undefined }> = [];
        const severityLabel = (s: number): string => {
            if (s === 0) return 'ERROR';
            if (s === 1) return 'WARN';
            if (s === 2) return 'INFO';
            return 'HINT';
        };
        for (const [uri, diags] of raw) {
            const file = path.basename(uri.fsPath || String(uri));
            for (const d of diags) {
                items.push({
                    file,
                    line: (d.range?.start?.line ?? 0) + 1,
                    severity: severityLabel(d.severity),
                    message: String(d.message || '').replace(/\s+/g, ' ').trim(),
                    source: d.source
                });
            }
        }
        const content = formatDiagnosticsSummary(items);
        return {
            id: `ctx-prob-${Date.now()}`,
            name: `@problems (${items.length})`,
            type: 'file',
            size: content.length,
            content: `# Workspace Problems\n${content}`
        };
    }

    private async collectGitContext(cwd: string): Promise<AttachmentItem> {
        let statusOut = '';
        let diffOut = '';
        try {
            const s = await execFileAsync('git', ['status', '--short'], { cwd, timeout: 5000, maxBuffer: 512 * 1024 });
            statusOut = s.stdout.trim();
        } catch (err: any) {
            statusOut = `git status unavailable: ${err?.message || err}`;
        }
        try {
            const d = await execFileAsync('git', ['diff', '--no-color'], { cwd, timeout: 6000, maxBuffer: 1024 * 1024 });
            diffOut = d.stdout.trim();
            if (!diffOut) {
                const staged = await execFileAsync('git', ['diff', '--cached', '--no-color'], { cwd, timeout: 5000, maxBuffer: 1024 * 1024 });
                diffOut = staged.stdout.trim();
            }
        } catch {
            diffOut = '';
        }
        const combined = [
            '# Git Status',
            statusOut || '(working tree clean)',
            '',
            '# Git Diff',
            diffOut ? diffOut.slice(0, MAX_CONTEXT_CHARS - 2000) : '(no unstaged or staged diff)'
        ].join('\n').slice(0, MAX_CONTEXT_CHARS);

        return {
            id: `ctx-git-${Date.now()}`,
            name: '@git diff',
            type: 'file',
            path: cwd,
            size: combined.length,
            content: combined
        };
    }
}
